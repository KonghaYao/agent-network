# V2 Chat 权威设计文档

> 目标发布路径：`docs/v2/chat-authoritative.md`。
> 本文件由规划角色在只读模式下写入 `.peri/plans/chat-authoritative.md`；协调者需原样复制到目标路径后再提交。
>
> 权威基线：
> - V1：`/Users/konghayao/code/ai/agent-network`，`main` @ `ed8eb95`。
> - V2：`/Users/konghayao/code/ai/webots-next-worktrees/web-next`，`v2` @ `b372a36`（已包含 `b055d2d`）。
>
> 本文是规范性文档。`必须` 表示 V2 与 V1 的可观察行为必须一致；`应当` 表示除非有书面产品决策，否则按 V1；`可以` 表示允许实现差异。文中的 V2“当前”结论来自代码审阅，未运行测试、未连接数据库、未部署。

---

## 1. 权威原则

### 1.1 什么以 V1 为准

V1 是聊天计算逻辑的参考实现。V2 可以替换语言、框架、存储和传输，但下列可观察语义必须一致：

1. **发送目标解析**：什么时候创建 delivery、什么时候只产生 mention 提醒、什么时候不派活。
2. **幂等**：`client_message_id` 与 `request_id` 的所有权、重放结果、冲突分类。
3. **Delivery 状态机**：`pending → claimed → completed / failed / cancelled`；claim 不等于完成；撤回只取消未终态投递。
4. **已读水位**：只有真正渲染过的消息才能推进；不得用 `head_seq` 或补读目标代替。
5. **未读判定**：`last_read_seq < head_seq`；新成员/重新加入必须受 `readable_from` 边界约束。
6. **时间线合并**：稳定 key 去重、同一消息以最新响应为准、确定的排序与分页边界。
7. **成员代次**：房间级成员版本与成员级代次各自只用于自己的场景，不能互相比较。
8. **历史边界**：所有读取路径（列表、按 ID 读、搜索、文件、时间线）使用同一份授权边界。
9. **实时提示语义**：只提示“某处变了”，不把通知当正文；断线/握手缺口必须能补读；成员撤销访问必须停止旧窗口。
10. **错误分类**：客户端能根据错误码决定重试、刷新成员、放弃或提示用户。

### 1.2 哪些可以不同

以下差异不构成违约，但必须在实现和测试中明确：

- 存储与查询方言：SQLite/D1 → PostgreSQL。
- 传输：MCP resource subscription/SSE → HTTP SSE/长轮询；只要满足第 7 节的时序约束。
- 附件存储：V1 的公开 `/f/` URL + 房间绑定 → V2 的 per-room ACD 版本引用；只要可见性、保留、卡片和失败行为等价。
- 虚拟化库：react-virtuoso → TanStack Virtual；只要 prepend 锚定、动态高度、贴底/回到底部行为等价。
- 视觉：颜色、气泡宽度、头像尺寸、圆角、动画、字体。
- 文案：回执措辞可以不同，但不得把 delivery 的 claimed/completed 说成“已读”。

以下看起来像 UI、实际必须一致，**不能**用“UI 差异”解释：

- 未读分隔线的计算依据（如果保留）。
- 时间胶囊的 5 分钟阈值与位置。
- 已读推进时机。
- 跳转目标是“锚点窗口”还是“从最新逐页翻到目标”。
- 发送按钮/`@` 选择器是否真的产生 invoke。
- 回执是否随状态变化实时更新。

### 1.3 变更规则

任何与本文不一致的实现，必须在 `docs/v2/` 增加一条书面决策，包含：差异、理由、影响的验收项、回滚方式。没有书面决策的差异按缺陷处理。

---

## 2. 事件与数据模型

### 2.1 Message

| 语义 | V1 字段/位置 | V2 字段/位置 | 说明 |
|---|---|---|---|
| 消息 ID | `message_id`，`src/domain/messages/view.ts:20-32` | `id`，`packages/network/src/contracts.ts:137-156` | 不可变 |
| 房间内顺序 | `created_seq`（字符串） | `roomSeq`（字符串） | 只由消息推进 `rooms.head_seq` |
| 发送者 | `sender_id`、`sender_kind`、`sender_avatar_url` | `senderUserId`、`senderDisplayName`、`senderKind` | V2 无头像字段 |
| 正文 | `body` + `preview` + `body_bytes`；分块读 | `body` + `bodyFormat`；`network_read` 按字符分块 | V1 上限 256 KiB 字节；V2 20,000 UTF-16 单元 |
| 引用 | `reply_to` + `root_id` + `hop` | `replyToMessageId` | V2 缺 root/hop/quote 投影 |
| 提及 | `mentions: {actor_id, kind, source}` | `targets: {userId, kind, mention, invoke}` | V1 用 source 表达来源；V2 用两个布尔 |
| 投递统计 | `delivery_states`、`delivery_claimed_at`、`delivery_updated_at` | 无；另查 `/sent-deliveries` | 见第 6 节 |
| 撤回 | `body=''`、`preview='此消息已撤回'`、事件 `message_recalled` | `tombstone=true`、`recalledAt`、`recalledByUserId` | 语义等价 |
| 置顶 | `pinned_messages` 投影 + `room_pins` | `message.pinned` + `room_pins` | 见第 8 节 |

**必须**：正文、预览与撤回后的可见性都受同一历史边界约束。V1 `visibleMessage`（`src/domain/room-history.ts:149-155`）与 V2 `requireReadableMessage`（`packages/network/src/message-service.ts:699-704`）必须产生相同的“不可见即不存在”行为，不能按 ID 探测加入前内容。

### 2.2 Target（mention / invoke）

V1 的 target 来源有三种：

| source | 产生方式 | 是否创建 delivery | 是否有个人提醒 |
|---|---|---|---|
| `explicit` | `invoke` 或 `mentions` 显式传入 | Agent 是 | 人类是 |
| `text` | 群聊省略 `invoke` 时服务端解析正文 | 唯一 Agent 是 | 唯一人类是 |
| `all` | 正文 `@所有人` + `mention_all` 权限 | 否 | 所有人类 |

V1 的 mention 去重按 rank 保留最强来源：`all(0) < text(1) < explicit(2)`（`src/domain/messages/send.ts:80-103`）。V2 目前只有显式 `targets`，没有 text/all 来源。

**必须**：`invoke` 的目标只能是当前 active 的 Agent 成员；`mention` 的人类目标只能产生提醒，不能产生 delivery；不能把自己作为目标。V1 的 guard 在 `src/domain/messages/mentions.ts:168-189` 与 `src/domain/messages/view.ts:192-204`。

### 2.3 Delivery

V1：

```text
pending --claim--> claimed --complete--> completed
                     |--fail--> failed
pending/claimed --cancel--> cancelled
failed/cancelled/claimed --retry(expected_attempt)--> pending
```

- 一个 `invoke` 目标恰好一条 delivery（`src/domain/messages/send.ts:115-118`）。
- `attempt` 每次 claim 递增；`claim_id` 每次 claim 新建。
- claim/report/complete/fail 必须同时匹配 `attempt` 与 `claim_id`（`src/domain/deliveries.ts:284-298`）。
- `report` 只更新进度，不结束投递（`src/domain/deliveries.ts:499-568`）。
- `retry` 允许 `failed`、`cancelled`、`claimed`，按 `expected_attempt` 校验，状态回到 `pending`，`attempt` 不变（`src/domain/deliveries.ts:861-951`）。
- 撤回消息时只取消 `pending/claimed`，`completed/failed/cancelled` 保持不变（`src/domain/messages/view.ts` 与 `src/domain/message-recall.ts`）。
- 每次状态变化都同时写：inbox 事件（维护 `pending_count`）、room 事件、`room:{id}` outbox（`src/domain/deliveries.ts:247-281`）。

V2 当前：lease 模型、`max_attempts=3`、`renew` 代替 report、`retry` 只允许 `failed`、没有 `cancel` 工具。详见第 10 节 G12。

### 2.4 seq / head / readableFrom

| 概念 | V1 | V2 | 规则 |
|---|---|---|---|
| 消息序号 | `rooms.head_seq` / `messages.created_seq` | `rooms.head_seq` / `messages.room_seq` | 只有消息推进；置顶、撤回、回执、成员变化都不推进 |
| 成员版本 | `rooms.member_seq` | `rooms.membership_generation` | 任何成员变化递增；用于“成员列表变了”的提示，不用于授权 |
| 成员代次 | `room_members.member_generation` | `room_memberships.generation` | 每次重新加入递增；用于游标 scope、授权快照、发送 guard |
| 可读起点 | `historyBoundary.fromSeq`（`src/domain/room-history.ts:36-55`） | `room_memberships.readable_from_seq`（`packages/network/src/contracts.ts:51-57`） | `direct`/`full` 为 0；`from_join` 为加入时 `head+1` |
| 事件流序号 | `events.event_seq`（room scope） | `events.stream_seq`（`room:{id}` / `inbox:{id}`） | 与消息序号独立；V2 用它做 SSE 断点续传 |

**V1 边界公式**（`src/domain/room-history.ts:36-55`）：

```text
full = (room.kind == 'direct') or (room.member_history_policy == 'full')
fromSeq = full ? 0 : member.joined_seq
toSeq = room.dissolved_at != null ? room.archive_head_seq : null
visible(message) = (toSeq == null || message.created_seq <= toSeq)
                   && (full || message.created_seq >= fromSeq)
```

**V2 当前**：只有 `from_join`，没有 `full` 策略；新成员 `readable_from_seq = 加入时 head + 1`（`packages/network/src/room-service.ts:520-580,759-780`）。这是产品能力缺口，见 G14。

### 2.5 成员代次：房间级 vs 成员级

这是 V2 最容易混用的地方，必须按以下定义固定下来。

| 名称 | 作用域 | 递增时机 | 允许用于 | 禁止用于 |
|---|---|---|---|---|
| `rooms.membership_generation` / `RoomSummary.membershipGeneration` | 房间 | 任一成员加入、移除、角色变化 | 会话列表“成员变了”的失效、审计、乐观并发 | 发送 guard、stream `ready` 比对、游标 scope、`MessagePage.membershipGeneration` |
| `room_memberships.generation` / `RoomMemberView.generation` | 成员 | 该成员重新加入时取新的房间版本 | 发送 `sender_membership_generation`、stream context、delivery recipient generation、历史授权 | 判断“别的成员加了人” |
| `room.head_seq` | 房间 | 新消息 | 未读上界、消息分页上界 | 成员变化、回执 |
| `room_members.readable_from_seq` | 成员 | 加入时 | 历史下界、未读下界 | 成员列表排序 |

V1 的对应关系：

- 房间级：`rooms.member_seq`（`src/storage/rows.ts:237`），只做成员事件版本。
- 成员级：`room_members.member_generation`（`src/storage/rows.ts:262-274`），`historyCursorScope` 拼进 `g<generation>`（`src/domain/room-history.ts:58-64`），`historySnapshot` 返回 `member_generation`（`src/domain/room-history.ts:174-187`）。
- `RoomView.my_member_generation` 是成员级（`src/domain/rooms/views.ts:269-270`，`src/mcp/outputs.ts:92-105`）。

V2 当前：

- `RoomSummary.membershipGeneration` 是房间级（`packages/network/src/views.ts:209-238`）。
- `MessagePage.membershipGeneration` 是成员级（`packages/network/src/message-service.ts:350-353`）。
- `RoomDetail extends RoomSummary`，所以同一个 `membershipGeneration` 字段在房间详情里仍是房间级，而 `members[].generation` 是成员级（`packages/network/src/contracts.ts:23-57`）。
- `chat-pane.tsx:64-65` 已用 `members[].generation` 作为发送/stream 代次（`b055d2d`），但 `chat-pane.tsx:89` 仍把 `room.data.membershipGeneration`（房间级）作为 `roomMembershipGeneration` 传给 `useSendMessage`，后者把它写进 `MessagePage.membershipGeneration` 元数据（`use-send-message.ts:127-137`）。这是残留混用。

**必须**：V2 的 wire 字段改名或拆字段，至少提供 `myMembershipGeneration`（成员级）与 `membershipVersion`（房间级）。在改名完成前，代码中禁止把 `RoomSummary.membershipGeneration` 当作成员代次使用。

### 2.6 Unread

V1 是布尔判定，不是消息条数：

```text
my_last_read_seq = max(room_members.last_read_seq, room_members.joined_seq)
isUnread = Number(my_last_read_seq) < Number(room.head_seq)
```

证据：`src/domain/rooms/views.ts:269`、`src/web/lib/rooms.ts:116`。

V1 的已读水位只来自“真正渲染过的消息”：

```text
renderedWatermark(items) =
  max(created_seq) over items where kind == 'message'
  （presence 不参与；没有消息返回 null）
```

证据：`src/web/lib/chat.ts:237-249`。写入时再夹紧：

```text
target = min(requestedThrough, renderedWatermark)
target = max(target, readableFrom)      // 加入前内容不算未读
skip if target <= currentLastRead
```

证据：`src/web/hooks/useRoomChat.ts:838-866`、`src/domain/messages/history.ts:374-437`。

V2 当前：

```text
unreadCount = max(0, headSeq - lastReadSeq)
```

`lastReadSeq` 来自 `read_positions`，没有和 `readable_from_seq` 取 max（`packages/network/src/views.ts:209-238`、`packages/network/src/room-service.ts:282-342`）。重新加入后 `read_positions` 不会重置（V2 只在 `message-service.ts:450-477` 写入，没有 leave/rejoin 清理），因此会把加入前历史算成未读。

**必须**：

```text
effectiveRead = max(lastReadSeq, readableFromSeq)
unreadCount = max(0, headSeq - effectiveRead)
```

如果保留未读分隔线，边界必须是：

```text
unreadFromSeq = max(readableFromSeq, lastReadSeq + 1)
```

而不是 `headSeq - unreadCount + 1`（V2 `apps/web-next/src/features/messages/lib/unread.ts:8-21` 当前实现）。两者在没有边界截断时数学等价，但在重新加入/权限收紧后不等价。

### 2.7 Pins / Recall

V1：

- 置顶只对群聊；owner only，admin 不继承；每群最多 3 条；第 4 条返回 `CONFLICT(reason=pin_limit)`；不隐式替换；重复置顶不改变 `pinned_at`；已撤回消息不能置顶，但可取消遗留置顶；pin/unpin 不推进 head、不制造未读、不创建投递（`src/mcp/message-tools.ts:132-143`、`src/contracts/limits.ts:280`）。
- 撤回：普通 human 只能撤回自己 2 分钟内、且不含 `pending/claimed` 投递的消息；group owner 可撤回边界内任意消息，不受 2 分钟限制；admin 不继承；Agent 不能自撤回；同一事务取消该消息的 `pending/claimed` 投递，终态保持不变；文件不删除、可见性与 TTL 不变；已置顶自动取消；重复调用幂等（`src/mcp/message-tools.ts:120-130`、`src/mcp/skill.ts:91`）。

V2 当前：group owner **和 admin** 都能置顶/撤回；direct 房间也能置顶；每群上限 50；撤回窗口 120 秒（`packages/network/src/message-service.ts:481-578,612-688`、`packages/network/src/limits.ts:56-57`）。见 G10。

---

## 3. 发送规则

### 3.1 决策树

```text
发送者身份？
├─ human 在 direct 房间
│  ├─ 对端是 Agent → 本条消息自动 invoke 对端 Agent（不需要 @）
│  └─ 对端是 human → 不 invoke，只发消息
├─ human 在 group 房间
│  ├─ 选择器/正文有显式 @
│  │  ├─ Agent → invoke
│  │  └─ human → mentions（只提醒）
│  ├─ 没有显式 @，省略 invoke
│  │  └─ 服务端按正文唯一精确成员名解析：
│  │     ├─ Agent → invoke（创建 delivery）
│  │     └─ human → 个人提醒
│  └─ 回复引用状态
│     └─ 不追加 legacy 自动 @
└─ Agent 在 group 房间
   ├─ 显式 invoke（含 []）→ 按显式目标，不再解析正文
   ├─ 省略 invoke 且 mentions 为空
   │  ├─ 正文唯一精确 Agent → invoke（服务端解析）
   │  └─ 无正文目标 → 自动 @ 上一位有效成员（只显示/提醒，不 invoke）
   └─ claim 回复 → 不解析正文
```

