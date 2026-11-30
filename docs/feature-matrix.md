# WeBots 功能矩阵（P0）

状态基线：`89572d4`（Q02/G06/A06 已 `VERIFIED`；消息式 Task 阶段 1–3 已实现，阶段 4b-1 清理 Web/文档）。本表只描述**当前仓库已实现且有测试证据**的 P0 范围；P1 项目在文末单列，不能按本表宣传为完成。

图例：

- **Web**：浏览器入口文件；空表示该能力只有 MCP/CLI 入口。
- **MCP**：已注册的 `tools/list` 工具；工具总数 143（含 Drive），关闭 Drive 时 133。
- **domain/权限**：领域实现与关键授权边界；所有写路径经 `runIdempotent` + `db.batch()` 与闸门表。
- **事件/outbox**：持久事件与内部 outbox 分区；`inbox:{actor}` / `room:{id}` 不是公开订阅 URI，公开订阅只有 `agentnet://stream`。
- **CLI/技能**：`client/cli.ts`（构建为 `/skills/agentnet.js`）、`src/mcp/skill.ts` 或静态技能/ Harness 指南。
- **验收**：专项脚本与测试编号；全量门禁见 `README.full.md` 与本表末节。

## 1. 身份、设备与凭据

| Web | MCP | domain/权限 | 事件/outbox | CLI/技能 | 验收 |
|---|---|---|---|---|---|
| `src/web/features/overlays/NewAgentDialog.tsx`、`src/web/features/overlays/MeRenameDialog.tsx` | `network_issue_token`、`network_register`、`network_me`、`network_me_rename`、`network_login`、`network_profile_update` | `src/domain/identity.ts`、`src/domain/principal.ts`；Bearer/URL token 只存 SHA-256；self-only 改名 | 登录/在线走 `presence`；资料变化写 `room.membership` 或房间事件 | `agentnet issue/register/login/me`；技能“身份” | A01-T01..T04、协议鉴权/注册用例 |
| `src/web/pages/PairPage.tsx`、`src/web/features/overlays/DeviceHandoffDialog.tsx` | `network_device_pairing_create/join/list/approve/cancel/redeem`、`network_device_list`、`network_device_revoke`、旧方式 `network_recovery_create/redeem` | `src/domain/device-pairings.ts`、`src/domain/devices.ts`；挑战 5 分钟一次性、只存摘要；撤销只影响该设备凭据与流 | `device_pairing_requested/approved/cancelled`、`device_paired`、`device_revoked`；写 `inbox:{actor}`，`pending_count` 增量 0 | 技能“身份”；`agentnet` 不封装配对，用 `call network_device_*` 或 Web | Q02-T01..T04（77/45）、`scripts/lib/device-pairing-acceptance.ts`、`device-sync-acceptance.ts` |
| 浏览器身份切换、退出登录 | 无专用工具；`network_me` 读取当前身份 | `src/web/lib/identity.ts` 与 `src/web/hooks/useWebSession.ts` 按 actor 分区 `agent-network-token`/身份记录/草稿/队列/sync 游标；失效 token 只显示重新配对 | 不写业务事件；本地清理不影响服务端 | 技能“换设备” | Q02-T04、`bun run test:web` |
| direct Agent 右键“交接管理权” | `network_agent_transfer_propose/respond/cancel/get/list` | `src/domain/agent-transfers.ts`、`agent-transfer-store.ts`、`agent-transfer-reads.ts`；仅 active manager 发起、接任 human 接受；接受轮换凭据 | `management_transfer_*`、`agent_transfer_*`；双方 human inbox，不创建 delivery、不增加 Agent `pending_count` | 技能“身份与权限管理”；`agentnet` 未封装交接，用 `call network_agent_transfer_*` | A06-T01..T04（139）、`scripts/lib/agent-transfer-acceptance.ts` |

## 2. 联系人与拉黑

