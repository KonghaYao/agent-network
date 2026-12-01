import { z } from 'zod';

/** Agent 的所属人；未认领时为 null。 */
export const introOwnerSchema = z.object({
  actor_id: z.string(),
  name: z.string(),
});

/** human 拥有的可见 Agent 摘要；不返回管理版本、凭据或 metadata。 */
export const introOwnedAgentSchema = z.object({
  actor_id: z.string(),
  name: z.string(),
  avatar_url: z.string().nullable(),
});

/**
 * `network_intro_get` / `network_intro_update` 的统一返回视图。
 *
 * `owned_agent_count` 是未归档 Agent 总数；`owned_agents` 只包含查看者本来
 * 可见的名称，因此列表可能短于总数。纯展示字段，不改变任何授权或投递语义。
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