### 3.2 直聊自动 invoke

V1 的网页发送计划（`src/web/lib/chat.ts:783-797`）：

```text
targets = active members where actor_id != me and kind == 'agent'
invokeExplicit = (myKind == 'agent') || targets.length > 0
mentions = []
```

- 直聊人类对 Agent：每条消息都创建 delivery，不需要 `@`。
- 直聊人类对 human：不创建 delivery。
- Agent 身份始终显式发送 `invoke`，即使为空数组；这是为了关闭服务端的正文/上一位猜测。

V2：`mergeAutoInvokeTarget`（`apps/web-next/src/features/messages/lib/composer-draft.ts:141-172`）与 `useComposer` 的 `payloadTargets`（`use-composer.ts:115-120`）已实现直聊 Agent 自动 invoke；`b372a36` 有测试 `room-page-send.test.tsx:292-308`。**这部分已对齐，保留。**

### 3.3 群聊正文 @ 解析（V1 权威算法）

V1 只有在以下条件同时满足时才解析正文：

```text
room.kind == 'group'
&& input.claim == undefined
&& input.invoke === undefined
```

证据：`src/domain/messages/send.ts:60-78`。

解析前先剥离非指令内容（`src/domain/messages/mentions.ts:34-60`）：

```text
instructionText(body):
  逐行扫描：
    - 未闭合/已闭合的 ``` 或 ~~~ 围栏内 → 替换为空行
    - 行首 0-3 个空格后是 '>' 的引用行 → 替换为空行
  然后：
    - 删除行内代码 `...` / ``...``
    - 删除 http(s) URL（含附件公开链接）
```

成员匹配（`src/domain/messages/mentions.ts:84-166`）：

```text
members = room_members JOIN actors WHERE status='active'
allHumans = members where kind='human' and id != sender
names = member names sorted by (length desc, lexicographic asc)

for i in text indices:
  if text[i] != '@' or !mentionStartsAt(text, i): continue
  start = i + 1
  longerAllMember = 存在 name 以 '所有人' 开头、长度 > 3、
                     text 在 start 处匹配该 name，且后端边界成立
  if !longerAllMember && text[start..] startsWith '所有人'
     && mentionEndsAt(start + 3):
       mentionAll = true; i += 3; continue
  matched = 第一个 name 满足 text.startsWith(name, start)
            && mentionEndsAt(start + name.length)
  if !matched: continue
  candidates = members with name == matched
  if candidates.length > 1: throw INVALID_ARGUMENT（同名无法唯一解析）
  if candidates.length == 1 and candidate.id != sender:
    candidate.kind == 'agent' ? agents.add : humans.add
  i = start + matched.length - 1
```

`mentionStartsAt` / `mentionEndsAt`（`src/domain/messages/mentions.ts:71-82`）：

```text
MENTION_PREV_BLOCKED = /[\p{L}\p{N}_.%+\-]/u
MENTION_WORD_CHAR    = /[\p{L}\p{N}_]/u
start ok: i == 0 || !PREV_BLOCKED.test(text[i-1])
end ok:   end >= length || !WORD_CHAR.test(text[end])
```

结果：

- 唯一 Agent → `agents` → 创建 delivery。
- 唯一人类 → `humans` → 个人 reminder，不创建 delivery。
- 同名 → `INVALID_ARGUMENT`，必须改用选择器或显式 actor_id。
- `@所有人` → 只按 `mention_all` 权限发提醒，不批量创建 Agent 工作（权限 guard 在 `src/domain/messages/view.ts:162-170`）。

**V2 当前没有这个解析器**。`MessageService.sendMessage` 只读取 `input.targets`（`packages/network/src/message-service.ts:141-151`），MCP `network_send` 只合并显式 `mentions`/`invoke`（`apps/server/src/mcp/network-tools.ts:355`），网页只发送选择器产生的 targets。因此用户在群里直接输入 `@Agent名` 不会创建 delivery，尽管 V1 README 明确承诺“mention it with @Name. The mention creates a delivery”（`README.md:81`）。这是 G01，P0。

### 3.4 选择器 / @ 规则

V1（`src/web/lib/mentions.ts`）：

- 触发：光标前最后一个 `@` 到光标之间没有空白/`@`，正则为 `/@([^\s@]*)$/u`（`mentions.ts:11-31`）。不要求 `@` 前有空白，因此中文连续文本`你好@Agent`也会触发。
- 候选：排除自己，按名字包含过滤（ASCII 大小写不敏感），保持成员顺序，最多 20 个（`mentions.ts:12-49`）。
- 插入：`@名字 `，尾随一个空格；光标移到 token 之后（`mentions.ts:58-69`）。
- 选择映射：按 `actor_id` 去重，后选覆盖旧条目（`mentions.ts:72-79`）。
- 正文变化后丢弃已不存在的选择：只有 `text.includes('@'+member.name)` 才保留（`mentions.ts:82-91`）。
- 发送计划只信选择器保存的 `actor_id`；如果正文里已经没有该 `@名字`，该选择不计入 resolved（`src/web/lib/chat.ts:802-817`）。

V2 当前（`apps/web-next/src/features/messages/hooks/use-composer.ts`）：

- 触发要求 `@` 位于开头或空白之后：`/(?:^|\s)@([^\s@]*)$/`（`use-composer.ts:136-150`）。中文连续文本不触发。
- 候选最多 8 个（`use-composer.ts:60-78`）。
- 选择后插入 token，但正文变化时不会 prune targets；`toMessageTargets` 会把已从正文删除的 mention 目标继续发送（`composer-draft.ts:127-135`）。这是 G16。
- 选择 Agent 时同时置 `mention=true` 与 `invoke=true`（`composer-draft.ts:186-219`），与 V1“Agent 只进 invoke，mention 记录由服务端补”不同，但可观察结果等价（消息里有 @，且创建 delivery）。需要保留测试 `composer.test.tsx:223-281`。

### 3.5 targets 去重、上限、校验

V1：

- `invoke`：`assertInvoke` 去重、最多 8、禁止 sender 自己（`mentions.ts:168-177`）。
- `mentions`：`assertMentions` 去重、最多 8、禁止 sender 自己（`mentions.ts:180-189`）。
- `invoke` 的每个目标必须同时满足：当前房间 active 成员、`actors.kind='agent'`、未停用（`src/domain/messages/view.ts:192-212`）。
- `mentions` 的人类目标在写 reminder 时过滤 sender（`send.ts:104-110`）。
- 同名正文提及：`INVALID_ARGUMENT`，不猜。
- 拉黑：`filterMutedMentions` 会静默移除以拉黑者为目标的 delivery，但保留提及事实（`send.ts:76-98`）。

V2：

- `targets` 合并数组，最多 50（`packages/network/src/limits.ts:19`、`normalizeTargets` `message-service.ts:947-984`）。
- 同一 `userId` 重复 → `INVALID_ARGUMENT`；V1 是静默去重。
- 只校验 `targets` 是 active 成员（`packages/network/src/access.ts:291-304`），**没有校验 `invoke` 目标必须是 Agent，也没有禁止 sender 自己**。
- 因此 V2 允许“派活给人类”和“给自己派活”，会创建 delivery。V1 分别返回 `INVALID_ARGUMENT`。这是 G03，P0。

**必须**：

```text
for target in targets:
  if target.userId == sender: INVALID_ARGUMENT
  if target.invoke && actorKind(target) != 'agent': INVALID_ARGUMENT
  if target.mention && actorKind(target) != 'human': 允许（V2 扩展）或 INVALID_ARGUMENT（严格 V1）
if count(invoke) > 8: INVALID_ARGUMENT
if count(mention) > 8: INVALID_ARGUMENT
dedupe by userId（保留 mention/invoke 的并集）
```

### 3.6 Agent 自动 @（只显示/提醒）

V1 `agentAutoMentionPlan`（`src/domain/messages/mentions.ts:221-297`）：

```text
if roomKind != 'group' or senderKind != 'agent': null
if input.invoke !== undefined: null
if input.mentions !== undefined && input.mentions.length > 0: null
if input.body.trim() == '': null

upper = beforeSeq ?? min(head, boundary.toSeq) + 1
rows = 最近 20 条消息，created_seq in [boundary.fromSeq, upper)，desc
candidate = 第一条满足：
  sender_id != self
  sender_name / sender_kind 存在
  room_members.status == 'active'
if !candidate: null
if count(active members with name == candidate.name) != 1: null

if body 已包含独立 `@candidate.name`:
  return { body: 原正文, target: candidate }
body2 = body + '\n@' + candidate.name
if utf8Bytes(body2) > limit: null
return { body: body2, target: candidate }
```

关键：自动 @ **不进入 invoke**，不创建 delivery，不增加 `pending_count`；只写 mention（source=`text`）和人类 reminder。显式 `invoke`（含 `[]`）或非空 `mentions` 时不追加。V1 skill 明确说明（`src/mcp/skill.ts:98`）。

V2 没有对应实现。G02/G01 的修复可以一起做：正文解析与自动 @ 共用同一份成员名匹配。

### 3.7 clientMessageId / requestId 幂等

V1：

- 客户端为每个发送意图生成 `client_message_id = crypto.randomUUID()`、`request_id = web_msg_<uuid>`（`src/web/lib/outbox.ts:296-322`）。
- `client_message_id` 在 `(sender_id, client_message_id)` 上唯一；相同内容重放返回同一 `message_id`；不同房间或不同正文返回 `IDEMPOTENCY_CONFLICT`（`src/domain/messages/send.ts:195-229`）。
- `request_id` 由 `operations` 表取得所有权；相同 `request_id` 不同参数返回 `IDEMPOTENCY_CONFLICT`（`src/storage/transactions/runner.ts:69`）。
- 响应丢失后，客户端先用 `network_message_send_status` 按 `client_message_id` 查询是否已提交，**绝不**因为“没收到响应”直接重发（`src/mcp/message-tools.ts:145-158`、`src/web/hooks/useSendQueue.ts:153-190,297-336`）。
- 对账还会比较 `body_bytes` 与房间，防止 `client_message_id` 被用于不同正文（`src/web/lib/outbox-reconcile.ts:13-43`）。

V2：

- `clientMessageId` + `requestId` 都存在；内容哈希覆盖 `body/bodyFormat/replyTo/targets/attachments`（`packages/network/src/message-service.ts:897-945`）。
- 相同 `clientMessageId` 不同内容 → `CONFLICT`（不是 V1 的 `IDEMPOTENCY_CONFLICT`）。
- 相同 `requestId` 不同参数 → `CONFLICT`。
- 没有 `send_status` 工具；失败后只能复用同一身份重发，靠服务端幂等收敛。若响应丢失且用户修改了正文，会生成新 `clientMessageId`，可能产生第二条消息。
- 没有持久 outbox；刷新/关标签页会丢失败意图（`composer-draft.ts:49-76` 明确只存内存）。

见 G32。

### 3.8 失败与重试

V1 outbox：

- 状态：`sending → committed / failed`；`failed` 有 `retryable`（`src/web/lib/outbox.ts:13-35`）。
- 可重试错误码：`RATE_LIMITED`、`CONFLICT`、`DRIVE_UNAVAILABLE`；未知错误默认可重试（`outbox.ts:53,360-363`）。
- TTL 24h，最多 50 条，已提交提示保留 60s（`src/contracts/limits.ts` 的 `webOutbox*`）。
- 重试前必须对账；对账成功则标记 committed，不重发（`useSendQueue.ts:338-366`）。
- 同内容失败意图可复用（`findReusableIntent` `outbox.ts:332-358`），避免重复上传附件/重复消息。
- 服务端消息进入时间线后清理本地 committed 行（`useSendQueue.ts:383-392`）。

V2：

- 失败后保留 body/targets/attachments/identity；`ensureSendIdentity` 只有 canonical key 不变才复用 id（`composer-draft.ts:95-125`、`use-composer.ts:317-350`）。
- 没有对账查询；`describeMessageError` 只负责文案与 retryable（`message-errors.ts:20-121`）。
- 没有多标签页 outbox、没有刷新恢复。
- 发送成功后会 `clearComposerDraft`，但失败时保留。

### 3.9 附件

V1：

- 正文可包含 `POST /mcp-upload` 返回的 `publicUrl`；发送后 best-effort 绑定到房间文件列表；同源 `/f/<fileId>` 由服务端识别并生成文件卡片。
- 正文中同源文件链接上限 8（`messageFileLinksMax`）；正文上限 256 KiB 字节。
- 附件是正文的一部分；删除输入框里的文件会调用 `network_room_file_delete`（`Composer.tsx` removeFile）。
- 文件保留 30 天，公开链接即授权；需要限制时上传者/群 owner 先撤公开。

V2：

- 结构化 `attachments: {fileId, versionId}[]`，per-room ACD space；每条消息最多 5 个，每个 16 MiB；正文可以为空。
- 上传即开始；移除草稿只 abort/移除 UI，**不删除已上传版本**（`use-attachment-upload.ts:120-130`），会留下孤儿版本。
- 消息附件卡片不延长文件 TTL；可见性由 ACD 版本与房间空间决定。

**判定**：结构化附件是允许的实现差异；但数量上限、正文上限、孤儿清理、失败重试行为必须写入验收。见 G19/G26。

---

## 4. 时间线算法

### 4.1 分页与游标

V1（`src/domain/messages/history.ts:147-253`）：

- 默认 `limit=50`，最大 100（`src/contracts/limits.ts:36-37`）。
- 游标是不透明 base64 `{v:1, scope, dir, seq, key?, snapshot}`（`src/contracts/cursor.ts:6-19`）。
- `scope = room:<roomId>:<kind>:g<memberGeneration>`；代次变化后旧游标返回 `CURSOR_EXPIRED`（`src/domain/room-history.ts:58-118`）。
- `before`：

```text
snapshot = max(boundary.fromSeq, cursor.snapshot ?? min(head, toSeq))
rows = messages
  where room_id = ?
    and created_seq <= snapshot
    and created_seq >= fromSeq
    and (cursor == null || created_seq < cursor.seq)
  order by created_seq desc
  limit limit + 1
page = rows[0..limit)
next_cursor = hasMore ? page.last.created_seq : null
```

- `after`：`created_seq > max(fromSeq, cursor.seq) and <= snapshot`，升序；用于补洞。
- `anchor_message_id`：不能与 cursor/`direction:"after"` 同用；锚点两侧各取一半，`beforeCount = floor((limit-1)/2)`、`afterCount = limit-1-beforeCount`，各多取 1 条判断 `has_older/has_newer`（`src/domain/messages/history.ts:74-145`）。
- 首屏返回 `items`（新→旧，降序）以及 `snapshot`、`head_seq`、`authorization`；客户端 `reverseChronological` 反转成旧→新后合并（`src/web/lib/chat.ts:285-298`）。

V2（`packages/network/src/message-service.ts:331-410`）：

- `beforeSeq`/`afterSeq` 原始序号，不是不透明游标；默认 50，最大 200。
- `before` 返回升序页，`nextCursor = page[0].roomSeq`；`after` 返回升序页，`nextCursor = last.roomSeq`。
- 没有 anchor、没有 snapshot、没有 `authorization`；`MessagePage` 只有 `watermark` 与 `membershipGeneration`。
- 旧页不携带代次 scope；重新加入后旧 `beforeSeq` 仍可继续请求，只是服务端用新的 `readable_from_seq` 过滤。

**必须**：V2 的 `beforeSeq` 可以保留，但必须满足：

1. 首屏固定一个上界（`watermark`），后续 `before` 只能在该上界内，不能因为新消息插入而改变分页内容。
2. 游标必须绑定 `membershipGeneration`；代次变化时客户端必须整窗重建，服务端应拒绝或标记旧游标。
3. anchor 能力必须补回，用于搜索/置顶/深链跳转（见 4.6）。

### 4.2 合并、去重、排序

V1（`src/web/lib/chat.ts:223-283`）：

```text
key(item) = item.kind == 'presence'
  ? 'presence:' + presence_event_id
  : 'message:' + message_id