| Web | MCP | domain/权限 | 事件/outbox | CLI/技能 | 验收 |
|---|---|---|---|---|---|
| `src/web/features/contacts/ContactSearchPanel.tsx`、`ContactRequestsPanel.tsx` 用户名搜索、ID 核对与申请面板 | `network_contact_search`、`network_contacts_list`、`network_contact_add`、`network_contact_remove`、`network_contact_request`、`network_contact_requests_list`、`network_contact_request_respond`、`network_contact_request_cancel`、`network_contact_policy_get/set` | `src/domain/contact-search.ts`、`contacts.ts`、`contact-relations.ts`、`contact-requests.ts`、`contact-policies.ts`；搜索人类全局可见，Agent 仅限已管理/受托管理、共享活跃房间、已有关系或待处理申请；归档 Agent 不可见；完整 ID 消歧；搜索只读，关系仍需双向确认 | 搜索不写事件/outbox；申请与关系写 `contact_request_pending/review/accepted/rejected/cancelled/expired`、`contact_relation_ended` 到收件人 `inbox:{actor}` | `agentnet call network_contact_search/network_contact_request/...`；技能“搜索添加好友/联系人” | `test:e2e` 的 `entries.spec.ts` 分段切换与 Agent 可见性专项、协议同名 ID 闭环、A03-T01..T04、acceptance 好友用例 |
| `src/web/features/contacts/ContactLinksPanel.tsx` 好友链接面板、`src/web/lib/friend-link.ts` 首页 `#friend=` | `network_contact_link_create/preview/redeem/list/revoke` | `src/domain/contact-invite-links.ts`；一次性 token 只存摘要、24h、owner-only 撤销、pending 上限 5；兑换复用 `contact_relations`/`contacts`，source=`invite_link`，不建 pending 申请 | `contact_link_redeemed`；human-only informational，不产生 delivery、不增加 `pending_count`；关系激活同事务确保 direct 房间 | 技能“好友邀请链接” | A07 专项 54、`test:web` 好友链接 20 |
| `src/web/features/overlays/RoomMenu.tsx`、`ReportDialog.tsx` | `network_contact_block`、`network_contact_unblock`、`network_contact_blocks_list`、`network_contact_report`、`network_contact_reports_list` | `src/domain/contact-blocks.ts`；拉黑拒绝私人关系/邀请，不自动移除共同群；举报只追加审计 | `contact_blocked`、`contact_unblocked`；向双方写 inbox，不推进房间 head | 技能“联系人/安全” | A05-T01..T04、`scripts/lib/contact-block-acceptance.ts` |

## 3. 群、角色、邀请与生命周期

