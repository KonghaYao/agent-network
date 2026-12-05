import type { Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { AppError } from '@webots/contracts';
import { safeEqual } from '@webots/identity';
import type { AuthConfig } from '../config.ts';

export const SESSION_COOKIE = 'webots_session';
export const LOGIN_COOKIE = 'webots_login';
export const CSRF_COOKIE = 'webots_csrf';
export const CSRF_HEADER = 'x-csrf-token';

function cookieOptions(config: AuthConfig, httpOnly: boolean, maxAge: number) {
  return {
    httpOnly,
    sameSite: 'Lax' as const,
    path: '/',
    secure: config.secureCookies,
    maxAge,
  };
}

export function setSessionCookie(
  c: Context,
  config: AuthConfig,
  sessionId: string,
): void {
  setCookie(c, SESSION_COOKIE, sessionId, cookieOptions(config, true, config.sessionTtlSeconds));
}

export function setLoginCookie(
  c: Context,
  config: AuthConfig,
  value: string,
  maxAge: number,
): void {
  setCookie(c, LOGIN_COOKIE, value, cookieOptions(config, true, maxAge));
}

export function setCsrfCookie(c: Context, config: AuthConfig, token: string): void {
  setCookie(c, CSRF_COOKIE, token, cookieOptions(config, false, config.sessionTtlSeconds));
}

export function clearAuthCookies(c: Context, config: AuthConfig): void {
  for (const name of [SESSION_COOKIE, LOGIN_COOKIE, CSRF_COOKIE]) {
    deleteCookie(c, name, {
      path: '/',
      secure: config.secureCookies,
      sameSite: 'Lax',
    });
  }
}

export function clearLoginCookie(c: Context, config: AuthConfig): void {
  deleteCookie(c, LOGIN_COOKIE, {
    path: '/',
    secure: config.secureCookies,
    sameSite: 'Lax',
  });
}

export function readSessionId(c: Context): string | undefined {
  return getCookie(c, SESSION_COOKIE);
}

/**
 * Double-submit CSRF plus same-origin enforcement. The token is readable by the
 * page so the SPA can echo it; the session cookie remains HttpOnly.
 */
export function requireCsrf(c: Context, config: AuthConfig): void {
  const cookieToken = getCookie(c, CSRF_COOKIE);
  const headerToken = c.req.header(CSRF_HEADER);
  if (
    cookieToken === undefined ||
    headerToken === undefined ||
    !safeEqual(cookieToken, headerToken)
  ) {
    throw new AppError('FORBIDDEN', 'CSRF validation failed');
  }

  const origin = c.req.header('origin');
  if (origin !== undefined && origin !== config.appOrigin) {
    throw new AppError('FORBIDDEN', 'Origin validation failed');
  }
}
