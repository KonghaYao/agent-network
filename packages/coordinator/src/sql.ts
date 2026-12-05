import { AppError } from '@webots/contracts';
import { parseUuid } from '@webots/project';

export { dateString, isUniqueViolation, parseUuid, seqString } from '@webots/project';

export function bindingNotFound(): AppError {
  return new AppError('NOT_FOUND', 'Coordinator binding not found');
}

export function runNotFound(): AppError {
  return new AppError('NOT_FOUND', 'Coordinator run not found');
}

export function watchNotFound(): AppError {
  return new AppError('NOT_FOUND', 'Coordinator watch not found');
}

export function invalidToken(message = 'Coordinator token is invalid'): AppError {
  return new AppError('UNAUTHORIZED', message);
}

export function forbiddenBinding(message = 'Coordinator binding cannot be used'): AppError {
  return new AppError('FORBIDDEN', message);
}

export function parseLimit(value: unknown, fallback: number, max: number): number {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > max) {
    throw new AppError('INVALID_ARGUMENT', `limit must be between 1 and ${max}`);
  }
  return value;
}

export function parseSeq(value: unknown, field: string): string {
  if (typeof value !== 'string' || !/^\d{1,19}$/.test(value)) {
    throw new AppError('INVALID_ARGUMENT', `${field} must be a non-negative integer string`);
  }
  return value;
}
