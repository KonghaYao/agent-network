import { useState } from 'react';
import { Inbox, Menu, MessagesSquare } from 'lucide-react';
import { useOutletContext } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { InboxButton } from '../components/inbox-button';
import { InboxPanel } from '../components/inbox-panel';
import { RoomList } from '../components/room-list';

export interface AppShellOutletContext {
  readonly openNav: () => void;
}

/**
 * Desktop: the workspace sidebar already lists conversations, so this route is
 * an empty state. Mobile: the sidebar is off-canvas, so the full list lives
 * here and the chat route takes over as a single column.
 */
export function MessagesPage() {
  const context = useOutletContext<AppShellOutletContext | null>();
  const [inboxOpen, setInboxOpen] = useState(false);

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b px-2 min-[900px]:hidden">
        {context === null ? null : (
          <Button variant="ghost" size="icon-sm" onClick={context.openNav} aria-label="打开主导航">
            <Menu />
          </Button>
        )}
        <h1 className="text-sm font-semibold">消息</h1>
        <InboxButton
          className="ml-auto"
          onClick={() => {
            setInboxOpen(true);
          }}
        />
      </header>

      <div className="min-h-0 flex-1 min-[900px]:hidden">
        <RoomList />
      </div>

      <div className="hidden min-h-0 flex-1 place-items-center px-8 py-12 text-center min-[900px]:grid">
        <div className="max-w-sm">
          <div className="mx-auto grid size-12 place-items-center rounded-xl border bg-card text-muted-foreground shadow-xs">
            <MessagesSquare className="size-5" aria-hidden="true" />
          </div>
          <h2 className="mt-4 text-base font-semibold">选择一个会话</h2>
          <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
            从左侧会话列表打开房间，阅读历史并发送消息、附件与 Agent 请求。
          </p>
          <Button
            variant="outline"
            size="sm"
            className="mt-4"
            onClick={() => {
              setInboxOpen(true);
            }}
          >
            <Inbox />
            打开收件箱
          </Button>
        </div>
      </div>

      <InboxPanel open={inboxOpen} onOpenChange={setInboxOpen} />
    </div>
  );
}
