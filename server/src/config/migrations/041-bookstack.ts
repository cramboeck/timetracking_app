import { PoolClient } from 'pg';

/**
 * BookStack-Anbindung (29.11.2026): Pro Organisation eine Doku-Quelle für die
 * KI-Vorschläge im Ticket. Der Token liegt nur serverseitig; das Frontend
 * bekommt ihn nie zurück (nur "hasSecret").
 */
export async function run(client: PoolClient): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS bookstack_config (
      organization_id TEXT PRIMARY KEY,
      enabled BOOLEAN NOT NULL DEFAULT false,
      base_url TEXT NOT NULL,
      public_url TEXT,
      token_id TEXT NOT NULL,
      token_secret TEXT NOT NULL,
      book_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
      last_test_at TIMESTAMPTZ,
      last_test_ok BOOLEAN,
      updated_by TEXT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
}
