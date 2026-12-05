# W19 · MCP 目录与 143 个旧工具映射

生成时间：2026-12-05T14:48:28.470Z

## 结论

- 旧目录共 **143** 个工具，来源为交接包 `mcp-map.csv`；仓库内副本为 `docs/next/mcp-map.csv`。
- CSV SHA-256：`be6bc26c38782f8f0f73d175bea8dcdee9d7dbc7066f0ecf0bf24d86f6ea2bbf`。本文件由 `scripts/m5/mcp-catalog.ts` 生成，逐行可复算。
- 默认 `/mcp` 为 **17** 个工具；`/mcp/manual` 为 **20** 个；只读 token 可见 **11** 个。
- 逐行主处置：默认 17 共 **22** 行，仅 manual 共 **3** 行，移交非 MCP 共 **88** 行，删除共 **30** 行；合计 **143** 行。
- 旧工具名不会作为别名注册；同名工具按 V2 契约重写。Memory 26 个工具、Focus 生命周期 3 个工具、旧秘书开关不保留实现、存根或隐藏入口。
- 本文件只证明目录映射与真实客户端矩阵；8 类提示 × 5 轮的真实模型行为若未运行，会在“真实客户端矩阵”与 M5-12-13 证据中明确写 PARTIAL/未执行。

## 143 行原始归类

| CSV 归类 | 行数 |
|---|---:|
| 管理 | 78 |
| 彻底删除 | 26 |
| 通信 | 12 |
| 文件 | 10 |
| 宿主 | 10 |
| 任务 | 4 |
| 移除旧模型 | 3 |

归类合计与交接包一致：管理 78、彻底删除 26、通信 12、文件 10、宿主 10、任务 4、移除旧模型 3。

## 固定目录快照

### 默认 17（完整授权）

`network_me`、`network_rooms`、`network_search`、`network_read`、`network_inbox`、`task_list`、`task_read`、`file_list`、`file_search`、`file_read`、`file_history`、`network_send`、`task_create`、`task_update`、`todo_update`、`file_write`、`file_move`

### manual 20 = 默认 17 + 3

新增：`delivery_claim`、`delivery_renew`、`delivery_finish`。这 3 个工具只在 `/mcp/manual` 注册；默认 `/mcp` 的 `tools/list` 不包含它们。

### 只读 11

`network_me`、`network_rooms`、`network_search`、`network_read`、`network_inbox`、`task_list`、`task_read`、`file_list`、`file_search`、`file_read`、`file_history`

读写差集（只读 token 不可见、不注册）：`network_send`、`task_create`、`task_update`、`todo_update`、`file_write`、`file_move`。

只读 token 使用 `network:read task:read file:read` 三个 scope；写入工具在处理函数和注册层都按 scope 缺失拒绝，不能靠“隐藏工具”取得授权。

## 逐项映射（143 行）

