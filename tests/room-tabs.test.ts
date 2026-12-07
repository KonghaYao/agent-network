import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import {
  addRoomTab,
  nextTabAfterClose,
  normalizeRoomTabs,
  readRoomTabs,
  removeRoomTab,
  ROOM_TABS_KEY,
  ROOM_TABS_LIMIT,
  writeRoomTabs,
} from '../src/web/stores/room-tabs';
import {
  availableWorkspaceTabs,
  LEGACY_BOARD_OPEN_KEY,
  LEGACY_FILES_OPEN_KEY,
  readWorkspacePanePreference,
  WORKSPACE_PANE_KEY,
  writeWorkspacePanePreference,
} from '../src/web/hooks/useWorkspacePane';

class MemoryStorage {
  private readonly map = new Map<string, string>();

  get length(): number {
    return this.map.size;
  }

  clear(): void {
    this.map.clear();
  }

  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }

  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null;
  }

  removeItem(key: string): void {
    this.map.delete(key);
  }

  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

const room = (index: number) => `rm_room${index}`;
const actor = (index: number) => `usr_actor${index}`;

beforeEach(() => {
  (globalThis as unknown as { localStorage: Storage }).localStorage =
    new MemoryStorage() as unknown as Storage;
});

afterEach(() => {
  delete (globalThis as unknown as { localStorage?: Storage }).localStorage;
});

describe('room tab collection', () => {
  test('按打开顺序追加，重复打开只视为成功', () => {
    const first = addRoomTab([], room(1));
    expect(first.opened).toBe(true);
    expect(first.tabs).toEqual([room(1)]);
    const second = addRoomTab(first.tabs, room(2));
    expect(second.tabs).toEqual([room(1), room(2)]);
    const again = addRoomTab(second.tabs, room(1));
    expect(again.opened).toBe(true);
    expect(again.tabs).toEqual([room(1), room(2)]);
  });

  test('上限 12：第 13 个拒绝打开且不淘汰旧 Tab', () => {
    const tabs = Array.from({ length: ROOM_TABS_LIMIT }, (_, index) => room(index));
    const rejected = addRoomTab(tabs, room(99));
    expect(rejected.opened).toBe(false);
    expect(rejected.tabs).toEqual(tabs);
    expect(addRoomTab(tabs, room(0)).opened).toBe(true);
  });

  test('非法 room_id 与重复项在归一化时丢弃', () => {
    expect(normalizeRoomTabs(['rm_ok', 'bad', 42, 'rm_ok', 'rm_with-dash_1'])).toEqual([
      'rm_ok',
      'rm_with-dash_1',
    ]);
    expect(normalizeRoomTabs('rm_ok')).toEqual([]);
    expect(normalizeRoomTabs(Array.from({ length: 20 }, (_, index) => room(index)))).toHaveLength(
      ROOM_TABS_LIMIT,
    );
  });

  test('关闭后台 Tab 不产生导航目标，关闭当前 Tab 右邻优先再左邻', () => {
    const tabs = [room(1), room(2), room(3)];
    expect(nextTabAfterClose(tabs, room(2), room(2))).toBe(room(3));
    expect(nextTabAfterClose(tabs, room(3), room(3))).toBe(room(2));
    expect(nextTabAfterClose(tabs, room(1), room(1))).toBe(room(2));
    expect(nextTabAfterClose(tabs, room(2), room(3))).toBeNull();
    expect(nextTabAfterClose([room(1)], room(1), room(1))).toBeNull();
  });

  test('删除只移除目标，不改变其他项顺序', () => {
    const tabs = [room(1), room(2), room(3)];
    expect(removeRoomTab(tabs, room(2))).toEqual([room(1), room(3)]);
    expect(removeRoomTab(tabs, room(9))).toBe(tabs);
  });

  test('按 actor 隔离并保留其他 actor 的切片', () => {
    writeRoomTabs(actor(1), [room(1), room(2)]);
    writeRoomTabs(actor(2), [room(3)]);
    expect(readRoomTabs(actor(1))).toEqual([room(1), room(2)]);
    expect(readRoomTabs(actor(2))).toEqual([room(3)]);
    const stored = JSON.parse(localStorage.getItem(ROOM_TABS_KEY) ?? '{}') as {
      byActor: Record<string, { tabs: string[] }>;
    };
    expect(Object.keys(stored.byActor).sort()).toEqual([actor(1), actor(2)]);
    expect(JSON.stringify(stored)).not.toContain('title');
  });

  test('损坏 JSON、非法 actor 与旧格式回退空集合', () => {
    localStorage.setItem(ROOM_TABS_KEY, '{not-json');
    expect(readRoomTabs(actor(1))).toEqual([]);
    expect(readRoomTabs(null)).toEqual([]);
    expect(readRoomTabs('bad actor')).toEqual([]);
    localStorage.setItem(
      ROOM_TABS_KEY,
      JSON.stringify({ byActor: { [actor(1)]: { tabs: ['rm_ok', 'nope'] } } }),
    );
    expect(readRoomTabs(actor(1))).toEqual(['rm_ok']);
  });

  test('写入时过滤非法值与超限项', () => {
    writeRoomTabs(actor(1), ['rm_a', 'rm_a', 'invalid', ...Array.from({ length: 15 }, (_, i) => room(i))]);
    expect(readRoomTabs(actor(1))).toHaveLength(ROOM_TABS_LIMIT);
    expect(readRoomTabs(actor(1))[0]).toBe('rm_a');
  });
});

