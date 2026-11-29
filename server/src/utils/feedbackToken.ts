import crypto from 'crypto';

/**
 * Signierter Link-Token für die Kundenbewertung eines Tickets (ohne Login).
 * Aufbau: base64url("<ticketId>.<ablauf>") + "." + HMAC — kein DB-Feld nötig,
 * nicht fälschbar, läuft nach 60 Tagen ab.
 */
const PURPOSE = 'ticket-feedback:';
const VALID_DAYS = 60;

function secret(): string | null {
  return process.env.JWT_SECRET || null;
}

function sign(payload: string, key: string): string {
  return crypto.createHmac('sha256', key).update(PURPOSE + payload).digest('base64url').slice(0, 32);
}

export function createFeedbackToken(ticketId: string, nowMs = Date.now()): string | null {
  const key = secret();
  if (!key) return null;
  const exp = Math.floor(nowMs / 1000) + VALID_DAYS * 86400;
  const payload = `${ticketId}.${exp}`;
  return `${Buffer.from(payload).toString('base64url')}.${sign(payload, key)}`;
}

export function verifyFeedbackToken(token: string, nowMs = Date.now()): { ticketId: string } | null {
  const key = secret();
  if (!key || typeof token !== 'string' || token.length > 200) return null;
  const [encoded, sig] = token.split('.');
  if (!encoded || !sig) return null;
  let payload: string;
  try { payload = Buffer.from(encoded, 'base64url').toString('utf8'); } catch { return null; }
  const expected = sign(payload, key);
  const a = Buffer.from(sig); const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  const dot = payload.lastIndexOf('.');
  const ticketId = payload.slice(0, dot);
  const exp = Number(payload.slice(dot + 1));
  if (!ticketId || !Number.isFinite(exp) || exp * 1000 < nowMs) return null;
  return { ticketId };
}
