import { create } from 'zustand';

/** 资料卡目标只保留定位字段；权限始终由服务端工具判定。 */
export interface ActorIntroTarget {
  actor_id: string;
  name: string;
}

export interface ActorIntroOpenOptions {
  /** 关闭后优先归还的触发元素；可能随菜单/成员弹窗卸载。 */
  returnFocus?: () => HTMLElement | null;
  /** 触发元素已卸载时的稳定落点。 */
  fallbackFocus?: () => HTMLElement | null;
}

interface ActorIntroPanelState {
  target: ActorIntroTarget | null;
  returnFocus: (() => HTMLElement | null) | null;
  fallbackFocus: (() => HTMLElement | null) | null;
  open: (target: ActorIntroTarget, options?: ActorIntroOpenOptions) => void;
  /** 在自己的资料卡里点进 owned Agent；保留原入口的焦点归还路径。 */
  switchTo: (target: ActorIntroTarget) => void;
  close: () => void;
}

/**
 * 资料卡是跨页面单例浮层：侧栏、direct 会话与群成员只负责写入目标。
 * store 不持久化，也不保存 token 或服务端数据。
 */
export const useActorIntroPanel = create<ActorIntroPanelState>((set) => ({
  target: null,
  returnFocus: null,
  fallbackFocus: null,
  open: (target, options = {}) =>
    set({
      target,
      returnFocus: options.returnFocus ?? null,
      fallbackFocus: options.fallbackFocus ?? null,
    }),
  switchTo: (target) => set({ target }),
  close: () => set({ target: null, returnFocus: null, fallbackFocus: null }),
}));

export function openActorIntro(
  target: ActorIntroTarget,
  options?: ActorIntroOpenOptions,
): void {
  useActorIntroPanel.getState().open(target, options);
}

export function switchActorIntro(target: ActorIntroTarget): void {
  useActorIntroPanel.getState().switchTo(target);
}
