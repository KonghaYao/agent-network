import type { ReactElement } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { TooltipProvider } from '@/components/ui/tooltip';

export function createTestQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: 0, gcTime: Number.POSITIVE_INFINITY },
      mutations: { retry: false },
    },
  });
}

interface RenderAtPathOptions {
  readonly path: string;
  readonly initialEntry: string;
}

export function renderAtPath(element: ReactElement, options: RenderAtPathOptions) {
  const queryClient = createTestQueryClient();
  const router = createMemoryRouter([{ path: options.path, element }], {
    initialEntries: [options.initialEntry],
  });

  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <RouterProvider router={router} />
      </TooltipProvider>
    </QueryClientProvider>,
  );

  return { queryClient, router };
}
