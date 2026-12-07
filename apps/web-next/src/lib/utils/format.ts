import {
  format,
  formatDistanceToNowStrict,
  isSameYear,
  isToday,
  isYesterday,
  isValid,
  parseISO,
} from 'date-fns';
import { zhCN } from 'date-fns/locale';

export function formatRelativeTime(value: string | null): string {
  if (value === null || value.length === 0) return '';
  const date = parseISO(value);
  if (!isValid(date)) return '';
  return formatDistanceToNowStrict(date, { addSuffix: true, locale: zhCN });
}

export function formatRelativeShort(value: string | null): string {
  if (value === null || value.length === 0) return '';
  const date = parseISO(value);
  if (!isValid(date)) return '';
  return formatDistanceToNowStrict(date, { locale: zhCN });
}

export function formatAbsoluteTime(value: string | null): string {
  if (value === null || value.length === 0) return '';
  const date = parseISO(value);
  if (!isValid(date)) return '';
  return format(date, 'M月d日 HH:mm', { locale: zhCN });
}

export function formatDate(value: string | null): string {
  if (value === null || value.length === 0) return '';
  const date = parseISO(value);
  if (!isValid(date)) return '';
  return format(date, 'yyyy年M月d日', { locale: zhCN });
}

/** Conversation list timestamp: today → HH:mm, yesterday → 昨天, this year → M月d日. */
export function formatConversationTime(value: string | null): string {
  if (value === null || value.length === 0) return '';
  const date = parseISO(value);
  if (!isValid(date)) return '';
  if (isToday(date)) return format(date, 'HH:mm');
  if (isYesterday(date)) return '昨天';
  return format(date, isSameYear(date, new Date()) ? 'M月d日' : 'yyyy/M/d');
}
