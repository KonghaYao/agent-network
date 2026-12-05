import { createPrivateKey, sign, type KeyObject } from 'node:crypto';

export interface UserTokenSignerOptions {
  readonly privateKeyPem: string;
  readonly issuer: string;
  readonly audience: string;
  /** ACD hard-caps trusted JWT lifetime at 60 seconds. */
  readonly ttlSeconds: number;
  readonly now?: () => number;
}

export type UserTokenSigner = (userId: string) => string;

/**
 * Mints the short-lived EdDSA token ACD maps to `wb_<sub>`. Every other claim
 * is ignored by ACD, so no author/name/role is ever asserted here.
 */
export function createUserTokenSigner(options: UserTokenSignerOptions): UserTokenSigner {
  if (options.ttlSeconds < 1 || options.ttlSeconds > 60) {
    throw new Error('ACD user token TTL must be between 1 and 60 seconds');
  }
  if (options.issuer.trim() === '' || options.audience.trim() === '') {
    throw new Error('ACD issuer and audience are required');
  }
  const key = createPrivateKey(options.privateKeyPem);
  if (key.asymmetricKeyType !== 'ed25519') {
    throw new Error('ACD signing key must be Ed25519');
  }
  const now = options.now ?? (() => Date.now());
  const header = base64url(JSON.stringify({ alg: 'EdDSA', typ: 'JWT' }));

  return (userId: string): string => {
    if (userId.trim() === '') throw new Error('ACD token subject is required');
    const issuedAt = Math.floor(now() / 1000);
    const payload = base64url(
      JSON.stringify({
        iss: options.issuer,
        aud: options.audience,
        sub: userId,
        iat: issuedAt,
        nbf: issuedAt,
        exp: issuedAt + options.ttlSeconds,
      }),
    );
    const signingInput = `${header}.${payload}`;
    const signature = sign(null, Buffer.from(signingInput, 'utf8'), key as KeyObject);
    return `${signingInput}.${base64urlBuffer(signature)}`;
  };
}

function base64url(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64url');
}

function base64urlBuffer(value: Buffer): string {
  return value.toString('base64url');
}
