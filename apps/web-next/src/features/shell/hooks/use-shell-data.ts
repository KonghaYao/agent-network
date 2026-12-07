import { useQuery } from '@tanstack/react-query';
import { meQueryOptions } from '@/features/auth/api';
import { roomsQueryOptions } from '@/features/messages/api';
import { projectsQueryOptions } from '@/features/projects/api';

export function useShellData() {
  const me = useQuery(meQueryOptions);
  const projects = useQuery(projectsQueryOptions);
  const rooms = useQuery(roomsQueryOptions);

  return { me, projects, rooms };
}

export type ShellData = ReturnType<typeof useShellData>;
