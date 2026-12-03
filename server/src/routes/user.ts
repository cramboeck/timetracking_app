import { Router } from 'express';
import { pool } from '../config/database';
import { authenticateToken, AuthRequest } from '../middleware/auth';
import { auditLog } from '../services/auditLog';
import { z } from 'zod';
import { validate } from '../middleware/validation';
import { transformRow, transformRows } from '../utils/dbTransform';

const router = Router();

// Explicit column lists (no SELECT *)
// ⚠️ Echte Spalten (Schema-Sweep): die Leseliste erfand company_name/
// bank_*/logo_url/invoice_* — jeder Firmendaten-GET lief in einen 500er.
// Die Schreibpfade unten nutzten schon immer name/city/zip_code/…
const COMPANY_INFO_COLUMNS = `
  id, user_id, name, address, city, zip_code, country, email, phone,
  website, tax_id, logo, customer_number
`;

// Validation schema for user settings
const updateSettingsSchema = z.object({
  accentColor: z.string().optional(),
  grayTone: z.string().optional(),
  darkMode: z.boolean().optional(),
  timeRoundingInterval: z.number().int().min(1).optional(),
  timeFormat: z.string().optional(),
  heartbeatIntervalMinutes: z.union([z.literal(1), z.literal(5), z.literal(15)]).optional(),
  weeklyHours: z.number().min(0).max(80).optional(),
  organizationName: z.string().max(200).optional()
});

// Validation schema for user preferences
const updatePreferencesSchema = z.object({
  currentArea: z.string().optional(),
  currentSubView: z.string().optional(),
  sidebarCollapsed: z.boolean().optional(),
  lastActiveCustomer: z.string().uuid().optional().nullable(),
  lastActiveProject: z.string().uuid().optional().nullable()
}).passthrough(); // Allow additional properties for flexibility

