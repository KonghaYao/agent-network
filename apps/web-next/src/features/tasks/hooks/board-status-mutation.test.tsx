import { QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { useBoardStatusMutation } from '@/features/tasks/hooks/use-board-status-mutation';
import type { TaskView } from '@/lib/api/types';
import { listMockTasks } from '@/lib/mock/project-state';
import { server } from '@/lib/mock/server';
import { createTestQueryClient } from '@/test/render';
import { queryKeys } from '@/lib/query/keys';

const PROJECT_ID = 'prj_peri_close';
const TASK_ID = 'task_acceptance_shots';

describe('useBoardStatusMutation', () => {
  it('applies an optimistic move and rolls it back on STALE_REVISION', async () => {
    const queryClient = createTestQueryClient();
    const tasks = listMockTasks(PROJECT_ID);
    const key = queryKeys.tasks.project(PROJECT_ID);
    queryClient.setQueryData(key, tasks);
    const wrapper = ({ children }: { readonly children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );

    const releaseCalls: (() => void)[] = [];
    server.use(
      http.patch('*/api/tasks/:taskId', async () => {
        await new Promise<void>((resolve) => {
          releaseCalls.push(resolve);
        });
        return HttpResponse.json(
          {
            error: {
              code: 'STALE_REVISION',
              message: 'The record changed; reload before retrying',
            },
          },
          { status: 409 },
        );
      }),
    );

    const { result } = renderHook(() => useBoardStatusMutation(PROJECT_ID), { wrapper });
    const target = tasks.find((task) => task.id === TASK_ID);
    if (target === undefined) throw new Error('Mock task missing');

    const promise = result.current.mutateAsync({
      taskId: target.id,
      revision: target.revision,
      status: 'running',
    });

    await waitFor(() => {
      const current = queryClient.getQueryData<TaskView[]>(key);
      expect(current?.find((task) => task.id === TASK_ID)?.status).toBe('running');
    });

    await waitFor(() => {
      expect(releaseCalls.length).toBeGreaterThan(0);
    });
    releaseCalls[0]?.();

    await expect(promise).rejects.toMatchObject({ code: 'STALE_REVISION' });

    await waitFor(() => {
      const current = queryClient.getQueryData<TaskView[]>(key);
      expect(current?.find((task) => task.id === TASK_ID)?.status).toBe('pending');
    });
  });
});