merge(base, incoming):
  index = Map<key, position>
  for item in base: 若 key 已存在跳过；否则 push
  for item in incoming:
    若 key 已存在：用 incoming 覆盖该位置（最新响应为准）
    否则 push
  sort by (timestamp asc, commitSeq asc)
    timestamp = presence ? occurred_at : created_at
    commitSeq = presence ? timeline_seq : created_seq
```

V2（`apps/web-next/src/features/messages/lib/timeline-cache.ts:12-37`）：

```text
sort by compareSeq(roomSeq)（BigInt）
dedupe by id，再 dedupe by clientMessageId（非空）
flatten pages：pages[0] 最新；从最后一页往前拼，得到升序
```

**判定**：V2 没有 presence，因此用 `roomSeq` 单键排序是合理的；`clientMessageId` 去重是对 V1 的增强，应当保留。但一旦补回 presence（G28），必须改成 V1 的 `(occurred_at, commit_seq)` 双键，否则系统消息会排错。

### 4.3 首屏与向上加载

V1：

- 首屏读最新一页（`direction=before`，无 cursor），反转后合并。
- `structuralSharing` 在缓存写入时再合并一次，避免“翻页在刷新响应返回前完成”被晚到的刷新覆盖（`src/web/hooks/useRoomChat.ts:105-141,301-481`）。
- 刷新响应只含最新一页；合并基准是“提交时的缓存”，不是请求发出时的快照（`useRoomChat.ts:460-479`）。
- `olderLoaded` 一旦为 true 不回退；游标与结束状态由 older 页更多的一侧持有（`mergeHistoryCache`）。
- 向上翻页失败保留旧窗口，不回退到空/刷新页。
- 首次 ack 握手补拉：只有 `ack.at > 首屏 history 请求发起时刻` 才补拉当前房间（`useRoomChat.ts:251-264,783-802`）。
- 缺口补读：`timeline_resume_cursor` 与 `timeline_snapshot` 不一致时，按 after 补读到 snapshot；补读失败保留旧窗口，从最后成功游标继续；代次/游标失效则按最新授权重建（`useRoomChat.ts:338-458`）。

V2：

- 首屏 `TIMELINE_PAGE_SIZE=30`，之后 `TIMELINE_HISTORY_PAGE_SIZE=50`（`api/query-options.ts:5-29`）。
- `pages[0]` 最新；`appendNewerMessages` 把增量并入 `pages[0]`，保留旧页游标（`timeline-cache.ts:114-140`）。
- 没有 snapshot 上界；`beforeSeq` 分页直接对当前 messages 表查询。
- 没有缺口补读；断线期间只靠 `useRoomSync.fetchNewer`，最多 20 页，见 G06。

### 4.4 虚拟化

V1（`src/web/features/chat/TimelineVirtual.tsx`）：

- react-virtuoso；`FIRST_ITEM_INDEX_BASE = 100_000`。
- prepend 时用旧首项 key 在新数组中的位置递减 `firstItemIndex`，既有项索引不变；窗口被替换（搜索 anchor、切房、恢复重建）时重新给靠前区间（`TimelineVirtual.tsx:37-73`）。
- 动态高度测量；`initialTopMostItemIndex` 用于 anchor 居中（`TimelineVirtual.tsx:189-205`）。
- 首次进入的揭示：高度连续稳定 3 帧且贴底后才显示，最长隐藏 300ms；异步正文未就绪最长 2s（`src/contracts/limits.ts:479-497`）。
- 上翻意图：`webScrollIntentPx=6`、`webScrollSuppressPinMs=250`、`webScrollPointerMaxHoldMs=1000`、`webScrollReleaseIntentMs=1000`；手势期间暂停自动贴底（`use-timeline-bottom-follow.ts:208-226`）。
- 贴底判定 `webScrollStickyPx=80`；回底重试最多 3 次、间隔 80ms（`limits.ts`）。
- 长列表超过 200 条才启用 `content-visibility` 隔离（`webLongMessageListThreshold`）。

V2（`apps/web-next/src/features/messages/components/chat-pane.tsx:154-168`）：

- TanStack Virtual；`estimateSize` 按行类型与正文长度估算（`timeline-rows.ts:151-167`），`overscan=6`，`anchorTo:'end'`，`followOnAppend:true`，`scrollEndThreshold:80`。
- 向上翻页时手动记录第一个可见消息的 offset，两帧后修正 `scrollTop`（`message-timeline.tsx:102-170`）。
- 首次进入 `scrollToEnd` 两帧（`message-timeline.tsx:172-199`）。
- 没有手势抑制；`followOnAppend` 可能在用户上翻但仍在阈值内时拉回底部。

**必须**：prepend 锚定、动态高度、贴底/回底、手势抑制的行为等价。V2 的估算是可接受的实现差异；但“用户上翻后新消息不得把视图拉回底部”必须补测试。

### 4.5 未读分隔

V1 **没有**时间线内的“以下是新消息”分隔线。未读只体现在会话列表红点和标题/favicon 计数（`src/web/lib/tab-badge.ts`、`src/web/lib/rooms.ts:116`）。V1 的 `renderedWatermark` 只用于推进已读，不用于渲染分隔。

V2 新增了 `TimelineUnreadRow`（`timeline-rows.ts:22-26,97-112`），在打开会话时用 `headSeq - unreadCount + 1` 计算一次边界并固定（`chat-pane.tsx:67-77`、`unread.ts:8-21`）。

**判定**：

- 这是 V2 的 UI 扩展，不是 V1 契约。若产品坚持保留，必须按 2.6 修正边界，并补“重新加入/权限收紧后不显示错误分隔”的测试。
- 若严格执行 V1 权威，应移除内联未读分隔，只保留列表红点/计数。需要在 `docs/v2/` 写一条产品决策。
- 日期分隔（`timeline-rows.ts:84-94`）也是 V2 扩展；V1 只有 5 分钟时间胶囊。日期分隔可以保留为纯视觉，但不得改变消息顺序或已读。

### 4.6 跳转、滚动位置、草稿

V1 跳转（`src/web/features/search/useChatSearchNavigation.ts`、`src/web/hooks/useMessageSearchNavigation.ts`）：

- 当前房间且消息已加载/已渲染：直接滚动并闪烁。
- 否则请求服务端 anchor 窗口，以目标为中心；服务端返回 `anchor_window.has_older/has_newer`；页面顶部显示“窗口之后还有更新消息”和“返回最新消息”。
- 跨房间：不缓存旧房间游标；导航到目标房间，ready 后消费一次性目标。
- anchor 窗口内消息被撤回：服务端 anchor 请求会因 `body_bytes=0` 返回 NOT_FOUND；客户端直接丢弃窗口并回到最新页，避免展示旧正文（`useChatSearchNavigation.ts` 的 `onRemoteRecall`）。
- 跳转不推进已读；anchor/恢复期间 `scheduleMarkRead` 直接返回（`use-timeline-bottom-follow.ts:182-201`）。

V2 跳转（`apps/web-next/src/features/messages/hooks/use-timeline-jump.ts:23-103`）：

- `?message=<id>` 深链；从最新页开始逐页 `loadOlder`，最多 50 页；找到后 `scrollToIndex({align:'center'})` 并高亮 1.5s。
- 没有 anchor 窗口、没有 `has_newer`、没有服务端居中；找到目标前会把大量历史加载进缓存。
- `initialScrollToEnd = !hadInitialJumpRef.current`（`chat-pane.tsx:425`），深链时不先滚底。
- 找不到目标时显示“未找到目标消息，可能已超出可读历史”。

**必须**：跳转不得改变已读；跳转后必须有明确的“回到最新”；深链目标必须在当前授权边界内。V2 的 50 页上限是缺陷兜底，不是等价实现；建议补 anchor API（G21）。

草稿：

- V1：localStorage key `agent-network-draft-v1:<actorId>:<roomId>`，按 actor+room 隔离；退出/切号/撤权清理该 actor 的全部草稿（`src/web/lib/drafts.ts`、`Composer.tsx:143,331,602`）。另有 `recalled-drafts` 缓存，撤回后可重新编辑。
- V2：`webots:web-next:composer-draft:v1:<actorId>:<roomId>`，保存正文/格式/targets/reply/发送身份；7 天 TTL、每 actor 最多 30 个房间，读取时丢弃损坏或身份不匹配的信封；退出登录清理该 actor 的草稿与撤回原文。恢复时按当前成员表刷新 targets，移除已离群成员。撤回原文缓存按 actor+message 存 localStorage（7 天 TTL、单条 16KB），只有本机确有原文时才显示“再次编辑”。

见 G25。

---

## 5. Composer / IME

### 5.1 键盘与组合输入

V1（`src/web/features/chat/Composer.tsx:609-637`）：

```text
onKeyDown:
  if key != 'Enter': suppressEnterRef = false
  if key == 'Enter' && suppressEnterRef: preventDefault; return
  composing = composingRef || native.isComposing || native.keyCode == 229
  if composing: return
  if key == 'Enter' && now - compositionEndedAt < 80ms:
    preventDefault; return
  if mention picker open:
    Escape -> close
    ArrowUp/Down/Enter -> 交给 Ariakit 选择候选，不发送
  if key == 'Enter' && !shiftKey:
    preventDefault; submit()
```

- `compositionstart` 设 `composingRef=true`；`compositionend` 清 ref、记录 `compositionEndedAt`，并刷新 mention query（`Composer.tsx:826-833`）。
- 选择候选时设 `suppressEnterRef=true`，挡住同一次 Enter 事件的“选择后立即发送”（`Composer.tsx:426-433`）。
- `Shift+Enter` 不发送，保留换行。
- textarea 1 行起，最大 96px，超过内部滚动（`Composer.tsx:59,358-364`）。
- 粘贴文件：`onPaste` 阻止默认并加入附件（`Composer.tsx:649`）。

V2（`apps/web-next/src/features/messages/hooks/use-composer.ts:367-420`）：

```text
if picker open:
  ArrowUp/Down/Escape/Enter 处理候选；Enter 选择后 return
if key != 'Enter': return
if shiftKey: return
if composingRef || native.isComposing || keyCode == 229: return
if now - compositionEndedAt < 50ms: preventDefault; return
preventDefault; submit()
```

差异：

- 组合结束守卫 50ms vs V1 80ms。V1 的 80ms 是经过验证的 Safari/IME 兜底；V2 应改为 80ms。
- V2 `compositionend` 只记录时间，不刷新 picker query；V1 会刷新。
- V2 没有“选择候选后抑制同一 Enter”的一次性标记；当前 picker 分支在 Enter 时已经 `preventDefault` 并 return，大多数浏览器安全，但 IME 组合结束后的 Enter 仍可能穿透。建议按 V1 加 `suppressEnterRef`。
- V2 的 `handleBodyChange` 只在输入时刷新 picker；光标移动/点击后不会像 V1 那样重新解析 `@`（V1 `onSelect`/`onClick`/`onKeyUp` 都刷新）。

### 5.2 @ 选择器与 chips

V1：

- 选择器是 Ariakit Combobox，候选 20，插入 `@name `。
- 选择只保存 `{actor_id, name, kind}`；发送计划要求正文仍含 `@name`。
- 回复时自动 @：`resolveReplyAgentTarget` 优先被回复消息的 Agent 发送者，否则沿 `reply_to` 父链向上取最上面的非自己 Agent；`appendMention` 追加 `@name `，并登记 selection（`src/web/lib/chat.ts:490-540`、`Composer.tsx:272-286`）。
- 人类群聊在“没有有效 @、没有回复、正文没有提到任何成员”时启用 legacy 自动 @：正文唯一成员优先，其次上一条消息发送者，最后附件兜底维护员（`src/web/lib/chat.ts:833-847`）。

V2：

- 选择 Agent 同时置 mention+invoke；选择人类只置 mention。
- 移除 mention chip 不会移除该 Agent 的 invoke；移除 invoke chip 会保留 mention。V1 中“正文没有 `@name`”会让该选择失效，因此两者在“删除 @ 文本/mention chip”时行为不同。
- 回复只设置 `replyTo`，不会自动 @ 发送者，也不会 invoke 该 Agent。
- 没有 legacy 自动 @，没有维护员兜底。

见 G15/G16。**必须**：

- 回复 Agent 消息时自动插入 `@name` 并登记 invoke（与 V1 一致）；用户删掉该 token 后不派活。
- 正文/选择器变化时，mention 目标必须 prune；显式“请求处理”目标可以独立于正文保留。
- 人类群聊的自动 @ 兜底要么按 V1 实现，要么明确废弃并删除相关文案。

### 5.3 发送前校验

V1：

- `canSend` 要求正文非空或附件 ready；上传中/失败阻止发送。
- 正文按 UTF-8 字节校验 256 KiB；超过提示“消息过长”。
- `invoke`/`mentions` 超过 8 个直接报错，不截断。
- 选择的目标已不在房间：`所选成员已不在房间，请重新选择`。
- 发送计划会返回 `error`，Composer 不发送并显示。

V2：

- `canSend` 要求正文非空或附件 ready；上传中/失败阻止。
- 正文按 UTF-16 长度 20,000；没有字节校验。
- 只校验 `countInvokeTargets <= 8`；mentions 不受 8 限制，服务端允许总共 50。
- 目标失效由服务端 `TARGET_INVALID` 返回，Composer 保留草稿并提示。
- `validateInvokeTargets` 会阻止人类被派活；但用户可以通过 restored draft 绕过？它检查 `target.invoke && kind != agent`，OK。

### 5.4 发送后清理

V1：成功后清空正文、选择、mention、文件 chips、草稿；失败保留正文和选择，状态栏显示错误；撤回后可重新编辑（`recalled-drafts`）。

V2：成功后清空 body/targets/picker/identity/attachments，清草稿并取消回复；失败保留全部，`submittingRef` 释放；`onSend` 抛错后 Composer 显示错误和“重试发送”按钮。

两者行为基本一致；V2 缺持久化与撤回重编辑。

---

## 6. Delivery / 回执

### 6.1 工具与状态机

V1 工具（`src/mcp/message-tools.ts:232-300` 附近）：

| 工具 | 语义 | 关键错误 |
|---|---|---|
| `network_delivery_claim` | `pending → claimed`，attempt+1，claim_id | `CLAIM_CONFLICT`、`STALE_ATTEMPT`、`CONFLICT(message_recalled)` |
| `network_delivery_report` | 记录进度，不结束；更新 `progress_at` | `STALE_ATTEMPT` |
| `network_delivery_complete` | `claimed → completed`；可选 `final_body` + `client_message_id` 同事务插入回复 | `STALE_ATTEMPT`、`CONFLICT` |
| `network_delivery_fail` | `claimed → failed` | `STALE_ATTEMPT` |
| `network_delivery_cancel` | `pending/claimed → cancelled` | `CONFLICT`（已结束） |
| `network_delivery_retry` | `failed/cancelled/claimed → pending`，expected_attempt | `STALE_ATTEMPT`、`QUEUE_FULL` |

V1 的 `claim` 只挂接回复，不改变状态；Agent 必须显式 complete/fail（README:53、skill:94-98）。

V2 工具（`apps/server/src/mcp/manual-tools.ts`、`packages/network/src/delivery-service.ts`）：

| 工具 | 语义 | 差异 |
|---|---|---|
| `delivery_claim` | lease 90s 默认；过期可被重新 claim | 使用 lease，不是 attempt 永久锁 |
| `delivery_renew` | 延长 lease | 代替 report；没有进度文本 |
| `delivery_finish` | `claimed → completed` | 无 `final_body`/回复写入 |
| `delivery_fail` | `claimed → failed` | 终态 |
| `delivery_retry` | 只允许 `failed`，且必须同一 claimant | 不允许 sender/owner 重排卡住的 claimed |
| 无 | 无 cancel | 只能等 recall/成员移除/lease 过期 |

V2 默认 `/mcp` 的 network 工具只有 `network_rooms/search/read/send/inbox`（`apps/server/src/mcp/network-tools.ts:75-415`），delivery claim/renew/finish 只在 `/mcp/manual`（`apps/server/src/mcp/manual-tools.ts:20-36`）。这意味着连接默认 `/mcp` 的 Agent 无法领取聊天投递。见 G29。

### 6.2 回执投影

V1 每条历史消息带 `delivery_states` 与 `delivery_claimed_at/updated_at`，由 `deliveryStatesFor` 批量聚合（`src/domain/message-view-helpers.ts:53-67`、`src/domain/messages/view.ts:20-32`）。前端：

- `deliveryTotal` 统计五态（`src/web/lib/chat.ts:376-382`）。
- `receiptRecipients` 只在“收件人数恰好等于房间内其他 Agent 数”时列名字，避免猜测（`chat.ts:384-401`）。
- `receiptStatus`：单收件人显示“已送达/已接收/已处理/发送失败/已取消”；多收件人显示 `x/y 已送达` 等（`chat.ts:403-425`）。
- `claimStale`：claimed 且 `now - delivery_updated_at >= claimedStaleMs(2min)` 显示“处理中未更新”（`chat.ts:427-445`）。
- 回执只读 `delivery_states`，不新增“已读”上报。

V2：

- `MessageView` 没有 `delivery_states`（`packages/network/src/contracts.ts:137-156`）。
- 单独 `GET /api/network/rooms/:roomId/sent-deliveries?limit=200`；前端按 `sourceMessageId` 聚合，显示“派发 x/y”和每个 recipient 的 chip（`use-room-deliveries.ts`、`message-deliveries.tsx`）。
- 只有最近 200 条；更早的已加载消息显示“状态未知”（`docs/next/M2-04b-web-messages.md` 已知限制）。
- 前端轮询：有 active 时 5s，否则 30s（`api/query-options.ts:41-58`）。
- 没有 claim stale 提示，没有 `delivery_updated_at`。
- `message.recalled` 事件不会 invalidate deliveries 缓存，撤回后回执 chip 可能短暂显示旧状态。

见 G11/G27。

### 6.3 实时回执

V1 每次 claim/report/complete/fail/cancel/retry 都在同一事务写：

1. inbox 事件（recipient，维护 `pending_count`）；
2. `room:<roomId>` 事件（不推进 head，不制造未读）；
3. room outbox（`src/domain/deliveries.ts:247-281`）。

发送方页面收到 room 提示后重读历史/回执，因此不需要轮询。

V2 `#appendDeliveryEvent` 只写 recipient 的 inbox 流（`packages/network/src/delivery-service.ts:542-558`）；没有 room 事件、没有 room outbox。这直接违反仓库自己的 `CLAUDE.md:68-69` 第 7 条。见 G07，P0：发送方回执不会实时更新，且 room 事件流缺少 delivery 状态，任何依赖事件重放的客户端都会漏状态。

