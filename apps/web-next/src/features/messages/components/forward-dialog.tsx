import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { forwardBodyError, FORWARD_NOTE_MAX } from '../lib/forward';
import { buildForwardBody } from '../lib/forward';
import { describeMessageError } from '../lib/message-errors';
import { getRoomTitle, ROOM_LIST_LIMIT, roomsQueryOptions } from '../api/rooms';
import { sendMessage } from '../api/messages';
import { queryKeys } from '@/lib/query/keys';
import type { NetworkRoomSummary } from '@/lib/api/types';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils/cn';
import { toast } from 'sonner';
import type { ChatMessage } from '../api/types';

interface ForwardDialogProps {
  readonly open: boolean;
  readonly message: ChatMessage | null;
  readonly senderLabel: string;
  readonly sourceRoomId: string;
  readonly onOpenChange: (open: boolean) => void;
}

function describeForwardError(error: unknown): string {
  const described = describeMessageError(error);
  if (described.status === 403) {
    return '无法转发到该会话：你当前没有发言权限，或该群仅群主/管理员可发言。';
  }
  if (described.status === 404) {
    return '目标会话不存在，或你已不在成员列表中。';
  }
  return described.message;
}

function matchesQuery(room: NetworkRoomSummary, query: string): boolean {
  if (query.length === 0) return true;
  return `${getRoomTitle(room)} ${room.lastMessagePreview ?? ''}`
    .toLocaleLowerCase('zh-CN')
    .includes(query);
}

export function ForwardDialog({
  open,
  message,
  senderLabel,
  sourceRoomId,
  onOpenChange,
}: ForwardDialogProps) {
  const queryClient = useQueryClient();
  const rooms = useQuery({ ...roomsQueryOptions, enabled: open });
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const body = useMemo(
    () => (message === null ? '' : buildForwardBody({ message, senderLabel, note })),
    [message, note, senderLabel],
  );
  const bodyError = forwardBodyError(body);

  const roomsToShow = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase('zh-CN');
    return (rooms.data?.rooms ?? []).filter(
      (room) => room.id !== sourceRoomId && room.status === 'active' && matchesQuery(room, needle),
    );
  }, [query, rooms.data?.rooms, sourceRoomId]);

  const selectedRoom = roomsToShow.find((room) => room.id === selectedId) ?? null;

  const submit = async () => {
    if (busy || message === null || selectedRoom === null) return;
    if (bodyError !== null) {
      setError(bodyError);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await sendMessage(selectedRoom.id, {
        requestId: crypto.randomUUID(),
        clientMessageId: crypto.randomUUID(),
        body,
        bodyFormat: 'text',
      });
      toast.success(`已转发到 ${getRoomTitle(selectedRoom)}`);
      void queryClient.invalidateQueries({ queryKey: queryKeys.messages.room(selectedRoom.id) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.rooms.list(ROOM_LIST_LIMIT) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.rooms.detail(selectedRoom.id) });
      onOpenChange(false);
    } catch (sendError) {
      setError(describeForwardError(sendError));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (!busy ? onOpenChange(next) : undefined)}>
      <DialogContent className="max-w-lg" data-testid="forward-dialog">
        <DialogHeader>
          <DialogTitle>转发消息</DialogTitle>
          <DialogDescription>
            选择目标会话。转发只发送文本，不会唤醒 Agent；附件不会跨会话复制。
          </DialogDescription>
        </DialogHeader>

        {message !== null && message.attachments.length > 0 ? (
          <p
            className="rounded-md border border-amber-300/60 bg-amber-50 px-3 py-2 text-[11px] text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200"
            data-testid="forward-attachment-notice"
          >
            原消息含 {message.attachments.length} 个附件；本次只转发文本，附件不会随消息复制。
          </p>
        ) : null}

        <Input
          type="search"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
          }}
          placeholder="搜索会话"
          aria-label="搜索转发目标会话"
          className="h-9 bg-muted/40"
        />

        <div
          role="listbox"
          aria-label="选择转发目标会话"
          className="scrollbar-subtle max-h-56 min-h-16 overflow-y-auto rounded-lg border"
        >
          {rooms.isPending ? (
            <p className="px-3 py-4 text-center text-xs text-muted-foreground">正在加载会话…</p>
          ) : rooms.isError ? (
            <div className="space-y-2 px-3 py-4 text-center text-xs text-muted-foreground">
              <p>无法加载会话</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void rooms.refetch()}
              >
                重试
              </Button>
            </div>
          ) : roomsToShow.length === 0 ? (
            <p className="px-3 py-4 text-center text-xs text-muted-foreground">没有可转发的会话</p>
          ) : (
            roomsToShow.map((room) => {
              const selected = room.id === selectedId;
              return (
                <button
                  key={room.id}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  data-testid={`forward-room-${room.id}`}
                  onClick={() => {
                    setSelectedId(room.id);
                    setError(null);
                  }}
                  className={cn(
                    'flex w-full items-center gap-2 border-b px-3 py-2 text-left text-xs last:border-b-0',
                    selected ? 'bg-primary/10 text-foreground' : 'hover:bg-muted/50',
                  )}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{getRoomTitle(room)}</span>
                    <span className="block truncate text-[10px] text-muted-foreground">
                      {room.kind === 'group' ? '群聊' : '私聊'}
                      {room.lastMessagePreview === null ? '' : ` · ${room.lastMessagePreview}`}
                    </span>
                  </span>
                  {room.unreadCount > 0 ? (
                    <span className="rounded-full bg-rose-500 px-1.5 text-[9px] text-white">
                      {room.unreadCount}
                    </span>
                  ) : null}
                </button>
              );
            })
          )}
        </div>

        <label className="block space-y-1 text-xs">
          <span className="font-medium">说明（可选）</span>
          <textarea
            value={note}
            maxLength={FORWARD_NOTE_MAX}
            onChange={(event) => {
              setNote(event.target.value);
            }}
            rows={2}
            placeholder="补充一句转发原因"
            className="w-full resize-none rounded-md border bg-background px-2 py-1.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/30"
            data-testid="forward-note"
          />
        </label>

        <div className="rounded-lg border bg-muted/30 px-3 py-2">
          <p className="mb-1 text-[10px] font-medium text-muted-foreground">发送内容预览</p>
          <pre
            className="max-h-28 overflow-y-auto text-[11px] break-words whitespace-pre-wrap text-foreground/80"
            data-testid="forward-preview"
          >
            {body}
          </pre>
        </div>

        {error === null ? null : (
          <p className="text-[11px] text-destructive" role="alert" data-testid="forward-error">
            {error}
          </p>
        )}

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => {
              onOpenChange(false);
            }}
          >
            取消
          </Button>
          <Button
            type="button"
            disabled={busy || selectedRoom === null || bodyError !== null}
            onClick={() => {
              void submit();
            }}
            data-testid="forward-submit"
          >
            {busy ? '转发中…' : '转发'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
