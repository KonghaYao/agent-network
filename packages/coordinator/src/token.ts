import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  AppError,
  type ActorPrincipal,
  type RepresentativeScope,
} from '@webots/contracts';
import type { Db } from '@webots/db';
import { systemClock, type Clock } from '@webots/kernel';
import { effectiveProjectRole, type ProjectRole } from '@webots/project';
import { assertBindingAccess, loadBindingAccess } from './access.ts';
import type { CoordinatorBinding } from './contracts.ts';
import { forbiddenBinding, invalidToken } from './sql.ts';

export const COORDINATOR_TOKEN_ENV = 'COORDINATOR_TOKEN_SECRET';
export const COORDINATOR_READ_SCOPES = [
  'network:read',
  'task:read',
  'file:read',
] as const;
export const COORDINATOR_WRITE_SCOPES = [
  'network:write',
  'task:write',
  'file:write',
] as const;
export const COORDINATOR_TOKEN_SECRET_MIN_BYTES = 32;
export const COORDINATOR_TOKEN_PREFIX = 'wbc1';
export const COORDINATOR_TOKEN_DEFAULT_TTL_SECONDS = 30 * 24 * 60 * 60;
export const COORDINATOR_TOKEN_MAX_TTL_SECONDS = 90 * 24 * 60 * 60;
const TOKEN_VERSION = 1;
const CLOCK_SKEW_SECONDS = 60;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface CoordinatorTokenClaims {
  readonly v: 1;
  readonly b: string;
  readonly c: string;
  readonly p: string;
  readonly r: string;
  readonly o: string;
  readonly iat: number;
  readonly exp: number;
}

export type CoordinatorRepresentative = RepresentativeScope;

export interface CoordinatorTokenContext {
  readonly binding: CoordinatorBinding;
  readonly claims: CoordinatorTokenClaims;
  readonly representative: CoordinatorRepresentative;
  /** Lower of the Coordinator and requester project roles. */
  readonly effectiveRole: ProjectRole;
  /** Full scopes for writers; read-only scopes when the effective role is viewer. */
  readonly scopes: readonly string[];
  readonly coordinator: {
    readonly userId: string;
    readonly name: string;
    readonly roles: readonly string[];
    readonly runtimeKind: string | null;
    readonly runtimeRef: string | null;
  };
  readonly organization: {
    readonly id: string;
    readonly name: string;
  };
}

export interface TokenServiceOptions {
  readonly db: Db;
  readonly secret: string;
  readonly ttlSeconds?: number;
  readonly clock?: Clock;
}

/**
 * The secret never reaches the database or logs. Tokens are minted per session
 * and verified against the binding on every request; DB state is authoritative.
 */
export class TokenService {
  readonly #db: Db;
  readonly #key: Buffer;
  readonly #ttlSeconds: number;
  readonly #clock: Clock;

  constructor(options: TokenServiceOptions) {
    this.#db = options.db;
    this.#key = deriveKey(options.secret);
    this.#ttlSeconds = normalizeTtl(options.ttlSeconds);
    this.#clock = options.clock ?? systemClock;
  }

