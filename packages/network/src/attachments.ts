import type { ActorPrincipal } from '@webots/contracts';
import type { MessageAttachmentInput } from './contracts.ts';

/**
 * Metadata resolved by the files domain before a message transaction starts.
 * ACD calls are deliberately outside the transaction that writes the message.
 */
export interface PreparedMessageAttachment {
  readonly spaceId: string;
  readonly fileId: string;
  readonly versionId: string;
  readonly path: string;
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly versionSeq: number;
  readonly hash: string;
  readonly authorUserId: string;
  readonly metadata: Readonly<Record<string, unknown>>;
}

export interface MessageAttachmentPort {
  prepareMessageAttachments(
    principal: ActorPrincipal,
    roomId: string,
    attachments: readonly MessageAttachmentInput[],
  ): Promise<readonly PreparedMessageAttachment[]>;
}
