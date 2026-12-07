import { BoardPage } from '@/features/tasks/pages/board-page';

/**
 * The project layout owns the project header and tabs; Board itself is a task
 * feature so it can share query keys with My Tasks and the right panel.
 */
export function ProjectBoardPage() {
  return <BoardPage />;
}
