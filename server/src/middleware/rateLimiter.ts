import rateLimit from 'express-rate-limit';

// General API rate limiter
export const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 500, // Limit each IP to 500 requests per windowMs
  message: 'Too many requests from this IP, please try again later.',
  standardHeaders: true,
  legacyHeaders: false,
});

// Strict rate limiter for auth endpoints
export const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 5, // Limit each IP to 5 login attempts per windowMs
  message: { error: 'Zu viele Anmeldeversuche. Bitte warten Sie 15 Minuten und versuchen Sie es dann erneut.' },
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true, // Don't count successful requests
});

// Token-refresh rate limiter. Deliberately looser than authLimiter: refresh
// tokens are 256-bit random values, so brute-forcing them is not a realistic
// threat the way password guessing is — but a whole office behind one NAT IP
// easily produces >5 failed refreshes in 15 minutes (token rotation races
// when machines wake from sleep), and with the strict limit those 429s were
// logging everyone out. Failed attempts still count, so enumeration attempts
// stay bounded.
export const refreshLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 60,
  message: 'Too many token refresh attempts, please try again later.',
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
});

// Data export rate limiter (prevent abuse)
export const exportLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 10, // Limit to 10 exports per hour
  message: 'Too many data exports, please try again later.',
  standardHeaders: true,
  legacyHeaders: false,
});

// Account deletion rate limiter (extra protection)
export const deletionLimiter = rateLimit({
  windowMs: 24 * 60 * 60 * 1000, // 24 hours
  max: 3, // Max 3 deletion attempts per day
  message: 'Too many deletion attempts, please contact support.',
  standardHeaders: true,
  legacyHeaders: false,
});

// Portal-Selbstregistrierung: Anfragen zählen IMMER (die Antwort ist immer
// „Erfolg“, skipSuccessfulRequests würde nie bremsen) — begrenzt Mail-Versand
export const registrationRequestLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 10,
  message: { error: 'Zu viele Anfragen. Bitte versuchen Sie es später erneut.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// Link prüfen / Passwort setzen: eigener Zähler, nicht mit dem Login geteilt
export const registrationLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 30,
  message: { error: 'Zu viele Versuche. Bitte versuchen Sie es später erneut.' },
  standardHeaders: true,
  legacyHeaders: false,
});
