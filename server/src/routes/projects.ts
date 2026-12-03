import { Router } from 'express';
import { pool } from '../config/database';
import { authenticateToken, AuthRequest } from '../middleware/auth';
import { attachOrganization, OrganizationRequest, requireOrgRole } from '../middleware/organization';
import { auditLog } from '../services/auditLog';
import { z } from 'zod';
import { validate } from '../middleware/validation';
import { transformRow, transformRows } from '../utils/dbTransform';
import { hasFinanceAccess } from '../utils/orgRoles';

const router = Router();

// Explicit column lists (no SELECT *)
const PROJECT_COLUMNS = `
  id, organization_id, user_id, customer_id, name, is_active, rate_type,
  hourly_rate, created_at, deleted_at
`;

const CUSTOMER_COLUMNS_BASIC = `
  id, organization_id, name, customer_number, email
`;

// Validation schemas
const createProjectSchema = z.object({
  customerId: z.string().uuid(),
  name: z.string().min(1).max(200),
  rateType: z.enum(['hourly', 'daily']),
  hourlyRate: z.number().min(0),
  isActive: z.boolean().default(true)
});

const updateProjectSchema = z.object({
  customerId: z.string().uuid().optional(),
  name: z.string().min(1).max(200).optional(),
  rateType: z.enum(['hourly', 'daily']).optional(),
  hourlyRate: z.number().min(0).optional(),
  isActive: z.boolean().optional()
});

