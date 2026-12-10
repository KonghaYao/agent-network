/**
 * Message search dates are picked as local calendar days but sent as absolute
 * instants. `from` is inclusive (local 00:00 of the start day) and `to` is
 * exclusive (local 00:00 of the day after the end day), so a single picked day
 * covers exactly that local day and DST offsets are handled by the runtime.
 */
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseDay(value: string): { year: number; month: number; day: number } | null {
  const match = DAY.exec(value);
  if (match === null) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const probe = new Date(year, month - 1, day);
  if (probe.getFullYear() !== year || probe.getMonth() !== month - 1 || probe.getDate() !== day) {
    return null;
  }
  return { year, month, day };
}

/** Inclusive lower bound: local 00:00 of `value`, as an ISO instant. */
export function searchDayStart(value: string): string | null {
  const day = parseDay(value);
  if (day === null) return null;
  return new Date(day.year, day.month - 1, day.day, 0, 0, 0, 0).toISOString();
}

/** Exclusive upper bound: local 00:00 of the day after `value`. */
export function searchDayEndExclusive(value: string): string | null {
  const day = parseDay(value);
  if (day === null) return null;
  return new Date(day.year, day.month - 1, day.day + 1, 0, 0, 0, 0).toISOString();
}

/** True when the picked range is empty or inverted; the server rejects it too. */
export function isInvertedSearchRange(from: string, to: string): boolean {
  if (from === '' || to === '') return false;
  const start = searchDayStart(from);
  const end = searchDayEndExclusive(to);
  if (start === null || end === null) return false;
  return Date.parse(start) >= Date.parse(end);
}

/** `YYYY-MM-DD` in local time, the value an `<input type="date">` expects. */
export function toSearchDay(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${String(date.getFullYear())}-${month}-${day}`;
}

/** Human-readable range used in the "applied filters" line. */
export function describeSearchRange(from: string | null, to: string | null): string | null {
  const start = from === null ? null : toSearchDay(from);
  // `to` is exclusive: the last covered local day is the day before it.
  const end = to === null ? null : toSearchDay(new Date(Date.parse(to) - 1).toISOString());
  if (start === null && end === null) return null;
  if (start !== null && end !== null) {
    return start === end ? start : `${start} ~ ${end}`;
  }
  return start === null ? `截至 ${String(end)}` : `${String(start)} 起`;
}
