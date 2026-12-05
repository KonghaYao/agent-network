import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_API_RESOURCE,
  DEFAULT_API_SCOPES,
  DEFAULT_HOST,
  DEFAULT_PORT,
  DEFAULT_SESSION_TTL_SECONDS,
  loadConfig,
} from './config.ts';

const AUTH_ENV = {
  DATABASE_URL: 'postgres://webots_app:secret@postgres:5432/webots',
  LOGTO_ISSUER: 'http://127.0.0.1:18081',
  LOGTO_CLIENT_ID: 'client-id',
  LOGTO_CLIENT_SECRET: 'client-secret',
  SESSION_SECRET: 'session-secret-0123456789abcdef0123456789abcdef',
};

describe('loadConfig', () => {
  test('defaults to a loopback listener on 18090', () => {
    const config = loadConfig({});
    expect(config).toEqual({
      service: 'webots-server',
      version: '0.1.0',
      host: DEFAULT_HOST,
      port: DEFAULT_PORT,
      dependencies: {
        databaseUrl: undefined,
        logtoIssuer: undefined,
        acdUrl: undefined,
        swarmUrl: undefined,
      },
      auth: null,
      mcp: null,
      acd: null,
      coordinator: null,
      webDistDir: undefined,
    });
  });

  test('accepts environment overrides', () => {
    const config = loadConfig({
      HOST: '0.0.0.0',
      PORT: '19090',
      SERVICE_VERSION: '9.9.9',
      DATABASE_URL: ' postgres://localhost/webots ',
      LOGTO_ISSUER: 'https://logto.example/oidc',
      ACD_URL: 'http://127.0.0.1:18082',
      SWARM_URL: 'http://127.0.0.1:18084',
      WEB_DIST_DIR: '/srv/web',
    });

    expect(config.host).toBe('0.0.0.0');
    expect(config.port).toBe(19090);
    expect(config.version).toBe('9.9.9');
    expect(config.dependencies).toEqual({
      databaseUrl: 'postgres://localhost/webots',
      logtoIssuer: 'https://logto.example/oidc',
      acdUrl: 'http://127.0.0.1:18082',
      swarmUrl: 'http://127.0.0.1:18084',
    });
    expect(config.auth).toBeNull();
    expect(config.mcp).toBeNull();
    expect(config.webDistDir).toBe('/srv/web');
  });

  test('treats blank values as unset', () => {
    const config = loadConfig({
      HOST: '   ',
      PORT: '',
      SERVICE_VERSION: ' ',
      DATABASE_URL: ' ',
    });
    expect(config.host).toBe(DEFAULT_HOST);
    expect(config.port).toBe(DEFAULT_PORT);
    expect(config.version).toBe('0.1.0');
    expect(config.dependencies.databaseUrl).toBeUndefined();
    expect(config.auth).toBeNull();
  });

  test('builds auth config and normalizes the issuer to /oidc', () => {
    const config = loadConfig(AUTH_ENV);
    expect(config.dependencies.logtoIssuer).toBe('http://127.0.0.1:18081/oidc');
    expect(config.auth).toEqual({
      databaseUrl: AUTH_ENV.DATABASE_URL,
      appOrigin: 'http://127.0.0.1:18090',
      sessionSecret: AUTH_ENV.SESSION_SECRET,
      secureCookies: false,
      sessionTtlSeconds: DEFAULT_SESSION_TTL_SECONDS,
      logtoIssuer: 'http://127.0.0.1:18081/oidc',
      logtoInternalBaseUrl: 'http://127.0.0.1:18081',
      logtoClientId: 'client-id',
      logtoClientSecret: 'client-secret',
      logtoRedirectUri: 'http://127.0.0.1:18090/auth/callback',
      logtoPostLogoutRedirectUri: 'http://127.0.0.1:18090/',
      logtoApiResource: DEFAULT_API_RESOURCE,
      logtoApiScopes: DEFAULT_API_SCOPES,
      defaultOrganizationId: undefined,
      management: undefined,
    });
  });

  test('accepts explicit redirects, scopes, cookie security and management credentials', () => {
    const config = loadConfig({
      ...AUTH_ENV,
      APP_ORIGIN: 'https://v2.example',
      LOGTO_INTERNAL_BASE_URL: 'http://host.docker.internal:18081',
      LOGTO_REDIRECT_URI: 'https://v2.example/auth/callback',
      LOGTO_POST_LOGOUT_REDIRECT_URI: 'https://v2.example/',
      LOGTO_API_RESOURCE: 'https://v2.example/api',
      LOGTO_API_SCOPES: 'network:read task:read network:read',
      LOGTO_DEFAULT_ORGANIZATION_ID: 'org_default',
      LOGTO_M2M_APP_ID: 'm2m',
      LOGTO_M2M_APP_SECRET: 'm2m-secret',
      LOGTO_M2M_API_BASE: 'http://127.0.0.1:18081/api',
      LOGTO_M2M_RESOURCE: 'https://default.logto.app/api',
      LOGTO_M2M_SCOPE: 'all',
      SESSION_TTL_SECONDS: '3600',
    });

    expect(config.auth?.appOrigin).toBe('https://v2.example');
    expect(config.auth?.secureCookies).toBe(true);
    expect(config.auth?.sessionTtlSeconds).toBe(3600);
    expect(config.auth?.logtoInternalBaseUrl).toBe('http://host.docker.internal:18081');
    expect(config.auth?.logtoApiScopes).toEqual(['network:read', 'task:read']);
    expect(config.auth?.defaultOrganizationId).toBe('org_default');
    expect(config.auth?.management).toEqual({
      appId: 'm2m',
      appSecret: 'm2m-secret',
      apiBase: 'http://127.0.0.1:18081/api',
      resource: 'https://default.logto.app/api',
      scope: 'all',
    });
  });

  test('builds MCP resource-server config from the default organization', () => {
    const config = loadConfig({
      ...AUTH_ENV,
      LOGTO_DEFAULT_ORGANIZATION_ID: 'org_default',
      MCP_REQUIRED_SCOPES: 'network:read task:read',
      MCP_CLOCK_TOLERANCE_SECONDS: '15',
    });

    expect(config.mcp).toEqual({
      issuer: 'http://127.0.0.1:18081/oidc',
      internalBaseUrl: 'http://127.0.0.1:18081',
      audience: DEFAULT_API_RESOURCE,
      organizationId: 'org_default',
      requiredScopes: ['network:read', 'task:read'],
      clockToleranceSeconds: 15,
    });
  });

  test('requires an organization before enabling MCP', () => {
    const config = loadConfig(AUTH_ENV);
    expect(config.mcp).toBeNull();

    const overridden = loadConfig({
      ...AUTH_ENV,
      LOGTO_DEFAULT_ORGANIZATION_ID: 'org_default',
      MCP_ORGANIZATION_ID: 'org_mcp',
    });
    expect(overridden.mcp?.organizationId).toBe('org_mcp');
  });

  test('leaves auth disabled when any required auth value is missing', () => {
    for (const key of [
      'DATABASE_URL',
      'LOGTO_ISSUER',
      'LOGTO_CLIENT_ID',
      'LOGTO_CLIENT_SECRET',
      'SESSION_SECRET',
    ]) {
      const env = { ...AUTH_ENV } as Record<string, string | undefined>;
      delete env[key];
      expect(loadConfig(env).auth).toBeNull();
    }
  });

  test('builds ACD config only when every credential field is present', () => {
    const config = loadConfig({
      ...AUTH_ENV,
      ACD_URL: 'http://acd:8090',
      ACD_SERVICE_TOKEN: 'service-token',
      ACD_TRUSTED_ISSUER: 'https://wbnext-m1.test/acd',
      ACD_TRUSTED_AUDIENCE: 'acd.webots-next',
      ACD_SIGNING_PRIVATE_KEY_FILE: '/run/secrets/acd-signing-key.pem',
      ACD_TIMEOUT_MS: '7000',
      ACD_TOKEN_TTL_SECONDS: '30',
    });
    expect(config.acd).toEqual({
      url: 'http://acd:8090',
      serviceToken: 'service-token',
      issuer: 'https://wbnext-m1.test/acd',
      audience: 'acd.webots-next',
      signingPrivateKeyFile: '/run/secrets/acd-signing-key.pem',
      timeoutMs: 7000,
      tokenTtlSeconds: 30,
    });
    expect(loadConfig({ ACD_URL: 'http://acd:8090', ACD_SERVICE_TOKEN: 'x' }).acd).toBeNull();
  });

  test('rejects invalid ports without echoing the value', () => {
    for (const port of ['0', '65536', 'abc', '1.5', '-1']) {
      expect(() => loadConfig({ PORT: port })).toThrow(
        'PORT must be an integer between 1 and 65535',
      );
    }
  });

  test('rejects invalid origins and issuer schemes', () => {
    expect(() => loadConfig({ APP_ORIGIN: 'ftp://example.com' })).toThrow('APP_ORIGIN');
    expect(() => loadConfig({ APP_ORIGIN: 'http://example.com/path' })).toThrow('APP_ORIGIN');
    expect(() => loadConfig({ LOGTO_ISSUER: 'ftp://example.com' })).toThrow('LOGTO_ISSUER');
  });
});
