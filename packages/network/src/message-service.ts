import { createHash } from 'node:crypto';
import { AppError } from '@webots/contracts';
import type { Db, DbExecutor } from '@webots/db';
import type {
  ListMessagesInput,
  MarkReadInput,
  MarkReadResult,
  MessageAttachmentInput,
  MessageBodyFormat,
  MessageClaimInput,
  MessagePage,
  MessageSendStatus,
  MessageTargetInput,
  MessageView,
  NetworkPrincipal,
  RecallMessageInput,
  RoomPinResult,
  RoomPinView,
  SendMessageInput,
  SendMessageResult,
  UnpinMessageResult,
} from './contracts.ts';
import type { MessageAttachmentPort } from './attachments.ts';
import {
  insertMessageAttachments,
  normalizeAttachments,
  prepareMessageAttachments,
} from './message-attachments.ts';
import {
  loadRoomAccess,
  loadMeetingWriteState,
  loadTargetMemberships,
  requireMembershipGeneration,
  requireRepresentativeWriter,
  requireRoomRole,
} from './access.ts';
import {
  adjustInboxPendingCount,
  appendDeliveryStateEvent,
  appendEvent,
  inboxStreamKey,
  roomStreamKey,
} from './events.ts';
import { NETWORK_LIMITS } from './limits.ts';
import { resolveGroupTextTargets, mentionStartsAt, mentionEndsAt, type MentionMember } from './mentions.ts';
import { assertNotBlocked, directPeerUserId } from './social.ts';
import {
  normalizePageLimit,
  optionalString,
  parseSeq,
  parseUuid,
  requiredDateString,
  requiredString,
  seqString,
} from './sql.ts';
import {
  deliveryView,
  loadMessageViews,
  type DeliveryRow,
  type MessageRow,
  type PinRow,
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
  /** False only when the caller omitted `targets`; an explicit empty array wins. */
  readonly targetsProvided: boolean;
  readonly claim: MessageClaimInput | null;
  readonly attachments: readonly MessageAttachmentInput[];
  readonly contentHash: string;
}

interface IdempotentResult {
  readonly messageId?: string;
  readonly roomSeq?: string;
  readonly deliveryIds?: readonly string[];
}
export interface MeetingMembershipPort {
  ensureMeetingMembersInTransaction(
    tx: DbExecutor,
    input: { readonly roomId: string; readonly userIds: readonly string[]; readonly actorUserId: string },
  ): Promise<readonly string[]>;
}

export interface MessageServiceOptions {
  readonly attachments?: MessageAttachmentPort | null;
  /** 会议房间 @ 到主群成员时，负责在发送事务内补成员关系。 */
  readonly meetingMembers?: MeetingMembershipPort | null;
  /**
   * Post-commit notification for server-side consumers (for example the
   * Coordinator invoke bridge). It runs after the send transaction commits and
   * must never make a committed message look failed.
   */
  readonly onMessageCommitted?: ((result: SendMessageResult) => void) | null;
}

export class MessageService {  readonly #db: Db;
  readonly #attachments: MessageAttachmentPort | null;
  readonly #meetingMembers: MeetingMembershipPort | null;
  readonly #onMessageCommitted: ((result: SendMessageResult) => void) | null;

