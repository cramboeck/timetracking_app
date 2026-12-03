import crypto from 'crypto';

/**
 * Signierter Bestätigungslink für die Selbstregistrierung im Kundenportal.
 * Enthält Mailadresse, Name und die freigegebene Domain-Zuordnung; ohne
 * DB-Feld, nicht fälschbar, 24 Stunden gültig. Erst der Klick auf den Link
 * (= Nachweis, dass die Person das Postfach besitzt) legt den Zugang an.
 */
const PURPOSE = 'portal-self-registration:';
const VALID_HOURS = 24;

export interface RegistrationPayload {
  email: string;
  name: string;
  domainId: string;
}

function secret(): string | null {
  return process.env.JWT_SECRET || null;
}

function sign(payload: string, key: string): string {
  return crypto.createHmac('sha256', key).update(PURPOSE + payload).digest('base64url').slice(0, 43);
}

export function createRegistrationToken(data: RegistrationPayload, nowMs = Date.now()): string | null {
  const key = secret();
  if (!key) return null;
  const payload = JSON.stringify({ e: data.email, n: data.name, d: data.domainId, x: Math.floor(nowMs / 1000) + VALID_HOURS * 3600 });
  return `${Buffer.from(payload).toString('base64url')}.${sign(payload, key)}`;
}

export function verifyRegistrationToken(token: string, nowMs = Date.now()): RegistrationPayload | null {
  const key = secret();
  if (!key || typeof token !== 'string' || token.length > 1200) return null;
  const [encoded, sig] = token.split('.');
  if (!encoded || !sig) return null;
  let payload: string;
  try { payload = Buffer.from(encoded, 'base64url').toString('utf8'); } catch { return null; }
  const expected = sign(payload, key);
  const a = Buffer.from(sig); const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  let data: { e?: unknown; n?: unknown; d?: unknown; x?: unknown };
  try { data = JSON.parse(payload); } catch { return null; }
  if (typeof data.e !== 'string' || typeof data.n !== 'string' || typeof data.d !== 'string' || typeof data.x !== 'number') return null;
  if (data.x * 1000 < nowMs) return null;
  return { email: data.e, name: data.n, domainId: data.d };
}
