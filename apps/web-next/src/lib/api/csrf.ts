export const CSRF_COOKIE = 'webots_csrf';
export const CSRF_HEADER = 'x-csrf-token';

/**
 * The BFF uses double-submit CSRF: the cookie is readable by same-origin JS and
 * must be echoed in a header for every unsafe request. Never persist it.
 */
export function readCsrfToken(): string | null {
  if (typeof document === 'undefined') return null;
  const match = document.cookie.match(/(?:^|;\s*)webots_csrf=([^;]+)/);
  const encoded = match?.[1];
  if (encoded === undefined || encoded.length === 0) return null;
  try {
    return decodeURIComponent(encoded);
  } catch {
    return encoded;
  }
}

export function isUnsafeMethod(method: string): boolean {
  const normalized = method.toUpperCase();
  return normalized !== 'GET' && normalized !== 'HEAD' && normalized !== 'OPTIONS';
}

export function isCsrfFailure(status: number, message: string): boolean {
  return status === 403 && /csrf/i.test(message);
}
