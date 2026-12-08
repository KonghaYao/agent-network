import {
  createMcpHandler,
  McpServer,
  type AuthInfo,
  type CallToolResult,
} from '@modelcontextprotocol/server';
import type { ActorPrincipal } from '@webots/contracts';
import type { Logger } from '@webots/kernel';
import type { BoardService } from '@webots/board';
import type { FileService } from '@webots/files';
import type { NetworkPrincipal, NetworkService } from '@webots/network';
import type { AgentPrincipal } from './agent-identity.ts';
import { registerFileTools } from './file-tools.ts';
import { registerManualDeliveryTools } from './manual-tools.ts';
import { registerNetworkTools } from './network-tools.ts';
import { registerTaskTools } from './task-tools.ts';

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
  /** Board use cases; omitted leaves the five Task tools unregistered. */
  readonly board?: BoardService | null;
  /** Files use cases; omitted leaves the six file tools unregistered. */
  readonly files?: FileService | null;
  /** Adds the three delivery tools; only `/mcp/manual` composes this. */
  readonly manualDeliveryTools?: boolean;
  /** Adds task_dependency_update; only the Coordinator endpoint composes it. */
  readonly dependencyTools?: boolean;
}

const NETWORK_ME_TOOL = 'network_me';

/**
 * Advertises only implemented use cases: Network always, Board and Files when
 * composed, and each tool family only when the token carries its scope. The
 * full `/mcp` catalog is 17 tools (6 network + 5 task + 6 file), or 11
 * read-only. `/mcp/manual` additionally registers the three delivery tools
 * (20 with a write-capable token).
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
      if (options.board) {
        registerTaskTools(server, {
          principal: filePrincipal(principal),
          board: options.board,
          files: options.files ?? null,
          logger: options.logger,
          ...(options.dependencyTools === true ? { dependencyTools: true } : {}),
        });
      }
      if (options.files) {
        registerFileTools(server, {
          principal: filePrincipal(principal),
          files: options.files,
          logger: options.logger,
        });
      }
      if (options.manualDeliveryTools === true) {
        registerManualDeliveryTools(server, {
          principal: networkPrincipal(principal),
          network: options.network,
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
    kind: principal.kind,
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
    kind: principal.kind,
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
        'Return the authenticated identity, organization, roles, scopes and runtime association. Agent callers include the agent profile and optional representative context; human manual callers return kind=human. Never returns credentials.',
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
    ...(principal.representative === undefined
      ? {}
      : {
          representative: {
            binding_id: principal.representative.bindingId,
            project_id: principal.representative.projectId,
            requesting_user_id: principal.representative.requestingUserId,
            direct_room_id: principal.representative.directRoomId,
          },
        }),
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
    (principal.kind === 'agent' || principal.kind === 'human') &&
    typeof principal.name === 'string' &&
    typeof principal.organization === 'object' &&
    principal.organization !== null
  );
}
