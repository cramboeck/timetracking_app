import { PoolClient } from 'pg';
import { replaceProposalTypeCheck } from './proposalTypes';

/** Vorschlagstyp „invoice“: der Agent schlägt eine Rechnung (Kunde + Zeitraum)
 *  vor, angelegt wird sie nur über den normalen Rechnungsdialog in der App.
 *  ⚠️ Migrationen laufen bei JEDEM Start: Die Typ-Liste steht deshalb nur noch
 *  zentral in proposalTypes.ts — eine alte, kürzere Liste hier würde nach dem
 *  ersten Vorschlag eines neueren Typs den Start blockieren (30.11.2026). */
export async function run(client: PoolClient): Promise<void> {
  await replaceProposalTypeCheck(client);
}
