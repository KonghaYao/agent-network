import { z } from 'zod';

/** Agent 的所属人；未认领时为 null。 */
export const introOwnerSchema = z.object({
  actor_id: z.string(),
  name: z.string(),
});

/** human 拥有的 Agent 摘要；不返回管理版本、凭据或 metadata。 */
export const introOwnedAgentSchema = z.object({
  actor_id: z.string(),
  name: z.string(),
  avatar_url: z.string().nullable(),
});

/**
 * `network_room_get.members[].intro` 的紧凑摘要。
 *
 * 只给部门/功能、active owner 与 human 名下未归档 Agent 数；完整 owned
 * Agent 名称用 `network_intro_get`。任何已注册的房间查看者都可读，纯展示，
 * 不改变房间权限、排序、投递或未读。
 */
export const introSummarySchema = z.object({
  department: z.string(),
  agent_function: z.string(),
  owner: introOwnerSchema.nullable(),
  owned_agent_count: z.number(),
});

/**
 * `network_intro_get` / `network_intro_update` 的统一返回视图。
 *
 * `owned_agent_count` 是未归档 Agent 总数；能读取该 human 自我介绍的查看者
 * 会拿到其全部 active 管理 Agent 名称，`owned_agents_truncated` 只表示超过
 * payload 上限的截断。纯展示字段，不改变任何授权或投递语义。
 */
export const introProfileSchema = z.object({
  actor_id: z.string(),
  kind: z.enum(['human', 'agent']),
  name: z.string(),
  avatar_url: z.string().nullable(),
  department: z.string(),
  agent_function: z.string(),
  owner: introOwnerSchema.nullable(),
  owned_agent_count: z.number(),
  owned_agents: z.array(introOwnedAgentSchema),
  owned_agents_truncated: z.boolean(),
  can_edit: z.boolean(),
  updated_at: z.string().nullable(),
});
