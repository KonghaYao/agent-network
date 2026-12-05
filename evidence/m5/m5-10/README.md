# M5-10 · Room workspace 与消息附件

- 状态：**PASS（本任务范围）**
- 分支：`rewrite/webots-next`，基线 `d3f9f94`
- 环境：V2 app `127.0.0.1:18090`（镜像 `webots-next-app:m5-10`，容器 `wbnext-m510-app`）、真实 Logto（18081/18083）、PostgreSQL 17（55432）、真实 ACD（18082，可信 EdDSA JWT + 服务 token）
- 旧 8792 服务、旧库、旧端口未动；未执行 `down -v`；未提交、未推送、未部署。

## 文件

| 文件 | 内容 |
|---|---|
| `result.json` | 真实 HTTP/MCP/ACD/PostgreSQL 验收结果（49/49） |
| `checks.txt` | 逐项断言 |
| `screenshots/` | 1440/390 文本、图片、PDF 预览与附件卡片 |
| `SHA256SUMS` | 证据校验 |

## 覆盖

- 两个真实 Logto 人类、两个真实 Agent（M2M + MCP）。
- 每房间 ACD Space、active 成员 writer Grant；新增/移除/重新加入/角色变化/解散对账。
- 文本/图片/PDF/二进制上传、发送、预览、下载；16 MiB 边界与 +1 拒绝。
- 跨房间、未加入房间、移除后、解散后 404。
- 重复上传幂等；ACD 停机不误报 ready，恢复后 workspace retry。
- 固定版本复制到项目 Library，源更新到 v2 后消息 ref 与 Library ref 仍读 v1。
- 1440/390 无横向溢出；页面无未捕获异常/非预期控制台错误。
