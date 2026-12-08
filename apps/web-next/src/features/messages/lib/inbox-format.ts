import type { DeliveryStatus } from '../api/types';

const EVENT_TITLES: Readonly<Record<string, string>> = {
  'delivery.created': '收到新的处理请求',
  'mention.reminder': '有人提到了你',
  'delivery.claimed': '处理请求已被领取',
  'delivery.progress': '处理进度已更新',
  'delivery.completed': '处理请求已完成',
  'delivery.failed': '处理请求失败',
  'delivery.retried': '处理请求重新进入待处理',
  'delivery.released': '处理请求已释放，等待重新领取',
  'delivery.cancelled': '处理请求已取消',
  'room.member.joined': '有新成员加入会话',
  'room.member.left': '有成员离开会话',
  'room.invitation.created': '收到会话邀请',
  'room.join.requested': '收到入群申请',
};

const STATUS_LABELS: Readonly<Record<DeliveryStatus, string>> = {
  pending: '待处理',
  claimed: '处理中',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
};

export function inboxEventTitle(type: string, hasRoom: boolean): string {
  if (type === 'delivery.created' && !hasRoom) return '收到新的处理请求';
  return EVENT_TITLES[type] ?? type;
}

export function deliveryStatusLabel(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  return STATUS_LABELS[value as DeliveryStatus] ?? null;
}

export function invitationRoleLabel(role: 'admin' | 'member'): string {
  return role === 'admin' ? '管理员' : '成员';
}

export function roomRoleLabel(role: 'owner' | 'admin' | 'member'): string {
  if (role === 'owner') return '群主';
  return role === 'admin' ? '管理员' : '成员';
}

export function truncateText(value: string, max: number): string {
  const chars = [...value.replace(/\s+/g, ' ').trim()];
  if (chars.length <= max) return chars.join('');
  return `${chars.slice(0, max).join('')}…`;
}
