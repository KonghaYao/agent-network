import { CSRF_HEADER, isCsrfFailure, isUnsafeMethod, readCsrfToken } from './csrf';
import { ApiError, type ApiErrorDetail } from './types';

interface ErrorEnvelope {
  readonly error?: {
    readonly code?: string;
    readonly message?: string;
    readonly details?: readonly ApiErrorDetail[];
  };
}

const DEFAULT_ERROR_MESSAGE = '请求失败，请稍后重试';
const CSRF_MISSING_MESSAGE = '会话已过期，请刷新页面后重试';

async function readError(response: Response): Promise<ApiError> {
  const body = (await response.json().catch(() => null)) as ErrorEnvelope | null;
  return new ApiError(
    response.status,
    body?.error?.code ?? 'UNAVAILABLE',
    body?.error?.message ?? DEFAULT_ERROR_MESSAGE,
    body?.error?.details ?? [],
  );
}

function buildHeaders(init: RequestInit | undefined, method: string): Headers {
  const headers = new Headers(init?.headers);
  headers.set('accept', 'application/json');

  if (
    init?.body !== undefined &&
    !(init.body instanceof FormData) &&
    !headers.has('content-type')
  ) {
    headers.set('content-type', 'application/json');
  }

  if (isUnsafeMethod(method)) {
    const csrf = readCsrfToken();
    if (csrf === null) {
      throw new ApiError(403, 'CSRF_MISSING', CSRF_MISSING_MESSAGE);
    }
    headers.set(CSRF_HEADER, csrf);
  }

  return headers;
}

async function send<T>(path: string, init: RequestInit | undefined, method: string): Promise<T> {
  const headers = buildHeaders(init, method);

  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      method,
      credentials: 'same-origin',
      headers,
    });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', '无法连接服务器，请检查网络后重试');
  }

  if (!response.ok) {
    throw await readError(response);
  }

  // Mutations such as tag deletion answer 204. There is no resource body to
  // parse, so callers use `apiRequest<void>` for those endpoints.
  if (response.status === 204) {
    return undefined as T;
  }

  return (await response.json()) as T;
}

/**
 * Ask the BFF to re-issue the CSRF cookie after it has expired. The session
 * cookie is still valid, so a plain `/api/me` call is enough.
 */
export async function refreshCsrfCookie(): Promise<void> {
  try {
    await fetch('/api/me', {
      credentials: 'same-origin',
      headers: { accept: 'application/json' },
    });
  } catch {
    // A retry will surface the real error if the network is still down.
  }
}

/**
 * Same-origin JSON client. Auth cookies and CSRF remain owned by the BFF; this
 * layer never stores credentials in browser storage.
 */
export async function apiRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const method = (init?.method ?? 'GET').toUpperCase();
  try {
    return await send<T>(path, init, method);
  } catch (error) {
    if (
      error instanceof ApiError &&
      isUnsafeMethod(method) &&
      (isCsrfFailure(error.status, error.message) || error.code === 'CSRF_MISSING')
    ) {
      await refreshCsrfCookie();
      return send<T>(path, init, method);
    }
    throw error;
  }
}
