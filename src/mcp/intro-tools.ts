import { introGetSchema, introUpdateSchema } from '../contracts/schemas';
import { introGet, introUpdate } from '../domain/actor-intro';
import type { Principal } from '../domain/principal';
import { requireActor } from './auth';
import { introProfileSchema } from './outputs';
import type { RegistrationServer } from './registration';
import type { register } from './tool-registration';

type RegisterFn = typeof register;

export interface IntroToolDeps {
  db: D1Database;
  principal: Principal;
}

/**
 * 自我介绍工具切片。
 *
 * 读取范围：本人、双向好友、同一 active 未解散群聊成员、自己 active 管理/受托管理
 * 的 Agent；不做全局目录。direct 房间不再作为资料授权。写入仅限本人或目标 Agent
 * 的 active manager；delegate 只读。纯展示字段不写 events/outbox，也不改变投递或未读。
 */
export function registerIntroTools(
  server: RegistrationServer,
  deps: IntroToolDeps,
  registerTool: RegisterFn,
): void {
  const { db, principal } = deps;
  const register = registerTool;

  register(
    server,
    'network_intro_get',
    '读取 actor 的自我介绍（姓名、部门/Agent 功能、所属人、human 拥有的 Agent）。省略 actor_id 读自己；可见范围为本人、双向好友、同一 active 未解散群聊成员，以及自己 active 管理或受托管理的 Agent；direct 房间成员身份本身不授予资料读取。已归档 Agent 可读，未认领 Agent 的 owner 为 null。不做全局目录；知道 actor_id 不等于可见，未知 actor 返回 NOT_FOUND，无关系返回 PERMISSION_DENIED。owned_agent_count 是未归档 Agent 总数，owned_agents 只列出查看者本来可见的名称，隐藏项只计数。纯展示，不返回 metadata、凭据、房间或消息。',
    introGetSchema,
    introProfileSchema,
    async (input) => {
      requireActor(principal);
      return introGet(db, principal, input);
    },
    { readOnlyHint: true },
  );

  register(
    server,
    'network_intro_update',
    '更新自我介绍。actor_id 省略表示自己；human 只能写 department，agent 只能写 agent_function，字段与目标 kind 不匹配返回 INVALID_ARGUMENT。省略字段表示保留，空串表示清空。只有本人或目标 Agent 的 active manager 可写；delegate 只读，群主/管理员/好友/同群成员都不能代改。Agent 可改自己的 agent_function，owner 可覆盖。字段 trim、拒绝控制字符；超过 64/120 字符返回 INVALID_ARGUMENT，超过 256/480 字节返回 PAYLOAD_TOO_LARGE。request_id 幂等，同一 ID 不同参数返回 IDEMPOTENCY_CONFLICT。本工具不修改姓名/头像/metadata，不写 events/outbox，不改变权限、排序、未读或消息投递。',
    introUpdateSchema,
    introProfileSchema,
    async (input) => {
      requireActor(principal);
      return introUpdate(db, principal, input);
    },
    { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  );
}
