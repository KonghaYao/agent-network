import { AppError } from '@webots/contracts';
import type { FileService } from '@webots/files';
import { type CoordinatorController, type CoordinatorRun, type CoordinatorService } from '@webots/coordinator';
import type {
  MeetingCoordinatorErrorCode,
  MeetingCoordinatorFileRef,
  MeetingCoordinatorPort,
  MeetingCoordinatorRun,
  MeetingCoordinatorSubmitInput,
} from '@webots/meetings';

export class ServerMeetingCoordinatorAdapter implements MeetingCoordinatorPort {
  readonly #controller: CoordinatorController;
  readonly #coordinator: CoordinatorService;
  readonly #files: FileService;

  constructor(controller: CoordinatorController, coordinator: CoordinatorService, files: FileService) {
    this.#controller = controller;
    this.#coordinator = coordinator;
    this.#files = files;
  }

  async submit(input: MeetingCoordinatorSubmitInput): Promise<MeetingCoordinatorRun> {
    if (input.context.projectId === null) throw new AppError('NOT_FOUND', '会议没有关联项目');
    const result = await this.#controller.submit({
      projectId: input.context.projectId,
      requestingUserId: input.context.createdByUserId,
      requestKey: `meeting-summary:${input.context.meetingId}:${input.attempt}`,
      sourceKind: 'meeting_summary',
      sourceMeetingId: input.context.meetingId,
      sourceRoomId: null,
      sourceMessageId: null,
    });
    return this.#mapRun(result.run);
  }

  async getRun(runId: string): Promise<MeetingCoordinatorRun> {
    return this.#mapRun(await this.#controller.getRun(runId));
  }

  async requestCancel(runId: string, reason: string): Promise<void> {
    await this.#controller.requestCancel(runId, reason);
  }

  classifyError(error: unknown): MeetingCoordinatorErrorCode {
    if (error instanceof AppError && error.code === 'CONFLICT') return 'active_run';
    if (error instanceof AppError && error.code === 'UNAVAILABLE') return 'unavailable';
    if (error instanceof AppError && error.code === 'LIMIT') return 'failed';
    if (error instanceof AppError && error.code === 'NOT_FOUND') return 'failed';
    return 'failed';
  }

  async #mapRun(run: CoordinatorRun): Promise<MeetingCoordinatorRun> {
    const binding = await this.#coordinator.getBinding(run.bindingId);
    const principal = {
      userId: binding.coordinatorUserId,
      organizationId: binding.organizationId,
      kind: 'agent' as const,
      scopes: ['file:read'] as const,
      representative: {
        bindingId: binding.id,
        projectId: binding.projectId,
        requestingUserId: binding.requestingUserId,
        coordinatorUserId: binding.coordinatorUserId,
        organizationId: binding.organizationId,
        directRoomId: binding.directRoomId,
      },
    };
    const refs: MeetingCoordinatorFileRef[] = [];
    for (const id of asStringArray(run.result.file_refs)) {
      try {
        const ref = await this.#files.readRef(principal, { projectId: binding.projectId!, fileRefId: id });
        if (ref.fileRefId === null) continue;
        refs.push({ fileRefId: ref.fileRefId, spaceId: ref.space.id, projectId: ref.space.projectId, spacePurpose: ref.space.purpose, path: ref.path, mediaType: ref.mediaType, sizeBytes: ref.sizeBytes,
          metadata: ref.metadata, contentText: ref.contentText, fileId: ref.fileId, versionId: ref.versionId });
      } catch {
        // Summary service falls back when a model-provided ref cannot be read.
      }
    }
    return { id: run.id, status: run.status, errorCode: run.errorCode, resultFileRefs: refs,
      unexpectedMessageIds: asStringArray(run.result.message_ids) };
  }
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}
