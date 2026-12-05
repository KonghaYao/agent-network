# WeBots v4.0 Task Focus 验收记录

- 日期：2026-11-27
- 分支：`feat/webots-v4-task-focus`
- 基线：计划开工 WeBots `1b8ccc65`；PR 已合并 `main@f7390b1`，验收在合并后 PR head 执行。Peri-Swarm 联调锁版 `14c2382e0`（当前上游 main 已前进，未追新）；官方 SDK `openai@7.60.0`
- 范围：本地实现与本地/离线验收。已连接本地真实 Peri-Swarm（单副本）与真实模型跑通 live；未做 WeBots 生产部署。
- 总体结论：个人看板、秘书运行时、Watch、四个秘书工具、Web 浮窗与旧 Task 退役的代码已完成；**已启动本地 Peri-Swarm（单副本 + nginx + PG + Rivet）并用真实模型跑通两用户建卡、私有群隔离、私聊改期、归档与重启**。生产规模与日 100 万仍未验收；同根撤权为产品接受的范围外风险。

## 1. 证据等级

| 等级 | 含义 |
| --- | --- |
| 本地通过 | 仓库内脚本或测试真实执行并通过 |
| 本地部分 | 覆盖主路径，但缺少计划要求的真实模型/双 Agent/生产规模条件 |
| 外部阻塞 | 依赖独立部署的 Peri-Swarm、真实模型或生产数据，当前环境无法执行 |
| 未覆盖 | 本波次未实现或未安排 |

## 2. 发布 P0

| # | 计划验收项 | 证据 | 状态 |
| --- | --- | --- | --- |
| P0-1 | 代表性备份升级、空库启动、迁移中断重试、干净快照恢复、旧 Task 零残留、普通 IM 对照 | `q01-upgrade-check` 81 项：0053 后无 task 列/索引/guard/旧表，普通消息/引用链/delivery/未读保留；`verify-drizzle-schema` 397 项；`verify-focus-backup` 11 项：VACUUM 备份/恢复与旧 Task 零列。生产卷快照仍需部署方执行 | 本地通过（生产快照外部阻塞） |
| P0-2 | 两位用户同群、仅林舟开启、周敏独立开启；各自秘书/看板；开启前零作业 | `verify-focus-live`：真实 Swarm + 真实模型两位用户各得独立秘书/卡；`verify-focus-e2e` 覆盖 HTTP 链路 | 本地通过（真实模型） |
| P0-3 | 逐条回放第 1 节；同账号同卡；两人同刻不同列；周敏不泄露验收群/32/32 | `verify-focus-live`：同一委托两卡不同列；私有验收群进展更新林舟原卡；周敏搜索 32/32 为 0、无该来源 | 本地通过（真实模型，第二次运行已合回原卡） |
| P0-4 | 林舟归档后迟到回执、同包补发、旧作业重试、同线程独立复盘 | `verify-focus-live`：归档后补发同包，归档卡版本与列不变；`verify-focus-e2e`/runtime 覆盖归档屏障与重放；`decision_id` 已按 `job_id` 作用域，跨 owner 同 ID 独立处理 | 本地通过（真实模型 + 假 Swarm） |
| P0-5 | 两个工作 Agent 各自领取/报告；同名人员/项目；撤回/退群/收紧边界后读卡 | `verify-focus-live-two-agents`：两个同名 Agent、不同 actor、两条 delivery 分别领取/完成；卡片证据保留两位发送者，流水分别记 recipient；runtime/web 覆盖 restricted 遮蔽 | 本地通过（同名 Agent/项目；撤回退群为代码覆盖） |
| P0-6 | 未发言开启、静默领取、只回「收到」、无 @ 改期、重放 | `verify-focus-live-delivery`：Agent 静默 claim → 卡出现；complete + 无 @ 结果消息 → 原卡进入需要我、来源增加；领取流水 recipient/claimed_by/attempt 正确；runtime 覆盖重放与多条领取 | 本地通过（单 Agent 真实链路） |
| P0-7 | 关页面、双端并发启停、迟到/乱序、模型故障、重启、普通 Agent 不在场 | E2E 停服重启后同一秘书/卡保留；运行时覆盖暂停/重开/代次拒绝/租约；真实模型故障与双端并发未跑 | 本地部分 |
| P0-8 | 独立 Swarm 上同一 SDK 客户端运行秘书与普通群交付角色 | 本地 docker compose 启动单副本 + nginx + PG + Rivet；服务身份 `tools/list` 仅 4 个 Focus 工具；真实模型通过 MCP 建卡/改卡；未跑普通群交付测试角色 | 本地部分通过（单副本，不声称 HA） |
| P0-9 | 4.5 真实链路；断线恢复同一根；串用作业引用；撤权后模型实际输入 | 真实链路已通；产品决定（2026-11-30）同根撤权不在本期范围：Swarm 会话为追加状态，旧内容可能仍留在模型会话/恢复/压缩输入；WeBots 侧证据遮蔽仍生效 | **范围外（产品接受风险，不阻断）** |
| P0-10 | 10 万标注事件：新增 10 卡、更新 5 卡、归档复活 0；同一根会话 | `verify-focus-load`：25 轮 Watch 扫描、100,000 候选、2,000 个作业；新增 10、5 张现有卡更新、归档复活 0、无遗留 assigned；确定性秘书不含真实模型 | 本地通过（业务负载；真实模型成本未测） |
| P0-11 | 带草稿开窗原地收起；跨会话跳到未加载原消息；返回看板 | `verify-focus-web` 59 项：草稿保留、跨房原消息高亮、返回恢复 tab/列/选中/搜索词/滚动断点 | 本地通过 |
| P1-1 | 桌面/手机走查：浮窗、快捷键、中文输入、三列、归档、重开、320px | `verify-focus-web` 覆盖 1440×900、390×844、⌘K、IME、归档、重开；来源会话筛选未实现 | 本地部分 |
| P1-2 | 60 组标注事件评测真实模型；100 用户/10 群/10 msg/s | 真实模型链路已通；60 组评测与 100 用户/10 msg/s 未跑 | 外部阻塞 |
| P1-3 | 千群、日 100 万、10 分钟 10 万突发；P95/积压/token | 未在规模环境执行 | 外部阻塞 |