  constructor(db: Db, options: MessageServiceOptions = {}) {
    this.#db = db;
    this.#attachments = options.attachments ?? null;
    this.#meetingMembers = options.meetingMembers ?? null;
    this.#onMessageCommitted = options.onMessageCommitted ?? null;
  }
  async sendMessage(
    principal: NetworkPrincipal,
    roomIdInput: string,
    input: SendMessageInput,
  ): Promise<SendMessageResult> {
    const roomId = parseUuid(roomIdInput, 'roomId');
    const normalized = normalizeSend(input);
    if (normalized.attachments.length > 0) {
      const access = await loadRoomAccess(this.#db, principal, roomId);
      if (access.room.kind === 'meeting') {
        await loadMeetingWriteState(this.#db, roomId);
        throw new AppError('INVALID_ARGUMENT', '会议不支持附件');
      }
    }
    // ACD calls stay outside the transaction that allocates room_seq. The
    // immutable metadata is then inserted together with the message.
    const prepared =
      normalized.attachments.length === 0
        ? []
        : await prepareMessageAttachments(
            this.#attachments,
            principal,
            roomId,
            normalized.attachments,
          );

    const result = await this.#db.begin(async (tx) => {
      // Locking the room serializes room_seq allocation and makes the
      // client_message_id lookup race-free without a retry loop.
      const access = await loadRoomAccess(tx, principal, roomId, true);
      requireRepresentativeWriter(access);
      requireMembershipGeneration(access.membership, normalized.senderGeneration ?? undefined);
      const meeting = access.room.kind === 'meeting' ? await loadMeetingWriteState(tx, roomId) : null;
      if (access.room.kind === 'meeting' && normalized.attachments.length > 0) {
        throw new AppError('INVALID_ARGUMENT', '会议不支持附件');
      }
      // Group policy: when members may not post, only owner/admin can send.
      if (
        access.room.kind === 'group' &&
        access.membership.role === 'member' &&
        access.room.member_message_policy === 'owner_admin'
      ) {
        throw new AppError('FORBIDDEN', 'Only owners and admins can send in this group', {
          details: [{ field: 'memberMessage', reason: 'owner_admin' }],
        });
      }
      if (access.room.kind === 'direct') {
        const peer = directPeerUserId(
          access.room.direct_user_low,
          access.room.direct_user_high,
          principal.userId,
        );
        if (peer !== null) {
          await assertNotBlocked(
            tx,
            principal.userId,
            peer,
            'A participant blocked this conversation',
          );
        }
      }

      // V1 parity: `claim` attaches the reply to the delivery the Agent holds.
      // An explicit `replyToMessageId` still wins; the claim only supplies the
      // parent when the caller did not choose one.
      let replyToMessageId = normalized.replyToMessageId;
      let contentHash = normalized.contentHash;
      let claimFailure: AppError | null = null;
      if (normalized.claim !== null) {
        try {
          const claimParent = await resolveClaimParent(
            tx,
            principal,
            roomId,
            normalized.claim,
          );
          if (replyToMessageId === null) {
            replyToMessageId = claimParent;
            contentHash = hashSendContent({
              body: normalized.body,
              bodyFormat: normalized.bodyFormat,
              replyToMessageId,
              targets: normalized.targets,
              attachments: normalized.attachments,
            });
          }
        } catch (error) {
          // A lost response may be retried after the claim was completed. The
          // client_message_id replay below still returns the committed message;
          // only a fresh send fails on the stale claim.
          if (!(error instanceof AppError)) throw error;
          claimFailure = error;
        }
      }

      let rootId: string | null = null;
      let hop = 0;
      if (replyToMessageId !== null) {
        const replies = (await tx`
          select id, room_seq, tombstone, root_id, hop
          from messages
          where room_id = ${roomId} and id = ${replyToMessageId}
          limit 1
        `) as unknown as {
          id: string;
          room_seq: string | number | bigint;
          tombstone: boolean;
          root_id: string | null;
          hop: number;
        }[];
        const reply = replies[0];
        if (
          !reply ||
          reply.tombstone ||
          BigInt(reply.room_seq) < BigInt(access.membership.readable_from_seq)
        ) {
          throw new AppError('INVALID_ARGUMENT', 'Reply target is not visible in this room');
        }
        // V1 parity: an Agent reply continues the parent's thread; a human
        // reply keeps the reference but starts a new collaboration round.
        if (principal.kind === 'agent') {
          rootId = reply.root_id ?? reply.id;
          hop = reply.hop + 1;
        }
      }

      const existingForAuto =
        access.room.kind === 'group' &&
        principal.kind === 'agent' &&
        normalized.targetsProvided === false
          ? ((await tx`
              select room_seq from messages
              where room_id = ${roomId}
                and sender_user_id = ${principal.userId}
                and client_message_id = ${normalized.clientMessageId}
              limit 1
            `) as unknown as { room_seq: string | number | bigint }[])[0]
          : undefined;
      const autoMention =
        access.room.kind === 'group' &&
        principal.kind === 'agent' &&
        normalized.targetsProvided === false &&
        normalized.targets.length === 0 &&
        normalized.body.trim().length > 0
          ? await planAgentAutoMention(
              tx,
              roomId,
              principal.userId,
              String(access.membership.readable_from_seq),
              normalized.body,
              existingForAuto === undefined ? undefined : String(existingForAuto.room_seq),
            )
          : null;
      const sendBody = autoMention?.body ?? normalized.body;
      const autoTargets: readonly NormalizedTarget[] = autoMention === null ? [] : [
        { userId: autoMention.userId, mention: true, invoke: false },
      ];

      // V1 parity: a group message without explicit targets resolves `@Name`
      // in the body. The web composer sends an empty array when the human did
      // not pick anyone, so an empty human target list is treated as absent;
      // an Agent's explicit empty list still suppresses parsing and prevents
      // receipt text from dispatching someone.
      const shouldResolveTextTargets =
        autoMention === null &&
        (access.room.kind === 'group' || (access.room.kind === 'meeting' && principal.kind === 'human')) &&
        (normalized.targetsProvided === false ||
          (normalized.targets.length === 0 && principal.kind === 'human'));
      let targets: readonly NormalizedTarget[] = autoMention === null ? normalized.targets : autoTargets;
      let mentionAllExpanded = false;
      if (shouldResolveTextTargets) {
        const members = await loadMentionMembers(tx, roomId);
        const resolved = resolveGroupTextTargets(normalized.body, principal.userId, members);
        targets = resolved.targets;
        if (resolved.mentionAll) {
          if (
            access.membership.role === 'member' &&
            access.room.member_mention_all_policy === 'owner_admin'
          ) {
            throw new AppError('FORBIDDEN', '@所有人 requires owner or admin permission', {
              details: [{ field: 'memberMentionAll', reason: 'owner_admin' }],
            });
          }
          const explicitMentions = targets.filter((target) => target.mention).length;
          if (explicitMentions > NETWORK_LIMITS.mentionMax) {
            throw new AppError(
              'INVALID_ARGUMENT',
              `A message can mention at most ${NETWORK_LIMITS.mentionMax} members`,
            );
          }
          // V1 parity: @所有人 only reminds humans; it never dispatches Agents
          // and the expanded reminder set is not capped by the explicit limit.
          targets = mergeMentionAllTargets(targets, members, principal.userId);
          mentionAllExpanded = true;
        }
      }

      const targetIds = targets.map((target) => target.userId);
      if (access.room.kind === 'meeting' && targetIds.length > 0 && this.#meetingMembers !== null) {
        await this.#meetingMembers.ensureMeetingMembersInTransaction(tx, {
          roomId,
          userIds: targetIds,
          actorUserId: principal.userId,
        });
      }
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
      const targetKinds = await loadTargetKinds(tx, targetIds);
      for (const target of targets) {
        if (target.userId === principal.userId) {
          throw new AppError('INVALID_ARGUMENT', 'Cannot target the message sender');
        }
        const kind = targetKinds.get(target.userId);
        if (kind !== 'human' && kind !== 'agent') {
          throw new AppError('TARGET_INVALID', 'Some targets are not active users');
        }
        if (target.invoke && kind !== 'agent') {
          throw new AppError('INVALID_ARGUMENT', 'Only Agents can be invoked');
        }
      }
      const invokeCount = targets.filter((target) => target.invoke).length;
      if (invokeCount > NETWORK_LIMITS.invokeMax) {
        throw new AppError(
          'INVALID_ARGUMENT',
          `A message can invoke at most ${NETWORK_LIMITS.invokeMax} Agents`,
        );
      }
      const mentionCount = targets.filter((target) => target.mention).length;
      if (!mentionAllExpanded && mentionCount > NETWORK_LIMITS.mentionMax) {
        throw new AppError(
          'INVALID_ARGUMENT',
          `A message can mention at most ${NETWORK_LIMITS.mentionMax} members`,
        );
      }

      contentHash = hashSendContent({
        body: sendBody,
        bodyFormat: normalized.bodyFormat,
        replyToMessageId,
        targets,
        attachments: normalized.attachments,
      });
      const existing = (await tx`
        select id, room_seq, content_hash, reply_to_message_id from messages
        where room_id = ${roomId}
          and sender_user_id = ${principal.userId}
          and client_message_id = ${normalized.clientMessageId}
        limit 1
      `) as unknown as {
        id: string;
        room_seq: string | number | bigint;
        content_hash: string;
        reply_to_message_id: string | null;
      }[];
      if (existing[0]) {
        // When the original send attached a claim, its implicit parent is only
        // known from the stored row. Compare against that parent so a retry is
        // a replay even after the claim moved on.
        const replayHash =
          replyToMessageId === null && existing[0].reply_to_message_id !== null
            ? hashSendContent({
                body: sendBody,
                bodyFormat: normalized.bodyFormat,
                replyToMessageId: existing[0].reply_to_message_id,
                targets: autoMention === null ? normalized.targets : autoTargets,
                attachments: normalized.attachments,
              })
            : contentHash;
        if (existing[0].content_hash !== replayHash) {
          throw new AppError(
            'CONFLICT',
            'clientMessageId was already used with different content',
          );
        }
        return this.#replay(
          tx,
          existing[0].id,
          true,
          principal.userId,
          access.membership.readable_from_seq,
        );
      }