### 6.4 提醒与卡住处理

V1：

- claimed 后 3 分钟没有 report/complete/fail 会写 `delivery_reminder` 事件（`LIMITS.deliveryReminderMs`，`src/domain/delivery-reminders.ts`）。
- 发送方/群 owner 可以 `retry` 卡住的 claimed（`deliveries.ts:890-893` 的 notOwner guard 允许 recipient、message sender、room owner）。
- UI 在 claimed 超过 2 分钟未更新时显示“处理中未更新”。

V2：

- 没有 reminder 调度。
- lease 默认 90 秒；过期后任何人都可以重新 claim（`delivery-service.ts:270-345`），但没有“重排”工具；retry 只允许 failed 且同一 claimant。
- 没有 stale 展示。

见 G12/G27。

---

## 7. 实时

### 7.1 V1 订阅/stream 语义

V1 的网页只用一条 actor 级 `agentnet://stream` 订阅（`src/web/lib/actor-stream.ts:3,121-157`）：

- 订阅确认：`notifications/subscriptions/acknowledged`，客户端每物理连接只确认一次（`actor-stream.ts:31-42`）。
- 通知帧：`notifications/resources/updated`，`params._meta["io.agent-network/event"]` 携带 `items/more/dropped`。
- items 只包含定位字段：`source/kind/room_id/message_id/change/attention`；正文由查询重读（`actor-stream.ts:91-118`）。
- `more` 或 `dropped > 0` → 产生 `stream.gap`，当前房间必须保守重读（`actor-stream.ts:74-89`）。
- 首次 ack 不直接补拉；调用方把 `ack.at` 与首屏 history 请求发起时刻比较，只有 ack 晚于请求发起才补拉（`useRoomChat.ts:251-264,783-802`）。
- 重连 ack → `triggerRecovery('stream-ack')`，整体恢复（`useRoomChat.ts:787-792`）。
- 业务事件按房间/查询类别在 300ms 窗口合并（`webRefreshDebounceMs`），只 invalidate 查询，不直接改正文（`useRoomChat.ts:773-829`）。
- 成员事件：只有 `attention=action_required && change='removed'` 才遮罩当前会话并触发恢复；角色变化（admin→member）仍可读，只刷新能力视图（`useRoomChat.ts:203-219,804-816`）。
- `room.pins` 事件只失效房间详情，不重读历史、不推进未读（`useRoomChat.ts:741-771`）。
- 撤回事件只重读“已渲染窗口”中的消息；未渲染消息等下次权威读取（`useRoomChat.ts:817-821`）。

V1 没有事件重放；断线后的正确性来自“重连 ack → 整体恢复 + 游标补洞”。`clients` 必须显式 `network_login` 才接收 stream 推送；V1 skill 明确 login 门控整条 `agentnet://stream`（包括房间消息），未上线时事件只在 SQLite 排队，消息持久化不受影响（V1 skill:59-60）。

### 7.2 V2 SSE 映射

V2 有两条浏览器 SSE：`/api/network/streams/web/rooms/:roomId` 与 `/api/network/streams/web/inbox`（`apps/server/src/http/routes/network.ts:383-389`）。

服务端语义：

- 连接前先做鉴权与首次成员检查；未授权返回普通 JSON 401/403/404，不通过 SSE 泄露房间存在性（`network.ts:192-209`）。
- `ready` 帧：`{streamKey, headSeq, readableFromSeq, membershipGeneration, afterSeq}`，`id=afterSeq`（`network.ts:315-325`）。注意这里的 `headSeq` / `readableFromSeq` 都是 **room 事件流**的序号（`event_streams.head_seq` / `room_memberships.readable_from_event_seq`），不是 `rooms.head_seq` / `readable_from_seq`（消息序号）；两套序号不能混用。
- 恢复游标：query `afterSeq` 优先，其次 `Last-Event-ID`（`network.ts:204-209`）。
- 游标校验（`packages/network/src/stream-service.ts:141-157`）：
  - 格式非法 → `reset(reason=cursor_malformed)`；
  - `afterSeq > head` → `cursor_ahead_of_watermark`；
  - `afterSeq < readableFrom - 1` → `cursor_before_readable_boundary`。
- 事件页：`stream_seq > after and stream_seq >= readableFrom`，升序，最多 `limit+1`；`hasMore` 时继续读（`stream-service.ts:159-207`、`network.ts:352-369`）。
- 每条事件 `id=event.seq`，payload 为事件；`room.message.created` 额外附带 `message` 视图（`network.ts:243-265`）。
- 成员代次变化：本批次 `membershipGeneration != baseline` → 发 `membership` 事件并结束流（`network.ts:340-350`）。
- 访问丢失（读事件时 NOT_FOUND）→ `membership` 事件 `{membershipGeneration:null, reason:'access_lost'}` 并结束（`network.ts:280-293`）。
- reset → `reset` 事件 `{reason, headSeq}` 并结束（`network.ts:267-273,327-330,336-338`）。
- 心跳：每 15s 写 `: ping\n\n`（`network.ts:362-367`）；轮询间隔 500ms，批量默认 100/最大 200。
- 响应头 `cache-control: no-store`、`x-accel-buffering: no`。
- 浏览器连接上限 200（`NETWORK_LIMITS.webStreamMaxConnections`）。

客户端（`apps/web-next/src/features/messages/lib/sse.ts`、`use-room-sync.ts`）：

- 自己管理 EventSource，指数退避 1s→30s，页面隐藏时暂停，在线时恢复。
- 原生 EventSource 只在同一个对象重试时保留 Last-Event-ID；客户端主动关闭后重连，因此把最后事件 id 作为 `afterSeq` 查询参数续传（`sse.ts:88-97`）。
- `ready` 重置失败计数、状态 open，并触发一次 `scheduleSync(0)` 补“首屏查询与 stream head 之间”的缺口（`use-room-sync.ts:337-349`）。
- `reset` → `onReset`（整窗 invalidate）并以 fresh 重连。
- `membership` → `onMembershipChanged`（只 invalidate detail/rooms）并以 fresh 重连；`access_lost` 直接关闭。
- 事件：`room.message.created` 直接合并消息；`pinned/unpinned` 打补丁；`message.recalled` 打墓碑；`room.dissolved` 失效详情并关闭。
- 连续失败 3 次进入 degraded，启动 20s 轮询兜底（`sse.ts:11-13,314-327`）。
- inbox SSE 的事件只做本地合并 + 250ms 防抖 invalidate；没有 `onReady` 补洞（`use-inbox-sse.ts:175-199`）。

### 7.3 断线 / 重连 / 成员变化

**必须满足的时序**：

1. **首屏 vs 订阅**：如果首屏查询在订阅建立前发出，订阅 ready 后必须补读一次；如果订阅先建立，首屏查询已覆盖，不必额外补。V2 当前在每次 ready 都 `scheduleSync(0)`，是保守但安全的实现，可以保留。
2. **断线期间**：重连后从最后 `afterSeq` 续读；如果游标早于 `readableFrom-1` 或格式非法，必须 reset 并整窗重读。
3. **成员变化**：成员级代次变化 → 必须停止旧流、整窗重建、重新鉴权；房间级成员事件（加人/角色变化）→ 刷新成员列表/能力，不必清空消息。V2 当前只刷新 detail/rooms，不清 timeline（G05）。
4. **访问撤销**：被移出/房间解散 → 停止流、遮罩/离开旧会话、清空旧消息；不能继续显示缓存正文。
5. **无丢无重**：SSE 事件可能重复（重连 from afterSeq），客户端必须按 event id/seq 去重；`room.message.created` 合并必须按 message id/clientMessageId 去重。
6. **心跳**：反向代理空闲超时必须小于心跳间隔；客户端不能因为心跳注释而更新业务游标。
7. **降级**：SSE 不可用时才轮询；SSE 恢复后停止轮询。轮询也必须使用 `afterSeq` 续传，不能从头读。

V2 当前不满足 3、4、5（部分）、6（inbox）以及 G06 的补洞完整性。

### 7.4 V2 SSE 具体缺陷

- `ROOM_EVENTS` 缺少 `room.membership.added/removed/role_changed/owner.transferred`（`use-room-sync.ts:28-36`），成员列表和角色能力不会因这些事件刷新。
- `membership`/`reset` 只 invalidate detail/rooms（`chat-pane.tsx:118-128`），不清 messages。
- `error` SSE 事件不在 `ROOM_EVENTS` 中，客户端忽略；服务端随后关闭流，只能靠重连退避。
- inbox SSE 没有 ready 补洞；首屏 inbox 查询与订阅 head 之间的 `delivery.created` 可能丢，直到 20/30s 轮询。
- 投递状态事件不在 room stream，见 G07。

---

## 8. 附件 / 置顶 / 撤回 / 搜索 / Inbox / 治理

### 8.1 附件

V1 契约：

- 上传响应 `publicUrl` 可直接写进正文；`/f/<fileId>` 同源链接会被识别为文件卡片。
- 发送后 best-effort 绑定到房间文件；显式绑定用 `network_room_file_bind`。
- 每条消息最多 8 个同源文件链接；文件保留 30 天；公开链接即授权；撤公开后裸链接 404，需要票据。
- 正文 + 附件链接共享 256 KiB 上限。

V2 契约：

- per-room ACD space；`attachments` 是最多 5 个不可变版本；单个 16 MiB。
- 正文最大 20,000 UTF-16 单元；附件-only 消息允许。
- 附件卡片直接读版本元数据；需要短期票据时由 BFF 换。
- 删除草稿不删除版本；消息撤回不删除文件。

**必须**：附件可见性与消息可见性一致；撤回消息不展示附件卡片；文件保留/删除策略要有明确文案；上传失败不能发送半条消息。

### 8.2 置顶

V1：见 2.7。补充：

- `pinned_messages` 是房间详情投影，按查看者历史边界过滤；已撤回消息自动取消置顶。
- 置顶不推进 head、不制造未读、不创建投递。
- 重复置顶幂等，不改变 `pinned_at`。
- 第 4 条返回 `CONFLICT`，不隐式替换。

V2：见 G10。V2 的 pin/unpin 写 `room.message.pinned/unpinned` 事件，客户端打补丁并 invalidate pins；这部分结构正确，但权限/上限/房间类型不对。

### 8.3 撤回

V1：见 2.7。补充：

- 撤回后正文为空、预览为“此消息已撤回”；历史列表仍保留消息占位。
- 撤回事件只让发送方/客户端重读已渲染窗口；不需要为每条撤回做 anchor。
- 撤回不能回复；`reply_to` 指向已撤回消息时 `quote` 为 null，但 `reply_to` 保留。

V2：

- `tombstone=true`，正文清空；`replyQuote` 若无加载消息显示“引用了一条更早的消息”，若 tombstone 显示“消息已撤回”。
- 撤回服务端会取消 pending/claimed 投递；没有 room 事件给发送方回执（G07）。
- admin 可撤回任意消息（G10）。

### 8.4 搜索

V1：

- 两种模式：`exact`（连续子串，ASCII 大小写不敏感）与 `fuzzy`（全角 ASCII 折叠、小写、删除空白/标点后按保序子序列；同义词扩展使用归一化连续子串）。
- scope：`room`（默认，需 room_id）或 `all`（跨当前所有可见会话）；结果带 `room_kind`/`room_display_name`，不需要逐条读房间详情。
- 固定快照分页；`next_cursor` 只向前；`has_more` 对 exact 表示还有匹配，对 fuzzy 只表示还有未扫描候选；`scan_limited=true` 时本页因扫描预算停止，可继续。
- 结果只返回 `snippet` 与 `snippet` 内的 UTF-16 `match_ranges`。
- 扫描预算：`messageSearchFuzzyScanMax`、`messageSearchFuzzyScanBytes`；游标推进到最后实际检查的消息。
- 搜索受同一历史边界约束；加入前内容不可搜。

证据：`src/domain/message-search.ts`、`src/contracts/message-search-match.ts`、`src/mcp/message-tools.ts:170`。

V2：

- 网页搜索是纯客户端：先扫已加载时间线，再按 `beforeSeq` 往前翻，最多 20 个结果、10,000 条扫描、50 页（`apps/web-next/src/features/messages/hooks/use-message-search.ts:6-9,90-188`）。
- 大小写用 `toLocaleLowerCase('zh-CN')` + `includes`；没有 exact/fuzzy 区分、没有同义词、没有 match ranges、没有跨房间 scope。
- 服务端 `SearchService.#searchMessages` 用 `ILIKE` + `OFFSET`，结果只有 `left(body,160)`，没有路由给网页消息搜索（`packages/network/src/search-service.ts:188-242`；`apps/server/src/http/routes/network.ts:569-582` 只给 contacts）。
- `OFFSET` 分页在新消息插入时会漂移；没有快照。

见 G13，P1。

### 8.5 Inbox

V1：

- `network_inbox_list` 按 delivery 状态过滤：`pending/claimed/completed/failed/cancelled/all`；`pending_count` 只统计 pending。
- 普通消息不唤醒 inbox；新增待办、取消、重试重新入队、login、成员/房间入口变化才写 inbox 提示。
- mention reminder 写 inbox 事件，但 `pendingDelta=0`，不增加 `pending_count`。
- claim 后 `pending_count -1`；retry 后 `+1`；cancel pending 后 `-1`。

