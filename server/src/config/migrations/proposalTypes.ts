import { PoolClient } from 'pg';

/**
 * EINE Liste aller Vorschlagstypen für den CHECK auf agent_proposals.type.
 * Neue Typen nur HIER ergänzen. Die Prüfung wird nur neu gesetzt, wenn sie
 * vom Soll abweicht — und nie auf eine kürzere Liste zurück, solange noch
 * Zeilen eines Typs existieren (sonst startet das Backend nicht).
 */
export const PROPOSAL_TYPES = [
  'time_entry', 'ticket_comment', 'customer_note', 'invoice',
  'task', 'interaction', 'opportunity', 'ticket',
] as const;

export async function replaceProposalTypeCheck(client: PoolClient): Promise<void> {
  const current = await client.query<{ def: string }>(
    `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
      WHERE conname = 'agent_proposals_type_check' AND conrelid = 'agent_proposals'::regclass`
  );
  const def = current.rows[0]?.def ?? '';
  if (def && PROPOSAL_TYPES.every(t => def.includes(`'${t}'`))) return;
  const list = PROPOSAL_TYPES.map(t => `'${t}'`).join(', ');
  await client.query(`ALTER TABLE agent_proposals DROP CONSTRAINT IF EXISTS agent_proposals_type_check`);
  await client.query(`ALTER TABLE agent_proposals ADD CONSTRAINT agent_proposals_type_check CHECK (type IN (${list}))`);
}
