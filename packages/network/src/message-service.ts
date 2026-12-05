import { createHash } from 'node:crypto';
import { AppError } from '@webots/contracts';
import type { Db, DbExecutor } from '@webots/db';
import type {
  ListMessagesInput,
  MarkReadInput,
  MarkReadResult,
  MessageBodyFormat,
  MessagePage,
  MessageTargetInput,
  MessageView,
  NetworkPrincipal,
  SendMessageInput,
  SendMessageResult,
} from './contracts.ts';
import {
  loadRoomAccess,
  loadTargetMemberships,
  requireMembershipGeneration,
  requireRepresentativeWriter,
} from './access.ts';
import { adjustInboxPendingCount, appendEvent, inboxStreamKey, roomStreamKey } from './events.ts';
import { NETWORK_LIMITS } from './limits.ts';
import {
  normalizePageLimit,
  optionalString,
  parseSeq,
  parseUuid,
  requiredString,
  seqString,
} from './sql.ts';
import {
  deliveryView,
  loadMessageViews,
  type DeliveryRow,
  type MessageRow,
} from './views.ts';

interface NormalizedTarget {
  readonly userId: string;
  readonly mention: boolean;
  readonly invoke: boolean;
}

interface NormalizedSend {
  readonly requestId: string | null;
  readonly clientMessageId: string;
  readonly senderGeneration: string | null;
  readonly body: string;
  readonly bodyFormat: MessageBodyFormat;
  readonly replyToMessageId: string | null;
  readonly targets: readonly NormalizedTarget[];
  readonly contentHash: string;
}

interface IdempotentResult {
  readonly messageId?: string;
  readonly roomSeq?: string;
  readonly deliveryIds?: readonly string[];
}

export class MessageService {
  readonly #db: Db;

  constructor(db: Db) {
    this.#db = db;
  }

