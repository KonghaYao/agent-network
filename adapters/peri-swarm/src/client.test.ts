import { describe, expect, test } from 'bun:test';
import { SwarmClient, SwarmError } from './client.ts';

interface Call {
  readonly url: string;
  readonly init: RequestInit;
}

function clientWith(response: () => Response): {
  client: SwarmClient;
  calls: Call[];
} {
  const calls: Call[] = [];
  const client = new SwarmClient({
    baseUrl: 'http://swarm:8080',
    apiKey: 'test-api-key',
    fetch: async (input, init) => {
      calls.push({ url: String(input), init: init ?? {} });
      return response();
    },
  });
  return { client, calls };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('Peri-Swarm client', () => {
  test('creates a session with environment none and per-session MCP headers', async () => {
    const { client, calls } = clientWith(() =>
      json({
        logicalId: 'coordinator-11111111-1111-4111-8111-111111111111',
        rootSessionId: 'root-1',
        status: 'idle',
        state: 'idle',
        lastItemSeq: 0,
      }),
    );
    const session = await client.createSession({
      logicalId: 'coordinator-11111111-1111-4111-8111-111111111111',
      cwd: '/workspace',
      model: 'deepseek-v4-flash',
      instructions: 'instructions',
      metadata: { webots_kind: 'coordinator' },
      tools: [
        {
          type: 'mcp',
          server_label: 'webots_coordinator',
          transport: {
            type: 'http',
            server_url: 'http://app:18090/mcp/coordinator',
            headers: [{ name: 'Authorization', value: 'Bearer wbc1.test' }],
          },
          allowed_tools: ['network_me'],
          require_approval: 'never',
        },
      ],
    });

    expect(session.rootSessionId).toBe('root-1');
    const call = calls[0];
    expect(call?.url).toBe('http://swarm:8080/v1/agents/sessions');
    expect(call?.init.method).toBe('POST');
    expect((call?.init.headers as Record<string, string>).authorization).toBe(
      'Bearer test-api-key',
    );
    const payload = JSON.parse(String(call?.init.body)) as Record<string, unknown>;
    expect(payload.environment).toEqual({ type: 'none' });
    expect(payload).not.toHaveProperty('input');
    const agent = payload.agent as Record<string, unknown>;
    expect(agent.model).toBe('deepseek-v4-flash');
    const tools = agent.tools as { transport: { headers: { value: string }[] } }[];
    expect(tools[0]?.transport.headers[0]?.value).toBe('Bearer wbc1.test');
  });

  test('appends input and cancel with a stable Idempotency-Key', async () => {
    const { client, calls } = clientWith(() =>
      json({
        inputId: 'input-1',
        accepted: true,
        disposition: 'inserted',
        mode: 'turn',
        lastItemSeq: 7,
      }),
    );
    await client.appendInput('logical-1', 'do work', 'coordinator-input:run-1');
    await client.cancel('logical-1', 'coordinator-cancel:run-1');

    expect(calls[0]?.url).toBe('http://swarm:8080/v1/agents/sessions/logical-1/events');
    expect((calls[0]?.init.headers as Record<string, string>)['idempotency-key']).toBe(
      'coordinator-input:run-1',
    );
    const first = JSON.parse(String(calls[0]?.init.body)) as {
      events: { type: string }[];
    };
    expect(first.events[0]?.type).toBe('agent.session.input.message');
    const second = JSON.parse(String(calls[1]?.init.body)) as {
      events: { type: string }[];
    };
    expect(second.events[0]?.type).toBe('agent.session.input.cancel');
  });

  test('normalizes turns and items', async () => {
    const responses = [
      json({
        data: [
          {
            id: 'turn_input_input-1',
            status: 'completed',
            created_at: 10,
            usage: { calls: 3 },
          },
        ],
      }),
      json({
        data: [
          {
            type: 'function_call',
            id: 'item-1',
            turn_id: 'turn_input_input-1',
            name: 'mcp__webots_coordinator__network_me',
            call_id: 'call-1',
          },
        ],
      }),
    ];
    let index = 0;
    const { client } = clientWith(() => responses[index++] ?? json({}));
    const turns = await client.listTurns('logical-1');
    const items = await client.listItems('logical-1');

    expect(turns[0]?.id).toBe('turn_input_input-1');
    expect(turns[0]?.usage?.calls).toBe(3);
    expect(items[0]?.callId).toBe('call-1');
    expect(items[0]?.turnId).toBe('turn_input_input-1');
  });

  test('maps auth, missing and unavailable responses without leaking bodies', async () => {
    const statuses = [401, 404, 503];
    const errors: SwarmError[] = [];
    for (const status of statuses) {
      const { client } = clientWith(() => new Response('upstream detail', { status }));
      try {
        await client.getSession('logical-1');
      } catch (error) {
        errors.push(error as SwarmError);
      }
    }
    expect(errors.map((error) => error.category)).toEqual([
      'unauthorized',
      'not_found',
      'unavailable',
    ]);
    for (const error of errors) expect(error.message).not.toContain('upstream detail');
  });
});