      if (claimFailure !== null) throw claimFailure;

      // V1 parity: depth and root budgets only gate *new dispatch*. A plain
      // message, a file card or a reply without invoke still records hop.
      if (invokeCount > 0) {
        if (hop > NETWORK_LIMITS.cooperationDepthMax) {
          throw new AppError(
            'CONFLICT',
            'The collaboration depth or root delivery budget is exhausted',
            { details: [{ field: 'replyToMessageId', reason: 'depth_exceeded' }] },
          );
        }
        if (rootId !== null) {
          const rootDeliveries = (await tx`
            select count(*)::int as count
            from deliveries d
            join messages m on m.id = d.source_message_id
            where coalesce(m.root_id, m.id) = ${rootId}
          `) as unknown as { count: number }[];
          if (
            (rootDeliveries[0]?.count ?? 0) + invokeCount >
            NETWORK_LIMITS.rootDeliveryMax
          ) {
            throw new AppError(
              'CONFLICT',
              'The collaboration depth or root delivery budget is exhausted',
              { details: [{ field: 'invoke', reason: 'root_budget_exceeded' }] },
            );
          }
        }
      }

      let requestHash: string | null = null;
      if (normalized.requestId !== null) {
        requestHash = hashJson({
          operation: 'network.send_message',
          roomId,
          clientMessageId: normalized.clientMessageId,
          contentHash,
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
          return this.#replay(
            tx,
            row.result.messageId,
            true,
            principal.userId,
            access.membership.readable_from_seq,
          );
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
          content_hash, body, body_format, reply_to_message_id, root_id, hop
        ) values (
          ${messageId}, ${roomId}, ${principal.userId}, ${String(roomSeq)},
          ${normalized.clientMessageId}, ${contentHash}, ${sendBody},
          ${normalized.bodyFormat}, ${replyToMessageId}, ${rootId}, ${hop}
        )
      `;

      if (prepared.length > 0) {
        if (this.#attachments === null) {
          throw new AppError('UNAVAILABLE', 'Attachment support is not configured');
        }
        // The ledger claim and the message share one transaction. A sweep that
        // already leased the version makes this throw before any ref is added.
        await this.#attachments.claimMessageAttachments(tx, roomId, messageId, prepared);
      }

      for (const target of targets) {
        await tx`
          insert into message_targets (message_id, user_id, mention, invoke)
          values (${messageId}, ${target.userId}, ${target.mention}, ${target.invoke})
        `;
      }

      const attachmentRefIds = await insertMessageAttachments(tx, messageId, prepared);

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
          replyToMessageId,
          mentionUserIds: targets
            .filter((target) => target.mention)
            .map((target) => target.userId),
          invokeUserIds: targets
            .filter((target) => target.invoke)
            .map((target) => target.userId),
          attachmentFileRefIds: attachmentRefIds,
          ...(meeting === null ? {} : { meetingId: meeting.meetingId }),
        },
      });

      const deliveryIds: string[] = [];
      // V1 parity: a human mention is a personal reminder, not work. It writes
      // an inbox event so the human can be woken, but never a delivery and
      // never a pending_count change.
      for (const target of targets) {
        if (!target.mention) continue;
        if (targetKinds.get(target.userId) !== 'human') continue;
        await appendEvent(tx, {
          streamKey: inboxStreamKey(target.userId),
          type: 'mention.reminder',
          actorUserId: principal.userId,
          onBehalfOfUserId: principal.representative?.requestingUserId ?? null,
          entityType: 'message',
          entityId: messageId,
          payload: {
            messageId,
            roomId,
            roomSeq: String(roomSeq),
            senderUserId: principal.userId,
            recipientUserId: target.userId,
          },
        });
      }

      for (const target of targets.filter((item) => item.invoke)) {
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
            ...(meeting === null ? {} : { meetingId: meeting.meetingId, parentRoomId: meeting.parentRoomId }),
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

      return this.#replay(
        tx,
        messageId,
        false,
        principal.userId,
        access.membership.readable_from_seq,
      );
    });

    this.#notifyCommitted(result);
    return result;
  }

  async sendMeetingSummaryMessage(
    principal: NetworkPrincipal,
    roomIdInput: string,
    input: { readonly meetingId: string; readonly clientMessageId: string; readonly body: string },
  ): Promise<SendMessageResult> {
    const roomId = parseUuid(roomIdInput, 'roomId');
    const meetingId = parseUuid(input.meetingId, 'meetingId');
    const normalized = normalizeSend({ clientMessageId: input.clientMessageId, body: input.body, bodyFormat: 'text', targets: [] });
    const result = await this.#db.begin(async (tx) => {
      const access = await loadRoomAccess(tx, principal, roomId, true);
      const meetings = (await tx`
        select id from meetings where id = ${meetingId} and parent_room_id = ${roomId}
          and created_by_user_id = ${principal.userId} and status = 'archived' and summary_status = 'ready'
      `) as unknown as { id: string }[];
      if (principal.kind !== 'human' || principal.representative !== undefined || access.room.kind !== 'group' || !meetings[0]) {
        throw new AppError('FORBIDDEN', '只有会议创建者可以发送已就绪的会议纪要通知');
      }
      const existing = (await tx`select id from messages where meeting_id = ${meetingId}`) as unknown as { id: string }[];
      if (existing[0]) return this.#replay(tx, existing[0].id, true, principal.userId, access.membership.readable_from_seq);
      const messageId = crypto.randomUUID();
      const sequences = (await tx`
        update rooms set head_seq = head_seq + 1, last_message_seq = head_seq + 1,
          last_message_at = clock_timestamp(), updated_at = clock_timestamp()
        where id = ${roomId} returning head_seq
      `) as unknown as { head_seq: string }[];
      const roomSeq = sequences[0]?.head_seq;
      if (roomSeq === undefined) throw new Error('room sequence allocation failed');
      await tx`
        insert into messages (id, room_id, sender_user_id, room_seq, client_message_id,
          content_hash, body, body_format, system_kind, meeting_id)
        values (${messageId}, ${roomId}, ${principal.userId}, ${String(roomSeq)},
          ${normalized.clientMessageId}, ${normalized.contentHash}, ${normalized.body}, 'text', 'meeting_summary', ${meetingId})
      `;
      await appendEvent(tx, {
        streamKey: roomStreamKey(roomId), type: 'room.message.created', actorUserId: principal.userId,
        entityType: 'message', entityId: messageId,
        payload: { messageId, roomId, roomSeq: String(roomSeq), senderUserId: principal.userId,
          systemKind: 'meeting_summary', meetingId, mentionUserIds: [], invokeUserIds: [], attachmentFileRefIds: [] },
      });
      return this.#replay(tx, messageId, false, principal.userId, access.membership.readable_from_seq);
    });
    this.#notifyCommitted(result);
    return result;
  }

  /** 最终回复与 delivery 终态共享事务，且绝不隐式派发新工作。 */
  async insertFinalReplyInTransaction(
    tx: DbExecutor,
    principal: NetworkPrincipal,
    input: {
      readonly roomId: string;
      readonly sourceMessageId: string;
      readonly body: string;
      readonly clientMessageId: string;
    },
  ): Promise<MessageView> {
    const roomId = parseUuid(input.roomId, 'roomId');
    const sourceMessageId = parseUuid(input.sourceMessageId, 'sourceMessageId');
    const clientMessageId = requiredString(
      input.clientMessageId,
      'clientMessageId',
      NETWORK_LIMITS.clientMessageIdMax,
    );
    const body = optionalString(input.body, 'finalBody', NETWORK_LIMITS.messageBodyMax);
    if (body === null || body.trim().length === 0) {
      throw new AppError('INVALID_ARGUMENT', 'final_body cannot be empty');
    }

    const access = await loadRoomAccess(tx, principal, roomId, true);
    requireRepresentativeWriter(access);
    const meeting = access.room.kind === 'meeting' ? await loadMeetingWriteState(tx, roomId) : null;
    const replies = (await tx`
      select id, room_seq, tombstone, root_id, hop
      from messages
      where room_id = ${roomId} and id = ${sourceMessageId}
      limit 1
    `) as unknown as {
      id: string;
      room_seq: string | number | bigint;
      tombstone: boolean;
      root_id: string | null;
      hop: number;
    }[];
    const parent = replies[0];
    if (
      !parent ||
      parent.tombstone ||
      BigInt(parent.room_seq) < BigInt(access.membership.readable_from_seq)
    ) {
      throw new AppError('INVALID_ARGUMENT', 'Reply target is not visible in this room');
    }
    const rootId = principal.kind === 'agent' ? parent.root_id ?? parent.id : null;
    const hop = principal.kind === 'agent' ? parent.hop + 1 : 0;
    const contentHash = hashSendContent({
      body,
      bodyFormat: 'markdown',
      replyToMessageId: sourceMessageId,
      targets: [],
      attachments: [],
    });

    const existing = (await tx`
      select id, content_hash from messages
      where room_id = ${roomId}
        and sender_user_id = ${principal.userId}
        and client_message_id = ${clientMessageId}
      limit 1
    `) as unknown as { id: string; content_hash: string }[];
    if (existing[0] !== undefined) {
      if (existing[0].content_hash !== contentHash) {
        throw new AppError(
          'CONFLICT',
          'clientMessageId was already used with different content',
        );
      }
      return this.#messageViewById(
        tx,
        existing[0].id,
        principal.userId,
        access.membership.readable_from_seq,
      );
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
        content_hash, body, body_format, reply_to_message_id, root_id, hop
      ) values (
        ${messageId}, ${roomId}, ${principal.userId}, ${String(roomSeq)},
        ${clientMessageId}, ${contentHash}, ${body},
        'markdown', ${sourceMessageId}, ${rootId}, ${hop}
      )
    `;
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
        replyToMessageId: sourceMessageId,
        mentionUserIds: [],
        invokeUserIds: [],
        attachmentFileRefIds: [],
        finalDelivery: true,
        ...(meeting === null ? {} : { meetingId: meeting.meetingId }),
      },
    });

    return this.#messageViewById(
      tx,
      messageId,
      principal.userId,
      access.membership.readable_from_seq,
    );
  }

  /**
   * The commit already happened. A listener error must never roll back or mask
   * the message that the caller just persisted.
   */
  #notifyCommitted(result: SendMessageResult): void {
    if (this.#onMessageCommitted === null) return;
    try {
      this.#onMessageCommitted(result);
    } catch {
      // Post-commit observers own their error reporting.
    }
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
          select
            m.*, u.display_name as sender_display_name, u.kind as sender_kind,
            exists (
              select 1 from room_pins p
              where p.room_id = m.room_id and p.message_id = m.id
            ) as pinned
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
          messages: await loadMessageViews(
            tx,
            page,
            principal.userId,
            readableFrom,
          ),
          nextCursor: page.length > 0 ? seqString(page[page.length - 1]?.room_seq) : null,
          hasMore,
          ...base,
        };
      }

      const upper =
        input.beforeSeq === undefined ? head + 1n : parseSeq(input.beforeSeq, 'beforeSeq');
      const rows = (await tx`
        select
          m.*, u.display_name as sender_display_name, u.kind as sender_kind,
          exists (
            select 1 from room_pins p
            where p.room_id = m.room_id and p.message_id = m.id
          ) as pinned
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
        messages: await loadMessageViews(
          tx,
          page,
          principal.userId,
          readableFrom,
        ),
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
        select
          m.*, u.display_name as sender_display_name, u.kind as sender_kind,
          exists (
            select 1 from room_pins p
            where p.room_id = m.room_id and p.message_id = m.id
          ) as pinned
        from messages m
        join users u on u.id = m.sender_user_id
        where m.room_id = ${roomId}
          and m.id = ${messageId}
          and m.room_seq >= ${BigInt(access.membership.readable_from_seq).toString()}
        limit 1
      `) as unknown as MessageRow[];
      const row = rows[0];
      if (!row) throw new AppError('NOT_FOUND', 'Message not found');
      const views = await loadMessageViews(
        tx,
        [row],
        principal.userId,
        access.membership.readable_from_seq,
      );
      const view = views[0];
      if (!view) throw new AppError('NOT_FOUND', 'Message not found');
      return view;
    });
  }

  /**
   * Answers "did this send commit?" for one sender/room/clientMessageId. The
   * query never creates a message; a missing row means the send was not
   * committed (the caller may retry the exact same identity).
   */
  async getSendStatus(
    principal: NetworkPrincipal,
    roomIdInput: string,
    clientMessageIdInput: string,
  ): Promise<MessageSendStatus> {
    const roomId = parseUuid(roomIdInput, 'roomId');
    const clientMessageId = requiredString(
      clientMessageIdInput,
      'clientMessageId',
      NETWORK_LIMITS.clientMessageIdMax,
    );
    return this.#db.begin(async (tx) => {
      const access = await loadRoomAccess(tx, principal, roomId);
      const rows = (await tx`
        select id from messages
        where room_id = ${roomId}
          and sender_user_id = ${principal.userId}
          and client_message_id = ${clientMessageId}
        limit 1
      `) as unknown as { id: string }[];
      const messageId = rows[0]?.id;
      if (messageId === undefined) return { status: 'not_found' } as const;
      return {
        status: 'sent',
        // The sender is reconciling their own commit. Do not hide it behind a
        // later readable-window change (rejoin / from_join policy); otherwise
        // a lost response would become an unrecoverable 500.
        result: await this.#replay(tx, messageId, true, principal.userId, null),
      } as const;
    });
  }

  async markRead(
    principal: NetworkPrincipal,
    roomIdInput: string,
    input: MarkReadInput,
  ): Promise<MarkReadResult> {
    const roomId = parseUuid(roomIdInput, 'roomId');
    const requested = parseSeq(input.lastReadSeq, 'lastReadSeq');

    return this.#db.begin(async (tx) => {
      const access = await loadRoomAccess(tx, principal, roomId);
      // V1 parity: clamp the watermark into the member's readable window and
      // the room head instead of rejecting an out-of-range client value. The
      // persisted position never moves backwards (greatest below).
      const head = BigInt(access.room.head_seq);
      const readableFrom = BigInt(access.membership.readable_from_seq);
      const capped = requested < head ? requested : head;
      const target = readableFrom > capped ? readableFrom : capped;
      const rows = (await tx`
        insert into read_positions (user_id, room_id, last_read_seq)
        values (${principal.userId}, ${roomId}, ${target.toString()})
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

  async pinMessage(
    principal: NetworkPrincipal,
    messageIdInput: string,
  ): Promise<RoomPinResult> {
    const messageId = parseUuid(messageIdInput, 'messageId');
    return this.#db.begin(async (tx) => {
      const header = await this.#messageHeader(tx, messageId);
      if (!header) throw new AppError('NOT_FOUND', 'Message not found');
      const access = await loadRoomAccess(tx, principal, header.room_id, true);
      requireRepresentativeWriter(access);
      this.#requirePinPermission(access);
      this.#requireReadableMessage(access, header);
      const message = await this.#lockMessage(tx, messageId);
      if (!message) throw new AppError('NOT_FOUND', 'Message not found');
      if (message.tombstone) {
        throw new AppError('CONFLICT', 'Recalled messages cannot be pinned');
      }

      const existing = (await tx`
        select 1 from room_pins
        where room_id = ${message.room_id} and message_id = ${messageId}
        limit 1
      `) as unknown as { '?column?': number }[];
      if (existing.length === 0) {
        const counts = (await tx`
          select count(*)::int as count from room_pins where room_id = ${message.room_id}
        `) as unknown as { count: number }[];
        if ((counts[0]?.count ?? 0) >= NETWORK_LIMITS.roomPinsMax) {
          throw new AppError(
            'LIMIT',
            `A room can pin at most ${NETWORK_LIMITS.roomPinsMax} messages`,
          );
        }
        const inserted = (await tx`
          insert into room_pins (room_id, message_id, pinned_by)
          values (${message.room_id}, ${messageId}, ${principal.userId})
          on conflict (room_id, message_id) do nothing
          returning message_id
        `) as unknown as { message_id: string }[];
        if (inserted.length > 0) {
          await appendEvent(tx, {
            streamKey: roomStreamKey(message.room_id),
            type: 'room.message.pinned',
            actorUserId: principal.userId,
            onBehalfOfUserId: principal.representative?.requestingUserId ?? null,
            entityType: 'message',
            entityId: messageId,
            payload: {
              roomId: message.room_id,
              messageId,
              messageSeq: seqString(message.room_seq),
            },
          });
        }
      }

      return {
        pin: await this.#pinView(
          tx,
          message.room_id,
          messageId,
          principal.userId,
          access.membership.readable_from_seq,
        ),
        replayed: existing.length > 0,
      };
    });
  }

  async unpinMessage(
    principal: NetworkPrincipal,
    messageIdInput: string,
  ): Promise<UnpinMessageResult> {
    const messageId = parseUuid(messageIdInput, 'messageId');
    return this.#db.begin(async (tx) => {
      const header = await this.#messageHeader(tx, messageId);
      if (!header) throw new AppError('NOT_FOUND', 'Message not found');
      const access = await loadRoomAccess(tx, principal, header.room_id, true);
      requireRepresentativeWriter(access);
      this.#requirePinPermission(access);
      this.#requireReadableMessage(access, header);
      const deleted = (await tx`
        delete from room_pins
        where room_id = ${header.room_id} and message_id = ${messageId}
        returning message_id
      `) as unknown as { message_id: string }[];
      if (deleted.length > 0) {
        await appendEvent(tx, {
          streamKey: roomStreamKey(header.room_id),
          type: 'room.message.unpinned',
          actorUserId: principal.userId,
          onBehalfOfUserId: principal.representative?.requestingUserId ?? null,
          entityType: 'message',
          entityId: messageId,
          payload: {
            roomId: header.room_id,
            messageId,
            messageSeq: seqString(header.room_seq),
          },
        });
      }
      return { roomId: header.room_id, messageId, unpinned: deleted.length > 0 };
    });
  }

  async listPins(
    principal: NetworkPrincipal,
    roomIdInput: string,
  ): Promise<readonly RoomPinView[]> {
    const roomId = parseUuid(roomIdInput, 'roomId');
    return this.#db.begin(async (tx) => {
      const access = await loadRoomAccess(tx, principal, roomId);
      const rows = (await tx`
        select
          p.message_id, p.pinned_by, p.created_at as pinned_at,
          u.display_name as pinned_by_display_name,
          m.*, sender.display_name as sender_display_name,
          sender.kind as sender_kind, true as pinned
        from room_pins p
        join messages m on m.id = p.message_id and m.room_id = p.room_id
        join users sender on sender.id = m.sender_user_id
        join users u on u.id = p.pinned_by
        where p.room_id = ${roomId}
          and m.room_seq >= ${BigInt(access.membership.readable_from_seq).toString()}
          and m.tombstone = false
        order by p.created_at desc, p.message_id desc
        limit ${NETWORK_LIMITS.roomPinsMax}
      `) as unknown as PinRow[];
      const messages = await loadMessageViews(
        tx,
        rows,
        principal.userId,
        access.membership.readable_from_seq,
      );
      return rows.map((row, index) => {
        const message = messages[index];
        if (!message) throw new Error('pin message view missing');
        return pinView(row, message);
      });
    });
  }

  async recallMessage(
    principal: NetworkPrincipal,
    messageIdInput: string,
    input: RecallMessageInput = {},
  ): Promise<MessageView> {
    const messageId = parseUuid(messageIdInput, 'messageId');
    const reason = optionalString(input.reason, 'reason', NETWORK_LIMITS.recallReasonMax);

    return this.#db.begin(async (tx) => {
      const header = await this.#messageHeader(tx, messageId);
      if (!header) throw new AppError('NOT_FOUND', 'Message not found');
      const access = await loadRoomAccess(tx, principal, header.room_id, true);
      requireRepresentativeWriter(access);
      this.#requireReadableMessage(access, header);
      const message = await this.#lockMessage(tx, messageId);
      if (!message) throw new AppError('NOT_FOUND', 'Message not found');
      if (access.room.kind === 'meeting') await loadMeetingWriteState(tx, header.room_id);

      if (message.tombstone) {
        return this.#messageViewById(
        tx,
        messageId,
        principal.userId,
        access.membership.readable_from_seq,
      );
      }

      const isAuthor = message.sender_user_id === principal.userId;
      // V1 parity: owner moderation, not admin. Admin keeps only the author
      // path (within the recall window) unless ownership is transferred.
      const isModerator = access.room.kind === 'group' && access.membership.role === 'owner';
      if (!isAuthor && !isModerator) {
        throw new AppError('FORBIDDEN', 'Only the author or the room owner can recall');
      }
      if (isAuthor && !isModerator) {
        const within = (await tx`
          select (clock_timestamp() - ${message.created_at}::timestamptz)
            <= make_interval(secs => ${NETWORK_LIMITS.recallWindowSeconds}) as within
        `) as unknown as { within: boolean }[];
        if (within[0]?.within !== true) {
          throw new AppError('FORBIDDEN', 'The recall window has expired');
        }
      }

      await tx`
        update messages
        set body = '', tombstone = true,
            recalled_at = clock_timestamp(), recalled_by = ${principal.userId}
        where id = ${messageId} and room_id = ${message.room_id}
      `;
      const unpinned = (await tx`
        delete from room_pins
        where room_id = ${message.room_id} and message_id = ${messageId}
        returning message_id
      `) as unknown as { message_id: string }[];
      const cancelledDeliveryIds = await this.#cancelMessageDeliveries(
        tx,
        principal,
        message,
      );

      await appendEvent(tx, {
        streamKey: roomStreamKey(message.room_id),
        type: 'message.recalled',
        actorUserId: principal.userId,
        onBehalfOfUserId: principal.representative?.requestingUserId ?? null,
        entityType: 'message',
        entityId: messageId,
        payload: {
          roomId: message.room_id,
          messageId,
          messageSeq: seqString(message.room_seq),
          senderUserId: message.sender_user_id,
          recalledByUserId: principal.userId,
          scope: isModerator && !isAuthor ? 'moderator' : 'author',
          reason,
          unpinned: unpinned.length > 0,
          cancelledDeliveryIds,
        },
      });
      return this.#messageViewById(
        tx,
        messageId,
        principal.userId,
        access.membership.readable_from_seq,
      );
    });
  }

  #requirePinPermission(access: Awaited<ReturnType<typeof loadRoomAccess>>): void {
    // V1 parity: pins are a group-owner tool. Admin does not inherit it and
    // direct rooms have no pin concept at all.
    if (access.room.kind !== 'group') {
      throw new AppError('INVALID_ARGUMENT', 'Direct rooms do not support pins');
    }
    requireRoomRole(access.membership, ['owner']);
  }

  #requireReadableMessage(
    access: Awaited<ReturnType<typeof loadRoomAccess>>,
    message: { readonly room_seq: string | number | bigint },
  ): void {
    if (BigInt(message.room_seq) < BigInt(access.membership.readable_from_seq)) {
      throw new AppError('NOT_FOUND', 'Message not found');
    }
  }

  async #messageHeader(
    tx: DbExecutor,
    messageId: string,
  ): Promise<{
    id: string;
    room_id: string;
    sender_user_id: string;
    room_seq: string | number | bigint;
    tombstone: boolean;
    created_at: Date | string;
  } | null> {
    const rows = (await tx`
      select id, room_id, sender_user_id, room_seq, tombstone, created_at
      from messages where id = ${messageId}
      limit 1
    `) as unknown as {
      id: string;
      room_id: string;
      sender_user_id: string;
      room_seq: string | number | bigint;
      tombstone: boolean;
      created_at: Date | string;
    }[];
    return rows[0] ?? null;
  }

  async #lockMessage(
    tx: DbExecutor,
    messageId: string,
  ): Promise<{
    id: string;
    room_id: string;
    sender_user_id: string;
    room_seq: string | number | bigint;
    tombstone: boolean;
    created_at: Date | string;
  } | null> {
    const rows = (await tx`
      select id, room_id, sender_user_id, room_seq, tombstone, created_at
      from messages where id = ${messageId}
      for update
    `) as unknown as {
      id: string;
      room_id: string;
      sender_user_id: string;
      room_seq: string | number | bigint;
      tombstone: boolean;
      created_at: Date | string;
    }[];
    return rows[0] ?? null;
  }

  async #cancelMessageDeliveries(
    tx: DbExecutor,
    principal: NetworkPrincipal,
    message: { readonly id: string; readonly room_id: string },
  ): Promise<string[]> {
    const open = (await tx`
      select id, recipient_user_id, status, attempt from deliveries
      where source_message_id = ${message.id}
        and status in ('pending', 'claimed')
      for update
    `) as unknown as {
      id: string;
      recipient_user_id: string;
      status: 'pending' | 'claimed';
      attempt: number;
    }[];
    for (const delivery of open) {
      await tx`
        update deliveries
        set status = 'cancelled',
            cancelled_at = clock_timestamp(),
            updated_at = clock_timestamp(),
            last_error = 'message_recalled'
        where id = ${delivery.id}
      `;
      if (delivery.status === 'pending') {
        await adjustInboxPendingCount(tx, delivery.recipient_user_id, -1);
      } else if (delivery.attempt > 0) {
        await tx`
          update delivery_attempts
          set outcome = 'cancelled',
              finished_at = clock_timestamp(),
              report = 'message_recalled'
          where delivery_id = ${delivery.id}
            and attempt = ${delivery.attempt}
            and outcome is null
        `;
      }
      await appendDeliveryStateEvent(tx, {
        actorUserId: principal.userId,
        deliveryId: delivery.id,
        recipientUserId: delivery.recipient_user_id,
        roomId: message.room_id,
        messageId: message.id,
        eventType: 'cancelled',
        status: 'cancelled',
        previousStatus: delivery.status,
        attempt: delivery.status === 'claimed' ? delivery.attempt : null,
        reason: 'message_recalled',
      });
    }
    return open.map((delivery) => delivery.id);
  }

  async #messageViewById(
    tx: DbExecutor,
    messageId: string,
    viewerUserId: string,
    readableFromSeq: string | number | bigint | null,
  ): Promise<MessageView> {
    const rows = (await tx`
      select
        m.*, u.display_name as sender_display_name, u.kind as sender_kind,
        exists (
          select 1 from room_pins p
          where p.room_id = m.room_id and p.message_id = m.id
        ) as pinned
      from messages m
      join users u on u.id = m.sender_user_id
      where m.id = ${messageId}
      limit 1
    `) as unknown as MessageRow[];
    const row = rows[0];
    if (!row) throw new AppError('NOT_FOUND', 'Message not found');
    const views = await loadMessageViews(tx, [row], viewerUserId, readableFromSeq);
    const view = views[0];
    if (!view) throw new AppError('NOT_FOUND', 'Message not found');
    return view;
  }

  async #pinView(
    tx: DbExecutor,
    roomId: string,
    messageId: string,
    viewerUserId: string,
    readableFromSeq: string | number | bigint,
  ): Promise<RoomPinView> {
    const rows = (await tx`
      select
        p.message_id, p.pinned_by, p.created_at as pinned_at,
        u.display_name as pinned_by_display_name,
        m.*, sender.display_name as sender_display_name,
        sender.kind as sender_kind, true as pinned
      from room_pins p
      join messages m on m.id = p.message_id and m.room_id = p.room_id
      join users sender on sender.id = m.sender_user_id
      join users u on u.id = p.pinned_by
      where p.room_id = ${roomId} and p.message_id = ${messageId}
      limit 1
    `) as unknown as PinRow[];
    const row = rows[0];
    if (!row) throw new AppError('NOT_FOUND', 'Pinned message not found');
    const views = await loadMessageViews(tx, [row], viewerUserId, readableFromSeq);
    const message = views[0];
    if (!message) throw new Error('pin message view missing');
    return pinView(row, message);
  }

  async #replay(
    tx: DbExecutor,
    messageId: string,
    replayed: boolean,
    viewerUserId: string,
    readableFromSeq: string | number | bigint | null,
  ): Promise<SendMessageResult> {
    const rows = (await tx`
      select
        m.*, u.display_name as sender_display_name, u.kind as sender_kind,
        exists (
          select 1 from room_pins p
          where p.room_id = m.room_id and p.message_id = m.id
        ) as pinned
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
    const views = await loadMessageViews(tx, [row], viewerUserId, readableFromSeq);
    const message = views[0];
    if (!message) throw new Error('message view missing');

    return {
      message,
      deliveries: deliveries.map(deliveryView),
      replayed,
    };
  }
}

