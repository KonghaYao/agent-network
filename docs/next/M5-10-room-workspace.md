# M5-10 · Room workspace 与消息附件

日期：2026-12-05
状态：**PASS（本任务范围）**
范围：房间级 ACD Space、成员 Grant 对账、消息附件上传/发送/预览/下载、固定版本复制到项目 Library。不含 M5-11 虚拟列表、M5-12/13、M5-14 清理与 M6；未改旧服务、旧库、旧端口。

## 边界与决策

- ACD Grant 是空间级。普通聊天附件不能放进组织级 workspace，否则所有被授权成员会看到彼此的附件。
- `0010_room_workspace.sql` 为 `file_spaces` 增加 `room_id` 与 `purpose='room'`：
  - 每 room 最多一个 space（`file_spaces_room_key`）。
  - `(room_id, organization_id)` 复合外键到 `rooms`；room space 不能跨组织。
  - library 仍每项目一个，project_id/room_id/purpose 互相排斥。
- 复用 `message_attachments.file_ref_id` 与 `file_refs`，没有第二套文件/附件表。
- 空间在首次上传时惰性 provisioning；`request_key` 唯一，ACD 超时按固定 Space 名对账，重复调用不创建第二个 Space。
- `ready` 只在 ACD space id 存在且当前 active 成员全部 Grant 成功后写入；ACD 调用不在 DB 事务内。
- 房间治理角色不限制附件写入：owner/admin/member 均为 writer；角色变化仍走同一 desired-state diff。移除/解散会撤销 `wb_` Grant，并撤销该 space 未撤销的短时分享。

## 消息与附件

- 上传：`POST /api/network/rooms/:roomId/attachments`（multipart，`file` + `request_id`），16 MiB 上限，客户端和服务器双重校验；ACD 写入用户 JWT，作者由 ACD 决定。
- 发送：消息请求携带 `attachments: [{ fileId, versionId }]`。ACD 元数据在事务外解析；同一事务写 `messages`、`file_refs`、`message_attachments` 与事件。附件必须属于该 room space（metadata `kind=chat_attachment` 且 `room_id` 匹配）。
- 读取：`GET /api/network/rooms/:roomId/attachments/:fileRefId`（文本内联/预览标记）与 `.../content`（固定版本字节）。每次请求先校验 active room membership；移除/解散后统一 404。
- 内容响应使用 `content-disposition`、`nosniff`，非 PDF 内容附加 `CSP sandbox`；PDF 交给浏览器内置查看器。无临时 ticket 出现在消息卡或 DOM。
- 固定版本：`file_refs` 固定 `(space, file, version)`；源文件更新后消息附件仍读原版本。
- 复制到项目 Library：`POST /api/files/projects/:projectId/room-refs` 用 `source` 在项目 Library 生成新 ref，`source_file_ref_id` 指向 room ref；源更新不影响已复制版本。

## UI

- Composer：文件选择、16 MiB 预检、XHR 上传进度、取消、失败重试、多附件（最多 5）、仅附件消息。
- 消息卡：名称、大小、类型、作者、固定版本序号/短 ID、预览、下载；项目群房间显示“保存到项目 Library”。
- 预览：文本内联、图片内联、PDF `<object>`（浏览器不支持时显示下载回退）、二进制仅下载。
- 1440/390 双视口无横向溢出；临时下载地址不作为固定交付展示。

## 真实验收

`scripts/m5/m5-10/acceptance.cjs`：**49/49 PASS**，证据 `evidence/m5/m5-10/`。

- 两真实人类 + 两真实 Agent：上传、发送、读取、下载、Agent MCP 读/发。
- 文本/图片/PDF/二进制；16 MiB 接受，+1 拒绝。
- 未加入房间、跨房间、移除后、解散后 404；成员 Grant 新增/移除/重新加入/角色变化/解散对账。
- ACD 停机：上传失败、`file_spaces` 为 `error` 且无 `acd_space_id`、不误报 ready；恢复后 retry 复用同一行并 ready。
- 固定版本复制到项目 Library；ACD 源更新到 v2 后，消息 ref 与 Library ref 均仍读 v1。
- 1440/390 截图与无溢出断言。

## 验证

- `bun run typecheck`：PASS。
- `bun run test`：见最终报告。
- 隔离 PostgreSQL：Files 10、Room workspace 10、Network 18+14+9+11、Project 6、Board 15、Task MCP 5，均 0 fail。
- `bun run build:web`：PASS。
- app `/healthz`、`/readyz` 200（postgres/logto/acd ready）；ACD `/healthz`、`/readyz` 200。
- `git diff --check`：PASS。

## 已知限制

- PDF 预览依赖浏览器内置查看器；headless Chromium shell 截图可能为空白，但 iframe/object 与 `application/pdf` 内容端点已验证，真实浏览器使用原生查看器。
- 每房间一个 ACD Space；尚无 Space 删除/清理（M5-14）。
- 房间成员角色不细分附件读写；所有 active 成员可上传，移除后撤销。
- 上传取消只中止客户端请求；已写入 ACD 但未发送的孤儿文件留给后续清理里程碑。
- 单实例进程内 lock 串行化 room provisioning；多副本时需要数据库 advisory lock 或单写者队列。
