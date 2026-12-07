import type { NetworkRoomSummary, ProjectRoomView } from '@/lib/api/types';

export const PROJECT_GROUP_STATUS_LABELS = {
  active: '进行中',
  dissolved: '已解散',
} as const;

export function projectGroupTitle(
  room: ProjectRoomView,
  summary: NetworkRoomSummary | null,
): string {
  const title = room.title ?? summary?.title ?? null;
  return title !== null && title.trim().length > 0 ? title : '未命名项目群';
}

export function projectGroupInitial(title: string): string {
  return [...title][0] ?? '群';
}

export function roomSummaryFor(
  roomId: string,
  summaries: readonly NetworkRoomSummary[] | undefined,
): NetworkRoomSummary | null {
  return summaries?.find((summary) => summary.id === roomId) ?? null;
}
