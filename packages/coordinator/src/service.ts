import type { Db } from '@webots/db';
import type { Clock } from '@webots/kernel';
import type { NetworkService } from '@webots/network';
import { BindingService, type ProjectLibraryGrantPort } from './bindings.ts';
import {
  COORDINATOR_SWARM_MODEL,
  type CoordinatorBinding,
  type EnsureBindingResult,
} from './contracts.ts';
import { InvokeRepository } from './invokes.ts';
import { ProactiveRepository } from './proactive.ts';
import { RunRepository } from './runs.ts';
import {
  loadCoordinatorTokenSecret,
  TokenService,
  type CoordinatorTokenContext,
} from './token.ts';
import { WatchRepository } from './watches.ts';

export interface CoordinatorServiceOptions {
  /** Defaults to COORDINATOR_TOKEN_SECRET from the process environment. */
  readonly tokenSecret?: string;
  readonly tokenTtlSeconds?: number;
  readonly clock?: Clock;
  readonly model?: string;
  /** Files' idempotent ACD grant reconciler; null keeps bindings DB-only. */
  readonly libraryGrants?: ProjectLibraryGrantPort | null;
}

export class CoordinatorService {
  readonly bindings: BindingService;
  readonly token: TokenService;
  readonly runs: RunRepository;
  readonly watches: WatchRepository;
  readonly invokes: InvokeRepository;
  readonly proactive: ProactiveRepository;

  constructor(db: Db, network: NetworkService, options: CoordinatorServiceOptions = {}) {
    this.bindings = new BindingService(db, network, options.model ?? COORDINATOR_SWARM_MODEL, {
      libraryGrants: options.libraryGrants ?? null,
    });
    this.token = new TokenService({
      db,
      secret: options.tokenSecret ?? loadCoordinatorTokenSecret(),
      ...(options.tokenTtlSeconds === undefined
        ? {}
        : { ttlSeconds: options.tokenTtlSeconds }),
      ...(options.clock === undefined ? {} : { clock: options.clock }),
    });
    this.runs = new RunRepository(db);
    this.watches = new WatchRepository(db);
    this.invokes = new InvokeRepository(db);
    this.proactive = new ProactiveRepository(db);
  }

  ensureBinding(
    projectId: string,
    requestingUserId: string,
  ): Promise<EnsureBindingResult> {
    return this.bindings.ensureBinding(projectId, requestingUserId);
  }

  getBinding(bindingId: string): Promise<CoordinatorBinding> {
    return this.bindings.getBinding(bindingId);
  }

  pauseBinding(
    bindingId: string,
    actorUserId: string,
    reason?: string | null,
  ): Promise<CoordinatorBinding> {
    return this.bindings.pauseBinding(bindingId, actorUserId, reason);
  }

  resumeBinding(bindingId: string, actorUserId: string): Promise<CoordinatorBinding> {
    return this.bindings.resumeBinding(bindingId, actorUserId);
  }

  revokeBinding(
    bindingId: string,
    actorUserId: string,
    reason?: string | null,
  ): Promise<CoordinatorBinding> {
    return this.bindings.revokeBinding(bindingId, actorUserId, reason);
  }

  mintToken(binding: CoordinatorBinding): string {
    return this.token.mintToken(binding);
  }

  verifyToken(token: string): Promise<CoordinatorTokenContext> {
    return this.token.verifyToken(token);
  }

  markSessionActive(
    bindingId: string,
    rootSessionId: string,
    lastItemSeq = 0,
  ): Promise<CoordinatorBinding> {
    return this.bindings.markSessionActive(bindingId, rootSessionId, lastItemSeq);
  }

  touchSession(bindingId: string, lastItemSeq: number): Promise<void> {
    return this.bindings.touchSession(bindingId, lastItemSeq);
  }

  markSessionUnavailable(bindingId: string): Promise<void> {
    return this.bindings.markSessionUnavailable(bindingId);
  }
}

export function createCoordinatorService(
  db: Db,
  network: NetworkService,
  options: CoordinatorServiceOptions = {},
): CoordinatorService {
  return new CoordinatorService(db, network, options);
}
