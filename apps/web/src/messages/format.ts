import { ApiError } from '../lib/api.ts';
import type {
  DeliveryStatus,
  InboxEvent,
  NetworkRoomSummary,
  PersonKind,
} from '../lib/network-api.ts';

export function roomDisplayName(room: NetworkRoomSummary): string {
  if (room.kind === 'direct') {
    return room.directPeer?.displayName ?? '私聊';
  }
  const title = room.title?.trim() ?? '';
  return title === '' ? '群聊' : title;
}

export function roomAvatarText(room: NetworkRoomSummary): string {
  if (room.kind === 'group') return '群';
  return firstGrapheme(roomDisplayName(room));
}

export function roomMeta(room: NetworkRoomSummary): string {
  if (room.kind === 'group') return `${String(room.memberCount)} 位成员`;
  const peer = room.directPeer;
  if (peer === null) return '私聊';
  return peer.kind === 'agent' ? 'Agent 私聊' : '私聊';
}

export function kindLabel(kind: PersonKind): string {
  return kind === 'agent' ? 'Agent' : '人类';
}

export function formatListTime(value: string | null): string {
  if (value === null) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  if (sameDay(date, now)) {
    return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(date, yesterday)) return '昨天';
  if (date.getFullYear() === now.getFullYear()) {
    return `${String(date.getMonth() + 1)}月${String(date.getDate())}日`;
  }
  return `${String(date.getFullYear())}/${String(date.getMonth() + 1)}/${String(date.getDate())}`;
}

export function formatMessageTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
}

export function formatFullTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function deliveryStatusLabel(status: DeliveryStatus): string {
  switch (status) {
    case 'pending':
      return '待处理';
    case 'claimed':
      return '处理中';
    case 'completed':
      return '已完成';
    case 'failed':
      return '失败';
    case 'cancelled':
      return '已取消';
  }
}

export function deliveryStatusClass(status: DeliveryStatus): string {
  return `delivery-status delivery-${status}`;
}

export function deliveryStatusText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  switch (value) {
    case 'pending':
    case 'claimed':
    case 'completed':
    case 'failed':
    case 'cancelled':
      return deliveryStatusLabel(value);
    default:
      return value;
  }
}

export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    switch (error.code) {
      case 'TARGET_INVALID':
        return '部分提醒或派活目标已不在会话中，请重新选择目标。';
      case 'MEMBERSHIP_GENERATION_STALE':
        return '会话成员已变化，请刷新后再发送。';
      case 'CLAIM_CONFLICT':
        return '这个任务已被其他人接手。';
      case 'FORBIDDEN':
        return '当前账号没有执行该操作的权限。';
      case 'NOT_FOUND':
        return '会话或消息不存在，或你已不在该会话中。';
      case 'CONFLICT':
        return '请求发生冲突，草稿已保留，请重试。';
      case 'LIMIT':
        return '内容或目标数量超过限制，请精简后重试。';
      case 'INVALID_ARGUMENT':
        return `请求参数无效：${error.message}`;
      case 'UNAUTHORIZED':
        return '登录已失效，请重新登录。';
      default:
        if (error.status === 503) return '消息服务暂时不可用，请稍后重试。';
        return error.message;
    }
  }
  if (error instanceof TypeError) {
    return '网络连接中断，正在保留当前内容。';
  }
  return '操作失败，请重试。';
}

export function inboxEventText(event: InboxEvent): string {
  const inRoom = typeof event.payload.roomId === 'string';
  switch (event.type) {
    case 'delivery.created':
      return inRoom ? '收到会话中的新处理请求' : '收到新的处理请求';
    case 'delivery.claimed':
      return '请求已被领取，正在处理';
    case 'delivery.completed':
      return '处理请求已完成';
    case 'delivery.failed':
      return '处理请求失败';
    case 'delivery.retried':
      return '处理请求重新进入待处理';
    case 'delivery.released':
      return '处理请求已释放，等待重新领取';
    case 'delivery.cancelled':
      return '处理请求已取消';
    default:
      return event.type;
  }
}

export function truncate(value: string, max: number): string {
  const chars = [...value];
  if (chars.length <= max) return value;
  return `${chars.slice(0, max).join('')}…`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${String(Math.round(bytes))} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function firstGrapheme(value: string): string {
  const trimmed = value.trim();
  if (trimmed === '') return '?';
  return [...trimmed][0] ?? '?';
}

export function unreadBoundarySeq(room: NetworkRoomSummary): bigint | null {
  if (room.unreadCount <= 0) return null;
  const head = BigInt(room.headSeq);
  const lastRead = head - BigInt(room.unreadCount);
  return lastRead + 1n > 0n ? lastRead + 1n : 1n;
}

function sameDay(left: Date, right: Date): boolean {
  return (
    left.getFullYear() === right.getFullYear() &&
    left.getMonth() === right.getMonth() &&
    left.getDate() === right.getDate()
  );
}
