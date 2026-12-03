/** Focus relevance 只判断业务关联；不能替代成员资格与历史可见性鉴权。 */
export interface FocusRelevanceSource {
  message_id: string;
  room_id: string;
}

/**
 * 批量读取同一 owner 与来源消息的关联。invoke 持久化为 deliveries；不根据正文猜名字。
 * 当前管理关系是唯一权威，归档 Agent 不再代表 owner。
 */
export async function resolveFocusRelevance(
  db: D1Database,
  owner: string,
  sources: FocusRelevanceSource[],
): Promise<Map<string, boolean>> {
  const result = new Map<string, boolean>();
  const roomsByMessage = new Map<string, Set<string>>();
  for (const source of sources) {
    const rooms = roomsByMessage.get(source.message_id) ?? new Set<string>();
    rooms.add(source.room_id);
    roomsByMessage.set(source.message_id, rooms);
  }
  const ids = [...roomsByMessage.keys()];
  // D1 上限为 100 个绑定参数；为 owner 留出一个。
  for (let index = 0; index < ids.length; index += 90) {
    const batch = ids.slice(index, index + 90);
    const rows = await db.prepare(
      `WITH related_owner(actor_id) AS (SELECT ?), related_actors(actor_id) AS (
         SELECT actor_id FROM related_owner
         UNION
         SELECT management.agent_id FROM agent_managements management
         JOIN actors agent ON agent.actor_id = management.agent_id
         WHERE management.manager_id = (SELECT actor_id FROM related_owner)
           AND management.status = 'active' AND agent.kind = 'agent'
           AND agent.archived_at IS NULL
       )
       SELECT m.message_id, m.room_id,
         (m.sender_id IN (SELECT actor_id FROM related_actors)
          OR r.owner_id = (SELECT actor_id FROM related_owner)
          OR (r.kind = 'direct' AND EXISTS (
            SELECT 1 FROM room_members member WHERE member.room_id = r.room_id
              AND member.actor_id = (SELECT actor_id FROM related_owner) AND member.status = 'active'))
          OR EXISTS (SELECT 1 FROM message_mentions mention WHERE mention.message_id = m.message_id
            AND mention.actor_id IN (SELECT actor_id FROM related_actors))
          OR EXISTS (SELECT 1 FROM deliveries delivery WHERE delivery.message_id = m.message_id
            AND delivery.room_id = m.room_id AND delivery.recipient_id IN (SELECT actor_id FROM related_actors))
         ) AS relevant
       FROM messages m JOIN rooms r ON r.room_id = m.room_id
       WHERE m.message_id IN (${batch.map(() => '?').join(',')})`,
    ).bind(owner, ...batch).all<FocusRelevanceSource & { relevant: number | null }>();
    for (const row of rows.results) {
      // 不允许错误的 room/message 组合借用另一房间的 relevance。
      const rooms = roomsByMessage.get(row.message_id);
      if (rooms?.size === 1 && rooms.has(row.room_id)) {
        result.set(row.message_id, row.relevant === 1);
      }
    }
  }
  return result;
}

/** 角色与 per-job 输入共用，避免重连到旧会话时漏掉 relevance 守卫。 */
export const FOCUS_RELEVANCE_INSTRUCTIONS = [
  'relevance 守卫：候选可见不等于与 owner 有关，仅仅是群成员不足以建卡。',
  '核对来源消息：只有 owner 自己发送、提及/调用 owner 或其 active 且未归档的 Agent、owner 作为成员的 direct、其 Agent 发送、或 owner 是房主时才有关。delivery 必须回到源消息判断，不能只看房间或状态操作者。',
  '与 owner 无关的候选/来源必须 ignore，不要 create/update 卡，也不要生成 todos；有关仍须按现有任务与 todo 规则判断，不要把一般通知自动变成任务。',
].join('\n');