async function planAgentAutoMention(
  tx: DbExecutor,
  roomId: string,
  senderUserId: string,
  readableFromSeq: string,
  body: string,
  beforeSeq?: string,
): Promise<{ readonly userId: string; readonly body: string } | null> {
  const rows = (await tx`
    select m.sender_user_id, m.room_seq
    from messages m
    where m.room_id = ${roomId}
      and m.room_seq >= ${readableFromSeq}
      and (${beforeSeq ?? null}::bigint is null or m.room_seq < ${beforeSeq ?? null}::bigint)
      and m.tombstone = false
    order by m.room_seq desc
    limit 20
  `) as unknown as { sender_user_id: string; room_seq: string | number | bigint }[];
  const members = await loadMentionMembers(tx, roomId);
  let candidate: MentionMember | undefined;
  for (const row of rows) {
    if (row.sender_user_id === senderUserId) continue;
    const activeMember = members.find((member) => member.userId === row.sender_user_id);
    if (activeMember === undefined) continue;
    candidate = activeMember;
    break;
  }
  if (candidate === undefined || members.filter((member) => member.displayName === candidate.displayName).length !== 1) {
    return null;
  }
  const tokenExists = hasIndependentMention(body, candidate.displayName);
  const nextBody = tokenExists ? body : `${body}\n@${candidate.displayName}`;
  if (Buffer.byteLength(nextBody, 'utf8') > NETWORK_LIMITS.messageBodyMax) return null;
  return { userId: candidate.userId, body: nextBody };
}

