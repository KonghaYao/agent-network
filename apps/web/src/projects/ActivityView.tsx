import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityList } from '../components/ActivityList.tsx';
import { ErrorBlock, LoadingBlock } from '../components/Feedback.tsx';
import {
  describeApiError,
  listActivity,
  type ActivityView as ActivityItem,
  type ProjectDetail,
} from '../lib/project-api.ts';

type ActivityState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'ready'; readonly items: readonly ActivityItem[] };

export function ActivityView({ project }: { readonly project: ProjectDetail }) {
  const [state, setState] = useState<ActivityState>({ kind: 'loading' });

  const load = useCallback(async () => {
    setState({ kind: 'loading' });
    try {
      const items = await listActivity(project.project.id, { limit: 100 });
      setState({ kind: 'ready', items });
    } catch (error) {
      setState({ kind: 'error', message: describeApiError(error) });
    }
  }, [project.project.id]);

  useEffect(() => {
    void load();
  }, [load]);

  const memberNames = useMemo(
    () => new Map(project.members.map((member) => [member.userId, member.displayName])),
    [project.members],
  );

  return (
    <section className="project-section" aria-labelledby="activity-title">
      <div className="board-head">
        <div className="section-heading">
          <h2 id="activity-title">Activity</h2>
          <span className="count">
            {state.kind === 'ready' ? state.items.length : '·'}
          </span>
        </div>
        <button className="secondary" type="button" onClick={() => void load()}>
          刷新
        </button>
      </div>

      {state.kind === 'loading' ? <LoadingBlock label="正在读取项目活动…" /> : null}
      {state.kind === 'error' ? (
        <ErrorBlock
          title="Activity 加载失败"
          message={state.message}
          onRetry={() => void load()}
        />
      ) : null}
      {state.kind === 'ready' ? (
        <ActivityList
          items={state.items}
          memberNames={memberNames}
          emptyLabel="这个项目还没有任务或成员事件。"
        />
      ) : null}

      <p className="section-note">
        活动由已提交的领域事件生成。没有来源会话权限时，只显示“来源会话不可见”，不会泄露会话或消息
        ID；任务详情本身仍按项目成员权限可见。
      </p>
    </section>
  );
}
