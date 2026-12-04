import { describe, expect, test } from 'bun:test';
import { DEFAULT_HOST, DEFAULT_PORT, loadConfig } from './config.ts';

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
  });

  test('rejects invalid ports without echoing the value', () => {
    for (const port of ['0', '65536', 'abc', '1.5', '-1']) {
      expect(() => loadConfig({ PORT: port })).toThrow(
        'PORT must be an integer between 1 and 65535',
      );
    }
  });
});
