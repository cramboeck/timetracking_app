import { PoolClient } from 'pg';

/** Weitere Vorschlagsarten für den KI-Agenten (29.11.2026): Aufgabe,
 *  CRM-Interaktion (Gesprächsnotiz), Verkaufschance, neues Ticket.
 *  Übernommen wird jeweils über den normalen Anlege-Endpunkt mit `proposalId`. */
export async function run(client: PoolClient): Promise<void> {
  await client.query(`ALTER TABLE agent_proposals DROP CONSTRAINT IF EXISTS agent_proposals_type_check`);
  await client.query(`
    ALTER TABLE agent_proposals ADD CONSTRAINT agent_proposals_type_check
      CHECK (type IN ('time_entry', 'ticket_comment', 'customer_note', 'invoice',
                      'task', 'interaction', 'opportunity', 'ticket'))
  `);
}
