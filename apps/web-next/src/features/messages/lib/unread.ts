import { maxSeq } from './seq';

/**
 * unreadBoundary = headSeq - unreadCount + 1, clamped to the first readable
 * sequence. The value is captured once per room and kept for the lifetime of
 * the open conversation so the divider does not vanish after marking read.
 */
export function computeUnreadBoundary(
  headSeq: string,
  unreadCount: number,
  readableFromSeq: string,
): string | null {
  if (unreadCount <= 0) return null;
  try {
    const boundary = BigInt(headSeq) - BigInt(unreadCount) + 1n;
    if (boundary <= 0n) return maxSeq('1', readableFromSeq);
    return maxSeq(boundary.toString(), readableFromSeq);
  } catch {
    return null;
  }
}
