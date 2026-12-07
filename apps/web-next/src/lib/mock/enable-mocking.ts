/**
 * MSW is opt-in and dynamically imported so production bundles never download
 * the worker or fixtures.
 */
export async function enableMocking(): Promise<void> {
  if (import.meta.env.VITE_USE_MOCKS !== '1') return;

  const { startMockServiceWorker } = await import('./browser');
  await startMockServiceWorker();
  // The mock BFF does not serve a login page, so seed the double-submit cookie
  // that real unsafe requests expect. Production never reaches this branch.
  document.cookie = 'webots_csrf=mock-csrf-token; path=/; SameSite=Lax';
  document.documentElement.dataset.mockMode = 'true';
}
