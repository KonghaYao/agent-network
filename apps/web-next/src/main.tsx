import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router-dom';
import { AppProviders } from '@/app/providers/app-providers';
import { router } from '@/app/router';
import { enableMocking } from '@/lib/mock/enable-mocking';
import '@/styles/globals.css';

async function bootstrap(): Promise<void> {
  await enableMocking();

  const rootElement = document.getElementById('root');
  if (rootElement === null) throw new Error('Root element #root is missing');

  createRoot(rootElement).render(
    <StrictMode>
      <AppProviders>
        <RouterProvider router={router} />
      </AppProviders>
    </StrictMode>,
  );
}

void bootstrap().catch((error: unknown) => {
  console.error(
    'WebNext bootstrap failed',
    error instanceof Error ? error.message : 'Unknown error',
  );
  const rootElement = document.getElementById('root');
  if (rootElement !== null) {
    rootElement.textContent = '应用加载失败，请刷新页面。';
  }
});
