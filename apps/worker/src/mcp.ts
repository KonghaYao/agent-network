import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

export class WorkerToolError extends Error {
  readonly code: string;
  readonly tool: string;

  constructor(tool: string, code: string, message: string) {
    super(`${tool} -> ${code}: ${message}`);
    this.name = 'WorkerToolError';
    this.tool = tool;
    this.code = code;
  }
}

/**
 * Minimal modern-only MCP client. Tool results are JSON text; the Worker host
 * never passes tokens through these helpers except in the transport headers.
 */
export class WorkerMcpClient {
  readonly #client: Client;

  private constructor(client: Client) {
    this.#client = client;
  }

  static async connect(
    url: string,
    token: string,
    name: string,
  ): Promise<WorkerMcpClient> {
    const client = new Client(
      { name, version: '0.1.0' },
      { versionNegotiation: { mode: { pin: '2026-07-28' } } },
    );
    const transport = new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    });
    await client.connect(transport);
    return new WorkerMcpClient(client);
  }

  async listToolNames(): Promise<string[]> {
    const result = await this.#client.listTools();
    return result.tools.map((tool) => tool.name);
  }

  async call(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const result = await this.#client.callTool({ name, arguments: args });
    const text = result.content.find((item) => item.type === 'text');
    if (text?.type !== 'text') {
      throw new WorkerToolError(name, 'NO_RESULT', 'tool returned no text result');
    }
    let payload: unknown;
    try {
      payload = JSON.parse(text.text) as unknown;
    } catch {
      throw new WorkerToolError(name, 'NO_RESULT', 'tool result is not JSON');
    }
    if (result.isError === true) {
      const error = asRecord(asRecord(payload)?.error);
      throw new WorkerToolError(
        name,
        typeof error?.code === 'string' ? error.code : 'UNKNOWN',
        typeof error?.message === 'string' ? error.message : 'tool failed',
      );
    }
    return asRecord(payload) ?? {};
  }

  async close(): Promise<void> {
    await this.#client.close();
  }
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