// GET /api/projects - Get all projects for current organization
router.get('/', authenticateToken, attachOrganization, async (req: AuthRequest, res) => {
  try {
    const orgReq = req as unknown as OrganizationRequest;
    const organizationId = orgReq.organization.id;

    const result = await pool.query(`SELECT ${PROJECT_COLUMNS} FROM projects WHERE organization_id = $1 AND deleted_at IS NULL ORDER BY name`, [organizationId]);
    let projects = transformRows(result.rows);

    // Stundensaetze sind Umsatzdaten — Nicht-Admins bekommen sie nicht
    // (fuers Zeiterfassen reicht der Projektname)
    if (!hasFinanceAccess(orgReq.organization.role)) {
      projects = projects.map((proj: Record<string, unknown>) => ({ ...proj, hourlyRate: null }));
    }

    res.json({
      success: true,
      data: projects
    });
  } catch (error) {
    console.error('Get projects error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/projects - Create new project (requires member role)
router.post('/', authenticateToken, attachOrganization, requireOrgRole('member'), validate(createProjectSchema), async (req: AuthRequest, res) => {
  try {
    const userId = req.userId!;
    const orgReq = req as unknown as OrganizationRequest;
    const organizationId = orgReq.organization.id;
    const { customerId, name, rateType, hourlyRate, isActive } = req.body;

    // Verify customer belongs to organization
    const customerResult = await pool.query(`SELECT ${CUSTOMER_COLUMNS_BASIC} FROM customers WHERE id = $1 AND organization_id = $2`, [customerId, organizationId]);
    if (customerResult.rows.length === 0) {
      return res.status(400).json({ error: 'Customer not found or does not belong to your organization' });
    }

    const id = crypto.randomUUID();
    const createdAt = new Date().toISOString();

    await pool.query(
      `INSERT INTO projects (id, user_id, organization_id, customer_id, name, rate_type, hourly_rate, is_active, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [id, userId, organizationId, customerId, name, rateType, hourlyRate, isActive ?? true, createdAt]
    );

    const projectResult = await pool.query(`SELECT ${PROJECT_COLUMNS} FROM projects WHERE id = $1 AND deleted_at IS NULL`, [id]);
    const newProject = transformRow(projectResult.rows[0]);

    auditLog.log({
      userId,
      action: 'project.create',
      details: JSON.stringify({ name, customerId, organizationId }),
      ipAddress: req.ip || req.headers['x-forwarded-for'] as string,
      userAgent: req.headers['user-agent']
    });

    res.status(201).json({
      success: true,
      data: newProject
    });
  } catch (error) {
    console.error('Create project error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// PUT /api/projects/:id - Update project (requires member role)
router.put('/:id', authenticateToken, attachOrganization, requireOrgRole('member'), validate(updateProjectSchema), async (req: AuthRequest, res) => {
  try {
    const userId = req.userId!;
    const orgReq = req as unknown as OrganizationRequest;
    const organizationId = orgReq.organization.id;
    const { id } = req.params;
    const updates = req.body;

    // Verify project belongs to organization
    const projectResult = await pool.query(`SELECT ${PROJECT_COLUMNS} FROM projects WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL`, [id, organizationId]);
    if (projectResult.rows.length === 0) {
      return res.status(404).json({ error: 'Project not found' });
    }

    // Verify customer belongs to organization (if updating customerId)
    if (updates.customerId) {
      const customerResult = await pool.query(`SELECT ${CUSTOMER_COLUMNS_BASIC} FROM customers WHERE id = $1 AND organization_id = $2`, [updates.customerId, organizationId]);
      if (customerResult.rows.length === 0) {
        return res.status(400).json({ error: 'Customer not found or does not belong to your organization' });
      }
    }

    // Build dynamic update query
    const fields: string[] = [];
    const values: any[] = [];
    let paramCount = 1;

    if (updates.customerId !== undefined) {
      fields.push(`customer_id = $${paramCount++}`);
      values.push(updates.customerId);
    }
    if (updates.name !== undefined) {
      fields.push(`name = $${paramCount++}`);
      values.push(updates.name);
    }
    if (updates.rateType !== undefined) {
      fields.push(`rate_type = $${paramCount++}`);
      values.push(updates.rateType);
    }
    if (updates.hourlyRate !== undefined) {
      fields.push(`hourly_rate = $${paramCount++}`);
      values.push(updates.hourlyRate);
    }
    if (updates.isActive !== undefined) {
      fields.push(`is_active = $${paramCount++}`);
      values.push(updates.isActive); // PostgreSQL uses boolean
    }

    if (fields.length === 0) {
      return res.status(400).json({ error: 'No fields to update' });
    }

    values.push(id);
    const query = `UPDATE projects SET ${fields.join(', ')} WHERE id = $${paramCount} AND deleted_at IS NULL`;
    await pool.query(query, values);

    const updatedResult = await pool.query(`SELECT ${PROJECT_COLUMNS} FROM projects WHERE id = $1 AND deleted_at IS NULL`, [id]);
    const updatedProject = transformRow(updatedResult.rows[0]);

    auditLog.log({
      userId,
      action: 'project.update',
      details: JSON.stringify(updates),
      ipAddress: req.ip || req.headers['x-forwarded-for'] as string,
      userAgent: req.headers['user-agent']
    });

    res.json({
      success: true,
      data: updatedProject
    });
  } catch (error) {
    console.error('Update project error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// DELETE /api/projects/:id - Delete project (requires admin role)
router.delete('/:id', authenticateToken, attachOrganization, requireOrgRole('admin'), async (req: AuthRequest, res) => {
  try {
    const userId = req.userId!;
    const orgReq = req as unknown as OrganizationRequest;
    const organizationId = orgReq.organization.id;
    const { id } = req.params;

    // Verify project belongs to organization
    const projectResult = await pool.query(`SELECT ${PROJECT_COLUMNS} FROM projects WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL`, [id, organizationId]);
    if (projectResult.rows.length === 0) {
      return res.status(404).json({ error: 'Project not found' });
    }

    // Check if project has time entries
    const countResult = await pool.query('SELECT COUNT(*) as count FROM time_entries WHERE project_id = $1', [id]);
    const entryCount = countResult.rows[0];
    if (entryCount.count > 0) {
      return res.status(400).json({ error: 'Cannot delete project with existing time entries. Please delete entries first or mark project as inactive.' });
    }

    await pool.query('UPDATE projects SET deleted_at = NOW() WHERE id = $1 AND deleted_at IS NULL', [id]);

    auditLog.log({
      userId,
      action: 'project.delete',
      details: JSON.stringify({ id }),
      ipAddress: req.ip || req.headers['x-forwarded-for'] as string,
      userAgent: req.headers['user-agent']
    });

    res.json({
      success: true,
      message: 'Project deleted successfully'
    });
  } catch (error) {
    console.error('Delete project error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