  mintToken(binding: CoordinatorBinding): string {
    const issuedAt = Math.floor(this.#clock.now().getTime() / 1000);
    const claims: CoordinatorTokenClaims = {
      v: TOKEN_VERSION,
      b: binding.id,
      c: binding.coordinatorUserId,
      p: binding.projectId,
      r: binding.requestingUserId,
      o: binding.organizationId,
      iat: issuedAt,
      exp: issuedAt + this.#ttlSeconds,
    };
    const payload = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
    const signingInput = `${COORDINATOR_TOKEN_PREFIX}.${payload}`;
    const signature = sign(this.#key, signingInput).toString('base64url');
    return `${signingInput}.${signature}`;
  }

  async verifyToken(token: string): Promise<CoordinatorTokenContext> {
    const claims = this.#verifySignatureAndClaims(token);
    const now = Math.floor(this.#clock.now().getTime() / 1000);
    if (claims.exp <= now) throw invalidToken('Coordinator token has expired');
    if (claims.iat > now + CLOCK_SKEW_SECONDS) {
      throw invalidToken('Coordinator token is not valid yet');
    }

    const state = await loadBindingAccess(this.#db, claims.b);
    if (state === null) throw invalidToken();
    assertBindingAccess(state);

    const binding = state.binding;
    if (
      claims.c !== binding.coordinatorUserId ||
      claims.p !== binding.projectId ||
      claims.r !== binding.requestingUserId ||
      claims.o !== binding.organizationId
    ) {
      throw forbiddenBinding('Coordinator token does not match the binding');
    }

    if (
      state.coordinatorProjectRole === null ||
      state.requesterProjectRole === null
    ) {
      throw forbiddenBinding();
    }
    const effectiveRole = effectiveProjectRole(
      state.coordinatorProjectRole,
      state.requesterProjectRole,
    );
    if (state.coordinatorDisplayName === null || state.organizationName === null) {
      throw forbiddenBinding();
    }

    return {
      binding,
      claims,
      representative: {
        bindingId: binding.id,
        projectId: binding.projectId,
        requestingUserId: binding.requestingUserId,
        coordinatorUserId: binding.coordinatorUserId,
        organizationId: binding.organizationId,
        directRoomId: binding.directRoomId,
      },
      effectiveRole,
      scopes:
        effectiveRole === 'viewer'
          ? [...COORDINATOR_READ_SCOPES]
          : [...COORDINATOR_READ_SCOPES, ...COORDINATOR_WRITE_SCOPES],
      coordinator: {
        userId: binding.coordinatorUserId,
        name: state.coordinatorDisplayName,
        roles: [...(state.coordinatorRoles ?? [])],
        runtimeKind: state.coordinatorRuntimeKind,
        runtimeRef: state.coordinatorRuntimeRef,
      },
      organization: {
        id: binding.organizationId,
        name: state.organizationName,
      },
    };
  }

  #verifySignatureAndClaims(token: string): CoordinatorTokenClaims {
    if (typeof token !== 'string' || token.length > 4096) throw invalidToken();
    const parts = token.split('.');
    if (parts.length !== 3) throw invalidToken();
    const [prefix, payload, signature] = parts;
    if (prefix !== COORDINATOR_TOKEN_PREFIX || payload === undefined || signature === undefined) {
      throw invalidToken();
    }

    const provided = decodeBase64Url(signature);
    if (provided === null || provided.length !== 32) throw invalidToken();
    const expected = sign(this.#key, `${prefix}.${payload}`);
    if (!timingSafeEqual(provided, expected)) throw invalidToken();

    const payloadBytes = decodeBase64Url(payload);
    if (payloadBytes === null) throw invalidToken();
    let decoded: unknown;
    try {
      decoded = JSON.parse(payloadBytes.toString('utf8'));
    } catch {
      throw invalidToken();
    }
    return parseClaims(decoded);
  }
}

export function loadCoordinatorTokenSecret(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const secret = env[COORDINATOR_TOKEN_ENV];
  if (secret === undefined || Buffer.byteLength(secret, 'utf8') < COORDINATOR_TOKEN_SECRET_MIN_BYTES) {
    throw new Error(
      `${COORDINATOR_TOKEN_ENV} must be at least ${COORDINATOR_TOKEN_SECRET_MIN_BYTES} bytes`,
    );
  }
  return secret;
}

function deriveKey(secret: string): Buffer {
  if (Buffer.byteLength(secret, 'utf8') < COORDINATOR_TOKEN_SECRET_MIN_BYTES) {
    throw new Error(
      `${COORDINATOR_TOKEN_ENV} must be at least ${COORDINATOR_TOKEN_SECRET_MIN_BYTES} bytes`,
    );
  }
  return createHmac('sha256', Buffer.from(secret, 'utf8'))
    .update('coordinator-token')
    .digest();
}

function sign(key: Buffer, signingInput: string): Buffer {
  return createHmac('sha256', key).update(signingInput).digest();
}

function normalizeTtl(value: number | undefined): number {
  if (value === undefined) return COORDINATOR_TOKEN_DEFAULT_TTL_SECONDS;
  if (!Number.isInteger(value) || value < 1 || value > COORDINATOR_TOKEN_MAX_TTL_SECONDS) {
    throw new Error(
      `Coordinator token TTL must be between 1 and ${COORDINATOR_TOKEN_MAX_TTL_SECONDS} seconds`,
    );
  }
  return value;
}

function decodeBase64Url(segment: string): Buffer | null {
  if (segment.length === 0 || !/^[A-Za-z0-9_-]+$/.test(segment)) return null;
  const buffer = Buffer.from(segment, 'base64url');
  if (buffer.length === 0 || buffer.toString('base64url') !== segment) return null;
  return buffer;
}

function parseClaims(value: unknown): CoordinatorTokenClaims {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw invalidToken();
  }
  const record = value as Record<string, unknown>;
  if (record.v !== TOKEN_VERSION) throw invalidToken();
  const b = record.b;
  const c = record.c;
  const p = record.p;
  const r = record.r;
  const o = record.o;
  if (
    typeof b !== 'string' ||
    !UUID_PATTERN.test(b) ||
    typeof c !== 'string' ||
    !UUID_PATTERN.test(c) ||
    typeof p !== 'string' ||
    !UUID_PATTERN.test(p) ||
    typeof r !== 'string' ||
    !UUID_PATTERN.test(r) ||
    typeof o !== 'string' ||
    o.length < 1 ||
    o.length > 256 ||
    /[\u0000-\u001f\u007f]/.test(o)
  ) {
    throw invalidToken();
  }
  const iat = record.iat;
  const exp = record.exp;
  if (
    typeof iat !== 'number' ||
    !Number.isSafeInteger(iat) ||
    iat < 0 ||
    typeof exp !== 'number' ||
    !Number.isSafeInteger(exp) ||
    exp <= iat
  ) {
    throw invalidToken();
  }
  return { v: TOKEN_VERSION, b, c, p, r, o, iat, exp };
}

export function isCoordinatorTokenError(error: unknown): error is AppError {
  return error instanceof AppError && (error.code === 'UNAUTHORIZED' || error.code === 'FORBIDDEN');
}

/**
 * Maps a verified capability token to the shared actor shape. The token's
 * project/requester are never authorization by themselves: each access loader
 * re-reads the binding, both memberships and the target resource.
 */
export function coordinatorPrincipal(context: CoordinatorTokenContext): ActorPrincipal {
  return {
    userId: context.binding.coordinatorUserId,
    organizationId: context.binding.organizationId,
    kind: 'agent',
    scopes: [...context.scopes],
    representative: context.representative,
  };
}
