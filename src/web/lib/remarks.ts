/**
 * 私有备注的纯展示规则。
 *
 * 备注只用于当前 owner 的界面显示：非空时优先展示备注，否则回退真实名称。
 * `@` 提及、消息署名、群名和权限判断仍使用真实 `actors.name`。
 */

export interface RemarkText {
  remark?: string | null;
}

export function actorDisplayName(name: string, remark?: string | null): string {
  const trimmed = (remark ?? '').trim();
  return trimmed || name;
}

export function hasRemark(remark?: string | null): boolean {
  return Boolean((remark ?? '').trim());
}

/** 通讯录/成员列表的次要文本：有备注时显示原名，便于核对身份。 */
export function originalNameHint(name: string, remark?: string | null): string | null {
  return hasRemark(remark) ? name : null;
}

/** 名称或备注任一命中即视为匹配；用于已加载页的本地搜索。 */
export function matchesRemarkQuery(
  name: string,
  remark: string | null | undefined,
  needle: string,
): boolean {
  const normalized = needle.trim().toLowerCase();
  if (!normalized) return true;
  return name.toLowerCase().includes(normalized) ||
    (remark ?? '').toLowerCase().includes(normalized);
}
