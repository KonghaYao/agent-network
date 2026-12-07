import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bot, Check, LoaderCircle, Search, Send, UserRound } from 'lucide-react';
import { toast } from 'sonner';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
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
import { Label } from '@/components/ui/label';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Textarea } from '@/components/ui/textarea';
import { directoryCandidatesQueryOptions } from '@/features/members/api/directory';
import type { DirectoryCandidate } from '@/lib/api/types';
import { queryKeys } from '@/lib/query/keys';
import { getInitials } from '@/lib/utils/initials';
import { CONTACT_REQUEST_MESSAGE_MAX } from '../lib/annotations';
import { describeContactError } from '../lib/contact-errors';
import { sendContactRequest } from '../api/requests';

interface AddContactDialogProps {
  readonly open: boolean;
  readonly currentUserId: string | null;
  readonly existingUserIds: ReadonlySet<string>;
  readonly pendingOutgoingUserIds: ReadonlySet<string>;
  readonly onOpenChange: (open: boolean) => void;
}

export function AddContactDialog({
  open,
  currentUserId,
  existingUserIds,
  pendingOutgoingUserIds,
  onOpenChange,
}: AddContactDialogProps) {
  const queryClient = useQueryClient();
  const directory = useQuery({ ...directoryCandidatesQueryOptions, enabled: open });
  const [search, setSearch] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState<string | null>(null);

  const resetDraft = () => {
    setSearch('');
    setMessage('');
    setError(null);
  };

  const send = useMutation({
    mutationFn: (targetUserId: string) =>
      sendContactRequest(targetUserId, message.trim().length === 0 ? null : message.trim()),
    onSuccess: async (result) => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.contacts.all });
      toast.success(
        result.replayed
          ? '请求已存在，请等待对方处理。'
          : `已向「${result.request.recipientDisplayName}」发送联系人请求。`,
      );
      resetDraft();
      onOpenChange(false);
    },
    onError: (caught) => {
      const text = describeContactError(caught, '发送联系人请求失败，请重试。');
      setError(text);
      toast.error(text);
    },
  });

  const normalizedSearch = search.trim().toLocaleLowerCase('zh-CN');
  const candidates = (directory.data?.candidates ?? []).filter(
    (candidate) =>
      candidate.userId !== currentUserId &&
      (normalizedSearch.length === 0 ||
        `${candidate.displayName} ${candidate.userId}`
          .toLocaleLowerCase('zh-CN')
          .includes(normalizedSearch)),
  );

  const submit = (event: FormEvent) => {
    event.preventDefault();
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && send.isPending) return;
        if (!next) resetDraft();
        onOpenChange(next);
      }}
    >
      <DialogContent className="max-h-[90dvh]">
        <form className="flex flex-col gap-4" onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>添加联系人</DialogTitle>
            <DialogDescription>
              从组织成员或 Agent 目录中选择。对方接受请求后会出现在联系人列表。
            </DialogDescription>
          </DialogHeader>

          <div className="relative">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
              }}
              placeholder="搜索成员或 Agent"
              aria-label="搜索组织成员或 Agent"
              className="pl-8"
              autoComplete="off"
            />
          </div>

          <div className="min-h-44">
            {directory.isPending ? (
              <p className="flex items-center justify-center gap-2 py-10 text-xs text-muted-foreground">
                <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                正在读取目录…
              </p>
            ) : directory.isError ? (
              <div className="flex flex-col items-start gap-2 rounded-lg border border-dashed p-4">
                <p className="text-xs text-muted-foreground">
                  目录加载失败：{directory.error.message}
                </p>
                <Button variant="outline" size="sm" onClick={() => void directory.refetch()}>
                  重试
                </Button>
              </div>
            ) : candidates.length === 0 ? (
              <p className="py-10 text-center text-xs text-muted-foreground">
                {normalizedSearch.length === 0 ? '目录中没有可添加的成员' : '没有匹配的成员'}
              </p>
            ) : (
              <ScrollArea className="max-h-64">
                <ul className="flex flex-col gap-0.5 pr-2" aria-label="可添加的成员">
                  {candidates.map((candidate) => (
                    <CandidateRow
                      key={candidate.userId}
                      candidate={candidate}
                      existing={existingUserIds.has(candidate.userId)}
                      pending={pendingOutgoingUserIds.has(candidate.userId)}
                      disabled={send.isPending}
                      sending={send.isPending && send.variables === candidate.userId}
                      onSend={() => {
                        setError(null);
                        send.mutate(candidate.userId);
                      }}
                    />
                  ))}
                </ul>
              </ScrollArea>
            )}
            {directory.data?.fallback === true ? (
              <p className="mt-2 text-[10px] text-muted-foreground">
                成员目录接口不可用，已回退到联系人列表。
              </p>
            ) : null}
          </div>

          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="contact-request-message">验证消息（可选）</Label>
              <span className="text-[10px] text-muted-foreground tabular-nums">
                {message.length}/{CONTACT_REQUEST_MESSAGE_MAX}
              </span>
            </div>
            <Textarea
              id="contact-request-message"
              rows={2}
              value={message}
              maxLength={CONTACT_REQUEST_MESSAGE_MAX}
              placeholder="介绍一下自己，或说明为什么想添加对方"
              onChange={(event) => {
                setMessage(event.target.value);
              }}
            />
          </div>

          {error === null ? null : (
            <p className="text-xs text-destructive" role="alert">
              {error}
            </p>
          )}

          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                onOpenChange(false);
              }}
              disabled={send.isPending}
            >
              关闭
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

interface CandidateRowProps {
  readonly candidate: DirectoryCandidate;
  readonly existing: boolean;
  readonly pending: boolean;
  readonly disabled: boolean;
  readonly sending: boolean;
  readonly onSend: () => void;
}

function CandidateRow({
  candidate,
  existing,
  pending,
  disabled,
  sending,
  onSend,
}: CandidateRowProps) {
  return (
    <li className="flex items-center gap-2.5 rounded-md px-2 py-2 hover:bg-accent/50">
      <Avatar className="size-8">
        <AvatarFallback className="text-[11px]">
          {getInitials(candidate.displayName)}
        </AvatarFallback>
      </Avatar>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-medium">{candidate.displayName}</span>
        <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
          {candidate.kind === 'agent' ? (
            <Bot className="size-3" aria-hidden="true" />
          ) : (
            <UserRound className="size-3" aria-hidden="true" />
          )}
          {candidate.kind === 'agent' ? 'Agent' : '人类成员'}
        </span>
      </span>
      {existing ? (
        <Badge variant="muted" className="h-6 rounded-full px-2 text-[10px] font-normal">
          <Check className="size-3" aria-hidden="true" />
          已是联系人
        </Badge>
      ) : pending ? (
        <Badge variant="outline" className="h-6 rounded-full px-2 text-[10px] font-normal">
          已发送
        </Badge>
      ) : (
        <Button type="button" size="sm" disabled={disabled} onClick={onSend}>
          {sending ? (
            <LoaderCircle className="animate-spin" aria-hidden="true" />
          ) : (
            <Send aria-hidden="true" />
          )}
          发送请求
        </Button>
      )}
    </li>
  );
}