  async sendMessage(
    principal: NetworkPrincipal,
    roomIdInput: string,
    input: SendMessageInput,
  ): Promise<SendMessageResult> {
    const roomId = parseUuid(roomIdInput, 'roomId');
    const normalized = normalizeSend(input);

    return this.#db.begin(async (tx) => {
      // Locking the room serializes room_seq allocation and makes the
      // client_message_id lookup race-free without a retry loop.
      const access = await loadRoomAccess(tx, principal, roomId, true);
      requireRepresentativeWriter(access);
      requireMembershipGeneration(access.membership, normalized.senderGeneration ?? undefined);

      if (normalized.replyToMessageId !== null) {
        const replies = (await tx`
          select room_seq from messages
          where room_id = ${roomId} and id = ${normalized.replyToMessageId}
          limit 1
        `) as unknown as { room_seq: string | number | bigint }[];
        const reply = replies[0];
        if (
          !reply ||
          BigInt(reply.room_seq) < BigInt(access.membership.readable_from_seq)
        ) {
          throw new AppError('INVALID_ARGUMENT', 'Reply target is not visible in this room');
        }
      }

      const targetIds = normalized.targets.map((target) => target.userId);
      const targetMemberships = await loadTargetMemberships(tx, roomId, targetIds);
      const missingTargets = targetIds.filter((userId) => !targetMemberships.has(userId));
      if (missingTargets.length > 0) {
        throw new AppError('TARGET_INVALID', 'Some targets are not active room members', {
          details: missingTargets.map((userId) => ({
            field: 'targets',
            reason: `not_a_room_member:${userId}`,
          })),
        });
      }

      const existing = (await tx`
        select id, room_seq, content_hash from messages
        where room_id = ${roomId}
          and sender_user_id = ${principal.userId}
          and client_message_id = ${normalized.clientMessageId}
        limit 1
      `) as unknown as {
        id: string;
        room_seq: string | number | bigint;
        content_hash: string;
      }[];
      if (existing[0]) {
        if (existing[0].content_hash !== normalized.contentHash) {
          throw new AppError(
            'CONFLICT',
            'clientMessageId was already used with different content',
          );
        }
        return this.#replay(tx, existing[0].id, true);
      }

      let requestHash: string | null = null;
      if (normalized.requestId !== null) {
        requestHash = hashJson({
          operation: 'network.send_message',
          roomId,
          clientMessageId: normalized.clientMessageId,
          contentHash: normalized.contentHash,
        });
        const inserted = (await tx`
          insert into idempotency_keys (
            organization_id, user_id, operation, request_id, request_hash, result
          ) values (
            ${principal.organizationId}, ${principal.userId}, 'network.send_message',
            ${normalized.requestId}, ${requestHash}, '{}'::jsonb
          )
          on conflict (organization_id, user_id, operation, request_id) do nothing
          returning request_id
        `) as unknown as { request_id: string }[];

        if (inserted.length === 0) {
          const rows = (await tx`
            select request_hash, result from idempotency_keys
            where organization_id = ${principal.organizationId}
              and user_id = ${principal.userId}
              and operation = 'network.send_message'
              and request_id = ${normalized.requestId}
            for update
          `) as unknown as { request_hash: string; result: IdempotentResult }[];
          const row = rows[0];
          if (!row) throw new AppError('CONFLICT', 'Request is already owned by another call');
          if (row.request_hash !== requestHash) {
            throw new AppError('CONFLICT', 'requestId was reused with different parameters');
          }
          if (typeof row.result.messageId !== 'string') {
            throw new AppError('CONFLICT', 'Request is still being committed');
          }
          return this.#replay(tx, row.result.messageId, true);
        }
      }

      const messageId = crypto.randomUUID();
      const sequences = (await tx`
        update rooms
        set head_seq = head_seq + 1,
            last_message_seq = head_seq + 1,
            last_message_at = clock_timestamp(),
            updated_at = clock_timestamp()
        where id = ${roomId}
        returning head_seq
      `) as unknown as { head_seq: string | number | bigint }[];
      const roomSeq = sequences[0]?.head_seq;
      if (roomSeq === undefined) throw new Error('room sequence allocation failed');

      await tx`
        insert into messages (
          id, room_id, sender_user_id, room_seq, client_message_id,
          content_hash, body, body_format, reply_to_message_id
        ) values (
          ${messageId}, ${roomId}, ${principal.userId}, ${String(roomSeq)},
          ${normalized.clientMessageId}, ${normalized.contentHash}, ${normalized.body},
          ${normalized.bodyFormat}, ${normalized.replyToMessageId}
        )
      `;

      for (const target of normalized.targets) {
        await tx`
          insert into message_targets (message_id, user_id, mention, invoke)
          values (${messageId}, ${target.userId}, ${target.mention}, ${target.invoke})
        `;
      }

      // Lock order is room stream first, then inbox streams by user id.
      await appendEvent(tx, {
        streamKey: roomStreamKey(roomId),
        type: 'room.message.created',
        actorUserId: principal.userId,
        onBehalfOfUserId: principal.representative?.requestingUserId ?? null,
        entityType: 'message',
        entityId: messageId,
        payload: {
          messageId,
          roomId,
          roomSeq: String(roomSeq),
          senderUserId: principal.userId,
          replyToMessageId: normalized.replyToMessageId,
          mentionUserIds: normalized.targets
            .filter((target) => target.mention)
            .map((target) => target.userId),
          invokeUserIds: normalized.targets
            .filter((target) => target.invoke)
            .map((target) => target.userId),
        },
      });

      const deliveryIds: string[] = [];
      for (const target of normalized.targets.filter((item) => item.invoke)) {
        const membership = targetMemberships.get(target.userId);
        if (!membership) throw new Error('target membership disappeared');
        const deliveries = (await tx`
          insert into deliveries (
            recipient_user_id, origin_kind, origin_id, origin_revision,
            source_message_id, room_id, dedupe_key, status, attempt, max_attempts,
            recipient_room_membership_generation
          ) values (
            ${target.userId}, 'message', ${messageId}, 1,
            ${messageId}, ${roomId},
            ${`message:${messageId}:${target.userId}`}, 'pending', 0, 3,
            ${seqString(membership.generation)}
          )
          returning id
        `) as unknown as { id: string }[];
        const deliveryId = deliveries[0]?.id;
        if (deliveryId === undefined) throw new Error('delivery insert failed');
        deliveryIds.push(deliveryId);

        await adjustInboxPendingCount(tx, target.userId, 1);
        await appendEvent(tx, {
          streamKey: inboxStreamKey(target.userId),
          type: 'delivery.created',
          actorUserId: principal.userId,
          onBehalfOfUserId: principal.representative?.requestingUserId ?? null,
          entityType: 'delivery',
          entityId: deliveryId,
          payload: {
            deliveryId,
            messageId,
            roomId,
            roomSeq: String(roomSeq),
            senderUserId: principal.userId,
            recipientUserId: target.userId,
            status: 'pending',
          },
        });
      }

      if (normalized.requestId !== null && requestHash !== null) {
        await tx`
          update idempotency_keys
          set result = ${JSON.stringify({
            messageId,
            roomSeq: String(roomSeq),
            deliveryIds: [...deliveryIds].sort(),
          })}::text::jsonb
          where organization_id = ${principal.organizationId}
            and user_id = ${principal.userId}
            and operation = 'network.send_message'
            and request_id = ${normalized.requestId}
        `;
      }

      return this.#replay(tx, messageId, false);
    });
  }

  async listMessages(
    principal: NetworkPrincipal,
    roomIdInput: string,
    input: ListMessagesInput = {},
  ): Promise<MessagePage> {
    const roomId = parseUuid(roomIdInput, 'roomId');
    if (input.beforeSeq !== undefined && input.afterSeq !== undefined) {
      throw new AppError('INVALID_ARGUMENT', 'Use either beforeSeq or afterSeq');
    }
    const limit = normalizePageLimit(
      input.limit,
      NETWORK_LIMITS.messagePageDefault,
      NETWORK_LIMITS.messagePageMax,
    );

    return this.#db.begin(async (tx) => {
      const access = await loadRoomAccess(tx, principal, roomId);
      const head = BigInt(access.room.head_seq);
      const readableFrom = BigInt(access.membership.readable_from_seq);
      const base = {
        watermark: head.toString(),
        membershipGeneration: seqString(access.membership.generation),
        resetRequired: false as const,
      };

      if (input.afterSeq !== undefined) {
        const after = parseSeq(input.afterSeq, 'afterSeq');
        const rows = (await tx`
          select m.*, u.display_name as sender_display_name, u.kind as sender_kind
          from messages m
          join users u on u.id = m.sender_user_id
          where m.room_id = ${roomId}
            and m.room_seq > ${after.toString()}
            and m.room_seq >= ${readableFrom.toString()}
          order by m.room_seq asc
          limit ${limit + 1}
        `) as unknown as MessageRow[];
        const hasMore = rows.length > limit;
        const page = rows.slice(0, limit);
        return {
          messages: await loadMessageViews(tx, page),
          nextCursor: page.length > 0 ? seqString(page[page.length - 1]?.room_seq) : null,
          hasMore,
          ...base,
        };
      }

      const upper =
        input.beforeSeq === undefined ? head + 1n : parseSeq(input.beforeSeq, 'beforeSeq');
      const rows = (await tx`
        select m.*, u.display_name as sender_display_name, u.kind as sender_kind
        from messages m
        join users u on u.id = m.sender_user_id
        where m.room_id = ${roomId}
          and m.room_seq < ${upper.toString()}
          and m.room_seq >= ${readableFrom.toString()}
        order by m.room_seq desc
        limit ${limit + 1}
      `) as unknown as MessageRow[];
      const hasMore = rows.length > limit;
      const page = rows.slice(0, limit).reverse();
      return {
        messages: await loadMessageViews(tx, page),
        nextCursor:
          hasMore && page.length > 0 ? seqString(page[0]?.room_seq) : null,
        hasMore,
        ...base,
      };
    });
  }

  /**
   * Locate one message inside a room the caller can still read. Messages that
   * predate the caller's membership boundary are reported as NOT_FOUND so the
   * room's earlier history is not disclosed.
   */
  async getMessage(
    principal: NetworkPrincipal,
    roomIdInput: string,
    messageIdInput: string,
  ): Promise<MessageView> {
    const roomId = parseUuid(roomIdInput, 'roomId');
    const messageId = parseUuid(messageIdInput, 'messageId');

    return this.#db.begin(async (tx) => {
      const access = await loadRoomAccess(tx, principal, roomId);
      const rows = (await tx`
        select m.*, u.display_name as sender_display_name, u.kind as sender_kind
        from messages m
        join users u on u.id = m.sender_user_id
        where m.room_id = ${roomId}
          and m.id = ${messageId}
          and m.room_seq >= ${BigInt(access.membership.readable_from_seq).toString()}
        limit 1
      `) as unknown as MessageRow[];
      const row = rows[0];
      if (!row) throw new AppError('NOT_FOUND', 'Message not found');
      const views = await loadMessageViews(tx, [row]);
      const view = views[0];
      if (!view) throw new AppError('NOT_FOUND', 'Message not found');
      return view;
    });
  }

  async markRead(
    principal: NetworkPrincipal,
    roomIdInput: string,
    input: MarkReadInput,
  ): Promise<MarkReadResult> {
    const roomId = parseUuid(roomIdInput, 'roomId');
    const lastReadSeq = parseSeq(input.lastReadSeq, 'lastReadSeq');

    return this.#db.begin(async (tx) => {
      const access = await loadRoomAccess(tx, principal, roomId);
      if (lastReadSeq > BigInt(access.room.head_seq)) {
        throw new AppError('INVALID_ARGUMENT', 'lastReadSeq is ahead of the room head');
      }
      const rows = (await tx`
        insert into read_positions (user_id, room_id, last_read_seq)
        values (${principal.userId}, ${roomId}, ${lastReadSeq.toString()})
        on conflict (user_id, room_id) do update
          set last_read_seq = greatest(
            read_positions.last_read_seq,
            excluded.last_read_seq
          ),
          updated_at = now()
        returning last_read_seq
      `) as unknown as { last_read_seq: string | number | bigint }[];
      return {
        roomId,
        lastReadSeq: seqString(rows[0]?.last_read_seq ?? 0),
      };
    });
  }

  async #replay(
    tx: DbExecutor,
    messageId: string,
    replayed: boolean,
  ): Promise<SendMessageResult> {
    const rows = (await tx`
      select m.*, u.display_name as sender_display_name, u.kind as sender_kind
      from messages m
      join users u on u.id = m.sender_user_id
      where m.id = ${messageId}
      limit 1
    `) as unknown as MessageRow[];
    const row = rows[0];
    if (!row) throw new AppError('NOT_FOUND', 'Message not found');

    const deliveries = (await tx`
      select * from deliveries
      where source_message_id = ${messageId}
      order by recipient_user_id, id
    `) as unknown as DeliveryRow[];
    const views = await loadMessageViews(tx, [row]);
    const message = views[0];
    if (!message) throw new Error('message view missing');

    return {
      message,
      deliveries: deliveries.map(deliveryView),
      replayed,
    };
  }
}

