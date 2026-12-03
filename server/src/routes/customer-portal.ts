import { logTicketActivity } from './tickets/shared';
import { emailBodyToInteractionText } from '../utils/emailText';
import { Router, Response } from 'express';
import crypto from 'crypto';
import { escapeHtml } from '../utils/escapeHtml';
import { hashToken } from '../utils/tokenHash';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import path from 'path';
import fs from 'fs';
import { pool } from '../config/database';
import { authLimiter, registrationLimiter, registrationRequestLimiter } from '../middleware/rateLimiter';
import { securityService } from '../services/securityService';
import { CustomerAuthRequest, authenticateCustomerToken } from '../middleware/customerAuth';
import { upload, getFileUrl, deleteFile } from '../middleware/upload';
import { logger } from '../utils/logger';
import { z } from 'zod';
import { sendTicketNotification } from '../services/pushNotifications';
import { emailService } from '../services/emailService';
import { requestRegistration, checkRegistrationToken, completeRegistration } from '../services/portalSelfRegistrationService';
import { authenticator } from 'otplib';
import QRCode from 'qrcode';
import { UAParser } from 'ua-parser-js';

// MFA Constants
const TRUST_DURATION_DAYS = 30;

// Helper to parse user agent for trusted devices
function parseUserAgent(userAgent?: string): { browser: string; os: string; deviceName: string } {
  if (!userAgent) {
    return { browser: 'Unknown', os: 'Unknown', deviceName: 'Unknown Device' };
  }
  const parser = new UAParser(userAgent);
  const result = parser.getResult();
  const browser = result.browser.name || 'Unknown';
  const browserVersion = result.browser.version?.split('.')[0] || '';
  const os = result.os.name || 'Unknown';
  const osVersion = result.os.version || '';

  return {
    browser: browserVersion ? `${browser} ${browserVersion}` : browser,
    os: osVersion ? `${os} ${osVersion}` : os,
    deviceName: `${browser} on ${os}`
  };
}

// Check if device is trusted for portal
async function checkPortalTrustedDevice(contactId: string, deviceToken: string): Promise<boolean> {
  if (!deviceToken) return false;
  try {
    const result = await pool.query(
      `SELECT id FROM portal_trusted_devices WHERE contact_id = $1 AND device_token = $2 AND expires_at > NOW()`,
      [contactId, deviceToken]
    );
    if (result.rows.length > 0) {
      await pool.query('UPDATE portal_trusted_devices SET last_used_at = NOW() WHERE id = $1', [result.rows[0].id]);
      return true;
    }
    return false;
  } catch (error) {
    return false;
  }
}

