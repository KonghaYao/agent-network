import { createContext, useContext } from 'react';
import type { ProjectDetailView } from '@/lib/api/types';

export interface ProjectOutletContext {
  readonly detail: ProjectDetailView;
  readonly projectId: string;
}

export const ProjectContext = createContext<ProjectOutletContext | null>(null);

/**
 * The project workspace renders chat tabs and the context pane itself, so the
 * project detail is shared through an explicit context instead of an Outlet.
 * Nested pane routes keep working because the provider wraps the whole layout.
 */
export function useProjectContext(): ProjectOutletContext {
  const context = useContext(ProjectContext);
  if (context === null) {
    throw new Error('useProjectContext 必须在 ProjectContextProvider 内使用');
  }
  return context;
}
