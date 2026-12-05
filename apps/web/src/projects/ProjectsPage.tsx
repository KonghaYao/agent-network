import { useCallback, useEffect, useMemo, useState } from 'react';
import { AppHeader } from '../components/AppHeader.tsx';
import { EmptyBlock, ErrorBlock, InlineNotice, LoadingBlock } from '../components/Feedback.tsx';
import { OrganizationBar } from '../components/OrganizationBar.tsx';
import type { MeResponse } from '../lib/api.ts';
import { roleLabel } from '../lib/board-rules.ts';
import { readRecentProjectIds } from '../lib/people.ts';
import {
  describeApiError,
  listProjects,
  type ProjectView,
} from '../lib/project-api.ts';
import { CreateProjectDialog } from './CreateProjectDialog.tsx';
import './projects.css';

type ListState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'ready'; readonly projects: readonly ProjectView[] };

export function ProjectsPage({
  me,
  initialNotice,
}: {
  readonly me: MeResponse;
  readonly initialNotice?: string | null;
}) {
  const [state, setState] = useState<ListState>({ kind: 'loading' });
  const [search, setSearch] = useState('');
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState<string | null>(initialNotice ?? null);

  const load = useCallback(async () => {
    setState({ kind: 'loading' });
    try {
      const body = await listProjects();
      setState({ kind: 'ready', projects: body.projects });
    } catch (error) {
      setState({ kind: 'error', message: describeApiError(error) });
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const projects = state.kind === 'ready' ? state.projects : [];
  const recent = useMemo(() => {
    if (state.kind !== 'ready') return [];
    const byId = new Map(projects.map((project) => [project.id, project]));
    return readRecentProjectIds(me.user.id)
      .map((id) => byId.get(id))
      .filter((project): project is ProjectView => project !== undefined);
  }, [state.kind, projects, me.user.id]);

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (term === '') return projects;
    return projects.filter(
      (project) =>
        project.name.toLowerCase().includes(term) ||
        (project.description ?? '').toLowerCase().includes(term),
    );
  }, [projects, search]);

  const onCreated = (projectId: string) => {
    window.location.assign(`/projects/${projectId}`);
  };

  return (
    <div className="workspace-shell">
      <AppHeader me={me} current="projects" />
      <main className="workspace-main projects-main">
        <section className="page-heading">
          <div>
            <p className="eyebrow">项目</p>
            <h1>你的工作空间</h1>
            <p className="muted">
              当前组织内的项目，只显示你作为成员可访问的范围。可从项目进入 Board、Activity
              与成员管理。
            </p>
          </div>
          <button className="primary" type="button" onClick={() => setCreating(true)}>
            新建项目
          </button>
        </section>

        {notice === null ? null : (
          <InlineNotice tone="error" role="alert">
            {notice}
            <button
              type="button"
              className="link-button"
              onClick={() => setNotice(null)}
            >
              知道了
            </button>
          </InlineNotice>
        )}

        <OrganizationBar me={me} />

        {state.kind === 'loading' ? <LoadingBlock label="正在读取项目…" /> : null}

        {state.kind === 'error' ? (
          <ErrorBlock
            title="项目列表加载失败"
            message={state.message}
            onRetry={() => void load()}
          />
        ) : null}

        {state.kind === 'ready' ? (
          <>
            <section className="project-toolbar" aria-label="搜索与最近访问">
              <label className="search-field">
                <span className="sr-only">搜索项目</span>
                <input
                  type="search"
                  value={search}
                  placeholder="按名称或描述搜索项目"
                  onChange={(event) => setSearch(event.target.value)}
                />
              </label>
              <span className="count" aria-label={`${String(filtered.length)} 个项目`}>
                {filtered.length}
              </span>
            </section>

            {search.trim() === '' && recent.length > 0 ? (
              <section className="recent-strip" aria-labelledby="recent-title">
                <h2 id="recent-title">最近访问</h2>
                <ul>
                  {recent.map((project) => (
                    <li key={project.id}>
                      <a href={`/projects/${project.id}`}>{project.name}</a>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}

            <section className="projects" aria-labelledby="projects-title">
              <div className="section-heading">
                <h2 id="projects-title">项目列表</h2>
                <span className="count">{projects.length}</span>
              </div>

              {projects.length === 0 ? (
                <EmptyBlock
                  icon="◫"
                  title="还没有项目"
                  description="创建一个项目后，会同时得到固定的 Board、Activity 与成员入口。"
                >
                  <button className="secondary" type="button" onClick={() => setCreating(true)}>
                    创建第一个项目
                  </button>
                </EmptyBlock>
              ) : filtered.length === 0 ? (
                <EmptyBlock
                  icon="⌕"
                  title="没有匹配的项目"
                  description="换一个名称或描述关键词试试，清空搜索会恢复全部项目。"
                >
                  <button className="secondary" type="button" onClick={() => setSearch('')}>
                    清空搜索
                  </button>
                </EmptyBlock>
              ) : (
                <ul className="project-grid">
                  {filtered.map((project) => (
                    <li key={project.id} className="project-grid-item">
                      <a className="project-card" href={`/projects/${project.id}`}>
                        <div className="project-topline">
                          <span className={`role role-${project.role}`}>
                            {roleLabel(project.role)}
                          </span>
                          <span className="project-date">
                            {project.memberCount} 名成员
                          </span>
                        </div>
                        <h3>{project.name}</h3>
                        <p className="muted">
                          {project.description === null || project.description.trim() === ''
                            ? '暂无项目描述'
                            : project.description}
                        </p>
                        <div className="project-topline project-footline">
                          <span>{project.status === 'active' ? '进行中' : '已归档'}</span>
                          <span>更新于 {formatDate(project.updatedAt)}</span>
                        </div>
                      </a>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        ) : null}
      </main>

      {creating ? (
        <CreateProjectDialog
          userId={me.user.id}
          onClose={() => setCreating(false)}
          onCreated={onCreated}
        />
      ) : null}
    </div>
  );
}

function formatDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('zh-CN', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}