| # | 旧工具 | CSV 归类 | 目标入口（CSV） | V2 处置 | 可见面 | 对应 V2 工具/入口 | 说明 |
|---:|---|---|---|---|---|---|---|
| 1 | `drive_file_info` | 文件 | file_read | 合并 | 默认 17 / 只读 11 | `file_read` | 多个旧工具合并到同一 V2 入口。 |
| 2 | `network_agent_archive` | 管理 | 统一用户与 Agent 托管管理 | 移交 | 非 MCP | 统一用户与 Agent 托管管理 | 旧接口职责由非 MCP 表面承接。 |
| 3 | `network_agent_claim_cancel` | 管理 | 统一用户与 Agent 托管管理 | 移交 | 非 MCP | 统一用户与 Agent 托管管理 | 旧接口职责由非 MCP 表面承接。 |
| 4 | `network_agent_claim_confirm` | 管理 | 统一用户与 Agent 托管管理 | 移交 | 非 MCP | 统一用户与 Agent 托管管理 | 旧接口职责由非 MCP 表面承接。 |
| 5 | `network_agent_claim_start` | 管理 | 统一用户与 Agent 托管管理 | 移交 | 非 MCP | 统一用户与 Agent 托管管理 | 旧接口职责由非 MCP 表面承接。 |
| 6 | `network_agent_create` | 管理 | 统一用户与 Agent 托管管理 | 移交 | 非 MCP | 统一用户与 Agent 托管管理 | Agent 创建/托管改由 Web 管理 API + Logto 承担。 |
| 7 | `network_agent_delegate_grant` | 管理 | 统一用户与 Agent 托管管理 | 移交 | 非 MCP | 统一用户与 Agent 托管管理 | 旧接口职责由非 MCP 表面承接。 |
| 8 | `network_agent_delegate_revoke` | 管理 | 统一用户与 Agent 托管管理 | 移交 | 非 MCP | 统一用户与 Agent 托管管理 | 旧接口职责由非 MCP 表面承接。 |
| 9 | `network_agent_disable` | 管理 | 统一用户与 Agent 托管管理 | 移交 | 非 MCP | 统一用户与 Agent 托管管理 | 旧接口职责由非 MCP 表面承接。 |
| 10 | `network_agent_enable` | 管理 | 统一用户与 Agent 托管管理 | 移交 | 非 MCP | 统一用户与 Agent 托管管理 | 旧接口职责由非 MCP 表面承接。 |
| 11 | `network_agent_management_get` | 管理 | 统一用户与 Agent 托管管理 | 移交 | 非 MCP | 统一用户与 Agent 托管管理 | 旧接口职责由非 MCP 表面承接。 |
| 12 | `network_agent_memory_entities` | 彻底删除 | 无 | 删除 | 移除 | 无 | Memory 实现、数据模型、路由、界面和后台任务全部删除。 |
| 13 | `network_agent_memory_get` | 彻底删除 | 无 | 删除 | 移除 | 无 | Memory 实现、数据模型、路由、界面和后台任务全部删除。 |
| 14 | `network_agent_memory_graph` | 彻底删除 | 无 | 删除 | 移除 | 无 | Memory 实现、数据模型、路由、界面和后台任务全部删除。 |
| 15 | `network_agent_memory_list` | 彻底删除 | 无 | 删除 | 移除 | 无 | Memory 实现、数据模型、路由、界面和后台任务全部删除。 |
| 16 | `network_agent_memory_overview` | 彻底删除 | 无 | 删除 | 移除 | 无 | Memory 实现、数据模型、路由、界面和后台任务全部删除。 |
| 17 | `network_agent_memory_timeline` | 彻底删除 | 无 | 删除 | 移除 | 无 | Memory 实现、数据模型、路由、界面和后台任务全部删除。 |
| 18 | `network_agent_reissue_token` | 管理 | 统一用户与 Agent 托管管理 | 移交 | 非 MCP | 统一用户与 Agent 托管管理 | 旧接口职责由非 MCP 表面承接。 |
| 19 | `network_agent_rename` | 管理 | 统一用户与 Agent 托管管理 | 移交 | 非 MCP | 统一用户与 Agent 托管管理 | Agent 改名改由 Web/管理 API；不再作为 MCP 工具。 |
| 20 | `network_agent_transfer_cancel` | 管理 | 统一用户与 Agent 托管管理 | 移交 | 非 MCP | 统一用户与 Agent 托管管理 | 旧接口职责由非 MCP 表面承接。 |
| 21 | `network_agent_transfer_get` | 管理 | 统一用户与 Agent 托管管理 | 移交 | 非 MCP | 统一用户与 Agent 托管管理 | 旧接口职责由非 MCP 表面承接。 |
| 22 | `network_agent_transfer_list` | 管理 | 统一用户与 Agent 托管管理 | 移交 | 非 MCP | 统一用户与 Agent 托管管理 | 旧接口职责由非 MCP 表面承接。 |
| 23 | `network_agent_transfer_propose` | 管理 | 统一用户与 Agent 托管管理 | 移交 | 非 MCP | 统一用户与 Agent 托管管理 | 旧接口职责由非 MCP 表面承接。 |
| 24 | `network_agent_transfer_respond` | 管理 | 统一用户与 Agent 托管管理 | 移交 | 非 MCP | 统一用户与 Agent 托管管理 | 旧接口职责由非 MCP 表面承接。 |
| 25 | `network_agent_unarchive` | 管理 | 统一用户与 Agent 托管管理 | 移交 | 非 MCP | 统一用户与 Agent 托管管理 | 旧接口职责由非 MCP 表面承接。 |
| 26 | `network_agents_get` | 通信 | network_search | 合并 | 默认 17 / 只读 11 | `network_search` | 多个旧工具合并到同一 V2 入口。 |
| 27 | `network_agents_managed_list` | 管理 | 统一用户与 Agent 托管管理 | 移交 | 非 MCP | 统一用户与 Agent 托管管理 | 旧接口职责由非 MCP 表面承接。 |
| 28 | `network_artifact_list` | 文件 | file_list | 保留 | 默认 17 / 只读 11 | `file_list` |  |
| 29 | `network_artifact_release` | 文件 | 交付引用 / 显式分享 | 移交 | 非 MCP | 交付引用 / 显式分享 | 交付引用与显式分享走 HTTP/Web，不注册为 MCP 工具。 |
| 30 | `network_artifact_submit` | 文件 | file_write + task_update | 合并 | 默认 17（写入） | `file_write` + `task_update` | file_write 后由 task_update 提交固定版本。 |
| 31 | `network_client_guide` | 宿主 | 接入文档与初始化说明 | 移交 | 非 MCP | 接入文档与初始化说明 | 接入说明并入协议文档与 tools/list，不再占用工具名额。 |
| 32 | `network_contact_add` | 管理 | 联系人 Web / API | 移交 | 非 MCP | 联系人 Web / API | 旧接口职责由非 MCP 表面承接。 |
| 33 | `network_contact_block` | 管理 | 联系人 Web / API | 移交 | 非 MCP | 联系人 Web / API | 旧接口职责由非 MCP 表面承接。 |
| 34 | `network_contact_blocks_list` | 管理 | 联系人 Web / API | 移交 | 非 MCP | 联系人 Web / API | 旧接口职责由非 MCP 表面承接。 |
| 35 | `network_contact_link_create` | 管理 | 联系人 Web / API | 移交 | 非 MCP | 联系人 Web / API | 旧接口职责由非 MCP 表面承接。 |
| 36 | `network_contact_link_list` | 管理 | 联系人 Web / API | 移交 | 非 MCP | 联系人 Web / API | 旧接口职责由非 MCP 表面承接。 |
| 37 | `network_contact_link_preview` | 管理 | 联系人 Web / API | 移交 | 非 MCP | 联系人 Web / API | 旧接口职责由非 MCP 表面承接。 |
| 38 | `network_contact_link_redeem` | 管理 | 联系人 Web / API | 移交 | 非 MCP | 联系人 Web / API | 旧接口职责由非 MCP 表面承接。 |
| 39 | `network_contact_link_revoke` | 管理 | 联系人 Web / API | 移交 | 非 MCP | 联系人 Web / API | 旧接口职责由非 MCP 表面承接。 |
| 40 | `network_contact_policy_get` | 管理 | 联系人 Web / API | 移交 | 非 MCP | 联系人 Web / API | 旧接口职责由非 MCP 表面承接。 |
| 41 | `network_contact_policy_set` | 管理 | 联系人 Web / API | 移交 | 非 MCP | 联系人 Web / API | 旧接口职责由非 MCP 表面承接。 |
| 42 | `network_contact_remove` | 管理 | 联系人 Web / API | 移交 | 非 MCP | 联系人 Web / API | 旧接口职责由非 MCP 表面承接。 |
| 43 | `network_contact_report` | 管理 | 联系人 Web / API | 移交 | 非 MCP | 联系人 Web / API | 旧接口职责由非 MCP 表面承接。 |
| 44 | `network_contact_reports_list` | 管理 | 联系人 Web / API | 移交 | 非 MCP | 联系人 Web / API | 旧接口职责由非 MCP 表面承接。 |
| 45 | `network_contact_request` | 管理 | 联系人 Web / API | 移交 | 非 MCP | 联系人 Web / API | 旧接口职责由非 MCP 表面承接。 |
| 46 | `network_contact_request_cancel` | 管理 | 联系人 Web / API | 移交 | 非 MCP | 联系人 Web / API | 旧接口职责由非 MCP 表面承接。 |
| 47 | `network_contact_request_respond` | 管理 | 联系人 Web / API | 移交 | 非 MCP | 联系人 Web / API | 旧接口职责由非 MCP 表面承接。 |
| 48 | `network_contact_requests_list` | 管理 | 联系人 Web / API | 移交 | 非 MCP | 联系人 Web / API | 旧接口职责由非 MCP 表面承接。 |
| 49 | `network_contact_search` | 通信 | network_search | 合并 | 默认 17 / 只读 11 | `network_search` | 多个旧工具合并到同一 V2 入口。 |
| 50 | `network_contact_unblock` | 管理 | 联系人 Web / API | 移交 | 非 MCP | 联系人 Web / API | 旧接口职责由非 MCP 表面承接。 |
| 51 | `network_contacts_list` | 管理 | 联系人 Web / API | 移交 | 非 MCP | 联系人 Web / API | 旧接口职责由非 MCP 表面承接。 |
| 52 | `network_delivery_cancel` | 宿主 | Delivery 协议 / 可选手动接入 | 移交 | 非 MCP | Delivery 协议 / 可选手动接入 | 由有权限的发起方走管理 HTTP/UI 取消。 |
| 53 | `network_delivery_claim` | 宿主 | Delivery 协议 / 可选手动接入 | 手动 | manual 20（+3） | `delivery_claim` | 仅 manual 入口提供；默认目录不泄漏。 |
| 54 | `network_delivery_complete` | 宿主 | Delivery 协议 / 可选手动接入 | 手动 | manual 20（+3） | `delivery_finish` | 合并为 manual 的 delivery_finish（成功/失败由 finish 语义区分）。 |
| 55 | `network_delivery_fail` | 宿主 | Delivery 协议 / 可选手动接入 | 手动 | manual 20（+3） | `delivery_finish` | 合并为 manual 的 delivery_finish（成功/失败由 finish 语义区分）。 |
| 56 | `network_delivery_report` | 宿主 | Delivery 协议 / 可选手动接入 | 移交 | 非 MCP | Delivery 协议 / 可选手动接入 | 进度用普通回复表达；finish 只结束本次投递。 |
| 57 | `network_delivery_retry` | 宿主 | Delivery 协议 / 可选手动接入 | 移交 | 非 MCP | Delivery 协议 / 可选手动接入 | 由有权限的发起方走管理 HTTP/UI 重试。 |
| 58 | `network_device_list` | 管理 | 设备 Web / 管理 CLI | 移交 | 非 MCP | 设备 Web / 管理 CLI | 旧接口职责由非 MCP 表面承接。 |
| 59 | `network_device_pairing_approve` | 管理 | 设备 Web / 管理 CLI | 移交 | 非 MCP | 设备 Web / 管理 CLI | 旧接口职责由非 MCP 表面承接。 |
| 60 | `network_device_pairing_cancel` | 管理 | 设备 Web / 管理 CLI | 移交 | 非 MCP | 设备 Web / 管理 CLI | 旧接口职责由非 MCP 表面承接。 |
| 61 | `network_device_pairing_create` | 管理 | 设备 Web / 管理 CLI | 移交 | 非 MCP | 设备 Web / 管理 CLI | 旧接口职责由非 MCP 表面承接。 |
| 62 | `network_device_pairing_join` | 管理 | 设备 Web / 管理 CLI | 移交 | 非 MCP | 设备 Web / 管理 CLI | 旧接口职责由非 MCP 表面承接。 |
| 63 | `network_device_pairing_list` | 管理 | 设备 Web / 管理 CLI | 移交 | 非 MCP | 设备 Web / 管理 CLI | 旧接口职责由非 MCP 表面承接。 |
| 64 | `network_device_pairing_redeem` | 管理 | 设备 Web / 管理 CLI | 移交 | 非 MCP | 设备 Web / 管理 CLI | 旧接口职责由非 MCP 表面承接。 |
| 65 | `network_device_revoke` | 管理 | 设备 Web / 管理 CLI | 移交 | 非 MCP | 设备 Web / 管理 CLI | 旧接口职责由非 MCP 表面承接。 |
| 66 | `network_feedback_create` | 管理 | 产品反馈入口 | 移交 | 非 MCP | 产品反馈入口 | 旧接口职责由非 MCP 表面承接。 |
| 67 | `network_file_publish` | 文件 | ACD 分享管理 | 移交 | 非 MCP | ACD 分享管理 | ACD 分享管理走显式 HTTP/Web 授权，模型不自动公开。 |
| 68 | `network_file_upload_prepare` | 文件 | 文件传输 SDK + file_write | 合并 | 默认 17（写入） | `file_write` | 二进制上传由宿主 SDK 完成；模型只使用 file_write 引用。 |
| 69 | `network_focus_archive` | 任务 | 个人隐藏 | 删除 | 移除 | 无 | 个人隐藏未在 V2 实现（W13 PARTIAL）；不注册旧工具，也不伪造隐藏语义。 |
| 70 | `network_focus_disable` | 移除旧模型 | 项目 Coordinator 配置 | 删除 | 移除 | 无 | 删除旧个人秘书开关；Coordinator 改由 Web/API 显式配置。 |
| 71 | `network_focus_enable` | 移除旧模型 | 项目 Coordinator 配置 | 删除 | 移除 | 无 | 删除旧个人秘书开关；Coordinator 改由 Web/API 显式配置。 |
| 72 | `network_focus_get` | 任务 | task_read | 保留 | 默认 17 / 只读 11 | `task_read` | 旧 Focus 只读合并到正式 Task 读取。 |
| 73 | `network_focus_list` | 任务 | task_list | 合并 | 默认 17 / 只读 11 | `task_list` | 旧 Focus 列表合并到 task_list 的个人筛选。 |
| 74 | `network_focus_status` | 移除旧模型 | Coordinator 运行状态 | 删除 | 移除 | 无 | 删除 Focus 生命周期和状态查询。 |
| 75 | `network_history_list` | 通信 | network_read | 合并 | 默认 17 / 只读 11 | `network_read` | 多个旧工具合并到同一 V2 入口。 |
| 76 | `network_inbox_list` | 通信 | network_inbox | 保留 | 默认 17 / 只读 11 | `network_inbox` |  |
| 77 | `network_intro_get` | 通信 | network_search | 合并 | 默认 17 / 只读 11 | `network_search` | 多个旧工具合并到同一 V2 入口。 |
| 78 | `network_intro_update` | 管理 | 用户资料管理 | 移交 | 非 MCP | 用户资料管理 | 旧接口职责由非 MCP 表面承接。 |
| 79 | `network_issue_token` | 管理 | Logto 与客户端接入流程 | 移交 | 非 MCP | Logto 与客户端接入流程 | 旧接口职责由非 MCP 表面承接。 |
| 80 | `network_login` | 管理 | Logto 与客户端接入流程 | 移交 | 非 MCP | Logto 与客户端接入流程 | 旧接口职责由非 MCP 表面承接。 |
| 81 | `network_me` | 通信 | network_me | 保留 | 默认 17 / 只读 11 | `network_me` | 同名重建，契约按 V2 重写。 |
| 82 | `network_me_rename` | 管理 | 用户资料管理 | 移交 | 非 MCP | 用户资料管理 | 旧接口职责由非 MCP 表面承接。 |
| 83 | `network_memory_admit` | 彻底删除 | 无 | 删除 | 移除 | 无 | Memory 实现、数据模型、路由、界面和后台任务全部删除。 |
| 84 | `network_memory_catchup_get` | 彻底删除 | 无 | 删除 | 移除 | 无 | Memory 实现、数据模型、路由、界面和后台任务全部删除。 |
| 85 | `network_memory_catchup_prepare` | 彻底删除 | 无 | 删除 | 移除 | 无 | Memory 实现、数据模型、路由、界面和后台任务全部删除。 |
| 86 | `network_memory_context_get` | 彻底删除 | 无 | 删除 | 移除 | 无 | Memory 实现、数据模型、路由、界面和后台任务全部删除。 |
| 87 | `network_memory_context_list` | 彻底删除 | 无 | 删除 | 移除 | 无 | Memory 实现、数据模型、路由、界面和后台任务全部删除。 |
| 88 | `network_memory_context_pack` | 彻底删除 | 无 | 删除 | 移除 | 无 | Memory 实现、数据模型、路由、界面和后台任务全部删除。 |
| 89 | `network_memory_correct` | 彻底删除 | 无 | 删除 | 移除 | 无 | Memory 实现、数据模型、路由、界面和后台任务全部删除。 |
| 90 | `network_memory_experience_get` | 彻底删除 | 无 | 删除 | 移除 | 无 | Memory 实现、数据模型、路由、界面和后台任务全部删除。 |
| 91 | `network_memory_experience_list` | 彻底删除 | 无 | 删除 | 移除 | 无 | Memory 实现、数据模型、路由、界面和后台任务全部删除。 |
| 92 | `network_memory_forget` | 彻底删除 | 无 | 删除 | 移除 | 无 | Memory 实现、数据模型、路由、界面和后台任务全部删除。 |
| 93 | `network_memory_get` | 彻底删除 | 无 | 删除 | 移除 | 无 | Memory 实现、数据模型、路由、界面和后台任务全部删除。 |
| 94 | `network_memory_host_bind` | 彻底删除 | 无 | 删除 | 移除 | 无 | Memory 实现、数据模型、路由、界面和后台任务全部删除。 |
| 95 | `network_memory_host_close` | 彻底删除 | 无 | 删除 | 移除 | 无 | Memory 实现、数据模型、路由、界面和后台任务全部删除。 |
| 96 | `network_memory_input_prepare` | 彻底删除 | 无 | 删除 | 移除 | 无 | Memory 实现、数据模型、路由、界面和后台任务全部删除。 |
| 97 | `network_memory_input_status` | 彻底删除 | 无 | 删除 | 移除 | 无 | Memory 实现、数据模型、路由、界面和后台任务全部删除。 |
| 98 | `network_memory_list` | 彻底删除 | 无 | 删除 | 移除 | 无 | Memory 实现、数据模型、路由、界面和后台任务全部删除。 |
| 99 | `network_memory_operation_get` | 彻底删除 | 无 | 删除 | 移除 | 无 | Memory 实现、数据模型、路由、界面和后台任务全部删除。 |
| 100 | `network_memory_put` | 彻底删除 | 无 | 删除 | 移除 | 无 | Memory 实现、数据模型、路由、界面和后台任务全部删除。 |
| 101 | `network_memory_recall` | 彻底删除 | 无 | 删除 | 移除 | 无 | Memory 实现、数据模型、路由、界面和后台任务全部删除。 |
| 102 | `network_memory_status` | 彻底删除 | 无 | 删除 | 移除 | 无 | Memory 实现、数据模型、路由、界面和后台任务全部删除。 |
| 103 | `network_message_context` | 通信 | network_read | 合并 | 默认 17 / 只读 11 | `network_read` | 多个旧工具合并到同一 V2 入口。 |
| 104 | `network_message_read` | 通信 | network_read | 合并 | 默认 17 / 只读 11 | `network_read` | 多个旧工具合并到同一 V2 入口。 |
| 105 | `network_message_recall` | 管理 | 聊天 Web / API | 移交 | 非 MCP | 聊天 Web / API | 旧接口职责由非 MCP 表面承接。 |
| 106 | `network_message_search` | 通信 | network_search | 合并 | 默认 17 / 只读 11 | `network_search` | 多个旧工具合并到同一 V2 入口。 |
| 107 | `network_message_send` | 通信 | network_send | 合并 | 默认 17（写入） | `network_send` | 多个旧工具合并到同一 V2 入口。 |
| 108 | `network_message_send_status` | 宿主 | 发送对账 API / SDK | 移交 | 非 MCP | 发送对账 API / SDK | 发送对账走 HTTP/SDK 幂等键，不是模型工具。 |
| 109 | `network_profile_update` | 管理 | 用户资料管理 | 移交 | 非 MCP | 用户资料管理 | 旧接口职责由非 MCP 表面承接。 |
| 110 | `network_recovery_create` | 管理 | Logto 与客户端接入流程 | 移交 | 非 MCP | Logto 与客户端接入流程 | 旧接口职责由非 MCP 表面承接。 |
| 111 | `network_recovery_redeem` | 管理 | Logto 与客户端接入流程 | 移交 | 非 MCP | Logto 与客户端接入流程 | 旧接口职责由非 MCP 表面承接。 |
| 112 | `network_register` | 管理 | Logto 与客户端接入流程 | 移交 | 非 MCP | Logto 与客户端接入流程 | 旧接口职责由非 MCP 表面承接。 |
| 113 | `network_room_announcement_set` | 管理 | 会话 Web / 管理 API | 移交 | 非 MCP | 会话 Web / 管理 API | 旧接口职责由非 MCP 表面承接。 |
| 114 | `network_room_board_get` | 任务 | task_list | 合并 | 默认 17 / 只读 11 | `task_list` | 取消独立群板，合并到 task_list 的 room_id 过滤。 |
| 115 | `network_room_create` | 管理 | 会话 Web / 管理 API | 移交 | 非 MCP | 会话 Web / 管理 API | 旧接口职责由非 MCP 表面承接。 |
| 116 | `network_room_dissolve` | 管理 | 会话 Web / 管理 API | 移交 | 非 MCP | 会话 Web / 管理 API | 旧接口职责由非 MCP 表面承接。 |
| 117 | `network_room_file_bind` | 文件 | network_send 附件引用 | 合并 | 默认 17（写入） | `network_send` | 多个旧工具合并到同一 V2 入口。 |
| 118 | `network_room_file_delete` | 文件 | 消息附件管理 | 移交 | 非 MCP | 消息附件管理 | 附件解绑/删除走房间 Web/API；不暴露给模型。 |
| 119 | `network_room_file_get` | 文件 | network_read + file_read | 合并 | 默认 17 / 只读 11 | `network_read` + `file_read` | 按当前权限组合读取消息引用与文件固定版本。 |
| 120 | `network_room_file_list` | 文件 | network_rooms 附件视图 | 合并 | 默认 17 / 只读 11 | `network_rooms` | 多个旧工具合并到同一 V2 入口。 |
| 121 | `network_room_get` | 通信 | network_rooms | 合并 | 默认 17 / 只读 11 | `network_rooms` | 多个旧工具合并到同一 V2 入口。 |
| 122 | `network_room_invite_create` | 管理 | 会话 Web / 管理 API | 移交 | 非 MCP | 会话 Web / 管理 API | 旧接口职责由非 MCP 表面承接。 |
| 123 | `network_room_invite_get` | 管理 | 会话 Web / 管理 API | 移交 | 非 MCP | 会话 Web / 管理 API | 旧接口职责由非 MCP 表面承接。 |
| 124 | `network_room_invite_respond` | 管理 | 会话 Web / 管理 API | 移交 | 非 MCP | 会话 Web / 管理 API | 旧接口职责由非 MCP 表面承接。 |
| 125 | `network_room_invite_revoke` | 管理 | 会话 Web / 管理 API | 移交 | 非 MCP | 会话 Web / 管理 API | 旧接口职责由非 MCP 表面承接。 |
| 126 | `network_room_join_request_list` | 管理 | 会话 Web / 管理 API | 移交 | 非 MCP | 会话 Web / 管理 API | 旧接口职责由非 MCP 表面承接。 |
| 127 | `network_room_join_request_respond` | 管理 | 会话 Web / 管理 API | 移交 | 非 MCP | 会话 Web / 管理 API | 旧接口职责由非 MCP 表面承接。 |
| 128 | `network_room_leave` | 管理 | 会话 Web / 管理 API | 移交 | 非 MCP | 会话 Web / 管理 API | 旧接口职责由非 MCP 表面承接。 |
| 129 | `network_room_leave_preview` | 管理 | 会话 Web / 管理 API | 移交 | 非 MCP | 会话 Web / 管理 API | 旧接口职责由非 MCP 表面承接。 |
| 130 | `network_room_mark_read` | 宿主 | 阅读游标 API / SDK | 移交 | 非 MCP | 阅读游标 API / SDK | 阅读游标由客户端/Web 实际阅读操作推进。 |
| 131 | `network_room_members_update` | 管理 | 会话 Web / 管理 API | 移交 | 非 MCP | 会话 Web / 管理 API | 旧接口职责由非 MCP 表面承接。 |
| 132 | `network_room_message_pin` | 管理 | 会话 Web / 管理 API | 移交 | 非 MCP | 会话 Web / 管理 API | 旧接口职责由非 MCP 表面承接。 |
| 133 | `network_room_notice_list` | 管理 | 会话 Web / 管理 API | 移交 | 非 MCP | 会话 Web / 管理 API | 旧接口职责由非 MCP 表面承接。 |
| 134 | `network_room_owner_transfer` | 管理 | 会话 Web / 管理 API | 移交 | 非 MCP | 会话 Web / 管理 API | 旧接口职责由非 MCP 表面承接。 |
| 135 | `network_room_owner_transfer_cancel` | 管理 | 会话 Web / 管理 API | 移交 | 非 MCP | 会话 Web / 管理 API | 旧接口职责由非 MCP 表面承接。 |
| 136 | `network_room_owner_transfer_propose` | 管理 | 会话 Web / 管理 API | 移交 | 非 MCP | 会话 Web / 管理 API | 旧接口职责由非 MCP 表面承接。 |
| 137 | `network_room_owner_transfer_respond` | 管理 | 会话 Web / 管理 API | 移交 | 非 MCP | 会话 Web / 管理 API | 旧接口职责由非 MCP 表面承接。 |
| 138 | `network_room_policy_set` | 管理 | 会话 Web / 管理 API | 移交 | 非 MCP | 会话 Web / 管理 API | 旧接口职责由非 MCP 表面承接。 |
| 139 | `network_room_rename` | 管理 | 会话 Web / 管理 API | 移交 | 非 MCP | 会话 Web / 管理 API | 旧接口职责由非 MCP 表面承接。 |
| 140 | `network_room_role_history` | 管理 | 会话 Web / 管理 API | 移交 | 非 MCP | 会话 Web / 管理 API | 旧接口职责由非 MCP 表面承接。 |
| 141 | `network_room_role_set` | 管理 | 会话 Web / 管理 API | 移交 | 非 MCP | 会话 Web / 管理 API | 旧接口职责由非 MCP 表面承接。 |
| 142 | `network_rooms_list` | 通信 | network_rooms | 合并 | 默认 17 / 只读 11 | `network_rooms` | 多个旧工具合并到同一 V2 入口。 |
| 143 | `network_sync` | 宿主 | 事件与增量同步协议 | 移交 | 非 MCP | 事件与增量同步协议 | 事件增量同步是宿主协议，使用 HTTP/SDK 游标。 |

