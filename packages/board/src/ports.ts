import type { RepresentativeScope } from '@webots/contracts';
import type { DbExecutor } from '@webots/db';

/**
 * Task dispatch is implemented by Network so the Task row and its assignment
 * Delivery commit together. Board only depends on this transaction-scoped
 * interface; it never talks to the realtime hub directly.
 */
export interface TaskAssignmentCreateInput {
  readonly taskId: string;
  readonly projectId: string;
  readonly assignmentRevision: string;
  readonly assigneeUserId: string;
  readonly actorUserId: string;
  readonly onBehalfOfUserId: string | null;
  readonly sourceRoomId: string | null;
  readonly sourceMessageId: string | null;
}

export interface TaskAssignmentCancelInput {
  readonly taskId: string;
  readonly reason: string;
  readonly exceptRevision?: string | null;
  readonly actorUserId: string;
  readonly onBehalfOfUserId: string | null;
}

export interface TaskAssignmentPort {
  createForTask(tx: DbExecutor, input: TaskAssignmentCreateInput): Promise<void>;
  cancelForTask(tx: DbExecutor, input: TaskAssignmentCancelInput): Promise<void>;
}

/**
 * A completed Task stores only a file reference id. The Files use case owns
 * the library boundary, so Board asks it to prove the ref belongs to the same
 * project inside the update transaction.
 */
export interface TaskFileRefAssertInput {
  readonly projectId: string;
  readonly organizationId: string;
  readonly userId: string;
  readonly fileRefId: string;
  readonly representative?: RepresentativeScope;
}

export interface TaskFileRefPort {
  assertBelongsToProject(tx: DbExecutor, input: TaskFileRefAssertInput): Promise<void>;
}
