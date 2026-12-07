const LOGIN_PATH = '/auth/login';
const LOGOUT_PATH = '/auth/logout';
const FALLBACK_RETURN_TO = '/projects';

export function safeReturnTo(value: string): string {
  if (!value.startsWith('/')) return FALLBACK_RETURN_TO;
  if (value.startsWith('//')) return FALLBACK_RETURN_TO;
  if (value.startsWith('/auth/')) return FALLBACK_RETURN_TO;
  return value;
}

export function buildLoginUrl(returnTo: string): string {
  return `${LOGIN_PATH}?return_to=${encodeURIComponent(safeReturnTo(returnTo))}`;
}

export function currentReturnTo(): string {
  return `${window.location.pathname}${window.location.search}`;
}

export function redirectToLogin(returnTo = currentReturnTo()): void {
  window.location.assign(buildLoginUrl(returnTo));
}

export const logoutPath = LOGOUT_PATH;
