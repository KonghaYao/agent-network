/**
 * PWA runtime: Service Worker registration, update detection, install prompt,
 * offline state and logout cache clearing.
 *
 * The worker is only registered after the SPA confirms an authenticated
 * session. Logging out clears every `webots-pwa-*` cache and unregisters this
 * app's worker, so the next account starts from a fresh static shell.
 */
declare const __WEBOTS_PWA_BUILD_ID__: string;

const BUILD_ID =
  typeof __WEBOTS_PWA_BUILD_ID__ === 'undefined' ? 'dev' : __WEBOTS_PWA_BUILD_ID__;
const CACHE_PREFIX = 'webots-pwa-';
const SW_URL = '/sw.js';
const STATE_EVENT = 'webots:pwa-state';
const UPDATE_CHECK_INTERVAL_MS = 5 * 60 * 1000;

export interface PwaState {
  readonly supported: boolean;
  readonly secureContext: boolean;
  readonly registered: boolean;
  readonly controlled: boolean;
  readonly online: boolean;
  readonly updateReady: boolean;
  readonly installAvailable: boolean;
  readonly installed: boolean;
  readonly buildId: string;
  readonly cacheNames: readonly string[];
  readonly error: string | null;
}

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  readonly userChoice: Promise<{ readonly outcome: 'accepted' | 'dismissed'; readonly platform: string }>;
}

interface PwaBridge {
  readonly getState: () => PwaState;
  readonly start: () => Promise<void>;
  readonly checkForUpdate: () => Promise<void>;
  readonly applyUpdate: () => Promise<void>;
  readonly clearCaches: () => Promise<void>;
  readonly getCacheNames: () => Promise<string[]>;
  readonly getRegistration: () => ServiceWorkerRegistration | null;
  readonly install: () => Promise<'accepted' | 'dismissed' | 'unavailable'>;
}

declare global {
  interface Window {
    __webotsPwa?: PwaBridge;
  }
}

let state: PwaState = {
  supported: typeof navigator !== 'undefined' && 'serviceWorker' in navigator,
  secureContext: typeof window !== 'undefined' && window.isSecureContext,
  registered: false,
  controlled: false,
  online: typeof navigator === 'undefined' ? true : navigator.onLine,
  updateReady: false,
  installAvailable: false,
  installed: false,
  buildId: BUILD_ID,
  cacheNames: [],
  error: null,
};

let bootstrapDone = false;
let startPromise: Promise<void> | null = null;
let registrationRef: ServiceWorkerRegistration | null = null;
let deferredPrompt: BeforeInstallPromptEvent | null = null;
let hadController = false;
let applyRequested = false;
let reloading = false;
let lastUpdateCheck = 0;

function setState(patch: Partial<PwaState>): void {
  state = { ...state, ...patch };
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<PwaState>(STATE_EVENT, { detail: state }));
}

export function getPwaState(): PwaState {
  return state;
}

export function subscribePwaState(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = (): void => listener();
  window.addEventListener(STATE_EVENT, handler);
  return () => window.removeEventListener(STATE_EVENT, handler);
}

function describeError(error: unknown): string {
  if (error instanceof Error) return error.message.slice(0, 200);
  return String(error).slice(0, 200);
}

function isStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  const navigatorWithStandalone = navigator as Navigator & { readonly standalone?: boolean };
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    navigatorWithStandalone.standalone === true
  );
}

async function ownCacheNames(): Promise<string[]> {
  if (typeof window === 'undefined' || !('caches' in window)) return [];
  const keys = await caches.keys();
  return keys.filter((name) => name.startsWith(CACHE_PREFIX)).sort();
}

async function refreshCacheNames(): Promise<void> {
  try {
    setState({ cacheNames: await ownCacheNames() });
  } catch (error) {
    setState({ error: describeError(error) });
  }
}

function waitForController(timeoutMs: number): Promise<void> {
  if (navigator.serviceWorker.controller !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = window.setTimeout(finish, timeoutMs);
    function finish(): void {
      window.clearTimeout(timer);
      navigator.serviceWorker.removeEventListener('controllerchange', finish);
      resolve();
    }
    navigator.serviceWorker.addEventListener('controllerchange', finish);
  });
}

function watchRegistration(registration: ServiceWorkerRegistration): void {
  registration.addEventListener('updatefound', () => {
    const installing = registration.installing;
    if (installing === null) return;
    installing.addEventListener('statechange', () => {
      if (installing.state !== 'installed') return;
      if (!hadController) {
        void refreshCacheNames();
        return;
      }
      setState({ updateReady: true, error: null });
    });
  });
}

async function registerWorker(): Promise<void> {
  if (!import.meta.env.PROD) {
    // Vite dev serves `public/sw.js` without the build-time placeholders, so
    // only register the generated worker from a production build.
    setState({
      supported: false,
      error: '开发模式不注册 Service Worker；生产构建启用离线能力',
    });
    return;
  }
  if (!('serviceWorker' in navigator)) {
    setState({ supported: false, error: 'SERVICE_WORKER_UNSUPPORTED' });
    return;
  }
  if (!window.isSecureContext) {
    setState({ supported: false, error: 'INSECURE_CONTEXT' });
    return;
  }

  hadController = navigator.serviceWorker.controller !== null;
  const registration = await navigator.serviceWorker.register(SW_URL, {
    scope: '/',
    updateViaCache: 'none',
  });
  registrationRef = registration;
  watchRegistration(registration);

  await navigator.serviceWorker.ready;
  await waitForController(3000);
  hadController = hadController || navigator.serviceWorker.controller !== null;

  setState({
    supported: true,
    secureContext: true,
    registered: true,
    controlled: navigator.serviceWorker.controller !== null,
    cacheNames: await ownCacheNames(),
    error: null,
  });

  if (registration.waiting !== null && hadController) {
    setState({ updateReady: true });
  }

  lastUpdateCheck = Date.now();
  void registration.update().catch(() => {
    // A failed background check is not fatal; the next visibility change retries.
  });
}

