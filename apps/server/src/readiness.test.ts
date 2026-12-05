import { describe, expect, test } from 'bun:test';
import type { ServerConfig } from './config.ts';
import { swarmProbe } from './readiness.ts';

const CONFIG = {} as ServerConfig;

describe('swarmProbe', () => {
  test('reports ready for an ok /healthz without sending credentials', async () => {
    const seen: { url: string; init: RequestInit | undefined }[] = [];
    const probe = swarmProbe('http://swarm:8080/', async (input, init) => {
      seen.push({ url: String(input), init });
      return new Response('{"status":"ok"}', { status: 200 });
    });

    expect(await probe(CONFIG)).toEqual({ status: 'ready' });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toBe('http://swarm:8080/healthz');
    expect(seen[0]?.init).toBeUndefined();
  });

  test('reports unreachable for a non-ok response', async () => {
    const probe = swarmProbe('http://swarm:8080', async () => new Response('', { status: 401 }));
    expect(await probe(CONFIG)).toEqual({
      status: 'unreachable',
      detail: 'swarm_unhealthy',
    });
  });

  test('reports unreachable when the request fails', async () => {
    const probe = swarmProbe('http://swarm:8080', async () => {
      throw new Error('offline');
    });
    expect(await probe(CONFIG)).toEqual({
      status: 'unreachable',
      detail: 'swarm_unreachable',
    });
  });
});