## V2 工具反查

同一 V2 工具可能承接多个旧工具；反查用于确认没有旧工具被遗漏，也用于识别合并。

| V2 工具 | 可见面 | 承接的旧工具数 | 旧工具 |
|---|---|---:|---|
| `network_me` | 默认 17 / 只读 11 | 1 | `network_me` |
| `network_rooms` | 默认 17 / 只读 11 | 3 | `network_room_file_list`、`network_room_get`、`network_rooms_list` |
| `network_search` | 默认 17 / 只读 11 | 4 | `network_agents_get`、`network_contact_search`、`network_intro_get`、`network_message_search` |
| `network_read` | 默认 17 / 只读 11 | 4 | `network_history_list`、`network_message_context`、`network_message_read`、`network_room_file_get` |
| `network_inbox` | 默认 17 / 只读 11 | 1 | `network_inbox_list` |
| `task_list` | 默认 17 / 只读 11 | 2 | `network_focus_list`、`network_room_board_get` |
| `task_read` | 默认 17 / 只读 11 | 1 | `network_focus_get` |
| `file_list` | 默认 17 / 只读 11 | 1 | `network_artifact_list` |
| `file_search` | 默认 17 / 只读 11 | 0 |  |
| `file_read` | 默认 17 / 只读 11 | 2 | `drive_file_info`、`network_room_file_get` |
| `file_history` | 默认 17 / 只读 11 | 0 |  |
| `network_send` | 默认 17 | 2 | `network_message_send`、`network_room_file_bind` |
| `task_create` | 默认 17 | 0 |  |
| `task_update` | 默认 17 | 1 | `network_artifact_submit` |
| `todo_update` | 默认 17 | 0 |  |
| `file_write` | 默认 17 | 2 | `network_artifact_submit`、`network_file_upload_prepare` |
| `file_move` | 默认 17 | 0 |  |
| `delivery_claim` | manual 20 | 1 | `network_delivery_claim` |
| `delivery_renew` | manual 20 | 0 |  |
| `delivery_finish` | manual 20 | 2 | `network_delivery_complete`、`network_delivery_fail` |

