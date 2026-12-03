import jwt from 'jsonwebtoken';

/**
 * Eine Stelle für alle Anmelde-Tokens.
 *
 * Jede Token-Art bekommt eine eigene Zielgruppe (`aud`). Ein Token passt damit
 * technisch nur dort, wofür es ausgestellt wurde — ein Portal-Token ist nie
 * eine App-Sitzung, ein MFA-Zwischentoken nie eine Anmeldung, auch wenn eine
 * Route die Inhaltsprüfung vergäße. Algorithmus fest HS256, Aussteller fest.
 */
export type TokenKind = 'app' | 'app-mfa' | 'portal' | 'portal-mfa';

const ISSUER = 'ramboflow';
const AUDIENCE: Record<TokenKind, string> = {
  app: 'ramboflow:app',
  'app-mfa': 'ramboflow:app-mfa',
  portal: 'ramboflow:portal',
  'portal-mfa': 'ramboflow:portal-mfa',
};

function secret(): string {
  const s = process.env.JWT_SECRET;
  if (!s) throw new Error('JWT_SECRET not configured');
  return s;
}

export function signToken(kind: TokenKind, payload: Record<string, unknown>, expiresIn: string | number): string {
  return jwt.sign(payload, secret(), {
    algorithm: 'HS256',
    audience: AUDIENCE[kind],
    issuer: ISSUER,
    expiresIn: expiresIn as jwt.SignOptions['expiresIn'],
  });
}

/** Prüft Signatur, Ablauf, Aussteller UND Token-Art. Wirft bei jedem Fehler. */
export function verifyToken<T extends object>(kind: TokenKind, token: string): T & jwt.JwtPayload {
  const decoded = jwt.verify(token, secret(), {
    algorithms: ['HS256'],
    audience: AUDIENCE[kind],
    issuer: ISSUER,
  });
  if (typeof decoded === 'string') throw new Error('Invalid token payload');
  return decoded as T & jwt.JwtPayload;
}
