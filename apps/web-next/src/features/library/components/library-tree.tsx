import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, Folder, FolderOpen, Library } from 'lucide-react';
import { queryKeys } from '@/lib/query/keys';
import { LIBRARY_PAGE_MAX, listProjectEntries } from '../api';
import { LIBRARY_TEMPLATE } from '../lib/paths';
import { cn } from '@/lib/utils/cn';

interface LibraryTreeProps {
  readonly projectId: string;
  readonly currentPath: string;
  readonly template: readonly string[];
  readonly onNavigate: (path: string) => void;
}

function isAncestorOf(path: string, candidate: string): boolean {
  return candidate === path || candidate.startsWith(`${path}/`);
}

function LibraryTreeNode({
  projectId,
  path,
  name,
  currentPath,
  onNavigate,
}: {
  readonly projectId: string;
  readonly path: string;
  readonly name: string;
  readonly currentPath: string;
  readonly onNavigate: (path: string) => void;
}) {
  const containsCurrent = isAncestorOf(path, currentPath);
  const [expanded, setExpanded] = useState(containsCurrent);

  const childrenQuery = useQuery({
    queryKey: queryKeys.library.entries(projectId, path, LIBRARY_PAGE_MAX),
    queryFn: () => listProjectEntries(projectId, { path, limit: LIBRARY_PAGE_MAX }),
    enabled: expanded,
    staleTime: 15_000,
  });
  const children = (childrenQuery.data?.entries ?? []).filter((entry) => entry.kind === 'folder');
  const current = currentPath === path;

  return (
    <li role="treeitem" aria-expanded={expanded} aria-selected={current}>
      <div
        className={cn(
          'flex items-center gap-0.5 rounded-md pr-1',
          current ? 'bg-accent text-foreground' : 'text-muted-foreground hover:bg-accent/60',
        )}
      >
        <button
          type="button"
          className="grid size-6 shrink-0 place-items-center rounded-sm hover:bg-muted"
          aria-label={`${expanded ? '收起' : '展开'} ${name}`}
          onClick={() => setExpanded((value) => !value)}
        >
          <ChevronRight
            className={cn('size-3.5 transition-transform', expanded && 'rotate-90')}
            aria-hidden="true"
          />
        </button>
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-1.5 py-1.5 text-left text-xs"
          onClick={() => onNavigate(path)}
        >
          {expanded ? (
            <FolderOpen className="size-3.5 shrink-0" aria-hidden="true" />
          ) : (
            <Folder className="size-3.5 shrink-0" aria-hidden="true" />
          )}
          <span className="truncate">{name}</span>
        </button>
      </div>
      {expanded ? (
        <ul role="group" className="ml-4 border-l pl-1">
          {childrenQuery.isPending ? (
            <li className="py-1 pl-3 text-[11px] text-muted-foreground">加载中…</li>
          ) : null}
          {childrenQuery.isError ? (
            <li className="py-1 pl-3 text-[11px] text-destructive">无法加载子目录</li>
          ) : null}
          {childrenQuery.isSuccess && children.length === 0 ? (
            <li className="py-1 pl-3 text-[11px] text-muted-foreground">没有子目录</li>
          ) : null}
          {children.map((child) => (
            <LibraryTreeNode
              key={child.path}
              projectId={projectId}
              path={child.path}
              name={child.name}
              currentPath={currentPath}
              onNavigate={onNavigate}
            />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

export function LibraryTree({ projectId, currentPath, template, onNavigate }: LibraryTreeProps) {
  const roots = template.length > 0 ? template : LIBRARY_TEMPLATE;
  return (
    <nav aria-label="资料库目录" className="rounded-xl border bg-card p-2">
      <button
        type="button"
        className={cn(
          'flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-xs',
          currentPath === '/'
            ? 'bg-accent font-medium text-foreground'
            : 'text-muted-foreground hover:bg-accent/60',
        )}
        onClick={() => onNavigate('/')}
      >
        <Library className="size-3.5" aria-hidden="true" />
        资料库
      </button>
      <ul role="tree" aria-label="固定模板目录" className="mt-1">
        {roots.map((root) => (
          <LibraryTreeNode
            key={root}
            projectId={projectId}
            path={root}
            name={root.slice(1)}
            currentPath={currentPath}
            onNavigate={onNavigate}
          />
        ))}
      </ul>
      <p className="mt-2 border-t px-2 pt-2 text-[10px] leading-relaxed text-muted-foreground">
        写入限制在 Research、Decisions、Deliverables。
      </p>
    </nav>
  );
}
