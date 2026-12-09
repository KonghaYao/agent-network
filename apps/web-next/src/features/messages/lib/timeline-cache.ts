import type { InfiniteData } from '@tanstack/react-query';
import type {
  ChatMessage,
  DeliveryStatus,
  MessageDelivery,
  MessageDeliveryRecipientState,
  MessagePage,
} from '../api/types';
import { compareSeq, maxSeq } from './seq';

export type TimelineData = InfiniteData<MessagePage, string | null>;

/**
 * Sort by roomSeq and drop duplicates. Replayed sends and overlapping
 * pagination can return the same logical message twice (same id or same
 * clientMessageId), so both identities are used for dedupe.
 */
export function dedupeMessages(messages: readonly ChatMessage[]): ChatMessage[] {
  const sorted = [...messages].sort((left, right) => compareSeq(left.roomSeq, right.roomSeq));
  const seenIds = new Set<string>();
  const seenClientIds = new Set<string>();
  const result: ChatMessage[] = [];

  for (const message of sorted) {
    if (seenIds.has(message.id)) continue;
    if (message.clientMessageId.length > 0 && seenClientIds.has(message.clientMessageId)) continue;
    seenIds.add(message.id);
    if (message.clientMessageId.length > 0) seenClientIds.add(message.clientMessageId);
    result.push(message);
  }

  return result;
}

/** pages[0] is newest; concatenating from the last page yields ascending seq. */
export function flattenTimeline(pages: readonly MessagePage[]): ChatMessage[] {
  const ordered: ChatMessage[] = [];
  for (let index = pages.length - 1; index >= 0; index -= 1) {
    const page = pages[index];
    if (page !== undefined) ordered.push(...page.messages);
  }
  return dedupeMessages(ordered);
}

export function latestLoadedSeq(
  data: { readonly pages: readonly MessagePage[] } | undefined,
  fallback: string | null = null,
): string | null {
  if (data === undefined || data.pages.length === 0) return fallback;
  let latest: string | null = fallback;
  for (const page of data.pages) {
    if (page.messages.length === 0) continue;
    const last = page.messages[page.messages.length - 1];
    if (last !== undefined) latest = maxSeq(latest, last.roomSeq);
  }
  return latest;
}

/** Oldest seq in the loaded pages; search walks older history from here. */
export function oldestLoadedSeq(
  data: { readonly pages: readonly MessagePage[] } | undefined,
): string | null {
  if (data === undefined || data.pages.length === 0) return null;
  for (let index = data.pages.length - 1; index >= 0; index -= 1) {
    const page = data.pages[index];
    const first = page?.messages[0];
    if (first !== undefined) return first.roomSeq;
  }
  return null;
}

export function findMessage(pages: readonly MessagePage[], messageId: string): ChatMessage | null {
  for (const page of pages) {
    const match = page.messages.find((message) => message.id === messageId);
    if (match !== undefined) return match;
  }
  return null;
}

/** Patches one message in place across every loaded page (pins, recall, state). */
export function patchTimelineMessage(
  data: TimelineData | undefined,
  messageId: string,
  patch: Partial<ChatMessage>,
): TimelineData | undefined {
  if (data === undefined) return data;
  let changed = false;
  const pages = data.pages.map((page) => {
    const hasTarget = page.messages.some((message) => message.id === messageId);
    if (!hasTarget) return page;
    changed = true;
    return {
      ...page,
      messages: page.messages.map((message) =>
        message.id === messageId ? { ...message, ...patch } : message,
      ),
    };
  });
  return changed ? { ...data, pages } : data;
}

/**
 * A recalled parent may not be in the loaded window, so patching only the
 * recalled message leaves every reply's cached `quote` showing pre-recall
 * text. Drop those quotes and mark the card as recalled; the next read also
 * returns a null quote.
 */
