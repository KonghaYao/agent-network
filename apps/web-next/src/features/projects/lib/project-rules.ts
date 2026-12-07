import type { ProjectStatus } from '@/lib/api/types';

export const PROJECT_STATUS_LABELS: Readonly<Record<ProjectStatus, string>> = {
  active: '进行中',
  archived: '已归档',
};

export interface ProjectPaneTab {
  readonly key: ProjectPaneKey;
  readonly label: string;
}

export const PROJECT_PANE_KEYS = ['board', 'library', 'members', 'activity'] as const;

export type ProjectPaneKey = (typeof PROJECT_PANE_KEYS)[number];

/** The global third pane: project work surfaces, not chat. */
export const PROJECT_PANE_TABS: readonly ProjectPaneTab[] = [
  { key: 'board', label: 'Board' },
  { key: 'library', label: '资料库' },
  { key: 'members', label: '成员' },
  { key: 'activity', label: '活动' },
];

export function isProjectPaneKey(value: string | null): value is ProjectPaneKey {
  return value !== null && (PROJECT_PANE_KEYS as readonly string[]).includes(value);
}

export function projectPanePath(projectId: string, pane: string): string {
  return `/projects/${encodeURIComponent(projectId)}/${pane}`;
}

/** Kept for callers that still think in project sections. */
export function projectTabPath(projectId: string, tab: string): string {
  return projectPanePath(projectId, tab);
}

export function projectWorkspaceSearch(roomId: string | null): string {
  if (roomId === null || roomId.length === 0) return '';
  return `?room=${encodeURIComponent(roomId)}`;
}

export function projectStatusLabel(status: ProjectStatus): string {
  return PROJECT_STATUS_LABELS[status];
}