## 3. 本地验证命令与结果

| 命令 | 结果 |
| --- | --- |
| `bun run typecheck` | 通过 |
| `bun run build:web` | 通过 |
| `bun scripts/verify-focus.ts` | `Task Focus 后端核心通过：137 项检查` |
| `bun scripts/verify-focus-runtime.ts` | `Focus 运行时验收通过：142 项检查`（含跨 owner 同 decision_id 独立处理） |
| `bun scripts/verify-focus-swarm.ts` | `Swarm 客户端验收通过：55 项检查`（含恢复会话刷新与 token 轮换 headers） |
| `bun scripts/verify-focus-web.ts` | `59 项检查通过` |
| `bun scripts/verify-focus-e2e.ts` | 22 项 HTTP 端到端检查通过（假 Swarm；两 owner、归档、重启） |
| `PERI_SWARM_API_KEY=... bun scripts/verify-focus-live.ts` | 20 项真实 Swarm/真实模型检查通过（两用户、私有群、私聊、归档、重启） |
| `PERI_SWARM_API_KEY=... bun scripts/verify-focus-live-delivery.ts` | 12 项真实交付领取/完成/原卡更新检查通过 |
| `bun scripts/verify-focus-load.ts` | 8 项检查通过：10 万事件、2,000 作业、10 新卡/5 更新/0 复活 |
| `bun scripts/verify-focus-backup.ts` | 11 项检查通过：`VACUUM INTO` 备份、integrity_check、Focus 表/迁移记录/旧 Task 列与恢复副本 |
| `PERI_SWARM_API_KEY=... bun scripts/verify-focus-live-two-agents.ts` | 10 项同名双 Agent 交付检查通过 |
| `bun scripts/verify-drizzle-schema.ts` | `schema parity checks passed: 397`（49 个迁移） |
| `bun scripts/verify-mcp-parity.ts` | `MCP parity passed`，Human/Agent 142 工具；服务身份 4 工具 |
| `bun scripts/q01-upgrade-check.ts` | `Q01 升级检查通过: 81 项`（含 0053 零残留） |
| `bun scripts/verify-protocol.ts` | `协议验收通过: 1101 项`（Drive 关闭；Drive 开启时 1115 项；需本地实例与显式 `PUBLIC_ORIGIN`） |
| `bun scripts/q01-doc-check.ts` | `Q01 文档/工具一致性检查通过: 48 项` |
| `bun scripts/verify-web.ts` | `浏览器验收通过 266 项` |
| Playwright `search-ui` / `chat` / `entries` | 17 / 17 / 12 通过 |
| `bun scripts/verify-client-contract.ts` | `client contract acceptance: 70 checks passed` |
| `bun scripts/verify-client-cli.ts` | `358 checks passed` |
| `bun scripts/verify-memory-intake.ts` / `injection` / `contracts` | 全部通过 |
| `bun scripts/verify-message-reply-room.ts` | `跨房间引用链隔离通过：13 项检查` |
| `bun scripts/verify-spa-shell.ts` | `spa shell checks passed: 71` |
| `bun run test:units` | 21 pass / 0 fail |
| `bun scripts/verify-pwa-recovery.ts` / `verify-pwa-update.ts` | 通过 |
| `git diff --check` | 无输出 |

