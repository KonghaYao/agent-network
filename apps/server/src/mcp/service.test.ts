import { afterEach, describe, expect, test } from 'bun:test';
import { Client } from '@modelcontextprotocol/client';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { BoardService } from '@webots/board';
import type { FileService } from '@webots/files';
import { createLogger } from '@webots/kernel';
import type { NetworkService } from '@webots/network';
import type { AgentPrincipal } from './agent-identity.ts';
import { createMcpService, networkMePayload, type McpService } from './service.ts';

const NETWORK = {} as NetworkService;
const BOARD = {} as BoardService;
const FILES = {} as FileService;

const PRINCIPAL: AgentPrincipal = {
  userId: '11111111-1111-4111-8111-111111111111',
  kind: 'agent',
  name: 'WeBots V2 Agent A',
  organization: { id: 'org_demo', name: 'WeBots V2 Demo' },
  roles: ['Agent'],
  scopes: ['network:read', 'network:write', 'task:read', 'task:write', 'file:read', 'file:write'],
  agentProfile: { runtimeKind: 'logto_m2m', runtimeRef: 'app-a' },
  agentSession: null,
  device: null,
};

const AUTH_INFO = {
  token: 'test-token-not-used',
  clientId: 'app-a',
  scopes: [...PRINCIPAL.scopes],
  expiresAt: 1_900_000_000,
  extra: { agentPrincipal: PRINCIPAL },
};

const servers: { stop(force?: boolean): void }[] = [];
const services: McpService[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) server.stop(true);
  for (const service of services.splice(0)) await service.close();
});

describe('MCP service', () => {
  test('serves the full 17-tool catalog to a write-capable 2026-07-28 client', async () => {
    const service = createMcpService({
      name: 'webots-server-mcp',
      version: '0.1.0',
      logger: createLogger({ service: 'test', sink: () => undefined }),
      network: NETWORK,
      board: BOARD,
      files: FILES,
    });
    services.push(service);

    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: (request) => service.handle(request, AUTH_INFO),
    });
    servers.push(server);

    const client = new Client(
      { name: 'm1-05-test', version: '0.1.0' },
      { versionNegotiation: { mode: { pin: '2026-07-28' } } },
    );
    const transport = new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${server.port}/mcp`),
      { requestInit: { headers: { authorization: 'Bearer test-token' } } },
    );
    await client.connect(transport);

    const tools = await client.listTools();
    expect(tools.tools.map((tool) => tool.name)).toEqual([
      'network_me',
      'network_rooms',
      'network_search',
      'network_read',
      'network_send',
      'network_inbox',
      'task_list',
      'task_read',
      'task_create',
      'task_update',
      'todo_update',
      'file_list',
      'file_search',
      'file_read',
      'file_write',
      'file_move',
      'file_history',
    ]);
    expect(tools.tools[0]?.description).toContain('authenticated identity');
    for (const tool of tools.tools.slice(1)) {
      expect(tool.description?.length).toBeGreaterThan(0);
      expect(tool.inputSchema.type).toBe('object');
      expect(tool.inputSchema.additionalProperties).toBe(false);
    }

    const result = await client.callTool({ name: 'network_me', arguments: {} });
    expect(result.isError).toBeFalsy();
    const text = result.content.find((item) => item.type === 'text');
    expect(text?.type).toBe('text');
    if (text?.type !== 'text') throw new Error('missing text result');
    expect(JSON.parse(text.text)).toEqual(networkMePayload(PRINCIPAL));

    await client.close();
  });

  test('adds exactly the six delivery tools on the manual catalog', async () => {
    const service = createMcpService({
      name: 'webots-server-mcp-manual',
      version: '0.1.0',
      logger: createLogger({ service: 'test', sink: () => undefined }),
      network: NETWORK,
      board: BOARD,
      files: FILES,
      manualDeliveryTools: true,
    });
    services.push(service);

    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: (request) => service.handle(request, AUTH_INFO),
    });
    servers.push(server);

    const client = new Client(
      { name: 'manual-catalog-test', version: '0.1.0' },
      { versionNegotiation: { mode: { pin: '2026-07-28' } } },
    );
    const transport = new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${server.port}/mcp/manual`),
      { requestInit: { headers: { authorization: 'Bearer test-token' } } },
    );
    await client.connect(transport);

    const tools = await client.listTools();
    expect(tools.tools.map((tool) => tool.name)).toEqual([
      'network_me',
      'network_rooms',
      'network_search',
      'network_read',
      'network_send',
      'network_inbox',
      'task_list',
      'task_read',
      'task_create',
      'task_update',
      'todo_update',
      'file_list',
      'file_search',
      'file_read',
      'file_write',
      'file_move',
      'file_history',
      'delivery_claim',
      'delivery_report',
      'delivery_renew',
      'delivery_finish',
      'delivery_cancel',
      'delivery_retry',
    ]);
    expect(tools.tools.length).toBe(23);
    for (const name of [
      'delivery_claim',
      'delivery_report',
      'delivery_renew',
      'delivery_finish',
      'delivery_cancel',
      'delivery_retry',
    ]) {
      expect(tools.tools.find((tool) => tool.name === name)?.inputSchema.type).toBe('object');
    }

    await client.close();
  });

  test('serves exactly 11 read-only tools to a read-only token', async () => {
    const readonlyPrincipal: AgentPrincipal = {
      ...PRINCIPAL,
      scopes: ['network:read', 'task:read', 'file:read'],
    };
    const service = createMcpService({
      name: 'webots-server-mcp',
      version: '0.1.0',
      logger: createLogger({ service: 'test', sink: () => undefined }),
      network: NETWORK,
      board: BOARD,
      files: FILES,
    });
    services.push(service);
    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: (request) =>
        service.handle(request, {
          ...AUTH_INFO,
          scopes: [...readonlyPrincipal.scopes],
          extra: { agentPrincipal: readonlyPrincipal },
        }),
    });
    servers.push(server);

    const client = new Client(
      { name: 'readonly-test', version: '0.1.0' },
      { versionNegotiation: { mode: { pin: '2026-07-28' } } },
    );
    await client.connect(
      new StreamableHTTPClientTransport(
        new URL(`http://127.0.0.1:${server.port}/mcp`),
        { requestInit: { headers: { authorization: 'Bearer readonly-token' } } },
      ),
    );
    const tools = await client.listTools();
    expect(tools.tools.map((tool) => tool.name)).toEqual([
      'network_me',
      'network_rooms',
      'network_search',
      'network_read',
      'network_inbox',
      'task_list',
      'task_read',
      'file_list',
      'file_search',
      'file_read',
      'file_history',
    ]);
    await client.close();
  });

  test('never includes credentials in the network_me payload', () => {
    const payload = networkMePayload(PRINCIPAL);
    expect(JSON.stringify(payload)).not.toContain('test-token');
    expect(payload).toMatchObject({
      user_id: PRINCIPAL.userId,
      kind: 'agent',
      organization: { id: 'org_demo', name: 'WeBots V2 Demo' },
      agent_session: null,
      device: null,
    });
  });
});
