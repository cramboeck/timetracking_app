import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { pool } from '../config/database';
import { logger } from '../utils/logger';
import { emailDomainOf, isFreemailDomain } from '../utils/freemail';
import { createRegistrationToken, verifyRegistrationToken } from '../utils/registrationToken';
import { emailService } from './emailService';
import { syncContactForPortalUser } from './portalContactSync';

/**
 * Selbstregistrierung im Kundenportal.
 *
 * Ablauf: Name + Mailadresse eingeben → gehört die Domain GENAU EINEM Kunden
 * UND ist sie dort ausdrücklich für die Selbstregistrierung freigegeben, geht
 * ein Bestätigungslink an genau diese Adresse. Erst der Klick darauf (Beweis:
 * das Postfach gehört der Person) legt den Zugang an — mit Minimalrechten
 * (nur eigene Anfragen). Das Team bekommt eine Info-Mail.
 *
 * Die Antwort an den Browser ist IMMER gleich, egal ob die Domain bekannt ist
 * (keine Auskunft darüber, welche Firmen unsere Kunden sind).
 */

export type RegistrationRequestOutcome =
  | 'sent'
  | 'already_registered'
  | 'not_allowed'
  | 'invalid'
  | 'mail_failed';

interface TrustedDomain {
  domainId: string;
  domain: string;
  customerId: string;
  customerName: string;
  organizationId: string;
  createdBy: string | null;
}

function portalBaseUrl(): string {
  return (process.env.PORTAL_URL || process.env.FRONTEND_URL || 'http://localhost:5173').replace(/\/$/, '');
}

function normalizeName(name: string): string {
  return name.replace(/\s+/g, ' ').trim().slice(0, 120);
}

/** Grund für das Server-Log (nie an den Browser): hilft beim Einrichten. */
async function explainRejection(domain: string): Promise<string> {
  if (isFreemailDomain(domain)) return 'öffentlicher Mail-Anbieter';
  const r = await pool.query(
    `SELECT ced.allow_self_registration, c.name, c.deleted_at
       FROM customer_email_domains ced
       LEFT JOIN customers c ON c.id = ced.customer_id
      WHERE LOWER(TRIM(ced.domain)) = $1`,
    [domain]
  );
  if (r.rows.length === 0) return 'Domain bei keinem Kunden hinterlegt (Kunde → „E-Mail-Domains verwalten“)';
  const allowed = r.rows.filter(row => row.allow_self_registration === true);
  if (allowed.length === 0) {
    return `bei ${r.rows.map(row => `„${row.name ?? '?'}“`).join(', ')} hinterlegt, aber Schalter „Selbstregistrierung“ ist aus`;
  }
  const active = allowed.filter(row => !row.deleted_at);
  if (active.length === 0) return `freigegeben bei ${allowed.map(row => `„${row.name ?? '?'}“`).join(', ')}, Kunde ist aber gelöscht`;
  return `bei mehreren Kunden freigegeben (${active.map(row => `„${row.name}“`).join(', ')}) – Zuordnung nicht eindeutig`;
}

/** Freigegebene Domain → genau ein Kunde. Mehrdeutig oder nicht freigegeben → null. */
async function findTrustedDomain(domain: string): Promise<TrustedDomain | null> {
  if (isFreemailDomain(domain)) return null;
  const r = await pool.query(
    `SELECT ced.id, ced.domain, ced.customer_id, ced.organization_id, ced.created_by, c.name AS customer_name
       FROM customer_email_domains ced
       JOIN customers c ON c.id = ced.customer_id AND c.deleted_at IS NULL
      WHERE LOWER(TRIM(ced.domain)) = $1 AND ced.allow_self_registration = true
      LIMIT 2`,
    [domain]
  );
  if (r.rows.length !== 1) return null;
  const row = r.rows[0];
  return {
    domainId: row.id,
    domain: row.domain,
    customerId: row.customer_id,
    customerName: row.customer_name,
    organizationId: row.organization_id,
    createdBy: row.created_by,
  };
}