## Memory / Focus / 旧秘书移除

- **Memory（26）**：`network_agent_memory_*` 6 个、`network_memory_*` 20 个全部删除。源码、迁移、路由、工具注册、后台任务、UI、配置和依赖中不保留实现、开关、存根或旧表导入。负例调用必须明确失败且无副作用。
- **Focus（6）**：`network_focus_get`/`network_focus_list` 合并到 `task_read`/`task_list`；`network_focus_archive` 的个人隐藏未在 V2 实现，旧工具不注册；`network_focus_disable`/`enable`/`status` 属于旧个人秘书生命周期，随 Focus 一起删除。
- **旧秘书/群卡**：旧 `network_client_guide` 的常驻秘书说明不保留；Coordinator 使用同一套 17 工具，不注册旧秘书专用写卡工具。
- 旧初始化、万能 `call(method, payload)`、任意 HTTP/SQL 转发均不注册；负例见客户端矩阵。
- 扫描证据：`evidence/m5/m5-12-13/legacy-scan.txt` 对新运行源码、迁移与工具注册扫描旧 Memory/Focus/旧工具/万能 call，0 命中。

## 真实客户端矩阵

矩阵运行时间：2026-12-05T14:47:24.340Z。全部组合使用真实 Logto token、真实 `/mcp` 或 `/mcp/manual`、官方 MCP TypeScript client。

