import { useState } from 'react';
import { Link } from 'react-router-dom';
import { CalendarClock, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { useMeetings, useEligibleAgents } from '../hooks/use-meetings';
import type { MeetingView } from '../api/types';
import { ApiError } from '@/lib/api/types';
import { CreateMeetingDialog } from './create-meeting-dialog';
import { EndMeetingDialog } from './end-meeting-dialog';

function errorText(error: Error): string {
  return error instanceof ApiError ? `${error.code}: ${error.message}` : error.message;
}

function MeetingList({
  parentRoomId,
  status,
  noAgents,
}: {
  parentRoomId: string;
  status: 'active' | 'archived';
  noAgents: boolean;
}) {
  const query = useMeetings(parentRoomId, status);
  const meetings = query.data?.pages.flatMap((page) => page.meetings) ?? [];

  if (query.isPending) {
    return (
      <div className="grid gap-3 p-4" data-testid="meetings-loading" aria-busy="true">
        <Skeleton className="h-16 rounded-lg" />
        <Skeleton className="h-16 rounded-lg" />
      </div>
    );
  }

  if (query.isError && meetings.length === 0) {
    return (
      <div className="p-5 text-center" role="alert" data-testid="meetings-error">
        <p className="text-sm text-destructive">{errorText(query.error)}</p>
        <Button variant="outline" size="sm" className="mt-3" onClick={() => void query.refetch()}>
          <RefreshCw />
          重试
        </Button>
      </div>
    );
  }

  if (meetings.length === 0) {
    return (
      <div className="grid gap-2 p-8 text-center" data-testid="meetings-empty">
        <p className="text-sm text-muted-foreground">
          还没有会议。发起一场，把群里的 Agent 拉进来。
        </p>
        {noAgents ? (
          <p className="text-xs text-muted-foreground">
            群里还没有 Agent，先邀请 Agent 再加入会议。
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <div className="grid min-w-0 gap-2 overflow-y-auto p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
      {meetings.map((meeting) => (
        <MeetingItem key={meeting.id} meeting={meeting} />
      ))}
      {query.isFetchNextPageError ? (
        <div className="rounded-lg border border-dashed p-3 text-center" role="alert">
          <p className="text-xs text-destructive">加载更多失败：{errorText(query.error)}</p>
          <Button
            variant="ghost"
            size="sm"
            className="mt-1"
            onClick={() => void query.fetchNextPage()}
          >
            重试
          </Button>
        </div>
      ) : query.hasNextPage ? (
        <Button
          variant="ghost"
          size="sm"
          disabled={query.isFetchingNextPage}
          onClick={() => void query.fetchNextPage()}
        >
          {query.isFetchingNextPage ? '加载中…' : '加载更多'}
        </Button>
      ) : null}
    </div>
  );
}

function summaryLabel(meeting: MeetingView): string {
  if (meeting.summary.status === 'failed') return '纪要失败';
  if (meeting.summary.status === 'ready') {
    return meeting.summary.storage === 'library' ? '纪要已生成' : '纪要已生成（内联）';
  }
  return '纪要生成中';
}

function MeetingItem({ meeting }: { meeting: MeetingView }) {
  const archived = meeting.status === 'archived';
  const [endOpen, setEndOpen] = useState(false);
  return (
    <>
      <article
        className="flex min-w-0 flex-wrap items-center gap-3 rounded-lg border p-3"
        data-testid={`meeting-item-${meeting.id}`}
      >
        <span
          className={`size-2 shrink-0 rounded-full ${archived ? 'bg-muted-foreground' : 'bg-emerald-500'}`}
          aria-hidden="true"
        />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium" title={meeting.title}>
            {meeting.title}
          </p>
          <p className="text-xs text-muted-foreground">
            {new Date(meeting.startedAt).toLocaleString()} · {meeting.participantCount} 位参与者
            {archived ? ` · ${summaryLabel(meeting)}` : ''}
            {!archived && meeting.unreadCount > 0 ? ` · ${meeting.unreadCount} 条未读` : ''}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap justify-end gap-1">
          {archived ? (
            <>
              <Button asChild size="sm" variant="outline">
                <Link to={`/meetings/${meeting.id}`}>查看纪要</Link>
              </Button>
              {meeting.capabilities.canReadTranscript ? (
                <Button asChild size="sm" variant="ghost">
                  <Link to={`/meetings/${meeting.id}`}>查看对话</Link>
                </Button>
              ) : null}
            </>
          ) : (
            <>
              <Button asChild size="sm" variant="outline">
                <Link to={`/meetings/${meeting.id}`}>进入</Link>
              </Button>
              {meeting.capabilities.canEnd ? (
                <Button size="sm" variant="ghost" onClick={() => setEndOpen(true)}>
                  结束
                </Button>
              ) : null}
            </>
          )}
        </div>
      </article>
      {endOpen ? (
        <EndMeetingDialog
          meeting={{ id: meeting.id, title: meeting.title }}
          open
          onOpenChange={setEndOpen}
        />
      ) : null}
    </>
  );
}

export function MeetingsPanel({
  parentRoomId,
  parentRoomTitle,
  open,
  onOpenChange,
}: {
  parentRoomId: string;
  parentRoomTitle: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [createOpen, setCreateOpen] = useState(false);
  const [tab, setTab] = useState('active');
  const eligible = useEligibleAgents(parentRoomId);

  return (
    <>
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent
          side="right"
          className="w-full max-w-none gap-0 p-0 sm:max-w-md"
          data-testid="meetings-panel"
        >
          <SheetHeader className="shrink-0 border-b pr-12">
            <div className="flex items-center justify-between gap-3">
              <SheetTitle>会议</SheetTitle>
              <Button size="sm" onClick={() => setCreateOpen(true)}>
                发起会议
              </Button>
            </div>
            <SheetDescription>群内进行中和已归档的会议</SheetDescription>
          </SheetHeader>
          <Tabs value={tab} onValueChange={setTab} className="flex min-h-0 flex-1 flex-col">
            <TabsList className="mx-4 mt-3 grid shrink-0 grid-cols-2">
              <TabsTrigger value="active">进行中</TabsTrigger>
              <TabsTrigger value="archived">已归档</TabsTrigger>
            </TabsList>
            <TabsContent value="active" className="min-h-0 flex-1">
              <MeetingList
                parentRoomId={parentRoomId}
                status="active"
                noAgents={!eligible.isPending && eligible.data?.length === 0}
              />
            </TabsContent>
            <TabsContent value="archived" className="min-h-0 flex-1">
              <MeetingList
                parentRoomId={parentRoomId}
                status="archived"
                noAgents={!eligible.isPending && eligible.data?.length === 0}
              />
            </TabsContent>
          </Tabs>
        </SheetContent>
      </Sheet>
      {createOpen ? (
        <CreateMeetingDialog
          parentRoomId={parentRoomId}
          parentRoomTitle={parentRoomTitle}
          open={createOpen}
          onOpenChange={setCreateOpen}
          onViewActive={() => {
            setTab('active');
            setCreateOpen(false);
          }}
          onCreated={() => {
            onOpenChange(false);
          }}
        />
      ) : null}
    </>
  );
}

export function MeetingsButton({
  parentRoomId,
  parentRoomTitle,
}: {
  parentRoomId: string;
  parentRoomTitle: string;
}) {
  const [open, setOpen] = useState(false);
  const active = useMeetings(parentRoomId, 'active');
  const activeCount = active.data?.pages.flatMap((page) => page.meetings).length ?? 0;
  return (
    <>
      <Button variant="ghost" size="sm" onClick={() => setOpen(true)} aria-label="会议">
        <CalendarClock />
        <span className="hidden sm:inline">会议</span>
        {activeCount > 0 ? <Badge variant="muted">{activeCount}</Badge> : null}
      </Button>
      {open ? (
        <MeetingsPanel
          parentRoomId={parentRoomId}
          parentRoomTitle={parentRoomTitle}
          open={open}
          onOpenChange={setOpen}
        />
      ) : null}
    </>
  );
}
