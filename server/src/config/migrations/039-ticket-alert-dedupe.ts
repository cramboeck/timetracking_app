import { PoolClient } from 'pg';

/**
 * Monitoring-Tickets zusammenführen (29.11.2026): Ein NinjaOne-Alarm, der für
 * dasselbe Gerät erneut eintrifft, legt kein neues Ticket mehr an, sondern
 * zählt am offenen Ticket hoch. Idempotent.
 */
export async function run(client: PoolClient): Promise<void> {
  await client.query(`ALTER TABLE tickets ADD COLUMN IF NOT EXISTS alert_key TEXT`);
  await client.query(`ALTER TABLE tickets ADD COLUMN IF NOT EXISTS alert_count INTEGER NOT NULL DEFAULT 1`);
  await client.query(`ALTER TABLE tickets ADD COLUMN IF NOT EXISTS last_alert_at TIMESTAMP`);
  await client.query(`CREATE INDEX IF NOT EXISTS idx_tickets_alert_key ON tickets(organization_id, alert_key) WHERE alert_key IS NOT NULL`);
  await client.query(`CREATE INDEX IF NOT EXISTS idx_tickets_org_source_status ON tickets(organization_id, source, status)`);
}
