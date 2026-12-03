import crypto from 'crypto';
import { pool } from '../config/database';
import { logger } from '../utils/logger';

// CRM-5 „Eine Kontakt-Wahrheit": Jeder Portal-User bekommt automatisch
// seinen customer_contacts-Eintrag (bzw. wird mit einem bestehenden per
// E-Mail verknüpft) — vorher waren in den Settings angelegte Kontakte im
// CRM unsichtbar, weil beide UIs auf getrennte Tabellen zeigten.
export async function syncContactForPortalUser(params: {
  portalUserId: string;
  customerId: string;
  organizationId: string;
  name: string;
  email: string;
  isPrimary: boolean;
}): Promise<void> {
  const { portalUserId, customerId, organizationId, name, email, isPrimary } = params;
  try {
    // Bestehenden Kontakt (gleiche Mail, gleicher Kunde) verknüpfen
    const linked = await pool.query(
      `UPDATE customer_contacts
       SET portal_user_id = $1, updated_at = NOW()
       WHERE customer_id = $2 AND portal_user_id IS NULL
         AND email IS NOT NULL AND LOWER(email) = LOWER($3)
         AND NOT EXISTS (SELECT 1 FROM customer_contacts WHERE portal_user_id = $1)
       RETURNING id`,
      [portalUserId, customerId, email]
    );
    if ((linked.rowCount || 0) > 0) return;

    // Sonst neuen Kontakt anlegen (letztes Wort = Nachname, NOT NULL)
    const trimmed = (name || '').trim();
    const lastSpace = trimmed.lastIndexOf(' ');
    const firstName = lastSpace > 0 ? trimmed.slice(0, lastSpace).trim() : null;
    const lastName = (lastSpace > 0 ? trimmed.slice(lastSpace + 1) : trimmed) || email || 'Kontakt';

    await pool.query(
      `INSERT INTO customer_contacts (
         id, organization_id, customer_id, first_name, last_name, email,
         is_primary, portal_user_id, created_at, updated_at
       )
       SELECT $8, $1, $2, $3, $4, $5, $6, $7, NOW(), NOW()
       WHERE NOT EXISTS (SELECT 1 FROM customer_contacts WHERE portal_user_id = $7)`,
      [organizationId, customerId, firstName, lastName, email, isPrimary, portalUserId, crypto.randomUUID()]
    );
  } catch (error) {
    // Best effort: ein fehlgeschlagener Kontakt-Sync darf das Anlegen des
    // Portal-Zugangs nicht scheitern lassen
    logger.error('Kontakt-Sync für Portal-User fehlgeschlagen:', error);
  }
}
