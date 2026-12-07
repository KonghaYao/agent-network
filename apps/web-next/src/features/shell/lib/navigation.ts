import type { LucideIcon } from 'lucide-react';
import { ContactRound, FolderKanban, ListTodo, MessagesSquare, Settings } from 'lucide-react';

export interface NavItem {
  readonly label: string;
  readonly to: string;
  readonly icon: LucideIcon;
}

export const primaryNavigation: readonly NavItem[] = [
  { label: '项目', to: '/projects', icon: FolderKanban },
  { label: '会话', to: '/messages', icon: MessagesSquare },
  { label: '任务', to: '/tasks', icon: ListTodo },
  { label: '联系人', to: '/contacts', icon: ContactRound },
  { label: '设置', to: '/settings', icon: Settings },
];
