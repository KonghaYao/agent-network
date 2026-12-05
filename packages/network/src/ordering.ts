/** UUID order is stable because both sides are canonical lower-case UUIDs. */
export function orderPair(left: string, right: string): [string, string] {
  return left < right ? [left, right] : [right, left];
}
