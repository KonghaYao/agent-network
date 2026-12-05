import { useCallback, useEffect, useState } from 'react';
import {
  AuthErrorScreen,
  LoginScreen,
  LoadingScreen,
  authErrorFromLocation,
} from './components/EntryScreens.tsx';
import { ApiError, fetchMe, type MeResponse } from './lib/api.ts';
import { ContactsPage } from './contacts/ContactsPage.tsx';
import { MessagesPage } from './messages/MessagesPage.tsx';
import { ProjectPage, type ProjectSection } from './projects/ProjectPage.tsx';
import { ProjectsPage } from './projects/ProjectsPage.tsx';
import { AgentDetailPage } from './settings/agents/AgentDetailPage.tsx';
import { AgentsPage } from './settings/agents/AgentsPage.tsx';
import { DevicesPage } from './settings/devices/DevicesPage.tsx';
import { OrganizationPage } from './settings/OrganizationPage.tsx';
import type { SettingsSection } from './settings/SettingsShell.tsx';
import { SettingsOverviewPage } from './settings/SettingsOverviewPage.tsx';
import { MyTasksPage } from './tasks/MyTasksPage.tsx';
import { TaskDetailPage } from './tasks/TaskDetailPage.tsx';
import { startPwa } from './pwa/register.ts';

type ViewState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'anonymous' }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'ready'; readonly me: MeResponse };

type Route =
  | { readonly kind: 'projects' }
  | {
      readonly kind: 'project';
      readonly projectId: string;
      readonly section: ProjectSection;
    }
  | { readonly kind: 'tasks' }
  | { readonly kind: 'task'; readonly taskId: string }
  | { readonly kind: 'messages' }
  | { readonly kind: 'contacts' }
  | { readonly kind: 'settings'; readonly section: SettingsSection }
  | { readonly kind: 'agent'; readonly agentId: string }
  | { readonly kind: 'notFound' };

const SECTIONS: readonly ProjectSection[] = [
  'board',
  'activity',
  'members',
  'groups',
  'coordinator',
  'library',
];

export function App() {
  const [view, setView] = useState<ViewState>({ kind: 'loading' });
  const [notice] = useState<string | null>(() => authErrorFromLocation());

  const load = useCallback(async () => {
    setView({ kind: 'loading' });
    try {
      const me = await fetchMe();
      setView(me === null ? { kind: 'anonymous' } : { kind: 'ready', me });
    } catch (error) {
      setView({ kind: 'error', message: messageFor(error) });
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (view.kind === 'ready') void startPwa();
  }, [view.kind]);

  useEffect(() => {
    if (window.location.search.includes('auth_error=')) {
      window.history.replaceState({}, '', window.location.pathname);
    }
  }, []);

  if (view.kind === 'loading') return <LoadingScreen />;
  if (view.kind === 'anonymous') return <LoginScreen notice={notice} />;
  if (view.kind === 'error') return <AuthErrorScreen message={view.message} onRetry={() => void load()} />;

  const route = parseRoute(window.location.pathname);
  if (route.kind === 'notFound') {
    return (
      <main className="centered">
        <section className="card narrow">
          <p className="eyebrow">404</p>
          <h1>页面不存在</h1>
          <p className="muted">链接可能已失效，或你打开了不属于当前导航的地址。</p>
          <a className="secondary button-link" href="/projects">
            返回项目
          </a>
        </section>
      </main>
    );
  }

  if (route.kind === 'messages') return <MessagesPage me={view.me} />;
  if (route.kind === 'contacts') return <ContactsPage me={view.me} />;
  if (route.kind === 'tasks') return <MyTasksPage me={view.me} />;
  if (route.kind === 'task') return <TaskDetailPage me={view.me} taskId={route.taskId} />;
  if (route.kind === 'settings') {
    if (route.section === 'agents') return <AgentsPage me={view.me} />;
    if (route.section === 'devices') return <DevicesPage me={view.me} />;
    if (route.section === 'organization') return <OrganizationPage me={view.me} />;
    return <SettingsOverviewPage me={view.me} />;
  }
  if (route.kind === 'agent') {
    return <AgentDetailPage me={view.me} agentId={route.agentId} />;
  }
  if (route.kind === 'project') {
    return (
      <ProjectPage
        me={view.me}
        projectId={route.projectId}
        section={route.section}
      />
    );
  }
  return <ProjectsPage me={view.me} initialNotice={notice} />;
}

export function parseRoute(pathname: string): Route {
  const parts = pathname.split('/').filter((part) => part !== '');
  if (parts.length === 0) return { kind: 'projects' };
  if (parts[0] === 'messages') return { kind: 'messages' };
  if (parts[0] === 'contacts') {
    return parts.length === 1 ? { kind: 'contacts' } : { kind: 'notFound' };
  }
  if (parts[0] === 'tasks') {
    if (parts.length === 1) return { kind: 'tasks' };
    if (parts.length === 2 && parts[1] !== undefined) {
      return { kind: 'task', taskId: decode(parts[1]) };
    }
    return { kind: 'notFound' };
  }
  if (parts[0] === 'projects') {
    if (parts.length === 1) return { kind: 'projects' };
    if (parts[1] === undefined) return { kind: 'notFound' };
    if (parts.length === 2) {
      return { kind: 'project', projectId: decode(parts[1]), section: 'board' };
    }
    if (parts.length === 3 && parts[2] !== undefined && isSection(parts[2])) {
      return { kind: 'project', projectId: decode(parts[1]), section: parts[2] };
    }
    return { kind: 'notFound' };
  }
  if (parts[0] === 'settings') {
    if (parts.length === 1) return { kind: 'settings', section: 'overview' };
    if (parts.length === 2 && parts[1] !== undefined && isSettingsSection(parts[1])) {
      return { kind: 'settings', section: parts[1] };
    }
    if (parts.length === 3 && parts[1] === 'agents' && parts[2] !== undefined) {
      return { kind: 'agent', agentId: decode(parts[2]) };
    }
    return { kind: 'notFound' };
  }
  return { kind: 'notFound' };
}

function isSection(value: string): value is ProjectSection {
  return (SECTIONS as readonly string[]).includes(value);
}

function isSettingsSection(value: string): value is SettingsSection {
  return ['overview', 'agents', 'devices', 'organization'].includes(value);
}

function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function messageFor(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 401) return '登录已失效，请重新登录。';
    if (error.status === 403) return '当前账号无权执行这个操作。';
    if (error.status === 503) return '身份或数据服务暂时不可用，请稍后重试。';
    return error.message;
  }
  return '网络请求失败，请稍后重试。';
}
