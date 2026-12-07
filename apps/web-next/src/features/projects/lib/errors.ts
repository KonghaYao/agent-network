import { ApiError } from '@/lib/api/types';

/**
 * The API returns stable error codes but human-readable English messages for
 * the project domain. Keep the mapping in one place so dialogs, menus and
 * toasts describe the same rule the server enforces.
 */
export function describeProjectError(error: unknown, fallback: string): string {
  if (!(error instanceof ApiError)) {
    if (error instanceof Error && error.message.length > 0) return error.message;
    return fallback;
  }
  if (error.status === 401) return '登录已失效，请重新登录后再试。';

  const message = error.message.toLowerCase();
  if (error.code === 'CONFLICT' && message.includes('at least one owner')) {
    return '项目必须保留至少一位所有者。';
  }
  if (error.code === 'CONFLICT' && message.includes('already an active project member')) {
    return '该用户已经是项目成员。';
  }
  if (error.code === 'CONFLICT' && message.includes('already pending')) {
    return '该用户已有待处理的邀请。';
  }
  if (error.code === 'FORBIDDEN' && message.includes('owner or admin')) {
    return '只有项目所有者可以授予或修改所有者/管理员角色。';
  }
  if (error.code === 'FORBIDDEN') return '当前角色没有执行该操作的权限。';
  if (error.code === 'TARGET_INVALID') return '部分用户不是当前组织的活跃成员。';
  if (error.code === 'NOT_FOUND') return '项目或成员不存在，可能已被移除。';
  if (error.code === 'UNAVAILABLE') return '服务暂时不可用，请稍后重试。';
  return error.message.length > 0 ? error.message : fallback;
}
