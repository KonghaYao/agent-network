import { useQuery } from '@tanstack/react-query';
import { ArrowRight, Clock3, FolderKanban, UsersRound } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { projectsQueryOptions } from '@/features/projects/api';
import { roleLabel } from '@/features/members/lib/member-rules';
import { PROJECT_STATUS_LABELS } from '@/features/projects/lib/project-rules';
import type { ProjectView } from '@/lib/api/types';
import { formatRelativeTime } from '@/lib/utils/format';

export function ProjectsPage() {
  const projects = useQuery(projectsQueryOptions);
  const list = projects.data?.projects ?? [];
  const activeCount = list.filter((project) => project.status === 'active').length;
  const ownedCount = list.filter((project) => project.role === 'owner').length;

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 p-5 sm:p-7 lg:p-9">
      <header>
        <div className="flex items-center gap-2">
          <span className="grid size-9 place-items-center rounded-xl border bg-card text-muted-foreground shadow-xs">
            <FolderKanban className="size-4" aria-hidden="true" />
          </span>
          <div>
            <p className="text-[10px] font-medium tracking-wider text-muted-foreground uppercase">
              工作空间
            </p>
            <h1 className="text-2xl font-semibold tracking-tight">项目</h1>
          </div>
        </div>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted-foreground">
          项目是任务、资料库与交付回执的容器。选择一个项目查看详情、成员与活动。
        </p>
      </header>

      <div className="grid gap-3 sm:grid-cols-3">
        <SummaryMetric label="项目总数" value={projects.isPending ? '—' : String(list.length)} />
        <SummaryMetric label="活跃项目" value={projects.isPending ? '—' : String(activeCount)} />
        <SummaryMetric label="我管理的" value={projects.isPending ? '—' : String(ownedCount)} />
      </div>

      {projects.isPending ? (
        <div className="grid gap-3 sm:grid-cols-2" aria-busy="true">
          <Skeleton className="h-40 rounded-xl" />
          <Skeleton className="h-40 rounded-xl" />
          <Skeleton className="h-40 rounded-xl" />
          <Skeleton className="h-40 rounded-xl" />
        </div>
      ) : null}

      {projects.isError ? (
        <Card className="shadow-none">
          <CardHeader>
            <CardTitle className="text-sm">项目列表加载失败</CardTitle>
            <CardDescription>{projects.error.message}</CardDescription>
          </CardHeader>
          <CardContent>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void projects.refetch()}
            >
              重试
            </Button>
          </CardContent>
        </Card>
      ) : null}

      {projects.isSuccess && list.length === 0 ? (
        <Card className="border-dashed shadow-none">
          <CardContent className="px-6 py-12 text-center">
            <div className="mx-auto grid size-11 place-items-center rounded-xl border bg-muted text-muted-foreground">
              <FolderKanban className="size-5" aria-hidden="true" />
            </div>
            <p className="mt-3 text-sm font-medium">还没有项目</p>
            <p className="mx-auto mt-1 max-w-sm text-xs leading-relaxed text-muted-foreground">
              使用左侧的「新建项目」创建第一个项目。创建后你会成为项目所有者。
            </p>
          </CardContent>
        </Card>
      ) : null}

      {projects.isSuccess && list.length > 0 ? (
        <ul className="grid gap-3 sm:grid-cols-2">
          {list.map((project) => (
            <li key={project.id}>
              <ProjectCard project={project} />
            </li>
          ))}
        </ul>
      ) : null}

      <p className="text-[11px] text-muted-foreground">
        当前版本不支持编辑或归档项目；项目状态由后端返回。
      </p>
    </div>
  );
}

function SummaryMetric({ label, value }: { readonly label: string; readonly value: string }) {
  return (
    <div className="rounded-xl border bg-card p-4 shadow-xs">
      <p className="text-[11px] text-muted-foreground">{label}</p>
      <p className="mt-1 text-2xl font-semibold tracking-tight tabular-nums">{value}</p>
    </div>
  );
}

function ProjectCard({ project }: { readonly project: ProjectView }) {
  return (
    <Link
      to={`/projects/${encodeURIComponent(project.id)}`}
      className="group flex h-full flex-col rounded-xl border bg-card p-4 shadow-xs transition-colors hover:border-foreground/20 hover:bg-accent/40"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="truncate text-sm font-semibold">{project.name}</h2>
          <p className="mt-1 line-clamp-2 min-h-[2.5rem] text-xs leading-relaxed text-muted-foreground">
            {project.description ?? '这个项目还没有描述。'}
          </p>
        </div>
        <ArrowRight
          className="mt-1 size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5"
          aria-hidden="true"
        />
      </div>
      <div className="mt-auto flex flex-wrap items-center gap-1.5 pt-3">
        <Badge variant="outline" className="font-normal">
          {roleLabel(project.role)}
        </Badge>
        <Badge
          variant={project.status === 'active' ? 'secondary' : 'muted'}
          className="font-normal"
        >
          {PROJECT_STATUS_LABELS[project.status]}
        </Badge>
        <span className="ml-auto flex items-center gap-1 text-[11px] text-muted-foreground">
          <UsersRound className="size-3" aria-hidden="true" />
          {project.memberCount}
        </span>
      </div>
      <p className="mt-2 flex items-center gap-1 text-[11px] text-muted-foreground">
        <Clock3 className="size-3" aria-hidden="true" />
        更新于 {formatRelativeTime(project.updatedAt)}
      </p>
    </Link>
  );
}
