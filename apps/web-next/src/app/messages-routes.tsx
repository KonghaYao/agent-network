import { lazy, Suspense } from 'react';
import { LoaderCircle } from 'lucide-react';

const MessagesPage = lazy(async () => {
  const module = await import('@/features/messages/pages/messages-page');
  return { default: module.MessagesPage };
});

const RoomPage = lazy(async () => {
  const module = await import('@/features/messages/pages/room-page');
  return { default: module.RoomPage };
});

function MessagesRouteFallback() {
  return (
    <div
      className="flex h-full min-h-0 flex-col items-center justify-center gap-3 bg-muted/20 p-8 text-center"
      aria-busy="true"
    >
      <LoaderCircle className="size-5 animate-spin text-muted-foreground" aria-hidden="true" />
      <p className="text-xs text-muted-foreground">正在加载消息模块…</p>
    </div>
  );
}

export function MessagesRoute() {
  return (
    <Suspense fallback={<MessagesRouteFallback />}>
      <MessagesPage />
    </Suspense>
  );
}

export function RoomRoute() {
  return (
    <Suspense fallback={<MessagesRouteFallback />}>
      <RoomPage />
    </Suspense>
  );
}
