import { createBrowserRouter, Navigate } from 'react-router-dom';
import { MessagesRoute, RoomRoute } from '@/app/messages-routes';
import { projectRoute } from '@/app/project-routes';
import { RouteErrorPage } from '@/app/route-error-page';
import { TaskDetailRoute, TasksRoute } from '@/app/task-routes';
import { RequireAuth } from '@/features/auth/components/require-auth';
import { ContactsPage } from '@/features/contacts/pages/contacts-page';
import { ProjectsPage } from '@/features/projects/pages/projects-page';
import { SettingsPage } from '@/features/settings/pages/settings-page';
import { AppShell } from '@/features/shell/components/app-shell';
import { NotFoundPage } from '@/features/shell/pages/not-found-page';
import { MeetingPage } from '@/features/meetings/pages/meeting-page';

export const router = createBrowserRouter([
  {
    path: '/',
    element: (
      <RequireAuth>
        <AppShell />
      </RequireAuth>
    ),
    errorElement: <RouteErrorPage />,
    children: [
      {
        index: true,
        element: <Navigate to="/projects" replace />,
      },
      {
        path: 'projects',
        element: <ProjectsPage />,
      },
      projectRoute,
      {
        path: 'messages',
        element: <MessagesRoute />,
      },
      {
        path: 'messages/:roomId',
        element: <RoomRoute />,
      },
      {
        path: 'meetings/:meetingId',
        element: <MeetingPage />,
      },
      {
        path: 'tasks',
        element: <TasksRoute />,
      },
      {
        path: 'tasks/:taskId',
        element: <TaskDetailRoute />,
      },
      {
        path: 'contacts',
        element: <ContactsPage />,
      },
      {
        path: 'settings',
        element: <SettingsPage />,
      },
      {
        path: '*',
        element: <NotFoundPage />,
      },
    ],
  },
]);
