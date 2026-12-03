# Cursor supervisor 参考（P1）

这是 [Cursor 指南](./harness-cursor.md) 的本地参考实现，不新增 CLI `host` 命令、运行时依赖或可执行路由。复制以下唯一 `js` 代码块到私有目录的 `supervise.mjs`。只使用 Bun 和 Node 内置模块；CLI 路径、env、actor、私有 runtime 目录是位置参数，可选第五个参数为可执行 hook 的绝对路径（不经过 shell）。

```text
bun supervise.mjs ~/.agentnet/agentnet.js <env> <actor> <private-runtime-dir> [<absolute-wake-hook>]
```

必须由能持续消费的宿主前台任务承载。hook 应通知真正的 Cursor owner；未配置 hook 时 wake.queue 就是文件型 hook，必须另有宿主消费者读取并确认 offset。**没有消费者就不要运行**。独立目录 `700`，队列 `600`；目录必须由当前用户控制且不含不可信软链。hook 只接收 JSON 定位字段 stdin，环境仅继承 PATH，不继承凭据。代码不保存原始 monitor stdout/stderr，不读取正文；inbox 对账中的消息预览只在内存丢弃。

```js
import { appendFile, mkdir, chmod, rm } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';

export function classify(text) {
  const value = text.toLowerCase();
  if (/credential_invalid|credentials_required/.test(value)) return 3;
  if (/actor_mismatch|actor_required|agent_token_required/.test(value)) return 4;
  if (/protocol_error|request_rejected/.test(value)) return 5;
  if (/service_unreachable|transport|fetch failed|econnreset|econnrefused|timed out/.test(value)) return 75;
  return 2; // 未知错误需人工修复，禁止盲重启
}

export function pointer(event) {
  const wake = {};
  for (const key of ['type', 'delivery_id', 'room_id', 'message_id', 'seq', 'claim_id']) {
    const value = event[key];
    if (typeof value === 'string' && /^[\w.:-]{1,200}$/.test(value)) wake[key] = value;
  }
  if (Number.isSafeInteger(event.attempt) && event.attempt >= 0) wake.attempt = event.attempt;
  if (event.stop === true) wake.stop = true;
  return wake;
}

export async function lines(stream, accept) {
  const reader = stream.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      if (buffer.length > 1024 * 1024) throw new Error('stream_limit');
      let end;
      while ((end = buffer.indexOf('\n')) >= 0) {
        await accept(buffer.slice(0, end).trimEnd());
        buffer = buffer.slice(end + 1);
      }
    }
    if (buffer) await accept(buffer);
  } finally {
    reader.releaseLock();
  }
}

function eventOf(line) {
  try {
    const event = JSON.parse(line);
    return event && typeof event === 'object' && typeof event.type === 'string' ? event : null;
  } catch { return null; } // 忽略 pretty login JSON 的片段，绝不记录原始行
}

export async function supervise(cli, envFile, actor, runtime, hook) {
  if (hook && !isAbsolute(hook)) return 2;
  await mkdir(runtime, { recursive: true, mode: 0o700 });
  await chmod(runtime, 0o700);
  const lock = join(runtime, 'supervisor.lock');
  try { await mkdir(lock); } catch { return 2; } // 同 actor 禁止并行 owner
  let active;
  let monitorChild;
  let stopping = false;
  const stop = () => { stopping = true; active?.kill(); monitorChild?.kill(); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  const prefix = [process.execPath, cli, '--env-file', envFile, '--expect-actor', actor];
  const queue = join(runtime, 'wake.queue');
  async function wake(event) {
    const payload = `${JSON.stringify(pointer(event))}\n`;
    await appendFile(queue, payload, { mode: 0o600 });
    await chmod(queue, 0o600);
    if (!hook) return;
    active = Bun.spawn([hook], {
      stdin: 'pipe', stdout: 'ignore', stderr: 'ignore', env: { PATH: process.env.PATH ?? '' },
    });
    active.stdin.write(payload);
    await active.stdin.end();
    const timer = setTimeout(() => active?.kill(), 5000);
    const status = await active.exited;
    clearTimeout(timer);
    if (status !== 0) throw new Error('hook_failed'); // 队列保留，停止以防无人消费还 claim
  }
  async function once(args) {
    active = Bun.spawn([...prefix, ...args, '--json'], {
      stdin: 'ignore', stdout: 'pipe', stderr: 'pipe',
    });
    const child = active;
    const timer = setTimeout(() => child.kill(), 20000);
    try {
      const [out, err, status] = await Promise.all([
        new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
      ]);
      return { out, status, failure: classify(`${out}\n${err}`) };
    } finally { clearTimeout(timer); }
  }
  async function reconcile() {
    let cursor;
    do {
      const result = await once(['inbox', '--state', 'all', ...(cursor ? ['--cursor', cursor] : [])]);
      if (result.status !== 0) return result.failure;
      const page = JSON.parse(result.out);
      for (const item of page.items ?? []) {
        if (item.state !== 'pending' && item.state !== 'claimed') continue;
        await wake({ ...item, type: 'reconcile' }); // 只保留定位字段，不转发 message/preview
      }
      if (page.has_more && (!page.next_cursor || page.next_cursor === cursor)) return 2;
      cursor = page.has_more ? page.next_cursor : null;
    } while (cursor && !stopping);
    return 0;
  }
  let retries = 0;
  try {
    while (!stopping) {
      const check = await once(['monitor', '--harness', 'peri', '--check']);
      let reason = check.status === 0 ? 0 : check.failure;
      if (!reason && !stopping) reason = await reconcile();
      if (!reason && !stopping) {
        active = Bun.spawn([...prefix, 'monitor', '--harness', 'peri', '--json'], {
          stdin: 'ignore', stdout: 'pipe', stderr: 'pipe',
        });
        const child = active;
        monitorChild = child;
        let rotate = false;
        let errorCode = 0;
        let chain = Promise.resolve(); // stdout/stderr 处理串行，避免 hook 覆盖 active
        const enqueue = (task) => (chain = chain.then(task));
        try {
          await Promise.all([
            lines(child.stdout, (line) => enqueue(async () => {
              const event = eventOf(line);
              if (!event) return;
              const type = event.type.toLowerCase();
              if (type === 'error') {
                errorCode = classify(`${event.code ?? ''} ${event.error_type ?? ''}`);
                child.kill();
                return;
              }
              if (type === 'expiring' || type === 'expired') { rotate = true; child.kill(); return; }
              if (event.alert === true || event.stop === true || type === 'reminder') await wake(event);
              if (type === 'ready' || type === 'recovered') await wake({ type: 'reconcile' });
              active = child;
            })),
            lines(child.stderr, (line) => enqueue(async () => {
              let event;
              try { event = JSON.parse(line); } catch { /* stderr 也可能是文本 */ }
              if (event?.error || event?.type === 'error') {
                errorCode = classify(JSON.stringify(event.error ?? event));
                child.kill();
              } else if (line.startsWith('ERROR ')) { errorCode = classify(line); child.kill(); }
            })),
          ]);
          const status = await child.exited;
          reason = errorCode || (rotate ? 0 : status === 0 ? 0 : 75);
          if (rotate) retries = 0;
        } finally {
          child.kill();
          await child.exited; // 必须先退出，才允许下一轮 preflight + inbox + monitor
          monitorChild = undefined;
        }
      }
      if (stopping) return 0;
      if (reason !== 0 && reason !== 75) return reason;
      if (++retries > 8) return 75;
      // 只用于网络/进程重启退避，不是等消息或轮询服务。
      await Bun.sleep(Math.min(1000 * 2 ** (retries - 1), 30000));
    }
    return 0;
  } catch { return 2; }
  finally {
    active?.kill();
    if (active) await active.exited;
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    await rm(lock, { recursive: true });
  }
}

if (import.meta.main) {
  const [cli, envFile, actor, runtime, hook] = process.argv.slice(2);
  if (!cli || !envFile || !actor || !runtime) process.exit(2);
  process.exit(await supervise(cli, envFile, actor, runtime, hook));
}
```