async function findTrustedDomainById(domainId: string): Promise<TrustedDomain | null> {
  const r = await pool.query(
    `SELECT ced.id, ced.domain, ced.customer_id, ced.organization_id, ced.created_by, c.name AS customer_name
       FROM customer_email_domains ced
       JOIN customers c ON c.id = ced.customer_id AND c.deleted_at IS NULL
      WHERE ced.id = $1 AND ced.allow_self_registration = true`,
    [domainId]
  );
  const row = r.rows[0];
  if (!row) return null;
  return {
    domainId: row.id,
    domain: row.domain,
    customerId: row.customer_id,
    customerName: row.customer_name,
    organizationId: row.organization_id,
    createdBy: row.created_by,
  };
}

async function existingPortalUser(organizationId: string, email: string): Promise<boolean> {
  const r = await pool.query(
    `SELECT 1 FROM customer_portal_users
      WHERE organization_id = $1 AND LOWER(email) = LOWER($2)
      LIMIT 1`,
    [organizationId, email]
  );
  return r.rows.length > 0;
}

export async function requestRegistration(rawEmail: string, rawName: string): Promise<RegistrationRequestOutcome> {
  const email = rawEmail.trim().toLowerCase();
  const name = normalizeName(rawName);
  const domain = emailDomainOf(email);
  if (!domain || !name) return 'invalid';

  const trusted = await findTrustedDomain(domain);
  if (!trusted) {
    logger.info(`🔐 Portal-Selbstregistrierung abgelehnt: @${domain} – ${await explainRejection(domain)}`);
    return 'not_allowed';
  }

  if (await existingPortalUser(trusted.organizationId, email)) {
    await emailService.sendPortalAlreadyRegisteredEmail({
      to: email, name, loginUrl: `${portalBaseUrl()}/portal`, organizationId: trusted.organizationId,
    });
    return 'already_registered';
  }

  const token = createRegistrationToken({ email, name, domainId: trusted.domainId });
  if (!token) {
    logger.error('Portal-Selbstregistrierung: JWT_SECRET fehlt – kein Link erzeugt');
    return 'mail_failed';
  }
  const ok = await emailService.sendPortalRegistrationEmail({
    to: email,
    name,
    customerName: trusted.customerName,
    url: `${portalBaseUrl()}/portal/registrieren?token=${encodeURIComponent(token)}`,
    organizationId: trusted.organizationId,
  });
  logger.info(`📧 Portal-Selbstregistrierung: Bestätigungslink ${ok ? 'versendet' : 'NICHT versendet'} (@${domain} → ${trusted.customerName})`);
  return ok ? 'sent' : 'mail_failed';
}

export interface RegistrationCheck {
  ok: boolean;
  error?: string;
  alreadyRegistered?: boolean;
  email?: string;
  name?: string;
  customerName?: string;
}

/** Link prüfen, ohne etwas anzulegen (für die Seite mit dem Passwort-Formular). */
export async function checkRegistrationToken(token: string): Promise<RegistrationCheck> {
  const data = verifyRegistrationToken(token);
  if (!data) return { ok: false, error: 'Der Link ist ungültig oder abgelaufen. Bitte fordern Sie einen neuen an.' };
  const trusted = await findTrustedDomainById(data.domainId);
  // Domain inzwischen gesperrt oder Adresse passt nicht mehr dazu
  if (!trusted || emailDomainOf(data.email) !== trusted.domain.trim().toLowerCase()) {
    return { ok: false, error: 'Für diese Adresse ist die Registrierung nicht (mehr) freigeschaltet. Bitte wenden Sie sich an support@ramboeck-it.com.' };
  }
  if (await existingPortalUser(trusted.organizationId, data.email)) {
    return { ok: false, alreadyRegistered: true, error: 'Für diese Adresse besteht bereits ein Zugang. Bitte melden Sie sich an.' };
  }
  return { ok: true, email: data.email, name: data.name, customerName: trusted.customerName };
}