export function startPwa(): Promise<void> {
  if (startPromise !== null) return startPromise;
  startPromise = registerWorker().catch((error: unknown) => {
    startPromise = null;
    setState({
      supported: 'serviceWorker' in navigator,
      secureContext: typeof window !== 'undefined' && window.isSecureContext,
      error: describeError(error),
    });
  });
  return startPromise;
}

export async function checkForUpdate(): Promise<void> {
  const registration =
    registrationRef ??
    (typeof navigator !== 'undefined' && 'serviceWorker' in navigator
      ? ((await navigator.serviceWorker.getRegistration('/')) ?? null)
      : null);
  if (registration === null) {
    await startPwa();
    return;
  }
  registrationRef = registration;
  try {
    await registration.update();
    lastUpdateCheck = Date.now();
    if (registration.waiting !== null && navigator.serviceWorker.controller !== null) {
      setState({ updateReady: true, error: null });
    } else {
      setState({ error: null });
    }
  } catch (error) {
    setState({ error: describeError(error) });
  }
}

export async function applyUpdate(): Promise<void> {
  const registration = registrationRef;
  let waiting = registration?.waiting ?? null;
  if (waiting === null) {
    await checkForUpdate();
    waiting = registrationRef?.waiting ?? null;
  }
  if (waiting === null) return;

  applyRequested = true;
  waiting.postMessage({ type: 'SKIP_WAITING' });
  window.setTimeout(() => {
    if (applyRequested && !reloading) {
      reloading = true;
      window.location.reload();
    }
  }, 5000);
}

export async function clearPwaCaches(): Promise<void> {
  if (typeof window === 'undefined' || !('caches' in window)) return;
  const names = await caches.keys();
  await Promise.all(
    names.filter((name) => name.startsWith(CACHE_PREFIX)).map((name) => caches.delete(name)),
  );
  await refreshCacheNames();
}

export async function promptInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  if (deferredPrompt === null) return 'unavailable';
  const prompt = deferredPrompt;
  deferredPrompt = null;
  setState({ installAvailable: false });
  await prompt.prompt();
  const choice = await prompt.userChoice;
  return choice.outcome;
}

function isOurRegistration(registration: ServiceWorkerRegistration): boolean {
  const scriptUrl =
    registration.active?.scriptURL ??
    registration.waiting?.scriptURL ??
    registration.installing?.scriptURL;
  return scriptUrl === new URL(SW_URL, window.location.origin).href;
}

async function clearForLogout(): Promise<void> {
  try {
    await clearPwaCaches();
  } catch {
    // Logout must proceed even when Cache Storage is unavailable.
  }
  try {
    const registrations = await navigator.serviceWorker.getRegistrations();
    await Promise.all(
      registrations.filter(isOurRegistration).map((registration) => registration.unregister()),
    );
  } catch {
    // Ignore an unregister failure; the caches are already gone.
  }
  registrationRef = null;
  startPromise = null;
  hadController = false;
  applyRequested = false;
  setState({
    registered: false,
    controlled: false,
    updateReady: false,
    cacheNames: [],
  });
}

function onDocumentClick(event: MouseEvent): void {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  ) {
    return;
  }
  const target = event.target;
  if (!(target instanceof Element)) return;
  const anchor = target.closest('a[href]');
  if (!(anchor instanceof HTMLAnchorElement)) return;

  const url = new URL(anchor.href, window.location.href);
  if (url.origin !== window.location.origin || url.pathname !== '/auth/logout') return;

  event.preventDefault();
  const destination = url.href;
  const navigationBoundary = new Promise<void>((resolve) => {
    window.setTimeout(resolve, 3000);
  });
  void Promise.race([clearForLogout(), navigationBoundary]).finally(() => {
    window.location.assign(destination);
  });
}

export function bootstrapPwa(): void {
  if (bootstrapDone || typeof window === 'undefined') return;
  bootstrapDone = true;

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredPrompt = event as BeforeInstallPromptEvent;
    setState({ installAvailable: true });
  });

  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    setState({ installAvailable: false, installed: true });
  });

  window.addEventListener('offline', () => setState({ online: false }));
  window.addEventListener('online', () => setState({ online: true }));

  navigator.serviceWorker?.addEventListener('controllerchange', () => {
    if (!hadController) {
      hadController = true;
      setState({ controlled: true });
      void refreshCacheNames();
      return;
    }
    void refreshCacheNames().then(() => {
      if (applyRequested && !reloading) {
        reloading = true;
        window.location.reload();
      }
    });
  });

  document.addEventListener('click', onDocumentClick);
  document.addEventListener('visibilitychange', () => {
    if (
      document.visibilityState === 'visible' &&
      registrationRef !== null &&
      Date.now() - lastUpdateCheck > UPDATE_CHECK_INTERVAL_MS
    ) {
      void checkForUpdate();
    }
  });

  window.__webotsPwa = {
    getState: getPwaState,
    start: startPwa,
    checkForUpdate,
    applyUpdate,
    clearCaches: clearPwaCaches,
    getCacheNames: ownCacheNames,
    getRegistration: () => registrationRef,
    install: promptInstall,
  };

  setState({ installed: isStandalone() });
}