function hasIndependentMention(body: string, name: string): boolean {
  const token = `@${name}`;
  let from = 0;
  while (from <= body.length - token.length) {
    const at = body.indexOf(token, from);
    if (at < 0) return false;
    const end = at + token.length;
    if (mentionStartsAt(body, at) && mentionEndsAt(body, end)) return true;
    from = at + 1;
  }
  return false;
}

async function loadMentionMembers(
  tx: DbExecutor,
  roomId: string,
): Promise<readonly MentionMember[]> {
  const rows = (await tx`
    select rm.user_id, u.display_name, u.kind
    from room_memberships rm
    join users u on u.id = rm.user_id
    where rm.room_id = ${roomId}
      and rm.left_at is null
      and u.status = 'active'
  `) as unknown as {
    user_id: string;
    display_name: string;
    kind: 'human' | 'agent';
  }[];
  return rows.map((row) => ({
    userId: row.user_id,
    displayName: row.display_name,
    kind: row.kind,
  }));
}

/**
 * `@所有人` adds mention-only targets for every other human member. Existing
 * targets keep their flags, so an explicitly invoked Agent still gets a
 * delivery while humans only receive a reminder.
 */
function mergeMentionAllTargets(
  targets: readonly NormalizedTarget[],
  members: readonly MentionMember[],
  senderUserId: string,
): NormalizedTarget[] {
  const merged = new Map(targets.map((target) => [target.userId, target]));
  for (const member of members) {
    if (member.kind !== 'human' || member.userId === senderUserId) continue;
    const existing = merged.get(member.userId);
    merged.set(member.userId, {
      userId: member.userId,
      mention: true,
      invoke: existing?.invoke ?? false,
    });
  }
  return [...merged.values()];
}

