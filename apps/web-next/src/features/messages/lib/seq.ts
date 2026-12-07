/**
 * roomSeq is a decimal string. JavaScript numbers lose precision beyond
 * Number.MAX_SAFE_INTEGER, so every comparison goes through BigInt.
 */
export function compareSeq(left: string, right: string): -1 | 0 | 1 {
  if (left === right) return 0;
  try {
    const a = BigInt(left);
    const b = BigInt(right);
    if (a === b) return 0;
    return a < b ? -1 : 1;
  } catch {
    return left < right ? -1 : 1;
  }
}

export function maxSeq(...values: readonly (string | null | undefined)[]): string | null {
  let max: string | null = null;
  for (const value of values) {
    if (value === null || value === undefined || value.length === 0) continue;
    if (max === null || compareSeq(value, max) > 0) max = value;
  }
  return max;
}

export function isSeqAfter(candidate: string, cursor: string): boolean {
  return compareSeq(candidate, cursor) > 0;
}