export interface RegistrationResult {
  ok: boolean;
  error?: string;
  alreadyRegistered?: boolean;
  email?: string;
}

/** Zugang anlegen: nur nach gültigem Link, Minimalrechte, Team wird informiert. */
export async function completeRegistration(token: string, password: string): Promise<RegistrationResult> {
  const data = verifyRegistrationToken(token);
  if (!data) return { ok: false, error: 'Der Link ist ungültig oder abgelaufen. Bitte fordern Sie einen neuen an.' };
  const trusted = await findTrustedDomainById(data.domainId);
  if (!trusted || emailDomainOf(data.email) !== trusted.domain.trim().toLowerCase()) {
    return { ok: false, error: 'Für diese Adresse ist die Registrierung nicht (mehr) freigeschaltet.' };
  }

  // Verantwortlicher Nutzer (owner_user_id ist NOT NULL): wer die Domain
  // freigegeben hat, sonst der Inhaber der Organisation
  let ownerUserId = trusted.createdBy;
  if (!ownerUserId) {
    const owner = await pool.query(
      `SELECT user_id FROM organization_members WHERE organization_id = $1 ORDER BY (role = 'owner') DESC, role ASC LIMIT 1`,
      [trusted.organizationId]
    );
    ownerUserId = owner.rows[0]?.user_id ?? null;
  }
  if (!ownerUserId) return { ok: false, error: 'Die Registrierung ist gerade nicht möglich. Bitte wenden Sie sich an support@ramboeck-it.com.' };

  const passwordHash = await bcrypt.hash(password, 10);
  const portalUserId = crypto.randomUUID();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Gleichzeitige Klicks auf denselben Link: pro Adresse serialisieren
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`portal-register:${trusted.organizationId}:${data.email}`]);
    const dup = await client.query(
      'SELECT 1 FROM customer_portal_users WHERE organization_id = $1 AND LOWER(email) = LOWER($2) LIMIT 1',
      [trusted.organizationId, data.email]
    );
    if (dup.rows.length > 0) {
      await client.query('ROLLBACK');
      return { ok: false, alreadyRegistered: true, error: 'Für diese Adresse besteht bereits ein Zugang. Bitte melden Sie sich an.' };
    }
    await client.query(
      `INSERT INTO customer_portal_users (
         id, owner_user_id, organization_id, customer_id, name, email, password_hash,
         is_primary_contact, is_active, can_create_tickets, can_view_all_tickets,
         can_view_devices, can_view_invoices, can_view_quotes,
         can_view_time_report, can_view_contract, can_view_licenses,
         notify_ticket_created, notify_ticket_status_changed, notify_ticket_reply, created_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, false, true, true, false, false, false, false, false, false, false, true, true, true, NOW())`,
      [portalUserId, ownerUserId, trusted.organizationId, trusted.customerId, data.name, data.email, passwordHash]
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }

  await syncContactForPortalUser({
    portalUserId,
    customerId: trusted.customerId,
    organizationId: trusted.organizationId,
    name: data.name,
    email: data.email,
    isPrimary: false,
  });

  logger.info(`✅ Portal-Selbstregistrierung: Zugang angelegt (@${trusted.domain} → ${trusted.customerName})`);

  // Team informieren (best effort)
  try {
    const admins = await pool.query(
      `SELECT DISTINCT u.email FROM organization_members om
         JOIN users u ON u.id = om.user_id
        WHERE om.organization_id = $1 AND om.role IN ('owner', 'admin') AND u.email IS NOT NULL`,
      [trusted.organizationId]
    );
    for (const row of admins.rows) {
      await emailService.sendPortalSelfRegisteredNotice({
        to: row.email,
        registrantName: data.name,
        registrantEmail: data.email,
        customerName: trusted.customerName,
        domain: trusted.domain,
        organizationId: trusted.organizationId,
      });
    }
  } catch (error) {
    logger.error('Info-Mail zur Portal-Selbstregistrierung fehlgeschlagen:', error);
  }

  return { ok: true, email: data.email };
}
