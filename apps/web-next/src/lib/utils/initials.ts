/**
 * Produces compact avatar fallback text that works for Latin and CJK names.
 *
 * "Grok Build" -> "GB"
 * "林可"       -> "林可"
 * "Peri 助手"  -> "P助"
 */
export function getInitials(name: string): string {
  const normalized = name.trim().replace(/\s+/g, ' ');
  if (normalized.length === 0) return '?';

  const words = normalized.split(' ').filter(Boolean);
  if (words.length >= 2) {
    const first = Array.from(words[0] ?? '')[0] ?? '';
    const second = Array.from(words[1] ?? '')[0] ?? '';
    const initials = `${first}${second}`.trim();
    if (initials.length > 0) return initials.toUpperCase();
  }

  return Array.from(normalized).slice(0, 2).join('').toUpperCase();
}
