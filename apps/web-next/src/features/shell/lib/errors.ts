import { ApiError } from '@/lib/api/types';

export function describeActionError(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    if (error.status === 401) return '登录已失效，请重新登录后再试。';
    return error.message.length > 0 ? error.message : fallback;
  }
  if (error instanceof Error && error.message.length > 0) return error.message;
  return fallback;
}
