import { Bot, LoaderCircle, MessagesSquare, Power, PowerOff, ShieldCheck } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import type { CoordinatorBinding, CoordinatorPeer } from '@/features/coordinator/api/types';
import {
  BINDING_STATUS_LABELS,
  SESSION_STATUS_LABELS,
} from '@/features/coordinator/lib/coordinator-rules';
import { formatAbsoluteTime } from '@/lib/utils/format';

interface CoordinatorBindingCardProps {
  readonly binding: CoordinatorBinding | null;
  readonly coordinator: CoordinatorPeer | null;
  readonly canWrite: boolean;
  readonly permissionHint: string | null;
  readonly enablePending: boolean;
  readonly onEnable: () => void;
  readonly onRequestDisable: () => void;
}

function bindingBadgeVariant(
  status: CoordinatorBinding['status'],
): 'secondary' | 'muted' | 'outline' {
  if (status === 'active') return 'secondary';
  if (status === 'paused') return 'outline';
  return 'muted';
}

export function CoordinatorBindingCard({
  binding,
  coordinator,
  canWrite,
  permissionHint,
  enablePending,
  onEnable,
  onRequestDisable,
}: CoordinatorBindingCardProps) {
  if (binding === null || binding.status !== 'active') {
    const revoked = binding?.status === 'revoked';
    const paused = binding?.status === 'paused';
    return (
      <Card className="shadow-none">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-sm">
            <Bot className="size-4" aria-hidden="true" />
            Coordinator
            {binding === null ? null : (
              <Badge variant={bindingBadgeVariant(binding.status)} className="font-normal">
                {BINDING_STATUS_LABELS[binding.status]}
              </Badge>
            )}
          </CardTitle>
          <CardDescription>
            Coordinator 是项目内的 Agent，由你发起并拥有独立的私聊会话。启用会创建一个 Agent、
            加入项目成员、建立私聊，并把管理权限授予你。
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <ul className="flex flex-col gap-1.5 text-xs text-muted-foreground">
            <li>• 通过私聊发送请求，或按观察设置响应项目群消息。</li>
            <li>• 同一时间只允许一个活跃运行；冲突时服务端返回 CONFLICT。</li>
            <li>• 运行崩溃或重启后可能显示「状态未知」，界面不会把它当作成功。</li>
          </ul>
          {revoked ? (
            <p className="rounded-md border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
              这个账号之前的 Coordinator 已撤销。可以重新启用一个；旧的运行记录不会恢复。
            </p>
          ) : null}
          {binding === null ? (
            <p className="rounded-md border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
              如果项目里已有其他成员启用的 Coordinator，它的绑定、运行与观察设置只对该发起人可见；
              你仍可以为自己启用一个。
            </p>
          ) : null}
          {paused ? (
            <p className="rounded-md border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
              当前 Coordinator 已暂停。重新启用会创建并绑定一个新的 Coordinator。
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              onClick={onEnable}
              disabled={!canWrite || enablePending}
              title={canWrite ? undefined : (permissionHint ?? undefined)}
            >
              {enablePending ? (
                <LoaderCircle className="animate-spin" aria-hidden="true" />
              ) : (
                <Power aria-hidden="true" />
              )}
              {revoked || paused ? '重新启用 Coordinator' : '启用 Coordinator'}
            </Button>
            {permissionHint === null ? null : (
              <span className="text-xs text-muted-foreground">{permissionHint}</span>
            )}
          </div>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card className="shadow-none">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2 text-sm">
          <Bot className="size-4" aria-hidden="true" />
          {coordinator?.displayName ?? '项目 Coordinator'}
          <Badge variant="secondary" className="font-normal">
            {BINDING_STATUS_LABELS[binding.status]}
          </Badge>
          <Badge variant="outline" className="font-normal">
            {SESSION_STATUS_LABELS[binding.swarmSessionStatus]}
          </Badge>
        </CardTitle>
        <CardDescription>
          只有 binding 发起人可以管理这个 Coordinator
          的观察项、运行与停用。项目其他成员看不到你的观察设置。
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <dl className="grid gap-2 text-xs sm:grid-cols-2">
          <div className="flex items-center justify-between gap-2 rounded-md border px-3 py-2">
            <dt className="text-muted-foreground">模型</dt>
            <dd className="font-medium">{binding.swarmModel}</dd>
          </div>
          <div className="flex items-center justify-between gap-2 rounded-md border px-3 py-2">
            <dt className="text-muted-foreground">启用时间</dt>
            <dd className="font-medium">{formatAbsoluteTime(binding.createdAt)}</dd>
          </div>
        </dl>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" asChild>
            <Link to={`/messages/${encodeURIComponent(binding.directRoomId)}`}>
              <MessagesSquare aria-hidden="true" />
              打开私聊
            </Link>
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="text-destructive hover:text-destructive"
            disabled={!canWrite}
            onClick={onRequestDisable}
          >
            <PowerOff aria-hidden="true" />
            停用 Coordinator
          </Button>
          {canWrite ? (
            <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
              <ShieldCheck className="size-3" aria-hidden="true" />
              你是该 binding 的发起人
            </span>
          ) : (
            <span className="text-xs text-muted-foreground">
              {permissionHint ?? '当前账号没有操作权限。'}
            </span>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