// GET /api/user/me - Get current user profile
router.get('/me', authenticateToken, async (req: AuthRequest, res) => {
  try {
    const userId = req.userId!;

    const result = await pool.query(
      `SELECT id, username, email, account_type, role, organization_name, customer_number, display_name,
              team_id, team_role, mfa_enabled, accent_color, gray_tone, dark_mode, time_rounding_interval,
              time_format, heartbeat_interval_minutes, weekly_hours, has_ticket_access, preferences, created_at, last_login
       FROM users WHERE id = $1`,
      [userId]
    );
    const user = transformRow(result.rows[0]);

    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    // Rolle in der Organisation — DIE Grundlage für Menü und Rechte im Frontend
    // (gleiche Auswahl wie attachOrganization: Owner-Org zuerst, sonst die älteste)
    const org = await pool.query(
      `SELECT om.role FROM organization_members om
        WHERE om.user_id = $1
        ORDER BY om.role = 'owner' DESC, om.joined_at ASC
        LIMIT 1`,
      [userId]
    );

    res.json({
      success: true,
      data: { ...user, orgRole: org.rows[0]?.role ?? null }
    });
  } catch (error) {
    console.error('Get user error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// PUT /api/user/settings - Update user settings
router.put('/settings', authenticateToken, validate(updateSettingsSchema), async (req: AuthRequest, res) => {
  try {
    const userId = req.userId!;
    const updates = req.body;

    // Build dynamic update query
    const fields: string[] = [];
    const values: any[] = [];
    let paramCount = 1;

    if (updates.accentColor !== undefined) {
      fields.push(`accent_color = $${paramCount++}`);
      values.push(updates.accentColor);
    }
    if (updates.grayTone !== undefined) {
      fields.push(`gray_tone = $${paramCount++}`);
      values.push(updates.grayTone);
    }
    if (updates.darkMode !== undefined) {
      fields.push(`dark_mode = $${paramCount++}`);
      values.push(updates.darkMode);
    }
    if (updates.timeRoundingInterval !== undefined) {
      fields.push(`time_rounding_interval = $${paramCount++}`);
      values.push(updates.timeRoundingInterval);
    }
    if (updates.timeFormat !== undefined) {
      fields.push(`time_format = $${paramCount++}`);
      values.push(updates.timeFormat);
    }
    if (updates.heartbeatIntervalMinutes !== undefined) {
      fields.push(`heartbeat_interval_minutes = $${paramCount++}`);
      values.push(updates.heartbeatIntervalMinutes);
    }
    if (updates.weeklyHours !== undefined) {
      fields.push(`weekly_hours = $${paramCount++}`);
      values.push(updates.weeklyHours);
    }
    if (updates.organizationName !== undefined) {
      fields.push(`organization_name = $${paramCount++}`);
      values.push(updates.organizationName || null);
    }

    if (fields.length === 0) {
      return res.status(400).json({ error: 'No fields to update' });
    }

    values.push(userId);
    const query = `UPDATE users SET ${fields.join(', ')} WHERE id = $${paramCount}`;
    await pool.query(query, values);

    const userResult = await pool.query(
      `SELECT id, username, email, account_type, role, organization_name, customer_number, display_name,
              team_id, team_role, mfa_enabled, accent_color, gray_tone, dark_mode, time_rounding_interval,
              time_format, heartbeat_interval_minutes, weekly_hours, has_ticket_access, created_at, last_login
       FROM users WHERE id = $1`,
      [userId]
    );
    const updatedUser = transformRow(userResult.rows[0]);

    auditLog.log({
      userId,
      action: 'settings.update',
      details: JSON.stringify(updates),
      ipAddress: req.ip || req.headers['x-forwarded-for'] as string,
      userAgent: req.headers['user-agent']
    });

    res.json({
      success: true,
      data: updatedUser
    });
  } catch (error) {
    console.error('Update settings error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /api/user/preferences - Get user preferences
router.get('/preferences', authenticateToken, async (req: AuthRequest, res) => {
  try {
    const userId = req.userId!;

    const result = await pool.query(
      'SELECT preferences FROM users WHERE id = $1',
      [userId]
    );

    if (!result.rows[0]) {
      return res.status(404).json({ error: 'User not found' });
    }

    res.json({
      success: true,
      data: result.rows[0].preferences || {}
    });
  } catch (error) {
    console.error('Get preferences error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// PATCH /api/user/preferences - Update user preferences (partial update)
router.patch('/preferences', authenticateToken, validate(updatePreferencesSchema), async (req: AuthRequest, res) => {
  try {
    const userId = req.userId!;
    const updates = req.body;

    // Merge with existing preferences
    const result = await pool.query(
      `UPDATE users
       SET preferences = COALESCE(preferences, '{}'::jsonb) || $1::jsonb
       WHERE id = $2
       RETURNING preferences`,
      [JSON.stringify(updates), userId]
    );

    if (!result.rows[0]) {
      return res.status(404).json({ error: 'User not found' });
    }

    res.json({
      success: true,
      data: result.rows[0].preferences
    });
  } catch (error) {
    console.error('Update preferences error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /api/user/company - Get company information
router.get('/company', authenticateToken, async (req: AuthRequest, res) => {
  try {
    const userId = req.userId!;

    const result = await pool.query(`SELECT ${COMPANY_INFO_COLUMNS} FROM company_info WHERE user_id = $1`, [userId]);
    const company = result.rows.length > 0 ? transformRow(result.rows[0]) : null;

    res.json({
      success: true,
      data: company
    });
  } catch (error) {
    console.error('Get company error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/user/company - Create or update company information
router.post('/company', authenticateToken, async (req: AuthRequest, res) => {
  try {
    const userId = req.userId!;
    const { name, address, city, zipCode, country, email, phone, website, taxId, customerNumber, logo } = req.body;

    // Check if company info already exists
    const existingResult = await pool.query(`SELECT ${COMPANY_INFO_COLUMNS} FROM company_info WHERE user_id = $1`, [userId]);
    const existing = existingResult.rows[0];

    if (existing) {
      // Update existing
      await pool.query(
        `UPDATE company_info
         SET name = $1, address = $2, city = $3, zip_code = $4, country = $5, email = $6,
             phone = $7, website = $8, tax_id = $9, customer_number = $10, logo = $11
         WHERE user_id = $12`,
        [name, address, city, zipCode, country, email, phone || null, website || null, taxId || null, customerNumber || null, logo || null, userId]
      );
    } else {
      // Create new
      const id = crypto.randomUUID();
      await pool.query(
        `INSERT INTO company_info (id, user_id, name, address, city, zip_code, country, email, phone, website, tax_id, customer_number, logo)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
        [id, userId, name, address, city, zipCode, country, email, phone || null, website || null, taxId || null, customerNumber || null, logo || null]
      );
    }

    const companyResult = await pool.query(`SELECT ${COMPANY_INFO_COLUMNS} FROM company_info WHERE user_id = $1`, [userId]);
    const company = transformRow(companyResult.rows[0]);

    auditLog.log({
      userId,
      action: 'settings.update',
      details: JSON.stringify({ name }),
      ipAddress: req.ip || req.headers['x-forwarded-for'] as string,
      userAgent: req.headers['user-agent']
    });

    res.json({
      success: true,
      data: company
    });
  } catch (error) {
    console.error('Update company error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/user/export - Export user data (GDPR Article 20)
router.post('/export', authenticateToken, async (req: AuthRequest, res) => {
  try {
    const userId = req.userId!;

    // Gather all user data (exclude sensitive fields like password_hash and mfa_secret)
    const userResult = await pool.query(
      `SELECT id, username, email, account_type, role, organization_name, customer_number,
              display_name, accent_color, gray_tone, dark_mode, time_rounding_interval,
              time_format, heartbeat_interval_minutes, created_at, last_login
       FROM users WHERE id = $1`,
      [userId]
    );
    const user = transformRow(userResult.rows[0]);

    const customersResult = await pool.query(`SELECT id, user_id, organization_id, name, color, customer_number, contact_person, email, address, hourly_rate, created_at FROM customers WHERE user_id = $1`, [userId]);
    const customers = transformRows(customersResult.rows);

    const projectsResult = await pool.query(`SELECT id, user_id, organization_id, customer_id, name, is_active, rate_type, hourly_rate, created_at FROM projects WHERE user_id = $1`, [userId]);
    const projects = transformRows(projectsResult.rows);

    const activitiesResult = await pool.query(`SELECT id, user_id, organization_id, name, is_billable, created_at FROM activities WHERE user_id = $1`, [userId]);
    const activities = transformRows(activitiesResult.rows);

    const entriesResult = await pool.query(`SELECT id, user_id, organization_id, project_id, activity_id, ticket_id, start_time, end_time, duration, description, is_running, is_billable, created_at, entry_scope, internal_category, customer_visibility FROM time_entries WHERE user_id = $1`, [userId]);
    const entries = transformRows(entriesResult.rows);

    const companyResult = await pool.query(`SELECT ${COMPANY_INFO_COLUMNS} FROM company_info WHERE user_id = $1`, [userId]);
    const company = companyResult.rows.length > 0 ? transformRow(companyResult.rows[0]) : null;

    const exportData = {
      user,
      customers,
      projects,
      activities,
      timeEntries: entries,
      companyInfo: company,
      exportDate: new Date().toISOString()
    };

    auditLog.log({
      userId,
      action: 'data.export',
      details: JSON.stringify({ exportDate: exportData.exportDate }),
      ipAddress: req.ip || req.headers['x-forwarded-for'] as string,
      userAgent: req.headers['user-agent']
    });

    res.json({
      success: true,
      data: exportData
    });
  } catch (error) {
    console.error('Export data error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// DELETE /api/user/account - Delete user account (GDPR Article 17)
router.delete('/account', authenticateToken, async (req: AuthRequest, res) => {
  try {
    const userId = req.userId!;

    auditLog.log({
      userId,
      action: 'user.delete',
      details: JSON.stringify({ deletedAt: new Date().toISOString() }),
      ipAddress: req.ip || req.headers['x-forwarded-for'] as string,
      userAgent: req.headers['user-agent']
    });

    // Delete user (cascades to all related data due to foreign keys)
    await pool.query('DELETE FROM users WHERE id = $1', [userId]);

    res.json({
      success: true,
      message: 'Account and all associated data deleted successfully'
    });
  } catch (error) {
    console.error('Delete account error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