export function clearQuotesForRecalledParent(
  data: TimelineData | undefined,
  parentMessageId: string,
): TimelineData | undefined {
  if (data === undefined) return data;
  let changed = false;
  const pages = data.pages.map((page) => {
    if (
      !page.messages.some(
        (message) => message.replyToMessageId === parentMessageId && message.quoteRecalled !== true,
      )
    ) {
      return page;
    }
    changed = true;
    return {
      ...page,
      messages: page.messages.map((message) =>
        message.replyToMessageId === parentMessageId
          ? { ...message, quote: null, quoteRecalled: true }
          : message,
      ),
    };
  });
  return changed ? { ...data, pages } : data;
}

export function replaceTimelineMessage(
  data: TimelineData | undefined,
  message: ChatMessage,
): TimelineData | undefined {
  return patchTimelineMessage(data, message.id, message);
}

function summarizeRecipients(recipients: readonly MessageDeliveryRecipientState[]): {
  counts: Record<DeliveryStatus, number>;
  claimedAt: string | null;
  updatedAt: string | null;
} {
  const counts: Record<DeliveryStatus, number> = {
    pending: 0,
    claimed: 0,
    completed: 0,
    failed: 0,
    cancelled: 0,
  };
  let claimedAt: string | null = null;
  let updatedAt: string | null = null;
  for (const recipient of recipients) {
    counts[recipient.status] += 1;
    if (recipient.status !== 'claimed') continue;
    if (recipient.claimedAt !== null && (claimedAt === null || recipient.claimedAt < claimedAt)) {
      claimedAt = recipient.claimedAt;
    }
    if (updatedAt === null || recipient.updatedAt > updatedAt) updatedAt = recipient.updatedAt;
  }
  return { counts, claimedAt, updatedAt };
}

function applyRecipientDelivery(
  states: NonNullable<ChatMessage['deliveryStates']>,
  delivery: {
    readonly deliveryId: string;
    readonly recipientUserId: string;
    readonly status: DeliveryStatus;
    readonly attempt: number | null;
    readonly at: string;
  },
): NonNullable<ChatMessage['deliveryStates']> {
  const current = states.recipients ?? [];
  const index = current.findIndex(
    (recipient) =>
      recipient.deliveryId === delivery.deliveryId ||
      (recipient.recipientUserId === delivery.recipientUserId &&
        recipient.status !== 'completed' &&
        recipient.status !== 'failed' &&
        recipient.status !== 'cancelled'),
  );
  let nextRecipients: MessageDeliveryRecipientState[];
  if (index === -1) {
    nextRecipients = [
      ...current,
      {
        deliveryId: delivery.deliveryId,
        recipientUserId: delivery.recipientUserId,
        status: delivery.status,
        attempt: delivery.attempt ?? 0,
        claimedAt: delivery.status === 'claimed' ? delivery.at : null,
        updatedAt: delivery.at,
      },
    ];
  } else {
    nextRecipients = current.map((recipient, position) =>
      position === index
        ? {
            ...recipient,
            status: delivery.status,
            attempt: delivery.attempt ?? recipient.attempt,
            claimedAt:
              delivery.status === 'claimed'
                ? (recipient.claimedAt ?? delivery.at)
                : recipient.claimedAt,
            updatedAt: delivery.at,
          }
        : recipient,
    );
  }
  const summary = summarizeRecipients(nextRecipients);
  return {
    ...states,
    total: nextRecipients.length,
    ...summary.counts,
    claimedAt: summary.claimedAt,
    updatedAt: summary.updatedAt,
    recipients: nextRecipients,
  };
}

/**
 * Adjust one message's sender-only receipt counts after a room delivery event.
 * Messages without a projection (not authored by the viewer) are untouched,
 * so a shared room stream cannot leak another sender's progress into the UI.
 * `recipient` is optional so older callers/tests still patch aggregate counts.
 */
