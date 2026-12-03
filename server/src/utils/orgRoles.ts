/**
 * Rollen in einer Organisation — EINE Definition für Server-Middleware und Tests.
 *
 *  owner    Inhaber: alles
 *  admin    Verwaltung: alles außer Inhaber-Rechten (Team, Einstellungen, Schnittstellen, Finanzen)
 *  finance  Buchhaltung: Arbeitsrechte wie ein Mitglied + vollständige Finanzen
 *           (Abrechnung, Rechnungen/Angebote, Rechnungseingang, Bestellungen,
 *           Preise/Stundensätze). KEINE Team-Verwaltung, KEINE Schnittstellen-
 *           Einrichtung, keine Massenlöschungen.
 *  member   Mitglied: eigene Arbeit (Zeiten, Tickets, Kunden lesen)
 *  viewer   Betrachter: nur lesen
 *
 * Die Systemrolle users.role ('admin') ist davon getrennt und gilt NUR fürs
 * Adminportal (Betrieb der Plattform).
 */
export const ORG_ROLES = ['owner', 'admin', 'finance', 'member', 'viewer'] as const;
export type OrgRole = typeof ORG_ROLES[number];

/** Mindest-Rolle oder Fähigkeit „finance“ (= owner, admin, finance). */
export type OrgRequirement = 'viewer' | 'member' | 'finance' | 'admin' | 'owner';

const LEVEL: Record<OrgRole, number> = { viewer: 0, member: 1, finance: 1, admin: 2, owner: 3 };

export function isOrgRole(value: unknown): value is OrgRole {
  return typeof value === 'string' && (ORG_ROLES as readonly string[]).includes(value);
}

/** Darf die Rolle Finanzdaten (inkl. EK-/VK-Preise, Stundensätze) sehen und bearbeiten? */
export function hasFinanceAccess(role: string | null | undefined): boolean {
  return role === 'owner' || role === 'admin' || role === 'finance';
}

export function orgRoleSatisfies(role: string | null | undefined, required: OrgRequirement): boolean {
  if (!isOrgRole(role)) return false;
  if (required === 'finance') return hasFinanceAccess(role);
  return LEVEL[role] >= LEVEL[required];
}

/** Rollen, die Finanz-Benachrichtigungen (Belege, Fälligkeiten, Lizenzen) bekommen. */
export const FINANCE_ROLES_SQL = `('owner', 'admin', 'finance')`;
