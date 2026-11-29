import { describe, it, expect, beforeAll } from 'vitest';
import { createFeedbackToken, verifyFeedbackToken } from '../src/utils/feedbackToken';

describe('feedbackToken', () => {
  beforeAll(() => { process.env.JWT_SECRET = 'test-secret-for-feedback'; });

  it('round-trips the ticket id', () => {
    const t = createFeedbackToken('8b1c9a3e-1111-4222-8333-944455556666')!;
    expect(verifyFeedbackToken(t)).toEqual({ ticketId: '8b1c9a3e-1111-4222-8333-944455556666' });
  });

  it('rejects tampered tokens', () => {
    const t = createFeedbackToken('ticket-a')!;
    const [payload, sig] = t.split('.');
    const other = Buffer.from(`ticket-b.${Buffer.from(payload, 'base64url').toString().split('.')[1]}`).toString('base64url');
    expect(verifyFeedbackToken(`${other}.${sig}`)).toBeNull();
    expect(verifyFeedbackToken(`${payload}.${sig.slice(0, -1)}x`)).toBeNull();
    expect(verifyFeedbackToken('garbage')).toBeNull();
  });

  it('expires after 60 days', () => {
    const now = Date.UTC(2026, 0, 1);
    const t = createFeedbackToken('ticket-a', now)!;
    expect(verifyFeedbackToken(t, now + 59 * 86400_000)).not.toBeNull();
    expect(verifyFeedbackToken(t, now + 61 * 86400_000)).toBeNull();
  });

  it('rejects tokens signed with another secret', () => {
    const t = createFeedbackToken('ticket-a')!;
    process.env.JWT_SECRET = 'different';
    expect(verifyFeedbackToken(t)).toBeNull();
    process.env.JWT_SECRET = 'test-secret-for-feedback';
  });
});
