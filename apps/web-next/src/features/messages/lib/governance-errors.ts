import { ApiError } from '@/lib/api/types';

/**
 * Governance failures need different explanations than message sending: a 403
 * here means the caller's room role is insufficient, not a missing @target.
 */
export function describeGovernanceError(error: unknown, fallback = '操作失败，请重试。'): string {
  if (error instanceof ApiError) {
    if (error.status === 401) return '登录已失效，请重新登录。';
    if (error.status === 503) return '服务暂时不可用，请稍后重试。';
    switch (error.code) {
      case 'FORBIDDEN':
        return '当前角色无权执行这个群治理操作。';
      case 'NOT_FOUND':
        return '会话或成员不存在，或你已没有访问权限。';
      case 'CONFLICT':
        return /owner|transfer/i.test(error.message)
          ? '群主需先转让群主或解散群聊，再执行该操作。'
          : '会话状态已变化，请刷新后重试。';
      case 'TARGET_INVALID':
        return '该项目群只能邀请项目成员；请先把对方加入项目。';
      case 'LIMIT':
        return '群成员数量已达到上限。';
      case 'INVALID_ARGUMENT':
        return `请求参数无效：${error.message}`;
      default:
        if (error.status === 403) return '当前角色无权执行这个群治理操作。';
        return error.message.length > 0 ? error.message : fallback;
    }
  }
  if (error instanceof TypeError) return '网络连接中断，请检查连接后重试。';
  return error instanceof Error && error.message.length > 0 ? error.message : fallback;
}
