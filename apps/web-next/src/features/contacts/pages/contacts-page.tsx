import { useDeferredValue, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Bot,
  ContactRound,
  LoaderCircle,
  MessageSquare,
  MoreHorizontal,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  ShieldBan,
  Tag,
  UserMinus,
  UserPlus,
  UserRound,
  X,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { PageCanvas, PageIntro } from '@/components/layout/page';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { meQueryOptions } from '@/features/auth/api';
import { createDirectRoom } from '@/features/messages/api';
import type { NetworkContact, PersonKind } from '@/lib/api/types';
import { queryKeys } from '@/lib/query/keys';
import { cn } from '@/lib/utils/cn';
import { getInitials } from '@/lib/utils/initials';
import { contactsQueryOptions } from '../api';
import { contactRequestsQueryOptions, blocksQueryOptions } from '../api/requests';
import { AnnotatedName, ContactTagChips } from '../components/annotated-person';
import { AddContactDialog } from '../components/add-contact-dialog';
import { AnnotationDialog, type AnnotationTarget } from '../components/annotation-dialog';
import { BlockedContactsPanel } from '../components/blocked-contacts-panel';
import {
  BlockUserDialog,
  RemoveContactDialog,
  type ContactActionTarget,
} from '../components/contact-dialogs';
import { ContactRequestsPanel } from '../components/contact-requests-panel';
import { TagManager } from '../components/tag-manager';
import { useContactAnnotations, useContactTags } from '../hooks/use-annotations';
import { countTagUsage, primaryDisplayName } from '../lib/annotations';
import { describeContactError } from '../lib/contact-errors';

type ContactTab = 'contacts' | 'requests' | 'blocked';

function kindLabel(kind: PersonKind): string {
  return kind === 'agent' ? 'Agent' : '人类成员';
}

function KindBadge({ kind }: { readonly kind: PersonKind }) {
  return (
    <Badge variant="outline" className="h-5 shrink-0 gap-1 px-1.5 text-[10px] font-normal">
      {kind === 'agent' ? (
        <Bot className="size-3" aria-hidden="true" />
      ) : (
        <UserRound className="size-3" aria-hidden="true" />
      )}
      {kindLabel(kind)}
    </Badge>
  );
}

export function ContactsPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const me = useQuery(meQueryOptions);
  const contacts = useQuery(contactsQueryOptions);
  const tags = useContactTags();
  const incoming = useQuery(contactRequestsQueryOptions('incoming'));
  const outgoing = useQuery(contactRequestsQueryOptions('outgoing'));
  const blocks = useQuery(blocksQueryOptions);

  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search.trim().toLocaleLowerCase('zh-CN'));
  const [activeTagId, setActiveTagId] = useState<string | null>(null);
  const [tab, setTab] = useState<ContactTab>('contacts');
  const [addOpen, setAddOpen] = useState(false);
  const [tagManagerOpen, setTagManagerOpen] = useState(false);
  const [editingTarget, setEditingTarget] = useState<AnnotationTarget | null>(null);
  const [blockTarget, setBlockTarget] = useState<ContactActionTarget | null>(null);
  const [removeTarget, setRemoveTarget] = useState<ContactActionTarget | null>(null);

  const allContacts = useMemo(() => contacts.data?.contacts ?? [], [contacts.data]);
  const annotationUserIds = useMemo(
    () => allContacts.map((contact) => contact.userId),
    [allContacts],
  );
  const annotations = useContactAnnotations(annotationUserIds);
  const tagUsageById = useMemo(() => countTagUsage(annotations.byUserId), [annotations.byUserId]);

  // If a tag is deleted while selected, fall back to "全部" without an effect.
  const effectiveTagId =
    activeTagId !== null && (tags.data ?? []).some((tag) => tag.id === activeTagId)
      ? activeTagId
      : null;

  const openChat = useMutation({
    mutationFn: (contact: NetworkContact) => createDirectRoom(contact.userId),
    onSuccess: async (room, contact) => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.rooms.all });
      const annotation = annotations.byUserId.get(contact.userId);
      toast.success(
        `已打开与 ${primaryDisplayName(contact.displayName, annotation?.remark ?? null)} 的会话`,
      );
      await navigate(`/messages/${encodeURIComponent(room.id)}`);
    },
    onError: (error) => {
      toast.error(describeContactError(error, '发起私聊失败，请重试。'));
    },
  });

  const visibleContacts = allContacts.filter((contact) => {
    const annotation = annotations.byUserId.get(contact.userId);
    if (
      effectiveTagId !== null &&
      !(annotation?.tags ?? []).some((tag) => tag.id === effectiveTagId)
    ) {
      return false;
    }
    if (deferredSearch.length === 0) return true;
    const haystack = [
      contact.displayName,
      annotation?.remark ?? '',
      ...(annotation?.tags ?? []).map((tag) => tag.name),
      kindLabel(contact.kind),
    ]
      .join(' ')
      .toLocaleLowerCase('zh-CN');
    return haystack.includes(deferredSearch);
  });

  const tagUsageCount = (tagId: string): number => tagUsageById.get(tagId) ?? 0;
  const existingUserIds = new Set(allContacts.map((contact) => contact.userId));
  const pendingOutgoingUserIds = new Set(
    (outgoing.data ?? []).map((request) => request.recipientUserId),
  );
  const filtersActive = effectiveTagId !== null || search.trim().length > 0;
  const listPending = contacts.isPending || annotations.isPending;

  const refreshAll = () => {
    void contacts.refetch();
    void tags.refetch();
    annotations.refetch();
    void incoming.refetch();
    void outgoing.refetch();
    void blocks.refetch();
  };

  return (
    <PageCanvas>
      <PageIntro
        icon={ContactRound}
        eyebrow="工作空间"
        title="联系人"
        description="统一管理人类成员与 Agent。备注和标签只对自己可见；发私聊会复用或创建直接会话。"
        badge="备注与标签"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" onClick={() => setTagManagerOpen(true)}>
              <Tag aria-hidden="true" />
              标签管理
            </Button>
            <Button onClick={() => setAddOpen(true)}>
              <UserPlus aria-hidden="true" />
              添加联系人
            </Button>
          </div>
        }
      />

      <Tabs
        value={tab}
        onValueChange={(value) => {
          setTab(value as ContactTab);
        }}
        className="gap-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <TabsList>
            <TabsTrigger value="contacts">
              联系人
              <span className="text-[10px] text-muted-foreground tabular-nums">
                {allContacts.length}
              </span>
            </TabsTrigger>
            <TabsTrigger value="requests">
              请求
              <span className="text-[10px] text-muted-foreground tabular-nums">
                {(incoming.data?.length ?? 0) + (outgoing.data?.length ?? 0)}
              </span>
            </TabsTrigger>
            <TabsTrigger value="blocked">
              已拉黑
              <span className="text-[10px] text-muted-foreground tabular-nums">
                {blocks.data?.length ?? 0}
              </span>
            </TabsTrigger>
          </TabsList>
          <Button variant="ghost" size="sm" onClick={refreshAll} title="刷新联系人、标签和请求">
            <RefreshCw aria-hidden="true" />
            刷新
          </Button>
        </div>

        <TabsContent value="contacts" className="flex flex-col gap-3">
          <div className="overflow-hidden rounded-xl border bg-card shadow-xs">
            <div className="flex flex-col gap-2 border-b p-3 sm:flex-row sm:items-center">
              <div className="relative min-w-0 flex-1">
                <Search
                  className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
                  aria-hidden="true"
                />
                <Input
                  type="search"
                  value={search}
                  onChange={(event) => {
                    setSearch(event.target.value);
                  }}
                  placeholder="搜索姓名、备注或标签"
                  aria-label="搜索联系人、备注或标签"
                  className="h-8 pr-8 pl-8 text-[13px]"
                />
                {search.length > 0 ? (
                  <button
                    type="button"
                    aria-label="清空联系人搜索"
                    className="absolute top-1/2 right-2 grid size-5 -translate-y-1/2 place-items-center rounded-sm text-muted-foreground hover:text-foreground"
                    onClick={() => {
                      setSearch('');
                    }}
                  >
                    <X className="size-3.5" aria-hidden="true" />
                  </button>
                ) : null}
              </div>
              <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
                {visibleContacts.length} / {allContacts.length} 位联系人
              </span>
            </div>

            {allContacts.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5 border-b bg-muted/20 px-3 py-2">
                <TagFilter
                  label="全部"
                  count={allContacts.length}
                  active={effectiveTagId === null}
                  onClick={() => {
                    setActiveTagId(null);
                  }}
                />
                {(tags.data ?? []).map((tag) => (
                  <TagFilter
                    key={tag.id}
                    label={tag.name}
                    count={tagUsageCount(tag.id)}
                    active={effectiveTagId === tag.id}
                    onClick={() => {
                      setActiveTagId((current) => (current === tag.id ? null : tag.id));
                    }}
                  />
                ))}
                {effectiveTagId !== null ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-6 px-2 text-[11px]"
                    onClick={() => {
                      setActiveTagId(null);
                    }}
                  >
                    清除筛选
                  </Button>
                ) : null}
              </div>
            ) : null}

            {annotations.isError ? (
              <div className="flex flex-wrap items-center gap-2 border-b bg-destructive/5 px-3 py-2 text-[11px] text-destructive">
                <span>
                  备注与标签加载失败，编辑已暂停：{annotations.error?.message ?? '未知错误'}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-6 px-2"
                  onClick={() => {
                    annotations.refetch();
                  }}
                >
                  重试
                </Button>
              </div>
            ) : null}

            {listPending ? (
              <div className="flex flex-col gap-2 p-3" aria-busy="true">
                <Skeleton className="h-14 w-full rounded-lg" />
                <Skeleton className="h-14 w-full rounded-lg" />
                <Skeleton className="h-14 w-full rounded-lg" />
              </div>
            ) : contacts.isError ? (
              <div className="flex flex-col items-start gap-2 p-5">
                <p className="text-sm font-medium">联系人加载失败</p>
                <p className="text-xs text-muted-foreground">{contacts.error.message}</p>
                <Button variant="outline" size="sm" onClick={() => void contacts.refetch()}>
                  重试
                </Button>
              </div>
            ) : allContacts.length === 0 ? (
              <EmptyContacts
                onAdd={() => {
                  setAddOpen(true);
                }}
              />
            ) : visibleContacts.length === 0 ? (
              <div className="flex flex-col items-center gap-2 px-4 py-10 text-center">
                <p className="text-sm font-medium">没有匹配的联系人</p>
                <p className="text-xs text-muted-foreground">
                  试试其他关键词，或清除标签与搜索条件。
                </p>
                {filtersActive ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setSearch('');
                      setActiveTagId(null);
                    }}
                  >
                    清除筛选
                  </Button>
                ) : null}
              </div>
            ) : (
              <ul className="divide-y" aria-label="联系人列表">
                {visibleContacts.map((contact) => {
                  const annotation = annotations.byUserId.get(contact.userId);
                  const remark = annotation?.remark ?? null;
                  const contactTags = annotation?.tags ?? [];
                  const displayName = primaryDisplayName(contact.displayName, remark);
                  const pending =
                    openChat.isPending && openChat.variables?.userId === contact.userId;
                  return (
                    <li
                      key={contact.userId}
                      className="flex items-center gap-1.5 px-3 py-2.5 transition-colors hover:bg-accent/40"
                    >
                      <button
                        type="button"
                        className="flex min-w-0 flex-1 items-center gap-3 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        aria-label={`与 ${displayName} 发起私聊`}
                        disabled={openChat.isPending}
                        onClick={() => {
                          openChat.mutate(contact);
                        }}
                      >
                        <Avatar className="size-9">
                          <AvatarFallback className="text-[11px]">
                            {getInitials(displayName)}
                          </AvatarFallback>
                        </Avatar>
                        <span className="flex min-w-0 flex-1 flex-col gap-1">
                          <span className="flex min-w-0 items-center gap-2">
                            <AnnotatedName
                              displayName={contact.displayName}
                              remark={remark}
                              className="min-w-0 flex-1"
                              nameClassName="text-[13px]"
                            />
                            <KindBadge kind={contact.kind} />
                            {pending ? (
                              <LoaderCircle
                                className="size-4 shrink-0 animate-spin text-muted-foreground"
                                aria-hidden="true"
                              />
                            ) : null}
                          </span>
                          <ContactTagChips
                            tags={contactTags}
                            emptyText="未打标签"
                            className="min-h-5"
                          />
                        </span>
                      </button>

                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`编辑备注与标签：${contact.displayName}`}
                        title={
                          annotations.isError ? '备注与标签加载失败，请先重试' : '编辑备注与标签'
                        }
                        disabled={annotations.isError}
                        onClick={() => {
                          setEditingTarget({
                            userId: contact.userId,
                            displayName: contact.displayName,
                            kind: contact.kind,
                          });
                        }}
                      >
                        <Pencil aria-hidden="true" />
                      </Button>

                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={`更多操作：${contact.displayName}`}
                          >
                            <MoreHorizontal aria-hidden="true" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem
                            onSelect={() => {
                              openChat.mutate(contact);
                            }}
                          >
                            <MessageSquare aria-hidden="true" />
                            发起私聊
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            disabled={annotations.isError}
                            onSelect={() => {
                              setEditingTarget({
                                userId: contact.userId,
                                displayName: contact.displayName,
                                kind: contact.kind,
                              });
                            }}
                          >
                            <Pencil aria-hidden="true" />
                            编辑备注与标签
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            variant="destructive"
                            onSelect={() => {
                              setBlockTarget({
                                userId: contact.userId,
                                displayName: contact.displayName,
                              });
                            }}
                          >
                            <ShieldBan aria-hidden="true" />
                            拉黑
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            variant="destructive"
                            onSelect={() => {
                              setRemoveTarget({
                                userId: contact.userId,
                                displayName: contact.displayName,
                              });
                            }}
                          >
                            <UserMinus aria-hidden="true" />
                            移除联系人
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          <p className="text-[11px] text-muted-foreground">
            点击联系人直接打开私聊；备注和标签只保存在你自己的账号下，不会修改对方姓名，也不影响 @
            提及。
          </p>
        </TabsContent>

        <TabsContent value="requests">
          <ContactRequestsPanel />
        </TabsContent>

        <TabsContent value="blocked">
          <BlockedContactsPanel />
        </TabsContent>
      </Tabs>

      <AddContactDialog
        open={addOpen}
        currentUserId={me.data?.user.id ?? null}
        existingUserIds={existingUserIds}
        pendingOutgoingUserIds={pendingOutgoingUserIds}
        onOpenChange={setAddOpen}
      />

      <Dialog open={tagManagerOpen} onOpenChange={setTagManagerOpen}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>标签管理</DialogTitle>
            <DialogDescription>
              标签只对自己可见。删除标签会从所有联系人移除，重名的标签无法创建。
            </DialogDescription>
          </DialogHeader>
          <TagManager usageCountById={tagUsageById} />
        </DialogContent>
      </Dialog>

      <AnnotationDialog
        open={editingTarget !== null}
        target={editingTarget}
        annotation={
          editingTarget === null ? undefined : annotations.byUserId.get(editingTarget.userId)
        }
        annotationPending={annotations.isPending}
        tagUsageById={tagUsageById}
        onOpenChange={(open) => {
          if (!open) setEditingTarget(null);
        }}
      />

      <BlockUserDialog
        target={blockTarget}
        onOpenChange={(open) => {
          if (!open) setBlockTarget(null);
        }}
      />

      <RemoveContactDialog
        target={removeTarget}
        onOpenChange={(open) => {
          if (!open) setRemoveTarget(null);
        }}
      />
    </PageCanvas>
  );
}

interface TagFilterProps {
  readonly label: string;
  readonly count: number;
  readonly active: boolean;
  readonly onClick: () => void;
}

function TagFilter({ label, count, active, onClick }: TagFilterProps) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        'inline-flex h-6 items-center gap-1 rounded-full border px-2 text-[11px] transition-colors',
        active
          ? 'border-primary bg-primary text-primary-foreground'
          : 'bg-background text-muted-foreground hover:bg-accent hover:text-foreground',
      )}
    >
      <span className="max-w-32 truncate">{label}</span>
      <span className="text-[10px] tabular-nums opacity-70">{count}</span>
    </button>
  );
}

function EmptyContacts({ onAdd }: { readonly onAdd: () => void }) {
  return (
    <div className="flex flex-col items-center gap-3 px-6 py-12 text-center">
      <span className="grid size-12 place-items-center rounded-xl border bg-muted text-muted-foreground">
        <ContactRound className="size-5" aria-hidden="true" />
      </span>
      <div>
        <p className="text-sm font-medium">还没有联系人</p>
        <p className="mt-1 max-w-sm text-xs leading-relaxed text-muted-foreground">
          从组织成员或 Agent 目录发送联系人请求；对方接受后会出现在这里，并可以设置备注与标签。
        </p>
      </div>
      <Button size="sm" onClick={onAdd}>
        <Plus aria-hidden="true" />
        添加联系人
      </Button>
    </div>
  );
}
