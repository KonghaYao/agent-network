import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { base64UrlDecode, base64UrlEncode, randomToken } from './pkce.ts';

const ENVELOPE_VERSION = 1;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;
const LOGIN_TRANSACTION_MAX_LENGTH = 4096;

export interface LoginTransaction {
  readonly state: string;
  readonly nonce: string;
  readonly codeVerifier: string;
  readonly returnTo: string;
  readonly expiresAt: number;
}

export interface LoginTransactionInput {
  readonly state: string;
  readonly nonce: string;
  readonly codeVerifier: string;
  readonly returnTo: string;
  readonly ttlMs?: number;
  readonly now?: number;
}

/** Derives independent 256-bit keys from one deployment secret. */
export function deriveKey(secret: string, label: string): Buffer {
  if (secret.trim().length < 32) throw new Error('SESSION_SECRET must be at least 32 characters');
  return createHmac('sha256', secret).update(`webots-v2:${label}`).digest();
}

export class RefreshTokenCipher {
  readonly #key: Buffer;

  constructor(secret: string) {
    this.#key = deriveKey(secret, 'refresh-token');
  }

  seal(plaintext: string): Uint8Array {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', this.#key, iv);
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return new Uint8Array(Buffer.concat([Buffer.from([ENVELOPE_VERSION]), iv, tag, ciphertext]));
  }

  open(envelope: Uint8Array): string {
    if (envelope.length <= 1 + IV_BYTES + TAG_BYTES) throw new Error('Invalid refresh token envelope');
    const version = envelope[0];
    if (version !== ENVELOPE_VERSION) throw new Error('Unsupported refresh token key version');
    const iv = envelope.subarray(1, 1 + IV_BYTES);
    const tag = envelope.subarray(1 + IV_BYTES, 1 + IV_BYTES + TAG_BYTES);
    const ciphertext = envelope.subarray(1 + IV_BYTES + TAG_BYTES);
    const decipher = createDecipheriv('aes-256-gcm', this.#key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  }

  static keyVersion(): number {
    return ENVELOPE_VERSION;
  }
}

export function createLoginTransaction(input: LoginTransactionInput): LoginTransaction {
  return {
    state: input.state,
    nonce: input.nonce,
    codeVerifier: input.codeVerifier,
    returnTo: safeReturnTo(input.returnTo),
    expiresAt: (input.now ?? Date.now()) + (input.ttlMs ?? 10 * 60 * 1000),
  };
}

export function signLoginTransaction(secret: string, transaction: LoginTransaction): string {
  const payload = base64UrlEncode(new TextEncoder().encode(JSON.stringify(transaction)));
  return `${payload}.${signPayload(secret, payload)}`;
}

export function verifyLoginTransaction(
  secret: string,
  value: string,
  now: number = Date.now(),
): LoginTransaction | null {
  if (value.length === 0 || value.length > LOGIN_TRANSACTION_MAX_LENGTH) return null;
  const separator = value.lastIndexOf('.');
  if (separator < 1) return null;
  const payload = value.slice(0, separator);
  const signature = value.slice(separator + 1);
  if (!safeEqual(signature, signPayload(secret, payload))) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(base64UrlDecode(payload)));
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const { state, nonce, codeVerifier, returnTo, expiresAt } = parsed;
  if (
    typeof state !== 'string' ||
    typeof nonce !== 'string' ||
    typeof codeVerifier !== 'string' ||
    typeof returnTo !== 'string' ||
    typeof expiresAt !== 'number' ||
    state.length < 16 ||
    nonce.length < 16 ||
    codeVerifier.length < 43
  ) {
    return null;
  }
  if (!Number.isFinite(expiresAt) || expiresAt <= now) return null;
  return { state, nonce, codeVerifier, returnTo: safeReturnTo(returnTo), expiresAt };
}

export function createCsrfToken(): string {
  return randomToken(32);
}

/** Only same-origin absolute paths are accepted as post-login destinations. */
export function safeReturnTo(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2048) return '/';
  if (!value.startsWith('/') || value.startsWith('//')) return '/';
  if (/[\\\u0000-\u001f\u007f]/.test(value)) return '/';
  return value;
}

export function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function signPayload(secret: string, payload: string): string {
  return createHmac('sha256', deriveKey(secret, 'login-state')).update(payload).digest('base64url');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