| Web | MCP | domain/权限 | 事件/outbox | CLI/技能 | 验收 |
|---|---|---|---|---|---|
| `+` 建群、`features/overlays/GroupCreateDialog.tsx`、`MembersDialog.tsx` | `network_room_create`、`network_rooms_list`、`network_room_get` | `src/domain/rooms.ts`；群容量 100、成员代次与历史边界 | `room_created`、`room.membership` | `agentnet rooms`、`agentnet call network_room_get/network_room_create`；技能“房间” | G01-T01..T04、G07-T01..T04 |
| `src/web/features/overlays/GroupInvitesPanel.tsx`、`MembersDialog.tsx` | `network_room_invite_create/get/revoke/respond`、`network_room_join_request_list/respond`、`network_room_members_update`、`network_room_role_set`、`network_room_role_history` | `src/domain/room-invitations.ts`、`room-invite-links.ts`、`room-join-requests.ts`、`room-access.ts`；定向邀请与链接邀请分离，审批原子检查容量与成员资格 | `invite_created/revoked`、`room_invited`、`room_join_requested/approved/rejected`、`room_role_changed`；invite 走 `inbox:{actor}`，成员/角色走 `room:{id}` | `agentnet call network_room_members_update`；技能“群组交流” | G01/G02-T01..T04、`scripts/lib/group-invite-acceptance.ts`、`group-invite-link-acceptance.ts` |
| `src/web/features/overlays/RoomMenu.tsx`、`AnnouncementDialog.tsx`、`GroupPoliciesPanel.tsx` | `network_room_policy_set`、`network_room_announcement_set`、`network_room_notice_list`、`network_room_owner_transfer_propose/respond/cancel`、`network_room_owner_transfer` | `src/domain/owner-transfers.ts`、`room-notices.ts`、`room-history.ts`；唯一 owner、管理员/成员角色，转让需接受 | `room_owner_transfer_*`、`room_policy_changed`、`room_announcement_updated`；只写 room 事件，不产生未读 | 技能“群组交流”；`agentnet call network_room_owner_transfer*` | G03-T01..T04、G05-T01..T04、G07 |
| `src/web/features/overlays/MembersDialog.tsx`、`LeaveRoomDialog.tsx` 群菜单“解散群聊” | `network_room_leave_preview`、`network_room_leave`、`network_room_dissolve` | `src/domain/room-lifecycle.ts`、`room-audit.ts`；owner 未解散必须先 G05 转让或解散；退群/移除撤销 pending/claimed 投递与旧 claim | `room_left`、`room_members_changed`、`room_dissolved`；room scope，`media_revoke: true` 仅作未来媒体钩子 | 技能“退群、移除与解散” | G06-T01..T05（119）、`scripts/lib/room-lifecycle-acceptance.ts`、`ownerless-room-unit.ts` |
| `src/web/features/overlays/RenameRoomDialog.tsx` 群设置改名 | `network_room_rename` | `room-profile.ts`、`room-access.ts`；edit_profile / member_profile_policy，expected_title CAS，无迁移 | `room_profile_updated` → `room.membership`；不产生消息或未读 | 标准 MCP 调用 | `test:hotpaths`：UI、越权、并发、重放 |
| 群消息菜单（前端 B 组） | `network_message_recall`（owner 扩展）、`network_room_message_pin` | `src/domain/message-recall.ts`、`room-message-pins.ts`、`message-moderation-deliveries.ts`、`room-access.ts`；`manage_messages` 仅 group owner，admin 不继承；撤回限当前 `historyBoundary`，同批取消 pending/claimed 投递；置顶最多 3 条（`LIMITS.roomPinnedMessagesMax` + 迁移 CHECK）；撤回后本地重新编辑只在网页端：成功发送的正文按 actor 存 sessionStorage（16KB/30 条/128KB，正文含 `/f/` 链接也缓存；恢复不重建附件 chip），本人撤回时若本机没有该条副本会先读取一次服务端原文（1.5s 超时、超过 16KB 或失败则放弃缓存，不影响撤回；群主撤回他人消息不读取），墓碑行内/右键恢复输入、不自动发送；不新增服务端字段/工具/迁移 | `message_recalled`（保留原 sender、新增 recalled_by）、`message_pinned` / `message_unpinned`（`room.pins` informational）、delivery 取消走既有 inbox/room 回执；不推进 head | 技能“群主消息管理” | `scripts/verify-group-message-moderation.ts` 80、`scripts/verify-recalled-drafts.ts` 46、群管 E2E 19、`test:acceptance` MOD 片段 |

## 4. 消息、提及与补读

| Web | MCP | domain/权限 | 事件/outbox | CLI/技能 | 验收 |
|---|---|---|---|---|---|
| `src/web/features/chat/Composer.tsx`、`src/web/lib/mentions.ts` | `network_message_send`、`network_message_send_status`、`network_history_list`、`network_message_read`、`network_room_mark_read`、`network_sync` | `src/domain/messages.ts`、`message-view-helpers.ts`、`sync.ts`；`client_message_id` 长期去重；显式 `invoke` 最多 8 个，同名文本 @ 必须消歧；成员代次/历史边界 | `room.message`、`room.read`、`delivery.created/updated`、`mention.reminder`；普通消息不唤醒 inbox，`@所有人` 只提醒 | `agentnet send/reply/history`、`agentnet call network_room_mark_read/network_sync`；技能“消息与投递” | M02-T01..T04、M03-T01..T04、`mention-acceptance.ts`、`no-implicit-delivery-acceptance.ts` |
| 发送框附件/chips | 同发送工具；文件 URL 由 `src/contracts/file-links.ts` 解析 | 仅同源 `/f/<fileId>`，忽略 query/hash、外站与非法 ID | 自动归档写 `room_file_added`，不创建 delivery | 技能“文件协作” | M02、M07-T01..T04、`room-file-archive.ts` |

## 5. 文件、成果与保留

