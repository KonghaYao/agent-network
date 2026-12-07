import { useCallback, useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import { markRoomRead } from '@/features/messages/api';
import { useInboxSse } from '@/features/messages/hooks/use-inbox-sse';
import { ContextHeader } from '@/features/shell/components/context-header';
import { CreateProjectDialog } from '@/features/shell/components/create-project-dialog';
import { LeaveRoomDialog } from '@/features/shell/components/leave-room-dialog';
import { SidebarContent } from '@/features/shell/components/sidebar';
import { StartConversationDialog } from '@/features/shell/components/start-conversation-dialog';
import { useShellData } from '@/features/shell/hooks/use-shell-data';
import { describeActionError } from '@/features/shell/lib/errors';
import { deriveShellContext, type ShellOutletContext } from '@/features/shell/lib/shell-context';
import type { NetworkRoomSummary } from '@/lib/api/types';
import { queryKeys } from '@/lib/query/keys';
import { cn } from '@/lib/utils/cn';

export function AppShell() {
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [createProjectOpen, setCreateProjectOpen] = useState(false);
  const [startConversationOpen, setStartConversationOpen] = useState(false);
  const [leaveTarget, setLeaveTarget] = useState<NetworkRoomSummary | null>(null);
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const data = useShellData();
  useInboxSse(data.me.isSuccess);
  const context = deriveShellContext(
    location.pathname,
    data.projects.data?.projects ?? [],
    data.rooms.data?.rooms ?? [],
  );
  const isMessages = context.section === 'messages';
  const isProjectDetail = context.section === 'projects' && context.projectId !== null;

  const markReadMutation = useMutation({
    mutationFn: (room: NetworkRoomSummary) => markRoomRead(room.id, room.headSeq),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.rooms.all });
      toast.success('已标记为已读');
    },
    onError: (error) => {
      toast.error(describeActionError(error, '标记已读失败，请重试。'));
    },
  });

  const openNav = useCallback(() => {
    setMobileNavOpen(true);
  }, []);
  const onCreateProject = useCallback(() => {
    setMobileNavOpen(false);
    setCreateProjectOpen(true);
  }, []);
  const onStartConversation = useCallback(() => {
    setMobileNavOpen(false);
    setStartConversationOpen(true);
  }, []);
  const onLeaveRoom = useCallback((room: NetworkRoomSummary) => {
    setMobileNavOpen(false);
    setLeaveTarget(room);
  }, []);
  const onRoomLeft = useCallback(
    (roomId: string) => {
      setLeaveTarget(null);
      if (location.pathname === `/messages/${roomId}`) {
        void navigate('/messages');
      }
    },
    [location.pathname, navigate],
  );

  const outletContext = useMemo<ShellOutletContext>(() => ({ openNav }), [openNav]);

  const sidebarProps = {
    data,
    onCreateProject,
    onStartConversation,
    onMarkRoomRead: (room: NetworkRoomSummary) => {
      markReadMutation.mutate(room);
    },
    onLeaveRoom,
  };

  return (
    <div className="flex h-dvh w-full overflow-hidden bg-background text-foreground">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-[60] focus:rounded-md focus:bg-primary focus:px-3 focus:py-2 focus:text-sm focus:text-primary-foreground"
      >
        跳到主要内容
      </a>

      <aside
        aria-label="工作空间导航"
        className="hidden w-[276px] shrink-0 border-r bg-sidebar min-[900px]:flex"
      >
        <SidebarContent {...sidebarProps} />
      </aside>

      <Sheet open={mobileNavOpen} onOpenChange={setMobileNavOpen}>
        <SheetContent
          side="left"
          className="w-[280px] gap-0 border-sidebar-border bg-sidebar p-0 min-[900px]:hidden"
        >
          <SheetTitle className="sr-only">工作空间导航</SheetTitle>
          <SheetDescription className="sr-only">项目、会话、主导航与账号入口</SheetDescription>
          <SidebarContent
            {...sidebarProps}
            onNavigate={() => {
              setMobileNavOpen(false);
            }}
          />
        </SheetContent>
      </Sheet>

      <div className="flex min-w-0 flex-1 flex-col">
        {isMessages || isProjectDetail ? null : (
          <ContextHeader context={context} onOpenNav={openNav} />
        )}
        <div className="flex min-h-0 flex-1">
          <main
            id="main-content"
            className={cn(
              'min-w-0 flex-1',
              isMessages || isProjectDetail
                ? 'overflow-hidden'
                : 'scrollbar-subtle overflow-y-auto',
            )}
          >
            <Outlet context={outletContext} />
          </main>
        </div>
      </div>

      <CreateProjectDialog open={createProjectOpen} onOpenChange={setCreateProjectOpen} />
      <StartConversationDialog
        open={startConversationOpen}
        onOpenChange={setStartConversationOpen}
      />
      <LeaveRoomDialog
        room={leaveTarget}
        onOpenChange={(open) => {
          if (!open) setLeaveTarget(null);
        }}
        onLeft={onRoomLeft}
      />
    </div>
  );
}
