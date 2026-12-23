// Signed OAuth state bound to company, user, professional and a browser nonce.
import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

export const STATE_TTL_MS = 10 * 60 * 1000;
export const NONCE_COOKIE = 'tomcrm_gcal_nonce';

export type OAuthState = {
  accountId: string;
  userId: string;
  professionalId: string;
  expiresAt: number;
  nonce: string;
};

function key() {
  const secret = process.env.ENCRYPTION_KEY;
  if (!secret) throw new Error('ENCRYPTION_KEY is not configured');
  // Domain-separated from the AES key used for stored tokens.
  return createHash('sha256')
    .update('tomcrm:agenda-google-oauth-state:v1\0')
    .update(secret)
    .digest();
}

function sign(payload: string) {
  return createHmac('sha256', key()).update(payload).digest('base64url');
}

export function newNonce() {
  return randomBytes(24).toString('base64url');
}

function hash(value: string) {
  return createHash('sha256').update(value).digest('hex');
}

export function signState(state: OAuthState) {
  const payload = Buffer.from(
    JSON.stringify([
      state.accountId,
      state.userId,
      state.professionalId,
      state.expiresAt,
      hash(state.nonce),
    ])
  ).toString('base64url');
  return `${payload}.${sign(payload)}`;
}

function same(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Returns the bound identities or null when forged, expired or from another browser. */
export function verifyState(
  value: string | null,
  nonce: string | undefined,
  now = Date.now()
): Omit<OAuthState, 'nonce'> | null {
  if (!value || !nonce || value.length > 2048) return null;
  const [payload, signature, extra] = value.split('.');
  if (!payload || !signature || extra !== undefined) return null;
  if (!same(signature, sign(payload))) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || parsed.length !== 5) return null;
  const [accountId, userId, professionalId, expiresAt, nonceHash] = parsed;
  if (
    typeof accountId !== 'string' ||
    typeof userId !== 'string' ||
    typeof professionalId !== 'string' ||
    typeof expiresAt !== 'number' ||
    typeof nonceHash !== 'string' ||
    expiresAt < now ||
    expiresAt > now + STATE_TTL_MS ||
    !same(nonceHash, hash(nonce))
  )
    return null;
  return { accountId, userId, professionalId, expiresAt };
}
