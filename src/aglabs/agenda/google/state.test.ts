import { beforeAll, describe, expect, it } from 'vitest';
import { STATE_TTL_MS, newNonce, signState, verifyState } from './state';

beforeAll(() => {
  process.env.ENCRYPTION_KEY = 'a'.repeat(64);
});

const ids = {
  accountId: '11111111-1111-4111-8111-111111111111',
  userId: '22222222-2222-4222-8222-222222222222',
  professionalId: '33333333-3333-4333-8333-333333333333',
};

describe('OAuth state', () => {
  it('verifies only with the same browser nonce and before expiry', () => {
    const nonce = newNonce();
    const now = Date.now();
    const state = signState({ ...ids, nonce, expiresAt: now + STATE_TTL_MS });
    expect(verifyState(state, nonce, now)).toMatchObject(ids);
    expect(verifyState(state, newNonce(), now)).toBeNull();
    expect(verifyState(state, undefined, now)).toBeNull();
    expect(verifyState(state, nonce, now + STATE_TTL_MS + 1)).toBeNull();
  });
  it('rejects tampered payloads', () => {
    const nonce = newNonce();
    const state = signState({ ...ids, nonce, expiresAt: Date.now() + 60_000 });
    const [payload, sig] = state.split('.');
    const forged = Buffer.from(
      JSON.stringify([
        'x',
        ids.userId,
        ids.professionalId,
        Date.now() + 60_000,
        'y',
      ])
    ).toString('base64url');
    expect(verifyState(`${forged}.${sig}`, nonce)).toBeNull();
    expect(verifyState(`${payload}.${sig}.extra`, nonce)).toBeNull();
  });
});
