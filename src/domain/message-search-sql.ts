import type { MessageSearchFilters } from '../contracts/message-search-filters';

/** 把已规范化的过滤器拼成 SQLite 谓词；返回的片段以 ` AND ` 开头。 */
export function messageSearchFilterSql(
  alias: string,
  filters: MessageSearchFilters,
): { sql: string; binds: unknown[] } {
  const parts: string[] = [];
  const binds: unknown[] = [];
  if (filters.from !== null) {
    parts.push(`${alias}.created_at>=?`);
    binds.push(filters.from);
  }
  if (filters.to !== null) {
    parts.push(`${alias}.created_at<?`);
    binds.push(filters.to);
  }
  if (filters.senderIds.length > 0) {
    parts.push(`${alias}.sender_id IN (${filters.senderIds.map(() => '?').join(',')})`);
    binds.push(...filters.senderIds);
  }
  return { sql: parts.length === 0 ? '' : ` AND ${parts.join(' AND ')}`, binds };
}
