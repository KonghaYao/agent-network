import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import { AppError, toErrorBody } from '@webots/contracts';
import type { Logger } from '@webots/kernel';
import {
  NETWORK_LIMITS,
  type DeliveryView,
  type InboxCategory,
  type InboxPage,
  type MessageTargetInput,
  type MessageView,
  type NetworkPrincipal,
  type NetworkService,
  type RoomDetail,
  type RoomSummary,
  type SearchPage,
  type SearchScope,
  type SendMessageResult,
} from '@webots/network';
import { z } from 'zod';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UUID_SCHEMA = z.string().regex(UUID_PATTERN, 'must be a UUID');
const CURSOR_SCHEMA = z.string().min(1).max(1024);
const ROOM_LIMIT_SCHEMA = z.number().int().min(1).max(NETWORK_LIMITS.roomListMax);
const MESSAGE_LIMIT_SCHEMA = z.number().int().min(1).max(NETWORK_LIMITS.messagePageMax);
const INBOX_LIMIT_SCHEMA = z.number().int().min(1).max(NETWORK_LIMITS.inboxPageMax);
const SEARCH_LIMIT_SCHEMA = z.number().int().min(1).max(NETWORK_LIMITS.searchPageMax);
const BODY_CHUNK_SCHEMA = z
  .number()
  .int()
  .min(100)
  .max(NETWORK_LIMITS.messageBodyChunkMax);

export interface NetworkToolOptions {
  readonly principal: NetworkPrincipal;
  readonly network: NetworkService;
  readonly logger: Logger;
}

/**
 * Registers the five MCP Network tools that have implemented use cases.
 * `network_me` stays in `service.ts`; Board/Files/Coordinator tools are not
 * advertised until their use cases exist. There is deliberately no generic
 * `call` or free-form action dispatcher.
 */
export function registerNetworkTools(
  server: McpServer,
  options: NetworkToolOptions,
): void {
  const scopes = new Set(options.principal.scopes);
  if (scopes.has('network:read')) registerRooms(server, options);
  if (scopes.has('network:read')) registerSearch(server, options);
  if (scopes.has('network:read')) registerRead(server, options);
  if (scopes.has('network:write')) registerSend(server, options);
  if (scopes.has('network:read')) registerInbox(server, options);
}

type RoomsInput = {
  room_id?: string;
  cursor?: string;
  limit?: number;
};