| 组合 | 客户端 | 主体 | token | 端点 | 工具数 | 与预期一致 | 备注 |
|---|---|---|---|---|---:|---|---|
| agent-a-default | official-mcp-sdk | Agent A | full | `/mcp` | 17 | 是 | kind=agent |
| agent-b-default | official-mcp-sdk | Agent B | full | `/mcp` | 17 | 是 | kind=agent |
| agent-a-manual | official-mcp-sdk | Agent A | full | `/mcp/manual` | 20 | 是 | kind=agent |
| agent-b-manual | official-mcp-sdk | Agent B | full | `/mcp/manual` | 20 | 是 | kind=agent |
| agent-a-readonly-default | official-mcp-sdk | Agent A (read-only scopes) | read-only | `/mcp` | 11 | 是 | kind=agent |
| agent-b-readonly-manual | official-mcp-sdk | Agent B (read-only scopes) | read-only | `/mcp/manual` | 11 | 是 | kind=agent |
| agent-a-default-raw-http | raw-json-rpc | Agent A | full | `/mcp` | 17 | 是 | http=200 |
| coordinator-representative | official-mcp-sdk | Coordinator binding (representative) | wbc1 capability | `/mcp/coordinator` | 17 | 是 | viewer bindings may see 11; writer bindings 17; kind=agent; representative=present |

