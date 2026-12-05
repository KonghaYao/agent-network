import { describe, expect, test } from 'bun:test';
import { generateKeyPairSync, verify } from 'node:crypto';
import { createUserTokenSigner } from './jwt.ts';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const PRIVATE_PEM = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();

function decode(token: string): Record<string, unknown> {
  const payload = token.split('.')[1];
  if (payload === undefined) throw new Error('missing payload');
  return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<
    string,
    unknown
  >;
}

describe('ACD user token signer', () => {
  test('signs the exact EdDSA claims ACD accepts', () => {
    const now = 1_800_000_000_000;
    const mint = createUserTokenSigner({
      privateKeyPem: PRIVATE_PEM,
      issuer: 'https://wbnext-m1.test/acd',
      audience: 'acd.webots-next',
      ttlSeconds: 45,
      now: () => now,
    });
    const userId = '11111111-2222-4333-8444-555555555555';
    const token = mint(userId);
    const [header, payload, signature] = token.split('.');
    expect(header).toBeDefined();
    expect(payload).toBeDefined();
    expect(signature).toBeDefined();
    expect(
      verify(
        null,
        Buffer.from(`${header}.${payload}`, 'utf8'),
        publicKey,
        Buffer.from(signature as string, 'base64url'),
      ),
    ).toBe(true);

    const claims = decode(token);
    expect(claims).toEqual({
      iss: 'https://wbnext-m1.test/acd',
      aud: 'acd.webots-next',
      sub: userId,
      iat: 1_800_000_000,
      nbf: 1_800_000_000,
      exp: 1_800_000_045,
    });
    expect((claims.exp as number) - (claims.iat as number)).toBe(45);
  });

  test('rejects TTL beyond the ACD 60 second ceiling', () => {
    expect(() =>
      createUserTokenSigner({
        privateKeyPem: PRIVATE_PEM,
        issuer: 'issuer',
        audience: 'audience',
        ttlSeconds: 61,
      }),
    ).toThrow();
  });

  test('rejects a non-Ed25519 key', () => {
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pem = rsa.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
    expect(() =>
      createUserTokenSigner({
        privateKeyPem: pem,
        issuer: 'issuer',
        audience: 'audience',
        ttlSeconds: 30,
      }),
    ).toThrow('Ed25519');
  });
});