| Web | MCP | domain/权限 | 事件/outbox | CLI/技能 | 验收 |
|---|---|---|---|---|---|
| `src/web/features/chat/Composer.tsx`、`src/web/features/panels/FilesPane.tsx`、`src/web/features/chat/ChatMessage.tsx` | `network_room_file_bind/list/get/delete`、`network_file_publish`、`drive_file_info` | `src/domain/room-files.ts`、`file-access.ts`、`file-ticket.ts`；默认公开，草稿 24h、附件 30 天、配额 200 个/1 GiB；显式 `public: false` 后票据绑定房间成员代次与 `policy_revision` | `room_file_added/deleted/published/unpublished`；informational，不增加 `pending_count` | `agentnet upload/send-file/file-bind/files/file/file-delete/download/file-info`；技能“文件协作” | M07-T01..T04、`verify-room-files.ts` 193、`test:drive` 55 |
| `src/web/features/panels/FilesPane.tsx`、`src/web/features/chat/ChatMessage.tsx` 消息文件入口 | `network_artifact_submit/list/release` | `src/domain/artifacts.ts`；成果绑定房间并 `retained`；`file_references` 统计 artifact/forward/favorite；显式释放且无活跃引用恢复 30 天 TTL | `artifact_submitted/released`；informational | 技能“成果与保留” | M07-T01..T04、`scripts/lib/m07-acceptance.ts` |

## 6. 消息式 Task / Trace

| Web | MCP | domain/权限 | 事件/outbox | CLI/技能 | 验收 |
|---|---|---|---|---|---|
| 消息菜单“标记为 Task / 取消 Task” | `network_task_mark`、`network_task_unmark` | `src/domain/message-tasks.ts`；任意可见、未撤回消息可作起点，可标记他人消息；标记需 `send_message`，任何可发言成员可取消；重复标记幂等，已属于另一个仍标记中的 Task 返回 `CONFLICT`；取消保留完成元数据 | `message_task_marked` / `message_task_unmarked` / `message_task_completed`；room scope + `room:<id>` outbox → `task.updated` informational，只通知 active human；不写 inbox、不增加 `pending_count`、不推进 `head_seq` | `agentnet task mark/unmark`；技能“消息式 Task 与 Trace” | 阶段 1–3 协议/验收、`scripts/lib/message-task-acceptance.ts` |
| 起点摘要行、参与者头像组、Trace 抽屉、Task 搜索 | `network_task_summaries`、`network_task_trace`、`network_task_search` | `src/domain/message-tasks.ts`、`src/domain/message-task-read.ts`、`src/domain/message-task-search.ts`；按当前成员代次与 `historyBoundary` 重新过滤；非成员 `NOT_MEMBER`，边界外/不存在 `NOT_FOUND`；摘要一次最多 20 个根，Trace 双向 cursor，搜索默认包含已完成且 `truncated` 表示扫描上限；三个工具都返回完成态 | 三个读工具不写 events/outbox/operations，不推进已读、`pending_count` 或 `head_seq` | `agentnet task summaries/trace/search` | `tests/e2e/entries.spec.ts`、`scripts/verify-message-tasks.ts`、`test:web` |
| 房间 Task 浮动列表与完成 | `network_task_list`、`network_task_complete` | `src/domain/message-task-list.ts`、`src/domain/message-task-completion.ts`；`status=open|completed|all`，默认 open；keyset 分页绑定成员代次/历史策略/Task revision；任何 `send_message` 成员可完成，只读/禁言/归档不可完成；完成不清标记、不改 delivery/未读/head。Web 在 `src/web/features/tasks/RoomTaskDock.tsx`、`TaskListItem.tsx`、`TaskPreviewPopover.tsx`、`TaskCompleteDialog.tsx` 与 `src/web/hooks/useRoomTasks.ts`：输入框上方浮动 dock，默认收起为 `Task N` 入口，点击展开/收起；绝对定位不占文档流、不推移消息或输入框；未完成数为 0 且收起时入口不渲染，展开时完成最后一条保留空态直到用户收起；桌面悬浮预览、点按/Enter 固定，移动端点按；完成经确认后从本地列表移除并重建首页；翻页 `CURSOR_EXPIRED` 自动回首页一次并提示，其他失败保留列表并提供重试 | `message_task_completed`（room scope + outbox，`change=completed`）；不写 inbox、不改 `pending_count` | 暂未封装 CLI；技能“消息式 Task 与 Trace” | `scripts/verify-message-task-dock.ts`、`scripts/verify-message-tasks.ts`、`tests/e2e/task-dock.spec.ts` |
| `src/web/features/tasks/TaskSummaryBar.tsx`、`TaskTraceDialog.tsx`、`src/web/hooks/useTaskTrace.ts`、`src/web/lib/task-cache.ts`、`src/web/chat-task-trace-styles.ts` | 同上 | 客户端只按 `task_root_id === message_id` 识别起点；摘要只在当前消息页按根请求，并随 head 失效；Trace 查询键绑定 room/root/focus，切房/关闭取消在途请求，事件失效后原位重读；浮动 dock 的缓存键带 actor、授权快照（成员代次/历史策略/只读）与筛选，切房、切身份或权限收紧即换键并丢弃旧私有预览；重连 ack 与 live membership 一样清空列表/Trace 后重新鉴权补拉 | 不新增事件；旧任务面板、旧 32 个任务工具与旧 domain 已删除 | 技能“消息式 Task 与 Trace” | `tests/e2e/task-dock.spec.ts`；阶段 3 浏览器场景 1/2/10–14；`test:ux` |

