import {
  createMcpHandler,
  McpServer,
  type AuthInfo,
  type CallToolResult,
} from '@modelcontextprotocol/server';
import type { ActorPrincipal } from '@webots/contracts';
import type { Logger } from '@webots/kernel';
import type { FileService } from '@webots/files';
import type { NetworkPrincipal, NetworkService } from '@webots/network';
import type { AgentPrincipal } from './agent-identity.ts';
import { registerFileTools } from './file-tools.ts';
import { registerNetworkTools } from './network-tools.ts';

export interface McpService {
  handle(request: Request, authInfo: AuthInfo): Promise<Response>;
  close(): Promise<void>;
}

export interface CreateMcpServiceOptions {
  readonly name: string;
  readonly version: string;
  readonly logger: Logger;
  /** Network use cases for the five tools beyond `network_me`. */
  readonly network: NetworkService;
  /** Files use cases; omitted leaves the six file tools unregistered. */
  readonly files?: FileService | null;
}

const NETWORK_ME_TOOL = 'network_me';

/**
 * M2-04a advertises the six implemented Network tools. The remaining catalog
 * entries are registered only when their use cases exist; hidden or stubbed
 * tools are not authorization and would falsely advertise behavior.
 */
export function createMcpService(options: CreateMcpServiceOptions): McpService {
  const handler = createMcpHandler(
    (context) => {
      const principal = readPrincipal(context.authInfo);
      const server = new McpServer({ name: options.name, version: options.version });
      registerNetworkMe(server, principal);
      registerNetworkTools(server, {
        principal: networkPrincipal(principal),
        network: options.network,
        logger: options.logger,
      });
      if (options.files) {
        registerFileTools(server, {
          principal: filePrincipal(principal),
          files: options.files,
          logger: options.logger,
        });
      }
      return server;
    },
    {
      legacy: 'reject',
      onerror: (error) => {
        options.logger.warn('mcp_handler_error', { error_name: error.name });
      },
    },
  );

  return {
    handle: (request, authInfo) => handler.fetch(request, { authInfo }),
    close: () => handler.close(),
  };
}

function networkPrincipal(principal: AgentPrincipal): NetworkPrincipal {
  return {
    userId: principal.userId,
    organizationId: principal.organization.id,
    kind: 'agent',
    scopes: [...principal.scopes],
    ...(principal.representative === undefined
      ? {}
      : { representative: principal.representative }),
  };
}

function filePrincipal(principal: AgentPrincipal): ActorPrincipal {
  return {
    userId: principal.userId,
    organizationId: principal.organization.id,
    kind: 'agent',
    scopes: [...principal.scopes],
    ...(principal.representative === undefined
      ? {}
      : { representative: principal.representative }),
  };
}

function registerNetworkMe(server: McpServer, principal: AgentPrincipal): void {
  server.registerTool(
    NETWORK_ME_TOOL,
    {
      title: 'Network me',
      description:
        'Return the authenticated agent identity, organization, roles, scopes and runtime association. Never returns credentials.',
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (): Promise<CallToolResult> => ({
      content: [{ type: 'text', text: JSON.stringify(networkMePayload(principal)) }],
    }),
  );
}

export function networkMePayload(principal: AgentPrincipal): Record<string, unknown> {
  return {
    user_id: principal.userId,
    kind: principal.kind,
    name: principal.name,
    organization: {
      id: principal.organization.id,
      name: principal.organization.name,
    },
    roles: [...principal.roles],
    scopes: [...principal.scopes],
    agent_profile:
      principal.agentProfile === null
        ? null
        : {
            runtime_kind: principal.agentProfile.runtimeKind,
            runtime_ref: principal.agentProfile.runtimeRef,
          },
    agent_session: principal.agentSession,
    device: principal.device,
  };
}

function readPrincipal(authInfo: AuthInfo | undefined): AgentPrincipal {
  const value = authInfo?.extra?.agentPrincipal;
  if (!isAgentPrincipal(value)) {
    // The HTTP route always supplies this; failing closed avoids serving an
    // anonymous tool if the composition is misconfigured.
    throw new Error('agent principal is missing');
  }
  return value;
}

function isAgentPrincipal(value: unknown): value is AgentPrincipal {
  if (typeof value !== 'object' || value === null) return false;
  const principal = value as Record<string, unknown>;
  return (
    typeof principal.userId === 'string' &&
    principal.kind === 'agent' &&
    typeof principal.name === 'string' &&
    typeof principal.organization === 'object' &&
    principal.organization !== null
  );
}
