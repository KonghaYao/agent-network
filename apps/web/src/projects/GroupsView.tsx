import { EmptyBlock } from '../components/Feedback.tsx';
import type { ProjectDetail } from '../lib/project-api.ts';

export function GroupsView({ project }: { readonly project: ProjectDetail }) {
  return (
    <section className="project-section" aria-labelledby="groups-title">
      <div className="section-heading">
        <h2 id="groups-title">项目群聊</h2>
        <span className="count">{project.rooms.length}</span>
      </div>

      {project.rooms.length === 0 ? (
        <EmptyBlock
          icon="◌"
          title="这个项目还没有群聊"
          description="创建项目时勾选“同时创建项目群聊”，群会与项目关联。本轮不提供把已有群追加关联到项目的入口。"
        >
          <a className="secondary button-link" href="/messages">
            打开消息
          </a>
        </EmptyBlock>
      ) : (
        <ul className="group-list">
          {project.rooms.map((room) => (
            <li key={room.roomId} className="group-row">
              <span className="group-avatar" aria-hidden="true">
                {[...(room.title ?? '群')][0] ?? '群'}
              </span>
              <div className="group-copy">
                <strong>{room.title ?? '未命名群聊'}</strong>
                <span className="muted">
                  关联于{' '}
                  {new Intl.DateTimeFormat('zh-CN', {
                    month: 'short',
                    day: 'numeric',
                  }).format(new Date(room.linkedAt))}
                </span>
              </div>
              <a className="secondary button-link" href={`/messages/${room.roomId}`}>
                在消息中打开
              </a>
            </li>
          ))}
        </ul>
      )}
      <p className="section-note">
        项目群成员是项目成员子集；群历史与消息权限仍由消息模块单独校验，不会因为项目关联而扩大可见范围。
      </p>
    </section>
  );
}