真实 Swarm 部署：2026-11-30 复查上游 `origin/main` 的 sandbox/OpenObserve/mini 能力；本项目明确不启用 OpenObserve 与 peri-sandbox，使用 `environment.type=none` 与 gateway-only Compose（单副本、nginx、PostgreSQL、Rivet），网关换最新 GHCR 镜像后 live 20 项复跑通过。模型 `deepseek-v4-flash`；首轮真实运行曾把私有群进展拆成新卡，强化秘书指令后第二轮合回原卡。`verify-focus-live` 需要 `PERI_SWARM_API_KEY`，不进入默认 CI。

补充：`lenso-alerts` / `lenso-overlays` 的 6 个既有失败在基线 `3227fb9` 同样复现（基线 7 个，含已删除的 TaskTrace 用例）；失败签名与本次改动无关，未纳入本 PR 修复。

## 4. 未覆盖 / 残留风险

1. **同根撤权后的模型输入过滤不在本期范围**：产品决定（2026-11-30）接受该风险。Swarm 会话为追加状态，旧内容可能仍留在模型会话/恢复/压缩输入；WeBots 侧证据遮蔽仍生效，但不应声称模型历史已剔除。该风险不阻断本期发布。
2. **P1 未实现**：
   - 暂停期间对已跟踪未归档卡的进展核对；
   - 首次开启按 C→H 最近 7 天回看（当前从开启水位之后接续）；
   - Web 来源会话筛选；
   - Web 列表超过 50 件时的翻页（计数仍为后端完整口径）。
3. **服务身份边界**：所有秘书共用一个部署 Bearer；服务身份 `tools/list` 已收窄为 4 个 Focus 工具，跨 owner 由 `attempt_ref` 归属约束。若需从请求区分具体秘书，需要上游传 `binding_ref`。
4. **Watch 为粗筛**：owner 可见的普通消息与领取事件都会成为候选，相关性交给秘书判断；大群/大流量下候选量与扫描成本偏高，需要真实规模调参。
5. **旧 Task 受管副本**：本地迁移、升级库与恢复路径已清零；生产备份/快照/外部记忆库中的旧投影需按部署清单核销，本仓库无法执行。
6. **Memory 枚举**：`memory_sources.source_kind` 仍保留 `task_*` 取值以兼容历史表结构，但停止写入并清理了数据；未重建枚举。
7. **文档记录**：`README.full`/`docs/code-index.md` 中保留“已退役”历史说明；协议工具数/验收项数以实际脚本输出为准。

## 5. 独立复核结论（2026-11-30）

- **合并到 main：PASS（代码与已执行检查）**。跨 owner `decision_id` 已按 `job_id` 作用域收敛，runtime 142 通过；token 轮换刷新会话、备份 11 项通过。仓库无 CI/CodeRabbit，合并前仍需人工复核全量 diff。
- **单副本双人灰度：PARTIAL**。代码/PR 侧已闭合；部署方仍需 TLS/私网回调、生产卷备份+PITR+恢复演练、最小告警、原生/多架构镜像并按 digest 固定；单副本无 HA，0053 不可逆，需书面接受停机与数据不可恢复风险。详见 `2026-11-30-task-focus-release-decision.md`。
