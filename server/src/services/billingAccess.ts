import { query } from '../config/database';
import { userHasPackage } from './featurePackageService';

/**
 * Zugriff auf den Finanzbereich braucht ZWEI Dinge (03.12.2026):
 *  - die Organisation hat das Abrechnungsmodul (Legacy-Flag
 *    users.feature_flags.billing_enabled am Daten-Eigentümer, siehe
 *    integrationOwner) — Org-weite Einstellung
 *  - die handelnde Person hat das Paket „Business“ (Adminportal → Features) —
 *    Lizenz pro Person
 * Die ROLLE (owner/admin/finance) prüft requireOrgRole('finance') getrennt.
 */
export const BUSINESS_PACKAGE_MISSING =
  'Das Paket „Business“ ist für dein Konto nicht freigeschaltet (Adminportal → Features → Business).';

export async function billingAccess(actingUserId: string, dataOwnerId: string): Promise<{ orgEnabled: boolean; userHasPackage: boolean }> {
  const flags = await query(
    "SELECT feature_flags->>'billing_enabled' AS billing_enabled FROM users WHERE id = $1",
    [dataOwnerId]
  );
  const orgEnabled = flags.rows[0]?.billing_enabled === 'true';
  return { orgEnabled, userHasPackage: await userHasPackage(actingUserId, 'business') };
}
