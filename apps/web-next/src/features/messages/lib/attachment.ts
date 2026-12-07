import type { MessageAttachment } from '../api/types';

/** Mirrors `NETWORK_LIMITS.attachmentsMax` and the BFF upload guard. */
export const ATTACHMENT_MAX_COUNT = 5;
export const ATTACHMENT_MAX_BYTES = 16 * 1024 * 1024;
export const ATTACHMENT_MAX_MIB_LABEL = '16 MiB';

export type AttachmentPreviewKind = 'image' | 'text' | 'none';

const TEXTUAL_MIME =
  /^(text\/|application\/(json|xml|x-yaml|yaml|toml|javascript|typescript|sql|graphql)\b)/i;
const TEXTUAL_NAME =
  /\.(txt|md|markdown|log|csv|tsv|json|ya?ml|toml|xml|html?|css|scss|jsx?|tsx?|py|go|rs|sh|sql|ini|conf|env)$/i;

export function isTextualAttachment(attachment: {
  readonly mimeType: string;
  readonly name: string;
}): boolean {
  return TEXTUAL_MIME.test(attachment.mimeType) || TEXTUAL_NAME.test(attachment.name);
}

export function attachmentPreviewKind(
  attachment: Pick<MessageAttachment, 'mimeType' | 'name'>,
): AttachmentPreviewKind {
  if (attachment.mimeType.startsWith('image/')) return 'image';
  if (isTextualAttachment(attachment)) return 'text';
  return 'none';
}

export function formatAttachmentBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${String(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

export interface AttachmentValidation {
  readonly accepted: readonly File[];
  readonly errors: readonly string[];
}

/**
 * Applies the local guard before any bytes leave the browser. Oversized files
 * are skipped individually; a batch that would exceed the per-message count is
 * rejected as a whole so the tray never silently drops part of a selection.
 */
export function validateAttachmentSelection(
  files: readonly File[],
  currentCount: number,
): AttachmentValidation {
  const errors: string[] = [];
  const withinSize: File[] = [];

  for (const file of files) {
    if (file.size > ATTACHMENT_MAX_BYTES) {
      errors.push(`「${file.name}」超过 16 MiB，未添加。`);
    } else {
      withinSize.push(file);
    }
  }

  const remaining = Math.max(0, ATTACHMENT_MAX_COUNT - currentCount);
  if (withinSize.length > remaining) {
    errors.push(
      remaining === 0
        ? `每条消息最多 ${String(ATTACHMENT_MAX_COUNT)} 个附件。`
        : `每条消息最多 ${String(ATTACHMENT_MAX_COUNT)} 个附件，还能添加 ${String(remaining)} 个。`,
    );
    return { accepted: [], errors };
  }

  return { accepted: withinSize, errors };
}

export function attachmentPayload(
  attachments: readonly {
    readonly uploaded: { readonly fileId: string; readonly versionId: string } | null;
  }[],
): readonly { readonly fileId: string; readonly versionId: string }[] {
  return attachments.flatMap((draft) =>
    draft.uploaded === null
      ? []
      : [{ fileId: draft.uploaded.fileId, versionId: draft.uploaded.versionId }],
  );
}
