import { Suspense } from 'react';
import {
  Activity,
  FolderKanban,
  LayoutDashboard,
  Library,
  LoaderCircle,
  UsersRound,
  X,
  type LucideIcon,
} from 'lucide-react';
import { Link, Outlet, useLocation, useSearchParams } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { useProjectContext } from '@/features/projects/lib/context';
import {
  PROJECT_PANE_TABS,
  isProjectPaneKey,
  projectPanePath,
  type ProjectPaneKey,
} from '@/features/projects/lib/project-rules';
import { cn } from '@/lib/utils/cn';

const PANE_ICONS: Readonly<Record<ProjectPaneKey, LucideIcon>> = {
  board: LayoutDashboard,
  library: Library,
  members: UsersRound,
  activity: Activity,
};

interface ProjectContextPanelProps {
  readonly mobileOpen: boolean;
  readonly onClose: () => void;
}

/**
 * The global third pane. It reuses the full project work surfaces and becomes
 * an off-canvas drawer below 1280px so the chat keeps the whole width.
 */
export function ProjectContextPanel({ mobileOpen, onClose }: ProjectContextPanelProps) {
  const { detail, projectId } = useProjectContext();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const segments = location.pathname.split('/').filter((segment) => segment.length > 0);
  const paneSegment = segments[2] ?? null;
  const activePane = isProjectPaneKey(paneSegment) ? paneSegment : null;
  const roomId = searchParams.get('room');
  const roomSearch =
    roomId === null || roomId.length === 0 ? '' : `?room=${encodeURIComponent(roomId)}`;

  return (
    <>
      {mobileOpen ? (
        <button
          type="button"
          aria-label="关闭项目侧栏"
          className="fixed inset-0 z-30 bg-black/30 min-[1280px]:hidden"
          onClick={onClose}
        />
      ) : null}

      <aside
        aria-label="项目上下文"
        className={cn(
          'fixed inset-y-0 right-0 z-40 flex w-[92vw] max-w-[520px] flex-col border-l bg-card shadow-xl transition-transform duration-200',
          'min-[1280px]:static min-[1280px]:z-auto min-[1280px]:w-[520px] min-[1280px]:max-w-none min-[1280px]:shrink-0 min-[1280px]:translate-x-0 min-[1280px]:shadow-none min-[1500px]:w-[560px]',
          mobileOpen ? 'translate-x-0' : 'translate-x-full',
        )}
      >
        <div className="flex h-14 shrink-0 items-center gap-2.5 border-b px-3">
          <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
            <FolderKanban className="size-4" aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-[10px] font-medium tracking-wide text-muted-foreground uppercase">
              项目上下文
            </p>
            <p className="truncate text-[13px] font-medium">{detail.project.name}</p>
          </div>
          <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
            {detail.members.length} 名成员
          </span>
          <Button
            variant="ghost"
            size="icon-sm"
            className="min-[1280px]:hidden"
            onClick={onClose}
            aria-label="关闭项目侧栏"
          >
            <X />
          </Button>
        </div>

        <nav aria-label="项目工作区" className="grid shrink-0 grid-cols-4 gap-1 border-b p-1.5">
          {PROJECT_PANE_TABS.map((tab) => {
            const Icon = PANE_ICONS[tab.key];
            const active = activePane === tab.key;
            return (
              <Link
                key={tab.key}
                to={{ pathname: projectPanePath(projectId, tab.key), search: roomSearch }}
                aria-current={active ? 'page' : undefined}
                onClick={onClose}
                className={cn(
                  'inline-flex h-8 items-center justify-center gap-1.5 rounded-md px-2 text-[12px] font-medium transition-colors',
                  active
                    ? 'bg-background text-foreground shadow-xs ring-1 ring-border'
                    : 'text-muted-foreground hover:bg-background/70 hover:text-foreground',
                )}
              >
                <Icon className="size-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate">{tab.label}</span>
              </Link>
            );
          })}
        </nav>

        <div className="scrollbar-subtle min-h-0 flex-1 overflow-y-auto px-4 py-4">
          <Suspense fallback={<PaneFallback />}>
            <Outlet />
          </Suspense>
        </div>
      </aside>
    </>
  );
}

function PaneFallback() {
  return (
    <div className="flex min-h-40 items-center justify-center gap-2 text-xs text-muted-foreground">
      <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
      正在加载项目工作区…
    </div>
  );
}
