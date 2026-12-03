import type { OrgRole, User } from '../types';

/**
 * Rollen-Logik fürs Frontend — gleiche Regeln wie server/src/utils/orgRoles.ts.
 *
 * Die App richtet sich nach der Rolle in der ORGANISATION (Einstellungen →
 * Team). Die Systemrolle `users.role` gilt nur fürs Adminportal.
 */
export const ORG_ROLE_LABELS: Record<OrgRole, string> = {
  owner: 'Inhaber',
  admin: 'Admin',
  finance: 'Buchhaltung',
  member: 'Mitglied',
  viewer: 'Betrachter',
};

export const ORG_ROLE_DESCRIPTIONS: Record<OrgRole, string> = {
  owner: 'Alles, inklusive Organisation und Inhaber-Rechte.',
  admin: 'Alles verwalten: Team, Einstellungen, Schnittstellen, Finanzen, CRM-Vertrieb.',
  finance: 'Eigene Arbeit wie ein Mitglied plus vollständige Finanzen (Abrechnung, Rechnungen, Rechnungseingang, Bestellungen, Preise). Keine Team- oder Schnittstellen-Verwaltung.',
  member: 'Eigene Zeiten, Tickets, Aufgaben, Kunden und Geräte. Keine Finanzen, keine Preise.',
  viewer: 'Nur lesen.',
};

/** Rollen, die beim Einladen/Ändern wählbar sind (Inhaber wird nicht vergeben). */
export const ASSIGNABLE_ORG_ROLES: OrgRole[] = ['admin', 'finance', 'member', 'viewer'];

/**
 * Wirksame Rolle für Menü und Rechte. Ohne Organisation (Einzelnutzer-Alt-
 * daten) fällt sie auf die Systemrolle zurück.
 */
export function accessRole(user: Pick<User, 'role' | 'orgRole'> | null | undefined): OrgRole | undefined {
  if (!user) return undefined;
  if (user.orgRole) return user.orgRole;
  return user.role === 'admin' ? 'admin' : 'member';
}

export const isOrgAdminRole = (role: string | null | undefined): boolean => role === 'owner' || role === 'admin';
export const hasFinanceAccess = (role: string | null | undefined): boolean =>
  role === 'owner' || role === 'admin' || role === 'finance';
