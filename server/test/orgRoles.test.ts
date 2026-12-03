import { describe, expect, it } from 'vitest';
import { hasFinanceAccess, orgRoleSatisfies, isOrgRole } from '../src/utils/orgRoles';

describe('orgRoles', () => {
  it('Buchhaltung hat Finanzrechte, Mitglied/Betrachter nicht', () => {
    expect(hasFinanceAccess('owner')).toBe(true);
    expect(hasFinanceAccess('admin')).toBe(true);
    expect(hasFinanceAccess('finance')).toBe(true);
    expect(hasFinanceAccess('member')).toBe(false);
    expect(hasFinanceAccess('viewer')).toBe(false);
    expect(hasFinanceAccess(undefined)).toBe(false);
  });

  it('Buchhaltung zählt sonst wie ein Mitglied — nie wie ein Admin', () => {
    expect(orgRoleSatisfies('finance', 'member')).toBe(true);
    expect(orgRoleSatisfies('finance', 'viewer')).toBe(true);
    expect(orgRoleSatisfies('finance', 'admin')).toBe(false);
    expect(orgRoleSatisfies('finance', 'owner')).toBe(false);
    expect(orgRoleSatisfies('finance', 'finance')).toBe(true);
  });

  it('bestehende Hierarchie unverändert', () => {
    expect(orgRoleSatisfies('admin', 'finance')).toBe(true);
    expect(orgRoleSatisfies('owner', 'admin')).toBe(true);
    expect(orgRoleSatisfies('member', 'finance')).toBe(false);
    expect(orgRoleSatisfies('viewer', 'member')).toBe(false);
    expect(orgRoleSatisfies('admin', 'owner')).toBe(false);
  });

  it('unbekannte Rollen haben keine Rechte', () => {
    expect(isOrgRole('superuser')).toBe(false);
    expect(orgRoleSatisfies('superuser', 'viewer')).toBe(false);
  });
});
