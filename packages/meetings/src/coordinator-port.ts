import type { MeetingMinutesContext } from './contracts.ts';

export type MeetingCoordinatorErrorCode =
  | 'active_run'
  | 'timeout'
  | 'failed'
  | 'unavailable'
  | 'invalid_result';

export interface MeetingCoordinatorFileRef {
  readonly fileRefId: string;
  readonly spaceId: string;
  readonly projectId: string | null;
  readonly spacePurpose: string;
  readonly path: string;
  readonly mediaType: string;
  readonly sizeBytes: number;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly contentText: string | null;
  readonly fileId: string | null;
  readonly versionId: string | null;
}

export interface MeetingCoordinatorRun {
  readonly id: string;
  readonly status: 'pending' | 'dispatching' | 'running' | 'waiting' | 'succeeded' | 'failed' | 'cancelled' | 'unknown';
  readonly errorCode: string | null;
  readonly resultFileRefs: readonly MeetingCoordinatorFileRef[];
  readonly unexpectedMessageIds: readonly string[];
}

export interface MeetingCoordinatorSubmitInput {
  readonly context: MeetingMinutesContext;
  readonly minutesPath: string;
  readonly requestId: string;
  readonly attempt: number;
}

/** Coordinator 的 transport adapter；meetings 不依赖 coordinator/files 实现。 */
export interface MeetingCoordinatorPort {
  submit(input: MeetingCoordinatorSubmitInput): Promise<MeetingCoordinatorRun>;
  getRun(runId: string): Promise<MeetingCoordinatorRun>;
  requestCancel(runId: string, reason: string): Promise<void>;
  classifyError(error: unknown): MeetingCoordinatorErrorCode;
}
