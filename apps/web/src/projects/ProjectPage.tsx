import { useCallback, useEffect, useState } from 'react';
import { AppHeader } from '../components/AppHeader.tsx';
import { ErrorBlock, InlineNotice, LoadingBlock } from '../components/Feedback.tsx';
import type { MeResponse } from '../lib/api.ts';
import { ApiError } from '../lib/api.ts';
import { roleLabel } from '../lib/board-rules.ts';
import { rememberProject } from '../lib/people.ts';
import {
  acceptProjectInvitation,
  describeApiError,
  getProject,
  type ProjectDetail,
} from '../lib/project-api.ts';
import { ActivityView } from './ActivityView.tsx';
import { BoardView } from './BoardView.tsx';
import { GroupsView } from './GroupsView.tsx';
import { MembersView } from './MembersView.tsx';
import { ProjectPlaceholder } from './ProjectPlaceholder.tsx';
import './projects.css';

export type ProjectSection =
  | 'board'
  | 'activity'
  | 'members'
  | 'groups'
  | 'coordinator'
  | 'library';

type DetailState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly status: number; readonly message: string }
  | { readonly kind: 'ready'; readonly detail: ProjectDetail };

const NAV: readonly { readonly key: ProjectSection; readonly label: string }[] = [
  { key: 'coordinator', label: 'Coordinator' },
  { key: 'groups', label: 'Groups' },
  { key: 'board', label: 'Board' },
  { key: 'library', label: 'Library' },
];

const SUB_NAV: readonly { readonly key: ProjectSection; readonly label: string }[] = [
  { key: 'activity', label: 'Activity' },
  { key: 'members', label: 'Members' },
];

const SECTION_PATHS: Readonly<Record<ProjectSection, string>> = {
  coordinator: 'coordinator',
  groups: 'groups',
  board: 'board',
  library: 'library',
  activity: 'activity',
  members: 'members',
};

