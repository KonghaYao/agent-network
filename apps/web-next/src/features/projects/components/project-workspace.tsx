import { lazy, Suspense, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Bot, LoaderCircle, Menu, MessagesSquare, PanelRight, Plus, X } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { meQueryOptions } from '@/features/auth/api';
import { coordinatorSnapshotQueryOptions } from '@/features/coordinator/api/query-options';
import { ChatPane } from '@/features/messages/components/chat-pane';
import { MeetingsButton } from '@/features/meetings/components/meetings-panel';
import { projectPanePath } from '@/features/projects/lib/project-rules';
import { useChatReference } from '@/features/projects/lib/chat-reference-context';
import type { ProjectDetailView } from '@/lib/api/types';
import { cn } from '@/lib/utils/cn';

const CoordinatorPage = lazy(async () => {
  const module = await import('@/features/coordinator/pages/coordinator-page');
  return { default: module.CoordinatorPage };
});

interface WorkspaceTab {
  readonly id: string;
  readonly label: string;
  readonly kind: 'room' | 'coordinator';
}

interface ProjectWorkspaceProps {
  readonly detail: ProjectDetailView;
  readonly projectId: string;
  readonly onOpenNav: () => void;
  readonly onOpenPane: () => void;
}

/**
 * The middle column is a chat workspace: one tab per project group plus the
 * Coordinator console. Project work surfaces live in the global right pane.
 */
