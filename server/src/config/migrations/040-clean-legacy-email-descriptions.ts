import { PoolClient } from 'pg';
import { decodeEntities, emailBodyToTicketDescription, stripEmailSignature } from '../../utils/emailText';

/**
 * Alte Mail-Tickets lesbar machen (29.11.2026): Vor dem 1.9.2026 wurde der
 * Mailtext nur von Tags befreit — Entities wie &nbsp; blieben stehen, alle
 * Zeilenumbrüche gingen verloren, die Signatur blieb drin. Betroffen sind nur
 * Beschreibungen mit HTML-Entities; nach der Bereinigung sind keine mehr drin,
 * daher idempotent. Quelle bevorzugt die gespeicherte Original-Mail
 * (ticket_emails), sonst wird der vorhandene Text bereinigt. Die Original-Mail
 * selbst bleibt unverändert im Verlauf.
 */
const ENTITY_SQL = `'&(nbsp|amp|lt|gt|quot|auml|ouml|uuml|szlig|#[0-9]+);'`;

export async function run(client: PoolClient): Promise<void> {
  const res = await client.query<{
    id: string; description: string; body_html: string | null; body_text: string | null;
  }>(`
    SELECT t.id, t.description, e.body_html, e.body_text
      FROM tickets t
      LEFT JOIN LATERAL (
        SELECT te.body_html, te.body_text FROM ticket_emails te
         WHERE te.ticket_id = t.id AND COALESCE(te.direction, 'inbound') = 'inbound'
         ORDER BY COALESCE(te.received_at, te.created_at) ASC LIMIT 1
      ) e ON true
     WHERE t.source = 'email' AND t.description ~ ${ENTITY_SQL}
  `);
  for (const row of res.rows) {
    let cleaned = '';
    if (row.body_html && row.body_html.trim()) cleaned = emailBodyToTicketDescription(row.body_html, 'html');
    else if (row.body_text && row.body_text.trim()) cleaned = emailBodyToTicketDescription(row.body_text, 'text');
    if (!cleaned || /&(nbsp|amp|lt|gt|quot|auml|ouml|uuml|szlig|#\d+);/.test(cleaned)) {
      cleaned = stripEmailSignature(decodeEntities(row.description).replace(/[ \t ]+/g, ' ').trim());
    }
    if (cleaned && cleaned !== row.description) {
      await client.query(`UPDATE tickets SET description = $1 WHERE id = $2`, [cleaned, row.id]);
    }
  }
  if (res.rows.length > 0) console.log(`🧹 ${res.rows.length} alte Mail-Ticket-Beschreibungen bereinigt`);
}
