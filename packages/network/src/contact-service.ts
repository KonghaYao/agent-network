import { AppError } from '@webots/contracts';
import type { Db, DbExecutor } from '@webots/db';
import type {
  BlockUserInput,
  BlockView,
  ContactRequestResult,
  ContactRequestStatus,
  ContactRequestView,
  ContactView,
  ListContactRequestsInput,
  NetworkPrincipal,
  ReportUserInput,
  ReportView,
  SendContactRequestInput,
} from './contracts.ts';
import { ensureActiveOrganizationUsers } from './access.ts';
import { appendEvent, inboxStreamKey } from './events.ts';
import { NETWORK_LIMITS } from './limits.ts';
import {
  assertNotBlocked,
  assertPersonalPrincipal,
} from './social.ts';
import {
  normalizePageLimit,
  optionalString,
  parseUuid,
  requiredDateString,
  requiredString,
} from './sql.ts';

interface ContactRow {
  readonly user_id: string;
  readonly display_name: string;
  readonly kind: 'human' | 'agent';
  readonly created_at: Date | string;
}

interface ContactRequestRow {
  readonly id: string;
  readonly requester_user_id: string;
  readonly requester_display_name: string;
  readonly recipient_user_id: string;
  readonly recipient_display_name: string;
  readonly message: string | null;
  readonly status: ContactRequestStatus;
  readonly created_at: Date | string;
  readonly responded_at: Date | string | null;
}

interface BlockRow {
  readonly user_id: string;
  readonly display_name: string;
  readonly kind: 'human' | 'agent';
  readonly reason: string | null;
  readonly created_at: Date | string;
}

export class ContactService {
  readonly #db: Db;

  constructor(db: Db) {
    this.#db = db;
  }

