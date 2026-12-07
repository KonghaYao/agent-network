import { Navigate, type RouteObject } from 'react-router-dom';
import {
  MembersRoute,
  ProjectActivityRoute,
  ProjectBoardRoute,
  ProjectCoordinatorRoute,
  ProjectGroupsRoute,
  ProjectLayoutRoute,
  ProjectLibraryRoute,
  ProjectSectionRoute,
} from '@/app/project-route-elements';

export const projectRoute: RouteObject = {
  path: 'projects/:projectId',
  element: <ProjectLayoutRoute />,
  children: [
    { index: true, element: <Navigate to="board" replace /> },
    { path: 'board', element: <ProjectBoardRoute /> },
    { path: 'members', element: <MembersRoute /> },
    { path: 'activity', element: <ProjectActivityRoute /> },
    { path: 'groups', element: <ProjectGroupsRoute /> },
    { path: 'library', element: <ProjectLibraryRoute /> },
    { path: 'coordinator', element: <ProjectCoordinatorRoute /> },
    { path: '*', element: <ProjectSectionRoute /> },
  ],
};
