# m6-29 群策略/公告/role_revision 验收

对象：`webots-next-app:m6-29-policies`，M6 栈 `wbnext-m6`（运行目录
`/opt/webots-next-m6/repo-m6-29-policies`）。
日期：2026-12-09（目标机 UTC）。

## 结果

- `acceptance.json`：真实 BFF + Logto（m6_jia 群主 / m6_yi 成员），16/16 通过：
  - room detail 暴露 `policies`、`announcement`、`policyRevision`、`myRoleRevision`、
    `capabilities`；成员看到策略但不能管理。
  - 普通成员改策略/公告返回 403；过期 `expectedPolicyRevision` /
    `expectedRoleRevision` / `expectedAnnouncementRevision` 返回 409
    `STALE_REVISION`。
  - `memberMentionAll` 切换后双方视图与 `capabilities.mentionAll` 同步，再恢复原值。
  - 公告写入后成员可见，`head_seq` 不变（不是消息、不产生未读），再恢复原文。
  - `role_revision` 随角色变更递增两次，`myRoleRevision` 同步；同角色陈旧写入也拒绝。
  - 房间 head 全程 0，未发送任何群消息。
- `ui-acceptance.json` + `ui/`：真实 Chromium（桌面 1440×960、移动 390×844）：
  - `ui-01-announcement-desktop.png`：群头下方公告条；
  - `ui-02-governance-announcement.png`：治理弹窗“公告”分区；
  - `ui-03-governance-policy.png`：治理弹窗“策略”分区（6 项策略）；
  - `ui-04-announcement-mobile.png`：移动端公告条。
- `db.txt`：迁移 0016 已应用；新增列与默认值；50 个群全部回填
  `member_history_policy='full'`；验收房间已恢复（公告为空、策略
  `owner_admin`、成员角色 `member`）；两类事件均落库。
- `health.txt`：`healthz=200`、`readyz=200`，postgres/logto/acd/swarm 均 ready。

## 测试

- 根 `bun run typecheck`：通过。
- `bun run test`（无 DB）：193 pass / 0 fail / 287 skip。
- 真实 PostgreSQL：network 43/43、governance 19/19、social 9/9、annotations 9/9、
  web-stream 8/8、device-stream 14/14、files 10/10、room-workspace 10/10、
  coordinator invokes 9/9、representative 15/15、MCP task tools 5/5。
- web-next：`typecheck`、`lint`、`format:check`、`build` 通过；vitest 317/317
  （基线 311，新增 6）。
- 已知：`packages/project`、`packages/board`、`packages/db/agent-management`
  的迁移清单断言停在 0013，属于仓库既有过期断言（0014/0015 已提交时即失败），
  本轮未改动。

## 回滚

1. 备份：`/opt/webots-next-m6/.env.bak-m6-29-policies-20261209-093856`（0600）。
2. 镜像：`webots-next-app:m6-28-mention-compact` 保留。
3. 回滚 app：把 `.env` 的 `WEBOTS_APP_IMAGE`、`WEBOTS_REPO_PATH` 改回上述备份值，
   `docker compose ... --profile app up -d app`。
4. 迁移 0016 是加法迁移（新列默认值 + 群历史回填 full）；旧镜像向后兼容，无需降级
   schema。回填本身不可逆，但旧代码不读取新列。

## 范围

- 只改 V2；V1 `/Users/konghayao/code/ai/agent-network` 未改动（main @ `050c676`）。
- G29 按用户要求取消：未新增 MCP 工具、别名、默认 catalog 或协议 baseline 改动。
- 未发送群消息、未打印 secret。
