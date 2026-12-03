import { PoolClient } from 'pg';

/**
 * Org-Rolle „Buchhaltung“ (finance), 03.12.2026.
 *
 * Erweitert die CHECKs auf organization_members.role und
 * organization_invitations.role. Idempotent: ein CHECK wird nur ersetzt,
 * wenn er die Rolle noch nicht kennt (Migrationen laufen bei JEDEM Start —
 * siehe Lehre aus proposalTypes.ts, nie eine spätere Erweiterung zurückdrehen).
 */
const TARGETS: Array<{ table: string; constraint: string; roles: string[] }> = [
  { table: 'organization_members', constraint: 'organization_members_role_check', roles: ['owner', 'admin', 'finance', 'member', 'viewer'] },
  { table: 'organization_invitations', constraint: 'organization_invitations_role_check', roles: ['admin', 'finance', 'member', 'viewer'] },
];

export async function run(client: PoolClient): Promise<void> {
  for (const t of TARGETS) {
    const existing = await client.query<{ conname: string; def: string }>(
      `SELECT c.conname, pg_get_constraintdef(c.oid) AS def
         FROM pg_constraint c
         JOIN pg_class r ON r.oid = c.conrelid
        WHERE r.relname = $1 AND c.contype = 'c' AND pg_get_constraintdef(c.oid) ILIKE '%role%'`,
      [t.table]
    );
    if (existing.rows.some(row => t.roles.every(role => row.def.includes(`'${role}'`)))) continue;

    for (const row of existing.rows) {
      await client.query(`ALTER TABLE ${t.table} DROP CONSTRAINT IF EXISTS "${row.conname.replace(/"/g, '')}"`);
    }
    const list = t.roles.map(r => `'${r}'`).join(', ');
    await client.query(`ALTER TABLE ${t.table} ADD CONSTRAINT ${t.constraint} CHECK (role IN (${list}))`);
  }
}