describe('workspace pane preference', () => {
  test('默认沿用 files-open 的旧默认值', () => {
    expect(readWorkspacePanePreference()).toEqual({ open: true, tab: 'files' });
    localStorage.setItem(LEGACY_FILES_OPEN_KEY, '0');
    expect(readWorkspacePanePreference()).toEqual({ open: false, tab: 'files' });
  });

  test('旧键迁移：board-open 优先于 files-open', () => {
    localStorage.setItem(LEGACY_FILES_OPEN_KEY, '1');
    localStorage.setItem(LEGACY_BOARD_OPEN_KEY, '1');
    expect(readWorkspacePanePreference()).toEqual({ open: true, tab: 'board' });
    localStorage.setItem(LEGACY_BOARD_OPEN_KEY, '0');
    expect(readWorkspacePanePreference()).toEqual({ open: true, tab: 'files' });
  });

  test('新键优先于旧键，并接受只有 tab 的旧新键格式', () => {
    localStorage.setItem(LEGACY_BOARD_OPEN_KEY, '1');
    localStorage.setItem(WORKSPACE_PANE_KEY, JSON.stringify({ tab: 'members' }));
    expect(readWorkspacePanePreference()).toEqual({ open: true, tab: 'members' });
    localStorage.setItem(WORKSPACE_PANE_KEY, JSON.stringify({ open: false, tab: 'board' }));
    expect(readWorkspacePanePreference()).toEqual({ open: false, tab: 'board' });
  });

  test('损坏的新键回退旧键', () => {
    localStorage.setItem(WORKSPACE_PANE_KEY, JSON.stringify({ tab: 'unknown' }));
    localStorage.setItem(LEGACY_BOARD_OPEN_KEY, '1');
    expect(readWorkspacePanePreference()).toEqual({ open: true, tab: 'board' });
  });

  test('写 files/board 双写旧键，members/关闭把旧键置 0', () => {
    writeWorkspacePanePreference({ open: true, tab: 'files' });
    expect(localStorage.getItem(LEGACY_FILES_OPEN_KEY)).toBe('1');
    expect(localStorage.getItem(LEGACY_BOARD_OPEN_KEY)).toBe('0');

    writeWorkspacePanePreference({ open: true, tab: 'board' });
    expect(localStorage.getItem(LEGACY_FILES_OPEN_KEY)).toBe('0');
    expect(localStorage.getItem(LEGACY_BOARD_OPEN_KEY)).toBe('1');

    writeWorkspacePanePreference({ open: true, tab: 'members' });
    expect(localStorage.getItem(LEGACY_FILES_OPEN_KEY)).toBe('0');
    expect(localStorage.getItem(LEGACY_BOARD_OPEN_KEY)).toBe('0');

    writeWorkspacePanePreference({ open: false, tab: 'files' });
    expect(localStorage.getItem(LEGACY_FILES_OPEN_KEY)).toBe('0');
    expect(localStorage.getItem(LEGACY_BOARD_OPEN_KEY)).toBe('0');
    expect(JSON.parse(localStorage.getItem(WORKSPACE_PANE_KEY) ?? '{}')).toEqual({
      open: false,
      tab: 'files',
    });
  });

  test('可用 Tab 随房间类型收窄', () => {
    expect(availableWorkspaceTabs('group')).toEqual(['board', 'files', 'members']);
    expect(availableWorkspaceTabs('direct')).toEqual(['files']);
    expect(availableWorkspaceTabs(null)).toEqual([]);
  });
});