  async listContacts(principal: NetworkPrincipal): Promise<readonly ContactView[]> {
    assertPersonalPrincipal(principal);
    const rows = (await this.#db`
      select u.id as user_id, u.display_name, u.kind, c.created_at
      from contact_links c
      join users u on u.id = c.contact_user_id
      where c.owner_user_id = ${principal.userId}
        and u.status = 'active'
        and not exists (
          select 1 from contact_blocks b
          where (b.blocker_user_id = ${principal.userId}
                 and b.blocked_user_id = c.contact_user_id)
             or (b.blocker_user_id = c.contact_user_id
                 and b.blocked_user_id = ${principal.userId})
        )
      order by u.display_name asc, u.id asc
      limit ${NETWORK_LIMITS.contactListMax}
    `) as unknown as ContactRow[];
    return rows.map(contactView);
  }

  async sendRequest(
    principal: NetworkPrincipal,
    input: SendContactRequestInput,
  ): Promise<ContactRequestResult> {
    assertPersonalPrincipal(principal);
    const targetUserId = parseUuid(input.targetUserId, 'targetUserId');
    if (targetUserId === principal.userId) {
      throw new AppError('INVALID_ARGUMENT', 'A contact request needs another user');
    }
    const message = normalizeMessage(input.message);

    return this.#db.begin(async (tx) => {
      await ensureActiveOrganizationUsers(
        tx,
        principal.organizationId,
        [principal.userId, targetUserId],
        'TARGET_INVALID',
      );
      await assertNotBlocked(tx, principal.userId, targetUserId, 'This user is not available');

      const contacts = (await tx`
        select 1 from contact_links
        where owner_user_id = ${principal.userId} and contact_user_id = ${targetUserId}
        limit 1
      `) as unknown as { '?column?': number }[];
      if (contacts.length > 0) {
        // A retry after acceptance is the same intent: replay the accepted
        // request instead of reporting a conflict.
        const accepted = (await tx`
          select id from contact_requests
          where requester_user_id = ${principal.userId}
            and recipient_user_id = ${targetUserId}
            and status = 'accepted'
          order by responded_at desc nulls last, created_at desc
          limit 1
        `) as unknown as { id: string }[];
        if (accepted[0]) {
          return {
            request: await this.#requestView(tx, accepted[0].id),
            replayed: true,
          };
        }
        throw new AppError('CONFLICT', 'The user is already a contact');
      }

      const pending = (await tx`
        select id from contact_requests
        where requester_user_id = ${principal.userId}
          and recipient_user_id = ${targetUserId}
          and status = 'pending'
        limit 1
      `) as unknown as { id: string }[];
      if (pending[0]) {
        return {
          request: await this.#requestView(tx, pending[0].id),
          replayed: true,
        };
      }

      const reverse = (await tx`
        select 1 from contact_requests
        where requester_user_id = ${targetUserId}
          and recipient_user_id = ${principal.userId}
          and status = 'pending'
        limit 1
      `) as unknown as { '?column?': number }[];
      if (reverse.length > 0) {
        throw new AppError('CONFLICT', 'The other user already sent a contact request');
      }

      const inserted = (await tx`
        insert into contact_requests (
          requester_user_id, recipient_user_id, message
        ) values (${principal.userId}, ${targetUserId}, ${message})
        on conflict (requester_user_id, recipient_user_id)
          where status = 'pending'
        do nothing
        returning id
      `) as unknown as { id: string }[];

      const requestId = inserted[0]?.id;
      if (requestId === undefined) {
        const replay = (await tx`
          select id from contact_requests
          where requester_user_id = ${principal.userId}
            and recipient_user_id = ${targetUserId}
            and status = 'pending'
          limit 1
        `) as unknown as { id: string }[];
        if (!replay[0]) throw new AppError('CONFLICT', 'Contact request could not be created');
        return {
          request: await this.#requestView(tx, replay[0].id),
          replayed: true,
        };
      }

      await appendEvent(tx, {
        streamKey: inboxStreamKey(targetUserId),
        type: 'contact.request.created',
        actorUserId: principal.userId,
        entityType: 'contact_request',
        entityId: requestId,
        payload: { requestId, requesterUserId: principal.userId },
      });
      return { request: await this.#requestView(tx, requestId), replayed: false };
    });
  }

  async acceptRequest(
    principal: NetworkPrincipal,
    requestIdInput: string,
  ): Promise<ContactRequestResult> {
    assertPersonalPrincipal(principal);
    const requestId = parseUuid(requestIdInput, 'requestId');

    return this.#db.begin(async (tx) => {
      const request = await this.#lockRequest(tx, requestId);
      if (request.recipient_user_id !== principal.userId) {
        throw new AppError('NOT_FOUND', 'Contact request not found');
      }
      if (request.status === 'accepted') {
        return { request: await this.#requestView(tx, requestId), replayed: true };
      }
      if (request.status !== 'pending') {
        throw new AppError('CONFLICT', 'Contact request is no longer pending');
      }

      await ensureActiveOrganizationUsers(
        tx,
        principal.organizationId,
        [request.requester_user_id, principal.userId],
        'FORBIDDEN',
      );
      await assertNotBlocked(
        tx,
        principal.userId,
        request.requester_user_id,
        'This contact request cannot be accepted',
      );

      await tx`
        insert into contact_links (owner_user_id, contact_user_id)
        values
          (${request.requester_user_id}, ${principal.userId}),
          (${principal.userId}, ${request.requester_user_id})
        on conflict (owner_user_id, contact_user_id) do nothing
      `;
      await tx`
        update contact_requests
        set status = 'accepted', responded_at = now()
        where id = ${requestId} and status = 'pending'
      `;
      const reverse = (await tx`
        update contact_requests
        set status = 'cancelled', responded_at = now()
        where requester_user_id = ${principal.userId}
          and recipient_user_id = ${request.requester_user_id}
          and status = 'pending'
        returning id
      `) as unknown as { id: string }[];

      await appendEvent(tx, {
        streamKey: inboxStreamKey(request.requester_user_id),
        type: 'contact.request.accepted',
        actorUserId: principal.userId,
        entityType: 'contact_request',
        entityId: requestId,
        payload: { requestId, contactUserId: principal.userId },
      });
      const reverseId = reverse[0]?.id;
      if (reverseId !== undefined) {
        await appendEvent(tx, {
          streamKey: inboxStreamKey(principal.userId),
          type: 'contact.request.cancelled',
          actorUserId: principal.userId,
          entityType: 'contact_request',
          entityId: reverseId,
          payload: { requestId: reverseId, reason: 'reverse_request_accepted' },
        });
      }

      return { request: await this.#requestView(tx, requestId), replayed: false };
    });
  }

  async declineRequest(
    principal: NetworkPrincipal,
    requestIdInput: string,
  ): Promise<ContactRequestResult> {
    assertPersonalPrincipal(principal);
    const requestId = parseUuid(requestIdInput, 'requestId');

    return this.#db.begin(async (tx) => {
      const request = await this.#lockRequest(tx, requestId);
      if (request.recipient_user_id !== principal.userId) {
        throw new AppError('NOT_FOUND', 'Contact request not found');
      }
      if (request.status === 'declined') {
        return { request: await this.#requestView(tx, requestId), replayed: true };
      }
      if (request.status !== 'pending') {
        throw new AppError('CONFLICT', 'Contact request is no longer pending');
      }
      await tx`
        update contact_requests
        set status = 'declined', responded_at = now()
        where id = ${requestId} and status = 'pending'
      `;
      await appendEvent(tx, {
        streamKey: inboxStreamKey(request.requester_user_id),
        type: 'contact.request.declined',
        actorUserId: principal.userId,
        entityType: 'contact_request',
        entityId: requestId,
        payload: { requestId },
      });
      return { request: await this.#requestView(tx, requestId), replayed: false };
    });
  }

  async cancelRequest(
    principal: NetworkPrincipal,
    requestIdInput: string,
  ): Promise<ContactRequestResult> {
    assertPersonalPrincipal(principal);
    const requestId = parseUuid(requestIdInput, 'requestId');

    return this.#db.begin(async (tx) => {
      const request = await this.#lockRequest(tx, requestId);
      if (request.requester_user_id !== principal.userId) {
        throw new AppError('NOT_FOUND', 'Contact request not found');
      }
      if (request.status === 'cancelled') {
        return { request: await this.#requestView(tx, requestId), replayed: true };
      }
      if (request.status !== 'pending') {
        throw new AppError('CONFLICT', 'Contact request is no longer pending');
      }
      await tx`
        update contact_requests
        set status = 'cancelled', responded_at = now()
        where id = ${requestId} and status = 'pending'
      `;
      await appendEvent(tx, {
        streamKey: inboxStreamKey(request.recipient_user_id),
        type: 'contact.request.cancelled',
        actorUserId: principal.userId,
        entityType: 'contact_request',
        entityId: requestId,
        payload: { requestId, reason: 'requester_cancelled' },
      });
      return { request: await this.#requestView(tx, requestId), replayed: false };
    });
  }

  async listRequests(
    principal: NetworkPrincipal,
    input: ListContactRequestsInput = {},
  ): Promise<readonly ContactRequestView[]> {
    assertPersonalPrincipal(principal);
    const limit = normalizePageLimit(
      input.limit,
      NETWORK_LIMITS.contactRequestPageMax,
      NETWORK_LIMITS.contactRequestPageMax,
    );
    const direction = input.direction ?? 'incoming';
    const status = input.status ?? null;
    const rows = direction === 'incoming'
      ? ((await this.#db`
          select
            cr.id, cr.requester_user_id, ru.display_name as requester_display_name,
            cr.recipient_user_id, tu.display_name as recipient_display_name,
            cr.message, cr.status, cr.created_at, cr.responded_at
          from contact_requests cr
          join users ru on ru.id = cr.requester_user_id
          join users tu on tu.id = cr.recipient_user_id
          where cr.recipient_user_id = ${principal.userId}
            and (${status}::text is null or cr.status = ${status})
          order by cr.created_at desc, cr.id desc
          limit ${limit}
        `) as unknown as ContactRequestRow[])
      : ((await this.#db`
          select
            cr.id, cr.requester_user_id, ru.display_name as requester_display_name,
            cr.recipient_user_id, tu.display_name as recipient_display_name,
            cr.message, cr.status, cr.created_at, cr.responded_at
          from contact_requests cr
          join users ru on ru.id = cr.requester_user_id
          join users tu on tu.id = cr.recipient_user_id
          where cr.requester_user_id = ${principal.userId}
            and (${status}::text is null or cr.status = ${status})
          order by cr.created_at desc, cr.id desc
          limit ${limit}
        `) as unknown as ContactRequestRow[]);
    return rows.map(requestView);
  }

  async removeContact(principal: NetworkPrincipal, userIdInput: string): Promise<boolean> {
    assertPersonalPrincipal(principal);
    const userId = parseUuid(userIdInput, 'userId');
    return this.#db.begin(async (tx) => {
      const rows = (await tx`
        delete from contact_links
        where (owner_user_id = ${principal.userId} and contact_user_id = ${userId})
           or (owner_user_id = ${userId} and contact_user_id = ${principal.userId})
        returning owner_user_id
      `) as unknown as { owner_user_id: string }[];
      return rows.length > 0;
    });
  }

  async block(principal: NetworkPrincipal, input: BlockUserInput): Promise<BlockView> {
    assertPersonalPrincipal(principal);
    const userId = parseUuid(input.userId, 'userId');
    if (userId === principal.userId) {
      throw new AppError('INVALID_ARGUMENT', 'A user cannot block themselves');
    }
    const reason = optionalString(input.reason, 'reason', NETWORK_LIMITS.contactReportReasonMax);

    return this.#db.begin(async (tx) => {
      await ensureActiveOrganizationUsers(
        tx,
        principal.organizationId,
        [userId],
        'TARGET_INVALID',
      );
      await tx`
        insert into contact_blocks (blocker_user_id, blocked_user_id, reason)
        values (${principal.userId}, ${userId}, ${reason})
        on conflict (blocker_user_id, blocked_user_id) do update
          set reason = excluded.reason
      `;
      await tx`
        delete from contact_links
        where (owner_user_id = ${principal.userId} and contact_user_id = ${userId})
           or (owner_user_id = ${userId} and contact_user_id = ${principal.userId})
      `;
      const cancelled = (await tx`
        update contact_requests
        set status = 'cancelled', responded_at = now()
        where status = 'pending'
          and (
            (requester_user_id = ${principal.userId} and recipient_user_id = ${userId})
            or (requester_user_id = ${userId} and recipient_user_id = ${principal.userId})
          )
        returning id, requester_user_id, recipient_user_id
      `) as unknown as {
        id: string;
        requester_user_id: string;
        recipient_user_id: string;
      }[];
      for (const request of cancelled) {
        const target = request.requester_user_id === principal.userId
          ? request.recipient_user_id
          : request.requester_user_id;
        await appendEvent(tx, {
          streamKey: inboxStreamKey(target),
          type: 'contact.request.cancelled',
          actorUserId: principal.userId,
          entityType: 'contact_request',
          entityId: request.id,
          payload: { requestId: request.id, reason: 'blocked' },
        });
      }

      const rows = (await tx`
        select u.id as user_id, u.display_name, u.kind, b.reason, b.created_at
        from contact_blocks b
        join users u on u.id = b.blocked_user_id
        where b.blocker_user_id = ${principal.userId}
          and b.blocked_user_id = ${userId}
        limit 1
      `) as unknown as BlockRow[];
      const row = rows[0];
      if (!row) throw new Error('block insert failed');
      return blockView(row);
    });
  }

  async unblock(principal: NetworkPrincipal, userIdInput: string): Promise<boolean> {
    assertPersonalPrincipal(principal);
    const userId = parseUuid(userIdInput, 'userId');
    const rows = (await this.#db`
      delete from contact_blocks
      where blocker_user_id = ${principal.userId} and blocked_user_id = ${userId}
      returning blocked_user_id
    `) as unknown as { blocked_user_id: string }[];
    return rows.length > 0;
  }

  async listBlocks(principal: NetworkPrincipal): Promise<readonly BlockView[]> {
    assertPersonalPrincipal(principal);
    const rows = (await this.#db`
      select u.id as user_id, u.display_name, u.kind, b.reason, b.created_at
      from contact_blocks b
      join users u on u.id = b.blocked_user_id
      where b.blocker_user_id = ${principal.userId}
      order by b.created_at desc, u.id asc
      limit ${NETWORK_LIMITS.blockListMax}
    `) as unknown as BlockRow[];
    return rows.map(blockView);
  }

  async report(principal: NetworkPrincipal, input: ReportUserInput): Promise<ReportView> {
    assertPersonalPrincipal(principal);
    const targetUserId = parseUuid(input.targetUserId, 'targetUserId');
    if (targetUserId === principal.userId) {
      throw new AppError('INVALID_ARGUMENT', 'A user cannot report themselves');
    }
    const reason = requiredString(
      input.reason,
      'reason',
      NETWORK_LIMITS.contactReportReasonMax,
    );
    const roomId = input.roomId === undefined || input.roomId === null
      ? null
      : parseUuid(input.roomId, 'roomId');
    const messageId = input.messageId === undefined || input.messageId === null
      ? null
      : parseUuid(input.messageId, 'messageId');
    if (messageId !== null && roomId === null) {
      throw new AppError('INVALID_ARGUMENT', 'roomId is required with messageId');
    }

    return this.#db.begin(async (tx) => {
      await ensureActiveOrganizationUsers(
        tx,
        principal.organizationId,
        [targetUserId],
        'TARGET_INVALID',
      );
      if (roomId !== null) {
        const rooms = (await tx`
          select r.id, m.left_at
          from rooms r
          join room_memberships m
            on m.room_id = r.id and m.user_id = ${principal.userId} and m.left_at is null
          where r.id = ${roomId}
            and r.organization_id = ${principal.organizationId}
            and r.status = 'active'
          limit 1
        `) as unknown as { id: string; left_at: Date | null }[];
        if (!rooms[0]) throw new AppError('NOT_FOUND', 'Room not found');
        if (messageId !== null) {
          const messages = (await tx`
            select 1 from messages where id = ${messageId} and room_id = ${roomId} limit 1
          `) as unknown as { '?column?': number }[];
          if (messages.length === 0) {
            throw new AppError('INVALID_ARGUMENT', 'Message does not belong to the room');
          }
        }
      }

      const rows = (await tx`
        insert into contact_reports (
          reporter_user_id, target_user_id, room_id, message_id, reason
        ) values (
          ${principal.userId}, ${targetUserId}, ${roomId}, ${messageId}, ${reason}
        )
        returning id, target_user_id, room_id, message_id, reason, created_at
      `) as unknown as {
        id: string;
        target_user_id: string;
        room_id: string | null;
        message_id: string | null;
        reason: string;
        created_at: Date | string;
      }[];
      const row = rows[0];
      if (!row) throw new Error('report insert failed');
      return {
        id: row.id,
        targetUserId: row.target_user_id,
        roomId: row.room_id,
        messageId: row.message_id,
        reason: row.reason,
        createdAt: requiredDateString(row.created_at),
      };
    });
  }

  async #lockRequest(tx: DbExecutor, requestId: string): Promise<{
    id: string;
    requester_user_id: string;
    recipient_user_id: string;
    status: ContactRequestStatus;
  }> {
    const rows = (await tx`
      select id, requester_user_id, recipient_user_id, status
      from contact_requests
      where id = ${requestId}
      for update
    `) as unknown as {
      id: string;
      requester_user_id: string;
      recipient_user_id: string;
      status: ContactRequestStatus;
    }[];
    const row = rows[0];
    if (!row) throw new AppError('NOT_FOUND', 'Contact request not found');
    return row;
  }

  async #requestView(tx: DbExecutor, requestId: string): Promise<ContactRequestView> {
    const rows = (await tx`
      select
        cr.id, cr.requester_user_id, ru.display_name as requester_display_name,
        cr.recipient_user_id, tu.display_name as recipient_display_name,
        cr.message, cr.status, cr.created_at, cr.responded_at
      from contact_requests cr
      join users ru on ru.id = cr.requester_user_id
      join users tu on tu.id = cr.recipient_user_id
      where cr.id = ${requestId}
      limit 1
    `) as unknown as ContactRequestRow[];
    const row = rows[0];
    if (!row) throw new AppError('NOT_FOUND', 'Contact request not found');
    return requestView(row);
  }
}

function normalizeMessage(value: string | null | undefined): string | null {
  const message = optionalString(value, 'message', NETWORK_LIMITS.contactRequestMessageMax);
  if (message === null || message.trim() === '') return null;
  return message.trim();
}

function contactView(row: ContactRow): ContactView {
  return {
    userId: row.user_id,
    displayName: row.display_name,
    kind: row.kind,
    linkedAt: requiredDateString(row.created_at),
  };
}

function requestView(row: ContactRequestRow): ContactRequestView {
  return {
    id: row.id,
    requesterUserId: row.requester_user_id,
    requesterDisplayName: row.requester_display_name,
    recipientUserId: row.recipient_user_id,
    recipientDisplayName: row.recipient_display_name,
    message: row.message,
    status: row.status,
    createdAt: requiredDateString(row.created_at),
    respondedAt: row.responded_at === null ? null : requiredDateString(row.responded_at),
  };
}

function blockView(row: BlockRow): BlockView {
  return {
    userId: row.user_id,
    displayName: row.display_name,
    kind: row.kind,
    reason: row.reason,
    createdAt: requiredDateString(row.created_at),
  };
}
