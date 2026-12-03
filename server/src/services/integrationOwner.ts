import { query } from '../config/database';
import { getUserOrganizationId } from '../middleware/organization';

/**
 * sevDesk- und Infinigate-Konfiguration liegen historisch pro BENUTZER
 * (sevdesk_config.user_id / infinigate_config.user_id), ebenso die davon
 * abhängigen Daten (Kunden-Abrechnung, Exporte, Beleg-Cache). Damit alle mit
 * Finanzrechten in einer Organisation dieselbe Anbindung und dieselben Daten
 * sehen, rechnen die Finanz-Routen mit dem „Daten-Eigentümer“ der Org:
 *
 *  1. der handelnde Benutzer selbst, wenn ER eine Konfiguration hat
 *  2. sonst das Org-Mitglied mit Konfiguration (Owner vor Admin vor Rest)
 *  3. sonst der Owner der Organisation
 *  4. sonst der handelnde Benutzer
 *
 * Als Bearbeiter (z. B. „entschieden von“, Mail-Absender bei Infinigate)
 * wird weiterhin die echte Person verwendet.
 */
export type IntegrationTable = 'sevdesk_config' | 'infinigate_config';

export async function resolveIntegrationOwner(
  table: IntegrationTable,
  actingUserId: string,
  organizationId?: string | null
): Promise<string> {
  const own = await query(`SELECT 1 FROM ${table} WHERE user_id = $1 LIMIT 1`, [actingUserId]);
  if (own.rows.length > 0) return actingUserId;

  const orgId = organizationId ?? (await getUserOrganizationId(actingUserId));
  if (!orgId) return actingUserId;

  const withConfig = await query(
    `SELECT om.user_id
       FROM organization_members om
       JOIN ${table} cfg ON cfg.user_id = om.user_id
      WHERE om.organization_id = $1
      ORDER BY (om.role = 'owner') DESC, (om.role = 'admin') DESC, om.joined_at ASC
      LIMIT 1`,
    [orgId]
  );
  if (withConfig.rows[0]?.user_id) return withConfig.rows[0].user_id as string;

  const owner = await query(
    `SELECT user_id FROM organization_members WHERE organization_id = $1 AND role = 'owner' ORDER BY joined_at ASC LIMIT 1`,
    [orgId]
  );
  return (owner.rows[0]?.user_id as string | undefined) ?? actingUserId;
}