export function ProjectPage({
  me,
  projectId,
  section,
}: {
  readonly me: MeResponse;
  readonly projectId: string;
  readonly section: ProjectSection;
}) {
  const [state, setState] = useState<DetailState>({ kind: 'loading' });
  const invitationId = new URLSearchParams(window.location.search).get('invitation');

  const load = useCallback(
    async (silent = false) => {
      if (!silent) setState({ kind: 'loading' });
      try {
        const detail = await getProject(projectId);
        rememberProject(me.user.id, projectId);
        setState({ kind: 'ready', detail });
      } catch (error) {
        if (silent) return;
        const status = error instanceof ApiError ? error.status : 0;
        setState({ kind: 'error', status, message: describeApiError(error) });
      }
    },
    [projectId, me.user.id],
  );

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="workspace-shell">
      <AppHeader me={me} current="projects" />
      <main className="workspace-main project-main">
        <nav className="breadcrumb" aria-label="面包屑">
          <a href="/projects">项目</a>
          <span aria-hidden="true">/</span>
          <span>
            {state.kind === 'ready' ? state.detail.project.name : '项目'}
          </span>
        </nav>

        {state.kind === 'loading' ? <LoadingBlock label="正在打开项目…" /> : null}

        {state.kind === 'error' ? (
          invitationId !== null && state.status === 404 ? (
            <AcceptInvitationCard
              projectId={projectId}
              invitationId={invitationId}
              onAccepted={() => {
                window.location.assign(`/projects/${projectId}`);
              }}
            />
          ) : (
            <ErrorBlock
              title={state.status === 404 ? '项目不存在或你无权访问' : '项目加载失败'}
              message={
                state.status === 404
                  ? '项目可能已被归档，或你不是当前组织的项目成员。直接访问不会授予额外权限。'
                  : state.message
              }
              onRetry={() => void load()}
            >
              <a className="ghost button-link" href="/projects">
                返回项目列表
              </a>
            </ErrorBlock>
          )
        ) : null}

        {state.kind === 'ready' ? (
          <>
            <header className="project-head">
              <div className="project-head-copy">
                <div className="project-head-top">
                  <h1>{state.detail.project.name}</h1>
                  <span className={`role role-${state.detail.project.role}`}>
                    {roleLabel(state.detail.project.role)}
                  </span>
                </div>
                <p className="muted">
                  {state.detail.project.description === null ||
                  state.detail.project.description.trim() === ''
                    ? '暂无项目描述'
                    : state.detail.project.description}
                </p>
                <p className="project-head-meta">
                  {state.detail.project.memberCount} 名成员 · 更新于{' '}
                  {new Intl.DateTimeFormat('zh-CN', {
                    month: 'short',
                    day: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                  }).format(new Date(state.detail.project.updatedAt))}
                </p>
              </div>
            </header>

            <nav className="project-nav" aria-label="项目导航">
              {NAV.map((item) => (
                <a
                  key={item.key}
                  href={`/projects/${projectId}/${SECTION_PATHS[item.key]}`}
                  aria-current={section === item.key ? 'page' : undefined}
                >
                  {item.label}
                </a>
              ))}
            </nav>

            <div className="project-subnav">
              <nav aria-label="项目次级导航">
                {SUB_NAV.map((item) => (
                  <a
                    key={item.key}
                    href={`/projects/${projectId}/${SECTION_PATHS[item.key]}`}
                    aria-current={section === item.key ? 'page' : undefined}
                  >
                    {item.label}
                  </a>
                ))}
              </nav>
              <span className="project-id" title="项目 ID">
                {projectId.slice(0, 8)}
              </span>
            </div>

            {section === 'board' ? (
              <BoardView project={state.detail} me={me} />
            ) : section === 'activity' ? (
              <ActivityView project={state.detail} />
            ) : section === 'members' ? (
              <MembersView project={state.detail} me={me} onChanged={() => void load(true)} />
            ) : section === 'groups' ? (
              <GroupsView project={state.detail} />
            ) : section === 'coordinator' ? (
              <ProjectPlaceholder
                eyebrow="Coordinator"
                title="Coordinator 界面尚未开放"
                description="项目已经具备固定入口，但本里程碑没有实现 Coordinator 会话、运行状态或派工界面。这里不会伪造功能按钮。"
              />
            ) : (
              <ProjectPlaceholder
                eyebrow="Library"
                title="Library 文件界面尚未开放"
                description="文件空间与 MCP/HTTP 文件工具已在 M3-03a 完成；文件树、编辑、版本与搜索界面属于后续里程碑，本页不提供占位式的假操作。"
              />
            )}
          </>
        ) : null}
      </main>
    </div>
  );
}

function AcceptInvitationCard({
  projectId,
  invitationId,
  onAccepted,
}: {
  readonly projectId: string;
  readonly invitationId: string;
  readonly onAccepted: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const accept = async () => {
    setBusy(true);
    setError(null);
    try {
      await acceptProjectInvitation(projectId, invitationId);
      onAccepted();
    } catch (caught) {
      setError(describeApiError(caught));
      setBusy(false);
    }
  };

  return (
    <section className="invite-accept-card" aria-labelledby="invite-title">
      <p className="eyebrow">项目邀请</p>
      <h1 id="invite-title">接受项目邀请</h1>
      <p className="muted">
        你正在接受项目 <code>{projectId.slice(0, 8)}</code> 的邀请{' '}
        <code>{invitationId.slice(0, 8)}</code>。接受后才会获得项目访问权；链接本身不会授予权限。
      </p>
      {error === null ? null : (
        <InlineNotice tone="error" role="alert">
          {error}
        </InlineNotice>
      )}
      <div className="state-actions">
        <button className="primary" type="button" disabled={busy} onClick={() => void accept()}>
          {busy ? '正在接受…' : '接受邀请'}
        </button>
        <a className="ghost button-link" href="/projects">
          返回项目列表
        </a>
      </div>
    </section>
  );
}
