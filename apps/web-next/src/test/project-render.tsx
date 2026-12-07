import { QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { createMemoryRouter, Navigate, RouterProvider } from 'react-router-dom';
import { Toaster } from '@/components/ui/sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { createTestQueryClient } from '@/test/render';
import { TestShell } from '@/test/test-shell';
import { MembersPage } from '@/features/members/pages/members-page';
import { GroupsPage } from '@/features/groups/pages/groups-page';
import { ProjectActivityPage } from '@/features/projects/pages/project-activity-page';
import { ProjectBoardPage } from '@/features/projects/pages/project-board-page';
import { ProjectDetailPage } from '@/features/projects/components/project-layout';
import { LibraryPage } from '@/features/library/pages/library-page';
import { ProjectSectionNotFoundPage } from '@/features/projects/pages/project-section-not-found-page';
import { ProjectsPage } from '@/features/projects/pages/projects-page';
import { TaskDetailPage } from '@/features/tasks/pages/task-detail-page';
import { TasksPage } from '@/features/tasks/pages/tasks-page';

export function renderProjectAt(initialPath: string) {
  const queryClient = createTestQueryClient();
  const router = createMemoryRouter(
    [
      {
        path: '/',
        element: <TestShell />,
        children: [
          { path: 'projects', element: <ProjectsPage /> },
          {
            path: 'projects/:projectId',
            element: <ProjectDetailPage />,
            children: [
              { index: true, element: <Navigate to="board" replace /> },
              { path: 'board', element: <ProjectBoardPage /> },
              { path: 'members', element: <MembersPage /> },
              { path: 'activity', element: <ProjectActivityPage /> },
              { path: 'library', element: <LibraryPage /> },
              { path: 'groups', element: <GroupsPage /> },
              { path: 'coordinator', element: <div /> },
              { path: '*', element: <ProjectSectionNotFoundPage /> },
            ],
          },
          { path: 'tasks', element: <TasksPage /> },
          { path: 'tasks/:taskId', element: <TaskDetailPage /> },
        ],
      },
    ],
    { initialEntries: [initialPath] },
  );

  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <RouterProvider router={router} />
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>,
  );

  return { queryClient, router };
}
