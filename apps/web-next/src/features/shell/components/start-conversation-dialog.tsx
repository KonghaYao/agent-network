import { useDeferredValue, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { LoaderCircle, MessageSquarePlus, Search, UserRound } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Skeleton } from '@/components/ui/skeleton';
import { contactsQueryOptions } from '@/features/contacts/api';
import { createDirectRoom } from '@/features/messages/api';
import { describeActionError } from '@/features/shell/lib/errors';
import type { NetworkContact } from '@/lib/api/types';
import { queryKeys } from '@/lib/query/keys';
import { getInitials } from '@/lib/utils/initials';

interface StartConversationDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

export function StartConversationDialog({ open, onOpenChange }: StartConversationDialogProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search.trim().toLocaleLowerCase('zh-CN'));
  const contacts = useQuery({ ...contactsQueryOptions, enabled: open });

  const directMutation = useMutation({
    mutationFn: createDirectRoom,
    onSuccess: async (room, peerUserId) => {
      const contact = contacts.data?.contacts.find((item) => item.userId === peerUserId);
      closeAndReset();
      await queryClient.invalidateQueries({ queryKey: queryKeys.rooms.all });
      toast.success(
        contact === undefined ? '会话已打开' : `已打开与 ${contact.displayName} 的会话`,
      );
      await navigate(`/messages/${encodeURIComponent(room.id)}`);
    },
    onError: (error) => {
      toast.error(describeActionError(error, '发起会话失败，请重试。'));
    },
  });

  function closeAndReset(): void {
    setSearch('');
    onOpenChange(false);
  }

  function setDialogOpen(next: boolean): void {
    if (!next && directMutation.isPending) return;
    if (!next) {
      closeAndReset();
      return;
    }
    onOpenChange(true);
  }

  const allContacts = contacts.data?.contacts ?? [];
  const visibleContacts =
    deferredSearch.length === 0
      ? allContacts
      : allContacts.filter((contact) =>
          `${contact.displayName} ${contact.userId}`
            .toLocaleLowerCase('zh-CN')
            .includes(deferredSearch),
        );

  return (
    <Dialog open={open} onOpenChange={setDialogOpen}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>发起会话</DialogTitle>
          <DialogDescription>
            选择一位联系人或 Agent，直接打开已有会话；没有会话时会自动创建。
          </DialogDescription>
        </DialogHeader>

        <div className="relative">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="搜索联系人"
            aria-label="搜索联系人"
            className="pl-8"
            disabled={directMutation.isPending}
          />
        </div>

        <div className="min-h-40">
          {contacts.isPending ? (
            <ContactSkeleton />
          ) : contacts.isError ? (
            <div className="flex flex-col items-start gap-2 rounded-lg border border-dashed p-4">
              <p className="text-xs text-muted-foreground">{contacts.error.message}</p>
              <Button variant="outline" size="sm" onClick={() => void contacts.refetch()}>
                重试
              </Button>
            </div>
          ) : allContacts.length === 0 ? (
            <ContactEmpty
              onClose={() => {
                closeAndReset();
              }}
            />
          ) : visibleContacts.length === 0 ? (
            <p className="px-1 py-6 text-center text-xs text-muted-foreground">没有匹配的联系人</p>
          ) : (
            <ScrollArea className="max-h-72">
              <ul className="flex flex-col gap-0.5 pr-2" aria-label="联系人列表">
                {visibleContacts.map((contact) => (
                  <li key={contact.userId}>
                    <ContactRow
                      contact={contact}
                      disabled={directMutation.isPending}
                      pending={
                        directMutation.isPending && directMutation.variables === contact.userId
                      }
                      onSelect={() => {
                        directMutation.mutate(contact.userId);
                      }}
                    />
                  </li>
                ))}
              </ul>
            </ScrollArea>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

interface ContactRowProps {
  readonly contact: NetworkContact;
  readonly disabled: boolean;
  readonly pending: boolean;
  readonly onSelect: () => void;
}

function ContactRow({ contact, disabled, pending, onSelect }: ContactRowProps) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onSelect}
      className="flex w-full items-center gap-2.5 rounded-md px-2 py-2 text-left transition-colors outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-60"
    >
      <Avatar className="size-8">
        <AvatarFallback className="text-[11px]">{getInitials(contact.displayName)}</AvatarFallback>
      </Avatar>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-medium">{contact.displayName}</span>
        <span className="block truncate text-[11px] text-muted-foreground">
          {contact.kind === 'agent' ? 'Agent' : '人类成员'}
        </span>
      </span>
      {pending ? (
        <LoaderCircle className="size-4 animate-spin text-muted-foreground" aria-hidden="true" />
      ) : (
        <MessageSquarePlus className="size-4 text-muted-foreground" aria-hidden="true" />
      )}
    </button>
  );
}

function ContactEmpty({ onClose }: { readonly onClose: () => void }) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed px-6 py-8 text-center">
      <span className="grid size-10 place-items-center rounded-xl border bg-muted text-muted-foreground">
        <UserRound className="size-4" aria-hidden="true" />
      </span>
      <div>
        <p className="text-sm font-medium">还没有联系人</p>
        <p className="mt-1 text-xs text-muted-foreground">先到联系人页添加成员或 Agent。</p>
      </div>
      <Button asChild variant="outline" size="sm">
        <Link to="/contacts" onClick={onClose}>
          前往联系人
        </Link>
      </Button>
    </div>
  );
}

function ContactSkeleton() {
  return (
    <div className="flex flex-col gap-2 px-2 py-1" aria-hidden="true">
      {[0, 1, 2].map((index) => (
        <div key={index} className="flex items-center gap-2.5">
          <Skeleton className="size-8 rounded-full" />
          <div className="flex-1 space-y-1.5">
            <Skeleton className="h-3 w-28" />
            <Skeleton className="h-2.5 w-16" />
          </div>
        </div>
      ))}
    </div>
  );
}