## 退出分类、恢复与消费确认

- `3`：`CREDENTIAL_INVALID` / 缺显式凭据，不自动重启；`4`：actor mismatch/非 Agent，不自动重启；`5`：协议错误，不自动重启。修复后由 owner 重启。
- `75`：网络/进程异常重试耗尽；`2`：未知错误、hook 失败或本地配置问题，人工检查；`0`：宿主取消。CLI 自身退出码不是该映射，参考脚本会读分类，不单靠 CLI 的 `1` 猜是网络故障。
- 每轮 preflight 都执行真实只读 `monitor --check`，避免凭据失效后因进程异常进入盲重启。EXPIRING/EXPIRED 串行轮换，轮换后立即补读 inbox（包括 claimed leftovers，遍历分页）；monitor 的 READY/RECOVERED 也发 reconcile 提示，owner 再查权威 inbox。
- 示例有界退避最多 8 次；稳定运行后也可能积累异常退出次数，需宿主按自身长期守护策略调整。`once` 完整 JSON 仅在内存，生产可增加总响应大小限制。强杀会留下 lock：确认旧进程退出后人工移除私有目录中的 `supervisor.lock`，不要自动越过锁。
- `wake.queue` 是 append-only 提示，不删除未确认行；owner 用持久 offset 确认到最后一条完整 JSONL，重启可重复消费。必须以 delivery_id/attempt/claim_id 幂等去重，读取后核对权威 inbox，不执行过期 claim。hook 返回成功只代表通知被接受，不代表任务完成。
- 宿主必须实现：ALERT → wake → `read --message`（含 chunk 分页）→ 私有 `work/<message_id>.md` → work → reply/complete/fail。正文只进工作文件，不进队列/日志；文件名校验和 `600` 权限由 owner 保证。
- `delivery_deferred` 立即 read + `send --no-invoke` 回复；reminder → `report --status`；`delivery_state stop=true` 必须优先取消工作、丢弃本地结果，不 complete/fail。只有 `reply` 才一次回复并完成；进度回复不结束 claim。
- 此示例只负责消费、队列与重启，不提供 Cursor API、不自动处理正文或调用模型，不保证 timer/exec 能唤醒任意 Cursor Cloud 环境。宿主无可靠唤醒器时必须停止，不可宣称“已监听”。
