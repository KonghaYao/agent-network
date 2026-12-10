import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { ApiError } from '@/lib/api/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { sendMessage } from '@/features/messages/api';
import { useEligibleAgents } from '../hooks/use-meetings';
import { useMeetingMutations } from '../hooks/use-meeting-mutations';
import type { MeetingDetailView } from '../api/types';

const TITLE_MAX = 200;
const TOPIC_MAX = 20_000;

function defaultMeetingTitle(parentRoomTitle: string, now = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  const mmdd = `${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const hhmm = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
  return `${parentRoomTitle} 会议 · ${mmdd} ${hhmm}`;
}

interface CreateMeetingDialogProps {
  readonly parentRoomId: string;
  readonly parentRoomTitle: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onCreated?: (meeting: MeetingDetailView) => void;
  readonly onViewActive?: () => void;
}

export function CreateMeetingDialog({
  parentRoomId,
  parentRoomTitle,
  open,
  onOpenChange,
  onCreated,
  onViewActive,
}: CreateMeetingDialogProps) {
  const agents = useEligibleAgents(parentRoomId);
  const mutations = useMeetingMutations();
  const navigate = useNavigate();
  const [title, setTitle] = useState(() => defaultMeetingTitle(parentRoomTitle));
  const [topic, setTopic] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const error = mutations.create.error;
  const limitError = error instanceof ApiError && error.code === 'LIMIT';
  const matching = (agents.data ?? []).filter((agent) =>
    agent.displayName.toLocaleLowerCase('zh-CN').includes(search.trim().toLocaleLowerCase('zh-CN')),
  );
  const noAgents = !agents.isPending && !agents.isError && (agents.data?.length ?? 0) === 0;
  const invalidSelection = selected.length < 1 || selected.length > 8;
  const invalidTitle = title.trim().length === 0 || title.length > TITLE_MAX;

  async function submit(event?: FormEvent) {
    event?.preventDefault();
    if (invalidSelection || invalidTitle) return;
    try {
      const meeting = await mutations.create.mutateAsync({
        parentRoomId,
        title: title.trim(),
        participantUserIds: selected,
        requestId: crypto.randomUUID(),
      });
      if (topic.trim().length > 0) {
        try {
          await sendMessage(meeting.roomId, {
            requestId: crypto.randomUUID(),
            clientMessageId: crypto.randomUUID(),
            body: topic.trim(),
            bodyFormat: 'markdown',
            targets: selected.map((userId) => ({ userId, invoke: true })),
          });
        } catch (sendError) {
          toast.error(
            sendError instanceof Error
              ? `会议已创建，但议题发送失败：${sendError.message}`
              : '会议已创建，但议题发送失败。',
          );
        }
      }
      onCreated?.(meeting);
      await navigate(`/meetings/${meeting.id}`);
      onOpenChange(false);
    } catch {
      // The mutation error below is the BFF response, kept verbatim.
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto" data-testid="create-meeting">
        <DialogHeader>
          <DialogTitle>发起会议</DialogTitle>
          <DialogDescription>选择参与会议的 Agent，会议仅对参与者开放。</DialogDescription>
        </DialogHeader>
        <form className="grid gap-3" onSubmit={(event) => void submit(event)}>
          <label className="grid gap-1 text-xs font-medium" htmlFor="meeting-title">
            标题
            <Input
              id="meeting-title"
              value={title}
              maxLength={TITLE_MAX}
              placeholder="会议标题"
              onChange={(event) => setTitle(event.target.value)}
            />
          </label>
          <div className="grid gap-1">
            <Input
              value={search}
              placeholder="搜索 Agent"
              aria-label="搜索 Agent"
              onChange={(event) => setSearch(event.target.value)}
            />
            <div className="max-h-48 min-w-0 overflow-y-auto rounded-md border p-2">
              {agents.isPending ? (
                <div className="grid gap-2" data-testid="eligible-agents-loading">
                  <Skeleton className="h-7" />
                  <Skeleton className="h-7" />
                </div>
              ) : agents.isError ? (
                <div role="alert" className="text-sm text-destructive">
                  <p>{agents.error.message}</p>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="mt-2"
                    onClick={() => void agents.refetch()}
                  >
                    重试
                  </Button>
                </div>
              ) : noAgents ? (
                <p className="px-1 py-2 text-xs text-muted-foreground">
                  群里还没有 Agent，先邀请 Agent 再加入会议。
                </p>
              ) : matching.length === 0 ? (
                <p className="px-1 py-2 text-xs text-muted-foreground">没有匹配的 Agent。</p>
              ) : (
                matching.map((agent) => {
                  const checked = selected.includes(agent.userId);
                  return (
                    <label
                      key={agent.userId}
                      className="flex items-center gap-2 rounded px-2 py-2 text-sm hover:bg-muted"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={!checked && selected.length >= 8}
                        onChange={() =>
                          setSelected((current) =>
                            current.includes(agent.userId)
                              ? current.filter((id) => id !== agent.userId)
                              : [...current, agent.userId],
                          )
                        }
                      />
                      {agent.displayName}
                    </label>
                  );
                })
              )}
            </div>
            <p className="text-xs text-muted-foreground">已选择 {selected.length}/8 位 Agent</p>
          </div>
          <label className="grid gap-1 text-xs font-medium" htmlFor="meeting-topic">
            议题或开场消息（可选）
            <textarea
              id="meeting-topic"
              className="min-h-20 resize-y rounded-md border bg-background p-2 text-sm"
              maxLength={TOPIC_MAX}
              value={topic}
              placeholder="创建后自动发送给全部参与 Agent"
              onChange={(event) => setTopic(event.target.value)}
            />
          </label>
          <p className="text-xs leading-relaxed text-muted-foreground">
            会议对话仅参与者可见；结束后不可再发言；纪要会写入项目资料库（如已关联项目）。
          </p>
          {limitError ? (
            <div
              className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm"
              role="alert"
              data-testid="meeting-limit-error"
            >
              <p className="font-medium text-destructive">进行中的会议已达上限（5 场）。</p>
              <p className="mt-1 text-xs text-muted-foreground">请先结束一场会议。</p>
              {onViewActive ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="mt-2"
                  onClick={() => {
                    onViewActive();
                    onOpenChange(false);
                  }}
                >
                  查看进行中
                </Button>
              ) : null}
            </div>
          ) : error ? (
            <p role="alert" className="text-sm text-destructive">
              {error instanceof ApiError ? `${error.code}: ${error.message}` : error.message}
            </p>
          ) : null}
          <DialogFooter className="gap-2 sm:gap-0">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              取消
            </Button>
            <Button
              type="submit"
              disabled={mutations.create.isPending || invalidSelection || invalidTitle || noAgents}
            >
              {mutations.create.isPending ? '创建中…' : '创建会议'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
