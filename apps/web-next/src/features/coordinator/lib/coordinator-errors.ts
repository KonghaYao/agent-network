import { ApiError } from '@/lib/api/types';

/**
 * Coordinator errors mix scope failures, binding ownership and run state. Keep
 * the mapping here so toasts and inline notices agree with the server rules.
 */
export function describeCoordinatorError(error: unknown, fallback: string): string {
  if (!(error instanceof ApiError)) {
    if (error instanceof Error && error.message.length > 0) return error.message;
    return fallback;
  }
  if (error.status === 401) return '登录已失效，请重新登录后再试。';
  if (error.code === 'NETWORK_ERROR') return '无法连接服务器，请检查网络后重试。';

  const message = error.message.toLowerCase();
  if (error.code === 'CONFLICT') {
    if (message.includes('already active')) {
      return '已有运行中的请求，请等待完成或取消后再发送。';
    }
    if (message.includes('terminal')) return '运行已经结束，不能取消。';
    if (message.includes('failed or cancelled')) {
      return '只有失败或已取消的运行可以重试。';
    }
    return 'Coordinator 状态已变化，请刷新后重试。';
  }
  if (error.code === 'FORBIDDEN') {
    if (message.includes('network:write')) {
      return '当前账号缺少 network:write 权限，不能操作 Coordinator。';
    }
    if (message.includes('not active')) return 'Coordinator 未启用或已停用。';
    return '当前账号或项目角色没有执行该操作的权限。';
  }
  if (error.code === 'NOT_FOUND') {
    return 'Coordinator 不存在，或你不是该绑定的发起人。';
  }
  if (error.code === 'INVALID_ARGUMENT') {
    if (message.includes('network:write')) return '当前账号不能操作 Coordinator。';
    if (message.includes('human')) return '只有人类成员可以启用 Coordinator。';
    return error.message.length > 0 ? error.message : '请求参数不正确。';
  }
  if (error.code === 'UNAVAILABLE') return 'Coordinator 服务暂时不可用，请稍后重试。';
  return error.message.length > 0 ? error.message : fallback;
}
