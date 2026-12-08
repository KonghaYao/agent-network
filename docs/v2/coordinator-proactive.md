# V2 Coordinator · Board 事件驱动自动整理（m6-24-proactive）

## 目标

Coordinator 不再只响应人类消息：Board 任务与项目成员事件提交后，会在合并窗口结束时自动触发一次
`source_kind = 'proactive'` 的 run，审阅并整理 Board。默认开启、可按 binding 关闭，不向任何群聊或
私聊发送消息。

## 事件来源

不新增第二套业务事件日志。Board 写入本来就在同一事务里向 `events` 的 `project:<id>` 流追加：

- `board.task.created|updated|assigned|reopened|blocked|completed|closed|claimed`
- `board.todo.*`
- `board.dependency.added|removed`
- `project.member.added|role_changed|removed`

Coordinator 的 tick 只读取这些已提交事件，因此：

- Board 主操作不会因为 proactive 失败而回滚；
- 不需要在 `TaskService`/`ProjectService` 里注入 Coordinator 依赖；
- 事件行只含引用与状态，不含消息正文。

`coordinator_proactive_cursors(binding_id, last_event_at)` 保存每个 binding 的扫描游标；
`coordinator_proactive_events` 是去重/合并队列，`(binding_id, source_event_id)` 唯一。队列记录
`event_type`、`entity_type/id`、`actor_user_id`、`payload`、`coalesce_key`、`event_created_at`、
`enqueued_at`、`processed_at`、`run_id`、`ignored_reason`。

## 触发与去抖

- 每个项目选一个 owner binding：仍有效的 active binding 中创建最早、且发起人仍是项目成员的那个。
  一个项目同一时间只有一个 Coordinator 做自动整理。
- 事件先入队；`enqueued_at` 超过 `windowMs = 20s` 后才可消费。同一窗口的事件合并成一个 run。
- request key = `proactive:<project>:<first enqueued_at>:<sorted source event digest>`。
  run 与队列行在同一事务中提交：`createProactiveRun` 要么同时产生 run 并标记事件，要么都不发生；
  重放同一个 key 返回同一个 run。
- 游标扫描带 10s 重叠，`(binding_id, source_event_id)` 唯一键吸收重复；队列上限 200，超出部分
  标记 `queue_overflow`，不会无界增长。

## 防环、并发与预算

- 扫描时排除 `actor_user_id = coordinator_user_id`：Coordinator 自己产生的 Board 事件永远不会
  再次入队。
- 每个项目同时最多一个 proactive run；binding 仍受原有“一个活跃 run”唯一索引约束。
- 两次 proactive run 至少间隔 60s；每个项目滚动 1 小时最多 6 次。
- 预算耗尽时，当前 ready 事件标记 `budget_exhausted` 并丢弃，不排队等预算恢复，避免恢复后突发。
- run 失败/超时只记录 `error_code`/`error_class`，事件已在创建 run 时标记为已处理，不自动重试。

## Prompt 与工具

`buildProactiveRunInput` 包含：

- 触发窗口与事件列表；
- 当前 Board 计数、成员（角色/kind）、任务（状态、assignee、revision、todos、依赖、描述）；
- 最近 20 条 Board/成员活动；
- 明确的自动模式约束：不调用 `network_send`、不做无意义改动、不关闭/重开任务、只分配给明确
  证据指向的活跃成员、每次最多 5 个写入、使用精确 revision 与稳定 request_id。

Coordinator MCP 目录额外注册 `task_dependency_update`（普通 `/mcp` 不注册），因此可补依赖；
Todo 使用既有 `todo_update`。Coordinator 仍是普通项目成员：对 `created_by` 不是自己、自己也不是
assignee 的任务，服务端会返回 `FORBIDDEN`。Prompt 因此要求不要重试，而是在任务文本明确指定了活跃
成员时创建一条后续任务（带 assignee），否则保持 Board 不变并说明原因。这是现有权限模型下的
最小可用整理，不通过提权绕过。

## 可观测与开关

- `coordinator_bindings.proactive_enabled` 默认 true；迁移为已有非 revoked binding 回填游标，
  只处理上线后的事件。
- 关闭时 pending 事件标记 `disabled`；重新开启会重置游标，不补跑关闭期间的事件。
- `GET /api/projects/:projectId/coordinator` 返回 `proactive: { enabled, pendingEvents,
  lastEventAt, runsLastHour, lastRunAt, windowSeconds, runsPerHour }`。
- `PATCH /api/projects/:projectId/coordinator/proactive { enabled }` 仅 binding 发起人可调用。
- 前端 Coordinator 页面有“Board 自动整理”卡片与开关；运行历史用“Board 自动整理”标识 source。
- 日志：`coordinator_proactive_run_submitted`、`coordinator_proactive_budget_exhausted`、
  `coordinator_proactive_tick_failed`。

## 限制

- tick 是 5s 轮询器，事件本身已持久化；进程停机只影响延迟，不会丢事件。
- 自动整理依赖模型判断；工具缺口（例如不能改项目成员角色）会由 prompt 要求报告而不是猜测。
- 事件游标按 `created_at` 重叠扫描；超长事务（超过 10s）提交的旧事件可能依赖下一轮重叠窗口，
  当前 Board 写入均在秒级内完成。

## 验收证据

- `evidence/m6/m6-24-proactive/acceptance.json`：m6_jia 在全新项目 `Dogfood 复验 m6-22 114610`
  创建并移动任务，未发送任何消息；20s 后 proactive run 自动创建后续任务并指派给乙；35s 内无
  自触发运行；关闭开关后新任务事件不再触发运行。
- `evidence/m6/m6-24-proactive/acceptance-existing-project.json`：已有活跃 Board 的项目中同样
  自动触发；当相同后续工作已存在时，模型选择 no change，不重复建任务。
- 复现脚本：`scripts/m6/accept-proactive.mjs`（只读密码来自环境变量，不落盘、不打印）。