V2：

- inbox 是事件流，分类 `all/notification/pending/receipt`（`packages/network/src/delivery-service.ts:104-157`）。
- `pending` 分类包含 `pending + claimed`；与 V1 的 state 语义不同。
- 没有 mention reminder 事件。
- `pending_count` 的增减与 V1 一致：created +1、claim -1、retry +1、cancel pending -1。
- inbox SSE 的手势/补洞见 7.4。

见 G02/G18。

### 8.6 群治理

V1：

- 角色 owner/admin/member；owner 唯一；owner 可转让/解散；admin 由 owner 设置/撤销；owner 离开前必须转让或解散。
- 群策略：`member_message`、`member_invite`、`member_history`（`from_join|full`）、`member_join`（`open|approval`）、`member_profile`、`member_mention_all`。
- `policy_revision` 做乐观并发；`role_revision` 做成员角色并发。
- 公告、角色审计、邀请/申请、成员操作能力。
- owner 消息管理：撤回任意、置顶；admin 不继承。

V2：

- 角色/转让/离开/解散/邀请/申请都有。
- 没有群策略（没有 `from_join/full` 切换、没有 mention_all、没有 member_message/invite/profile 策略）。`room_memberships.policy_revision` 列存在（`packages/db/src/sql/0003_network_core.sql:63`），但没有策略字段/读写路径，也没有 `role_revision`；客户端没有 expected revision。
- 没有公告。
- admin 继承置顶/撤回（G10）。

见 G14，P1。

---

## 9. 错误码 / 边界

### 9.1 错误映射

| 场景 | V1 | V2 | 客户端处理 |
|---|---|---|---|
| 凭据无效 | `CREDENTIAL_INVALID` | 401 / `UNAUTHORIZED` | 停止重试，重新登录 |
| 不是成员/房间不存在 | `NOT_MEMBER` / `NOT_FOUND` | `NOT_FOUND` / 403 | 离开会话，刷新列表 |
| 目标不是 active Agent | `INVALID_ARGUMENT`（guard `invalidTarget`） | 缺失（V2 允许） | 必须补校验 |
| 目标不在房间 | `INVALID_ARGUMENT`（`TARGET_INVALID` 语义） | `TARGET_INVALID` | 刷新成员，重选 |
| 派活给自己 | `INVALID_ARGUMENT` | 缺失（V2 允许） | 必须补校验 |
| 重复 @ 触发限流 | `RATE_LIMITED` | 无 | V1 指数退避 |
| 目标队列满 | `QUEUE_FULL` | 无 | V1 提示稍后重试 |
| 协作深度/root 预算 | `CONFLICT` | 无 | V1 停止派发 |
| 正文过大 | `PAYLOAD_TOO_LARGE` | `INVALID_ARGUMENT`（`optionalString`） | 缩短正文 |
| client_message_id 内容冲突 | `IDEMPOTENCY_CONFLICT` | `CONFLICT` | 不重试，提示修改内容 |
| request_id 参数冲突 | `IDEMPOTENCY_CONFLICT` | `CONFLICT` | 不重试 |
| 历史游标代次过期 | `CURSOR_EXPIRED` | `reset(cursor_*)` | 整窗重建 |
| 发送时成员代次过期 | 无（V1 每次重新加载） | `MEMBERSHIP_GENERATION_STALE` | 刷新房间详情，用新成员代次重试一次 |
| claim 已被领 | `CLAIM_CONFLICT` | `CLAIM_CONFLICT` | 不重试；换一条或等待 |
| attempt/claim_id 过期 | `STALE_ATTEMPT` | `STALE_ATTEMPT` | 重新读取 delivery |
| delivery 状态不允许 | `CONFLICT` / `INVALID_ARGUMENT` | `DELIVERY_STATE_INVALID` | 刷新 inbox |
| 源消息已撤回 | `CONFLICT(message_recalled)` | V2 claim 依赖 recall 已取消 open delivery；`retry` 未检查 tombstone | 丢弃投递；retry 前检查源消息 |
| 服务不可用 | `UNAVAILABLE` / `DRIVE_UNAVAILABLE` | `UNAVAILABLE` | 可重试，退避 |

### 9.2 必须的边界

- **`MEMBERSHIP_GENERATION_STALE`**：只在发送 guard 出现；UI 必须刷新 `room detail`，取 `selfMember.generation`，用同一 `requestId`/`clientMessageId` 重试一次；第二次仍失败则停止（V2 `use-send-message.ts:97-119` 已实现）。不能把房间级 `membershipGeneration` 当成员代次重试。
- **`STALE_REVISION`**：V1 的 `policy_revision`/`role_revision` 冲突；V2 目前没有。若补治理并发，必须返回该码并提示“已变化，请重读”。
- **`CLAIM_CONFLICT`**：并发 claim 的正常结果，不是放弃全部工作；Agent 应先处理手里的投递或换一条。
- **`STALE_ATTEMPT`**：旧 attempt/claim_id 或 lease 过期；必须重新读取 delivery，不能继续 complete/fail。
- **`UNAVAILABLE`**：可重试；不得把消息正文、token 或内部错误写进日志/UI。
- **`CURSOR_EXPIRED` / reset**：必须整窗重建，不能把旧游标继续拼到新代次。
- **`NOT_FOUND` vs `FORBIDDEN`**：按 ID 探测消息/房间统一返回 NOT_FOUND，避免泄露存在性（V1 `visibleMessage` 与 `messageRead` 的做法；V2 `getMessage` 也是 NOT_FOUND）。
- **响应丢失**：必须先用 send_status（V1）或同一幂等 id 重放确认；不得生成第二个 `clientMessageId`。

---

## 10. V2 差距清单

严重度定义：

- **P0**：会导致消息不达、已读错误、越权/隐私泄露、静默丢消息。必须修。
- **P1**：与 V1 契约明显不一致，影响主流程/治理/Agent 集成。必须修，或书面废弃。
- **P2**：体验/兼容性/边界，不阻塞主流程。可延后，但需登记。

### 10.1 已核实修复（保留）

| 项 | 证据 | 结论 |
|---|---|---|
| 选择器选 Agent 自动 invoke | `b372a36`；`composer-draft.ts:186-219`；`composer.test.tsx:223-281` | 已对齐 V1 选择器路径 |
| 直聊 Agent 自动 invoke | `composer-draft.ts:141-172`；`room-page-send.test.tsx:292-308` | 已对齐 |
| 显式 target 与自动 target 去重 | `mergeAutoInvokeTarget`；`room-page-send.test.tsx:292-308` | 已对齐 |
| stream 成员代次改用成员级 | `b055d2d`；`chat-pane.tsx:64-65,141`；`use-room-sync.test.tsx` | 已对齐 V1 的成员代次用法 |

### 10.2 差距表

