import { Activity, ArrowRight, Library, ListTodo, UsersRound, type LucideIcon } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { roleLabel } from '@/features/members/lib/member-rules';
import { projectStatusLabel, projectTabPath } from '@/features/projects/lib/project-rules';
import type { ProjectDetailView } from '@/lib/api/types';
import { formatAbsoluteTime, formatRelativeTime } from '@/lib/utils/format';

interface ProjectOverviewProps {
  readonly detail: ProjectDetailView;
}

export function ProjectOverview({ detail }: ProjectOverviewProps) {
  const { project, members, rooms } = detail;
  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <OverviewMetric label="你的角色" value={roleLabel(project.role)} hint="项目级授权" />
        <OverviewMetric
          label="成员"
          value={String(project.memberCount)}
          hint={`${members.filter((member) => member.kind === 'agent').length} 个 Agent`}
        />
        <OverviewMetric
          label="项目群"
          value={String(rooms.length)}
          hint={rooms.length === 0 ? '尚未关联群聊' : '已关联的项目群'}
        />
        <OverviewMetric
          label="最近更新"
          value={formatRelativeTime(project.updatedAt)}
          hint={formatAbsoluteTime(project.updatedAt)}
        />
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <Card className="shadow-none">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-sm">
              <UsersRound className="size-4" aria-hidden="true" />
              项目群
            </CardTitle>
            <CardDescription>项目关联的群聊；群成员需要单独管理。</CardDescription>
          </CardHeader>
          <CardContent>
            {rooms.length === 0 ? (
              <p className="rounded-lg border border-dashed bg-muted/20 px-4 py-6 text-center text-xs text-muted-foreground">
                这个项目还没有关联群聊。当前版本不支持把已有群聊关联到项目。
              </p>
            ) : (
              <ul className="flex flex-col gap-2">
                {rooms.map((room) => (
                  <li key={room.roomId}>
                    <Link
                      to={`/messages/${encodeURIComponent(room.roomId)}`}
                      className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5 text-sm transition-colors hover:bg-accent"
                    >
                      <span className="min-w-0">
                        <span className="block truncate font-medium">
                          {room.title ?? '项目群聊'}
                        </span>
                        <span className="mt-0.5 block text-[11px] text-muted-foreground">
                          关联于 {formatAbsoluteTime(room.linkedAt)}
                        </span>
                      </span>
                      <ArrowRight
                        className="size-4 shrink-0 text-muted-foreground"
                        aria-hidden="true"
                      />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card className="shadow-none">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-sm">
              <Activity className="size-4" aria-hidden="true" />
              最近活动
            </CardTitle>
            <CardDescription>项目、任务与成员事件按时间倒序记录。</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="flex flex-col gap-2">
              <Link
                to={projectTabPath(project.id, 'activity')}
                className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5 text-sm transition-colors hover:bg-accent"
              >
                <span>查看完整活动时间线</span>
                <ArrowRight className="size-4 text-muted-foreground" aria-hidden="true" />
              </Link>
              <div className="flex flex-wrap gap-2 text-xs">
                <Badge variant="muted" className="font-normal">
                  状态：{projectStatusLabel(project.status)}
                </Badge>
                <Badge variant="muted" className="font-normal">
                  创建于 {formatAbsoluteTime(project.createdAt)}
                </Badge>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <ShortcutCard
          to={projectTabPath(project.id, 'library')}
          icon={Library}
          title="资料库"
          description="文件树、版本与分享将在下一阶段接入。"
        />
        <ShortcutCard
          to={projectTabPath(project.id, 'members')}
          icon={UsersRound}
          title="成员与邀请"
          description="查看角色、邀请成员并管理项目权限。"
        />
      </div>

      <div className="rounded-xl border border-dashed bg-muted/15 p-5">
        <div className="flex items-start gap-3">
          <span className="grid size-9 shrink-0 place-items-center rounded-lg border bg-background text-muted-foreground">
            <ListTodo className="size-4" aria-hidden="true" />
          </span>
          <div>
            <h2 className="text-sm font-semibold">Board 将在下一阶段接入</h2>
            <p className="mt-1 max-w-2xl text-xs leading-relaxed text-muted-foreground">
              任务泳道、负责人、Todo 与依赖会在 Board 阶段读取真实数据。当前页面只展示项目概览，
              不生成占位任务。
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

interface OverviewMetricProps {
  readonly label: string;
  readonly value: string;
  readonly hint: string;
}

function OverviewMetric({ label, value, hint }: OverviewMetricProps) {
  return (
    <div className="rounded-xl border bg-card p-4 shadow-xs">
      <p className="text-[11px] font-medium text-muted-foreground">{label}</p>
      <p className="mt-1.5 truncate text-lg font-semibold tracking-tight">{value}</p>
      <p className="mt-1 truncate text-[11px] text-muted-foreground">{hint}</p>
    </div>
  );
}

interface ShortcutCardProps {
  readonly to: string;
  readonly icon: LucideIcon;
  readonly title: string;
  readonly description: string;
}

function ShortcutCard({ to, icon: Icon, title, description }: ShortcutCardProps) {
  return (
    <Link
      to={to}
      className="group rounded-xl border bg-card p-4 shadow-xs transition-colors hover:bg-accent"
    >
      <div className="flex items-center gap-2 text-sm font-medium">
        <Icon className="size-4 text-muted-foreground" aria-hidden="true" />
        {title}
        <ArrowRight
          className="ml-auto size-4 text-muted-foreground transition-transform group-hover:translate-x-0.5"
          aria-hidden="true"
        />
      </div>
      <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">{description}</p>
    </Link>
  );
}
