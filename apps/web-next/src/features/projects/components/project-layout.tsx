import { useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, LockKeyhole, Menu } from 'lucide-react';
import {
  Link,
  Navigate,
  useLocation,
  useOutletContext,
  useParams,
  useSearchParams,
} from 'react-router-dom';
import { AcceptInvitationCard } from '@/features/projects/components/accept-invitation-card';
import { ProjectContextPanel } from '@/features/projects/components/project-context-panel';
import { ProjectWorkspace } from '@/features/projects/components/project-workspace';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { projectDetailQueryOptions } from '@/features/projects/api';
import { ProjectContextProvider } from '@/features/projects/lib/context-provider';
import { ChatReferenceProvider } from '@/features/projects/lib/chat-reference-provider';
import type { ProjectOutletContext } from '@/features/projects/lib/context';
import { isProjectPaneKey, projectPanePath } from '@/features/projects/lib/project-rules';
import type { ShellOutletContext } from '@/features/shell/lib/shell-context';
import { ApiError } from '@/lib/api/types';

export function ProjectDetailPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const { openNav } = useOutletContext<ShellOutletContext>();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const [paneOpen, setPaneOpen] = useState(false);
  const invitationId = new URLSearchParams(location.search).get('invitation');
  const detailQuery = useQuery({
    ...projectDetailQueryOptions(projectId ?? ''),
    enabled: projectId !== undefined,
  });

  if (projectId === undefined) {
    return <ProjectAccessCard title="项目不存在或无权访问" />;
  }

  if (detailQuery.isPending) {
    return <ProjectLayoutSkeleton onOpenNav={openNav} />;
  }

  if (detailQuery.isError) {
    if (detailQuery.error instanceof ApiError && detailQuery.error.status === 404) {
      if (invitationId !== null) {
        return (
          <ProjectLayoutFrame onOpenNav={openNav}>
            <AcceptInvitationCard projectId={projectId} invitationId={invitationId} />
          </ProjectLayoutFrame>
        );
      }
      return <ProjectAccessCard title="项目不存在或无权访问" onOpenNav={openNav} />;
    }
    if (detailQuery.error instanceof ApiError && detailQuery.error.status === 403) {
      return (
        <ProjectAccessCard
          title="当前账号没有读取项目的权限"
          description="需要组织级 task:read 权限。请联系组织管理员，或切换有权限的账号。"
          onOpenNav={openNav}
        />
      );
    }
    return (
      <ProjectLayoutFrame onOpenNav={openNav}>
        <Card className="shadow-none">
          <CardHeader>
            <CardTitle>项目加载失败</CardTitle>
            <CardDescription>{detailQuery.error.message}</CardDescription>
          </CardHeader>
          <CardContent>
            <Button variant="outline" onClick={() => void detailQuery.refetch()}>
              重试
            </Button>
          </CardContent>
        </Card>
      </ProjectLayoutFrame>
    );
  }

  const detail = detailQuery.data;
  const outletContext: ProjectOutletContext = { detail, projectId };

  if (location.pathname.endsWith('/coordinator')) {
    return (
      <Navigate to={`/projects/${encodeURIComponent(projectId)}/board?room=coordinator`} replace />
    );
  }

  const paneParam = searchParams.get('pane');
  if (isProjectPaneKey(paneParam)) {
    const next = new URLSearchParams(searchParams);
    next.delete('pane');
    return (
      <Navigate
        to={{
          pathname: projectPanePath(projectId, paneParam),
          search: next.toString(),
        }}
        replace
      />
    );
  }

  return (
    <ProjectContextProvider value={outletContext}>
      <ChatReferenceProvider key={projectId} onReference={() => setPaneOpen(false)}>
        <div className="flex h-full min-h-0 w-full overflow-hidden">
          <div className="flex min-w-0 flex-1 flex-col">
            <ProjectWorkspace
              detail={detail}
              projectId={projectId}
              onOpenNav={openNav}
              onOpenPane={() => {
                setPaneOpen(true);
              }}
            />
          </div>
          <ProjectContextPanel
            mobileOpen={paneOpen}
            onClose={() => {
              setPaneOpen(false);
            }}
          />
        </div>
      </ChatReferenceProvider>
    </ProjectContextProvider>
  );
}

function ProjectLayoutFrame({
  children,
  onOpenNav,
}: {
  readonly children: ReactNode;
  readonly onOpenNav: () => void;
}) {
  return (
    <div className="flex min-h-full flex-col">
      <div className="flex items-center gap-2 border-b px-3 py-2 sm:px-5">
        <Button
          variant="ghost"
          size="icon-sm"
          className="min-[900px]:hidden"
          onClick={onOpenNav}
          aria-label="打开主导航"
        >
          <Menu />
        </Button>
        <Button asChild variant="ghost" size="sm">
          <Link to="/projects">
            <ArrowLeft />
            项目列表
          </Link>
        </Button>
      </div>
      <div className="mx-auto w-full max-w-3xl flex-1 p-5 sm:p-7">{children}</div>
    </div>
  );
}

function ProjectLayoutSkeleton({ onOpenNav }: { readonly onOpenNav: () => void }) {
  return (
    <ProjectLayoutFrame onOpenNav={onOpenNav}>
      <div className="flex flex-col gap-4" aria-busy="true">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-4 w-full max-w-xl" />
        <Skeleton className="h-4 w-48" />
        <Skeleton className="mt-4 h-48 w-full rounded-xl" />
      </div>
    </ProjectLayoutFrame>
  );
}

function ProjectAccessCard({
  title,
  description = '项目可能已被归档，或你不是当前组织的项目成员。直接访问不会授予额外权限。',
  onOpenNav,
}: {
  readonly title: string;
  readonly description?: string;
  readonly onOpenNav?: () => void;
}) {
  const content = (
    <Card className="shadow-none">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <LockKeyhole className="size-4" aria-hidden="true" />
          {title}
        </CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent>
        <Button asChild variant="outline">
          <Link to="/projects">
            <ArrowLeft />
            返回项目列表
          </Link>
        </Button>
      </CardContent>
    </Card>
  );

  if (onOpenNav === undefined) {
    return <div className="mx-auto w-full max-w-3xl p-5 sm:p-7">{content}</div>;
  }
  return <ProjectLayoutFrame onOpenNav={onOpenNav}>{content}</ProjectLayoutFrame>;
}