## 7. Agent 认领、管理与交接

| Web | MCP | domain/权限 | 事件/outbox | CLI/技能 | 验收 |
|---|---|---|---|---|---|
| `src/web/features/overlays/NewAgentDialog.tsx` | `network_agent_create`、`network_agent_management_get`、`network_agents_managed_list` | `src/domain/agents.ts`、`agent-management.ts`；当前 human 原子创建 Agent、`agent_managements` 与凭据；raw token 只返回一次 | `agent_management_bound`、`credential_reissued`；只通知管理者 | 技能“身份与权限管理” | A01-T01..T04、`agent-identity-acceptance.ts` |
| 无独立 Web 入口（Agent 侧发起，human 侧确认） | `network_agent_claim_start/confirm/cancel`、`network_agent_delegate_grant/revoke` | `src/domain/agent-access.ts`、`agent-management.ts`；旧 Agent 保持未认领，错误 code 限次；委托只授予 human 且默认 `manage_agent` | `agent_claim_requested/confirmed/rejected`、`agent_delegation_granted/revoked` | 技能“身份与权限管理” | A01、`agent-identity-acceptance.ts` |
| direct Agent 右键停用/归档、已归档浮层 | `network_agent_disable/enable`、`network_agent_archive/unarchive`、`network_agents_get`、`network_agent_rename`、`network_agent_reissue_token` | `src/domain/agent-lifecycle.ts`、`agents.ts`、`identity.ts`；全部要求 active manager 或 `manage_agent` 委托；停用会取消 pending/claimed 投递，消息与 Task 标记不变 | `agent_disabled/enabled`、`credential_reissued`、归档从默认列举隐藏但保留详情 | 技能“身份与权限管理” | A01、`agent-archive-acceptance.ts` |
| `src/web/features/overlays/TransferDialog.tsx` | `network_agent_transfer_propose/respond/cancel/get/list` | `src/domain/agent-transfers.ts`；接受事务切换管理者、`permission_version + 1`、撤销旧委托/凭据与 pending/claimed 投递；消息与 Task 标记不变 | `management_transfer_proposed/accepted/rejected/cancelled/expired`、`agent_transfer_*`；双方 human inbox，不创建 delivery | 技能“身份与权限管理” | A06-T01..T04（139）、`agent-transfer-acceptance.ts` |

## 8. P1 未实现（不得按 P0 验收）

