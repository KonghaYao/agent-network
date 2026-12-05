import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { OfflineBanner } from './components/OfflineBanner.tsx';
import { PwaUpdateBanner } from './pwa/InstallPrompt.tsx';
import { bootstrapPwa } from './pwa/register.ts';
import './styles.css';
import './workspace.css';

bootstrapPwa();

const root = document.getElementById('root');
if (root === null) {
  throw new Error('Root element #root is missing');
}

createRoot(root).render(
  <StrictMode>
    <ErrorBoundary>
      <OfflineBanner />
      <App />
      <PwaUpdateBanner />
    </ErrorBoundary>
  </StrictMode>,
);