export function ProjectWorkspace({
  detail,
  projectId,
  onOpenNav,
  onOpenPane,
}: ProjectWorkspaceProps) {
  const me = useQuery(meQueryOptions);
  const coordinator = useQuery(coordinatorSnapshotQueryOptions(projectId));
  const [searchParams] = useSearchParams();
  const chatReference = useChatReference();
  const [closedIds, setClosedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [coordinatorRequested, setCoordinatorRequested] = useState(false);
  const roomParam = searchParams.get('room');

  const roomTabs = useMemo<readonly WorkspaceTab[]>(
    () =>
      detail.rooms.map((room) => ({
        id: room.roomId,
        label: room.title !== null && room.title.trim().length > 0 ? room.title : '未命名项目群',
        kind: 'room',
      })),
    [detail.rooms],
  );
  const bindingExists = coordinator.data !== undefined && coordinator.data.binding !== null;
  const coordinatorVisible = bindingExists || coordinatorRequested || roomParam === 'coordinator';
  const allTabs = useMemo<readonly WorkspaceTab[]>(() => {
    const referenceRoomId = chatReference?.referenceRoomId;
    const rooms: readonly WorkspaceTab[] =
      referenceRoomId !== null &&
      referenceRoomId !== undefined &&
      !roomTabs.some((tab) => tab.id === referenceRoomId)
        ? [...roomTabs, { id: referenceRoomId, label: '任务来源会话', kind: 'room' }]
        : roomTabs;
    if (!coordinatorVisible) return rooms;
    return [...rooms, { id: 'coordinator', label: 'Coordinator', kind: 'coordinator' }];
  }, [chatReference?.referenceRoomId, coordinatorVisible, roomTabs]);
  const tabs = useMemo(
    () => allTabs.filter((tab) => !closedIds.has(tab.id) || tab.id === roomParam),
    [allTabs, closedIds, roomParam],
  );
  const selectedTab = tabs.find((tab) => tab.id === roomParam) ?? tabs[0];
  const hiddenTabs = allTabs.filter((tab) => !tabs.some((visible) => visible.id === tab.id));

  function applyRoom(roomId: string | null): void {
    chatReference?.selectRoom(roomId);
  }

  function openTab(tab: WorkspaceTab): void {
    setClosedIds((current) => {
      const next = new Set(current);
      next.delete(tab.id);
      return next;
    });
    if (tab.kind === 'coordinator') setCoordinatorRequested(true);
    applyRoom(tab.id);
  }

  function closeTab(tab: WorkspaceTab): void {
    const index = tabs.findIndex((item) => item.id === tab.id);
    const remaining = tabs.filter((item) => item.id !== tab.id);
    setClosedIds((current) => new Set(current).add(tab.id));
    if (selectedTab?.id === tab.id) {
      const next = remaining[Math.min(Math.max(index, 0), remaining.length - 1)] ?? null;
      applyRoom(next?.id ?? null);
    }
  }

  function openCoordinator(): void {
    setCoordinatorRequested(true);
    setClosedIds((current) => {
      const next = new Set(current);
      next.delete('coordinator');
      return next;
    });
    applyRoom('coordinator');
  }

  const groupsPath = projectPanePath(projectId, 'groups');

  return (
    <div className="flex h-full min-h-0 w-full flex-col bg-background">
      <h1 className="sr-only">{detail.project.name}</h1>

      <header className="flex h-12 shrink-0 items-center gap-1 border-b bg-background/95 px-2 backdrop-blur-sm">
        <Button
          variant="ghost"
          size="icon-sm"
          className="min-[900px]:hidden"
          onClick={onOpenNav}
          aria-label="打开主导航"
        >
          <Menu />
        </Button>

        <div
          role="tablist"
          aria-label="项目群聊"
          className="scrollbar-subtle flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-1.5"
        >
          {tabs.map((tab) => {
            const active = selectedTab?.id === tab.id;
            return (
              <div
                key={tab.id}
                className={cn(
                  'flex h-8 shrink-0 items-center rounded-md border transition-colors',
                  active
                    ? 'border-border bg-background text-foreground shadow-xs'
                    : 'border-transparent bg-muted/40 text-muted-foreground hover:bg-muted/70 hover:text-foreground',
                )}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => {
                    openTab(tab);
                  }}
                  className="flex min-w-0 items-center gap-1.5 rounded-l-md py-1.5 pr-1 pl-2.5 text-[13px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                >
                  {tab.kind === 'coordinator' ? (
                    <Bot className="size-3.5 shrink-0" aria-hidden="true" />
                  ) : (
                    <MessagesSquare className="size-3.5 shrink-0" aria-hidden="true" />
                  )}
                  <span className="max-w-[168px] truncate">{tab.label}</span>
                </button>
                <button
                  type="button"
                  aria-label={`关闭 ${tab.label}`}
                  onClick={() => {
                    closeTab(tab);
                  }}
                  className="mr-1 grid size-5 shrink-0 place-items-center rounded-sm text-muted-foreground/70 outline-none hover:bg-background/80 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40"
                >
                  <X className="size-3" aria-hidden="true" />
                </button>
              </div>
            );
          })}

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" className="shrink-0" aria-label="打开更多群聊">
                <Plus />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-56">
              <DropdownMenuLabel>打开标签</DropdownMenuLabel>
              {hiddenTabs.length === 0 ? (
                <p className="px-2 py-1.5 text-xs text-muted-foreground">所有标签都已打开</p>
              ) : (
                hiddenTabs.map((tab) => (
                  <DropdownMenuItem
                    key={tab.id}
                    onSelect={() => {
                      openTab(tab);
                    }}
                  >
                    {tab.kind === 'coordinator' ? (
                      <Bot aria-hidden="true" />
                    ) : (
                      <MessagesSquare aria-hidden="true" />
                    )}
                    <span className="min-w-0 truncate">{tab.label}</span>
                  </DropdownMenuItem>
                ))
              )}
              {coordinatorVisible ? null : (
                <DropdownMenuItem
                  onSelect={() => {
                    openCoordinator();
                  }}
                >
                  <Bot aria-hidden="true" />
                  Coordinator
                </DropdownMenuItem>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem asChild>
                <Link to={groupsPath}>
                  <MessagesSquare aria-hidden="true" />
                  项目群列表
                </Link>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        {/* The embedded ChatPane hides the shared chat header, so the meeting
            entry has to live in the project tab bar to stay reachable. */}
        {selectedTab?.kind === 'room' ? (
          <MeetingsButton parentRoomId={selectedTab.id} parentRoomTitle={selectedTab.label} />
        ) : null}

        <Button
          variant="ghost"
          size="icon-sm"
          className="min-[1280px]:hidden"
          onClick={onOpenPane}
          aria-label="打开项目侧栏"
        >
          <PanelRight />
        </Button>
      </header>

      <div className="min-h-0 flex-1 overflow-hidden">
        {selectedTab === undefined ? (
          <WorkspaceEmptyState groupsPath={groupsPath} onOpenCoordinator={openCoordinator} />
        ) : selectedTab.kind === 'coordinator' ? (
          <div className="scrollbar-subtle h-full overflow-y-auto p-4">
            <Suspense fallback={<CoordinatorFallback />}>
              <CoordinatorPage />
            </Suspense>
          </div>
        ) : (
          <ChatPane
            key={selectedTab.id}
            roomId={selectedTab.id}
            currentUserId={me.data?.user.id ?? ''}
            currentUserName={me.data?.user.displayName ?? '我'}
            embedded
          />
        )}
      </div>
    </div>
  );
}

function WorkspaceEmptyState({
  groupsPath,
  onOpenCoordinator,
}: {
  readonly groupsPath: string;
  readonly onOpenCoordinator: () => void;
}) {
  return (
    <div className="grid h-full place-items-center px-6 py-10">
      <div className="max-w-sm text-center">
        <div className="mx-auto grid size-12 place-items-center rounded-xl border bg-card text-muted-foreground shadow-xs">
          <MessagesSquare className="size-5" aria-hidden="true" />
        </div>
        <h2 className="mt-4 text-base font-semibold">这个项目还没有群聊</h2>
        <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
          新建项目时会默认建立项目群。已有项目可以启用 Coordinator，或查看项目群列表。
        </p>
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          <Button size="sm" onClick={onOpenCoordinator}>
            <Bot aria-hidden="true" />
            启用 Coordinator
          </Button>
          <Button asChild variant="outline" size="sm">
            <Link to={groupsPath}>项目群列表</Link>
          </Button>
        </div>
      </div>
    </div>
  );
}

function CoordinatorFallback() {
  return (
    <div className="flex min-h-40 items-center justify-center gap-2 text-xs text-muted-foreground">
      <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
      正在加载 Coordinator…
    </div>
  );
}