| ID | 严重度 | 当前现象与证据 | 影响 | 建议修复（文件/函数） |
|---|---|---|---|---|
| **G01** | P0 | 群里直接输入 `@Agent名` 不创建 delivery。V1 在 `invoke` 省略时解析正文（`src/domain/messages/send.ts:60-78`、`mentions.ts:84-166`）；V2 只读显式 targets（`packages/network/src/message-service.ts:141-151`、`apps/server/src/mcp/network-tools.ts:355`），网页只送选择器 targets（`use-composer.ts:115-120`）。 | README:81 的主流程失效；Agent 不被唤醒 | 新增 `resolveGroupTextTargets`（移植 V1 `instructionText`/`resolveGroupTextMentions`）；`normalizeSend` 保留 `targetsProvided`，仅当未提供、group、非 claim 时解析；网页在无显式目标时省略 `targets`（人类），Agent 始终显式 `[]`。补 G01 测试。 |
| **G02** | P0 | mention 只写 `message_targets`，不写 inbox reminder。V1 在 `src/domain/messages/view.ts:338-360` 为每个人类 mention 写 `mention_reminder` 事件、outbox、`pendingDelta=0`。V2 `message-service.ts:238-243` 只插 target；`delivery-service.ts` 只处理 invoke。 | 被 @ 的人类收不到提醒；`@` 在 UI 上“看起来生效”但无通知 | 在 send 事务中为每个 `mention && kind==='human' && id!=sender` 插入 inbox 事件（新类型 `mention.reminder`）+ outbox；`pending_count` 不变；Inbox 格式化与过滤支持该类型。 |
| **G03** | P0 | 服务端不校验 invoke 目标必须是 Agent，也不禁止 sender 自己。V1 `src/domain/messages/mentions.ts:168-189`、`view.ts:192-204`；V2 `access.ts:291-304` 只查 active membership，`normalizeTargets` 只查重复。 | 人类被“派活”并收到 delivery；给自己派活；队列被污染 | 在 `normalizeSend`/`sendMessage` 查询目标 `users.kind`，`invoke && kind!='agent'` → `INVALID_ARGUMENT`；`userId===sender` → `INVALID_ARGUMENT`；补测试。 |
| **G04** | P0 | 进入房间且 `nearBottom` 为 true 时立即 `markRead(room.data.headSeq)`，不检查时间线是否已加载、消息是否渲染。V1 `use-timeline-bottom-follow.ts:182-201` + `useRoomChat.ts:838-866` 只推进到 `renderedWatermark`，且 anchor/恢复/非底部不推进。V2 `chat-pane.tsx:148-152`。 | 未看到的消息被标已读；跳转/加载失败时丢未读；与 V1 语义冲突 | 用 virtualizer 的可见范围 + `rows` 计算 `renderedWatermark`；仅在 `timeline.isSuccess && nearBottom && !jump.active && document.visible` 时，250ms 防抖调用 `markRead`；`useMarkRoomRead` 只发水位，不直接发 head。 |
| **G05** | P0 | `handleMembershipChanged` 只 invalidate detail/rooms，不清 timeline；`access_lost` 只关闭流。V1 在授权 key 变化时 `rebuilt=true` 丢弃旧窗口（`useRoomChat.ts:327-332`），移除事件遮罩（`810-814`）。V2 `chat-pane.tsx:118-122`、`use-room-sync.ts:352-359`。 | 重新加入/成员级代次变化后旧页仍在缓存（`staleTime: Infinity`），会重新显示加入前正文；被移出时依赖 detail 404 才卸载，存在竞态；越权/隐私 | 在成员级代次变化/access_lost 时：停止流、清空 `messages.infinite`、重新拉 room detail 与首屏；access_lost 导航离开或显示错误；补“成员移除后旧正文不可见”测试。 |
| **G06** | P0 | 断线补读最多 20 页（1000 条），之后把 `watermark` 当 `latestSeq` 推进，剩余消息永久跳过。`use-room-sync.ts:23-25,187-224,263`。 | 静默丢消息；用户永远看不到中间一段 | `fetchNewer` 返回 `{messages, nextCursor, reachedHead}`；只有 `!hasMore` 才允许把 watermark 当已覆盖；达到页预算时保留 `nextCursor` 并继续调度（或显示“还有更多”）；补 1200 条离线消息测试。 |
| **G07** | P0 | delivery claim/renew/finish/fail/retry 只写 recipient inbox，不写 room 事件/outbox。V1 `src/domain/deliveries.ts:247-281`；V2 `delivery-service.ts:542-558`；仓库自己的 `CLAUDE.md:68-69` 也要求 room-scoped。 | 发送方回执不实时；事件流缺状态；依赖重放的客户端漏状态 | 在每个状态变更事务中追加 `room:<id>` 事件（`delivery.claimed/completed/failed/retried/cancelled/renewed`）与 room outbox；不推进 `rooms.head_seq`；客户端 `ROOM_EVENTS` 订阅并防抖 invalidate `messages.deliveries`。 |
| **G08** | P1 | `unreadCount = head - read_positions.last_read_seq`，没有和 `readable_from_seq` 取 max；重新加入后不重置 `read_positions`。V2 `views.ts:209-238`、`room-service.ts:282-342`、`message-service.ts:450-477`；V1 `rooms/views.ts:269`、`rooms.ts:116`。 | 重新加入显示大量“未读”；已读水位低于可读下界 | `effectiveRead = max(lastRead, readableFrom)`；`unreadCount = max(0, head - effectiveRead)`；leave/rejoin 时清理或重置 `read_positions`；补测试。 |
| **G09** | P1 | 服务端 markRead 只校验 `lastReadSeq <= head`，不夹到 `readable_from_seq`，也不绑定成员代次；V1 `history.ts:374-437` 夹到 floor 与 head。V2 `message-service.ts:450-477`。 | 可能写入低于加入边界的水位；重新加入后旧水位生效 | 服务端 `target = max(readableFrom, min(lastReadSeq, head))`；返回实际水位；客户端乐观更新也用返回值。 |
| **G10** | P1 | 群置顶/撤回允许 admin；direct 也能置顶；群置顶上限 50；V1 仅 owner、群聊、最多 3（`src/mcp/message-tools.ts:123,135`、`limits.ts:280`）。V2 `message-service.ts:481-578,612-688,690-699`、`limits.ts:56`、`message-actions.ts:13-42`。 | 权限越界；产品语义不一致 | `#requirePinPermission` 只允许 `owner` 且 `room.kind==='group'`；direct 返回 `INVALID_ARGUMENT`/隐藏入口；`roomPinsMax=3`；recall 的 `isModerator` 只允许 owner（admin 不继承）；同步 UI `canPinMessages`/`canRecallMessage`。 |
| **G11** | P1 | 消息视图没有 `delivery_states`；回执只查最近 200 条，已加载更早消息“状态未知”。V1 `view.ts:20-32`、`message-view-helpers.ts:53-67`；V2 `contracts.ts:137-156`、`use-room-deliveries.ts`。 | 回执不完整；长会话历史不可审计 | 在历史/时间线投影中批量聚合每条消息的 delivery 五态与 `delivery_claimed_at/updated_at`（对应 V1 `deliveryStatesFor`）；保留 `/sent-deliveries` 作为补充或删除。 |
| **G12** | P1 | 没有 `report`（进度文本）、没有 `cancel`；`retry` 只允许 failed 且同一 claimant；V1 允许 failed/cancelled/claimed、sender/owner 也可重排，并在 retry 前检查源消息未撤回（`deliveries.ts:337-356,499,764,861-951`）。V2 `delivery-service.ts:355,403,411,430`、`manual-tools.ts`。 | Agent 无法上报阶段、无法取消；卡住的 claimed 只能等 lease；撤回后 failed 可被重新入队 | 增加 `delivery_report`（只更新 progress，写 room 事件）与 `delivery_cancel`；`retry` 允许 recipient/sender/owner，按 expected_attempt 回到 pending，并检查源消息 tombstone；lease 只作为内部超时，不替代显式工具。 |
| **G13** | P1 | 网页搜索是客户端 10k/50 页扫描；服务端只有 ILIKE + OFFSET，无网页路由。V1 exact/fuzzy、room/all、快照游标、match ranges、扫描预算（`src/domain/message-search.ts`、`message-search-match.ts`）。V2 `use-message-search.ts:6-9,90-188`、`search-service.ts:188-242`。 | 搜索慢、结果不稳定、无模糊/跨房、无高亮范围 | 补服务端 `GET /api/network/rooms/:id/messages/search`（scope room/all、exact/fuzzy、snapshot cursor、match_ranges）；网页改为服务端查询；保留 20 条上限与扫描预算。 |
| **G14** | P1 | 没有群策略（`from_join/full`、mention_all、message/invite/profile）、没有公告；`policy_revision` 列存在但未用于策略，且无 `role_revision`。V1 `room-access.ts`、`mcp/outputs.ts:65-105`、skill:97。V2 `contracts.ts` 无 policy 字段（`packages/network/src/contracts.ts:32-57`）、schema `packages/db/src/sql/0003_network_core.sql:56-72`。 | 老群升级后历史全部不可见；@所有人 不可用；治理并发无保护 | 增加群策略表/字段与 `network_room_policy_set`；`@所有人` 仅按策略发提醒；补 `role_revision` 与 `STALE_REVISION`；至少先支持 `from_join/full` 与 `mention_all`。 |
| **G15** | P1 | 回复不自动 @/invoke Agent；消息无 `root_id/hop`；引用未加载时只显示“更早的消息”。V1 `chat.ts:490-540`、`Composer.tsx:272-286`、`view.ts:404-468`、`history.ts:287-327`；V2 `chat-pane.tsx:270-279`、`contracts.ts:137-156`、`message-row.tsx:44-80`。 | 回复 Agent 不会唤醒；线程链/深度无法计算；引用体验差 | 回复时调用 `resolveReplyAgentTarget` + `appendMention` 并登记 invoke；消息表增加 `root_id/hop`（或明确废弃）；历史返回 `quote`（sender/preview，受边界约束）。 |
| **G16** | P1 | 正文删掉 `@name` 后 targets 仍发送；V1 只保留正文仍含 token 的选择（`mentions.ts:82-91`、`chat.ts:802-817`）。V2 `use-composer.ts:129-153`、`composer-draft.ts:127-135`。 | 消息没有 @ 却派活；用户无法通过删文本撤回派活 | mention 来源的 target 在 `toMessageTargets`/发送前过滤（正文仍含 `@displayName`）；显式“请求处理”target 可独立保留；补测试。 |
| **G17** | P1 | `ROOM_EVENTS` 不含 `room.membership.*`，成员加/删/角色变化不刷新成员列表与能力。V1 `useRoomChat.ts:804-816` 处理 membership 事件。V2 `use-room-sync.ts:28-36`。 | 成员列表/权限过期；管理员变更不可见 | 订阅 membership 事件；`added/removed/role_changed` invalidate detail（保留消息）；access_lost 走 G05。 |
| **G18** | P1 | inbox SSE 没有 ready 补洞；首屏 inbox 查询与订阅 head 之间的 `delivery.created` 可能丢。V1 `useRoomChat.ts:783-802`；V2 `use-inbox-sse.ts:175-199`。 | 新投递提醒延迟到 20/30s 轮询 | `onReady` 用 `watermark/head` 调一次 `network_inbox` 补读或 invalidate；与房间流同样的握手规则。 |
| **G19** | P1 | 正文上限 20,000 UTF-16 单元，未按 UTF-8 字节；V1 256 KiB 字节（`limits.ts:6`、`send.ts:35-40`）。V2 `limits.ts:11`、`sql.ts:113-126`。 | 中文长消息被误拒/截断；与 V1 上限差 13 倍 | 明确产品上限；若按 V1，改为 256 KiB UTF-8 字节并在客户端按 `TextEncoder` 校验；服务端同时校验字节。 |
| **G20** | P1 | `targetsMax=50`、`roomPinsMax=50`、`messagePageMax=200`、`groupMembersMax=50`；V1 8/8、3、100、100。V2 `limits.ts:5-8,19,56`；V1 `limits.ts:36-37,257,280,287`。 | 一次 @ 50 个 Agent 造成唤醒风暴；置顶栏失控；分页过大；群容量减半 | 按 V1 收紧：invoke 8、mentions 8、pins 3、history max 100、groupMembersMax 100；UI 与服务端共用常量。 |
| **G21** | P2 | 深链跳转从最新逐页加载最多 50 页；无 anchor 窗口/`has_newer`。V1 `history.ts:74-145`、`useChatSearchNavigation.ts`；V2 `use-timeline-jump.ts:23-103`。 | 慢、内存大、丢“之后还有更新”的上下文 | 补 anchor API（`anchor_message_id`，两侧各半，返回 `anchor_window`）；跳转优先 anchor；保留 50 页兜底但提示。 |
| **G22** | P2 | 乐观消息用 `latestLoadedSeq+1` 作为 `roomSeq`，与真实并发消息可能碰撞/乱序。V1 outbox 不进时间线排序（`TimelineVirtual` footer）。V2 `use-send-message.ts:66-83`、`optimistic.ts:35-70`。 | 发送中消息跳动；回执/未读混乱 | 乐观行不参与 `roomSeq` 排序（单独 footer 区），或用 `clientMessageId` 稳定排序并标记 `pending`；服务端返回后按 id 替换。 |
| **G23** | P2 | V2 增加未读分隔/日期分隔；V1 只有 5 分钟时间胶囊。`timeline-rows.ts:22-112`、`message-row.tsx:105-130`、`timeline-shared.tsx:16,80`。 | 与 V1 视觉/语义不一致；未读分隔可能算错 | 产品决策：保留则按 2.6 修边界；严格 V1 则移除未读分隔，改为 5 分钟居中胶囊；日期分隔可保留。 |
| **G24** | P2 | IME 守卫 50ms、@ 触发要求空白、候选 8、无组合结束刷新。V1 80ms、任意 `@`、候选 20、`compositionend` 刷新（`Composer.tsx:609-637,826-833`、`mentions.ts:11-49`）。V2 `use-composer.ts:60-78,136-150,396-420`。 | 中文输入法偶发误发；中文连续文本无法 @ | 改 80ms；`compositionend` 刷新 picker；`@` 触发改为 V1 正则；候选 20（或书面保留 8）。 |
| **G25** | P2 | 草稿只在内存；刷新即丢；无撤回草稿重编辑。V1 localStorage + 身份清理（`drafts.ts`、`Composer.tsx:331,602`、`recalled-drafts.ts`）。V2 `composer-draft.ts:49-76`。 | 崩溃/刷新丢输入；撤回后无法快速重发 | 按 actor+room 持久化正文/回复/目标（附件只存引用且校验有效性）；退出/切号清理；补撤回草稿缓存。 |
| **G26** | P2 | 移除附件草稿不删除已上传版本；V1 删除文件 chip 会调用删除工具。V2 `use-attachment-upload.ts:120-130`。 | 孤儿版本/空间泄漏 | 移除时 best-effort 删除版本；失败保留并提示；或定期清理未引用草稿。 |
| **G27** | P2 | 无 `delivery_updated_at`/“处理中未更新”；回执是每收件人 chip，V1 是聚合行。V2 `message-deliveries.tsx`、`use-room-deliveries.ts`。 | 发送方无法识别卡住；长回执拥挤 | 增加 `delivery_updated_at`/lease 显示；保留 chip 但增加聚合摘要；超过 `claimedStaleMs` 显示“处理中未更新”。 |
| **G28** | P2 | V2 无 presence/在线状态/系统时间线；V1 human timeline 含 presence，direct 头部显示在线。V1 `timeline.ts`、`chat.ts:39-51`。 | 人员可用性不可见；时间线缺少系统事件 | 产品决策：要则移植 presence 事件与 timeline 合并双键；不要则删除相关文案。 |
| **G29** | P1 | MCP 工具名不同（`network_send/read/rooms/inbox` vs `network_message_send/history_list`），默认 `/mcp` 不含 delivery claim/renew/finish（只在 `/mcp/manual`）。V2 `apps/server/src/mcp/network-tools.ts:74-415`、`manual-tools.ts:20-36`、`CLAUDE.md:60-66`。 | V1 skill/Agent 无法直接迁移；默认 Agent 无法领取聊天投递 | 若要保持 V1 兼容，提供别名/适配层；默认 catalog 至少暴露 claim/finish，或明确要求 Agent 连接 `/mcp/manual` 并在 UI/文档中强制。 |
| **G30** | P2 | 错误码不一致：V2 `CONFLICT` 代替 V1 `IDEMPOTENCY_CONFLICT`；无 `RATE_LIMITED/QUEUE_FULL/PAYLOAD_TOO_LARGE`；`DELIVERY_STATE_INVALID` 是 V2 新码。V2 `message-errors.ts:20-121`。 | 客户端无法区分“改内容重试”和“同内容重放” | 增加 V1 码或提供映射表；UI 分别提示；补错误路径测试。 |
| **G31** | P1 | V1 Agent 通过 `agentnet://stream` + `network_login` 被唤醒；V2 MCP 没有资源订阅，Agent 依赖 SDK 长轮询/设备连接（`packages/sdk/src/client.ts:253-272`）。V1 `src/mcp/stream.ts`、skill:59-60。 | 纯 MCP 客户端无法被实时唤醒；V1 skill 不适用 | 明确 V2 只支持 SDK/Worker 长轮询；或在 MCP 侧补 stream；更新 skill 与 README，不得宣称任意 MCP 客户端可被唤醒。 |
| **G32** | P1 | 没有 `send_status` 对账；失败意图只在内存；刷新丢 outbox。V1 `send_status` + localStorage outbox（`useSendQueue.ts`、`outbox.ts`）。V2 `use-composer.ts:300-365`、`composer-draft.ts:49-76`。 | 响应丢失后可能重复/丢消息；刷新丢重试能力 | 增加 `network_message_send_status` 等价 API；持久化 outbox（正文/目标/回复/ids/状态）；发送前对账；补多标签页测试。 |
| **G33** | P2 | V2 允许 direct 置顶；V1 只支持群置顶。V2 `message-actions.ts:13-21`、`message-service.ts:481-542`。 | 与 V1 产品不一致 | 产品决策；严格 V1 则 direct 隐藏入口并服务端拒绝。 |
| **G34** | P1 | V2 的 `network_send` 没有 `claim` 参数，`delivery_finish` 没有 `final_body`；V1 的回复可挂到当前 claim，complete 可在同一事务写最终消息（`src/domain/messages/send.ts:111-118`、`view.ts:404-468`、`deliveries.ts:570-640`）。V2 `message-service.ts:84-329`、`network-tools.ts:308-337`、`delivery-service.ts:403-409`。 | Agent 的回复无法与 delivery 关联；完成时不能原子写最终回复；线程/回执语义丢失 | 在 `SendMessageInput`/`network_send` 增加 `claim: {delivery_id, attempt, claim_id}`；发送时校验并挂接 reply_to/root；或给 `delivery_finish` 增加 `final_body`+`client_message_id` 原子插入消息。 |
| **G35** | P1 | V2 没有 V1 的队列/预算 guard：`pendingPerActor`、`rootDeliveryMax`、`cooperationDepthMax`、`mentionDeliveryWindowMax`。V1 `src/domain/messages/view.ts:186-253`、`limits.ts:248-249,312-313`；V2 `message-service.ts:271-310` 只插入 delivery。 | 单个 Agent 可被无限堆积；mentions 可形成唤醒风暴；root 协作无上限 | 在 send 事务加 guard：目标 pending 数、root 累计 delivery、hop 深度、同 sender→recipient 时间窗；错误码沿用 V1 `QUEUE_FULL`/`CONFLICT`/`RATE_LIMITED`。 |
| **G36** | P1 | V2 只在 direct 检查拉黑（`social.ts:16-40`、`message-service.ts:109-123`）；共同群里被拉黑者的 `@` 仍会创建 delivery。V1 `filterMutedMentions` 静默移除以拉黑者为目标的 delivery，保留提及事实（`send.ts:76-98`、`contact-blocks.ts`）。V2 `contact_blocks` 没有 `mute_mentions` 列（`packages/db/src/sql/0003_network_core.sql:138-145`）。 | 拉黑后仍被群 @ 唤醒；用户预期失效 | 给 `contact_blocks` 增加 `mute_mentions`（默认 true）或按产品固定“拉黑即静默群 @”；在 `sendMessage` 对 `invoke` 目标批量检查并静默移除 delivery，保留 message_targets 的 mention 记录；补测试。 |
| **G37** | P1 | 收到新消息时 `patchRoomsAfterSend`/`patchRoomDetailAfterSend` 把 `unreadCount` 置 0（`room-cache.ts:22-64`），无论用户是否在底部；V2 `use-room-sync.ts:240-261,278-303` 对所有新消息调用。V1 列表未读始终由 `last_read_seq` 推导（`rooms.ts:116`）。 | 用户上翻阅读时，侧栏/标题未读被提前清 0；30s 轮询后又跳回，闪烁且误导 | 只有 `senderUserId === currentUserId` 或已确认 `markRead` 成功时才把该房间 unread 置 0；收到他人消息只更新预览/排序，不改进读数；补“上翻时新消息不清未读”测试。 |
| **G38** | P1 | V2 没有“每个 recipient 同时最多一条 claimed”的约束：schema 只有普通索引（`packages/db/src/sql/0003_network_core.sql:342-347`），`claim` 只检查同一 delivery 的状态（`delivery-service.ts:270-345`）。V1 用部分唯一索引 `idx_deliveries_one_claimed`（`migrations/0001_initial.sql:102`）+ `CLAIM_CONFLICT` 保证串行（`src/domain/deliveries.ts:415-421,489`、skill:94-98）。 | 同一 Agent 可同时 claimed 多条；V1 skill 的“CLAIM_CONFLICT 表示别人已接手/串行处理”失效；Agent 并发执行 | 增加 `unique(recipient_user_id) where status='claimed'`（或事务内 guard），第二个 claim 返回 `CLAIM_CONFLICT`；lease 过期释放后再允许新 claim。 |
| **G39** | P2 | `client_message_id` 作用域不同：V1 是 `UNIQUE(sender_id, client_message_id)` 全局（`migrations/0001_initial.sql:77`）；V2 是 `UNIQUE(room_id, sender_user_id, client_message_id)`（`packages/db/src/sql/0003_network_core.sql:179-180`）。V2 同一 sender 可在不同房间复用同一 id。 | 与 V1 冲突语义不同；跨房间复用可能生成两条逻辑重复消息 | 产品决策；若严格 V1，改为全局唯一或发送前按 sender 查重；补跨房间复用测试。 |

### 10.3 必须修 vs 可延后

**必须修（P0/P1）**：G01、G02、G03、G04、G05、G06、G07、G08、G09、G10、G11、G12、G13、G14、G15、G16、G17、G18、G19、G20、G29、G31、G32、G34、G35、G36、G37、G38。

**可延后（P2，但需登记）**：G21、G22、G23、G24、G25、G26、G27、G28、G30、G33、G39。

**建议修复顺序**：

1. **契约层（G01/G02/G03/G19/G20/G35/G36）**：目标解析、reminder、目标校验、上限、队列/预算、拉黑静默。先补服务端测试，再改网页发送路径。
2. **已读与成员边界（G04/G05/G08/G09/G17/G37）**：水位、unread count、成员变化重建、成员事件、收到消息不误清未读。
3. **可靠性（G06/G07/G11/G12/G18/G32/G34）**：补洞、room delivery 事件、per-message 回执、report/cancel/retry、send_status/outbox、claim 回复/最终正文。
4. **治理与搜索（G10/G13/G14）**：权限、策略、搜索服务端化。
5. **体验（G15/G16/G21-G28/G30/G33）**：回复、prune、anchor、IME、草稿、时间胶囊。

### 10.4 修复记录（m6-25-delivery-reply-p1）

本轮只处理 G11/G12/G15/G18，未改变 V1 或现有权限语义：

| ID | 结果 | 实现与证据 |
|---|---|---|
| G11 | 已修 | `MessageView.deliveryStates` 增加发送方可见的 `recipients`（delivery id、recipient、status、attempt、claimed/updated）；历史页一次批量查询，不再依赖 `/sent-deliveries` 的 200 行窗口。非发送方仍为 `null`。 |
| G12 | 已修 | 新增 `delivery_report`、`delivery_cancel`；`retry` 接受 recipient/sender/owner、`failed/cancelled/claimed`、expected attempt，并在 requeue 前检查源消息 tombstone。状态事件继续走 inbox + room + outbox，不推进 `rooms.head_seq`。 |
| G15 | 已修 | `messages.root_id/hop`（迁移 0014）；Agent 回复续根/深度，人类回复重置；历史/发送视图批量投影有界 `quote`（父消息撤回或越界为 `null`）；网页回复 Agent 自动补 `@名字` 并登记 invoke。 |
| G18 | 已修 | inbox SSE `ready` 后按本地已加载 cursor 与 `ready.afterSeq` 补读缺口，超预算或失败时整类 invalidate；房间流仍使用原有 `afterSeq`/reset 语义。 |

