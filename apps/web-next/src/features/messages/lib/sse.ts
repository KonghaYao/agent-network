/**
 * Browser EventSource lifecycle shared by room and inbox streams.
 *
 * Native EventSource retries forever on its own schedule, which cannot express
 * exponential backoff or a low-frequency polling fallback. This wrapper closes
 * the native source on error and owns reconnects, visibility pauses and the
 * degraded threshold.
 */
export type SseStatus = 'connecting' | 'open' | 'degraded' | 'paused' | 'closed';

export const SSE_RECONNECT_BASE_MS = 1_000;
export const SSE_RECONNECT_MAX_MS = 30_000;
export const SSE_FALLBACK_AFTER = 3;

export interface SseSubscriptionOptions {
  readonly url: string;
  /** Domain event names; `ready` is handled separately. */
  readonly events: readonly string[];
  readonly onReady?: (data: unknown) => void;
  readonly onEvent: (type: string, data: unknown, eventId: string | null) => void;
  readonly onStatus?: (status: SseStatus) => void;
  readonly reconnectBaseMs?: number;
  readonly reconnectMaxMs?: number;
  readonly fallbackAfter?: number;
}

export interface SseSubscription {
  close: () => void;
  /**
   * Drop the current connection and reconnect after `delayMs`. `fresh` clears
   * the resume cursor after membership/reset events.
   */
  restart: (delayMs?: number, options?: { readonly fresh?: boolean }) => void;
}

function parseData(value: string): unknown {
  if (value.length === 0) return null;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
}

export function subscribeSse(options: SseSubscriptionOptions): SseSubscription {
  const baseMs = options.reconnectBaseMs ?? SSE_RECONNECT_BASE_MS;
  const maxMs = options.reconnectMaxMs ?? SSE_RECONNECT_MAX_MS;
  const fallbackAfter = options.fallbackAfter ?? SSE_FALLBACK_AFTER;

  let source: EventSource | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let failures = 0;
  let closed = false;
  let status: SseStatus = 'connecting';
  let lastEventId: string | null = null;
  let paused = typeof document !== 'undefined' && document.visibilityState !== 'visible';

  const emitStatus = (next: SseStatus) => {
    if (status === next) return;
    status = next;
    options.onStatus?.(next);
  };

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const closeSource = () => {
    if (source !== null) {
      source.close();
      source = null;
    }
  };

  const scheduleReconnect = () => {
    if (closed || paused || timer !== null) return;
    const exponent = Math.max(0, failures - 1);
    const delay = Math.min(baseMs * 2 ** exponent, maxMs);
    timer = setTimeout(() => {
      timer = null;
      connect();
    }, delay);
  };

  /**
   * Native EventSource keeps Last-Event-ID only while the same object retries.
   * We close sources ourselves for backoff/visibility, so replay the last id as
   * a query cursor instead.
   */
  const resumeUrl = (): string => {
    if (lastEventId === null) return options.url;
    const separator = options.url.includes('?') ? '&' : '?';
    return `${options.url}${separator}afterSeq=${encodeURIComponent(lastEventId)}`;
  };

  const connect = () => {
    if (closed) return;
    if (paused) {
      emitStatus('paused');
      return;
    }
    if (typeof EventSource === 'undefined') {
      failures = Math.max(failures, fallbackAfter);
      emitStatus('degraded');
      return;
    }

    closeSource();
    emitStatus(failures >= fallbackAfter ? 'degraded' : 'connecting');
    const instance = new EventSource(resumeUrl(), { withCredentials: true });
    source = instance;

    instance.addEventListener('ready', (event) => {
      if (closed || source !== instance) return;
      const message = event as MessageEvent<string>;
      if (message.lastEventId !== '') lastEventId = message.lastEventId;
      failures = 0;
      emitStatus('open');
      options.onReady?.(parseData(message.data));
    });

    for (const type of options.events) {
      instance.addEventListener(type, (event) => {
        if (closed || source !== instance) return;
        const message = event as MessageEvent<string>;
        if (message.lastEventId !== '') lastEventId = message.lastEventId;
        options.onEvent(type, parseData(message.data), message.lastEventId || null);
      });
    }

    instance.onerror = () => {
      if (closed || source !== instance) return;
      closeSource();
      failures += 1;
      emitStatus(failures >= fallbackAfter ? 'degraded' : 'connecting');
      scheduleReconnect();
    };
  };

  const handleVisibility = () => {
    const visible = document.visibilityState === 'visible';
    if (visible && paused) {
      paused = false;
      failures = 0;
      clearTimer();
      connect();
      return;
    }
    if (!visible && !paused) {
      paused = true;
      clearTimer();
      closeSource();
      emitStatus('paused');
    }
  };

  const handleOnline = () => {
    if (closed) return;
    if (paused) paused = false;
    failures = 0;
    clearTimer();
    connect();
  };

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleVisibility);
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('online', handleOnline);
  }

  connect();

  return {
    close: () => {
      closed = true;
      clearTimer();
      closeSource();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibility);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', handleOnline);
      }
      emitStatus('closed');
    },
    restart: (delayMs = 0, restartOptions = {}) => {
      if (closed) return;
      failures = 0;
      if (restartOptions.fresh === true) lastEventId = null;
      clearTimer();
      closeSource();
      if (delayMs <= 0) {
        connect();
        return;
      }
      timer = setTimeout(() => {
        timer = null;
        connect();
      }, delayMs);
    },
  };
}
