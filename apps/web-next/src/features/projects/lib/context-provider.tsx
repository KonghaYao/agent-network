import type { ReactNode } from 'react';
import { ProjectContext, type ProjectOutletContext } from '@/features/projects/lib/context';

export function ProjectContextProvider({
  value,
  children,
}: {
  readonly value: ProjectOutletContext;
  readonly children: ReactNode;
}) {
  return <ProjectContext.Provider value={value}>{children}</ProjectContext.Provider>;
}
