import { ApiError } from '@/lib/api/types';

/**
 * The annotation API returns stable error codes with English detail messages.
 * Translate the rules that the UI can act on, and keep one fallback for the
 * rest so contacts, dialogs and toasts describe the same failure.
 */
export function describeContactError(error: unknown, fallback: string): string {
  if (!(error instanceof ApiError)) {
    if (error instanceof Error && error.message.length > 0) return error.message;
    return fallback;
  }
  if (error.status === 401) return '登录已失效，请重新登录后再试。';
  if (error.status === 404) return '目标用户或标签不存在，可能已被移除。';
  if (error.status === 403) return '没有权限修改该备注或标签。';
  if (error.code === 'TARGET_INVALID') return '目标不是当前组织的有效成员。';

  const message = error.message.toLowerCase();
  if (error.code === 'CONFLICT') {
    if (message.includes('tag with this name')) return '标签名已存在，请换一个名称。';
    if (message.includes('already a contact')) return '对方已经是你的联系人。';
    if (message.includes('already sent a contact request')) {
      return '对方已向你发送请求，请在请求列表中处理。';
    }
    if (message.includes('no longer pending')) return '该请求已被处理，请刷新请求列表。';
    return '操作冲突，请刷新后重试。';
  }
  if (error.code === 'FORBIDDEN') {
    if (message.includes('tag does not belong')) return '所选标签不属于当前账号。';
    return '当前账号没有执行该操作的权限。';
  }
  if (error.code === 'INVALID_ARGUMENT') {
    if (message.includes('remark must be')) return '备注需为 1–64 个字符。';
    if (message.includes('tagids must contain')) return '每个联系人最多选择 10 个标签。';
    if (message.includes('name must be')) return '标签名需为 1–32 个字符。';
    if (message.includes('at most') && message.includes('tags')) {
      return '标签数量已达上限（50 个）。';
    }
    if (message.includes('at most') && message.includes('ids')) {
      return '一次最多读取 50 位联系人的备注。';
    }
    return '输入不符合要求，请检查后重试。';
  }
  if (error.code === 'UNAVAILABLE') return '服务暂时不可用，请稍后重试。';
  return error.message.length > 0 ? error.message : fallback;
}
