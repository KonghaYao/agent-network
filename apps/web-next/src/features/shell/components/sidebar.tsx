import { useDeferredValue, useRef, useState, type ReactNode } from 'react';
import {
  Activity,
  CheckCheck,
  ChevronsUpDown,
  FolderKanban,
  Library,
  ListTodo,
  LogOut,
  MessagesSquare,
  MoreHorizontal,
  Plus,
  RotateCcw,
  Search,
  Settings,
  UsersRound,
  X,
} from 'lucide-react';
import { Link, NavLink } from 'react-router-dom';
import { BrandMark } from '@/components/layout/brand-mark';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Separator } from '@/components/ui/separator';
import { Skeleton } from '@/components/ui/skeleton';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { logoutPath } from '@/features/auth/lib/login';
import { clearActorComposerDrafts } from '@/features/messages/lib/composer-draft';
import { clearOutbox } from '@/features/messages/lib/message-outbox';
import { clearActorRecalledDrafts } from '@/features/messages/lib/recalled-drafts';
import { getRoomTitle } from '@/features/messages/api';
import { primaryNavigation } from '@/features/shell/lib/navigation';
import type { ShellData } from '@/features/shell/hooks/use-shell-data';
import type { NetworkRoomSummary, ProjectSummary } from '@/lib/api/types';
import { cn } from '@/lib/utils/cn';
import { formatRelativeShort } from '@/lib/utils/format';
import { getInitials } from '@/lib/utils/initials';

interface SidebarContentProps {
  readonly data: ShellData;
  readonly onNavigate?: () => void;
  readonly onCreateProject: () => void;
  readonly onStartConversation: () => void;
  readonly onMarkRoomRead: (room: NetworkRoomSummary) => void;
  readonly onLeaveRoom: (room: NetworkRoomSummary) => void;
}

