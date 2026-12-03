import { describe, it, expect, beforeAll } from 'vitest';
import { createRegistrationToken, verifyRegistrationToken } from '../src/utils/registrationToken';
import { emailDomainOf, isFreemailDomain } from '../src/utils/freemail';

beforeAll(() => { process.env.JWT_SECRET = 'test-secret-registration'; });

describe('Registrierungs-Link', () => {
  const data = { email: 'max@huber-elektro.de', name: 'Max Huber', domainId: 'dom-1' };

  it('Rundlauf liefert die Daten zurück', () => {
    const t = createRegistrationToken(data)!;
    expect(verifyRegistrationToken(t)).toEqual(data);
  });
  it('lehnt manipulierte Daten ab (andere Adresse)', () => {
    const t = createRegistrationToken(data)!;
    const [, sig] = t.split('.');
    const forged = Buffer.from(JSON.stringify({ e: 'chef@huber-elektro.de', n: 'X', d: 'dom-1', x: 9999999999 })).toString('base64url');
    expect(verifyRegistrationToken(`${forged}.${sig}`)).toBeNull();
  });
  it('läuft nach 24 Stunden ab', () => {
    const now = Date.now();
    const t = createRegistrationToken(data, now)!;
    expect(verifyRegistrationToken(t, now + 23 * 3600_000)).not.toBeNull();
    expect(verifyRegistrationToken(t, now + 25 * 3600_000)).toBeNull();
  });
  it('gilt nicht mit fremdem Schlüssel', () => {
    const t = createRegistrationToken(data)!;
    process.env.JWT_SECRET = 'anderer-schluessel';
    expect(verifyRegistrationToken(t)).toBeNull();
    process.env.JWT_SECRET = 'test-secret-registration';
  });
  it('verträgt Müll', () => {
    expect(verifyRegistrationToken('')).toBeNull();
    expect(verifyRegistrationToken('abc')).toBeNull();
    expect(verifyRegistrationToken('a.b.c')).toBeNull();
  });
});

describe('Mail-Domains', () => {
  it('liest die Domain klein und ohne Leerzeichen', () => {
    expect(emailDomainOf(' Max@Huber-Elektro.DE ')).toBe('huber-elektro.de');
    expect(emailDomainOf('kein-at')).toBeNull();
    expect(emailDomainOf('a@b')).toBeNull();
  });
  it('erkennt öffentliche Anbieter', () => {
    expect(isFreemailDomain('gmail.com')).toBe(true);
    expect(isFreemailDomain('GMX.DE')).toBe(true);
    expect(isFreemailDomain('huber-elektro.de')).toBe(false);
  });
});
