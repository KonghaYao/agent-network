/**
 * 中间会话 Tab 的本地集合。
 *
 * 只持久化按 actor 隔离的 room_id 列表：标题、备注、消息预览都不落盘，
 * 避免私密内容被长期保存，也避免改名后 Tab 标题过期。集合顺序就是打开
 * 顺序，不随侧栏置顶/筛选重排。
 */
export const ROOM_TABS_KEY = 'agent-network-room-tabs-v1';
export const ROOM_TABS_LIMIT = 12;

const ROOM_ID_PATTERN = /^rm_[A-Za-z0-9_-]+$/;
const ACTOR_ID_PATTERN = /^[A-Za-z0-9_-]+$/;
const EMPTY_ROOM_TABS: readonly string[] = Object.freeze([]);

interface RoomTabsEntry {
  tabs: string[];
}

interface RoomTabsStore {
  byActor: Record<string, RoomTabsEntry>;
}

/** 解析失败、类型不符或越界项一律丢弃；结果去重并截断到上限。 */
export function normalizeRoomTabs(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const tabs: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || !ROOM_ID_PATTERN.test(item)) continue;
    if (tabs.includes(item)) continue;
    tabs.push(item);
    if (tabs.length >= ROOM_TABS_LIMIT) break;
  }
  return tabs;
}

export function isValidActorId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 128 &&
    ACTOR_ID_PATTERN.test(value)
  );
}

/** 读取当前 actor 的 Tab 列表；无 localStorage 或数据损坏时回退空集合。 */
export function readRoomTabs(actorId: string | null): readonly string[] {
  if (!isValidActorId(actorId)) return EMPTY_ROOM_TABS;
  if (typeof localStorage === 'undefined') return EMPTY_ROOM_TABS;
  try {
    const raw = localStorage.getItem(ROOM_TABS_KEY);
    if (!raw) return EMPTY_ROOM_TABS;
    const parsed = JSON.parse(raw) as { byActor?: unknown } | null;
    if (!parsed || typeof parsed !== 'object' || !parsed.byActor) return EMPTY_ROOM_TABS;
    if (typeof parsed.byActor !== 'object') return EMPTY_ROOM_TABS;
    const entry = (parsed.byActor as Record<string, unknown>)[actorId];
    if (!entry || typeof entry !== 'object') return EMPTY_ROOM_TABS;
    const tabs = normalizeRoomTabs((entry as { tabs?: unknown }).tabs);
    return tabs.length > 0 ? tabs : EMPTY_ROOM_TABS;
  } catch {
    return EMPTY_ROOM_TABS;
  }
}

/**
 * 写入当前 actor 的 Tab 列表，保留其他 actor 的切片。
 *
 * 只接受校验后的 room_id；写入失败（隐私模式/配额）只影响本机记忆。
 */
export function writeRoomTabs(actorId: string | null, tabs: readonly string[]): void {
  if (!isValidActorId(actorId)) return;
  if (typeof localStorage === 'undefined') return;
  const normalized = normalizeRoomTabs(tabs);
  const store: RoomTabsStore = { byActor: {} };
  try {
    const raw = localStorage.getItem(ROOM_TABS_KEY);
    const parsed = raw ? (JSON.parse(raw) as { byActor?: unknown } | null) : null;
    if (parsed && typeof parsed === 'object' && parsed.byActor && typeof parsed.byActor === 'object') {
      for (const [key, value] of Object.entries(parsed.byActor as Record<string, unknown>)) {
        if (!isValidActorId(key) || !value || typeof value !== 'object') continue;
        store.byActor[key] = { tabs: normalizeRoomTabs((value as { tabs?: unknown }).tabs) };
      }
    }
  } catch {
    // 损坏的旧值直接覆盖，不阻塞当前 actor 保存。
  }
  store.byActor[actorId] = { tabs: normalized };
  try {
    localStorage.setItem(ROOM_TABS_KEY, JSON.stringify(store));
  } catch {
    // 隐私模式只影响偏好记忆。
  }
}

/** 打开一个 Tab：已存在只视为成功，不改顺序；满 12 个时拒绝新房间。 */
export function addRoomTab(
  tabs: readonly string[],
  roomId: string,
): { tabs: readonly string[]; opened: boolean } {
  if (!ROOM_ID_PATTERN.test(roomId)) return { tabs, opened: false };
  if (tabs.includes(roomId)) return { tabs, opened: true };
  if (tabs.length >= ROOM_TABS_LIMIT) return { tabs, opened: false };
  return { tabs: [...tabs, roomId], opened: true };
}

export function removeRoomTab(tabs: readonly string[], roomId: string): readonly string[] {
  if (!tabs.includes(roomId)) return tabs;
  return tabs.filter((tab) => tab !== roomId);
}

/**
 * 关闭当前 Tab 后应跳转的会话：右邻 → 左邻 → null。
 *
 * 关闭后台 Tab 不触发导航，因此 `closing !== active` 时返回 null；调用方
 * 只在关闭当前 Tab 时使用返回值。`replace` 跳转可避免后退复活已关闭 Tab。
 */
export function nextTabAfterClose(
  tabs: readonly string[],
  closing: string,
  active: string | null,
): string | null {
  if (closing !== active) return null;
  const index = tabs.indexOf(closing);
  if (index < 0) return null;
  const remaining = tabs.filter((tab) => tab !== closing);
  if (remaining.length === 0) return null;
  return remaining[Math.min(index, remaining.length - 1)] ?? null;
}
