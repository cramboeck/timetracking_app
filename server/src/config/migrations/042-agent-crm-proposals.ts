import { PoolClient } from 'pg';
import { replaceProposalTypeCheck } from './proposalTypes';

/** Weitere Vorschlagsarten für den KI-Agenten (29.11.2026): Aufgabe,
 *  CRM-Interaktion (Gesprächsnotiz), Verkaufschance, neues Ticket.
 *  Übernommen wird jeweils über den normalen Anlege-Endpunkt mit `proposalId`. */
export async function run(client: PoolClient): Promise<void> {
  await replaceProposalTypeCheck(client);
}