// Create trusted device for portal
async function createPortalTrustedDevice(contactId: string, userAgent: string | undefined, ipAddress: string): Promise<string> {
  const deviceToken = crypto.randomBytes(32).toString('hex');
  const { browser, os, deviceName } = parseUserAgent(userAgent);
  const expiresAt = new Date();
  expiresAt.setDate(expiresAt.getDate() + TRUST_DURATION_DAYS);
  const id = crypto.randomUUID();

  await pool.query(
    `INSERT INTO portal_trusted_devices (id, contact_id, device_token, device_name, browser, os, ip_address, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [id, contactId, deviceToken, deviceName, browser, os, ipAddress, expiresAt.toISOString()]
  );
  return deviceToken;
}

const router = Router();

// Explicit column lists (no SELECT *)
const NOTIFICATION_PREFS_COLUMNS = `
  id, user_id, organization_id,
  push_enabled, push_on_new_ticket, push_on_ticket_assigned, push_on_ticket_comment,
  push_on_status_change, push_on_sla_warning, push_on_mention,
  email_enabled, email_on_new_ticket, email_on_ticket_assigned, email_on_ticket_comment,
  email_on_status_change, email_on_sla_warning, email_on_mention, email_daily_digest
`;

const TICKET_ATTACHMENT_COLUMNS = `
  id, ticket_id, filename, file_url, file_size, mime_type, uploaded_by_user_id, uploaded_by_contact_id, created_at
`;

// Helper to get contact permissions from customer_portal_users (single source of truth)
async function getContactPermissions(contactId: string): Promise<{
  can_view_devices: boolean;
  can_view_invoices: boolean;
  can_view_quotes: boolean;
  can_create_tickets: boolean;
  can_view_all_tickets: boolean;
  can_view_time_report: boolean;
  can_view_contract: boolean;
  can_view_licenses: boolean;
} | null> {
  // customer_portal_users is the single source of truth for permissions.
  // Der JWT-contactId kann ZWEI Identitäten tragen: die id eines
  // customer_portal_users-Eintrags (Direkt-Login) ODER die id eines
  // customer_contacts-Eintrags (Einladung über CustomerHub — dort zeigt
  // customer_contacts.portal_user_id auf den Portal-User). Beide auflösen,
  // sonst laufen alle Berechtigungen für eingeladene Kontakte ins Leere.
  const result = await pool.query(
    `SELECT can_view_devices, can_view_invoices, can_view_quotes,
            can_create_tickets, can_view_all_tickets,
            COALESCE(can_view_time_report, false) AS can_view_time_report,
            COALESCE(can_view_contract, false) AS can_view_contract,
            COALESCE(can_view_licenses, false) AS can_view_licenses
     FROM customer_portal_users
     WHERE id = $1
        OR id = (SELECT portal_user_id FROM customer_contacts WHERE id = $1)
     LIMIT 1`,
    [contactId]
  );
  return result.rows[0] || null;
}

// Validation schemas
const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

const createTicketSchema = z.object({
  title: z.string().min(1).max(200),
  description: z.string().optional(),
  priority: z.enum(['low', 'normal', 'high', 'critical']).default('normal'),
});

const addCommentSchema = z.object({
  content: z.string().min(1).max(5000),
});

// Customer portal login
router.post('/login', authLimiter, async (req, res) => {
  try {
    const validation = loginSchema.safeParse(req.body);
    if (!validation.success) {
      return res.status(400).json({ error: 'Invalid input', details: validation.error.errors });
    }

    const { email, password } = validation.data;

    // Get client IP (handle proxy)
    const clientIP = req.ip || 'unknown'; // XFF[0] ist clientkontrolliert (nginx appendet) — req.ip via 'trust proxy'
    const userAgent = req.headers['user-agent'];

    // Find customer contact by email, also check linked portal user for password
    const contactResult = await pool.query(
      // customer_contacts hat KEINE name-Spalte — ohne das berechnete Feld
      // lieferte der Login kein contact.name und das Portal-Dashboard stürzte
      // direkt nach dem Login ab (seit Migration 022 hat jeder Portal-User
      // einen Kontakt, läuft also immer hier durch). Gleiche Formel wie /me.
      `SELECT cc.*,
              COALESCE(NULLIF(TRIM(COALESCE(cc.first_name, '') || ' ' || COALESCE(cc.last_name, '')), ''), cpu.name, cc.email) as name,
              c.name as customer_name, c.user_id,
              cpu.password_hash as portal_user_password_hash,
              cpu.mfa_enabled as portal_mfa_enabled,
              cpu.mfa_secret as portal_mfa_secret,
              cpu.is_active as portal_user_is_active
       FROM customer_contacts cc
       JOIN customers c ON cc.customer_id = c.id
       LEFT JOIN customer_portal_users cpu ON cc.portal_user_id = cpu.id
       WHERE LOWER(cc.email) = LOWER($1)
       -- Mehrere Kontakte mit derselben Adresse (z. B. alter CRM-Kontakt +
       -- neuer per Selbstregistrierung): den mit Portal-Zugang und Passwort
       -- bevorzugen, sonst traf der Login den falschen und meldete „Invalid credentials"
       ORDER BY (cpu.password_hash IS NOT NULL AND cpu.password_hash NOT LIKE '$2a$10$PLACEHOLDER%') DESC,
                (cc.portal_user_id IS NOT NULL) DESC,
                (cc.password_hash IS NOT NULL) DESC`,
      [email]
    );

    let contact = contactResult.rows[0];

    // If not found in customer_contacts, try customer_portal_users directly
    if (!contact) {
      const portalUserResult = await pool.query(
        `SELECT cpu.id, cpu.email, cpu.name, cpu.password_hash, cpu.customer_id,
                cpu.mfa_enabled, cpu.mfa_secret, cpu.organization_id, cpu.is_active,
                cpu.can_create_tickets, cpu.can_view_all_tickets,
                cpu.can_view_devices, cpu.can_view_invoices, cpu.can_view_quotes,
                c.name as customer_name, c.user_id
         FROM customer_portal_users cpu
         JOIN customers c ON cpu.customer_id = c.id
         WHERE LOWER(cpu.email) = LOWER($1)`,
        [email]
      );
      if (portalUserResult.rows.length > 0) {
        const pu = portalUserResult.rows[0];
        // Map portal user to contact-like structure
        contact = {
          id: pu.id,
          email: pu.email,
          name: pu.name,
          customer_id: pu.customer_id,
          customer_name: pu.customer_name,
          user_id: pu.user_id,
          organization_id: pu.organization_id,
          password_hash: pu.password_hash,
          mfa_enabled: pu.mfa_enabled,
          mfa_secret: pu.mfa_secret,
          can_create_tickets: pu.can_create_tickets,
          can_view_all_tickets: pu.can_view_all_tickets,
          can_view_devices: pu.can_view_devices,
          can_view_invoices: pu.can_view_invoices,
          can_view_quotes: pu.can_view_quotes,
          portal_user_is_active: pu.is_active,
          is_portal_user: true
        };
      }
    }

    if (!contact) {
      // Log failed login (user not found)
      logger.info(`🔐 Portal login failed: No contact found for email "${email}"`);
      securityService.logFailedLogin(clientIP, `portal:${email}`, userAgent);
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    // Deaktivierte Portal-User dürfen sich nicht mehr anmelden
    if (contact.portal_user_is_active === false) {
      logger.info(`🔐 Portal login rejected: portal user deactivated ("${email}")`);
      securityService.logFailedLogin(clientIP, `portal:${email}`, userAgent);
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    // Passwort des Portal-Zugangs hat Vorrang: „Passwort vergessen" und die
    // Selbstregistrierung schreiben nur dort — ein alter Hash am Kontakt
    // hätte das neue Passwort sonst wirkungslos gemacht.
    const passwordHashes = [contact.portal_user_password_hash, contact.password_hash]
      .filter((h: unknown): h is string => typeof h === 'string' && h.length > 0 && !h.startsWith('$2a$10$PLACEHOLDER'));
    const effectivePasswordHash = passwordHashes[0] ?? null;
    const effectiveMfaEnabled = contact.mfa_enabled || contact.portal_mfa_enabled;
    const effectiveMfaSecret = contact.mfa_secret || contact.portal_mfa_secret;

    logger.info(`🔐 Portal login attempt for "${email}": contact found (id: ${contact.id}), password_hash exists: ${!!effectivePasswordHash}`);

    if (!effectivePasswordHash) {
      // Log failed login (account not activated)
      logger.info(`🔐 Portal login failed: No password_hash for contact "${email}" (id: ${contact.id})`);
      securityService.logFailedLogin(clientIP, `portal:${email}`, userAgent);
      // Gleiche Meldung wie „falsches Passwort" — eine eigene
      // „nicht aktiviert"-Antwort verriete, welche E-Mails ein Konto haben
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    let validPassword = false;
    for (const hash of passwordHashes) {
      if (await bcrypt.compare(password, hash)) { validPassword = true; break; }
    }
    if (!validPassword) {
      // Log failed login (wrong password)
      securityService.logFailedLogin(clientIP, `portal:${email}`, userAgent);
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    // Check if MFA is enabled
    if (effectiveMfaEnabled && effectiveMfaSecret) {
      // Check if this is a trusted device
      const deviceToken = req.headers['x-device-token'] as string;
      const isTrusted = deviceToken ? await checkPortalTrustedDevice(contact.id, deviceToken) : false;

      if (isTrusted) {
        logger.info(`🔐 Portal MFA skipped for trusted device for contact "${contact.email}"`);
        // Skip MFA for trusted device - continue with login
      } else {
        // Generate a temporary token for MFA verification
        const mfaToken = jwt.sign(
          { contactId: contact.id, customerId: contact.customer_id, userId: contact.user_id, mfaPending: true },
          process.env.JWT_SECRET!,
          { expiresIn: '5m' }
        );

        logger.info(`🔐 Portal MFA required for contact "${contact.email}"`);

        return res.json({
          success: true,
          mfaRequired: true,
          mfaToken,
          contact: {
            id: contact.id,
            name: contact.name
          }
        });
      }
    }

    // Log successful login
    securityService.logSuccessfulLogin(clientIP, `portal:${email}`, contact.id);

    // Update last login
    await pool.query('UPDATE customer_contacts SET last_login = NOW() WHERE id = $1', [contact.id]);

    // Generate token with type identifier
    const token = jwt.sign(
      {
        contactId: contact.id,
        customerId: contact.customer_id,
        userId: contact.user_id, // The service provider's user ID
        type: 'customer_portal',
      },
      process.env.JWT_SECRET!,
      { expiresIn: '7d' }
    );

    // Get permissions from customer_portal_users (single source of truth)
    const permissions = await getContactPermissions(contact.id);

    res.json({
      success: true,
      token,
      contact: {
        id: contact.id,
        customerId: contact.customer_id,
        customerName: contact.customer_name,
        userId: contact.user_id, // Service provider's user ID
        name: contact.name,
        email: contact.email,
        canCreateTickets: permissions?.can_create_tickets ?? contact.can_create_tickets,
        canViewAllTickets: permissions?.can_view_all_tickets ?? contact.can_view_all_tickets,
        canViewDevices: permissions?.can_view_devices ?? contact.can_view_devices ?? false,
        canViewInvoices: permissions?.can_view_invoices ?? contact.can_view_invoices ?? false,
        canViewQuotes: permissions?.can_view_quotes ?? contact.can_view_quotes ?? false,
        canViewTimeReport: permissions?.can_view_time_report ?? false,
        canViewContract: permissions?.can_view_contract ?? false,
        // Reaktiviert mit dem VK-Preiskonzept: Die Lizenzansicht liefert
        // ausschließlich VK-Preise (resell_price + Kunde/Produkt-Gedächtnis),
        // EK-Beträge verlassen den Server nicht mehr (siehe GET /licenses).
        canViewLicenses: permissions?.can_view_licenses ?? false,
      },
    });
  } catch (error) {
    logger.error('Customer portal login error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Get current contact info
router.get('/me', authenticateCustomerToken, async (req: CustomerAuthRequest, res: Response) => {
  try {
    // First try customer_contacts
    let contactResult = await pool.query(
      `SELECT cc.*,
              COALESCE(cc.first_name || ' ' || cc.last_name, cc.last_name) as name,
              c.name as customer_name, c.user_id
       FROM customer_contacts cc
       JOIN customers c ON cc.customer_id = c.id
       WHERE cc.id = $1`,
      [req.contactId]
    );

    let contact = contactResult.rows[0];

    // If not found, try customer_portal_users
    if (!contact) {
      const portalUserResult = await pool.query(
        `SELECT cpu.id, cpu.email, cpu.name, cpu.customer_id, cpu.organization_id,
                cpu.can_create_tickets, cpu.can_view_all_tickets,
                cpu.can_view_devices, cpu.can_view_invoices, cpu.can_view_quotes,
                c.name as customer_name, c.user_id
         FROM customer_portal_users cpu
         JOIN customers c ON cpu.customer_id = c.id
         WHERE cpu.id = $1`,
        [req.contactId]
      );
      contact = portalUserResult.rows[0];
    }

    if (!contact) {
      return res.status(404).json({ error: 'Contact not found' });
    }

    // Get permissions from customer_portal_users (single source of truth)
    const permissions = await getContactPermissions(req.contactId!);

    res.json({
      id: contact.id,
      customerId: contact.customer_id,
      customerName: contact.customer_name,
      userId: contact.user_id, // Service provider's user ID
      name: contact.name,
      email: contact.email,
      canCreateTickets: permissions?.can_create_tickets ?? contact.can_create_tickets ?? true,
      canViewAllTickets: permissions?.can_view_all_tickets ?? contact.can_view_all_tickets ?? false,
      canViewDevices: permissions?.can_view_devices ?? contact.can_view_devices ?? false,
      canViewInvoices: permissions?.can_view_invoices ?? contact.can_view_invoices ?? false,
      canViewQuotes: permissions?.can_view_quotes ?? contact.can_view_quotes ?? false,
      canViewTimeReport: permissions?.can_view_time_report ?? false,
      canViewContract: permissions?.can_view_contract ?? false,
      // Reaktiviert mit dem VK-Preiskonzept — siehe Login-Handler
      canViewLicenses: permissions?.can_view_licenses ?? false,
    });
  } catch (error) {
    logger.error('Get contact error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Beide Identitäten eines Portal-Users (customer_contacts.id + der
// verknüpfte customer_portal_users-Eintrag bzw. umgekehrt) — Tickets
// speichern je nach Erstellweg mal die eine, mal die andere in
// created_by_contact_id/contact_id.
async function getContactIdentityIds(contactId: string): Promise<string[]> {
  const ids = new Set<string>([contactId]);
  const linked = await pool.query(
    `SELECT portal_user_id AS other FROM customer_contacts WHERE id = $1 AND portal_user_id IS NOT NULL
     UNION
     SELECT id AS other FROM customer_contacts WHERE portal_user_id = $1`,
    [contactId]
  );
  for (const row of linked.rows) ids.add(row.other);
  return Array.from(ids);
}

// Get tickets for the customer
router.get('/tickets', authenticateCustomerToken, async (req: CustomerAuthRequest, res: Response) => {
  try {
    const { status } = req.query;

    // Get the customer's service provider user_id
    const customerResult = await pool.query(
      'SELECT user_id FROM customers WHERE id = $1',
      [req.customerId]
    );
    const userId = customerResult.rows[0]?.user_id;

    if (!userId) {
      return res.status(404).json({ error: 'Customer not found' });
    }

    let query = `
      SELECT t.id, t.ticket_number, t.title, t.description, t.status, t.priority,
             t.created_at, t.updated_at, t.resolved_at, t.closed_at,
             t.sla_response_due, t.sla_resolution_due,
             t.first_response_at,
             (COALESCE(t.sla_response_breached, false) OR COALESCE(t.sla_resolution_breached, false)) as sla_breached,
             c.name as customer_name, p.name as project_name,
             COALESCE(NULLIF(u.display_name, ''), SPLIT_PART(u.username, '@', 1)) as assigned_to_name,
             t.satisfaction_rating,
             lm.created_at as last_message_at, lm.from_customer as last_message_from_customer,
             lm.author as last_message_author
      FROM tickets t
      JOIN customers c ON t.customer_id = c.id
      LEFT JOIN projects p ON t.project_id = p.id
      LEFT JOIN users u ON t.assigned_to = u.id
      LEFT JOIN LATERAL (
        SELECT tc.created_at,
               (tc.user_id IS NULL) AS from_customer,
               COALESCE(NULLIF(mu.display_name, ''), SPLIT_PART(mu.username, '@', 1)) AS author
          FROM ticket_comments tc
          LEFT JOIN users mu ON mu.id = tc.user_id
         WHERE tc.ticket_id = t.id AND COALESCE(tc.is_internal, false) = false
         ORDER BY tc.created_at DESC LIMIT 1
      ) lm ON true
      WHERE t.customer_id = $1 AND t.user_id = $2
    `;
    const params: any[] = [req.customerId, userId];

    // Filter by status (don't show archived to customers by default)
    if (status && status !== 'all') {
      params.push(status);
      query += ` AND t.status = $${params.length}`;
    } else {
      query += ` AND t.status != 'archived'`;
    }

    // Monitoring-Alarme (NinjaOne) sind interne Arbeitstickets — im Portal ausblenden
    query += ` AND (t.source IS NULL OR t.source NOT IN ('ninja_alert', 'ninja_webhook'))`;

    // can_view_all_tickets durchsetzen: ohne die Berechtigung sieht der
    // Kontakt nur Tickets, die er selbst erstellt hat oder denen er als
    // Ansprechpartner zugeordnet ist
    const permissions = await getContactPermissions(req.contactId!);
    if (!permissions?.can_view_all_tickets) {
      const identityIds = await getContactIdentityIds(req.contactId!);
      params.push(identityIds);
      query += ` AND t.created_by_contact_id = ANY($${params.length})`;
    }

    query += ` ORDER BY t.updated_at DESC`;

    const ticketsResult = await pool.query(query, params);

    const tickets = ticketsResult.rows.map(ticket => {
      // Calculate SLA status
      let slaStatus: 'ok' | 'warning' | 'breached' = 'ok';
      if (ticket.sla_breached) {
        slaStatus = 'breached';
      } else if (ticket.sla_resolution_due) {
        const dueDate = new Date(ticket.sla_resolution_due);
        const now = new Date();
        const hoursUntilDue = (dueDate.getTime() - now.getTime()) / (1000 * 60 * 60);
        if (hoursUntilDue < 0) {
          slaStatus = 'breached';
        } else if (hoursUntilDue < 4) {
          slaStatus = 'warning';
        }
      }

      return {
        id: ticket.id,
        ticketNumber: ticket.ticket_number,
        title: ticket.title,
        description: ticket.description,
        status: ticket.status,
        priority: ticket.priority,
        customerName: ticket.customer_name,
        projectName: ticket.project_name,
        assignedToName: ticket.assigned_to_name || null,
        slaStatus,
        satisfactionRating: ticket.satisfaction_rating ?? null,
        lastMessageAt: ticket.last_message_at ?? null,
        lastMessageFromCustomer: ticket.last_message_from_customer ?? null,
        lastMessageAuthor: ticket.last_message_author ?? null,
        createdAt: ticket.created_at,
        updatedAt: ticket.updated_at,
        resolvedAt: ticket.resolved_at,
        closedAt: ticket.closed_at,
      };
    });

    res.json(tickets);
  } catch (error) {
    logger.error('Get customer tickets error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Get single ticket
router.get('/tickets/:id', authenticateCustomerToken, async (req: CustomerAuthRequest, res: Response) => {
  try {
    const { id } = req.params;

    // Get the customer's service provider user_id
    const customerResult = await pool.query(
      'SELECT user_id FROM customers WHERE id = $1',
      [req.customerId]
    );
    const userId = customerResult.rows[0]?.user_id;

    // Get ticket with verification
    const ticketResult = await pool.query(
      `SELECT t.*, c.name as customer_name, p.name as project_name
       FROM tickets t
       JOIN customers c ON t.customer_id = c.id
       LEFT JOIN projects p ON t.project_id = p.id
       WHERE t.id = $1 AND t.customer_id = $2 AND t.user_id = $3`,
      [id, req.customerId, userId]
    );

    const ticket = ticketResult.rows[0];
    if (!ticket) {
      return res.status(404).json({ error: 'Ticket not found' });
    }

    // can_view_all_tickets durchsetzen (analog zur Listen-Route)
    const permissions = await getContactPermissions(req.contactId!);
    if (!permissions?.can_view_all_tickets) {
      const identityIds = await getContactIdentityIds(req.contactId!);
      if (!identityIds.includes(ticket.created_by_contact_id)) {
        return res.status(404).json({ error: 'Ticket not found' });
      }
    }

    // Get comments (only non-internal comments for customers)
    const commentsResult = await pool.query(
      `SELECT tc.id, tc.content, tc.created_at, tc.user_id,
        COALESCE(NULLIF(u.display_name, ''), SPLIT_PART(u.username, '@', 1)) as user_name,
        COALESCE(
          NULLIF(TRIM(CONCAT(cc.first_name, ' ', cc.last_name)), ''),
          cpu.name, cpu2.name
        ) as contact_name
       FROM ticket_comments tc
       LEFT JOIN users u ON tc.user_id = u.id
       LEFT JOIN customer_contacts cc ON cc.id::text = tc.customer_contact_id::text
       LEFT JOIN customer_portal_users cpu ON cpu.id::text = tc.customer_contact_id::text
       LEFT JOIN customer_portal_users cpu2 ON cpu2.id::text = tc.portal_user_id::text
       WHERE tc.ticket_id = $1 AND COALESCE(tc.is_internal, FALSE) = FALSE
       ORDER BY tc.created_at ASC`,
      [id]
    );

    const comments = commentsResult.rows.map(comment => ({
      id: comment.id,
      content: comment.content,
      // Kunden-Nachricht = kein Mitarbeiter als Autor (Kontakt- ODER Portal-Benutzer-ID)
      authorName: comment.user_name || comment.contact_name || (comment.user_id ? 'Support' : 'Sie'),
      isFromCustomer: !comment.user_id,
      createdAt: comment.created_at,
    }));

    // Verlauf: Statuswechsel (ohne interne Akteure) + Mails, die der KUNDE selbst geschickt hat.
    // Andere angehängte Mails (z.B. von Lieferanten) bleiben bewusst intern.
    const events = await pool.query(
      `SELECT ta.id, ta.action_type, ta.old_value, ta.new_value, ta.created_at
         FROM ticket_activities ta
        WHERE ta.ticket_id = $1 AND ta.action_type IN ('status_changed', 'assigned')
        ORDER BY ta.created_at ASC`,
      [id]
    ).catch(() => ({ rows: [] as Array<Record<string, unknown>> }));
    const customerMails = await pool.query(
      `SELECT te.id, te.subject, te.body_text, te.body_html, te.from_name, te.from_email,
              COALESCE(te.received_at, te.created_at) AS at
         FROM ticket_emails te
        WHERE te.ticket_id = $1 AND COALESCE(te.direction, 'inbound') = 'inbound'
          AND (
            LOWER(te.from_email) = LOWER(COALESCE($2, ''))
            OR LOWER(te.from_email) IN (
              SELECT LOWER(email) FROM customer_contacts WHERE customer_id = $3 AND email IS NOT NULL
              UNION SELECT LOWER(email) FROM customer_portal_users WHERE customer_id = $3 AND email IS NOT NULL
            )
          )
        ORDER BY at ASC`,
      [id, ticket.email_from || null, req.customerId]
    ).catch(() => ({ rows: [] as Array<Record<string, unknown>> }));
    const assignee = ticket.assigned_to
      ? await pool.query(
          `SELECT COALESCE(NULLIF(display_name, ''), SPLIT_PART(username, '@', 1)) AS name FROM users WHERE id = $1`,
          [ticket.assigned_to]
        ).catch(() => ({ rows: [] as Array<Record<string, unknown>> }))
      : { rows: [] as Array<Record<string, unknown>> };

    res.json({
      id: ticket.id,
      ticketNumber: ticket.ticket_number,
      title: ticket.title,
      description: ticket.description,
      status: ticket.status,
      priority: ticket.priority,
      customerName: ticket.customer_name,
      projectName: ticket.project_name,
      createdAt: ticket.created_at,
      updatedAt: ticket.updated_at,
      resolvedAt: ticket.resolved_at,
      closedAt: ticket.closed_at,
      assignedToName: (assignee.rows[0]?.name as string) || null,
      source: ticket.source ?? null,
      satisfactionRating: ticket.satisfaction_rating ?? null,
      satisfactionFeedback: ticket.satisfaction_feedback ?? null,
      comments,
      events: events.rows.map(e => ({
        id: String(e.id),
        type: String(e.action_type),
        oldValue: e.action_type === 'status_changed' ? (e.old_value ?? null) : null,
        newValue: e.action_type === 'status_changed' ? (e.new_value ?? null) : null,
        createdAt: e.created_at,
      })),
      emails: customerMails.rows.map(m => ({
        id: String(m.id),
        subject: m.subject ?? null,
        fromName: m.from_name ?? null,
        body: m.body_text
          ? String(m.body_text)
          : m.body_html ? emailBodyToInteractionText(String(m.body_html), 'html') : '',
        createdAt: m.at,
      })),
    });
  } catch (error) {
    logger.error('Get customer ticket error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Create ticket
router.post('/tickets', authenticateCustomerToken, async (req: CustomerAuthRequest, res: Response) => {
  try {
    // Check if contact can create tickets
    const permissions = await getContactPermissions(req.contactId!);
    if (!permissions?.can_create_tickets) {
      return res.status(403).json({ error: 'You are not allowed to create tickets' });
    }

    const validation = createTicketSchema.safeParse(req.body);
    if (!validation.success) {
      return res.status(400).json({ error: 'Invalid input', details: validation.error.errors });
    }

    const { title, description, priority } = validation.data;

    // Get the customer's service provider user_id and organization_id
    const customerResult = await pool.query(
      `SELECT c.user_id, c.name, c.organization_id
       FROM customers c
       WHERE c.id = $1`,
      [req.customerId]
    );
    const userId = customerResult.rows[0]?.user_id;
    const customerName = customerResult.rows[0]?.name;
    const organizationId = customerResult.rows[0]?.organization_id;

    logger.info(`🎫 Creating ticket for customer "${customerName}" (${req.customerId}), organization_id: ${organizationId}`);

    if (!userId || !organizationId) {
      logger.error(`❌ Customer ${req.customerId} not found or has no user_id/organization_id`);
      return res.status(404).json({ error: 'Customer not found' });
    }

    // Get or create ticket sequence for organization
    await pool.query(
      'INSERT INTO ticket_sequences (organization_id, last_number) VALUES ($1, 0) ON CONFLICT (organization_id) DO NOTHING',
      [organizationId]
    );

    // Increment and get next ticket number
    const seqResult = await pool.query(
      'UPDATE ticket_sequences SET last_number = last_number + 1 WHERE organization_id = $1 RETURNING last_number',
      [organizationId]
    );
    const ticketNumber = `TKT-${String(seqResult.rows[0].last_number).padStart(6, '0')}`;

    // Create ticket
    const ticketId = crypto.randomUUID();
    await pool.query(
      `INSERT INTO tickets (id, ticket_number, user_id, organization_id, customer_id, created_by_contact_id, title, description, status, priority, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'open', $9, NOW(), NOW())`,
      [ticketId, ticketNumber, userId, organizationId, req.customerId, req.contactId, title, description || null, priority]
    );

    logger.info(`✅ Ticket ${ticketNumber} created with id=${ticketId}, organization_id=${organizationId}, customer_id=${req.customerId}`);

    // Get created ticket
    const ticketResult = await pool.query(
      `SELECT t.*, c.name as customer_name
       FROM tickets t
       JOIN customers c ON t.customer_id = c.id
       WHERE t.id = $1`,
      [ticketId]
    );

    const ticket = ticketResult.rows[0];

    // Send push notifications to all organization members (async, non-blocking)
    (async () => {
      try {
        // Get all organization members
        const members = await pool.query(
          `SELECT user_id FROM organization_members WHERE organization_id = $1`,
          [organizationId]
        );

        for (const member of members.rows) {
          sendTicketNotification(
            member.user_id,
            { id: ticketId, ticketNumber, title },
            'push_on_new_ticket',
            `Neues Portal-Ticket von ${customerName}: ${title}`
          ).catch(err => logger.error('Push notification error:', err));
        }
      } catch (err) {
        logger.error('Error sending push notifications:', err);
      }
    })();

    // Send email confirmation to customer contact (async, non-blocking)
    try {
      const contactInfo = await pool.query(
        'SELECT email, name, notify_ticket_created FROM customer_contacts WHERE id = $1',
        [req.contactId]
      );
      if (contactInfo.rows.length > 0 && contactInfo.rows[0].email && contactInfo.rows[0].notify_ticket_created !== false) {
        const contact = contactInfo.rows[0];
        const portalUrl = `${process.env.FRONTEND_URL || 'https://app.ramboeck.it'}/portal/tickets/${ticketId}`;
        emailService.sendTicketCreatedNotification({
          to: contact.email,
          customerName: contact.name || customerName,
          ticketNumber,
          ticketTitle: title,
          ticketDescription: description || '',
          portalUrl,
        }).catch(err => logger.error('Failed to send ticket created notification:', err));
      }
    } catch (emailErr) {
      logger.error('Error preparing ticket created notification:', emailErr);
    }

    // Send email notification to admin/service provider (async, non-blocking)
    try {
      const adminInfo = await pool.query(
        'SELECT email, display_name, username FROM users WHERE id = $1',
        [userId]
      );
      const contactInfo = await pool.query(
        'SELECT name FROM customer_contacts WHERE id = $1',
        [req.contactId]
      );
      if (adminInfo.rows.length > 0 && adminInfo.rows[0].email) {
        const admin = adminInfo.rows[0];
        const contactName = contactInfo.rows[0]?.name || 'Unbekannt';
        const adminUrl = `${process.env.FRONTEND_URL || 'https://app.ramboeck.it'}/support/tickets/${ticketId}`;
        emailService.sendNewTicketAdminNotification({
          to: admin.email,
          customerName,
          contactName,
          ticketNumber,
          ticketTitle: title,
          ticketDescription: description || '',
          priority,
          adminUrl,
        }).catch(err => logger.error('Failed to send admin notification:', err));
      }
    } catch (emailErr) {
      logger.error('Error preparing admin notification:', emailErr);
    }

    res.status(201).json({
      id: ticket.id,
      ticketNumber: ticket.ticket_number,
      title: ticket.title,
      description: ticket.description,
      status: ticket.status,
      priority: ticket.priority,
      customerName: ticket.customer_name,
      createdAt: ticket.created_at,
      updatedAt: ticket.updated_at,
    });
  } catch (error) {
    logger.error('Create customer ticket error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Add comment to ticket
router.post('/tickets/:id/comments', authenticateCustomerToken, async (req: CustomerAuthRequest, res: Response) => {
  try {
    const { id } = req.params;

    const validation = addCommentSchema.safeParse(req.body);
    if (!validation.success) {
      return res.status(400).json({ error: 'Invalid input', details: validation.error.errors });
    }

    const { content } = validation.data;

    // Get the customer's service provider user_id
    const customerResult = await pool.query(
      'SELECT user_id FROM customers WHERE id = $1',
      [req.customerId]
    );
    const userId = customerResult.rows[0]?.user_id;

    // Verify ticket belongs to this customer
    const ticketResult = await pool.query(
      'SELECT id, status, assigned_to FROM tickets WHERE id = $1 AND customer_id = $2 AND user_id = $3',
      [id, req.customerId, userId]
    );

    if (ticketResult.rows.length === 0) {
      return res.status(404).json({ error: 'Ticket not found' });
    }
    const currentStatus = String(ticketResult.rows[0].status);

    // Create comment
    const commentId = crypto.randomUUID();
    await pool.query(
      `INSERT INTO ticket_comments (id, ticket_id, customer_contact_id, content, is_internal, created_at)
       VALUES ($1, $2, $3, $4, FALSE, NOW())`,
      [commentId, id, req.contactId, content]
    );

    // Antwort des Kunden: „Wartet auf Rückmeldung“ bzw. „Gelöst“ geht zurück an das Team
    if (currentStatus === 'waiting' || currentStatus === 'resolved') {
      const next = ticketResult.rows[0].assigned_to ? 'in_progress' : 'open';
      await pool.query('UPDATE tickets SET status = $1, updated_at = NOW() WHERE id = $2', [next, id]);
      await logTicketActivity(String(id), null, null, 'status_changed', currentStatus, next, { reason: 'customer_reply' });
    } else {
      await pool.query('UPDATE tickets SET updated_at = NOW() WHERE id = $1', [id]);
    }

    // Get created comment with contact name and ticket info for notification
    // (Login-ID kann ein Kontakt ODER ein Portal-Benutzer sein → beide auflösen)
    const commentResult = await pool.query(
      `SELECT tc.id, tc.content, tc.created_at,
              COALESCE(NULLIF(TRIM(CONCAT(cc.first_name, ' ', cc.last_name)), ''), cpu.name, 'Kunde') as contact_name,
              t.ticket_number, t.title as ticket_title, t.user_id as ticket_owner_id
       FROM ticket_comments tc
       LEFT JOIN customer_contacts cc ON cc.id::text = tc.customer_contact_id::text
       LEFT JOIN customer_portal_users cpu ON cpu.id::text = tc.customer_contact_id::text
       JOIN tickets t ON tc.ticket_id = t.id
       WHERE tc.id = $1`,
      [commentId]
    );

    const comment = commentResult.rows[0];

    // Send push notification to ticket owner (async, non-blocking)
    sendTicketNotification(
      comment.ticket_owner_id,
      { id, ticketNumber: comment.ticket_number, title: comment.ticket_title },
      'push_on_ticket_comment',
      `Neuer Kundenkommentar von ${comment.contact_name}`
    ).catch(err => logger.error('Failed to send push notification:', err));

    // Send notification to assignee if different from owner (async, non-blocking)
    (async () => {
      try {
        // Get ticket with assignee info and organization
        const ticketWithAssignee = await pool.query(`
          SELECT t.assigned_to as assigned_to_user_id, t.organization_id, c.name as customer_name,
                 u.email as assignee_email, u.username as assignee_name
          FROM tickets t
          LEFT JOIN customers c ON t.customer_id = c.id
          LEFT JOIN users u ON t.assigned_to = u.id
          WHERE t.id = $1
        `, [id]);

        if (ticketWithAssignee.rows.length === 0) return;
        const ticket = ticketWithAssignee.rows[0];

        // Only notify if there's an assignee and it's not the ticket owner
        if (!ticket.assigned_to_user_id || ticket.assigned_to_user_id === comment.ticket_owner_id) return;

        // Check notification preferences for assignee
        const prefsResult = await pool.query(
          `SELECT ${NOTIFICATION_PREFS_COLUMNS} FROM notification_preferences WHERE user_id = $1`,
          [ticket.assigned_to_user_id]
        );
        const prefs = prefsResult.rows[0] || {
          push_enabled: true,
          push_on_ticket_comment: true,
          email_enabled: true,
          email_on_ticket_comment: true
        };

        // Send push notification
        if (prefs.push_enabled !== false && prefs.push_on_ticket_comment !== false) {
          sendTicketNotification(
            ticket.assigned_to_user_id,
            { id, ticketNumber: comment.ticket_number, title: comment.ticket_title },
            'push_on_ticket_comment',
            `Kundenkommentar von ${comment.contact_name}: ${content.substring(0, 80)}${content.length > 80 ? '...' : ''}`
          ).catch(err => logger.error('Push notification error (customer comment to assignee):', err));
        }

        // Send email notification
        if (prefs.email_enabled !== false && prefs.email_on_ticket_comment !== false && ticket.assignee_email) {
          const PORTAL_URL = process.env.FRONTEND_URL || 'https://app.ramboeck.it';
          const ticketUrl = `${PORTAL_URL}/support/tickets/${id}`;
          emailService.sendTicketCommentNotificationToAssignee({
            to: ticket.assignee_email,
            assigneeName: ticket.assignee_name,
            commenterName: comment.contact_name,
            ticketNumber: comment.ticket_number,
            ticketTitle: comment.ticket_title,
            commentContent: content,
            customerName: ticket.customer_name || 'Unbekannt',
            isFromCustomer: true,
            ticketUrl
          }).catch(err => logger.error('Email notification error (customer comment to assignee):', err));
        }
      } catch (err) {
        logger.error('Error sending customer comment notification to assignee:', err);
      }
    })();

    res.status(201).json({
      id: comment.id,
      content: comment.content,
      authorName: comment.contact_name,
      isFromCustomer: true,
      createdAt: comment.created_at,
    });
  } catch (error) {
    logger.error('Add customer comment error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Die frühere POST /set-password-Route (JWT mit type 'customer_activation')
// wurde entfernt: kein Codepfad stellt solche Tokens mehr aus, das Frontend
// rief sie nie auf — die Aktivierung läuft über /invitation/activate.

// ============================================================================
// PORTAL INVITATION TOKEN VALIDATION AND ACTIVATION
// ============================================================================

// Verify invitation token (check if valid without activating)
router.get('/invitation/verify/:token', async (req, res) => {
  try {
    const { token } = req.params;

    if (!token) {
      return res.status(400).json({ valid: false, error: 'Token required' });
    }

    // Find portal user with this token
    const result = await pool.query(
      `SELECT cpu.id, cpu.email, cpu.name, cpu.password_reset_expires,
              c.name as customer_name, cpu.password_hash
       FROM customer_portal_users cpu
       JOIN customers c ON cpu.customer_id = c.id
       WHERE cpu.password_reset_token = $1`,
      [hashToken(token)]
    );

    if (result.rows.length === 0) {
      return res.status(400).json({
        valid: false,
        error: 'Ungultiger Einladungslink'
      });
    }

    const portalUser = result.rows[0];

    // Check if token has expired
    if (portalUser.password_reset_expires && new Date(portalUser.password_reset_expires) < new Date()) {
      return res.status(400).json({
        valid: false,
        error: 'Der Einladungslink ist abgelaufen. Bitte fordern Sie eine neue Einladung an.',
        expired: true
      });
    }

    // Check if already activated (password already set)
    // Note: Placeholder hash starts with '$2a$10$PLACEHOLDER' and means user hasn't set password yet
    const isPlaceholderHash = portalUser.password_hash?.startsWith('$2a$10$PLACEHOLDER');
    if (portalUser.password_hash && !isPlaceholderHash) {
      return res.status(400).json({
        valid: false,
        error: 'Dieser Zugang wurde bereits aktiviert. Bitte melden Sie sich an.',
        already_activated: true
      });
    }

    res.json({
      valid: true,
      email: portalUser.email,
      name: portalUser.name,
      customerName: portalUser.customer_name,
      expiresAt: portalUser.password_reset_expires
    });
  } catch (error) {
    logger.error('Token verification error:', error);
    res.status(500).json({ valid: false, error: 'Internal server error' });
  }
});

// Activate portal account with invitation token
router.post('/invitation/activate', authLimiter, async (req, res) => {
  try {
    const { token, password } = req.body;

    if (!token) {
      return res.status(400).json({ error: 'Token erforderlich' });
    }

    if (!password || password.length < 8) {
      return res.status(400).json({ error: 'Passwort muss mindestens 8 Zeichen lang sein' });
    }

    // Find portal user with this token
    const result = await pool.query(
      `SELECT cpu.*, c.name as customer_name, cc.id as contact_id
       FROM customer_portal_users cpu
       JOIN customers c ON cpu.customer_id = c.id
       LEFT JOIN customer_contacts cc ON cc.portal_user_id = cpu.id
       WHERE cpu.password_reset_token = $1`,
      [hashToken(token)]
    );

    if (result.rows.length === 0) {
      return res.status(400).json({ error: 'Ungultiger Einladungslink' });
    }

    const portalUser = result.rows[0];

    // Check if token has expired
    if (portalUser.password_reset_expires && new Date(portalUser.password_reset_expires) < new Date()) {
      return res.status(400).json({
        error: 'Der Einladungslink ist abgelaufen. Bitte fordern Sie eine neue Einladung an.',
        expired: true
      });
    }

    // Check if already activated
    // Note: Placeholder hash starts with '$2a$10$PLACEHOLDER' and means user hasn't set password yet
    const isPlaceholderHash = portalUser.password_hash?.startsWith('$2a$10$PLACEHOLDER');
    if (portalUser.password_hash && !isPlaceholderHash) {
      return res.status(400).json({
        error: 'Dieser Zugang wurde bereits aktiviert. Bitte melden Sie sich an.',
        already_activated: true
      });
    }

    // Hash the new password
    const passwordHash = await bcrypt.hash(password, 10);

    // Update portal user with password and clear token
    await pool.query(
      `UPDATE customer_portal_users
       SET password_hash = $1, password_reset_token = NULL, password_reset_expires = NULL, updated_at = NOW()
       WHERE id = $2`,
      [passwordHash, portalUser.id]
    );

    // Also update the linked contact if exists
    if (portalUser.contact_id) {
      await pool.query(
        `UPDATE customer_contacts SET password_hash = $1 WHERE id = $2`,
        [passwordHash, portalUser.contact_id]
      );
    }

    logger.info(`✅ Portal account activated for: ${portalUser.email}`);

    res.json({
      success: true,
      message: 'Ihr Zugang wurde erfolgreich aktiviert. Sie konnen sich jetzt anmelden.',
      email: portalUser.email
    });
  } catch (error) {
    logger.error('Portal activation error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ============================================================================
// SELBSTREGISTRIERUNG (nur für ausdrücklich freigegebene Kunden-Domains)
// ----------------------------------------------------------------------------
// Antwort auf die Anfrage ist IMMER gleich — keine Auskunft, ob eine Domain
// bekannt ist. Angelegt wird erst nach Klick auf den Link in der Mail.
// ============================================================================

const registerRequestSchema = z.object({
  email: z.string().trim().email().max(254),
  name: z.string().trim().min(2).max(120),
});
const registerCompleteSchema = z.object({
  token: z.string().min(10).max(1200),
  password: z.string().min(8).max(200),
});

router.post('/register/request', registrationRequestLimiter, async (req, res) => {
  const parsed = registerRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Bitte Name und eine gültige E-Mail-Adresse angeben.' });
  }
  try {
    await requestRegistration(parsed.data.email, parsed.data.name);
  } catch (error) {
    logger.error('Portal-Selbstregistrierung (Anfrage) fehlgeschlagen:', error);
  }
  res.json({
    success: true,
    message: 'Wenn Ihre Firma für die Registrierung freigeschaltet ist, erhalten Sie in wenigen Minuten eine E-Mail mit einem Bestätigungslink.',
  });
});

router.get('/register/verify', registrationLimiter, async (req, res) => {
  const token = typeof req.query.token === 'string' ? req.query.token : '';
  try {
    const result = await checkRegistrationToken(token);
    if (!result.ok) return res.status(400).json({ valid: false, error: result.error, alreadyRegistered: !!result.alreadyRegistered });
    res.json({ valid: true, email: result.email, name: result.name, customerName: result.customerName });
  } catch (error) {
    logger.error('Portal-Selbstregistrierung (Prüfung) fehlgeschlagen:', error);
    res.status(500).json({ valid: false, error: 'Interner Serverfehler' });
  }
});

router.post('/register/complete', registrationLimiter, async (req, res) => {
  const parsed = registerCompleteSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Das Passwort muss mindestens 8 Zeichen lang sein.' });
  }
  try {
    const result = await completeRegistration(parsed.data.token, parsed.data.password);
    if (!result.ok) return res.status(400).json({ error: result.error, alreadyRegistered: !!result.alreadyRegistered });
    res.status(201).json({ success: true, email: result.email });
  } catch (error) {
    logger.error('Portal-Selbstregistrierung (Abschluss) fehlgeschlagen:', error);
    res.status(500).json({ error: 'Interner Serverfehler' });
  }
});

// ============================================================================
// PASSWORT-RESET (Self-Service für Portal-User)
// ----------------------------------------------------------------------------
// Eigene Spalten reset_token/reset_token_expires_at — NICHT die
// password_reset_token-Spalten, die gehören dem Einladungs-Flow.
// ============================================================================

// Reset anfordern — antwortet IMMER mit success (kein User-Enumeration)
router.post('/password-reset/request', authLimiter, async (req, res) => {
  try {
    const { email } = req.body;
    if (!email || typeof email !== 'string' || !email.includes('@')) {
      return res.status(400).json({ error: 'E-Mail erforderlich' });
    }

    const genericResponse = {
      success: true,
      message: 'Falls ein Konto mit dieser E-Mail existiert, wurde ein Link zum Zurücksetzen versendet.',
    };

    // Portal-User direkt oder über den verknüpften Kontakt finden
    const result = await pool.query(
      `SELECT cpu.id, cpu.email, cpu.name, cpu.password_hash, cpu.is_active
       FROM customer_portal_users cpu
       WHERE LOWER(cpu.email) = LOWER($1)
          OR cpu.id = (SELECT portal_user_id FROM customer_contacts WHERE LOWER(email) = LOWER($1) LIMIT 1)
       LIMIT 1`,
      [email]
    );

    const portalUser = result.rows[0];
    const isPlaceholder = portalUser?.password_hash?.startsWith('$2a$10$PLACEHOLDER');

    // Nur für aktivierte, aktive Konten einen Token ausstellen —
    // nach außen immer dieselbe Antwort
    if (!portalUser || isPlaceholder || !portalUser.password_hash || portalUser.is_active === false) {
      logger.info(`🔐 Portal password reset requested for unknown/inactive account: ${email}`);
      return res.json(genericResponse);
    }

    const token = crypto.randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000); // 1 Stunde

    // DB speichert nur den SHA-256-Hash, der Klartext geht in den Mail-Link
    await pool.query(
      `UPDATE customer_portal_users SET reset_token = $1, reset_token_expires_at = $2 WHERE id = $3`,
      [hashToken(token), expiresAt, portalUser.id]
    );

    // Link funktioniert auf beiden Hosts: portal.ramboeck.it rendert das
    // Portal für jeden Pfad, app.ramboeck.it hat die /portal/*-Routen
    const base = process.env.PORTAL_URL || process.env.FRONTEND_URL || 'https://app.ramboeck.it';
    const resetUrl = `${base}/portal/reset-password?token=${token}`;

    emailService.sendEmail({
      to: portalUser.email,
      subject: 'Kundenportal: Passwort zurücksetzen',
      html: `
        <div style="font-family: sans-serif; max-width: 560px; margin: 0 auto;">
          <h2 style="color: #1f2937;">Passwort zurücksetzen</h2>
          <p>Hallo ${portalUser.name || ''},</p>
          <p>für Ihr Kundenportal-Konto wurde ein Zurücksetzen des Passworts angefordert.
             Klicken Sie auf den Button, um ein neues Passwort zu vergeben:</p>
          <p style="margin: 24px 0;">
            <a href="${resetUrl}" style="display: inline-block; background-color: #F27024; color: #ffffff; text-decoration: none; padding: 12px 28px; border-radius: 6px; font-weight: 600;">
              Neues Passwort vergeben
            </a>
          </p>
          <p style="font-size: 13px; color: #6b7280;">Der Link ist 1 Stunde gültig. Falls Sie das nicht angefordert haben, können Sie diese E-Mail ignorieren — Ihr Passwort bleibt unverändert.</p>
          <p style="font-size: 13px; color: #6b7280;">Falls der Button nicht funktioniert: <a href="${resetUrl}">${resetUrl}</a></p>
        </div>`,
      text: `Passwort zurücksetzen\n\nFür Ihr Kundenportal-Konto wurde ein Zurücksetzen des Passworts angefordert.\n\n${resetUrl}\n\nDer Link ist 1 Stunde gültig. Falls Sie das nicht angefordert haben, können Sie diese E-Mail ignorieren.`,
    }).catch(err => logger.error(`Portal reset mail failed: ${err.message}`));

    logger.info(`🔐 Portal password reset link issued for: ${portalUser.email}`);
    res.json(genericResponse);
  } catch (error) {
    logger.error('Portal password reset request error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Reset durchführen
router.post('/password-reset/confirm', authLimiter, async (req, res) => {
  try {
    const { token, password } = req.body;

    if (!token || typeof token !== 'string') {
      return res.status(400).json({ error: 'Token erforderlich' });
    }
    if (!password || typeof password !== 'string' || password.length < 8) {
      return res.status(400).json({ error: 'Passwort muss mindestens 8 Zeichen lang sein' });
    }

    const result = await pool.query(
      `SELECT cpu.id, cpu.email, cpu.reset_token_expires_at, cc.id as contact_id
       FROM customer_portal_users cpu
       LEFT JOIN customer_contacts cc ON cc.portal_user_id = cpu.id
       WHERE cpu.reset_token = $1`,
      [hashToken(token)]
    );

    if (result.rows.length === 0) {
      return res.status(400).json({ error: 'Ungültiger oder bereits verwendeter Link' });
    }

    const portalUser = result.rows[0];
    if (!portalUser.reset_token_expires_at || new Date(portalUser.reset_token_expires_at) < new Date()) {
      return res.status(400).json({ error: 'Der Link ist abgelaufen. Bitte fordern Sie einen neuen an.', expired: true });
    }

    const passwordHash = await bcrypt.hash(password, 10);

    await pool.query(
      `UPDATE customer_portal_users
       SET password_hash = $1, reset_token = NULL, reset_token_expires_at = NULL, updated_at = NOW()
       WHERE id = $2`,
      [passwordHash, portalUser.id]
    );

    // Gespiegelten Hash auf dem verknüpften Kontakt aktualisieren
    // (der Login nutzt bevorzugt customer_contacts.password_hash)
    if (portalUser.contact_id) {
      await pool.query(
        `UPDATE customer_contacts SET password_hash = $1 WHERE id = $2`,
        [passwordHash, portalUser.contact_id]
      );
    }

    logger.info(`✅ Portal password reset completed for: ${portalUser.email}`);
    res.json({ success: true, message: 'Ihr Passwort wurde geändert. Sie können sich jetzt anmelden.' });
  } catch (error) {
    logger.error('Portal password reset confirm error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ============================================================================
// TICKET ACTIONS
// ============================================================================

// Close ticket (customer can close their own tickets)
router.post('/tickets/:id/close', authenticateCustomerToken, async (req: CustomerAuthRequest, res: Response) => {
  try {
    const { id } = req.params;

    // Get the customer's service provider user_id
    const customerResult = await pool.query(
      'SELECT user_id FROM customers WHERE id = $1',
      [req.customerId]
    );
    const userId = customerResult.rows[0]?.user_id;

    // Verify ticket belongs to this customer and is not already closed
    const ticketResult = await pool.query(
      `SELECT id, status FROM tickets WHERE id = $1 AND customer_id = $2 AND user_id = $3`,
      [id, req.customerId, userId]
    );

    if (ticketResult.rows.length === 0) {
      return res.status(404).json({ error: 'Ticket not found' });
    }

    const ticket = ticketResult.rows[0];
    if (ticket.status === 'closed') {
      return res.status(400).json({ error: 'Ticket is already closed' });
    }

    // Close the ticket
    await pool.query(
      `UPDATE tickets SET status = 'closed', closed_at = NOW(), updated_at = NOW() WHERE id = $1`,
      [id]
    );

    // Add system comment
    const commentId = crypto.randomUUID();
    await pool.query(
      `INSERT INTO ticket_comments (id, ticket_id, customer_contact_id, content, is_internal, created_at)
       VALUES ($1, $2, $3, $4, FALSE, NOW())`,
      [commentId, id, req.contactId, '✅ Ticket wurde vom Kunden geschlossen.']
    );

    res.json({ success: true, message: 'Ticket closed successfully' });
  } catch (error) {
    logger.error('Close ticket error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Reopen ticket
router.post('/tickets/:id/reopen', authenticateCustomerToken, async (req: CustomerAuthRequest, res: Response) => {
  try {
    const { id } = req.params;

    // Get the customer's service provider user_id
    const customerResult = await pool.query(
      'SELECT user_id FROM customers WHERE id = $1',
      [req.customerId]
    );
    const userId = customerResult.rows[0]?.user_id;

    // Verify ticket belongs to this customer
    const ticketResult = await pool.query(
      `SELECT id, status FROM tickets WHERE id = $1 AND customer_id = $2 AND user_id = $3`,
      [id, req.customerId, userId]
    );

    if (ticketResult.rows.length === 0) {
      return res.status(404).json({ error: 'Ticket not found' });
    }

    const ticket = ticketResult.rows[0];
    if (ticket.status !== 'closed' && ticket.status !== 'resolved') {
      return res.status(400).json({ error: 'Ticket is not closed or resolved' });
    }

    // Reopen the ticket
    await pool.query(
      `UPDATE tickets SET status = 'open', closed_at = NULL, resolved_at = NULL, updated_at = NOW() WHERE id = $1`,
      [id]
    );

    // Add system comment
    const commentId = crypto.randomUUID();
    await pool.query(
      `INSERT INTO ticket_comments (id, ticket_id, customer_contact_id, content, is_internal, created_at)
       VALUES ($1, $2, $3, $4, FALSE, NOW())`,
      [commentId, id, req.contactId, '🔄 Ticket wurde vom Kunden wiedereröffnet.']
    );

    res.json({ success: true, message: 'Ticket reopened successfully' });
  } catch (error) {
    logger.error('Reopen ticket error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ============================================================================
// FILE ATTACHMENTS
// ============================================================================

// Upload attachment to ticket
router.post('/tickets/:id/attachments', authenticateCustomerToken, upload.array('files', 5), async (req: CustomerAuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const files = req.files as Express.Multer.File[];

    if (!files || files.length === 0) {
      return res.status(400).json({ error: 'No files uploaded' });
    }

    // Get the customer's service provider user_id
    const customerResult = await pool.query(
      'SELECT user_id FROM customers WHERE id = $1',
      [req.customerId]
    );
    const userId = customerResult.rows[0]?.user_id;

    // Verify ticket belongs to this customer
    const ticketResult = await pool.query(
      'SELECT id FROM tickets WHERE id = $1 AND customer_id = $2 AND user_id = $3',
      [id, req.customerId, userId]
    );

    if (ticketResult.rows.length === 0) {
      // Delete uploaded files since ticket doesn't exist
      for (const file of files) {
        fs.unlinkSync(file.path);
      }
      return res.status(404).json({ error: 'Ticket not found' });
    }

    // Save attachments to database
    const attachments = [];
    for (const file of files) {
      const attachmentId = crypto.randomUUID();
      const fileUrl = getFileUrl(file.filename);

      await pool.query(
        `INSERT INTO ticket_attachments (id, ticket_id, filename, file_url, file_size, mime_type, uploaded_by_contact_id, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())`,
        [attachmentId, id, file.originalname, fileUrl, file.size, file.mimetype, req.contactId]
      );

      attachments.push({
        id: attachmentId,
        filename: file.originalname,
        fileUrl,
        fileSize: file.size,
        mimeType: file.mimetype,
        createdAt: new Date().toISOString(),
      });
    }

    // Update ticket updated_at
    await pool.query('UPDATE tickets SET updated_at = NOW() WHERE id = $1', [id]);

    res.status(201).json({ success: true, attachments });
  } catch (error) {
    logger.error('Upload attachment error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Get attachments for ticket
router.get('/tickets/:id/attachments', authenticateCustomerToken, async (req: CustomerAuthRequest, res: Response) => {
  try {
    const { id } = req.params;

    // Get the customer's service provider user_id
    const customerResult = await pool.query(
      'SELECT user_id FROM customers WHERE id = $1',
      [req.customerId]
    );
    const userId = customerResult.rows[0]?.user_id;

    // Verify ticket belongs to this customer
    const ticketResult = await pool.query(
      'SELECT id FROM tickets WHERE id = $1 AND customer_id = $2 AND user_id = $3',
      [id, req.customerId, userId]
    );

    if (ticketResult.rows.length === 0) {
      return res.status(404).json({ error: 'Ticket not found' });
    }

    // Get attachments
    const attachmentsResult = await pool.query(
      `SELECT ta.*, COALESCE(cc.first_name || ' ' || cc.last_name, cc.last_name) as uploaded_by_name
       FROM ticket_attachments ta
       LEFT JOIN customer_contacts cc ON ta.uploaded_by_contact_id = cc.id
       WHERE ta.ticket_id = $1
       ORDER BY ta.created_at ASC`,
      [id]
    );

    const attachments = attachmentsResult.rows.map(a => ({
      id: a.id,
      filename: a.filename,
      fileUrl: a.file_url,
      fileSize: a.file_size,
      mimeType: a.mime_type,
      uploadedByName: a.uploaded_by_name || 'System',
      createdAt: a.created_at,
    }));

    res.json(attachments);
  } catch (error) {
    logger.error('Get attachments error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Delete attachment
router.delete('/tickets/:ticketId/attachments/:attachmentId', authenticateCustomerToken, async (req: CustomerAuthRequest, res: Response) => {
  try {
    const { ticketId, attachmentId } = req.params;

    // Get the customer's service provider user_id
    const customerResult = await pool.query(
      'SELECT user_id FROM customers WHERE id = $1',
      [req.customerId]
    );
    const userId = customerResult.rows[0]?.user_id;

    // Verify ticket belongs to this customer
    const ticketResult = await pool.query(
      'SELECT id FROM tickets WHERE id = $1 AND customer_id = $2 AND user_id = $3',
      [ticketId, req.customerId, userId]
    );

    if (ticketResult.rows.length === 0) {
      return res.status(404).json({ error: 'Ticket not found' });
    }

    // Get attachment and verify it was uploaded by this contact
    const attachmentResult = await pool.query(
      `SELECT ${TICKET_ATTACHMENT_COLUMNS} FROM ticket_attachments WHERE id = $1 AND ticket_id = $2 AND uploaded_by_contact_id = $3`,
      [attachmentId, ticketId, req.contactId]
    );

    if (attachmentResult.rows.length === 0) {
      return res.status(404).json({ error: 'Attachment not found or not authorized to delete' });
    }

    const attachment = attachmentResult.rows[0];

    // Delete file from disk
    const filename = path.basename(attachment.file_url);
    await deleteFile(filename);

    // Delete from database
    await pool.query('DELETE FROM ticket_attachments WHERE id = $1', [attachmentId]);

    res.json({ success: true, message: 'Attachment deleted' });
  } catch (error) {
    logger.error('Delete attachment error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ============================================================================
// CHANGE PASSWORD
// ============================================================================

// Change password (authenticated user)
router.post('/change-password', authenticateCustomerToken, async (req: CustomerAuthRequest, res: Response) => {
  try {
    const { currentPassword, newPassword } = req.body;

    if (!currentPassword || !newPassword) {
      return res.status(400).json({ error: 'Current password and new password are required' });
    }

    if (newPassword.length < 8) {
      return res.status(400).json({ error: 'New password must be at least 8 characters' });
    }

    // Get current password hash
    const contactResult = await pool.query(
      'SELECT password_hash FROM customer_contacts WHERE id = $1',
      [req.contactId]
    );

    if (contactResult.rows.length === 0) {
      return res.status(404).json({ error: 'Contact not found' });
    }

    const contact = contactResult.rows[0];

    // Verify current password
    const validPassword = await bcrypt.compare(currentPassword, contact.password_hash);
    if (!validPassword) {
      return res.status(401).json({ error: 'Current password is incorrect' });
    }

    // Hash new password and update
    const newPasswordHash = await bcrypt.hash(newPassword, 10);
    await pool.query(
      'UPDATE customer_contacts SET password_hash = $1 WHERE id = $2',
      [newPasswordHash, req.contactId]
    );

    res.json({ success: true, message: 'Password changed successfully' });
  } catch (error) {
    logger.error('Change password error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ============================================================================
// NOTIFICATION PREFERENCES
// ============================================================================

// Get notification preferences
router.get('/notification-preferences', authenticateCustomerToken, async (req: CustomerAuthRequest, res: Response) => {
  try {
    const result = await pool.query(
      `SELECT notify_ticket_created, notify_ticket_status_changed, notify_ticket_reply
       FROM customer_contacts WHERE id = $1`,
      [req.contactId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Contact not found' });
    }

    const prefs = result.rows[0];
    res.json({
      notifyTicketCreated: prefs.notify_ticket_created ?? true,
      notifyTicketStatusChanged: prefs.notify_ticket_status_changed ?? true,
      notifyTicketReply: prefs.notify_ticket_reply ?? true,
    });
  } catch (error) {
    logger.error('Get notification preferences error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Update notification preferences
router.put('/notification-preferences', authenticateCustomerToken, async (req: CustomerAuthRequest, res: Response) => {
  try {
    const { notifyTicketCreated, notifyTicketStatusChanged, notifyTicketReply } = req.body;

    await pool.query(
      `UPDATE customer_contacts SET
        notify_ticket_created = COALESCE($1, notify_ticket_created),
        notify_ticket_status_changed = COALESCE($2, notify_ticket_status_changed),
        notify_ticket_reply = COALESCE($3, notify_ticket_reply)
       WHERE id = $4`,
      [notifyTicketCreated, notifyTicketStatusChanged, notifyTicketReply, req.contactId]
    );

    res.json({ success: true, message: 'Notification preferences updated' });
  } catch (error) {
    logger.error('Update notification preferences error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ============================================================================
// SATISFACTION RATING
// ============================================================================

// Rate closed ticket
router.post('/tickets/:id/rate', authenticateCustomerToken, async (req: CustomerAuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const { rating, feedback } = req.body;

    if (!rating || rating < 1 || rating > 5) {
      return res.status(400).json({ error: 'Rating must be between 1 and 5' });
    }

    // Get the customer's service provider user_id
    const customerResult = await pool.query(
      'SELECT user_id FROM customers WHERE id = $1',
      [req.customerId]
    );
    const userId = customerResult.rows[0]?.user_id;

    // Verify ticket belongs to this customer and is closed/resolved
    const ticketResult = await pool.query(
      `SELECT id, status FROM tickets WHERE id = $1 AND customer_id = $2 AND user_id = $3`,
      [id, req.customerId, userId]
    );

    if (ticketResult.rows.length === 0) {
      return res.status(404).json({ error: 'Ticket not found' });
    }

    const ticket = ticketResult.rows[0];
    if (ticket.status !== 'closed' && ticket.status !== 'resolved') {
      return res.status(400).json({ error: 'Can only rate closed or resolved tickets' });
    }

    // Save rating (using a JSON field in the ticket for simplicity)
    await pool.query(
      `UPDATE tickets SET
        satisfaction_rating = $1,
        satisfaction_feedback = $2,
        updated_at = NOW()
       WHERE id = $3`,
      [rating, feedback || null, id]
    );

    res.json({ success: true, message: 'Thank you for your feedback!' });
  } catch (error) {
    logger.error('Rate ticket error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ========================================================================
// DEVICES (NinjaRMM Integration)
// ========================================================================

// Get devices for the customer's organization
router.get('/devices', authenticateCustomerToken, async (req: CustomerAuthRequest, res: Response) => {
  try {
    // Check permission
    const permissions = await getContactPermissions(req.contactId!);
    if (!permissions?.can_view_devices) {
      return res.status(403).json({ error: 'No permission to view devices' });
    }

    // Get customer's NinjaRMM organization ID
    const customerResult = await pool.query(
      'SELECT user_id, ninjarmm_organization_id, organization_id FROM customers WHERE id = $1',
      [req.customerId]
    );

    const customer = customerResult.rows[0];
    if (!customer) {
      return res.status(404).json({ error: 'Customer not found' });
    }

    // Manuell gepflegte Geraete (AS-2): auch OHNE NinjaOne sichtbar, nur
    // lesend und nur kundentaugliche Felder — interne Notizen, Lieferant,
    // Inventar-/Einkaufsdaten bleiben intern.
    const assetRows = customer.organization_id ? (await pool.query(
      `SELECT id, asset_type, name, manufacturer, model, serial_number, location, assigned_to,
              to_char(warranty_until, 'YYYY-MM-DD') AS warranty_until, ip_address, os_name, ninja_device_ref
         FROM assets
        WHERE customer_id = $1 AND organization_id = $2 AND deleted_at IS NULL AND status <> 'retired'
        ORDER BY name`,
      [req.customerId, customer.organization_id]
    )).rows : [];
    const assetByNinjaRef = new Map(assetRows.filter(a => a.ninja_device_ref).map(a => [a.ninja_device_ref, a]));

    const manualDevices = (seenNinjaRefs: Set<string>) => assetRows
      .filter(a => !a.ninja_device_ref || !seenNinjaRefs.has(a.ninja_device_ref))
      .map(a => ({
        id: `asset:${a.id}`,
        monitored: false,
        assetType: a.asset_type,
        displayName: a.name,
        systemName: a.name,
        deviceType: String(a.asset_type || 'other').toUpperCase(),
        osName: a.os_name,
        osVersion: a.os_name,
        lastContact: null,
        lastLoggedInUser: null,
        privateIp: a.ip_address,
        offline: false,
        notes: null,
        manufacturer: a.manufacturer,
        model: a.model,
        serialNumber: a.serial_number,
        location: a.location,
        assignedTo: a.assigned_to,
        warrantyUntil: a.warranty_until,
        openAlerts: 0,
      }));

    if (!customer.ninjarmm_organization_id) {
      return res.json({ success: true, data: manualDevices(new Set()) });
    }

    // Get devices for this organization
    const devicesResult = await pool.query(
      `SELECT d.id, d.ninja_device_id, d.ninja_id, d.display_name, d.system_name, d.dns_name,
              d.node_class, d.os_name, d.last_contact, d.last_logged_in_user,
              d.public_ip, d.private_ip, d.offline, d.notes, d.manufacturer, d.model, d.serial_number,
              d.device_data,
              (SELECT COUNT(*) FROM ninjarmm_alerts a WHERE a.device_id = d.id AND a.resolved = false) as open_alerts
       FROM ninjarmm_devices d
       WHERE d.user_id = $1 AND d.organization_id = $2
       ORDER BY d.offline ASC, d.display_name ASC`,
      [customer.user_id, customer.ninjarmm_organization_id]
    );

    const devices = devicesResult.rows.map(row => {
      // Parse device_data JSON for additional fields
      let deviceData: any = {};
      try {
        deviceData = typeof row.device_data === 'string' ? JSON.parse(row.device_data) : (row.device_data || {});
      } catch (e) {
        logger.error('Failed to parse device_data:', e);
      }

      // Extract OS details from device_data
      const osInfo = deviceData.os || {};
      const systemInfo = deviceData.system || {};
      const processorInfo = deviceData.processor || (deviceData.processors?.[0]) || {};
      const memoryInfo = deviceData.memory || {};

      // Build full OS version string
      let osVersion = osInfo.name || row.os_name || '';
      if (osInfo.buildNumber) {
        osVersion = `${osVersion} (Build ${osInfo.buildNumber})`;
      }

      // Get last boot time (various possible field names from NinjaRMM)
      const lastBoot = deviceData.lastBoot || deviceData.lastReboot ||
                       deviceData.system?.lastBoot || deviceData.os?.lastBootTime || null;

      return {
        id: row.id,
        ninjaId: row.ninja_id,
        // Gepflegter Name aus der Geraeteverwaltung gewinnt (gleiche Bezeichnung wie in der App)
        displayName: assetByNinjaRef.get(row.id)?.name || row.display_name || row.system_name || row.dns_name,
        systemName: row.system_name,
        deviceType: row.node_class,
        osName: row.os_name,
        osVersion: osVersion,
        osBuild: osInfo.buildNumber || null,
        osArchitecture: osInfo.architecture || null,
        lastBoot: lastBoot,
        lastContact: row.last_contact,
        lastLoggedInUser: row.last_logged_in_user,
        // Only show private IP to customers (they know their external IP)
        privateIp: row.private_ip,
        offline: row.offline,
        notes: row.notes,
        manufacturer: row.manufacturer || systemInfo.manufacturer,
        model: row.model || systemInfo.model,
        serialNumber: row.serial_number || systemInfo.serialNumber || systemInfo.biosSerialNumber,
        // Additional hardware info
        processorName: processorInfo.name || null,
        processorCores: processorInfo.cores || null,
        memoryGb: memoryInfo.capacity ? Math.round(memoryInfo.capacity / (1024 * 1024 * 1024)) : null,
        openAlerts: parseInt(row.open_alerts) || 0,
        monitored: true,
        // Gepflegte Zusatzinfos aus der Geraeteverwaltung (falls verknuepft)
        location: assetByNinjaRef.get(row.id)?.location ?? null,
        assignedTo: assetByNinjaRef.get(row.id)?.assigned_to ?? null,
        warrantyUntil: assetByNinjaRef.get(row.id)?.warranty_until ?? null,
      };
    });

    const seen = new Set<string>(devicesResult.rows.map(r => String(r.id)));
    res.json({ success: true, data: [...devices, ...manualDevices(seen)] });
  } catch (error) {
    logger.error('Get devices error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Etikett gescannt (AS-5): Label-Token → Gerätename für die Ticket-Vorbelegung.
// Nur Geräte des EIGENEN Kunden — fremde Etiketten liefern 404.
router.get('/devices/by-label/:token', authenticateCustomerToken, async (req: CustomerAuthRequest, res: Response) => {
  try {
    const token = String(req.params.token);
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(token)) return res.status(404).json({ error: 'Not found' });
    const r = await pool.query(
      `SELECT a.id, a.name, a.asset_tag
         FROM assets a
         JOIN customers c ON c.id = a.customer_id
        WHERE a.label_token = $1 AND a.customer_id = $2 AND a.deleted_at IS NULL
          AND a.organization_id = c.organization_id`,
      [token, req.customerId]
    );
    if (!r.rows[0]) return res.status(404).json({ error: 'Not found' });
    res.json({ success: true, data: { name: r.rows[0].name, assetTag: r.rows[0].asset_tag } });
  } catch (error) {
    logger.error('Portal device by label error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Get alerts for a specific device
router.get('/devices/:deviceId/alerts', authenticateCustomerToken, async (req: CustomerAuthRequest, res: Response) => {
  try {
    // Check permission
    const permissions = await getContactPermissions(req.contactId!);
    if (!permissions?.can_view_devices) {
      return res.status(403).json({ error: 'No permission to view devices' });
    }

    const { deviceId } = req.params;

    // Verify the device belongs to this customer's organization
    const customerResult = await pool.query(
      'SELECT user_id, ninjarmm_organization_id FROM customers WHERE id = $1',
      [req.customerId]
    );

    const customer = customerResult.rows[0];
    if (!customer?.ninjarmm_organization_id) {
      return res.status(404).json({ error: 'Device not found' });
    }

    // Get device and verify ownership
    const deviceResult = await pool.query(
      `SELECT id FROM ninjarmm_devices
       WHERE id = $1 AND user_id = $2 AND organization_id = $3`,
      [deviceId, customer.user_id, customer.ninjarmm_organization_id]
    );

    if (deviceResult.rows.length === 0) {
      return res.status(404).json({ error: 'Device not found' });
    }

    // Get recent alerts for this device (last 30 days, max 20)
    const alertsResult = await pool.query(
      `SELECT id, severity, priority, message, source_type, source_name,
              activity_time, created_at, resolved, resolved_at, status
       FROM ninjarmm_alerts
       WHERE device_id = $1 AND user_id = $2
         AND (activity_time > NOW() - INTERVAL '30 days' OR resolved = false)
       ORDER BY resolved ASC, activity_time DESC
       LIMIT 20`,
      [deviceId, customer.user_id]
    );

    const alerts = alertsResult.rows.map(row => ({
      id: row.id,
      severity: row.severity,
      priority: row.priority,
      message: row.message,
      sourceType: row.source_type,
      sourceName: row.source_name,
      activityTime: row.activity_time,
      createdAt: row.created_at,
      resolved: row.resolved,
      resolvedAt: row.resolved_at,
      status: row.status,
    }));

    res.json({ success: true, data: alerts });
  } catch (error) {
    logger.error('Get device alerts error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Get software for a specific device
router.get('/devices/:deviceId/software', authenticateCustomerToken, async (req: CustomerAuthRequest, res: Response) => {
  try {
    // Check permission
    const permissions = await getContactPermissions(req.contactId!);
    if (!permissions?.can_view_devices) {
      return res.status(403).json({ error: 'No permission to view devices' });
    }

    const { deviceId } = req.params;

    // Verify the device belongs to this customer's organization
    const customerResult = await pool.query(
      'SELECT user_id, ninjarmm_organization_id FROM customers WHERE id = $1',
      [req.customerId]
    );

    const customer = customerResult.rows[0];
    if (!customer?.ninjarmm_organization_id) {
      return res.status(404).json({ error: 'Device not found' });
    }

    // Get device and verify ownership
    const deviceResult = await pool.query(
      `SELECT id, system_name FROM ninjarmm_devices
       WHERE id = $1 AND user_id = $2 AND organization_id = $3`,
      [deviceId, customer.user_id, customer.ninjarmm_organization_id]
    );

    if (deviceResult.rows.length === 0) {
      return res.status(404).json({ error: 'Device not found' });
    }

    // Get software for this device
    const softwareResult = await pool.query(
      `SELECT id, name, publisher, version, install_date, size_bytes, created_at
       FROM ninjarmm_device_software
       WHERE device_id = $1
       ORDER BY name ASC`,
      [deviceId]
    );

    const software = softwareResult.rows.map(row => ({
      id: row.id,
      name: row.name,
      publisher: row.publisher,
      version: row.version,
      installDate: row.install_date,
      sizeBytes: row.size_bytes ? parseInt(row.size_bytes) : null,
    }));

    const lastFetched = softwareResult.rows.length > 0 ? softwareResult.rows[0].created_at : null;

    res.json({
      success: true,
      data: {
        deviceName: deviceResult.rows[0].system_name,
        software,
        lastFetched,
        count: software.length,
      },
    });
  } catch (error) {
    logger.error('Get device software error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Refresh software for a specific device (fetch from NinjaRMM)
router.post('/devices/:deviceId/software/refresh', authenticateCustomerToken, async (req: CustomerAuthRequest, res: Response) => {
  try {
    // Check permission
    const permissions = await getContactPermissions(req.contactId!);
    if (!permissions?.can_view_devices) {
      return res.status(403).json({ error: 'No permission to view devices' });
    }

    const { deviceId } = req.params;

    // Verify the device belongs to this customer's organization
    const customerResult = await pool.query(
      'SELECT user_id, ninjarmm_organization_id FROM customers WHERE id = $1',
      [req.customerId]
    );

    const customer = customerResult.rows[0];
    if (!customer?.ninjarmm_organization_id) {
      return res.status(404).json({ error: 'Device not found' });
    }

    // Get device and verify ownership
    const deviceResult = await pool.query(
      `SELECT id, ninja_id, system_name FROM ninjarmm_devices
       WHERE id = $1 AND user_id = $2 AND organization_id = $3`,
      [deviceId, customer.user_id, customer.ninjarmm_organization_id]
    );

    if (deviceResult.rows.length === 0) {
      return res.status(404).json({ error: 'Device not found' });
    }

    // Import the service function dynamically to avoid circular dependencies
    const { fetchAndStoreDeviceSoftware } = await import('../services/ninjarmmService');
    const software = await fetchAndStoreDeviceSoftware(customer.user_id, deviceId);

    res.json({
      success: true,
      data: {
        deviceName: deviceResult.rows[0].system_name,
        software,
        lastFetched: new Date(),
        count: software.length,
      },
    });
  } catch (error) {
    logger.error('Refresh device software error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ========================================================================
// DEVICE OS PATCHES (Windows Updates)
// ========================================================================

// Get OS patches for a specific device
router.get('/devices/:deviceId/os-patches', authenticateCustomerToken, async (req: CustomerAuthRequest, res: Response) => {
  try {
    // Check permission
    const permissions = await getContactPermissions(req.contactId!);
    if (!permissions?.can_view_devices) {
      return res.status(403).json({ error: 'No permission to view devices' });
    }

    const { deviceId } = req.params;

    // Verify the device belongs to this customer's organization
    const customerResult = await pool.query(
      'SELECT user_id, ninjarmm_organization_id FROM customers WHERE id = $1',
      [req.customerId]
    );

    const customer = customerResult.rows[0];
    if (!customer?.ninjarmm_organization_id) {
      return res.status(404).json({ error: 'Device not found' });
    }

    // Get device and verify ownership
    const deviceResult = await pool.query(
      `SELECT id, ninja_id, system_name FROM ninjarmm_devices
       WHERE id = $1 AND user_id = $2 AND organization_id = $3`,
      [deviceId, customer.user_id, customer.ninjarmm_organization_id]
    );

    if (deviceResult.rows.length === 0) {
      return res.status(404).json({ error: 'Device not found' });
    }

    // Import the service function
    const { getDeviceOSPatches } = await import('../services/ninjarmmService');
    const { installed, pending, lastFetched } = await getDeviceOSPatches(customer.user_id, deviceId);

    res.json({
      success: true,
      data: {
        deviceName: deviceResult.rows[0].system_name,
        installed,
        pending,
        lastFetched,
        installedCount: installed.length,
        pendingCount: pending.length,
      },
    });
  } catch (error) {
    logger.error('Get device OS patches error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Refresh OS patches for a specific device (fetch from NinjaRMM)
router.post('/devices/:deviceId/os-patches/refresh', authenticateCustomerToken, async (req: CustomerAuthRequest, res: Response) => {
  try {
    // Check permission
    const permissions = await getContactPermissions(req.contactId!);
    if (!permissions?.can_view_devices) {
      return res.status(403).json({ error: 'No permission to view devices' });
    }

    const { deviceId } = req.params;

    // Verify the device belongs to this customer's organization
    const customerResult = await pool.query(
      'SELECT user_id, ninjarmm_organization_id FROM customers WHERE id = $1',
      [req.customerId]
    );

    const customer = customerResult.rows[0];
    if (!customer?.ninjarmm_organization_id) {
      return res.status(404).json({ error: 'Device not found' });
    }

    // Get device and verify ownership
    const deviceResult = await pool.query(
      `SELECT id, ninja_id, system_name FROM ninjarmm_devices
       WHERE id = $1 AND user_id = $2 AND organization_id = $3`,
      [deviceId, customer.user_id, customer.ninjarmm_organization_id]
    );

    if (deviceResult.rows.length === 0) {
      return res.status(404).json({ error: 'Device not found' });
    }

    // Import the service function
    const { fetchAndStoreDeviceOSPatches } = await import('../services/ninjarmmService');
    const { installed, pending } = await fetchAndStoreDeviceOSPatches(customer.user_id, deviceId);

    res.json({
      success: true,
      data: {
        deviceName: deviceResult.rows[0].system_name,
        installed,
        pending,
        lastFetched: new Date(),
        installedCount: installed.length,
        pendingCount: pending.length,
      },
    });
  } catch (error) {
    logger.error('Refresh device OS patches error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ========================================================================
// INVOICES & QUOTES (sevDesk Integration)
// ========================================================================

// Get invoices for the customer
router.get('/invoices', authenticateCustomerToken, async (req: CustomerAuthRequest, res: Response) => {
  try {
    // Check permission
    const permissions = await getContactPermissions(req.contactId!);
    if (!permissions?.can_view_invoices) {
      return res.status(403).json({ error: 'No permission to view invoices' });
    }

    // Get customer's sevDesk customer ID
    const customerResult = await pool.query(
      'SELECT user_id, sevdesk_customer_id FROM customers WHERE id = $1',
      [req.customerId]
    );

    const customer = customerResult.rows[0];
    if (!customer) {
      return res.status(404).json({ error: 'Customer not found' });
    }

    if (!customer.sevdesk_customer_id) {
      return res.json({ success: true, data: [], message: 'No sevDesk customer linked' });
    }

    // Get sevDesk API token for the service provider
    const configResult = await pool.query(
      'SELECT api_token FROM sevdesk_config WHERE user_id = $1',
      [customer.user_id]
    );

    if (!configResult.rows[0]?.api_token) {
      return res.json({ success: true, data: [], message: 'sevDesk not configured' });
    }

    const apiToken = configResult.rows[0].api_token;

    // Fetch invoices from sevDesk API
    const response = await fetch(
      `https://my.sevdesk.de/api/v1/Invoice?contact[id]=${customer.sevdesk_customer_id}&contact[objectName]=Contact&embed=positions&limit=50`,
      {
        headers: {
          'Authorization': apiToken,
          'Content-Type': 'application/json',
        },
      }
    );

    if (!response.ok) {
      logger.error('sevDesk API error:', { status: response.status, body: await response.text() });
      return res.json({ success: true, data: [], message: 'Could not fetch invoices' });
    }

    const data = await response.json() as { objects?: any[] };
    const invoices = (data.objects || [])
      // Entwürfe (Status 100) sind interne Arbeitsstände — nie im Portal zeigen
      .filter((inv: any) => parseInt(inv.status) > 100)
      .map((inv: any) => {
      const totalNet = parseFloat(inv.sumNet || 0);
      const totalGross = parseFloat(inv.sumGross || 0);
      const sumTax = parseFloat(inv.sumTax || 0);
      // Calculate tax rate from net and tax amounts
      const taxRate = totalNet > 0 ? Math.round((sumTax / totalNet) * 100) : 19;

      return {
        id: inv.id,
        invoiceNumber: inv.invoiceNumber,
        invoiceDate: inv.invoiceDate,
        deliveryDate: inv.deliveryDate,
        status: parseInt(inv.status), // 100=Draft, 200=Delivered, 1000=Paid
        totalNet,
        totalGross,
        taxRate,
        currency: inv.currency || 'EUR',
        payDate: inv.payDate || null,
        header: inv.header,
      };
      });

    res.json({ success: true, data: invoices });
  } catch (error) {
    logger.error('Get invoices error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Get quotes/offers for the customer
router.get('/quotes', authenticateCustomerToken, async (req: CustomerAuthRequest, res: Response) => {
  try {
    // Check permission
    const permissions = await getContactPermissions(req.contactId!);
    if (!permissions?.can_view_quotes) {
      return res.status(403).json({ error: 'No permission to view quotes' });
    }

    // Get customer's sevDesk customer ID
    const customerResult = await pool.query(
      'SELECT user_id, sevdesk_customer_id FROM customers WHERE id = $1',
      [req.customerId]
    );

    const customer = customerResult.rows[0];
    if (!customer) {
      return res.status(404).json({ error: 'Customer not found' });
    }

    if (!customer.sevdesk_customer_id) {
      return res.json({ success: true, data: [], message: 'No sevDesk customer linked' });
    }

    // Get sevDesk API token for the service provider
    const configResult = await pool.query(
      'SELECT api_token FROM sevdesk_config WHERE user_id = $1',
      [customer.user_id]
    );

    if (!configResult.rows[0]?.api_token) {
      return res.json({ success: true, data: [], message: 'sevDesk not configured' });
    }

    const apiToken = configResult.rows[0].api_token;

    // Fetch quotes from sevDesk API (Order with status < 500 are quotes/offers)
    const response = await fetch(
      `https://my.sevdesk.de/api/v1/Order?contact[id]=${customer.sevdesk_customer_id}&contact[objectName]=Contact&embed=positions&limit=50`,
      {
        headers: {
          'Authorization': apiToken,
          'Content-Type': 'application/json',
        },
      }
    );

    if (!response.ok) {
      logger.error('sevDesk API error:', { status: response.status, body: await response.text() });
      return res.json({ success: true, data: [], message: 'Could not fetch quotes' });
    }

    const data = await response.json() as { objects?: any[] };
    const quotes = (data.objects || [])
      .filter((order: any) => parseInt(order.status) > 100 && parseInt(order.status) < 500) // Only sent quotes — no drafts, no confirmed orders
      .map((quote: any) => {
        const totalNet = parseFloat(quote.sumNet || 0);
        const totalGross = parseFloat(quote.sumGross || 0);
        const sumTax = parseFloat(quote.sumTax || 0);
        // Calculate tax rate from net and tax amounts
        const taxRate = totalNet > 0 ? Math.round((sumTax / totalNet) * 100) : 19;

        return {
          id: quote.id,
          orderNumber: quote.orderNumber,
          orderDate: quote.orderDate,
          status: parseInt(quote.status), // 100=Draft, 200=Delivered, 300=Accepted
          totalNet,
          totalGross,
          taxRate,
          currency: quote.currency || 'EUR',
          header: quote.header,
          validUntil: quote.deliveryDate,
        };
      });

    res.json({ success: true, data: quotes });
  } catch (error) {
    logger.error('Get quotes error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ========================================================================
// MFA (Two-Factor Authentication)
// ========================================================================

// Verify MFA code during login
router.post('/mfa/verify', authLimiter, async (req, res) => {
  try {
    const { mfaToken, code, trustDevice } = req.body;

    if (!mfaToken || !code) {
      return res.status(400).json({ error: 'MFA token and code required' });
    }

    // Verify the MFA token
    let decoded;
    try {
      decoded = jwt.verify(mfaToken, process.env.JWT_SECRET!) as {
        contactId: string;
        customerId: string;
        userId: string;
        mfaPending: boolean;
      };
    } catch {
      return res.status(401).json({ error: 'MFA session expired. Please login again.' });
    }

    if (!decoded.mfaPending) {
      return res.status(400).json({ error: 'Invalid MFA token' });
    }

    // Get contact's MFA secret
    const contactResult = await pool.query(
      `SELECT cc.*, c.name as customer_name FROM customer_contacts cc
       JOIN customers c ON cc.customer_id = c.id
       WHERE cc.id = $1`,
      [decoded.contactId]
    );

    const contact = contactResult.rows[0];
    if (!contact || !contact.mfa_secret) {
      return res.status(400).json({ error: 'MFA not configured' });
    }

    // Try TOTP code first
    let isValid = authenticator.verify({
      token: code,
      secret: contact.mfa_secret
    });

    // If TOTP fails, try recovery code
    if (!isValid && code.length === 8) {
      const recoveryCodes = contact.mfa_recovery_codes ? JSON.parse(contact.mfa_recovery_codes) : [];
      for (let i = 0; i < recoveryCodes.length; i++) {
        const match = await bcrypt.compare(code.toUpperCase(), recoveryCodes[i]);
        if (match) {
          recoveryCodes.splice(i, 1);
          await pool.query(
            'UPDATE customer_contacts SET mfa_recovery_codes = $1 WHERE id = $2',
            [JSON.stringify(recoveryCodes), decoded.contactId]
          );
          isValid = true;
          break;
        }
      }
    }

    if (!isValid) {
      return res.status(400).json({ error: 'Invalid verification code' });
    }

    const clientIP = req.ip || 'unknown'; // XFF[0] ist clientkontrolliert (nginx appendet) — req.ip via 'trust proxy'
    const userAgent = req.headers['user-agent'];

    // Log successful login
    securityService.logSuccessfulLogin(clientIP, `portal:${contact.email}`, contact.id);

    // Update last login
    await pool.query('UPDATE customer_contacts SET last_login = NOW() WHERE id = $1', [contact.id]);

    // Create trusted device if requested
    let deviceToken: string | undefined;
    if (trustDevice) {
      deviceToken = await createPortalTrustedDevice(decoded.contactId, userAgent, clientIP);
    }

    // Generate full session token
    const token = jwt.sign(
      {
        contactId: contact.id,
        customerId: contact.customer_id,
        userId: decoded.userId,
        type: 'customer_portal',
      },
      process.env.JWT_SECRET!,
      { expiresIn: '7d' }
    );

    res.json({
      success: true,
      token,
      deviceToken,
      contact: {
        id: contact.id,
        customerId: contact.customer_id,
        customerName: contact.customer_name,
        userId: decoded.userId,
        name: contact.name,
        email: contact.email,
        canCreateTickets: contact.can_create_tickets,
        canViewAllTickets: contact.can_view_all_tickets,
        canViewDevices: contact.can_view_devices ?? false,
        canViewInvoices: contact.can_view_invoices ?? false,
        canViewQuotes: contact.can_view_quotes ?? false,
      },
    });
  } catch (error) {
    logger.error('Portal MFA verify error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Get MFA status
router.get('/mfa/status', authenticateCustomerToken, async (req: CustomerAuthRequest, res: Response) => {
  try {
    const result = await pool.query(
      'SELECT mfa_enabled FROM customer_contacts WHERE id = $1',
      [req.contactId]
    );

    res.json({ enabled: result.rows[0]?.mfa_enabled ?? false });
  } catch (error) {
    logger.error('Get MFA status error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Setup MFA
router.post('/mfa/setup', authenticateCustomerToken, async (req: CustomerAuthRequest, res: Response) => {
  try {
    const contactResult = await pool.query(
      'SELECT email, mfa_enabled FROM customer_contacts WHERE id = $1',
      [req.contactId]
    );

    const contact = contactResult.rows[0];
    if (!contact) {
      return res.status(404).json({ error: 'Contact not found' });
    }

    if (contact.mfa_enabled) {
      return res.status(400).json({ error: 'MFA already enabled' });
    }

    // Generate new secret
    const secret = authenticator.generateSecret();

    // Store temporarily (not enabled yet)
    await pool.query(
      'UPDATE customer_contacts SET mfa_secret = $1 WHERE id = $2',
      [secret, req.contactId]
    );

    // Generate QR code
    const otpauth = authenticator.keyuri(contact.email, 'Kundenportal', secret);
    const qrCode = await QRCode.toDataURL(otpauth);

    // Generate recovery codes
    const recoveryCodes = Array.from({ length: 8 }, () =>
      crypto.randomUUID().replace(/-/g, '').substring(0, 8).toUpperCase()
    );

    res.json({
      secret,
      qrCode,
      recoveryCodes,
      manualEntryKey: secret
    });
  } catch (error) {
    logger.error('MFA setup error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Verify setup and enable MFA
router.post('/mfa/verify-setup', authenticateCustomerToken, async (req: CustomerAuthRequest, res: Response) => {
  try {
    const { code } = req.body;

    if (!code || code.length !== 6) {
      return res.status(400).json({ error: 'Invalid code' });
    }

    const contactResult = await pool.query(
      'SELECT mfa_secret, mfa_enabled FROM customer_contacts WHERE id = $1',
      [req.contactId]
    );

    const contact = contactResult.rows[0];
    if (!contact?.mfa_secret) {
      return res.status(400).json({ error: 'MFA setup not started' });
    }

    if (contact.mfa_enabled) {
      return res.status(400).json({ error: 'MFA already enabled' });
    }

    const isValid = authenticator.verify({
      token: code,
      secret: contact.mfa_secret
    });

    if (!isValid) {
      return res.status(400).json({ error: 'Invalid verification code' });
    }

    // Generate and store recovery codes
    const recoveryCodes = Array.from({ length: 8 }, () =>
      crypto.randomUUID().replace(/-/g, '').substring(0, 8).toUpperCase()
    );

    const hashedCodes = await Promise.all(
      recoveryCodes.map(code => bcrypt.hash(code, 10))
    );

    await pool.query(
      'UPDATE customer_contacts SET mfa_enabled = true, mfa_recovery_codes = $1 WHERE id = $2',
      [JSON.stringify(hashedCodes), req.contactId]
    );

    res.json({ success: true, message: 'MFA enabled successfully' });
  } catch (error) {
    logger.error('MFA verify setup error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Disable MFA
router.post('/mfa/disable', authenticateCustomerToken, async (req: CustomerAuthRequest, res: Response) => {
  try {
    const { password, code } = req.body;

    if (!password || !code) {
      return res.status(400).json({ error: 'Password and code required' });
    }

    const contactResult = await pool.query(
      'SELECT password_hash, mfa_secret, mfa_enabled FROM customer_contacts WHERE id = $1',
      [req.contactId]
    );

    const contact = contactResult.rows[0];
    if (!contact) {
      return res.status(404).json({ error: 'Contact not found' });
    }

    if (!contact.mfa_enabled) {
      return res.status(400).json({ error: 'MFA not enabled' });
    }

    // Verify password
    const validPassword = await bcrypt.compare(password, contact.password_hash);
    if (!validPassword) {
      return res.status(401).json({ error: 'Invalid password' });
    }

    // Verify TOTP code
    const isValid = authenticator.verify({
      token: code,
      secret: contact.mfa_secret
    });

    if (!isValid) {
      return res.status(400).json({ error: 'Invalid verification code' });
    }

    // Disable MFA and remove all trusted devices
    await pool.query(
      'UPDATE customer_contacts SET mfa_enabled = false, mfa_secret = NULL, mfa_recovery_codes = NULL WHERE id = $1',
      [req.contactId]
    );

    await pool.query(
      'DELETE FROM portal_trusted_devices WHERE contact_id = $1',
      [req.contactId]
    );

    res.json({ success: true, message: 'MFA disabled successfully' });
  } catch (error) {
    logger.error('MFA disable error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Get recovery codes count
router.get('/mfa/recovery-codes', authenticateCustomerToken, async (req: CustomerAuthRequest, res: Response) => {
  try {
    const result = await pool.query(
      'SELECT mfa_recovery_codes FROM customer_contacts WHERE id = $1',
      [req.contactId]
    );

    const codes = result.rows[0]?.mfa_recovery_codes;
    const remaining = codes ? JSON.parse(codes).length : 0;

    res.json({ remaining });
  } catch (error) {
    logger.error('Get recovery codes error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Regenerate recovery codes
router.post('/mfa/regenerate-recovery-codes', authenticateCustomerToken, async (req: CustomerAuthRequest, res: Response) => {
  try {
    const { password, code } = req.body;

    const contactResult = await pool.query(
      'SELECT password_hash, mfa_secret, mfa_enabled FROM customer_contacts WHERE id = $1',
      [req.contactId]
    );

    const contact = contactResult.rows[0];
    if (!contact?.mfa_enabled) {
      return res.status(400).json({ error: 'MFA not enabled' });
    }

    const validPassword = await bcrypt.compare(password, contact.password_hash);
    if (!validPassword) {
      return res.status(401).json({ error: 'Invalid password' });
    }

    const isValid = authenticator.verify({
      token: code,
      secret: contact.mfa_secret
    });

    if (!isValid) {
      return res.status(400).json({ error: 'Invalid verification code' });
    }

    const recoveryCodes = Array.from({ length: 8 }, () =>
      crypto.randomUUID().replace(/-/g, '').substring(0, 8).toUpperCase()
    );

    const hashedCodes = await Promise.all(
      recoveryCodes.map(code => bcrypt.hash(code, 10))
    );

    await pool.query(
      'UPDATE customer_contacts SET mfa_recovery_codes = $1 WHERE id = $2',
      [JSON.stringify(hashedCodes), req.contactId]
    );

    res.json({ success: true, recoveryCodes });
  } catch (error) {
    logger.error('Regenerate recovery codes error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Get trusted devices
router.get('/mfa/trusted-devices', authenticateCustomerToken, async (req: CustomerAuthRequest, res: Response) => {
  try {
    const result = await pool.query(
      `SELECT id, device_name, browser, os, ip_address, created_at, last_used_at, expires_at
       FROM portal_trusted_devices
       WHERE contact_id = $1 AND expires_at > NOW()
       ORDER BY last_used_at DESC`,
      [req.contactId]
    );

    res.json({
      devices: result.rows.map(row => ({
        id: row.id,
        deviceName: row.device_name,
        browser: row.browser,
        os: row.os,
        ipAddress: row.ip_address,
        createdAt: row.created_at,
        lastUsedAt: row.last_used_at,
        expiresAt: row.expires_at
      }))
    });
  } catch (error) {
    logger.error('Get trusted devices error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Remove trusted device
router.delete('/mfa/trusted-devices/:id', authenticateCustomerToken, async (req: CustomerAuthRequest, res: Response) => {
  try {
    const { id } = req.params;

    const result = await pool.query(
      'DELETE FROM portal_trusted_devices WHERE id = $1 AND contact_id = $2 RETURNING id',
      [id, req.contactId]
    );

    if (result.rowCount === 0) {
      return res.status(404).json({ error: 'Device not found' });
    }

    res.json({ success: true });
  } catch (error) {
    logger.error('Remove trusted device error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Remove all trusted devices
router.delete('/mfa/trusted-devices', authenticateCustomerToken, async (req: CustomerAuthRequest, res: Response) => {
  try {
    const result = await pool.query(
      'DELETE FROM portal_trusted_devices WHERE contact_id = $1',
      [req.contactId]
    );

    res.json({ success: true, count: result.rowCount });
  } catch (error) {
    logger.error('Remove all trusted devices error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ============================================================================
// PUSH NOTIFICATIONS
// ============================================================================

// Get VAPID public key
router.get('/push/vapid-public-key', (_req, res) => {
  const publicKey = process.env.VAPID_PUBLIC_KEY || '';
  const configured = !!(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY);
  res.json({ success: true, publicKey, configured });
});

// Subscribe to push notifications
router.post('/push/subscribe', authenticateCustomerToken, async (req: CustomerAuthRequest, res: Response) => {
  try {
    const { subscription, deviceName } = req.body;
    const contactId = req.contactId;

    if (!subscription || !subscription.endpoint || !subscription.keys) {
      return res.status(400).json({ error: 'Invalid subscription data' });
    }

    // Check if subscription already exists
    const existing = await pool.query(
      'SELECT id FROM push_subscriptions WHERE endpoint = $1',
      [subscription.endpoint]
    );

    if (existing.rows.length > 0) {
      // Update existing subscription
      await pool.query(
        `UPDATE push_subscriptions
         SET contact_id = $1, p256dh = $2, auth = $3, device_name = $4, last_used_at = NOW(), subscription_type = 'contact'
         WHERE endpoint = $5`,
        [contactId, subscription.keys.p256dh, subscription.keys.auth, deviceName, subscription.endpoint]
      );
      return res.json({ success: true, id: existing.rows[0].id });
    }

    // Create new subscription
    const id = crypto.randomUUID();
    await pool.query(
      `INSERT INTO push_subscriptions (id, contact_id, endpoint, p256dh, auth, device_name, subscription_type)
       VALUES ($1, $2, $3, $4, $5, $6, 'contact')`,
      [id, contactId, subscription.endpoint, subscription.keys.p256dh, subscription.keys.auth, deviceName]
    );

    // Update contact's push enabled preference
    await pool.query(
      'UPDATE customer_contacts SET push_enabled = true WHERE id = $1',
      [contactId]
    );

    res.json({ success: true, id });
  } catch (error) {
    logger.error('Portal push subscribe error:', error);
    res.status(500).json({ error: 'Failed to subscribe' });
  }
});

// Unsubscribe from push notifications
router.post('/push/unsubscribe', authenticateCustomerToken, async (req: CustomerAuthRequest, res: Response) => {
  try {
    const { endpoint } = req.body;

    if (!endpoint) {
      return res.status(400).json({ error: 'Endpoint is required' });
    }

    await pool.query(
      `DELETE FROM push_subscriptions WHERE endpoint = $1 AND subscription_type = 'contact'`,
      [endpoint]
    );

    res.json({ success: true });
  } catch (error) {
    logger.error('Portal push unsubscribe error:', error);
    res.status(500).json({ error: 'Failed to unsubscribe' });
  }
});

// Get user's push subscriptions
router.get('/push/subscriptions', authenticateCustomerToken, async (req: CustomerAuthRequest, res: Response) => {
  try {
    const result = await pool.query(
      `SELECT id, endpoint, device_name, created_at, last_used_at
       FROM push_subscriptions
       WHERE contact_id = $1 AND subscription_type = 'contact'
       ORDER BY last_used_at DESC NULLS LAST`,
      [req.contactId]
    );

    res.json({ success: true, data: result.rows });
  } catch (error) {
    logger.error('Get portal push subscriptions error:', error);
    res.status(500).json({ error: 'Failed to get subscriptions' });
  }
});

// Delete a specific subscription
router.delete('/push/subscriptions/:id', authenticateCustomerToken, async (req: CustomerAuthRequest, res: Response) => {
  try {
    const { id } = req.params;

    // Verify subscription belongs to this contact
    const result = await pool.query(
      `DELETE FROM push_subscriptions
       WHERE id = $1 AND contact_id = $2 AND subscription_type = 'contact'`,
      [id, req.contactId]
    );

    if (result.rowCount === 0) {
      return res.status(404).json({ error: 'Subscription not found' });
    }

    res.json({ success: true });
  } catch (error) {
    logger.error('Delete portal push subscription error:', error);
    res.status(500).json({ error: 'Failed to delete subscription' });
  }
});

// Get push notification preferences
router.get('/push/preferences', authenticateCustomerToken, async (req: CustomerAuthRequest, res: Response) => {
  try {
    const result = await pool.query(
      `SELECT push_enabled, push_on_ticket_reply, push_on_status_change
       FROM customer_contacts WHERE id = $1`,
      [req.contactId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Contact not found' });
    }

    const prefs = result.rows[0];
    res.json({
      success: true,
      data: {
        push_enabled: prefs.push_enabled ?? true,
        push_on_ticket_reply: prefs.push_on_ticket_reply ?? true,
        push_on_status_change: prefs.push_on_status_change ?? true,
      }
    });
  } catch (error) {
    logger.error('Get portal push preferences error:', error);
    res.status(500).json({ error: 'Failed to get preferences' });
  }
});

// Update push notification preferences
router.put('/push/preferences', authenticateCustomerToken, async (req: CustomerAuthRequest, res: Response) => {
  try {
    const { push_enabled, push_on_ticket_reply, push_on_status_change } = req.body;

    await pool.query(
      `UPDATE customer_contacts SET
        push_enabled = COALESCE($1, push_enabled),
        push_on_ticket_reply = COALESCE($2, push_on_ticket_reply),
        push_on_status_change = COALESCE($3, push_on_status_change)
       WHERE id = $4`,
      [push_enabled, push_on_ticket_reply, push_on_status_change, req.contactId]
    );

    res.json({ success: true });
  } catch (error) {
    logger.error('Update portal push preferences error:', error);
    res.status(500).json({ error: 'Failed to update preferences' });
  }
});

// Send test push notification
router.post('/push/test', authenticateCustomerToken, async (req: CustomerAuthRequest, res: Response) => {
  try {
    const webpush = await import('web-push');
    const VAPID_PUBLIC_KEY = process.env.VAPID_PUBLIC_KEY || '';
    const VAPID_PRIVATE_KEY = process.env.VAPID_PRIVATE_KEY || '';
    const VAPID_SUBJECT = process.env.VAPID_SUBJECT || 'mailto:admin@example.com';

    if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY) {
      return res.status(500).json({ error: 'Push notifications not configured' });
    }

    webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);

    const result = await pool.query(
      `SELECT endpoint, p256dh, auth FROM push_subscriptions
       WHERE contact_id = $1 AND subscription_type = 'contact'`,
      [req.contactId]
    );

    let sent = 0;
    let failed = 0;

    for (const row of result.rows) {
      try {
        await webpush.sendNotification(
          {
            endpoint: row.endpoint,
            keys: { p256dh: row.p256dh, auth: row.auth }
          },
          JSON.stringify({
            title: 'Test Benachrichtigung',
            body: 'Push-Benachrichtigungen funktionieren!',
            icon: '/pwa-192x192.png',
            data: { url: '/portal' }
          })
        );
        sent++;
      } catch (error: any) {
        if (error.statusCode === 404 || error.statusCode === 410) {
          // Remove expired subscription
          await pool.query(
            `DELETE FROM push_subscriptions WHERE endpoint = $1 AND subscription_type = 'contact'`,
            [row.endpoint]
          );
        }
        failed++;
      }
    }

    res.json({ success: true, sent, failed });
  } catch (error) {
    logger.error('Send portal test push error:', error);
    res.status(500).json({ error: 'Failed to send test notification' });
  }
});

// ========================================================================
// TIME REPORT (Sprint D - Stundentransparenz)
// ========================================================================

// Validation schema for time report query
const timeReportQuerySchema = z.object({
  month: z.string().regex(/^\d{4}-\d{2}$/, 'Format must be YYYY-MM').optional(),
});

// Get time report for customer (hours worked by month)
router.get('/time-report', authenticateCustomerToken, async (req: CustomerAuthRequest, res: Response) => {
  try {
    // Check permission
    const permissions = await getContactPermissions(req.contactId!);
    if (!permissions?.can_view_time_report) {
      return res.status(403).json({ error: 'No permission to view time report' });
    }

    const validation = timeReportQuerySchema.safeParse(req.query);
    if (!validation.success) {
      return res.status(400).json({ error: 'Invalid query parameters', details: validation.error.errors });
    }

    // Default to current month
    const now = new Date();
    const month = validation.data.month || `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const [year, monthNum] = month.split('-').map(Number);
    const startDate = new Date(year, monthNum - 1, 1);
    const endDate = new Date(year, monthNum, 0, 23, 59, 59, 999);

    const customerId = req.customerId;

    // Get time entries for this customer's projects
    // Only show entries with customer_visibility IN ('summary', 'detailed')
    // and entry_scope = 'customer_project'
    const result = await pool.query(
      `SELECT
         te.id,
         te.project_id,
         te.start_time,
         te.end_time,
         te.duration,
         te.description,
         te.is_billable,
         te.customer_visibility,
         p.name AS project_name,
         a.name AS activity_name
       FROM time_entries te
       JOIN projects p ON te.project_id = p.id
       LEFT JOIN activities a ON te.activity_id = a.id
       WHERE p.customer_id = $1
         AND te.entry_scope = 'customer_project'
         AND te.customer_visibility IN ('summary', 'detailed')
         AND te.start_time >= $2
         AND te.start_time <= $3
       ORDER BY te.start_time DESC`,
      [customerId, startDate.toISOString(), endDate.toISOString()]
    );

    // Calculate totals
    let totalSeconds = 0;
    let billableSeconds = 0;
    const byProject: Record<string, { projectId: string; projectName: string; hours: number; billableHours: number; entries: number }> = {};

    result.rows.forEach(row => {
      const duration = row.duration || 0;
      totalSeconds += duration;
      if (row.is_billable) {
        billableSeconds += duration;
      }

      const projectId = row.project_id;
      if (!byProject[projectId]) {
        byProject[projectId] = {
          projectId,
          projectName: row.project_name,
          hours: 0,
          billableHours: 0,
          entries: 0,
        };
      }
      byProject[projectId].hours += duration / 3600;
      if (row.is_billable) {
        byProject[projectId].billableHours += duration / 3600;
      }
      byProject[projectId].entries += 1;
    });

    // Build detailed entries list (only if customer_visibility = 'detailed')
    const detailedEntries = result.rows
      .filter(row => row.customer_visibility === 'detailed')
      .map(row => ({
        id: row.id,
        date: new Date(row.start_time).toISOString().split('T')[0],
        startTime: row.start_time,
        endTime: row.end_time,
        duration: row.duration,
        hours: (row.duration || 0) / 3600,
        projectName: row.project_name,
        activityName: row.activity_name,
        description: row.description,
        isBillable: row.is_billable,
      }));

    res.json({
      success: true,
      data: {
        month,
        totalHours: totalSeconds / 3600,
        billableHours: billableSeconds / 3600,
        byProject: Object.values(byProject).sort((a, b) => b.hours - a.hours),
        detailedEntries: detailedEntries.length > 0 ? detailedEntries : undefined,
        entryCount: result.rows.length,
      },
    });
  } catch (error) {
    logger.error('Get portal time report error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Get available months for time report
router.get('/time-report/months', authenticateCustomerToken, async (req: CustomerAuthRequest, res: Response) => {
  try {
    const permissions = await getContactPermissions(req.contactId!);
    if (!permissions?.can_view_time_report) {
      return res.status(403).json({ error: 'No permission to view time report' });
    }

    const customerId = req.customerId;

    // Get distinct year-month combinations
    const result = await pool.query(
      `SELECT DISTINCT
         EXTRACT(YEAR FROM te.start_time)::int AS year,
         EXTRACT(MONTH FROM te.start_time)::int AS month
       FROM time_entries te
       JOIN projects p ON te.project_id = p.id
       WHERE p.customer_id = $1
         AND te.entry_scope = 'customer_project'
         AND te.customer_visibility IN ('summary', 'detailed')
       ORDER BY year DESC, month DESC
       LIMIT 24`,
      [customerId]
    );

    res.json({
      success: true,
      data: result.rows.map(row => ({
        year: row.year,
        month: row.month,
        label: `${row.year}-${String(row.month).padStart(2, '0')}`,
      })),
    });
  } catch (error) {
    logger.error('Get portal time report months error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ========================================================================
// CONTRACT (Sprint D - Vertragsansicht)
// ========================================================================

// Get active contract for customer
router.get('/contract', authenticateCustomerToken, async (req: CustomerAuthRequest, res: Response) => {
  try {
    const permissions = await getContactPermissions(req.contactId!);
    if (!permissions?.can_view_contract) {
      return res.status(403).json({ error: 'No permission to view contract' });
    }

    const customerId = req.customerId;

    // Get active contract for this customer.
    // ⚠️ Echte Spaltennamen (Regel 7): included_hours_monthly und
    // sla_response_hours — die vorher selektierten monthly_hours/
    // sla_response_time_hours/notes existieren nicht, die Query lief
    // in einen SQL-Fehler und das Portal zeigte nie einen Vertrag.
    const contractResult = await pool.query(
      `SELECT
         c.id,
         c.name,
         c.start_date,
         c.end_date,
         c.included_hours_monthly AS monthly_hours,
         c.hourly_rate,
         c.status,
         c.sla_response_hours AS sla_response_time_hours
       FROM contracts c
       WHERE c.customer_id = $1
         AND c.status = 'active'
         AND (c.end_date IS NULL OR c.end_date >= NOW())
       ORDER BY c.created_at DESC
       LIMIT 1`,
      [customerId]
    );

    if (contractResult.rows.length === 0) {
      return res.json({
        success: true,
        data: null,
        message: 'No active contract found',
      });
    }

    const contract = contractResult.rows[0];

    // Calculate hours used this month
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);

    const hoursResult = await pool.query(
      `SELECT COALESCE(SUM(te.duration), 0) AS total_seconds
       FROM time_entries te
       JOIN projects p ON te.project_id = p.id
       WHERE p.customer_id = $1
         AND te.entry_scope = 'customer_project'
         AND te.is_billable = true
         AND te.start_time >= $2
         AND te.start_time <= $3`,
      [customerId, monthStart.toISOString(), monthEnd.toISOString()]
    );

    const usedHoursThisMonth = parseInt(hoursResult.rows[0].total_seconds, 10) / 3600;

    res.json({
      success: true,
      data: {
        id: contract.id,
        name: contract.name,
        startDate: contract.start_date,
        endDate: contract.end_date,
        monthlyHours: contract.monthly_hours,
        usedHoursThisMonth: Math.round(usedHoursThisMonth * 100) / 100,
        remainingHours: contract.monthly_hours ? Math.max(0, contract.monthly_hours - usedHoursThisMonth) : null,
        hourlyRate: contract.hourly_rate,
        status: contract.status,
        slaResponseTimeHours: contract.sla_response_time_hours,
      },
    });
  } catch (error) {
    logger.error('Get portal contract error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ========================================================================
// License / Subscription Overview (for MSP/reseller customers)
// ========================================================================

// Get licenses/subscriptions for customer (from invoice line items)
router.get('/licenses', authenticateCustomerToken, async (req: CustomerAuthRequest, res: Response) => {
  try {
    const customerId = req.customerId;

    const permissions = await getContactPermissions(req.contactId!);
    if (!permissions?.can_view_licenses) {
      return res.status(403).json({ error: 'Not allowed to view licenses' });
    }

    // ⚠️ EK-Preis-Schutz (Entscheidung 6.9.2026): total_price/unit_price sind
    // die EINKAUFSPREISE der Distributoren-Rechnungen und dürfen NIEMALS ins
    // Portal. Alle Beträge hier kommen ausschließlich aus dem VK-Preis:
    // COALESCE(li.resell_price, customer_product_prices.resell_price) —
    // fester angebotener Preis pro Einheit, gepflegt im LineItemReview.
    // Positionen ohne VK-Preis liefern NULL → Portal zeigt „—".
    const effectiveVk = `COALESCE(li.resell_price, cpp.resell_price)`;
    const cppJoin = `
      LEFT JOIN customer_product_prices cpp
        ON cpp.organization_id = li.organization_id
       AND cpp.customer_id = li.customer_id
       AND cpp.product_key = COALESCE(NULLIF(li.product_sku, ''), LOWER(li.description))`;

    // Get all line items assigned to this customer (billed and included)
    // grouped by product description, with contract info
    const productsResult = await pool.query(`
      SELECT
        li.description,
        li.product_sku,
        li.item_type,
        li.contract_id,
        c.name AS contract_name,
        SUM(li.quantity) AS total_quantity,
        SUM(CASE WHEN ${effectiveVk} IS NOT NULL
                 THEN COALESCE(li.quantity, 1) * ${effectiveVk} END) AS resell_amount,
        COUNT(DISTINCT li.id) AS line_count,
        MIN(pi.received_at) AS first_seen,
        MAX(pi.received_at) AS last_seen,
        ARRAY_AGG(DISTINCT pi.sender_name) FILTER (WHERE pi.sender_name IS NOT NULL) AS vendors,
        MAX(li.rebilling_status) AS status
      FROM invoice_line_items li
      JOIN processed_invoices pi ON pi.id = li.processed_invoice_id
      LEFT JOIN contracts c ON c.id = li.contract_id
      ${cppJoin}
      WHERE li.customer_id = $1
        AND li.rebilling_status IN ('billed', 'included')
      GROUP BY li.description, li.product_sku, li.item_type, li.contract_id, c.name
      ORDER BY MAX(pi.received_at) DESC
    `, [customerId]);

    // Get monthly totals for last 6 months (VK only)
    const monthlyResult = await pool.query(`
      SELECT
        DATE_TRUNC('month', pi.received_at) AS month,
        SUM(CASE WHEN ${effectiveVk} IS NOT NULL
                 THEN COALESCE(li.quantity, 1) * ${effectiveVk} END) AS resell_amount,
        COUNT(DISTINCT li.id) AS item_count
      FROM invoice_line_items li
      JOIN processed_invoices pi ON pi.id = li.processed_invoice_id
      ${cppJoin}
      WHERE li.customer_id = $1
        AND li.rebilling_status IN ('billed', 'included')
        AND pi.received_at >= NOW() - INTERVAL '6 months'
      GROUP BY DATE_TRUNC('month', pi.received_at)
      ORDER BY month DESC
    `, [customerId]);

    // Summary: „Monatliche Kosten" = jüngster Monat mit Belegen (VK),
    // nicht die Alltime-Summe — die wäre für den Kunden irreführend.
    const summaryResult = await pool.query(`
      SELECT
        COUNT(DISTINCT li.description) AS unique_products,
        SUM(CASE WHEN li.rebilling_status = 'billed' AND ${effectiveVk} IS NOT NULL
                 AND DATE_TRUNC('month', pi.received_at) = latest.month
                 THEN COALESCE(li.quantity, 1) * ${effectiveVk} END) AS billed_amount,
        SUM(CASE WHEN li.rebilling_status = 'included' AND ${effectiveVk} IS NOT NULL
                 AND DATE_TRUNC('month', pi.received_at) = latest.month
                 THEN COALESCE(li.quantity, 1) * ${effectiveVk} END) AS included_amount
      FROM invoice_line_items li
      JOIN processed_invoices pi ON pi.id = li.processed_invoice_id
      ${cppJoin}
      CROSS JOIN (
        SELECT DATE_TRUNC('month', MAX(pi2.received_at)) AS month
        FROM invoice_line_items li2
        JOIN processed_invoices pi2 ON pi2.id = li2.processed_invoice_id
        WHERE li2.customer_id = $1 AND li2.rebilling_status IN ('billed', 'included')
      ) latest
      WHERE li.customer_id = $1
        AND li.rebilling_status IN ('billed', 'included')
    `, [customerId]);

    const summary = summaryResult.rows[0] || {};
    const toAmount = (v: unknown): number | null =>
      v === null || v === undefined ? null : parseFloat(String(v));

    res.json({
      success: true,
      data: {
        products: productsResult.rows.map(row => ({
          description: row.description,
          productSku: row.product_sku,
          // 'hardware' wird im Portal getrennt von Lizenzen/Abos gelistet
          itemType: row.item_type || null,
          contractId: row.contract_id,
          contractName: row.contract_name,
          totalQuantity: parseInt(row.total_quantity) || 0,
          // NUR VK — null, wenn (noch) kein Preis hinterlegt ist
          totalAmount: toAmount(row.resell_amount),
          lineCount: parseInt(row.line_count) || 0,
          firstSeen: row.first_seen,
          lastSeen: row.last_seen,
          vendors: row.vendors || [],
          isIncluded: row.status === 'included',
        })),
        monthlyBreakdown: monthlyResult.rows.map(row => ({
          month: row.month,
          totalAmount: toAmount(row.resell_amount),
          itemCount: parseInt(row.item_count) || 0,
        })),
        summary: {
          uniqueProducts: parseInt(summary.unique_products) || 0,
          billedAmount: toAmount(summary.billed_amount),
          includedAmount: toAmount(summary.included_amount),
          totalAmount: toAmount(summary.billed_amount),
        },
      },
    });
  } catch (error) {
    logger.error('Get portal licenses error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ========================================================================
// Lizenz-Self-Service: Kunde fragt Lizenzänderungen an (Sprint J)
// Workflow: pending → approved/rejected → completed. Provisionierung
// passiert manuell beim Distributor — der Admin bestätigt hier nur.
// ========================================================================

const licenseRequestSchema = z.object({
  requestType: z.enum(['increase', 'decrease', 'new', 'cancel']),
  productDescription: z.string().min(1).max(500),
  productSku: z.string().max(200).nullable().optional(),
  currentQuantity: z.number().int().min(0).max(100000).nullable().optional(),
  requestedQuantity: z.number().int().min(0).max(100000).nullable().optional(),
  note: z.string().max(2000).optional(),
});

const LICENSE_REQUEST_COLUMNS = `
  id, request_type, product_description, product_sku,
  current_quantity, requested_quantity, note,
  status, admin_note, created_at, decided_at
`;

// POST /license-requests — neue Anfrage aus dem Portal
router.post('/license-requests', authenticateCustomerToken, async (req: CustomerAuthRequest, res: Response) => {
  try {
    const permissions = await getContactPermissions(req.contactId!);
    if (!permissions?.can_view_licenses) {
      return res.status(403).json({ error: 'Not allowed to view licenses' });
    }

    const validation = licenseRequestSchema.safeParse(req.body);
    if (!validation.success) {
      return res.status(400).json({ error: 'Ungültige Anfrage', details: validation.error.errors });
    }
    const data = validation.data;

    // Neuanlage/Erhöhung ohne Zielmenge ergibt keinen bearbeitbaren Auftrag
    if ((data.requestType === 'increase' || data.requestType === 'new') && !data.requestedQuantity) {
      return res.status(400).json({ error: 'Bitte eine gewünschte Anzahl angeben.' });
    }

    const customerResult = await pool.query(
      `SELECT c.name, c.organization_id FROM customers c WHERE c.id = $1`,
      [req.customerId]
    );
    const organizationId = customerResult.rows[0]?.organization_id;
    const customerName = customerResult.rows[0]?.name;
    if (!organizationId) {
      return res.status(404).json({ error: 'Customer not found' });
    }

    // Spam-Bremse: max. 20 offene Anfragen pro Kunde
    const openCount = await pool.query(
      `SELECT COUNT(*)::int AS cnt FROM license_requests WHERE customer_id = $1 AND status = 'pending'`,
      [req.customerId]
    );
    if (openCount.rows[0].cnt >= 20) {
      return res.status(429).json({ error: 'Zu viele offene Anfragen — bitte warten Sie auf die Bearbeitung.' });
    }

    // Requester-Identität auflösen (beide Portal-Identitäten möglich)
    const requesterResult = await pool.query(
      `SELECT COALESCE(cc.first_name || ' ' || cc.last_name, cc.last_name, cpu.name) AS name,
              COALESCE(cc.email, cpu.email) AS email
       FROM (SELECT 1) x
       LEFT JOIN customer_contacts cc ON cc.id = $1
       LEFT JOIN customer_portal_users cpu ON cpu.id = $1`,
      [req.contactId]
    );
    const requester = requesterResult.rows[0] || {};

    const insertResult = await pool.query(
      `INSERT INTO license_requests (
         organization_id, customer_id, requested_by_id, requested_by_name, requested_by_email,
         request_type, product_description, product_sku, current_quantity, requested_quantity, note
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       RETURNING ${LICENSE_REQUEST_COLUMNS}`,
      [
        organizationId, req.customerId, req.contactId,
        requester.name ?? null, requester.email ?? null,
        data.requestType, data.productDescription, data.productSku ?? null,
        data.currentQuantity ?? null, data.requestedQuantity ?? null, data.note ?? null,
      ]
    );
    const request = insertResult.rows[0];

    // Org-Admins benachrichtigen (E-Mail + Push, best effort)
    notifyAdminsAboutLicenseRequest(organizationId, customerName, request, requester.name)
      .catch(err => logger.error(`Lizenz-Anfrage-Benachrichtigung fehlgeschlagen: ${err.message}`));

    res.status(201).json({ success: true, data: toLicenseRequestApi(request) });
  } catch (error) {
    logger.error('Create license request error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /license-requests — eigene Anfragen des Kunden (neueste zuerst)
router.get('/license-requests', authenticateCustomerToken, async (req: CustomerAuthRequest, res: Response) => {
  try {
    const permissions = await getContactPermissions(req.contactId!);
    if (!permissions?.can_view_licenses) {
      return res.status(403).json({ error: 'Not allowed to view licenses' });
    }

    const result = await pool.query(
      `SELECT ${LICENSE_REQUEST_COLUMNS} FROM license_requests
       WHERE customer_id = $1
       ORDER BY created_at DESC
       LIMIT 50`,
      [req.customerId]
    );
    res.json({ success: true, data: result.rows.map(toLicenseRequestApi) });
  } catch (error) {
    logger.error('Get license requests error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

const LICENSE_REQUEST_TYPE_LABELS: Record<string, string> = {
  increase: 'Lizenzen aufstocken',
  decrease: 'Lizenzen reduzieren',
  new: 'Neues Produkt',
  cancel: 'Kündigung',
};

function toLicenseRequestApi(row: any) {
  return {
    id: row.id,
    requestType: row.request_type,
    productDescription: row.product_description,
    productSku: row.product_sku,
    currentQuantity: row.current_quantity !== null ? Number(row.current_quantity) : null,
    requestedQuantity: row.requested_quantity !== null ? Number(row.requested_quantity) : null,
    note: row.note,
    status: row.status,
    adminNote: row.admin_note,
    createdAt: row.created_at,
    decidedAt: row.decided_at,
  };
}

async function notifyAdminsAboutLicenseRequest(
  organizationId: string,
  customerName: string,
  request: any,
  requesterName?: string | null
) {
  const admins = await pool.query(
    `SELECT u.id, u.email, u.username
     FROM organization_members om
     JOIN users u ON u.id = om.user_id
     WHERE om.organization_id = $1 AND om.role IN ('owner', 'admin')
       AND u.email IS NOT NULL AND u.email <> ''`,
    [organizationId]
  );
  if (admins.rows.length === 0) return;

  const typeLabel = LICENSE_REQUEST_TYPE_LABELS[request.request_type] || request.request_type;
  const qtyText = request.requested_quantity !== null
    ? (request.current_quantity !== null
        ? ` (${request.current_quantity} → ${request.requested_quantity})`
        : ` (${request.requested_quantity}×)`)
    : '';
  const summary = `${customerName}: ${typeLabel} — ${request.product_description}${qtyText}`;
  const baseUrl = process.env.FRONTEND_URL || 'https://app.ramboeck.it';
  const link = `${baseUrl}/crm/customers`;

  for (const admin of admins.rows) {
    const { sendPushToUser } = await import('../services/pushNotifications');
    await sendPushToUser(admin.id, {
      title: 'Lizenz-Anfrage',
      body: summary,
      tag: 'license-request',
      data: { url: '/crm/customers', type: 'license_request' },
    }).catch(() => { /* Push ist best effort */ });

    await emailService.sendEmail({
      to: admin.email,
      subject: `RamboFlow: Lizenz-Anfrage von ${customerName}`,
      html: `<p>Hallo ${escapeHtml(admin.username)},</p>
        <p><strong>${escapeHtml(customerName)}</strong>${requesterName ? ` (${escapeHtml(requesterName)})` : ''} hat über das Kundenportal eine Lizenz-Anfrage gestellt:</p>
        <p style="background:#f5f5f5;padding:12px 16px;border-radius:8px;">
          <strong>${typeLabel}</strong><br/>
          ${escapeHtml(request.product_description)}${escapeHtml(qtyText)}
          ${request.note ? `<br/><em>„${escapeHtml(request.note)}"</em>` : ''}
        </p>
        <p><a href="${link}" style="display:inline-block;background-color:#F27024;color:#ffffff;text-decoration:none;padding:10px 24px;border-radius:6px;font-weight:600;">Im CRM prüfen (Kunde → Lizenzen)</a></p>`,
      text: `Hallo ${admin.username},\n\n${customerName}${requesterName ? ` (${requesterName})` : ''} hat über das Kundenportal eine Lizenz-Anfrage gestellt:\n\n${typeLabel}\n${request.product_description}${qtyText}\n${request.note ? `\nNotiz: ${request.note}` : ''}\n\n${link}`,
    }).catch(err => logger.error(`Lizenz-Anfrage-Mail an ${admin.email} fehlgeschlagen: ${err.message}`));
  }

  logger.info(`Lizenz-Anfrage: ${admins.rows.length} Admin(s) benachrichtigt (${summary})`);
}

export default router;
