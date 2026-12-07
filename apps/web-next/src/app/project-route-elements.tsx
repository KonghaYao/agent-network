import { lazy, Suspense, type ReactNode } from 'react';
import { LoaderCircle } from 'lucide-react';
import { Navigate, useParams } from 'react-router-dom';

const ProjectLayout = lazy(async () => {
  const module = await import('@/features/projects/pages/project-detail-page');
  return { default: module.ProjectDetailPage };
});

const ProjectBoardPage = lazy(async () => {
  const module = await import('@/features/projects/pages/project-board-page');
  return { default: module.ProjectBoardPage };
});

const MembersPage = lazy(async () => {
  const module = await import('@/features/members/pages/members-page');
  return { default: module.MembersPage };
});

const ProjectActivityPage = lazy(async () => {
  const module = await import('@/features/projects/pages/project-activity-page');
  return { default: module.ProjectActivityPage };
});

const ProjectGroupsPage = lazy(async () => {
  const module = await import('@/features/projects/pages/project-groups-page');
  return { default: module.ProjectGroupsPage };
});

const ProjectLibraryPage = lazy(async () => {
  const module = await import('@/features/library/pages/library-page');
  return { default: module.LibraryPage };
});

const ProjectSectionPage = lazy(async () => {
  const module = await import('@/features/projects/pages/project-section-page');
  return { default: module.ProjectSectionPage };
});

function ProjectRouteFallback() {
  return (
    <div
      className="flex min-h-full flex-col items-center justify-center gap-3 p-8 text-center"
      aria-busy="true"
    >
      <LoaderCircle className="size-5 animate-spin text-muted-foreground" aria-hidden="true" />
      <p className="text-xs text-muted-foreground">正在加载项目…</p>
    </div>
  );
}

function ProjectSectionFallback({ label }: { readonly label: string }) {
  return (
    <div
      className="flex min-h-40 flex-col items-center justify-center gap-2 rounded-xl border border-dashed text-center"
      aria-busy="true"
    >
      <LoaderCircle className="size-4 animate-spin text-muted-foreground" aria-hidden="true" />
      <p className="text-xs text-muted-foreground">正在加载{label}…</p>
    </div>
  );
}

function SectionBoundary({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return <Suspense fallback={<ProjectSectionFallback label={label} />}>{children}</Suspense>;
}

export function ProjectLayoutRoute() {
  return (
    <Suspense fallback={<ProjectRouteFallback />}>
      <ProjectLayout />
    </Suspense>
  );
}

export function ProjectBoardRoute() {
  return (
    <SectionBoundary label="Board">
      <ProjectBoardPage />
    </SectionBoundary>
  );
}

export function MembersRoute() {
  return (
    <SectionBoundary label="成员">
      <MembersPage />
    </SectionBoundary>
  );
}

export function ProjectActivityRoute() {
  return (
    <SectionBoundary label="Activity">
      <ProjectActivityPage />
    </SectionBoundary>
  );
}

export function ProjectGroupsRoute() {
  return (
    <SectionBoundary label="Groups">
      <ProjectGroupsPage />
    </SectionBoundary>
  );
}

export function ProjectLibraryRoute() {
  return (
    <SectionBoundary label="Library">
      <ProjectLibraryPage />
    </SectionBoundary>
  );
}

/**
 * Coordinator used to be a project section tab. It is now a chat workspace tab,
 * so old links land on the workspace with the Coordinator tab selected.
 */
export function ProjectCoordinatorRoute() {
  const { projectId } = useParams<{ projectId: string }>();
  return (
    <Navigate
      to={`/projects/${encodeURIComponent(projectId ?? '')}/board?room=coordinator`}
      replace
    />
  );
}

export function ProjectSectionRoute() {
  return (
    <SectionBoundary label="项目分区">
      <ProjectSectionPage />
    </SectionBoundary>
  );
}
