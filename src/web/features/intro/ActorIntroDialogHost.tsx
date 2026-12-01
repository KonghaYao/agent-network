import { lazy, Suspense, useCallback, useEffect, useRef } from 'react';

import { useActorIntroPanel } from './intro-store';

const ActorIntroDialog = lazy(() =>
  import('./ActorIntroDialog').then((module) => ({ default: module.ActorIntroDialog })),
);

interface RestoreTarget {
  returnFocus?: (() => HTMLElement | null) | null;
  fallbackFocus?: (() => HTMLElement | null) | null;
}

/** 全局只挂一次；侧栏、direct 菜单与群成员都通过 store 打开同一资料卡。 */
export function ActorIntroDialogHost() {
  const target = useActorIntroPanel((state) => state.target);
  const returnFocus = useActorIntroPanel((state) => state.returnFocus);
  const fallbackFocus = useActorIntroPanel((state) => state.fallbackFocus);
  const restoreRef = useRef<RestoreTarget>({});

  useEffect(() => {
    if (target) restoreRef.current = { returnFocus, fallbackFocus };
  }, [fallbackFocus, returnFocus, target]);

  const close = useCallback(() => {
    const restore = restoreRef.current;
    useActorIntroPanel.getState().close();
    // 菜单项/群成员弹窗可能在打开资料卡时卸载；先尝试原触发元素，再退回稳定入口。
    requestAnimationFrame(() => {
      const preferred = restore.returnFocus?.() ?? null;
      const next = preferred?.isConnected ? preferred : restore.fallbackFocus?.() ?? null;
      if (next?.isConnected) next.focus();
    });
  }, []);

  if (!target) return null;
  return (
    <Suspense fallback={null}>
      <ActorIntroDialog key={target.actor_id} target={target} onClose={close} />
    </Suspense>
  );
}