async function loadTargetKinds(
  tx: DbExecutor,
  userIds: readonly string[],
): Promise<Map<string, 'human' | 'agent'>> {
  if (userIds.length === 0) return new Map();
  const rows = (await tx`
    select id, kind from users
    where id = any(${userIds}::uuid[]) and status = 'active'
  `) as unknown as { id: string; kind: 'human' | 'agent' }[];
  return new Map(rows.map((row) => [row.id, row.kind]));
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
  const claim = normalizeClaim(input.claim);
  const attachments = normalizeAttachments(input.attachments);
  const contentHash = hashSendContent({
    body,
    bodyFormat,
    replyToMessageId,
    targets,
    attachments,
  });

  return {
    requestId: requestIdRaw,
    clientMessageId,
    senderGeneration,
    body,
    bodyFormat,
    replyToMessageId,
    targets,
    targetsProvided: input.targets !== undefined,
    claim,
    attachments,
    contentHash,
  };
}

/**
 * Canonical send payload. `claim` is resolved to a parent message before the
 * hash is compared, so a retried claim reply replays instead of conflicting.
 * Text-only sends keep the historical shape for pre-upgrade retries.
 */
function hashSendContent(input: {
  readonly body: string;
  readonly bodyFormat: MessageBodyFormat;
  readonly replyToMessageId: string | null;
  readonly targets: readonly NormalizedTarget[];
  readonly attachments: readonly MessageAttachmentInput[];
}): string {
  return hashJson({
    body: input.body,
    bodyFormat: input.bodyFormat,
    replyToMessageId: input.replyToMessageId,
    targets: input.targets,
    ...(input.attachments.length === 0 ? {} : { attachments: input.attachments }),
  });
}

