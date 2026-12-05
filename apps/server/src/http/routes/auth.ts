import { AppError } from '@webots/contracts';
import type { Logger } from '@webots/kernel';
import type { Context, Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import { createCsrfToken, safeReturnTo } from '@webots/identity';
import type { AuthConfig } from '../../config.ts';
import {
  clearAuthCookies,
  clearLoginCookie,
  CSRF_COOKIE,
  LOGIN_COOKIE,
  readSessionId,
  setCsrfCookie,
  setLoginCookie,
  setSessionCookie,
} from '../../auth/cookies.ts';
import type { AuthService } from '../../auth/types.ts';
import type { AppEnv } from '../types.ts';

export interface AuthRouteOptions {
  readonly config: AuthConfig;
  readonly auth: AuthService;
  readonly logger: Logger;
}

export function registerAuthRoutes(app: Hono<AppEnv>, options: AuthRouteOptions): void {
  const { config, auth, logger } = options;

  app.get('/auth/login', async (c) => {
    c.header('cache-control', 'no-store');
    const returnTo = safeReturnTo(c.req.query('return_to'));
    const login = await auth.startLogin(returnTo);
    setLoginCookie(c, config, login.cookieValue, login.cookieMaxAge);
    return c.redirect(login.url, 302);
  });

  app.get('/auth/callback', async (c) => {
    c.header('cache-control', 'no-store');
    const loginCookie = getCookie(c, LOGIN_COOKIE);
    const code = c.req.query('code');
    const state = c.req.query('state');
    const providerError = c.req.query('error');

    if (providerError !== undefined) {
      clearLoginCookie(c, config);
      return c.redirect('/?auth_error=login_cancelled', 302);
    }
    if (loginCookie === undefined || code === undefined || state === undefined) {
      clearLoginCookie(c, config);
      return c.redirect('/?auth_error=login_failed', 302);
    }

    try {
      const result = await auth.completeLogin({
        code,
        state,
        loginCookie,
        userAgent: c.req.header('user-agent'),
        ip: clientIp(c.req.header('x-forwarded-for')),
      });
      setSessionCookie(c, config, result.sessionId);
      setCsrfCookie(c, config, createCsrfToken());
      clearLoginCookie(c, config);
      return c.redirect(result.redirectTo, 302);
    } catch (error) {
      logger.warn('auth_callback_failed', {
        error_code: error instanceof AppError ? error.code : 'UNAVAILABLE',
        error_name: error instanceof Error ? error.name : 'UnknownError',
        error_message: error instanceof Error ? error.message.slice(0, 200) : 'Unknown',
      });
      clearLoginCookie(c, config);
      const codeParam =
        error instanceof AppError
          ? error.code === 'FORBIDDEN'
            ? 'forbidden'
            : 'unavailable'
          : 'login_failed';
      return c.redirect(`/?auth_error=${codeParam}`, 302);
    }
  });

  app.get('/auth/logout', async (c) => {
    c.header('cache-control', 'no-store');
    const sessionId = readSessionId(c);
    let redirectUrl = `${config.appOrigin}/`;
    try {
      redirectUrl = await auth.logout(sessionId);
    } catch (error) {
      logger.warn('logout_failed', {
        error_name: error instanceof Error ? error.name : 'UnknownError',
      });
    }
    clearAuthCookies(c, config);
    return c.redirect(redirectUrl, 302);
  });
}

export function registerUnavailableAuthRoutes(app: Hono<AppEnv>): void {
  app.all('/auth/*', () => {
    throw new AppError('UNAVAILABLE', 'Authentication is not configured');
  });
  app.all('/api/*', () => {
    throw new AppError('UNAVAILABLE', 'Authentication is not configured');
  });
}

export function requireSessionId(c: Context<AppEnv>): string {
  const sessionId = readSessionId(c);
  if (sessionId === undefined) throw new AppError('UNAUTHORIZED', 'Authentication required');
  return sessionId;
}

export function ensureCsrfCookie(c: Context<AppEnv>, config: AuthConfig): void {
  if (getCookie(c, CSRF_COOKIE) === undefined) {
    setCsrfCookie(c, config, createCsrfToken());
  }
}

function clientIp(forwardedFor: string | undefined): string | undefined {
  if (forwardedFor === undefined) return undefined;
  const first = forwardedFor.split(',')[0]?.trim();
  return first === undefined || first.length === 0 ? undefined : first;
}
