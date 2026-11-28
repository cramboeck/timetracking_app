import { query } from '../config/database';
import { mailboxMonitorService, EmailMessage } from './mailboxMonitorService';
import { emailBodyToInteractionText } from '../utils/emailText';
import { logger } from '../utils/logger';

export interface EmailInteractionFields {
  content: string;
  summary: string;
  emailFrom: string | null;
  emailFromName: string | null;
  emailTo: string | null;
  contactId: string | null;
}

/**
 * Aufbereitung einer Mail für customer_interactions: lesbarer Text mit
 * Absätzen, Absender/Empfänger und — wenn eindeutig — der passende Kontakt
 * des Kunden (eingehend: Absender, ausgehend: erster Empfänger).
 */
export async function buildEmailInteractionFields(
  customerId: string,
  email: EmailMessage,
  direction: 'inbound' | 'outbound'
): Promise<EmailInteractionFields> {
  const content = emailBodyToInteractionText(email.body?.content || email.bodyPreview || '', email.body?.contentType || 'text');
  const to = (email.toRecipients || []).map(r => r.email).filter(Boolean);
  const counterpart = direction === 'inbound' ? email.from?.email : to[0];

  let contactId: string | null = null;
  if (counterpart) {
    const r = await query(
      `SELECT id FROM customer_contacts WHERE customer_id = $1 AND lower(email) = lower($2) LIMIT 2`,
      [customerId, counterpart]
    );
    if (r.rows.length === 1) contactId = r.rows[0].id;
  }

  return {
    content,
    summary: (email.bodyPreview || content).substring(0, 500),
    emailFrom: email.from?.email || null,
    emailFromName: email.from?.name || null,
    emailTo: to.length ? to.join(', ') : null,
    contactId,
  };
}

export type ReloadResult =
  | { ok: true }
  | { ok: false; status: number; error: string };

/**
 * Lädt eine gespeicherte Mail-Interaktion erneut aus dem Postfach und
 * ersetzt den (früher ohne Zeilenumbrüche gespeicherten) Text.
 * Support-Postfach nur für Org-Admins, persönliches Postfach nur für den,
 * der die Mail gespeichert hat (oder Admins).
 */
export async function reloadEmailInteraction(
  organizationId: string,
  interactionId: string,
  userId: string,
  isAdmin: boolean
): Promise<ReloadResult> {
  const r = await query(
    `SELECT ci.id, ci.customer_id, ci.user_id, ci.direction, ci.external_id, ci.external_source, u.email AS saver_email
       FROM customer_interactions ci
       LEFT JOIN users u ON u.id = ci.user_id
      WHERE ci.id = $1 AND ci.organization_id = $2`,
    [interactionId, organizationId]
  );
  const row = r.rows[0];
  if (!row) return { ok: false, status: 404, error: 'Interaktion nicht gefunden' };
  if (!row.external_id || !['microsoft365', 'microsoft365_personal'].includes(row.external_source)) {
    return { ok: false, status: 400, error: 'Diese Interaktion stammt nicht aus einem Postfach' };
  }

  let email: EmailMessage | null = null;
  if (row.external_source === 'microsoft365') {
    if (!isAdmin) return { ok: false, status: 403, error: 'Nur Admins können das Support-Postfach lesen' };
    const res = await mailboxMonitorService.getEmailById(organizationId, row.external_id, 'support');
    email = res.success && res.email ? res.email : null;
  } else {
    if (row.user_id !== userId && !isAdmin) {
      return { ok: false, status: 403, error: 'Die Mail liegt im Postfach eines anderen Mitarbeiters' };
    }
    if (row.saver_email) {
      email = await mailboxMonitorService.getEmailFromMailbox(organizationId, row.saver_email, row.external_id);
    }
  }
  if (!email) {
    return { ok: false, status: 404, error: 'Die Mail ist im Postfach nicht mehr vorhanden (verschoben oder gelöscht)' };
  }

  const f = await buildEmailInteractionFields(row.customer_id, email, row.direction === 'outbound' ? 'outbound' : 'inbound');
  await query(
    `UPDATE customer_interactions
        SET content = $1, summary = $2, email_from = $3, email_from_name = $4, email_to = $5,
            contact_id = COALESCE(contact_id, $6)
      WHERE id = $7 AND organization_id = $8`,
    [f.content, f.summary, f.emailFrom, f.emailFromName, f.emailTo, f.contactId, interactionId, organizationId]
  );
  logger.info(`📧 Interaktion ${interactionId}: Mailtext neu geladen`);
  return { ok: true };
}
