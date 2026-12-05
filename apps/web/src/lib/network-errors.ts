import { ApiError } from './api.ts';

/**
 * Network social/governance actions have different failure meanings from
 * message sending. Keep the explanations close to the affected screens so a
 * 403 never reads like a missing @target.
 */
export function socialError(error: unknown, fallback = '操作失败，请重试。'): string {
  if (error instanceof ApiError) {
    if (error.status === 401) return '登录已失效，请重新登录。';
    if (error.status === 503) return '服务暂时不可用，请稍后重试。';
    switch (error.code) {
      case 'FORBIDDEN':
        return '当前账号没有执行这个操作的权限。';
      case 'NOT_FOUND':
        return '对象不存在，或你已没有访问权限。';
      case 'CONFLICT':
        return '对象状态已变化，请刷新后重试。';
      case 'TARGET_INVALID':
        return '目标不是当前组织的有效成员，或不属于这个项目群。';
      case 'LIMIT':
        return '已达到允许的数量上限。';
      case 'INVALID_ARGUMENT':
        return `请求参数无效：${error.message}`;
      default:
        return error.status === 403
          ? '当前账号没有执行这个操作的权限。'
          : error.message;
    }
  }
  if (error instanceof TypeError) return '网络连接中断，请检查连接后重试。';
  return fallback;
}

export function governanceError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === 'FORBIDDEN') {
      return '当前角色无权执行这个群治理操作。';
    }
    if (error.code === 'CONFLICT') {
      return error.message.includes('Transfer ownership') ||
        error.message.includes('owner')
        ? '群主需先转让群主或解散群聊，再执行该操作。'
        : '群状态已变化，请刷新后重试。';
    }
    if (error.code === 'TARGET_INVALID') {
      return '该项目群只能加入项目成员；请先把对方加入项目。';
    }
    if (error.code === 'LIMIT') return '群成员或置顶数量已达到上限。';
  }
  return socialError(error);
}
