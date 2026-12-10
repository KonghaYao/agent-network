/**
 * 搜索日期按本地自然日选择，但发送绝对时刻：`from` 是开始日的本地零点
 * （包含），`to` 是结束日次日的本地零点（排他），因此选一天就覆盖该本地日，
 * 夏令时偏移交给运行时处理。服务端再按 UTC/时区规则解析 ISO 时间。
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

/** 包含下界：`value` 当天本地零点的 ISO 时刻。 */
export function searchDayStart(value: string): string | null {
  const day = parseDay(value);
  if (day === null) return null;
  return new Date(day.year, day.month - 1, day.day, 0, 0, 0, 0).toISOString();
}

/** 排他上界：`value` 次日本地零点的 ISO 时刻。 */
export function searchDayEndExclusive(value: string): string | null {
  const day = parseDay(value);
  if (day === null) return null;
  return new Date(day.year, day.month - 1, day.day + 1, 0, 0, 0, 0).toISOString();
}

/** 选中的区间为空或倒置；服务端也会拒绝 `from >= to`。 */
export function isInvertedSearchRange(from: string, to: string): boolean {
  if (from === '' || to === '') return false;
  const start = searchDayStart(from);
  const end = searchDayEndExclusive(to);
  if (start === null || end === null) return false;
  return Date.parse(start) >= Date.parse(end);
}

/** `<input type="date">` 需要的本地 `YYYY-MM-DD`。 */
export function toSearchDay(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${String(date.getFullYear())}-${month}-${day}`;
}

/** 已应用过滤条件的中文摘要；`to` 排他，最后覆盖日是它的前一个本地日。 */
export function describeSearchRange(from: string | null, to: string | null): string | null {
  const start = from === null ? null : toSearchDay(from);
  const end = to === null ? null : toSearchDay(new Date(Date.parse(to) - 1).toISOString());
  if (start === null && end === null) return null;
  if (start !== null && end !== null) {
    return start === end ? start : `${start} ~ ${end}`;
  }
  return start === null ? `截至 ${String(end)}` : `${String(start)} 起`;
}
