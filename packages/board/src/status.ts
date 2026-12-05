import { AppError } from '@webots/contracts';
import type { TaskStatus, TodoStatus } from './contracts.ts';

const ALLOWED_TRANSITIONS: Readonly<Record<TaskStatus, readonly TaskStatus[]>> = {
  pending: ['running', 'blocked', 'done', 'closed'],
  running: ['blocked', 'done', 'closed'],
  blocked: ['running', 'done', 'closed'],
  done: ['pending', 'running', 'closed'],
  closed: ['pending', 'running'],
};

export function assertStatusTransition(
  from: TaskStatus | TodoStatus,
  to: TaskStatus | TodoStatus,
): void {
  if (from === to) return;
  if (!ALLOWED_TRANSITIONS[from].includes(to)) {
    throw new AppError('CONFLICT', `Cannot move ${from} task directly to ${to}`, {
      details: [{ field: 'status', reason: `${from}_to_${to}` }],
    });
  }
}

export function isTerminal(status: TaskStatus | TodoStatus): boolean {
  return status === 'done' || status === 'closed';
}

export function isReopen(from: TaskStatus | TodoStatus, to: TaskStatus | TodoStatus): boolean {
  return isTerminal(from) && !isTerminal(to);
}
