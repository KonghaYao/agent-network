import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import { AppError, toErrorBody } from '@webots/contracts';
import type { Logger } from '@webots/kernel';
import {
  NETWORK_LIMITS,
  type DeliveryView,
  type NetworkPrincipal,
  type NetworkService,
} from '@webots/network';
import { z } from 'zod';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UUID = z.string().regex(UUID_PATTERN, 'must be a UUID');
const ATTEMPT = z.number().int().min(1);
const LEASE = z
  .number()
  .int()
  .min(NETWORK_LIMITS.leaseSecondsMin)
  .max(NETWORK_LIMITS.leaseSecondsMax);
const RESULT = z.string().max(NETWORK_LIMITS.reportMax);

export interface ManualToolOptions {
  readonly principal: NetworkPrincipal;
  readonly network: NetworkService;
  readonly logger: Logger;
}

/**
 * Delivery tools are only advertised on `/mcp/manual`, never on the default
 * `/mcp` catalog. Claim/report/renew/finish are recipient-scoped; cancel and
 * retry additionally accept the message sender or room owner, matching V1.
 * Another user's id returns NOT_FOUND unless they control the delivery.
 */
export function registerManualDeliveryTools(
  server: McpServer,
  options: ManualToolOptions,
): void {
  if (!options.principal.scopes.includes('network:write')) return;
  registerClaim(server, options);
  registerReport(server, options);
  registerRenew(server, options);
  registerFinish(server, options);
  registerCancel(server, options);
  registerRetry(server, options);
}

