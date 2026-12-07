import type { ContactAnnotationView } from '@/lib/api/types';

/** Server limits mirrored for client validation and batch sizing. */
export const ANNOTATION_BATCH_SIZE = 50;
export const REMARK_MAX_LENGTH = 64;
export const TAG_NAME_MAX_LENGTH = 32;
export const TAGS_PER_TARGET_MAX = 10;
export const TAG_COUNT_MAX = 50;
export const CONTACT_REQUEST_MESSAGE_MAX = 500;

/**
 * Deduplicate and split ids into the batches the annotation endpoint accepts.
 * Sorting keeps the TanStack Query key stable across differently ordered lists
 * that contain the same users.
 */
export function chunkAnnotationUserIds(userIds: readonly string[]): string[][] {
  const unique = [...new Set(userIds.map((id) => id.trim()).filter((id) => id.length > 0))];
  unique.sort();
  const chunks: string[][] = [];
  for (let index = 0; index < unique.length; index += ANNOTATION_BATCH_SIZE) {
    chunks.push(unique.slice(index, index + ANNOTATION_BATCH_SIZE));
  }
  return chunks;
}

export function mergeAnnotationBatches(
  batches: readonly (readonly ContactAnnotationView[])[],
): Map<string, ContactAnnotationView> {
  const byUserId = new Map<string, ContactAnnotationView>();
  for (const batch of batches) {
    for (const annotation of batch) byUserId.set(annotation.userId, annotation);
  }
  return byUserId;
}

/** The UI always prefers the owner's private remark over the real name. */
export function primaryDisplayName(displayName: string, remark: string | null): string {
  return remark !== null && remark.length > 0 ? remark : displayName;
}

export function normalizeRemark(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

export function validateRemark(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > REMARK_MAX_LENGTH) {
    return `备注不能超过 ${REMARK_MAX_LENGTH} 个字符。`;
  }
  return null;
}

export function validateTagName(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) return '请输入标签名。';
  if (trimmed.length > TAG_NAME_MAX_LENGTH) {
    return `标签名不能超过 ${TAG_NAME_MAX_LENGTH} 个字符。`;
  }
  return null;
}

export function countTagUsage(
  annotations: ReadonlyMap<string, ContactAnnotationView>,
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const annotation of annotations.values()) {
    for (const tag of annotation.tags) {
      counts.set(tag.id, (counts.get(tag.id) ?? 0) + 1);
    }
  }
  return counts;
}