function normalizeClaim(value: MessageClaimInput | null | undefined): MessageClaimInput | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new AppError('INVALID_ARGUMENT', 'claim must be an object');
  }
  if (!Number.isInteger(value.attempt) || value.attempt < 1) {
    throw new AppError('INVALID_ARGUMENT', 'claim.attempt must be a positive integer');
  }
  return {
    deliveryId: parseUuid(value.deliveryId, 'claim.deliveryId'),
    attempt: value.attempt,
    claimId: parseUuid(value.claimId, 'claim.claimId'),
  };
}

/**
 * V1 `resolveRootLink` claim branch: the delivery must belong to the caller,
 * still be claimed under the same attempt, and live in the target room. The
 * check reads without locking so attaching a reply cannot deadlock with a
 * concurrent finish; a superseded claim simply loses the attach race.
 */
async function resolveClaimParent(
  tx: DbExecutor,
  principal: NetworkPrincipal,
  roomId: string,
  claim: MessageClaimInput,
): Promise<string> {
  const rows = (await tx`
    select id, recipient_user_id, room_id, source_message_id, status, attempt, claim_id
    from deliveries
    where id = ${claim.deliveryId}
    limit 1
  `) as unknown as {
    id: string;
    recipient_user_id: string;
    room_id: string | null;
    source_message_id: string | null;
    status: string;
    attempt: number;
    claim_id: string | null;
  }[];
  const delivery = rows[0];
  if (!delivery || delivery.recipient_user_id !== principal.userId) {
    throw new AppError('STALE_ATTEMPT', 'The claim does not belong to the current identity', {
      details: [{ field: 'claim', reason: 'delivery_owner_mismatch' }],
    });
  }
  if (delivery.status !== 'claimed') {
    throw new AppError('CLAIM_CONFLICT', 'The delivery is not claimed', {
      details: [{ field: 'claim', reason: `delivery_${delivery.status}` }],
    });
  }
  if (delivery.attempt !== claim.attempt || delivery.claim_id !== claim.claimId) {
    throw new AppError('STALE_ATTEMPT', 'The attempt or claim id was superseded', {
      details: [{ field: 'claim', reason: 'attempt_mismatch' }],
    });
  }
  if (delivery.room_id !== roomId) {
    throw new AppError('INVALID_ARGUMENT', 'The reply must happen in the delivery room', {
      details: [{ field: 'claim', reason: 'room_mismatch' }],
    });
  }
  if (delivery.source_message_id === null) {
    throw new AppError('INVALID_ARGUMENT', 'The delivery has no source message', {
      details: [{ field: 'claim', reason: 'no_source_message' }],
    });
  }
  return delivery.source_message_id;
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

function pinView(row: PinRow, message: MessageView): RoomPinView {
  return {
    roomId: row.room_id,
    messageId: row.message_id,
    pinnedByUserId: row.pinned_by,
    pinnedByDisplayName: row.pinned_by_display_name,
    createdAt: requiredDateString(row.pinned_at),
    message,
  };
}
