import { useCallback } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { queryKeys } from '@/lib/query/keys';
import { retryProjectLibrary } from '../api';

export function useLibraryInvalidation() {
  const queryClient = useQueryClient();
  return useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: queryKeys.library.all });
  }, [queryClient]);
}

export function useRetryLibrary(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => retryProjectLibrary(projectId),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.library.all });
    },
  });
}