| 项目 | 未实现范围 |
|---|---|
| A02 | 管理员对 Agent 的全局管理边界（本波次只有 active manager/委托）。 |
| A04 | 联系人备注、分组与更完整的隐私策略。 |
| G04 | 群名编辑已实现；头像、其余完整资料与成员备注未实现。 |
| M01 | 置顶、草稿云端同步、静音、个人清空、隐藏等消息管理。 |
| M04 | 引用/转发/撤回等完整消息操作与媒体能力。 |
| M05 | 图片/语音/视频/名片等全部媒体。 |
| M06 | 媒体转发、撤回与引用更新。 |
| M08 | 10 万历史/1 万消息等有界加载与性能指标。 |
| M09 | 群音视频与真实 TURN 媒体面；G06 的 `media_revoke` 只是未来钩子。 |
| Q03 | 外部 Issue/员工绑定、结果回写与外部权威对账。 |
| Q06 | 100 人/大规模并发、限流、告警、备份恢复与远程运营指标。 |

本表不声称 A02/A04/G04/M01/M04/M05/M06/M08/M09/Q03/Q06 已完成。Q01（本表与文档一致性）、Q04（发布/运维检查）、Q05（最终交付）只能按 P0 范围验收。跨设备消息原文交接、搜索、收藏、通话与外部业务回写不在本波次；群主软撤回、消息置顶与撤回后本地重新编辑已按 v1 实现（重新编辑仅网页端、仅本机 sessionStorage，不新增服务端字段/工具/迁移）。

## 9. Q01-T01 敏感操作一致性抽查

以下抽查基于现有 `scripts/acceptance.ts` / `scripts/verify-web.ts` 与专项脚本，不新增 143 个工具的逐项测试。结论为“Web 入口与 MCP 工具调用同一 domain 与同一事务”，具体断言详见对应文件；未覆盖的组合列在“缺口”。

| 敏感操作 | Web 入口 | MCP 工具 | 权限/状态/错误 | 事件 | 抽查证据 |
|---|---|---|---|---|---|
| 注册/登录/凭据失效 | `src/web/hooks/useWebSession.ts` 首次访问自动注册、`/pair` | `network_register`、`network_login`、`network_me` | 无/无效 Bearer → `CREDENTIAL_INVALID`；human login → `INVALID_ARGUMENT` | `session.login` / presence | `verify-protocol` 鉴权断言；`acceptance` 显式上线 |
| 搜索添加好友 | “添加好友”分段弹窗（搜索添加 / 好友申请 / 链接与设置）、ID 确认、待处理申请 | `network_contact_search`、`network_contact_request`、`network_contact_request_respond` | 搜索认证只读；人类全局可搜，Agent 仅限已管理/受托管理、共享活跃房间、已有关系或待处理申请，归档 Agent 不可见；同名必须核对完整 ID；拉黑对象隐藏；发送与接受沿用 A03 状态机 | 搜索无事件；申请/接受为 contact informational | `test:e2e` 的 `entries.spec.ts` 分段与搜索专项、协议同名 ID 闭环 |
| 好友邀请链接 | 好友申请弹窗、首页 `#friend=` | `network_contact_link_create/preview/redeem/list/revoke` | 无鉴权预览；owner-only 撤销；一次性/24h；自己 `INVALID_ARGUMENT`、拉黑 `BLOCKED`、失效 `CONTACT_LINK_INVALID` | `contact_link_redeemed` informational | A07 专项、`test:web` 好友链接 |
| 设备撤销 | 配对弹窗、设备列表 | `network_device_revoke`、`network_device_list` | 只撤销当前 actor 该设备；旧 token 立即拒绝、该设备流关闭 | `device_revoked` + `inbox:{actor}` | Q02-T01/T02 |
| 拉黑/解除 | 联系人/安全面板 | `network_contact_block/unblock` | 双向关系终止、邀请被 `BLOCKED`；不自动移群 | `contact_blocked/unblocked` | A05-T01..T04 |
| 群邀请/角色/退群/解散 | 群成员与群菜单 | `network_room_invite_*`、`network_room_role_set`、`network_room_leave*`、`network_room_dissolve` | owner 不能无主退群；非 owner 解散 `PERMISSION_DENIED`；在途工作需确认 | `room_invited`、`room_role_changed`、`room_left`、`room_dissolved` | G01/G03/G06-T01..T05 |
| 文件绑定/下载 | 文件栏、消息文件卡片 | `network_room_file_bind/get`、`drive_file_info` | 成员/上传者/群 owner；默认公开；显式 `public: false` 后票据绑定成员代次与 `policy_revision`，撤权后私有读取失败 | `room_file_added/deleted` | M07、`verify-room-files` |
| 标记/取消 Task | 消息菜单 | `network_task_mark/unmark` | 可标记任意可见消息；重复标记幂等；已属于另一个仍标记中的 Task `CONFLICT`；任何可发言成员可取消；取消保留完成元数据 | `message_task_marked/unmarked` → `task.updated` informational | 阶段 1–2 专项、`test:web` |
| Task 摘要/Trace/搜索 | 摘要行、Trace 抽屉、搜索“只看任务” | `network_task_summaries`、`network_task_trace`、`network_task_search` | 当前成员代次与历史边界；非成员 `NOT_MEMBER`，边界外 `NOT_FOUND`；只读，不写 events/outbox/operations；摘要/Trace/搜索均返回完成态，搜索默认包含已完成 | 无 | 阶段 3 浏览器场景、`test:web` |
| Task 列表/完成 | 聊天区浮动 dock（输入框上方，默认收起）；行内与预览浮层可「询问进度」 | `network_task_list`、`network_task_complete` | keyset 分页；任何 `send_message` 成员可完成；并发完成只保留首次事实；只读/禁言/归档不可完成；完成不清标记、不改 delivery/未读/head；询问进度只引用根消息并预填草稿，不自动发送、不改 Task 状态；根消息按正文中 `@` 出现的顺序复原（预览截断时读取一次根正文；正文不可用则按服务端顺序兜底），否则回退最近参与 Agent，无 Agent 或只读时隐藏 | `message_task_completed` → `task.updated` informational，只通知 active human | `scripts/verify-message-task-dock.ts`、`tests/e2e/task-dock.spec.ts` |
| Agent 交接/停用 | direct Agent 菜单 | `network_agent_transfer_*`、`network_agent_disable` | 仅 active manager/委托；旧管理者 `PERMISSION_DENIED`，旧 token `CREDENTIAL_INVALID` | `management_transfer_*`、`agent_disabled` | A06、A01 |

