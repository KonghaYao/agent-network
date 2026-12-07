import { ApiError } from '@/lib/api/types';

export interface DescribedMessageError {
  readonly message: string;
  readonly code: string | null;
  readonly status: number | null;
  /** The user may retry the exact same identity without duplicating a message. */
  readonly retryable: boolean;
  readonly staleMembership: boolean;
  readonly targetInvalid: boolean;
}

const FALLBACK = '消息发送失败，请重试';

/**
 * Errors from the send endpoint are shown inline in the Composer. Nothing is
 * silently swallowed: the draft and its send identity stay intact so “重试发送”
 * is idempotent.
 */
export function describeMessageError(error: unknown): DescribedMessageError {
  if (!(error instanceof ApiError)) {
    return {
      message: error instanceof Error && error.message.length > 0 ? error.message : FALLBACK,
      code: null,
      status: null,
      retryable: true,
      staleMembership: false,
      targetInvalid: false,
    };
  }

  const base = {
    code: error.code,
    status: error.status,
    staleMembership: error.code === 'MEMBERSHIP_GENERATION_STALE',
    targetInvalid: error.code === 'TARGET_INVALID',
  } as const;

  if (error.status === 401) {
    return {
      ...base,
      message: '登录已失效，请重新登录后再发送（草稿会保留）。',
      retryable: false,
    };
  }
  if (error.code === 'TARGET_INVALID') {
    return {
      ...base,
      message: '提醒或派活目标已不是会话成员，请刷新成员后重新选择。',
      retryable: true,
    };
  }
  if (error.code === 'MEMBERSHIP_GENERATION_STALE') {
    return {
      ...base,
      message: '会话成员已变化，正在刷新，请重试发送。',
      retryable: true,
    };
  }
  if (error.code === 'LIMIT') {
    return {
      ...base,
      message: `已达上限：${error.message}`,
      retryable: false,
    };
  }
  if (error.code === 'CONFLICT') {
    return {
      ...base,
      message: '这条消息与之前的发送记录冲突，请修改内容后再发送。',
      retryable: false,
    };
  }
  if (error.code === 'CSRF_MISSING' || (error.status === 403 && /csrf/i.test(error.message))) {
    return {
      ...base,
      message: '会话校验已过期，请刷新页面后重试（草稿会保留）。',
      retryable: false,
    };
  }
  if (error.status === 429) {
    return {
      ...base,
      message: '发送太频繁，请稍等几秒再重试。',
      retryable: true,
    };
  }
  if (error.status === 403) {
    return {
      ...base,
      message: '当前会话不允许发送消息（权限不足）。',
      retryable: false,
    };
  }
  if (error.status === 404) {
    return {
      ...base,
      message: '会话不存在或你已不在成员列表中。',
      retryable: false,
    };
  }
  if (error.status === 0 || error.code === 'NETWORK_ERROR') {
    return {
      ...base,
      message: '网络连接失败，草稿已保留，可重试发送。',
      retryable: true,
    };
  }
  if (error.status === 503) {
    return {
      ...base,
      message: '服务暂时不可用，草稿已保留，可稍后重试。',
      retryable: true,
    };
  }
  return {
    ...base,
    message: error.message.length > 0 ? error.message : FALLBACK,
    retryable: true,
  };
}