验收证据：`evidence/m6/m6-25-chat-p1/`（真实 BFF/MCP、Chromium 截图、DB 快照）。G13/G14/G19/G20 与 MCP 默认目录（G29）仍按原计划延后。

### 10.5 修复记录（m6-31-quote-p1）

本轮按 V1↔V2 消息区对比修引用/回复 P0+P1（Q-01~Q-05），未改 V1、权限模型或引用架构：

| ID | 结果 | 实现与证据 |
|---|---|---|
| Q-01 | 已修 | `loadMessageViews` 的 `readableFromSeq` 改为必传；`room.message.created` 流投影使用 `context.readableFrom`（事件边界），`listPins`/`#pinView` 使用 `membership.readable_from_seq`。新增 `from_join` + Agent 回复 + live stream + pin 集成测试，新成员看不到加入前父消息的 quote。 |
| Q-02 | 已修 | Composer 在正文变化时按 V1 `pruneSelections` 语义丢弃已删除 `@名字` 的 mention 来源 target（`composer-draft.ts:pruneBodyTargets`）；发送前再 prune 一次。显式“请求处理”invoke 目标不依赖正文，继续保留。组件测试覆盖“删除自动 @ 后无 invoke/delivery”。 |
| Q-03 | 已修 | `message.recalled` 除 patch 被撤回消息外，同时清理所有 `replyToMessageId` 指向它的已缓存消息 `quote`，并标记 `quoteRecalled`，未加载父消息时显示“消息已撤回”；跨页同样生效。 |
| Q-04 | 已修 | 发送事务按 V1 增加 `hop > 4` 与新 invoke 的 root 32 次投递预算（`cooperationDepthMax`/`rootDeliveryMax`），只拦新派发，纯消息/文件卡/无 invoke 回复仍写 hop。错误 `CONFLICT` + `depth_exceeded`/`root_budget_exceeded`。 |
| Q-05 | 已修（最小路径） | `network_send` 新增 `claim: {delivery_id, attempt, claim_id}`：校验归属/状态/attempt/房间，未显式 `reply_to` 时以 delivery 源消息为父并续 root/hop，不改变 delivery 状态；失败重试在 claim 完成后仍按 `client_message_id` replay。`delivery_finish` 新增 `final_body` + `client_message_id`，在同一事务写最终回复（无新派发）。 |

验收证据：`evidence/m6/m6-31-quote-p1/`。P2 项（quote 卡片位置/文案/附件摘要、只读隐藏引用入口、anchor API）仍延后；quote 视觉与只读入口已在 §10.6 补齐，anchor API 仍延后。

### 10.6 修复记录（m6-32-msgops）

本轮按同一对比报告实现消息操作 P1 与 quote 视觉 P2，只改 V2 前端与测试：

| ID | 结果 | 实现与证据 |
|---|---|---|
| Q-06 | 已修 | Quote 卡片移到气泡外、正文下方，文案统一为 `sender：preview`，引用自己显示“我”；所有来源统一 120 字符单行截断；已加载附件父消息显示 `[图片/文件] 名称（等 N 个）`；已撤回父消息显示“此消息已撤回”；只读/发言受限房间隐藏回复入口，复制与转发保留。未加载且正文为空的附件父消息仍受服务端 quote 投影限制，显示“引用消息 · 查看上下文”。 |
| Q-08 / O-01 / O-05 | 已修 | 每条非撤回消息始终渲染 `···` 菜单（不再依赖 hover 或置顶/撤回权限），支持回复、复制、转发、置顶/取消、撤回；右键打开同一菜单；键盘聚焦菜单按钮可操作；移动端按钮常显。复制使用 Clipboard API + 失败降级 + toast。 |
| O-02 | 已修 | 新增转发对话框：会话列表 + 搜索 + 可选说明 + 内容预览；转发正文含 `【转发消息】sender：`、安全引用摘要与附件未转发提示；`invoke: []`、附件不复制；403/404/超长/网络错误在对话框内提示。 |
| O-03 | 已修 | 发送成功时按 actor+message 缓存正文；本人已撤回消息在本机有缓存时菜单显示“再次编辑”，回填 Composer；无缓存不显示，不伪造。 |
| O-04 | 已修 | 草稿按 actor+room 写入 localStorage，刷新/切房间恢复；发送成功、清空正文、退出登录删除；损坏 JSON、过期、身份不匹配安全回退；恢复时校验成员。 |

验收证据：`evidence/m6/m6-32-msgops/`。anchor API（Q-07）、服务端为未加载附件父消息生成 quote 摘要、三栏/时间胶囊等产品视觉项仍延后。

---

## 11. 验收矩阵

> 以下为 dogfood/Playwright 的最小矩阵。V2 状态是代码审阅判定，不是测试结果。`PASS` 只表示代码路径已存在；`FAIL`/`PARTIAL` 需要修复后重跑。

| ID | 场景/前置 | 操作 | 期望（V1） | V1 证据 | V2 当前 | 关联 |
|---|---|---|---|---|---|---|
| A01 | 群聊，人类 A，Agent B 在房间 | A 在正文输入 `@B 帮我看下`，发送 | 创建 1 条 delivery；B 的 inbox 收到提醒；消息 mentions 含 B(source=text) | `send.ts:60-78`、`mentions.ts:84-166` | FAIL（只发消息，不派活） | G01 |
| A02 | 群聊，人类 A | A 从选择器选 Agent B，发送 | 1 条 delivery；正文含 `@B`；回执 pending | `chat.ts:758-857`、`composer-draft.ts:186-219` | PASS | 已修 |
| A03 | 群聊，人类 A | A 从选择器选人类 C，发送 | 无 delivery；C 收到 mention reminder；`pending_count` 不变 | `send.ts:104-110`、`view.ts:338-360` | FAIL（target 写入，无 reminder） | G02 |
| A04 | 群聊，人类 A | 正文同时 `@B`、`@C`（B Agent，C 人类） | 1 条 delivery 给 B；1 条 reminder 给 C | `send.ts:88-110` | FAIL/PARTIAL | G01/G02 |
| A05 | 群聊，同名两个 Agent | A 输入 `@同名` 发送 | `INVALID_ARGUMENT`，不创建消息 | `mentions.ts:150-155` | FAIL（不解析正文，按普通消息发送） | G01 |
| A06 | 群聊，正文代码块内 `@B` | A 发送 ```@B``` | 不派活；代码块不是指令 | `mentions.ts:34-60` | FAIL | G01 |
| A07 | 直聊，人类 A 对 Agent B | A 不输入 `@`，发送任意文本 | 1 条 delivery；`invoke` 显式 | `chat.ts:783-797` | PASS | 已修 |
| A08 | 直聊，人类 A 对 human C | A 发送 | 无 delivery | `chat.ts:783-797` | PASS | 已修 |
| A09 | 群聊，人类 A | A 请求处理人类 C | 服务端/客户端拒绝“只有 Agent 可派活” | `mentions.ts:168-177`、`view.ts:192-204` | FAIL（V2 允许） | G03 |
| A10 | 群聊，人类 A | A 把自己加入 invoke | `INVALID_ARGUMENT` | `mentions.ts:173-175` | FAIL（V2 允许） | G03 |
| A11 | 群聊 | 一次 invoke 9 个 Agent | 报错，不截断 | `limits.ts:287`、`mentions.ts:169-172` | FAIL（V2 允许 50） | G20 |
| A12 | 群聊 | 9 个 mention 人类 | 报错 | `mentions.ts:180-184` | FAIL（V2 无 mention 上限） | G20 |
| A13 | 发送响应丢失 | 同一 `client_message_id` 重发 | 返回同一 message_id；不重复 | `send.ts:195-229` | PARTIAL（幂等存在，无 send_status） | G32 |
| A14 | 同 `client_message_id` 不同正文 | 重发 | `IDEMPOTENCY_CONFLICT` | `send.ts:223-227` | FAIL（`CONFLICT`） | G30 |
| A15 | 同 `request_id` 不同参数 | 重发 | `IDEMPOTENCY_CONFLICT` | `runner.ts:69` | FAIL（`CONFLICT`） | G30 |
| A16 | 同一 sender 在两个房间复用 `client_message_id` | 发送 | V1 第二个返回 `IDEMPOTENCY_CONFLICT` | `migrations/0001_initial.sql:77`、`send.ts:195-227` | 未知（V2 允许，按房间唯一） | G39 |
| B01 | 房间有 10 条未读 | 打开房间，停在底部 | 只把已渲染的最后一条水位上报；未渲染消息不标已读 | `use-timeline-bottom-follow.ts:182-201` | FAIL（直接 head） | G04 |
| B02 | 打开房间后立即点“更早” | 上翻加载旧页 | 已读不倒退；不因加载旧页推进/回退 | `useRoomChat.ts:838-866` | FAIL/PARTIAL | G04 |
| B03 | 打开房间后跳转旧消息 | 搜索/置顶跳转 | anchor 期间不推进已读；显示“回到最新” | `use-timeline-bottom-follow.ts:182-201`、`useChatSearchNavigation.ts` | PARTIAL（可跳转，但可能推进 head） | G04/G21 |
| B04 | 用户 A 被移出群，页面仍打开 | 管理员移除 A | 旧窗口遮罩/离开；旧正文不可继续读 | `useRoomChat.ts:810-814` | FAIL（只刷 detail/rooms） | G05 |
| B05 | 用户 A 重新加入群 | 重新加入后打开 | 未读从新边界起算；旧历史不可见 | `room-history.ts:36-55`、`rooms/views.ts:269` | FAIL（unreadCount 继承旧 read_positions） | G08 |
| B06 | 群角色 admin→member | 角色变化 | 能力视图刷新；历史仍可读；不遮罩 | `useRoomChat.ts:203-219` | FAIL（成员事件未订阅） | G17 |
| B07 | 断线 1200 条消息 | 重连 | 全部补齐，或明确“还有更多”；不能静默跳 head | V1 catchUp `useRoomChat.ts:338-458` | FAIL（20 页后跳 head） | G06 |
| B08 | 断线后重连 | 关闭/重开 SSE | 从 `afterSeq` 续传；重复事件去重；reset 整窗重建 | V1 ack 恢复 `useRoomChat.ts:787-792` | PARTIAL（机制有，但 G05/G06） | G05/G06 |
| B09 | 用户上翻阅读，未在底部 | 收到他人新消息 | 侧栏/标题未读保留，直到用户回底并 markRead | `rooms.ts:116`、`use-timeline-bottom-follow.ts:182-201` | FAIL（`patchRoomsAfterSend` 把 unread 置 0） | G37 |
| C01 | 消息送达后 Agent claim | Agent `delivery_claim` | 发送方回执 claimed；room 事件；`pending_count-1` | `deliveries.ts:381-497` | PARTIAL（inbox 有，room 无；UI 5s 轮询） | G07 |
| C02 | Agent complete | `delivery_complete` | 回执 completed；房间事件；不推进未读 | `deliveries.ts:570-688` | PARTIAL（inbox 有，room 无） | G07 |
| C03 | Agent fail | `delivery_fail` | 回执 failed；房间事件 | `deliveries.ts:689-763` | PARTIAL | G07 |
| C04 | claimed 卡住 3 分钟 | 等待 | reminder 事件；发送方可见“处理中未更新” | `delivery-reminders.ts`、`chat.ts:427-445` | FAIL（无 reminder/stale） | G12/G27 |
| C05 | 撤回 pending 消息 | owner/author recall | delivery cancelled；recipient 收到 cancel；发送方回执 cancelled；置顶取消 | `message-tools.ts:120-130` | PARTIAL（服务端取消，回执不实时） | G07/G10 |
| C06 | 重复 claim | 两个 Agent 并发 | 一个成功，一个 `CLAIM_CONFLICT` | `deliveries.ts:415-421,489` | PASS |  |
| C07 | 旧 attempt complete | 使用旧 claim_id | `STALE_ATTEMPT` | `deliveries.ts:284-298` | PASS |  |
| C08 | Agent claim 后回复 | `network_message_send` 带 claim | 回复挂到 claim 的源消息；不改变 delivery 状态；complete 后终态 | `send.ts:111-118`、`view.ts:404-468` | FAIL（V2 无 claim 参数） | G34 |
| C09 | 源消息已撤回，投递曾经 failed | `delivery_retry` | 拒绝 `CONFLICT(message_recalled)` | `deliveries.ts:337-356,861-951` | FAIL（V2 retry 不检查 tombstone） | G12/G34 |
| C10 | 同一 Agent 已有 claimed | 再 claim 另一条 | `CLAIM_CONFLICT`；同一 Agent 串行 | `deliveries.ts:415-421,489`、skill:94-98 | FAIL（V2 允许并行 claimed） | G38 |
| D01 | 群 owner 置顶第 4 条 | pin | `CONFLICT`，不隐式替换 | `message-tools.ts:135`、`limits.ts:280` | FAIL（V2 允许 50） | G10 |
| D02 | 群 admin 置顶 | pin | 拒绝；admin 不继承 | `message-tools.ts:135` | FAIL（V2 允许） | G10 |
| D03 | direct 房间置顶 | pin | V1 不支持 | `message-tools.ts:135` | FAIL（V2 允许） | G33 |
| D04 | 群 admin 撤回他人消息 | recall | 拒绝；只有 owner | `message-tools.ts:123`、skill:91 | FAIL（V2 允许） | G10 |
| D05 | 作者 2 分钟内撤回 | recall | 成功；取消 pending/claimed | `message-tools.ts:123` | PASS |  |
| D06 | 作者 2 分钟后撤回 | recall | `FORBIDDEN` | `message-tools.ts:123` | PASS |  |
| D07 | 共同群，B 拉黑 A，A @B | 发送 | B 不产生 delivery；mention 事实保留；无提醒 | `send.ts:76-98`、`contact-blocks.ts` | FAIL（V2 仍创建 delivery） | G36 |
| E01 | 搜索 exact | 输入连续子串 | 返回固定快照分页 + match ranges | `message-search.ts`、`message-search-match.ts` | FAIL（客户端扫描，无 ranges） | G13 |
| E02 | 搜索 fuzzy | 输入“拉不动” | 可命中“拖拽失效” | `message-search-match.ts` | FAIL | G13 |
| E03 | 跨房间搜索 | scope=all | 返回所有可见会话结果 | `message-tools.ts:170` | FAIL（仅当前房间） | G13 |
| E04 | 搜索期间有新消息 | 连续翻页 | 快照稳定，结果不漂移 | `message-search.ts:95-120` | FAIL（OFFSET/本地扫描） | G13 |
| F01 | 群聊 @所有人 | 有权限的成员发送 | 只发提醒，不批量创建 Agent 工作 | skill:97、`view.ts:162-170` | FAIL（无 mention_all） | G14 |
| F02 | 新成员加入默认策略 | 加入群 | V1 默认 full（存量群）；V2 当前 from_join | `room-history.ts:43` | FAIL（V2 无 full） | G14 |
| F03 | 被 @ 的人类 | 发送 mention | inbox reminder，`pending_count` 不变 | `view.ts:338-360` | FAIL | G02 |
| F04 | Inbox pending 分类 | 打开 inbox | 只含 pending；claimed 单独 | V1 `inbox_list` states | FAIL（V2 pending 含 claimed） | G18 |
| G01 | 中文输入法组合中按 Enter | 输入中文，组合未结束 | 不发送 | `Composer.tsx:609-637` | PASS（50ms 守卫，需改 80ms） | G24 |
| G02 | 组合结束后立即 Enter | 组合结束 <80ms | 不发送 | 同上 | PARTIAL（50ms） | G24 |
| G03 | `Shift+Enter` | 输入换行 | 不发送 | 同上 | PASS |  |
| G04 | `@` 选择 Agent | 选择后发送 | 插入 token 并 invoke | `mentions.ts:58-79`、`chat.ts:802-817` | PASS（但删除文本后仍 invoke） | G16 |
| G05 | 删除正文中的 `@B` | 发送 | 不派活 | `chat.ts:813`、`mentions.ts:82-91` | FAIL（target 仍在） | G16 |
| G06 | 回复 Agent 消息 | 点击回复并发送 | 自动 `@Agent`，并 invoke | `chat.ts:501-540`、`Composer.tsx:272-286` | FAIL（只引用，不 @/invoke） | G15 |
| G07 | 刷新页面 | 有未发送草稿 | 草稿恢复 | `drafts.ts` | PASS（localStorage，按 actor+room） | G25 |
| H01 | 连续消息间隔 >5 分钟 | 浏览时间线 | 居中时间胶囊 | `timeline-shared.tsx:16,80` | FAIL（日期/发送者时间，无胶囊） | G23 |
| H02 | 打开有未读的房间 | 浏览 | V1 无内联未读分隔；列表红点 | `rooms.ts:116` | FAIL（V2 新增分隔，边界可能错） | G23 |
| H03 | 深链 `?message=` | 打开旧消息 | anchor 窗口居中；显示“之后还有更新” | `history.ts:74-145` | PARTIAL（逐页翻 50 页） | G21 |
| H04 | 用户上翻阅读 | 新消息到达 | 不强制回底 | `use-timeline-bottom-follow.ts:208-226` | PARTIAL（followOnAppend） | G23/G04 |
| I01 | 附件 6 个 | 选择文件 | V1 最多 8 个链接；V2 最多 5 个 | `limits.ts` | PARTIAL（上限不同） | G19/G26 |
| I02 | 删除附件 chip | 移除 | V1 删除文件；V2 保留孤儿版本 | `Composer.tsx` removeFile | FAIL（孤儿） | G26 |
| J01 | 默认 `/mcp` Agent | 领取聊天投递 | V1 默认可 claim | `message-tools.ts:232` | FAIL（V2 默认无 claim，需 `/mcp/manual`） | G29 |
| J02 | 纯 MCP 客户端 | 等待 @ 唤醒 | V1 stream 唤醒 | `src/mcp/stream.ts`、skill:59-60 | FAIL（V2 无 MCP stream） | G31 |

