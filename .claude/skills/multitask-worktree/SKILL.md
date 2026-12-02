---
name: multitask-worktree
description: 本仓库默认工作模式：多步实现、修复、重构与发布时使用；先按 multitask 划分业务任务并委派单一 owner，再在独立 worktree 中开发与验证，最后逐次发布。Default mode for multi-step implementation, fixes and releases with delegated worktrees.
---

# Multitask + Worktree

本仓库处理多步功能、修复、重构和发布时的默认工作模式。`multitask` 的角色、
任务边界、fresh instance 与验收契约仍然优先；本 skill 只补充 worktree、并行
资源、合并与发布规则。两者冲突时，先遵守 `multitask`。

## 1. 触发与定位

1. 多步实现、跨文件修复、重构、发布前准备，先加载 `multitask` 和本 skill。
2. 先读 `CLAUDE.md` 与相关模块文档，再划分业务任务：一个可独立交付的业务结果
   是一条任务，不按文件或提交拆分。
3. 每个业务任务在 Todo 中保留一条，记录 owner、worktree、验收与未完成依赖。
4. 单文件改动且无并行需求时，可以只用一个 executor；仍按本 skill 的 worktree
   与验证要求执行。

## 2. 协调者边界

1. 每个 deliverable 只有一个 owner，使用 fresh instance；exploration、planning、
   execution、verification 不混用同一个人。
2. executor 自检不等于独立验证。高风险改动、跨模块语义变化或用户明确要求时，
   另派 verifier 只做验收，不修代码。
3. 不 resume 或 fork 已结束的 assignment；返工是新的一次有界派单，复用产物，
   不复用旧上下文。
4. coordinator 只做任务契约、审查 diff、复跑关键检查、合并与发布；不替 executor
   写实现，不把“已派单”当成“已完成”。
5. 派单必须写明：worktree 绝对路径、允许改动的范围、验证命令、返回格式、
   停止条件。

## 3. worktree-first

所有实现都在独立 worktree 内完成；主 checkout 只用于集成与发布。

1. 建 worktree 前先刷新远端，并显式 fetch base（只跑默认 fetch 可能拿到旧 ref）：

```bash
git fetch --prune origin
git fetch origin "+refs/heads/main:refs/remotes/origin/main"
MAIN=$(git worktree list --porcelain | awk '/^worktree /{print $2; exit}')
WT="$(dirname "$MAIN")/agent-network-worktrees/<slug>"
git worktree add --no-track -b feat/<slug> "$WT" origin/main
git -C "$WT" status --short --branch   # 不得显示 [origin/main]
```

2. 默认路径 `../agent-network-worktrees/<slug>`（相对主 checkout）。若
   `.worktrees/` 已被忽略（`git check-ignore -q .worktrees`），改用
   `$MAIN/.worktrees/<slug>`。
3. fetch 失败要停止并汇报；不要基于本地 `main` 或旧的 `origin/main` 建分支。
   分支若显示跟踪 `origin/main`，执行
   `git -C "$WT" branch --unset-upstream`。
4. 派给 coder 的 prompt 必须给 worktree 绝对路径，并写明“只能编辑该 worktree
   内的文件”。subagent 的 cwd 不保证落在 worktree。
5. `node_modules` 可软链主 checkout（`ln -s "$MAIN/node_modules" "$WT/node_modules"`）；
   lockfile、依赖版本或平台不一致时，在 worktree 内独立 `bun install`。
6. 独立 deliverable 可以并行开多个 worktree。以下共享资源必须串行：包管理器与
   lockfile、测试端口、数据库、部署。不要两个 coder 写同一个 worktree。
7. 主 checkout 不承载并行开发；出现未提交改动时，不 stash/reset/clean 他人文件。

## 4. 验证与合并

1. 在 worktree 内跑仓库目标检查，至少 `bun run typecheck`；改动协议、通知或事务
   路径时加 `test:protocol`、`test:acceptance`，并补目标测试。
2. 协调者审查 `git -C "$WT" diff` 与 `git diff --check`，确认只含任务文件；
   复跑关键检查，不能只看 executor 的汇报。
3. 分支完成后再合并。main 未前进时用 ff，已前进时用普通 merge；禁止 force push：

```bash
git -C "$WT" log -1 --oneline
git -C "$MAIN" fetch origin
git -C "$MAIN" merge --ff-only <branch>   # origin/main 未前进
git -C "$MAIN" merge --no-ff <branch>     # origin/main 已前进
git -C "$MAIN" push origin main
```

4. 冲突回到对应 worktree 解决并重跑检查，不覆盖他人的改动，不在合并提交里顺手
   修无关代码。

## 5. 发布纪律

1. 一次只发布一个 release；从干净的 `main` 出发。以下命令在服务器 checkout 内执行。
2. 服务器部署脚本不跑迁移。迁移单独执行，执行前先备份生产数据库（`DATA_DIR/agent-network.sqlite` 与 `files/`）。
3. 迁移与发布分开执行、分开汇报；`db:migrate` 默认读 `DATABASE_PATH` 或 `.data`，服务器必须显式传生产库路径，不能依赖默认值：

```bash
git status --short --branch                 # 必须干净
git pull --ff-only origin main
DATABASE_PATH="<data-dir>/agent-network.sqlite" bun run db:migrate   # 单独执行，先备份
sudo bash scripts/deploy-web-release.sh     # 构建、切指针、重启、冒烟
curl -fsS "$PUBLIC_ORIGIN/health"
curl -fsS "$PUBLIC_ORIGIN/web-version.json"
bun run web:release:smoke -- --root <releases-root> --base <local-base>
```

4. 部署后核对 `/health`、版本/发布指针与冒烟结果，再按当前授权在维护群发通知；
   不私聊、不贴凭据、不贴完整日志。
5. 失败先回滚静态发布并保留证据，再定位原因：

```bash
bun run web:release:rollback -- --root <releases-root> --to previous
sudo systemctl restart <service>
bun run web:release:smoke -- --root <releases-root> --base <local-base>
```

## 6. 收尾

1. 验证与部署完成后再清理 worktree 和临时分支；清理需要明确授权。
2. 保留失败证据（日志、diff、命令输出），不做“清理式掩盖”。
3. Todo 每个业务任务一条；最终报告写实际执行的命令、结果、未覆盖项与残留风险。
   命令启动、PR 创建、部署脚本开始都不等于完成。

## 7. 安全与仓库约束

1. 不改权限、认证、角色、策略或凭据语义；需要时先提出方案由用户裁决。
2. 数据库结构变更必须经用户明确批准。
3. 不 force push、不 stash/reset/clean 他人改动、不跳过 hook。
4. 不泄露 token、凭据、消息正文或真实邀请链接；日志与报告用占位符。
5. 单文件保持在 1000 行以内，接近上限先拆模块。

## 8. 与 fix-bug 的关系

用户显式 `/fix-bug` 时，按其 worktree、P 级、PR、CI 与 CodeRabbit 流程执行，
本 skill 不替代这些规则。日常多步实现、修复与发布默认使用本 skill；fix-bug
未触发时，不因其存在而升级流程或自动建 PR。

## 完成标准

- 每个任务有单一 owner 和独立 worktree，主 checkout 未承载并行实现。
- diff 只含任务文件，目标检查由协调者复跑并记录真实输出。
- 合并方式与 main 状态匹配，发布一次一个 release，迁移与部署分开。
- worktree 与临时分支在授权后清理，报告不含凭据或未验证结论。
