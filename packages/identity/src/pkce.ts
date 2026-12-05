const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;

export function base64UrlEncode(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64url');
}

export function base64UrlDecode(value: string): Uint8Array {
  if (!BASE64URL_PATTERN.test(value)) throw new Error('Invalid base64url value');
  return new Uint8Array(Buffer.from(value, 'base64url'));
}

export function randomToken(byteLength = 32): string {
  if (!Number.isInteger(byteLength) || byteLength < 16 || byteLength > 128) {
    throw new Error('Random token length must be between 16 and 128 bytes');
  }
  return base64UrlEncode(crypto.getRandomValues(new Uint8Array(byteLength)));
}

export async function sha256Base64Url(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return base64UrlEncode(new Uint8Array(digest));
}

export interface PkcePair {
  readonly verifier: string;
  readonly challenge: string;
}

export async function createPkcePair(): Promise<PkcePair> {
  // RFC 7636 verifier: 43-128 unreserved characters. 32 random bytes encode to 43.
  const verifier = randomToken(32);
  return { verifier, challenge: await sha256Base64Url(verifier) };
}
