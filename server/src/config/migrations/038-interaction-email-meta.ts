import { PoolClient } from 'pg';

/**
 * E-Mail-Interaktionen: Absender/Empfänger merken (28.11.2026), damit die
 * Detailansicht „Antworten“ anbieten und den Absender anzeigen kann.
 * Idempotent.
 */
export async function run(client: PoolClient): Promise<void> {
  await client.query(`ALTER TABLE customer_interactions ADD COLUMN IF NOT EXISTS email_from TEXT`);
  await client.query(`ALTER TABLE customer_interactions ADD COLUMN IF NOT EXISTS email_from_name TEXT`);
  await client.query(`ALTER TABLE customer_interactions ADD COLUMN IF NOT EXISTS email_to TEXT`);
}
