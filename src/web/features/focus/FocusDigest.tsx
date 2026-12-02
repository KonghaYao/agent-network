import { useFocusDigest } from './focus-queries';

/** 表格：每群只显示最近一条，历史记录仍由读取工具保留。 */
export function FocusDigest({ actorId, token, enabled }: {
  actorId: string | null; token: string | null; enabled: boolean;
}) {
  const query = useFocusDigest(actorId, token, enabled);
  const seen = new Set<string>();
  const items = (query.data?.items ?? []).filter((item) => {
    if (seen.has(item.room_id)) return false;
    seen.add(item.room_id);
    return true;
  });
  return (
    <section className="focus-digest" aria-label="最近关注">
      <h3 id="focus-digest-title">最近关注</h3>
      {query.isLoading ? <p role="status">正在读取最近关注…</p> : null}
      {query.isError ? <p role="alert">最近关注暂时不可用。<button type="button"
        className="focus-retry" onClick={() => void query.refetch()}>重试</button></p> : null}
      {!query.isLoading && !query.isError && !items.length ? <p>暂无最近关注摘要</p> : null}
      {items.length ? (
        <div className="focus-digest-scroll">
          <table className="focus-digest-table" aria-labelledby="focus-digest-title">
            <colgroup>
              <col className="focus-digest-col-room" />
              <col className="focus-digest-col-count" />
              <col className="focus-digest-col-progress" />
              <col className="focus-digest-col-time" />
            </colgroup>
            <thead>
              <tr>
                <th scope="col">群</th>
                <th scope="col">新消息</th>
                <th scope="col">一句进展</th>
                <th scope="col">更新</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => {
                const at = new Date(Number(item.created_at));
                const roomName = item.room_name || '群聊';
                return (
                  <tr key={item.digest_id}>
                    <th scope="row" className="focus-digest-room" title={roomName}>
                      <span className="focus-digest-room-name">{roomName}</span>
                    </th>
                    <td className="focus-digest-count">{item.new_message_count}</td>
                    <td className="focus-digest-progress">{item.progress}</td>
                    <td className="focus-digest-time">
                      <time dateTime={at.toISOString()}>
                        {at.toLocaleString('zh-CN', {
                          timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit',
                          hour: '2-digit', minute: '2-digit',
                        })}
                      </time>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}