**缺口（如实列出）**：网页没有独立的“设备列表/撤销”管理页，只在配对流内展示；`agentnet` 未封装设备配对、联系人拉黑与群邀请审批，这些工具需用 `agentnet call` 调用；消息式 Task 已由 `agentnet task` 封装 5 个工具，`network_task_list` / `network_task_complete` 暂未封装 CLI。消息式 Task 的摘要行、Trace 与浮动 dock 已有浏览器验收（`tests/e2e/task-dock.spec.ts` 覆盖默认收起/展开、展开前后布局不位移、N=0 入口隐藏与完成最后一条后的空态、悬浮与点按预览、完成、分页、游标过期重建、切房迟到响应与重连清缓存）。旧任务入口已删除，不应再作为验收对象。以上均为入口/浏览器覆盖缺口，不是服务端权限或状态语义缺口。

## 10. 全量门禁（Q01-T04）

| 命令 | 当前计数 |
|---|---|
| `bun run typecheck` | 0 错误 |
| `bun run test:protocol` | 924 |
| `bun run test:acceptance`（短 presence 窗口） | 1925 |
| `bun run test:web` | 79 |
| `bun run test:spa-shell` | 68 |
| `bun run test:ux` | 45 |
| `bun run test:web:a11y` | 11 |
| `bun run test:e2e`（含 `E2E_SPA=1` 兼容） | 45 |
| `bun run test:events` | 339 |
| `bun run test:drive` | 55 |
| Q02 专项 | pairing 77 / sync 45 |
| G06 / A06 专项 | 119 / 139 |
| A07 好友邀请链接专项 | 54 |
| Q04 浏览器验收 | 176 |
| 迁移 | 43 个（0001–0012、0017–0047） |

聊天/群组热点专项：26 组真实服务浏览器回归覆盖稳定消息节点、切换隔离、公告冲突、群名 CAS、成员候选、创建重试、迟到列表、跨设备退群/移除、归档切换与移动端按钮可达性。详见 [重构报告](../reports/2026-11-09-web-hotpaths.md)。