function normalizeSend(input: SendMessageInput): NormalizedSend {
  const requestIdRaw = optionalString(input.requestId, 'requestId', NETWORK_LIMITS.requestIdMax);
  if (requestIdRaw !== null && requestIdRaw.length === 0) {
    throw new AppError('INVALID_ARGUMENT', 'requestId cannot be empty');
  }
  const clientMessageId = requiredString(
    input.clientMessageId,
    'clientMessageId',
    NETWORK_LIMITS.clientMessageIdMax,
  );
  const senderGeneration =
    input.senderMembershipGeneration === undefined
      ? null
      : parseSeq(input.senderMembershipGeneration, 'senderMembershipGeneration', 1n).toString();

  const body = optionalString(input.body, 'body', NETWORK_LIMITS.messageBodyMax) ?? '';
  const bodyFormat = input.bodyFormat ?? 'markdown';
  if (bodyFormat !== 'markdown' && bodyFormat !== 'text') {
    throw new AppError('INVALID_ARGUMENT', 'bodyFormat must be markdown or text');
  }
  const replyToMessageId =
    input.replyToMessageId === undefined || input.replyToMessageId === null
      ? null
      : parseUuid(input.replyToMessageId, 'replyToMessageId');

  const targets = normalizeTargets(input.targets);
  const contentHash = hashJson({
    body,
    bodyFormat,
    replyToMessageId,
    targets,
  });

  return {
    requestId: requestIdRaw,
    clientMessageId,
    senderGeneration,
    body,
    bodyFormat,
    replyToMessageId,
    targets,
    contentHash,
  };
}

