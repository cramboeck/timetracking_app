import { beforeAll, describe, expect, it } from 'vitest';
import jwt from 'jsonwebtoken';
import { signToken, verifyToken, type TokenKind } from '../src/utils/jwtTokens';

beforeAll(() => { process.env.JWT_SECRET = 'test-secret-jwt-kinds'; });

const KINDS: TokenKind[] = ['app', 'app-mfa', 'portal', 'portal-mfa'];

describe('jwtTokens', () => {
  it('Rundlauf je Token-Art', () => {
    for (const kind of KINDS) {
      const t = signToken(kind, { userId: 'u1' }, '5m');
      expect(verifyToken<{ userId: string }>(kind, t).userId).toBe('u1');
    }
  });

  it('kein Token passt für eine andere Art', () => {
    for (const a of KINDS) {
      const t = signToken(a, { userId: 'u1' }, '5m');
      for (const b of KINDS.filter(k => k !== a)) {
        expect(() => verifyToken(b, t)).toThrow();
      }
    }
  });

  it('alte Tokens ohne Zielgruppe werden abgelehnt', () => {
    const legacy = jwt.sign({ userId: 'u1' }, 'test-secret-jwt-kinds', { expiresIn: '5m' });
    expect(() => verifyToken('app', legacy)).toThrow();
  });

  it('anderes Secret, abgelaufen und alg=none werden abgelehnt', () => {
    const t = signToken('app', { userId: 'u1' }, '5m');
    process.env.JWT_SECRET = 'rotiert';
    expect(() => verifyToken('app', t)).toThrow();
    process.env.JWT_SECRET = 'test-secret-jwt-kinds';
    const expired = signToken('app', { userId: 'u1' }, -10);
    expect(() => verifyToken('app', expired)).toThrow();
    const none = jwt.sign({ userId: 'u1', aud: 'ramboflow:app', iss: 'ramboflow' }, '', { algorithm: 'none' });
    expect(() => verifyToken('app', none)).toThrow();
  });
});
