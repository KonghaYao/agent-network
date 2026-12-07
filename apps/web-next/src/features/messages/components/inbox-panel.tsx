import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Inbox as InboxIcon, RotateCcw } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { formatAbsoluteTime } from '@/lib/utils/format';
import { useInbox, useInboxPendingCount } from '../hooks/use-inbox';
import { useMyInvitations } from '../hooks/use-governance';
import type { InboxCategory, InboxEvent } from '../api/types';
import { deliveryStatusLabel, inboxEventTitle, truncateText } from '../lib/inbox-format';
import { MyInvitationsList } from './my-invitations-list';

type InboxTab = InboxCategory | 'invitations';

const TABS: readonly { readonly id: InboxTab; readonly label: string }[] = [
  { id: 'notification', label: '通知' },
  { id: 'pending', label: '待处理' },
  { id: 'receipt', label: '回执' },
  { id: 'all', label: '全部' },
  { id: 'invitations', label: '我的邀请' },
];

interface InboxPanelProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

function eventRoomId(event: InboxEvent): string | null {
  const value = event.payload.roomId;
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function eventMessageId(event: InboxEvent): string | null {
  const value = event.payload.messageId;
  return typeof value === 'string' && value.length > 0 ? value : null;
}

export function InboxPanel({ open, onOpenChange }: InboxPanelProps) {
  const navigate = useNavigate();
  const [tab, setTab] = useState<InboxTab>('pending');
  const pendingCount = useInboxPendingCount(open);
  const invitations = useMyInvitations(open);
  const activeCategory: InboxCategory = tab === 'invitations' ? 'all' : tab;
  const inbox = useInbox(activeCategory, open && tab !== 'invitations');

  const invitationCount = invitations.data?.length ?? 0;
  const pendingBadge = pendingCount.data ?? inbox.pendingCount;
  const events = useMemo(() => (tab === 'invitations' ? [] : inbox.events), [inbox.events, tab]);

  const openRoom = (roomId: string, messageId: string | null) => {
    onOpenChange(false);
    const suffix = messageId === null ? '' : `?message=${encodeURIComponent(messageId)}`;
    void navigate(`/messages/${encodeURIComponent(roomId)}${suffix}`);
  };

  const refresh = () => {
    void pendingCount.refetch();
    if (tab === 'invitations') {
      void invitations.refetch();
      return;
    }
    void inbox.refetch();
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[90dvh] w-[calc(100%-1.5rem)] max-w-none flex-col gap-3 p-4 sm:max-w-xl sm:p-5">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <InboxIcon className="size-4" aria-hidden="true" />
            收件箱
          </DialogTitle>
          <DialogDescription>
            人类只读视图：提示与回执来自 Agent 投递，处理动作由 Agent 宿主完成。
          </DialogDescription>
        </DialogHeader>

        <Tabs
          value={tab}
          onValueChange={(value) => {
            setTab(value as InboxTab);
          }}
          className="min-h-0 flex-1"
        >
          <TabsList
            className="scrollbar-subtle h-9 w-full justify-start overflow-x-auto"
            aria-label="收件箱分类"
          >
            {TABS.map((item) => (
              <TabsTrigger key={item.id} value={item.id} className="h-7 flex-none px-2 text-[11px]">
                {item.label}
                {item.id === 'pending' && pendingBadge > 0 ? (
                  <Badge variant="destructive" className="h-4 min-w-4 px-1 text-[9px]">
                    {pendingBadge > 99 ? '99+' : String(pendingBadge)}
                  </Badge>
                ) : null}
                {item.id === 'invitations' && invitationCount > 0 ? (
                  <Badge variant="secondary" className="h-4 min-w-4 px-1 text-[9px]">
                    {String(invitationCount)}
                  </Badge>
                ) : null}
              </TabsTrigger>
            ))}
          </TabsList>

          <div className="flex items-center justify-between pt-1">
            <p className="text-[11px] text-muted-foreground">
              {tab === 'invitations'
                ? '接受后会立即打开群聊'
                : inbox.isSuccess
                  ? `已加载 ${String(inbox.events.length)} 条`
                  : '按时间倒序展示'}
            </p>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-[11px]"
              onClick={refresh}
              disabled={tab !== 'invitations' && inbox.isFetching}
            >
              <RotateCcw
                className={tab !== 'invitations' && inbox.isFetching ? 'animate-spin' : ''}
              />
              刷新
            </Button>
          </div>

          <TabsContent value="invitations" className="min-h-0 flex-1 overflow-y-auto">
            <MyInvitationsList
              enabled={open && tab === 'invitations'}
              onOpenRoom={(roomId) => {
                openRoom(roomId, null);
              }}
            />
          </TabsContent>

          {(['notification', 'pending', 'receipt', 'all'] as const).map((category) => (
            <TabsContent
              key={category}
              value={category}
              className="min-h-0 flex-1 overflow-y-auto"
              data-testid={`inbox-tab-${category}`}
            >
              {tab !== category ? null : (
                <InboxEvents
                  category={category}
                  events={events}
                  pending={inbox.isPending}
                  error={inbox.isError ? '收件箱加载失败，请检查网络后重试。' : null}
                  capped={inbox.capped}
                  onRetry={() => void inbox.refetch()}
                  onOpenRoom={openRoom}
                />
              )}
            </TabsContent>
          ))}
        </Tabs>

        <p className="border-t pt-2 text-[10px] text-muted-foreground">
          {pendingBadge > 0 ? `待处理 ${String(pendingBadge)} 条 · ` : ''}
          只读视图 · 处理动作由 Agent 宿主完成
        </p>
      </DialogContent>
    </Dialog>
  );
}

interface InboxEventsProps {
  readonly category: InboxCategory;
  readonly events: readonly InboxEvent[];
  readonly pending: boolean;
  readonly error: string | null;
  readonly capped: boolean;
  readonly onRetry: () => void;
  readonly onOpenRoom: (roomId: string, messageId: string | null) => void;
}

function InboxEvents({
  category,
  events,
  pending,
  error,
  capped,
  onRetry,
  onOpenRoom,
}: InboxEventsProps) {
  if (pending) {
    return (
      <div className="space-y-2 py-2" aria-busy="true">
        <Skeleton className="h-16 w-full rounded-lg" />
        <Skeleton className="h-16 w-full rounded-lg" />
        <Skeleton className="h-16 w-full rounded-lg" />
      </div>
    );
  }

  if (error !== null) {
    return (
      <div className="py-10 text-center" role="alert">
        <p className="text-sm font-medium">收件箱加载失败</p>
        <p className="mt-1 text-xs text-muted-foreground">{error}</p>
        <Button variant="outline" size="sm" className="mt-3" onClick={onRetry}>
          <RotateCcw />
          重试
        </Button>
      </div>
    );
  }

  if (events.length === 0) {
    return (
      <div className="py-10 text-center">
        <div className="mx-auto grid size-11 place-items-center rounded-xl border bg-muted text-muted-foreground">
          <InboxIcon className="size-5" aria-hidden="true" />
        </div>
        <p className="mt-3 text-sm font-medium">这里还没有记录</p>
        <p className="mt-1 text-xs text-muted-foreground">
          {category === 'pending'
            ? '没有待 Agent 处理的请求。'
            : '收到处理请求或回执后会显示在这里。'}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-2 py-1">
      <ul className="space-y-1.5" aria-label="收件箱事件">
        {events.map((event) => {
          const roomId = eventRoomId(event);
          const messageId = eventMessageId(event);
          const status = deliveryStatusLabel(event.payload.status);
          return (
            <li
              key={event.id}
              className="rounded-lg border bg-card px-3 py-2.5"
              data-testid={`inbox-event-${event.id}`}
            >
              <div className="flex min-w-0 items-start gap-2">
                <span
                  className="mt-1.5 size-1.5 shrink-0 rounded-full bg-primary"
                  aria-hidden="true"
                />
                <div className="min-w-0 flex-1">
                  <p className="text-[12px] leading-snug font-medium">
                    {inboxEventTitle(event.type, roomId !== null)}
                  </p>
                  <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-muted-foreground">
                    <time dateTime={event.createdAt}>{formatAbsoluteTime(event.createdAt)}</time>
                    {status === null ? null : (
                      <Badge variant="muted" className="h-4 px-1.5 text-[9px] font-normal">
                        {status}
                      </Badge>
                    )}
                    <span className="truncate">seq {event.seq}</span>
                  </p>
                  {typeof event.payload.report === 'string' &&
                  event.payload.report.trim().length > 0 ? (
                    <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                      {truncateText(event.payload.report, 120)}
                    </p>
                  ) : null}
                  {roomId === null ? null : (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="mt-1 h-7 px-2 text-[11px]"
                      onClick={() => {
                        onOpenRoom(roomId, messageId);
                      }}
                      data-testid={`inbox-open-${event.id}`}
                    >
                      {messageId === null ? '打开会话' : '打开关联消息'}
                    </Button>
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
      {capped ? (
        <p className="px-1 text-[10px] text-muted-foreground">
          记录超过 2,000 条，已停止自动加载；当前只展示已读取的部分。
        </p>
      ) : null}
    </div>
  );
}