function registerClaim(server: McpServer, options: ManualToolOptions): void {
  server.registerTool(
    'delivery_claim',
    {
      title: 'Delivery claim',
      description:
        'Claim one delivery addressed to the authenticated user. The transaction allocates a new attempt, claim_id and lease; a concurrent claim returns CLAIM_CONFLICT and a superseded attempt returns STALE_ATTEMPT. Optional device_id/connection_id bind the claim to a real device.',
      inputSchema: z
        .object({
          delivery_id: UUID,
          lease_seconds: LEASE.optional(),
          device_id: UUID.optional(),
          connection_id: UUID.optional(),
        })
        .strict(),
      annotations: { readOnlyHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (input: {
      delivery_id: string;
      lease_seconds?: number;
      device_id?: string;
      connection_id?: string;
    }): Promise<CallToolResult> =>
      runTool('delivery_claim', options, async () => {
        requireScope(options.principal, 'network:write');
        const delivery = await options.network.deliveries.claim(
          options.principal,
          input.delivery_id,
          {
            ...(input.lease_seconds === undefined
              ? {}
              : { leaseSeconds: input.lease_seconds }),
            ...(input.device_id === undefined ? {} : { deviceId: input.device_id }),
            ...(input.connection_id === undefined
              ? {}
              : { connectionId: input.connection_id }),
          },
        );
        return { delivery: deliveryPayload(delivery) };
      }),
  );
}

function registerReport(server: McpServer, options: ManualToolOptions): void {
  server.registerTool(
    'delivery_report',
    {
      title: 'Delivery report',
      description:
        'Record progress text on the caller\'s active attempt without ending it. Updates the attempt progress timestamp/report and emits a room receipt; the delivery stays claimed. attempt and claim_id must match the active claim.',
      inputSchema: z
        .object({
          delivery_id: UUID,
          attempt: ATTEMPT,
          claim_id: UUID,
          report: RESULT,
        })
        .strict(),
      annotations: { readOnlyHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input: {
      delivery_id: string;
      attempt: number;
      claim_id: string;
      report: string;
    }): Promise<CallToolResult> =>
      runTool('delivery_report', options, async () => {
        requireScope(options.principal, 'network:write');
        const delivery = await options.network.deliveries.report(
          options.principal,
          input.delivery_id,
          {
            attempt: input.attempt,
            claimId: input.claim_id,
            report: input.report,
          },
        );
        return { delivery: deliveryPayload(delivery) };
      }),
  );
}

function registerRenew(server: McpServer, options: ManualToolOptions): void {
  server.registerTool(
    'delivery_renew',
    {
      title: 'Delivery renew',
      description:
        'Renew the caller\'s current delivery lease. attempt and claim_id must match the active claim; an expired lease returns STALE_ATTEMPT and a missing claim returns DELIVERY_STATE_INVALID.',
      inputSchema: z
        .object({
          delivery_id: UUID,
          attempt: ATTEMPT,
          claim_id: UUID,
          lease_seconds: LEASE.optional(),
        })
        .strict(),
      annotations: { readOnlyHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input: {
      delivery_id: string;
      attempt: number;
      claim_id: string;
      lease_seconds?: number;
    }): Promise<CallToolResult> =>
      runTool('delivery_renew', options, async () => {
        requireScope(options.principal, 'network:write');
        const delivery = await options.network.deliveries.renew(
          options.principal,
          input.delivery_id,
          {
            attempt: input.attempt,
            claimId: input.claim_id,
            ...(input.lease_seconds === undefined
              ? {}
              : { leaseSeconds: input.lease_seconds }),
          },
        );
        return { delivery: deliveryPayload(delivery) };
      }),
  );
}

function registerFinish(server: McpServer, options: ManualToolOptions): void {
  server.registerTool(
    'delivery_finish',
    {
      title: 'Delivery finish',
      description:
        'Finish the caller\'s current delivery as completed or failed with an optional result/reason. attempt and claim_id must match the active claim; a superseded attempt returns STALE_ATTEMPT. When completing, final_body is inserted atomically as a reply to the source message (continuing the Agent root/hop chain) with no new dispatch; client_message_id makes that reply retry-safe. Only delivery metadata is returned, never another user\'s or private message content.',
      inputSchema: z
        .object({
          delivery_id: UUID,
          attempt: ATTEMPT,
          claim_id: UUID,
          status: z.enum(['completed', 'failed']),
          result: RESULT.nullable().optional(),
          final_body: z.string().max(NETWORK_LIMITS.messageBodyMax).nullable().optional(),
          client_message_id: z
            .string()
            .min(1)
            .max(NETWORK_LIMITS.clientMessageIdMax)
            .optional(),
        })
        .strict(),
      annotations: { readOnlyHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input: {
      delivery_id: string;
      attempt: number;
      claim_id: string;
      status: 'completed' | 'failed';
      result?: string | null;
      final_body?: string | null;
      client_message_id?: string;
    }): Promise<CallToolResult> =>
      runTool('delivery_finish', options, async () => {
        requireScope(options.principal, 'network:write');
        const progress = {
          attempt: input.attempt,
          claimId: input.claim_id,
        };
        const delivery =
          input.status === 'completed'
            ? await options.network.deliveries.finish(
                options.principal,
                input.delivery_id,
                {
                  ...progress,
                  ...(input.result === undefined ? {} : { report: input.result }),
                  ...(input.final_body === undefined ? {} : { finalBody: input.final_body }),
                  ...(input.client_message_id === undefined
                    ? {}
                    : { clientMessageId: input.client_message_id }),
                },
              )
            : await options.network.deliveries.fail(
                options.principal,
                input.delivery_id,
                {
                  ...progress,
                  ...(input.result === undefined ? {} : { reason: input.result }),
                },
              );
        return { delivery: deliveryPayload(delivery) };
      }),
  );
}

function registerCancel(server: McpServer, options: ManualToolOptions): void {
  server.registerTool(
    'delivery_cancel',
    {
      title: 'Delivery cancel',
      description:
        'Cancel pending or claimed work. The recipient, the source message sender and the room owner may cancel; completed/failed work returns CONFLICT and an already cancelled delivery is idempotent. Emits recipient inbox and room receipts without advancing room head.',
      inputSchema: z
        .object({
          delivery_id: UUID,
          reason: RESULT.nullable().optional(),
        })
        .strict(),
      annotations: { readOnlyHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input: {
      delivery_id: string;
      reason?: string | null;
    }): Promise<CallToolResult> =>
      runTool('delivery_cancel', options, async () => {
        requireScope(options.principal, 'network:write');
        const delivery = await options.network.deliveries.cancel(
          options.principal,
          input.delivery_id,
          input.reason === undefined ? {} : { reason: input.reason },
        );
        return { delivery: deliveryPayload(delivery) };
      }),
  );
}

function registerRetry(server: McpServer, options: ManualToolOptions): void {
  server.registerTool(
    'delivery_retry',
    {
      title: 'Delivery retry',
      description:
        'Requeue failed, cancelled or stuck claimed work by its observed attempt. The recipient, source message sender and room owner may retry. claim_id is optional for a sender/owner releasing stuck work; a superseded attempt returns STALE_ATTEMPT. A recalled source message returns CONFLICT(message_recalled).',
      inputSchema: z
        .object({
          delivery_id: UUID,
          attempt: ATTEMPT,
          claim_id: UUID.nullable().optional(),
        })
        .strict(),
      annotations: { readOnlyHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input: {
      delivery_id: string;
      attempt: number;
      claim_id?: string | null;
    }): Promise<CallToolResult> =>
      runTool('delivery_retry', options, async () => {
        requireScope(options.principal, 'network:write');
        const delivery = await options.network.deliveries.retry(
          options.principal,
          input.delivery_id,
          {
            attempt: input.attempt,
            ...(input.claim_id === undefined ? {} : { claimId: input.claim_id }),
          },
        );
        return { delivery: deliveryPayload(delivery) };
      }),
  );
}

function deliveryPayload(delivery: DeliveryView): Record<string, unknown> {
  return {
    id: delivery.id,
    recipient_user_id: delivery.recipientUserId,
    origin_kind: delivery.originKind,
    origin_id: delivery.originId,
    source_message_id: delivery.sourceMessageId,
    room_id: delivery.roomId,
    status: delivery.status,
    attempt: delivery.attempt,
    max_attempts: delivery.maxAttempts,
    claim_id: delivery.claimId,
    claimed_by_user_id: delivery.claimedByUserId,
    claimed_by_device_id: delivery.claimedByDeviceId,
    claimed_by_connection_id: delivery.claimedByConnectionId,
    claimed_at: delivery.claimedAt,
    lease_expires_at: delivery.leaseExpiresAt,
    next_attempt_at: delivery.nextAttemptAt,
    last_error: delivery.lastError,
    completed_at: delivery.completedAt,
    cancelled_at: delivery.cancelledAt,
    created_at: delivery.createdAt,
    updated_at: delivery.updatedAt,
  };
}

async function runTool(
  tool: string,
  options: ManualToolOptions,
  work: () => Promise<unknown>,
): Promise<CallToolResult> {
  try {
    return ok(await work());
  } catch (error) {
    const body = toErrorBody(error);
    options.logger.warn('mcp_tool_error', {
      tool,
      code: body.error.code,
      error_name: error instanceof Error ? error.name : typeof error,
    });
    return {
      isError: true,
      content: [{ type: 'text', text: JSON.stringify(body) }],
    };
  }
}

function ok(payload: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(payload) }] };
}

function requireScope(principal: NetworkPrincipal, scope: string): void {
  if (!principal.scopes.includes(scope)) {
    throw new AppError('FORBIDDEN', `The ${scope} scope is required`);
  }
}
