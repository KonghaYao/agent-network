import { AppError, type RepresentativeScope } from '@webots/contracts';
import type { DbExecutor } from '@webots/db';
import { loadProjectLibrary } from './access.ts';
import { findFileRefById } from './repository.ts';

export interface TaskFileRefAssertInput {
  readonly projectId: string;
  readonly organizationId: string;
  readonly userId: string;
  readonly fileRefId: string;
  readonly representative?: RepresentativeScope;
}

/**
 * Structural implementation of Board's `TaskFileRefPort`. The ref must exist in
 * the same project's library space; an id from another project is rejected even
 * though the database foreign key alone would accept it.
 */
export async function assertTaskFileRefBelongsToProject(
  tx: DbExecutor,
  input: TaskFileRefAssertInput,
): Promise<void> {
  const access = await loadProjectLibrary(
    tx,
    input.userId,
    input.organizationId,
    input.projectId,
    false,
    input.representative ?? null,
  );
  const ref = await findFileRefById(tx, access.space.id, input.fileRefId);
  if (ref === null) {
    throw new AppError(
      'TARGET_INVALID',
      'File reference does not belong to this project library',
      {
        details: [
          { field: 'resultFileRefId', reason: 'not_in_project_library' },
        ],
      },
    );
  }
}

export const taskFileRefPort = {
  assertBelongsToProject: assertTaskFileRefBelongsToProject,
};