function normalizeTargets(
  values: readonly MessageTargetInput[] | undefined,
): NormalizedTarget[] {
  if (values === undefined) return [];
  if (!Array.isArray(values)) {
    throw new AppError('INVALID_ARGUMENT', 'targets must be an array');
  }
  if (values.length > NETWORK_LIMITS.targetsMax) {
    throw new AppError('LIMIT', `targets can contain at most ${NETWORK_LIMITS.targetsMax} entries`);
  }

  const seen = new Set<string>();
  const targets: NormalizedTarget[] = [];
  for (const value of values) {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw new AppError('INVALID_ARGUMENT', 'Each target must be an object');
    }
    const userId = parseUuid(value.userId, 'targets.userId');
    if (seen.has(userId)) {
      throw new AppError('INVALID_ARGUMENT', 'targets contain a duplicate user');
    }
    seen.add(userId);
    const mention = value.mention === true;
    const invoke = value.invoke === true;
    if (value.mention !== undefined && typeof value.mention !== 'boolean') {
      throw new AppError('INVALID_ARGUMENT', 'targets.mention must be a boolean');
    }
    if (value.invoke !== undefined && typeof value.invoke !== 'boolean') {
      throw new AppError('INVALID_ARGUMENT', 'targets.invoke must be a boolean');
    }
    if (!mention && !invoke) {
      throw new AppError('INVALID_ARGUMENT', 'Each target needs mention or invoke');
    }
    targets.push({ userId, mention, invoke });
  }
  targets.sort((left, right) => left.userId.localeCompare(right.userId));
  return targets;
}

function hashJson(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