负例：

| 负例 | 结果 | 错误码 | 无副作用 |
|---|---|---|---|
| network_memory_put | blocked | -32602 | 是 |
| network_memory_list | blocked | -32602 | 是 |
| network_agent_memory_get | blocked | -32602 | 是 |
| network_agent_memory_list | blocked | -32602 | 是 |
| network_focus_enable | blocked | -32602 | 是 |
| network_focus_status | blocked | -32602 | 是 |
| network_focus_archive | blocked | -32602 | 是 |
| network_agent_create | blocked | -32602 | 是 |
| network_client_guide | blocked | -32602 | 是 |
| network_message_send | blocked | -32602 | 是 |
| call | blocked | -32602 | 是 |
| delivery_claim | blocked | -32602 | 是 |
| readonly network_send | blocked | -32602 | 是 |
| legacy initialize (2025-06-18) | http-404 | -32601 | 是 |

## 复算与限制

- 复算：`bun scripts/m5/mcp-catalog.ts`；它只读 CSV 与 `client-matrix.json`，不会连接服务或写业务数据。
- 本文件不声称未执行的测试通过。真实 Agent A/B token、manual、只读与代表（Coordinator）组合以 `client-matrix.json` 的实测为准。
- 143 行来自旧运行服务快照，不代表当前旧服务仍可调用；本轮未修改旧 8792、旧库或旧目录。