function registerRooms(server: McpServer, options: NetworkToolOptions): void {
  const schema = z
    .object({
      room_id: UUID_SCHEMA.optional(),
      cursor: CURSOR_SCHEMA.optional(),
      limit: ROOM_LIMIT_SCHEMA.optional(),
    })
    .strict();

  server.registerTool(
    'network_rooms',
    {
      title: 'Network rooms',
      description:
        'List rooms visible to the authenticated user with cursor pagination. Pass room_id to read one room, its active members, linked project, meeting context and readable-from history boundary. Message attachments are returned as immutable version metadata.',
      inputSchema: schema,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (input: RoomsInput): Promise<CallToolResult> =>
      runTool('network_rooms', options, async () => {
        if (input.room_id !== undefined) {
          if (input.cursor !== undefined) {
            throw new AppError('INVALID_ARGUMENT', 'cursor cannot be combined with room_id');
          }
          const room = await options.network.rooms.getRoom(options.principal, input.room_id);
          return { room: roomDetailPayload(room) };
        }
        const page = await options.network.rooms.listRoomsPage(options.principal, {
          ...(input.limit === undefined ? {} : { limit: input.limit }),
          ...(input.cursor === undefined
            ? {}
            : { cursor: decodeRoomsCursor(input.cursor) }),
        });
        return {
          rooms: page.rooms.map(roomSummaryPayload),
          next_cursor: page.nextCursor === null
            ? null
            : encodeCursor({
                t: 'rooms',
                us: page.nextCursor.sortMicros,
                id: page.nextCursor.id,
              }),
          eof: !page.hasMore,
        };
      }),
  );
}

type SearchInput = {
  query: string;
  scopes?: SearchScope[];
  limit?: number;
  cursor?: string;
};

function registerSearch(server: McpServer, options: NetworkToolOptions): void {
  const schema = z
    .object({
      query: z.string().min(1).max(NETWORK_LIMITS.searchQueryMax),
      scopes: z.array(z.enum(['contacts', 'rooms', 'messages'])).min(1).max(3).optional(),
      limit: SEARCH_LIMIT_SCHEMA.optional(),
      cursor: CURSOR_SCHEMA.optional(),
    })
    .strict();

  server.registerTool(
    'network_search',
    {
      title: 'Network search',
      description:
        'Search contacts, rooms and message snippets within the caller\'s visible scope. Messages are limited to active memberships, readable history and non-tombstoned content. Cursor pagination returns at most limit hits per category.',
      inputSchema: schema,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (input: SearchInput): Promise<CallToolResult> =>
      runTool('network_search', options, async () => {
        const offset = input.cursor === undefined ? 0 : decodeSearchCursor(input.cursor);
        const page: SearchPage = await options.network.search.search(options.principal, {
          query: input.query,
          ...(input.scopes === undefined ? {} : { scopes: input.scopes }),
          ...(input.limit === undefined ? {} : { limit: input.limit }),
          offset,
        });
        const limit = input.limit ?? NETWORK_LIMITS.searchPageDefault;
        return {
          contacts: page.contacts.map((hit) => ({
            user_id: hit.userId,
            display_name: hit.displayName,
            kind: hit.kind,
          })),
          rooms: page.rooms.map((hit) => ({
            room_id: hit.roomId,
            kind: hit.kind,
            title: hit.title,
            direct_peer:
              hit.directPeer === null
                ? null
                : {
                    user_id: hit.directPeer.userId,
                    display_name: hit.directPeer.displayName,
                    kind: hit.directPeer.kind,
                  },
            last_message_at: hit.lastMessageAt,
          })),
          messages: page.messages.map((hit) => ({
            message_id: hit.messageId,
            room_id: hit.roomId,
            room_seq: hit.roomSeq,
            sender_user_id: hit.senderUserId,
            sender_display_name: hit.senderDisplayName,
            created_at: hit.createdAt,
            snippet: hit.snippet,
          })),
          next_cursor: page.hasMore
            ? encodeCursor({ t: 'search', o: offset + limit })
            : null,
          eof: !page.hasMore,
        };
      }),
  );
}

type ReadInput = {
  room_id: string;
  message_id?: string;
  cursor?: string;
  limit?: number;
  chunk_chars?: number;
};

function registerRead(server: McpServer, options: NetworkToolOptions): void {
  const schema = z
    .object({
      room_id: UUID_SCHEMA,
      message_id: UUID_SCHEMA.optional(),
      cursor: CURSOR_SCHEMA.optional(),
      limit: MESSAGE_LIMIT_SCHEMA.optional(),
      chunk_chars: BODY_CHUNK_SCHEMA.optional(),
    })
    .strict();

  server.registerTool(
    'network_read',
    {
      title: 'Network read',
      description:
        'Read room messages with cursor pagination, or locate one message_id. Room pages return a bounded body preview; reading by message_id returns the full body in chunks with next_cursor/eof. History before the caller\'s membership boundary is not available. Meeting summary messages include system_kind and meeting_id.',
      inputSchema: schema,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (input: ReadInput): Promise<CallToolResult> =>
      runTool('network_read', options, async () => {
        const chunkChars = input.chunk_chars ?? NETWORK_LIMITS.messageBodyChunkMax;
        if (input.message_id !== undefined) {
          const bodyCursor = input.cursor === undefined
            ? null
            : decodeBodyCursor(input.cursor);
          if (bodyCursor !== null && bodyCursor.messageId !== input.message_id) {
            throw new AppError('INVALID_ARGUMENT', 'cursor belongs to another message');
          }
          const message = await options.network.messages.getMessage(
            options.principal,
            input.room_id,
            input.message_id,
          );
          const offset = bodyCursor?.offset ?? 0;
          if (offset > message.body.length) {
            throw new AppError('INVALID_ARGUMENT', 'cursor offset is past the message body');
          }
          const end = bodyChunkEnd(message.body, offset, chunkChars);
          const eof = end >= message.body.length;
          return {
            kind: 'message',
            room_id: message.roomId,
            message: messageMetaPayload(message),
            body: message.body.slice(offset, end),
            body_offset: offset,
            body_length: message.body.length,
            eof,
            next_cursor: eof
              ? null
              : encodeCursor({ t: 'body', m: message.id, o: end }),
          };
        }
        const readCursor = input.cursor === undefined
          ? null
          : decodeReadCursor(input.cursor);
        const page = await options.network.messages.listMessages(
          options.principal,
          input.room_id,
          {
            ...(input.limit === undefined ? {} : { limit: input.limit }),
            ...(readCursor === null
              ? {}
              : readCursor.direction === 'after'
                ? { afterSeq: readCursor.seq }
                : { beforeSeq: readCursor.seq }),
          },
        );
        const direction = readCursor?.direction ?? 'before';
        const last = page.messages[page.messages.length - 1];
        const nextSeq = direction === 'after' ? last?.roomSeq ?? null : page.nextCursor;
        return {
          kind: 'messages',
          room_id: input.room_id,
          messages: page.messages.map(messagePagePayload),
          watermark: page.watermark,
          membership_generation: page.membershipGeneration,
          next_cursor:
            page.hasMore && nextSeq !== null
              ? encodeCursor({ t: 'read', d: direction, s: nextSeq })
              : null,
          eof: !page.hasMore,
        };
      }),
  );
}

type SendInput = {
  room_id: string;
  client_message_id: string;
  request_id?: string;
  sender_membership_generation?: string | number;
  body?: string;
  body_format?: 'markdown' | 'text';
  reply_to_message_id?: string | null;
  mentions?: string[];
  invoke?: string[];
  claim?: { delivery_id: string; attempt: number; claim_id: string };
  attachments?: { file_id: string; version_id: string }[];
};

function registerSend(server: McpServer, options: NetworkToolOptions): void {
  const schema = z
    .object({
      room_id: UUID_SCHEMA,
      client_message_id: z
        .string()
        .min(1)
        .max(NETWORK_LIMITS.clientMessageIdMax),
      request_id: z.string().min(1).max(NETWORK_LIMITS.requestIdMax).optional(),
      sender_membership_generation: z
        .union([z.string(), z.number().int()])
        .optional(),
      body: z.string().max(NETWORK_LIMITS.messageBodyMax).optional(),
      body_format: z.enum(['markdown', 'text']).optional(),
      reply_to_message_id: UUID_SCHEMA.nullable().optional(),
      mentions: z.array(UUID_SCHEMA).max(NETWORK_LIMITS.targetsMax).optional(),
      invoke: z.array(UUID_SCHEMA).max(NETWORK_LIMITS.targetsMax).optional(),
      claim: z
        .object({
          delivery_id: UUID_SCHEMA,
          attempt: z.number().int().min(1),
          claim_id: UUID_SCHEMA,
        })
        .strict()
        .optional(),
      attachments: z
        .array(
          z
            .object({
              file_id: z.string().min(1).max(200),
              version_id: z.string().min(1).max(200),
            })
            .strict(),
        )
        .max(NETWORK_LIMITS.attachmentsMax)
        .optional(),
    })
    .strict();

  server.registerTool(
    'network_send',
    {
      title: 'Network send',
      description:
        'Send a message or reply. mentions only notify; each explicit invoke target creates exactly one Delivery. client_message_id is the idempotency key; request_id additionally isolates the whole request. An Agent may attach its active claim: when reply_to_message_id is omitted the claimed delivery source message becomes the parent, continuing root/hop without changing delivery state. Sending to an archived meeting room returns MEETING_ARCHIVED. Returns stable message and delivery IDs.',
      inputSchema: schema,
      annotations: {
        readOnlyHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (input: SendInput): Promise<CallToolResult> =>
      runTool('network_send', options, async () => {
        requireScope(options.principal, 'network:write');
        const targets = mergeTargets(input.mentions, input.invoke);
        const result: SendMessageResult = await options.network.messages.sendMessage(
          options.principal,
          input.room_id,
          {
            clientMessageId: input.client_message_id,
            ...(input.request_id === undefined ? {} : { requestId: input.request_id }),
            ...(input.sender_membership_generation === undefined
              ? {}
              : {
                  senderMembershipGeneration: input.sender_membership_generation,
                }),
            ...(input.body === undefined ? {} : { body: input.body }),
            ...(input.body_format === undefined
              ? {}
              : { bodyFormat: input.body_format }),
            ...(input.reply_to_message_id === undefined
              ? {}
              : { replyToMessageId: input.reply_to_message_id }),
            ...(targets === undefined ? {} : { targets }),
            ...(input.claim === undefined
              ? {}
              : {
                  claim: {
                    deliveryId: input.claim.delivery_id,
                    attempt: input.claim.attempt,
                    claimId: input.claim.claim_id,
                  },
                }),
            ...(input.attachments === undefined
              ? {}
              : {
                  attachments: input.attachments.map((attachment) => ({
                    fileId: attachment.file_id,
                    versionId: attachment.version_id,
                  })),
                }),
          },
        );
        return {
          message: {
            ...messageMetaPayload(result.message),
            body: result.message.body,
          },
          deliveries: result.deliveries.map(deliveryPayload),
          message_id: result.message.id,
          delivery_ids: result.deliveries.map((delivery) => delivery.id),
          replayed: result.replayed,
        };
      }),
  );
}

type InboxInput = {
  category?: InboxCategory;
  cursor?: string;
  limit?: number;
};

function registerInbox(server: McpServer, options: NetworkToolOptions): void {
  const schema = z
    .object({
      category: z.enum(['all', 'notification', 'pending', 'receipt']).optional(),
      cursor: CURSOR_SCHEMA.optional(),
      limit: INBOX_LIMIT_SCHEMA.optional(),
    })
    .strict();

  server.registerTool(
    'network_inbox',
    {
      title: 'Network inbox',
      description:
        'Read the authenticated recipient inbox by category: notifications (new deliveries), pending work that is still pending/claimed, receipts (claim/complete/fail/retry/cancel) or all. Cursor pagination; this tool never claims a delivery.',
      inputSchema: schema,
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (input: InboxInput): Promise<CallToolResult> =>
      runTool('network_inbox', options, async () => {
        const category = input.category ?? 'all';
        const afterSeq = input.cursor === undefined
          ? undefined
          : decodeInboxCursor(input.cursor);
        const page: InboxPage = await options.network.deliveries.listInbox(
          options.principal,
          {
            category,
            ...(afterSeq === undefined ? {} : { afterSeq }),
            ...(input.limit === undefined ? {} : { limit: input.limit }),
          },
        );
        const last = page.events[page.events.length - 1];
        return {
          recipient_user_id: options.principal.userId,
          category,
          events: page.events.map((event) => ({
            id: event.id,
            stream_key: event.streamKey,
            seq: event.seq,
            type: event.type,
            entity_type: event.entityType,
            entity_id: event.entityId,
            payload: inboxPayload(event.payload),
            created_at: event.createdAt,
          })),
          pending_count: page.pendingCount,
          watermark: page.watermark,
          next_cursor:
            page.hasMore && last !== undefined
              ? encodeCursor({ t: 'inbox', s: last.seq })
              : null,
          eof: !page.hasMore,
        };
      }),
  );
}

async function runTool(
  tool: string,
  options: NetworkToolOptions,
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
  return {
    content: [{ type: 'text', text: JSON.stringify(payload) }],
  };
}

function requireScope(principal: NetworkPrincipal, scope: string): void {
  if (!principal.scopes.includes(scope)) {
    throw new AppError('FORBIDDEN', `The ${scope} scope is required`);
  }
}

function mergeTargets(
  mentions: readonly string[] | undefined,
  invoke: readonly string[] | undefined,
): readonly MessageTargetInput[] | undefined {
  const merged = new Map<string, { mention: boolean; invoke: boolean }>();
  for (const userId of mentions ?? []) {
    const entry = merged.get(userId) ?? { mention: false, invoke: false };
    entry.mention = true;
    merged.set(userId, entry);
  }
  for (const userId of invoke ?? []) {
    const entry = merged.get(userId) ?? { mention: false, invoke: false };
    entry.invoke = true;
    merged.set(userId, entry);
  }
  // Keep an explicitly empty invoke/mentions list as `[]`: it tells the send
  // path not to infer Agent targets from `@Name` in the body. Only omitting
  // both fields opts into text resolution.
  if (mentions === undefined && invoke === undefined) return undefined;
  if (merged.size === 0) return [];
  if (merged.size > NETWORK_LIMITS.targetsMax) {
    throw new AppError(
      'LIMIT',
      `mentions and invoke together can contain at most ${NETWORK_LIMITS.targetsMax} users`,
    );
  }
  return [...merged.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([userId, flags]) => ({ userId, mention: flags.mention, invoke: flags.invoke }));
}

function roomSummaryPayload(room: RoomSummary): Record<string, unknown> {
  return {
    room_id: room.id,
    kind: room.kind,
    title: room.title,
    status: room.status,
    head_seq: room.headSeq,
    last_message_seq: room.lastMessageSeq,
    last_message_at: room.lastMessageAt,
    membership_generation: room.membershipGeneration,
    unread_count: room.unreadCount,
    member_count: room.memberCount,
    direct_peer:
      room.directPeer === null
        ? null
        : {
            user_id: room.directPeer.userId,
            display_name: room.directPeer.displayName,
            kind: room.directPeer.kind,
          },
    created_at: room.createdAt,
  };
}

function roomDetailPayload(room: RoomDetail): Record<string, unknown> {
  return {
    ...roomSummaryPayload(room),
    readable_from_seq: room.readableFromSeq,
    project_id: room.projectId,
    meeting: room.meeting === null ? null : {
      meeting_id: room.meeting.meetingId,
      parent_room_id: room.meeting.parentRoomId,
      title: room.meeting.title,
      status: room.meeting.status,
      ended_at: room.meeting.endedAt,
      summary_status: room.meeting.summaryStatus,
    },
    policy_revision: room.policyRevision,
    my_role_revision: room.myRoleRevision,
    policies: {
      member_message: room.policies.memberMessage,
      member_invite: room.policies.memberInvite,
      member_history: room.policies.memberHistory,
      member_join: room.policies.memberJoin,
      member_profile: room.policies.memberProfile,
      member_mention_all: room.policies.memberMentionAll,
    },
    announcement: {
      body: room.announcement.body,
      revision: room.announcement.revision,
      updated_at: room.announcement.updatedAt,
      updated_by_user_id: room.announcement.updatedByUserId,
    },
    capabilities: {
      manage_policy: room.capabilities.managePolicy,
      manage_announcement: room.capabilities.manageAnnouncement,
      mention_all: room.capabilities.mentionAll,
    },
    members: room.members.map((member) => ({
      user_id: member.userId,
      display_name: member.displayName,
      kind: member.kind,
      role: member.role,
      generation: member.generation,
      role_revision: member.roleRevision,
      joined_at: member.joinedAt,
    })),
  };
}

function messageMetaPayload(message: MessageView): Record<string, unknown> {
  return {
    message_id: message.id,
    room_id: message.roomId,
    sender_user_id: message.senderUserId,
    sender_display_name: message.senderDisplayName,
    sender_kind: message.senderKind,
    system_kind: message.systemKind,
    meeting_id: message.meetingId,
    room_seq: message.roomSeq,
    client_message_id: message.clientMessageId,
    reply_to_message_id: message.replyToMessageId,
    root_id: message.rootId,
    hop: message.hop,
    quote:
      message.quote === null
        ? null
        : {
            message_id: message.quote.messageId,
            sender_user_id: message.quote.senderUserId,
            sender_display_name: message.quote.senderDisplayName,
            sender_kind: message.quote.senderKind,
            preview: message.quote.preview,
            created_at: message.quote.createdAt,
          },
    tombstone: message.tombstone,
    pinned: message.pinned,
    recalled_at: message.recalledAt,
    recalled_by_user_id: message.recalledByUserId,
    created_at: message.createdAt,
    targets: message.targets.map((target) => ({
      user_id: target.userId,
      display_name: target.displayName,
      kind: target.kind,
      mention: target.mention,
      invoke: target.invoke,
    })),
    attachments: message.attachments.map((attachment) => ({
      file_ref_id: attachment.fileRefId,
      file_id: attachment.fileId,
      version_id: attachment.versionId,
      version_seq: attachment.versionSeq,
      name: attachment.name,
      mime_type: attachment.mimeType,
      size_bytes: attachment.sizeBytes,
      hash: attachment.hash,
      author_user_id: attachment.authorUserId,
      author_name: attachment.authorName,
      created_at: attachment.createdAt,
    })),
    ...(message.deliveryStates === null
      ? {}
      : {
          delivery_states: {
            pending: message.deliveryStates.pending,
            claimed: message.deliveryStates.claimed,
            completed: message.deliveryStates.completed,
            failed: message.deliveryStates.failed,
            cancelled: message.deliveryStates.cancelled,
          },
          delivery_claimed_at: message.deliveryStates.claimedAt,
          delivery_updated_at: message.deliveryStates.updatedAt,
          delivery_recipients: message.deliveryStates.recipients.map((recipient) => ({
            delivery_id: recipient.deliveryId,
            recipient_user_id: recipient.recipientUserId,
            status: recipient.status,
            attempt: recipient.attempt,
            claimed_at: recipient.claimedAt,
            updated_at: recipient.updatedAt,
          })),
        }),
  };
}

function inboxPayload(value: Record<string, unknown>): Record<string, unknown> {
  const meetingId = value.meetingId;
  const parentRoomId = value.parentRoomId;
  if (meetingId === undefined && parentRoomId === undefined) return value;
  const { meetingId: _meetingId, parentRoomId: _parentRoomId, ...rest } = value;
  return {
    ...rest,
    ...(meetingId === undefined ? {} : { meeting_id: meetingId }),
    ...(parentRoomId === undefined ? {} : { parent_room_id: parentRoomId }),
  };
}

function messagePagePayload(message: MessageView): Record<string, unknown> {
  const preview = message.body.slice(0, NETWORK_LIMITS.messagePreviewMax);
  return {
    ...messageMetaPayload(message),
    body: preview,
    body_length: message.body.length,
    body_truncated: preview.length < message.body.length,
  };
}

/**
 * Slices one chunk without splitting a UTF-16 surrogate pair. The chunk size
 * is a bound, so a pair may make the returned chunk one code unit shorter.
 */
function bodyChunkEnd(body: string, offset: number, chunkChars: number): number {
  let end = Math.min(offset + chunkChars, body.length);
  if (end < body.length) {
    const last = body.charCodeAt(end - 1);
    if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  }
  return end;
}

function deliveryPayload(delivery: DeliveryView): Record<string, unknown> {
  return {
    delivery_id: delivery.id,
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
    claimed_at: delivery.claimedAt,
    lease_expires_at: delivery.leaseExpiresAt,
    completed_at: delivery.completedAt,
    created_at: delivery.createdAt,
    updated_at: delivery.updatedAt,
  };
}

type CursorPayload =
  | { readonly t: 'rooms'; readonly us: string; readonly id: string }
  | { readonly t: 'search'; readonly o: number }
  | { readonly t: 'read'; readonly d: 'before' | 'after'; readonly s: string }
  | { readonly t: 'body'; readonly m: string; readonly o: number }
  | { readonly t: 'inbox'; readonly s: string };

function encodeCursor(payload: CursorPayload): string {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

function decodeCursor(raw: string): CursorPayload {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    throw new AppError('INVALID_ARGUMENT', 'cursor is not valid');
  }
  if (typeof parsed !== 'object' || parsed === null || !('t' in parsed)) {
    throw new AppError('INVALID_ARGUMENT', 'cursor is not valid');
  }
  return parsed as CursorPayload;
}

function decodeRoomsCursor(raw: string): { sortMicros: string; id: string } {
  const cursor = decodeCursor(raw);
  if (
    cursor.t !== 'rooms' ||
    typeof cursor.us !== 'string' ||
    !/^\d{1,19}$/.test(cursor.us) ||
    typeof cursor.id !== 'string' ||
    !UUID_PATTERN.test(cursor.id)
  ) {
    throw new AppError('INVALID_ARGUMENT', 'cursor is not a room cursor');
  }
  return { sortMicros: cursor.us, id: cursor.id };
}

function decodeSearchCursor(raw: string): number {
  const cursor = decodeCursor(raw);
  if (
    cursor.t !== 'search' ||
    typeof cursor.o !== 'number' ||
    !Number.isInteger(cursor.o) ||
    cursor.o < 0
  ) {
    throw new AppError('INVALID_ARGUMENT', 'cursor is not a search cursor');
  }
  return cursor.o;
}

function decodeReadCursor(raw: string): {
  direction: 'before' | 'after';
  seq: string;
} {
  const cursor = decodeCursor(raw);
  if (
    cursor.t !== 'read' ||
    (cursor.d !== 'before' && cursor.d !== 'after') ||
    typeof cursor.s !== 'string' ||
    !/^\d{1,19}$/.test(cursor.s)
  ) {
    throw new AppError('INVALID_ARGUMENT', 'cursor is not a read cursor');
  }
  return { direction: cursor.d, seq: cursor.s };
}

function decodeBodyCursor(raw: string): { messageId: string; offset: number } {
  const cursor = decodeCursor(raw);
  if (
    cursor.t !== 'body' ||
    typeof cursor.m !== 'string' ||
    !UUID_PATTERN.test(cursor.m) ||
    typeof cursor.o !== 'number' ||
    !Number.isInteger(cursor.o) ||
    cursor.o < 0
  ) {
    throw new AppError('INVALID_ARGUMENT', 'cursor is not a body cursor');
  }
  return { messageId: cursor.m, offset: cursor.o };
}

function decodeInboxCursor(raw: string): string {
  const cursor = decodeCursor(raw);
  if (
    cursor.t !== 'inbox' ||
    typeof cursor.s !== 'string' ||
    !/^\d{1,19}$/.test(cursor.s)
  ) {
    throw new AppError('INVALID_ARGUMENT', 'cursor is not an inbox cursor');
  }
  return cursor.s;
}