export function SidebarContent({
  data,
  onNavigate,
  onCreateProject,
  onStartConversation,
  onMarkRoomRead,
  onLeaveRoom,
}: SidebarContentProps) {
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search.trim().toLocaleLowerCase('zh-CN'));
  const searchInputRef = useRef<HTMLInputElement>(null);

  const projects = data.projects.data?.projects ?? [];
  const rooms = (data.rooms.data?.rooms ?? []).filter((room) => room.kind !== 'meeting');
  const unreadTotal = rooms.reduce((total, room) => total + room.unreadCount, 0);
  const visibleProjects =
    deferredSearch.length === 0
      ? projects
      : projects.filter((project) =>
          `${project.name} ${project.description ?? ''}`
            .toLocaleLowerCase('zh-CN')
            .includes(deferredSearch),
        );
  const visibleRooms =
    deferredSearch.length === 0
      ? rooms
      : rooms.filter((room) =>
          `${getRoomTitle(room)} ${room.directPeer?.displayName ?? ''} ${
            room.lastMessagePreview ?? ''
          }`
            .toLocaleLowerCase('zh-CN')
            .includes(deferredSearch),
        );

  return (
    <div className="flex h-full min-h-0 w-full flex-col bg-sidebar text-sidebar-foreground">
      <div className="flex h-14 shrink-0 items-center gap-2 px-4">
        <BrandMark />
        <span className="text-[15px] font-semibold tracking-tight">WeBots</span>
        <Badge
          variant="outline"
          className="h-5 rounded px-1.5 text-[10px] font-medium text-muted-foreground"
        >
          V2
        </Badge>
        <div className="ml-auto hidden min-[900px]:block">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="搜索项目或会话"
                onClick={() => searchInputRef.current?.focus()}
                className="text-muted-foreground hover:text-foreground"
              >
                <Search />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">搜索项目或会话</TooltipContent>
          </Tooltip>
        </div>
      </div>

      <div className="px-3 pb-2">
        <div className="relative">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            ref={searchInputRef}
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="搜索项目或会话"
            aria-label="搜索项目或会话"
            className="h-8 bg-background/65 pr-8 pl-8 text-[13px] shadow-none placeholder:text-muted-foreground/80 [&::-webkit-search-cancel-button]:hidden"
          />
          {search.length > 0 ? (
            <button
              type="button"
              onClick={() => setSearch('')}
              aria-label="清空搜索"
              className="absolute top-1/2 right-2 grid size-5 -translate-y-1/2 place-items-center rounded-sm text-muted-foreground hover:text-foreground"
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </div>

      <nav aria-label="主导航" className="shrink-0 px-2">
        <ul className="flex flex-col gap-0.5">
          {primaryNavigation.map((item) => (
            <li key={item.to}>
              <NavLink
                to={item.to}
                onClick={onNavigate}
                className={({ isActive }) =>
                  cn(
                    'flex h-8 items-center gap-2.5 rounded-md px-2.5 text-[13px] transition-colors',
                    isActive
                      ? 'bg-sidebar-accent font-medium text-sidebar-accent-foreground'
                      : 'text-muted-foreground hover:bg-sidebar-accent/70 hover:text-sidebar-foreground',
                  )
                }
              >
                <item.icon className="size-4" aria-hidden="true" />
                {item.label}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>

      <Separator className="mx-3 my-2.5 bg-sidebar-border" />

      <div className="scrollbar-subtle min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
        <div className="flex w-full min-w-0 flex-col gap-1 px-2 pb-8">
          <SidebarSection
            label="项目"
            count={visibleProjects.length}
            action={
              <Button
                variant="ghost"
                size="icon-sm"
                className="size-6 text-muted-foreground hover:text-foreground"
                aria-label="新建项目"
                onClick={onCreateProject}
              >
                <Plus className="size-3.5" aria-hidden="true" />
              </Button>
            }
          >
            {data.projects.isPending ? (
              <SidebarSkeleton rows={3} />
            ) : data.projects.isError ? (
              <SidebarError
                message={data.projects.error.message}
                onRetry={() => void data.projects.refetch()}
              />
            ) : visibleProjects.length === 0 ? (
              <SidebarEmpty message={deferredSearch.length > 0 ? '没有匹配的项目' : '还没有项目'} />
            ) : (
              visibleProjects.map((project) => (
                <ProjectRow key={project.id} project={project} onNavigate={onNavigate} />
              ))
            )}
          </SidebarSection>

          <SidebarSection
            label="会话"
            count={visibleRooms.length}
            action={
              <Button
                variant="ghost"
                size="icon-sm"
                className="size-6 text-muted-foreground hover:text-foreground"
                aria-label="发起会话"
                onClick={onStartConversation}
              >
                <Plus className="size-3.5" aria-hidden="true" />
              </Button>
            }
            badge={
              unreadTotal > 0 ? (
                <Badge variant="secondary" className="h-5 min-w-5 rounded-full px-1.5 text-[10px]">
                  {unreadTotal}
                </Badge>
              ) : null
            }
          >
            {data.rooms.isPending ? (
              <SidebarSkeleton rows={4} />
            ) : data.rooms.isError ? (
              <SidebarError
                message={data.rooms.error.message}
                onRetry={() => void data.rooms.refetch()}
              />
            ) : visibleRooms.length === 0 ? (
              <SidebarEmpty message={deferredSearch.length > 0 ? '没有匹配的会话' : '还没有会话'} />
            ) : (
              visibleRooms.map((room) => (
                <RoomRow
                  key={room.id}
                  room={room}
                  onNavigate={onNavigate}
                  onMarkRead={onMarkRoomRead}
                  onLeave={onLeaveRoom}
                />
              ))
            )}
          </SidebarSection>
        </div>
      </div>

      <AccountMenu data={data} onNavigate={onNavigate} />
    </div>
  );
}

interface SidebarSectionProps {
  readonly label: string;
  readonly count: number;
  readonly badge?: ReactNode;
  readonly action?: ReactNode;
  readonly children: ReactNode;
}

function SidebarSection({ label, count, badge, action, children }: SidebarSectionProps) {
  return (
    <section className="flex min-w-0 flex-col gap-0.5" aria-label={label}>
      <div className="flex h-7 min-w-0 items-center gap-2 px-2 pt-2 text-[11px] font-medium text-muted-foreground">
        <span>{label}</span>
        <span className="tabular-nums opacity-70">{count}</span>
        <span className="ml-auto flex items-center gap-1">
          {badge}
          {action}
        </span>
      </div>
      {children}
    </section>
  );
}

interface ProjectRowProps {
  readonly project: ProjectSummary;
  readonly onNavigate?: () => void;
}

function ProjectRow({ project, onNavigate }: ProjectRowProps) {
  const projectPath = `/projects/${encodeURIComponent(project.id)}`;
  return (
    <div className="group relative flex min-w-0 items-center">
      <NavLink
        to={projectPath}
        onClick={onNavigate}
        title={project.name}
        className={({ isActive }) =>
          cn(
            'group flex h-7 min-w-0 flex-1 items-center gap-2 rounded-md px-2 pr-7 text-[13px] text-muted-foreground transition-colors hover:bg-sidebar-accent/70 hover:text-sidebar-foreground',
            isActive && 'bg-sidebar-accent font-medium text-sidebar-accent-foreground',
          )
        }
      >
        <span
          className={cn(
            'size-1.5 shrink-0 rounded-full',
            project.status === 'active' ? 'bg-emerald-500' : 'bg-muted-foreground/40',
          )}
          aria-hidden="true"
        />
        <span className="truncate">{project.name}</span>
      </NavLink>

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={`项目操作：${project.name}`}
            className="absolute right-1 grid size-6 place-items-center rounded text-muted-foreground/70 outline-none hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-foreground"
          >
            <MoreHorizontal className="size-3.5" aria-hidden="true" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-44">
          <DropdownMenuItem asChild>
            <Link to={projectPath} onClick={onNavigate}>
              <FolderKanban aria-hidden="true" />
              打开项目
            </Link>
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <Link to={`${projectPath}/board`} onClick={onNavigate}>
              <ListTodo aria-hidden="true" />
              Board
            </Link>
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <Link to={`${projectPath}/members`} onClick={onNavigate}>
              <UsersRound aria-hidden="true" />
              成员
            </Link>
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <Link to={`${projectPath}/library`} onClick={onNavigate}>
              <Library aria-hidden="true" />
              资料库
            </Link>
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <Link to={`${projectPath}/activity`} onClick={onNavigate}>
              <Activity aria-hidden="true" />
              Activity
            </Link>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

interface RoomRowProps {
  readonly room: NetworkRoomSummary;
  readonly onNavigate?: () => void;
  readonly onMarkRead: (room: NetworkRoomSummary) => void;
  readonly onLeave: (room: NetworkRoomSummary) => void;
}

function RoomRow({ room, onNavigate, onMarkRead, onLeave }: RoomRowProps) {
  const title = getRoomTitle(room);
  return (
    <div className="group relative flex min-w-0 items-center">
      <NavLink
        to={`/messages/${encodeURIComponent(room.id)}`}
        onClick={onNavigate}
        title={title}
        className={({ isActive }) =>
          cn(
            'group flex min-h-12 min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 pr-7 transition-colors',
            isActive
              ? 'bg-sidebar-accent text-sidebar-accent-foreground'
              : 'hover:bg-sidebar-accent/70',
          )
        }
      >
        <RoomAvatar room={room} />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className="truncate text-[13px] font-medium">{title}</span>
            <span className="ml-auto shrink-0 text-[10px] text-muted-foreground tabular-nums">
              {formatRelativeShort(room.lastMessageAt)}
            </span>
          </span>
          <span className="mt-0.5 flex items-center gap-2">
            <span className="truncate text-[11px] text-muted-foreground">
              {room.lastMessagePreview ?? '暂无消息'}
            </span>
            {room.unreadCount > 0 ? (
              <span className="ml-auto grid size-4 shrink-0 place-items-center rounded-full bg-foreground text-[9px] font-semibold text-background tabular-nums">
                {room.unreadCount > 99 ? '99+' : room.unreadCount}
              </span>
            ) : null}
          </span>
        </span>
      </NavLink>

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={`会话操作：${title}`}
            className="absolute top-1.5 right-1 grid size-6 place-items-center rounded text-muted-foreground/70 outline-none hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-foreground"
          >
            <MoreHorizontal className="size-3.5" aria-hidden="true" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-44">
          <DropdownMenuItem asChild>
            <Link to={`/messages/${encodeURIComponent(room.id)}`} onClick={onNavigate}>
              <MessagesSquare aria-hidden="true" />
              打开会话
            </Link>
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={room.unreadCount === 0}
            onSelect={() => {
              onMarkRead(room);
            }}
          >
            <CheckCheck aria-hidden="true" />
            标记已读
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            onSelect={() => {
              onLeave(room);
            }}
          >
            <LogOut aria-hidden="true" />
            离开会话
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

function RoomAvatar({ room }: { readonly room: NetworkRoomSummary }) {
  if (room.kind === 'group') {
    return (
      <span className="grid size-7 shrink-0 place-items-center rounded-md border bg-muted text-muted-foreground">
        <UsersRound className="size-3.5" aria-hidden="true" />
      </span>
    );
  }

  const name = room.directPeer?.displayName ?? '?';
  return (
    <Avatar className="size-7 rounded-md">
      <AvatarFallback className="rounded-md text-[10px]">{getInitials(name)}</AvatarFallback>
    </Avatar>
  );
}

interface AccountMenuProps {
  readonly data: ShellData;
  readonly onNavigate?: () => void;
}

function clearLocalIdentityCaches(userId: string): void {
  // Drafts and recalled bodies are readable by the current actor only, but
  // they must not survive logout / account switching on a shared device.
  clearOutbox(userId);
  clearActorComposerDrafts(userId);
  clearActorRecalledDrafts(userId);
}

function AccountMenu({ data, onNavigate }: AccountMenuProps) {
  const me = data.me.data;
  if (me === undefined) {
    return (
      <div className="border-t border-sidebar-border p-3">
        <div className="flex items-center gap-2.5 px-2 py-1">
          <Skeleton className="size-8 rounded-full" />
          <div className="flex-1 space-y-1.5">
            <Skeleton className="h-3 w-24" />
            <Skeleton className="h-2.5 w-16" />
          </div>
        </div>
      </div>
    );
  }

  const role = me.organization?.roles[0];
  const roleLabel =
    role === 'owner' ? '所有者' : role === 'admin' ? '管理员' : role === 'member' ? '成员' : null;
  const organizationLine = [me.organization?.name ?? '个人空间', roleLabel]
    .filter((value): value is string => value !== null)
    .join(' · ');

  return (
    <div className="flex shrink-0 items-center gap-0.5 border-t border-sidebar-border p-2.5">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors outline-none hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring"
            aria-label={`账号菜单：${me.user.displayName}`}
          >
            <Avatar className="size-8">
              <AvatarFallback>{getInitials(me.user.displayName)}</AvatarFallback>
            </Avatar>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] font-medium">{me.user.displayName}</span>
              <span className="block truncate text-[11px] text-muted-foreground">
                {organizationLine}
              </span>
            </span>
            <ChevronsUpDown className="size-3.5 text-muted-foreground" aria-hidden="true" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="start" className="w-[248px]">
          <DropdownMenuLabel className="font-normal">
            <span className="block text-sm font-medium">{me.user.displayName}</span>
            <span className="mt-0.5 block text-xs text-muted-foreground">{organizationLine}</span>
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuItem asChild>
            <Link to="/settings" onClick={onNavigate}>
              <Settings aria-hidden="true" />
              设置
            </Link>
          </DropdownMenuItem>
          <DropdownMenuItem asChild variant="destructive">
            <a href={logoutPath} onClick={() => clearLocalIdentityCaches(me.user.id)}>
              <LogOut aria-hidden="true" />
              退出登录
            </a>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            asChild
            variant="ghost"
            size="icon-sm"
            className="shrink-0 text-muted-foreground hover:text-destructive"
          >
            <a
              href={logoutPath}
              aria-label="退出登录"
              onClick={() => clearLocalIdentityCaches(me.user.id)}
            >
              <LogOut aria-hidden="true" />
            </a>
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top">退出登录</TooltipContent>
      </Tooltip>
    </div>
  );
}

function SidebarSkeleton({ rows }: { readonly rows: number }) {
  return (
    <div className="flex flex-col gap-1 px-2 py-1" aria-hidden="true">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="flex h-7 items-center gap-2">
          <Skeleton className="size-1.5 rounded-full" />
          <Skeleton className="h-2.5" style={{ width: `${52 + ((index * 13) % 34)}%` }} />
        </div>
      ))}
    </div>
  );
}

interface SidebarEmptyProps {
  readonly message: string;
}

function SidebarEmpty({ message }: SidebarEmptyProps) {
  return <p className="px-2 py-1.5 text-[11px] text-muted-foreground/80">{message}</p>;
}

interface SidebarErrorProps {
  readonly message: string;
  readonly onRetry: () => void;
}

function SidebarError({ message, onRetry }: SidebarErrorProps) {
  return (
    <div className="flex flex-col items-start gap-1 px-2 py-1.5">
      <p className="line-clamp-2 text-[11px] text-muted-foreground">{message}</p>
      <Button variant="ghost" size="sm" className="h-6 px-1.5 text-[11px]" onClick={onRetry}>
        <RotateCcw className="size-3" aria-hidden="true" />
        重试
      </Button>
    </div>
  );
}
