import type { ChatMessage, MessageTargetView } from '../api/types';
import type { OutgoingMessage } from './composer-draft';
import { maxSeq } from './seq';

export type OptimisticState = 'sending' | 'failed';

export interface OptimisticMessage extends ChatMessage {
  readonly optimisticState: OptimisticState;
  readonly optimisticError: string | null;
}

export function isOptimisticMessage(message: ChatMessage): message is OptimisticMessage {
  return 'optimisticState' in message;
}

export function optimisticMessageId(clientMessageId: string): string {
  return `optimistic:${clientMessageId}`;
}

interface MakeOptimisticOptions {
  readonly roomId: string;
  readonly currentUserId: string;
  readonly currentUserName: string;
  readonly baseSeq: string | null;
  readonly outgoing: OutgoingMessage;
}

/**
 * Pending messages are kept outside the server cache: sync and refetches never
 * merge them back as real rows. `clientMessageId` is the replacement key.
 */
export function makeOptimisticMessage({
  roomId,
  currentUserId,
  currentUserName,
  baseSeq,
  outgoing,
}: MakeOptimisticOptions): OptimisticMessage {
  const nextSeq = maxSeq(baseSeq, '0');
  const roomSeq = nextSeq === null ? '1' : (BigInt(nextSeq) + 1n).toString();
  const targets: MessageTargetView[] = outgoing.targets
    .filter((target) => target.mention || target.invoke)
    .map((target) => ({
      userId: target.userId,
      displayName: target.displayName,
      kind: target.kind,
      mention: target.mention,
      invoke: target.invoke,
    }));

  return {
    id: optimisticMessageId(outgoing.identity.clientMessageId),
    roomId,
    senderUserId: currentUserId,
    senderDisplayName: currentUserName,
    senderKind: 'human',
    roomSeq,
    clientMessageId: outgoing.identity.clientMessageId,
    body: outgoing.body,
    bodyFormat: outgoing.bodyFormat,
    replyToMessageId: outgoing.replyToMessageId,
    tombstone: false,
    pinned: false,
    recalledAt: null,
    recalledByUserId: null,
    createdAt: new Date().toISOString(),
    targets,
    attachments: [],
    optimisticState: 'sending',
    optimisticError: null,
  };
}
