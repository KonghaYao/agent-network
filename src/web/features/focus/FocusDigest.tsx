import { useFocusDigest } from './focus-queries';

/** 纯文本列表：每群只显示最近一条，历史记录仍由读取工具保留。 */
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
      <h3>最近关注</h3>
      {query.isLoading ? <p role="status">正在读取最近关注…</p> : null}
      {query.isError ? <p role="alert">最近关注暂时不可用。<button type="button"
        className="focus-retry" onClick={() => void query.refetch()}>重试</button></p> : null}
      {!query.isLoading && !query.isError && !items.length ? <p>暂无最近关注摘要</p> : null}
      {items.length ? <ul>{items.map((item) => (
        <li key={item.digest_id}>
          <span className="focus-digest-text" title={`${item.room_name || '群聊'} · ${item.new_message_count} 条新消息 · ${item.progress}`}>
            {item.room_name || '群聊'} · {item.new_message_count} 条新消息 · {item.progress}
          </span>
          <time dateTime={new Date(Number(item.created_at)).toISOString()}>
            {new Date(Number(item.created_at)).toLocaleString('zh-CN', {
              timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
            })} 更新
          </time>
        </li>
      ))}</ul> : null}
    </section>
  );
}