export function patchTimelineDeliveryState(
  data: TimelineData | undefined,
  messageId: string,
  previousStatus: DeliveryStatus | null,
  status: DeliveryStatus,
  at: string,
  recipient?: {
    readonly deliveryId: string;
    readonly recipientUserId: string;
    readonly attempt: number | null;
  },
): TimelineData | undefined {
  if (data === undefined) return data;
  let changed = false;
  const pages = data.pages.map((page) => {
    if (!page.messages.some((message) => message.id === messageId)) return page;
    return {
      ...page,
      messages: page.messages.map((message) => {
        if (message.id !== messageId) return message;
        const current = message.deliveryStates;
        if (current === undefined || current === null) return message;
        changed = true;
        const next = { ...current };
        if (previousStatus !== null && previousStatus !== status) {
          next[previousStatus] = Math.max(0, next[previousStatus] - 1);
        }
        if (previousStatus !== status) next[status] += 1;
        if (status === 'claimed') {
          next.claimedAt = previousStatus === 'claimed' ? current.claimedAt : at;
          next.updatedAt = at;
        } else if (previousStatus === 'claimed') {
          next.claimedAt = next.claimed > 0 ? current.claimedAt : null;
          next.updatedAt = at;
        }
        const withRecipient =
          recipient === undefined
            ? next
            : applyRecipientDelivery(next, {
                deliveryId: recipient.deliveryId,
                recipientUserId: recipient.recipientUserId,
                status,
                attempt: recipient.attempt,
                at,
              });
        return { ...message, deliveryStates: withRecipient };
      }),
    };
  });
  return changed ? { ...data, pages } : data;
}

/**
 * Replace one recipient row from an authoritative cancel/retry response.
 * This keeps the chip correct even when SSE is degraded and the action's own
 * response is the only immediate evidence.
 */
export function patchTimelineRecipientDelivery(
  data: TimelineData | undefined,
  messageId: string | null,
  delivery: MessageDelivery,
): TimelineData | undefined {
  if (data === undefined || messageId === null) return data;
  let changed = false;
  const pages = data.pages.map((page) => {
    if (!page.messages.some((message) => message.id === messageId)) return page;
    return {
      ...page,
      messages: page.messages.map((message) => {
        if (message.id !== messageId) return message;
        const current = message.deliveryStates;
        if (current === undefined || current === null) return message;
        changed = true;
        return {
          ...message,
          deliveryStates: applyRecipientDelivery(current, {
            deliveryId: delivery.id,
            recipientUserId: delivery.recipientUserId,
            status: delivery.status,
            attempt: delivery.attempt,
            at: delivery.updatedAt,
          }),
        };
      }),
    };
  });
  return changed ? { ...data, pages } : data;
}

export interface NewerPageMeta {
  readonly watermark: string;
  readonly membershipGeneration: string;
}

/**
 * Merge incremental `afterSeq` results into pages[0]. The older page cursors
 * stay untouched so `fetchNextPage` still walks backwards from where it was.
 * Never invalidate the timeline here: that would discard loaded history and
 * the virtualizer's scroll position.
 */
export function appendNewerMessages(
  data: TimelineData | undefined,
  incoming: readonly ChatMessage[],
  meta: NewerPageMeta,
): TimelineData | undefined {
  if (data === undefined || data.pages.length === 0) return data;
  const first = data.pages[0];
  if (first === undefined) return data;

  const merged = [...first.messages, ...incoming];
  const hasNewMessages = incoming.length > 0;
  if (!hasNewMessages && compareSeq(meta.watermark, first.watermark) <= 0) {
    return data;
  }

  const nextFirst: MessagePage = {
    ...first,
    messages: dedupeMessages(merged),
    watermark: maxSeq(first.watermark, meta.watermark) ?? first.watermark,
    membershipGeneration: meta.membershipGeneration,
  };

  return {
    ...data,
    pages: [nextFirst, ...data.pages.slice(1)],
  };
}
