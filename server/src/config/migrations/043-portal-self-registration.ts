import { PoolClient } from 'pg';

/** Selbstregistrierung im Kundenportal (03.12.2026): pro E-Mail-Domain eines
 *  Kunden schaltbar. Standard AUS — nur ausdrücklich als vertrauenswürdig
 *  markierte Domains dürfen sich selbst einen Zugang anlegen. */
export async function run(client: PoolClient): Promise<void> {
  await client.query(`
    ALTER TABLE customer_email_domains
      ADD COLUMN IF NOT EXISTS allow_self_registration BOOLEAN NOT NULL DEFAULT false
  `);
}