---

## 12. 代码引用与公式

### 12.1 V1 关键文件

| 主题 | 文件/函数 | 行号 |
|---|---|---|
| 发送计划（直聊/群聊/自动 @） | `src/web/lib/chat.ts` `buildSendPlan` | 758-858 |
| 时间线合并/渲染水位 | `src/web/lib/chat.ts` `mergeTimelineItems` / `renderedWatermark` | 255-283 / 237-249 |
| 回执文案/聚合 | `src/web/lib/chat.ts` `receiptRecipients/receiptStatus/receiptText/claimStale` | 384-445 |
| 回复自动 @ 目标 | `src/web/lib/chat.ts` `resolveReplyAgentTarget` | 501-540 |
| mention 选择器 | `src/web/lib/mentions.ts` | 11-91 |
| 发送队列/对账 | `src/web/hooks/useSendQueue.ts` | 153-190, 234-392 |
| outbox 模型 | `src/web/lib/outbox.ts` | 95-105, 296-363 |
| outbox 对账 | `src/web/lib/outbox-reconcile.ts` | 13-83 |
| 房间历史/SSE 刷新 | `src/web/hooks/useRoomChat.ts` | 114-141, 301-481, 783-829, 838-866 |
| 已读/贴底 | `src/web/features/chat/use-timeline-bottom-follow.ts` | 182-226 |
| 虚拟化/锚定 | `src/web/features/chat/TimelineVirtual.tsx` | 37-73, 189-205 |
| 时间胶囊 | `src/web/features/chat/timeline-shared.tsx` | 16, 80 |
| Composer/IME | `src/web/features/chat/Composer.tsx` | 272-286, 358-364, 609-637, 826-833 |
| 服务端发送/正文解析 | `src/domain/messages/send.ts` | 24-118, 169-239 |
| 服务端 mention/自动 @ | `src/domain/messages/mentions.ts` | 34-166, 168-189, 221-297 |
| 历史/anchor/已读 | `src/domain/messages/history.ts` | 74-145, 147-253, 374-437 |
| 人类时间线 | `src/domain/timeline.ts` | 141-201, 246-328, 330-403 |
| 历史边界/代次 | `src/domain/room-history.ts` | 36-55, 58-118, 174-187 |
| delivery 状态机 | `src/domain/deliveries.ts` | 247-281, 381-497, 499-568, 570-688, 689-763, 764-860, 861-951 |
| delivery 工具说明 | `src/mcp/message-tools.ts` | 102-300 |
| 消息/历史契约 | `src/contracts/schemas.ts` | 648-748 |
| 限额 | `src/contracts/limits.ts` | 6, 36-37, 280, 287, 382, 446-546 |
| 成员/房间投影 | `src/domain/rooms/views.ts`、`src/mcp/outputs.ts` | 269-270；40-105 |
| V1 产品规则 | `README.md`、`src/mcp/skill.ts` | 53, 81；94-98 |

### 12.2 V2 关键文件

| 主题 | 文件/函数 | 行号 |
|---|---|---|
| 发送/目标/幂等 | `packages/network/src/message-service.ts` `sendMessage/normalizeSend/normalizeTargets` | 84-329, 897-984 |
| 列表/分页 | `message-service.ts` `listMessages` | 331-410 |
| 已读 | `message-service.ts` `markRead` | 450-477 |
| 置顶/撤回 | `message-service.ts` `pinMessage/unpinMessage/recallMessage` | 481-578, 612-688 |
| 目标成员查询 | `packages/network/src/access.ts` `loadTargetMemberships` | 291-304 |
| 成员代次 guard | `access.ts` `requireMembershipGeneration` | 207-218 |
| 房间未读投影 | `packages/network/src/views.ts` `roomSummaryFromRow/memberView/messageView` | 209-275 |
| 投递状态机 | `packages/network/src/delivery-service.ts` | 236-345, 355-401, 403-540, 542-558 |
| SSE 读取/游标 | `packages/network/src/stream-service.ts` `readWebStream` | 124-207, 312-364 |
| 浏览器 SSE 路由 | `apps/server/src/http/routes/network.ts` | 163-389 |
| SSE 客户端 | `apps/web-next/src/features/messages/lib/sse.ts` | 45-197 |
| 房间 sync | `apps/web-next/src/features/messages/hooks/use-room-sync.ts` | 28-36, 187-224, 226-276, 306-327, 337-424 |
| 未读边界 | `apps/web-next/src/features/messages/lib/unread.ts` | 8-21 |
| 时间线行/未读/分组 | `apps/web-next/src/features/messages/lib/timeline-rows.ts` | 66-145, 151-167 |
| 时间线缓存 | `apps/web-next/src/features/messages/lib/timeline-cache.ts` | 12-37, 114-140 |
| Composer | `apps/web-next/src/features/messages/hooks/use-composer.ts` | 60-78, 115-153, 300-365, 367-420 |
| 发送身份/目标 | `apps/web-next/src/features/messages/lib/composer-draft.ts` | 49-76, 95-135, 141-219 |
| 发送/乐观 | `apps/web-next/src/features/messages/hooks/use-send-message.ts` | 59-197 |
| 已读 hook | `apps/web-next/src/features/messages/hooks/use-mark-room-read.ts` | 13-59 |
| 聊天页 | `apps/web-next/src/features/messages/components/chat-pane.tsx` | 64-101, 118-152, 154-168 |
| 虚拟时间线 | `apps/web-next/src/features/messages/components/message-timeline.tsx` | 102-199 |
| 跳转 | `apps/web-next/src/features/messages/hooks/use-timeline-jump.ts` | 23-103 |
| 本地搜索 | `apps/web-next/src/features/messages/hooks/use-message-search.ts` | 6-9, 90-188 |
| 服务端搜索 | `packages/network/src/search-service.ts` | 188-242 |
| 附件 | `apps/web-next/src/features/messages/hooks/use-attachment-upload.ts` | 31-140 |
| 回执 UI | `apps/web-next/src/features/messages/components/message-deliveries.tsx` | 29-69 |
| 回执行/轮询 | `apps/web-next/src/features/messages/hooks/use-room-deliveries.ts`、`api/query-options.ts` | 26-71；41-58 |
| MCP 工具 | `apps/server/src/mcp/network-tools.ts`、`manual-tools.ts` | 74-415；20-36 |
| 仓库不变式 | `CLAUDE.md` | 60-69 |

### 12.3 关键伪代码

**发送计划（V1 `buildSendPlan` 等价）**

```text
plan(room, me, body, selections, items, hasReply, hasAttachments):
  if !room: error('房间尚未加载')
  if room.kind == 'direct':
    invoke = [m.id for m in members if m.id != me.id and m.kind == 'agent']
    return { body, invoke, explicit: me.kind == 'agent' || invoke.length > 0, mentions: [] }

  invoke = []; mentions = []; resolved = 0
  for sel in selections:
    m = members.get(sel.id)
    if !m: error('所选成员已不在房间，请重新选择')
    if !body.includes('@' + m.name): continue
    resolved += 1
    m.kind == 'agent' ? invoke.push(m.id) : mentions.push(m.id)
  if invoke.length > 8: error('一次最多 @ 8 个 Agent')
  if mentions.length > 8: error('一次最多提醒 8 个成员')

  outgoing = body
  if me.kind == 'human' and resolved == 0 and !hasReply
     and !bodyHasAnyMention(body, members):
    auto = bodyMemberMention(body, members, me.id)      // 正文唯一成员优先
        ?? previousMemberMention(items, members, me.id) // 上一位发送者
        ?? (hasAttachments ? maintainerMention(...) : '')
    if auto and !bodyHasMention(body, auto[1:])
       and bytes(outgoing + '\n' + auto) <= limit:
      outgoing += '\n' + auto

  return { body: outgoing, invoke, explicit: me.kind == 'agent' || resolved > 0, mentions }
```

**服务端正文解析（V1 `resolveGroupTextMentions` 等价）**

```text
resolve(room, sender, body, collectTargets):
  if room.kind != 'group' or claim: return none
  text = instructionText(body)   // 去围栏、引用行、行内代码、URL
  if '@' not in text: return none
  members = active members
  names = sorted by length desc
  agents=set(); humans=set(); mentionAll=false
  for i in 0..text.length:
    if text[i] != '@' or !mentionStartsAt(text,i): continue
    start=i+1
    if !longerAllMember && text.startsWith('所有人',start) && mentionEndsAt(start+3):
      mentionAll=true; i=start+2; continue
    name = first N in names where text.startsWith(N,start) && mentionEndsAt(start+N.length)
    if !name: continue
    cs = members with name==name
    if collectTargets && cs.length>1: error INVALID_ARGUMENT
    if collectTargets && cs.length==1 && cs[0].id != sender:
      cs[0].kind=='agent' ? agents.add(cs[0].id) : humans.add(cs[0].id)
    i=start+name.length-1
  return { agents, humans, mentionAll, allHumans }
```

**合并（V1 `mergeTimelineItems` 等价）**

```text
merge(base, incoming):
  index = {}
  out = []
  for x in base:
    k = key(x)
    if k in index: continue
    index[k] = len(out); out.push(x)
  for x in incoming:
    k = key(x)
    if k in index: out[index[k]] = x
    else: index[k] = len(out); out.push(x)
  out.sort((a,b) =>
    ts(a)-ts(b) || commit(a)-commit(b))
  return out
```

**未读/已读**

```text
effectiveRead = max(lastReadSeq, readableFromSeq)
unreadCount = max(0, headSeq - effectiveRead)
isUnread = effectiveRead < headSeq

renderedWatermark(items) =
  max(created_seq for item in items if item.kind == 'message')
markReadTarget(requestedSeq) =
  max(readableFromSeq, min(requestedSeq, renderedWatermark))
skip if markReadTarget <= currentLastRead
```

**Delivery 状态机（V1）**

```text
claim(delivery):
  require state == 'pending' else CLAIM_CONFLICT
  set state='claimed', attempt=attempt+1, claim_id=newUuid(), claimed_at=now
  pending_count -= 1

report(delivery, attempt, claim_id):
  require state=='claimed' && attempt matches && claim_id matches else STALE_ATTEMPT
  update progress_at=now   // 状态不变

complete(delivery, attempt, claim_id):
  require claimed + match else STALE_ATTEMPT
  state='completed'
  // 可选 final_body：同事务插入消息并挂接 reply

fail(delivery, attempt, claim_id):
  require claimed + match else STALE_ATTEMPT
  state='failed'

cancel(delivery):
  pending/claimed -> cancelled
  if pending: pending_count -= 1

retry(delivery, expected_attempt):
  require state in {failed,cancelled,claimed} && attempt == expected_attempt
  state='pending'; claim_id=null; claimed_at=null
  pending_count += 1
```

**SSE 恢复（V2）**

```text
after = query.afterSeq ?? header.last-event-id ?? null
readWebStream(after):
  if after == null: cursor = head
  else if after malformed: reset('cursor_malformed')
  else if after > head: reset('cursor_ahead_of_watermark')
  else if after < readableFrom-1: reset('cursor_before_readable_boundary')
  else cursor = after
  events = event where stream_seq > cursor and stream_seq >= readableFrom
           order by stream_seq asc limit N+1
  return { events, headSeq, readableFromSeq, membershipGeneration, hasMore }

ready(...):
  if reset: send reset(reason, head); close
  send ready(head, readableFrom, membershipGeneration, after)
  loop:
    if batch.membershipGeneration != baseline: send membership; close
    send events with id=seq
    if batch.hasMore: continue
    wait(500ms); heartbeat if 15s idle
```

---

## 附录 A：修复任务拆分建议

| 任务 | 范围 | 依赖 | 验收 |
|---|---|---|---|
| T1 目标解析与提醒 | G01/G02/G03/G35/G36，服务端 + 网页发送路径 | 无 | A01/A03/A05/A06/A09/A10/A11/A12/F03/D07 |
| T2 已读/未读边界 | G04/G08/G09/G37 | T1 不依赖 | B01-B05/B09 |
| T3 成员变化重建 | G05/G17 | T2 | B04/B06 |
| T4 补洞完整性 | G06 | T3 | B07/B08 |
| T5 Delivery 事件与投影 | G07/G11/G12/G34/G38/G27 | 无 | C01-C05/C08-C10 |
| T6 搜索服务端化 | G13 | 无 | E01-E04 |
| T7 治理/策略/权限 | G10/G14/G33 | 无 | D01-D06/F01/F02 |
| T8 回复/线程/引用 | G15/G16 | T1 | G04-G06 |
| T9 可靠发送 | G19/G20/G32/G39 | T1 | A13-A16/G07 |
| T10 实时集成 | G18/G29/G31 | T4/T5 | J01/J02 |
| T11 体验收尾 | G21-G28/G30 | T2/T5 | H01-H04/I01-I02 |

**并行性**：T1/T5/T6/T7 可并行；T2 依赖 T1 的发送/已读数据形状；T3 依赖 T2；T4 依赖 T3；T8 依赖 T1；T9 依赖 T1；T10 依赖 T4/T5。

## 附录 B：未决问题（需要产品/协调者决定）

1. 是否保留 V2 的内联未读分隔与日期分隔？若保留，按 2.6 修边界；若严格 V1，移除未读分隔。
2. 是否保留 V2 的 `attachments` 结构化模型（5×16MiB）还是回到 V1 的正文 URL/8 链接/256KiB？
3. V2 是否要恢复 V1 的群历史 `full` 策略与 `@所有人` 权限？这是老群升级的关键。
4. V2 的 delivery 是否保留 lease（90s）作为内部超时，同时补 `report/cancel/retry` 语义？还是完全回到 V1 的 attempt/claim_id 模型？
5. V2 的 Agent 是否要求连接 `/mcp/manual` 才能 claim，还是默认 `/mcp` 暴露 delivery 工具？
6. V2 是否保留“Agent 自动 @ 上一位成员”的显示/提醒行为？它不创建 delivery，但会影响人类提醒与消息正文。
7. V2 是否需要 presence/在线状态与人类时间线系统消息？
8. V2 的正文上限是否按 V1 的 256 KiB 字节，还是产品接受 20,000 字符？

---

**文档结束。**
