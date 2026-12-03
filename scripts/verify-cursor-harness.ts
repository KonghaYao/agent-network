/** Cursor/doctor 离线回归：只用临时合成凭据、loopback mock 与 Hono 内存请求。 */
import { chmod, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Hono } from 'hono';
import { registerPublicAssetRoutes } from '../src/web/asset-routes';
import { check, checkEqual, checksPassed } from './lib/harness';

const root = resolve(import.meta.dir, '..');
const dir = await mkdtemp(join(root, '.cursor-tests-'));
const cli = join(root, 'client/cli.ts');
const secret = crypto.randomUUID();
const envFile = join(dir, 'agent.env');
const tools: string[] = [];
let mode = 'ok';
const server = Bun.serve({
  hostname: '127.0.0.1', port: 0,
  async fetch(request) {
    const rpc = await request.json() as { id: number; method: string; params?: { name: string } };
    if (mode === 'credential') return new Response(null, { status: 401 });
    if (mode === 'network') return new Response(null, { status: 503 });
    if (mode === 'protocol') return new Response(null, { status: 400 });
    if (rpc.method === 'server/discover') {
      return Response.json({ jsonrpc: '2.0', id: rpc.id, result: { supportedVersions: ['2026-07-28'] } });
    }
    tools.push(rpc.params?.name ?? '');
    const data = mode === 'tool-error'
      ? { isError: true, content: [{ type: 'text', text: JSON.stringify({ code: 'CREDENTIAL_INVALID', message: secret }) }] }
      : { structuredContent: { actor_id: mode === 'actor' ? 'wrong' : 'actor_mock', kind: 'agent' }, content: [] };
    return Response.json({ jsonrpc: '2.0', id: rpc.id, result: data });
  },
});

async function run(args: string[], path = process.env.PATH ?? '') {
  // 不继承宿主 token/配置，只允许测试 env 文件提供凭据。
  const child = Bun.spawn([process.execPath, cli, ...args], {
    cwd: root, env: { PATH: path, HOME: dir }, stdout: 'pipe', stderr: 'pipe', stdin: 'ignore',
  });
  const timer = setTimeout(() => child.kill(), 25000);
  try {
    const [out, err, code] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
    ]);
    check('输出不含合成凭据', !`${out}${err}`.includes(secret));
    return { out, err, code };
  } finally { clearTimeout(timer); }
}
async function env(text?: string, permission = 0o600) {
  await Bun.write(envFile, text ?? `AGENTNET_URL=${server.url.origin}\nAGENTNET_TOKEN=${secret}\nAGENTNET_EXPECT_ACTOR=actor_mock\n`);
  await chmod(envFile, permission);
}
async function diagnostic(expected: string, path?: string) {
  const result = await run(['--env-file', envFile, 'doctor', '--json'], path);
  const report = JSON.parse(result.out);
  checkEqual(`doctor ${expected} 退出码`, result.code, expected === 'monitor_check_ok' ? 0 : 1);
  check(`doctor 分类 ${expected}`, report.checks.some((entry: { code: string }) => entry.code === expected));
  checkEqual('doctor JSON 类型', report.type, 'doctor');
  check('doctor 不打印配置值', !result.out.includes(server.url.origin) && !result.out.includes('actor_mock'));
  return report;
}

try {
  await env();
  const help = await run(['--help']);
  check('help 注册 doctor', help.out.includes('doctor'));
  const guide = await run(['skills', '--harness', 'cursor']);
  checkEqual('Cursor 指南退出 0', guide.code, 0);
  for (const marker of [
    'command: bun ~/.agentnet/agentnet.js --env-file <env> --expect-actor <actor> monitor --harness peri --json',
    `alert: '"alert":true|^ERROR '`, 'deadline_ms: 600000', '> watch.log 2>&1 &',
    'pretty JSON', 'JSONL', 'read --message', 'EXPIRING/EXPIRED', '24h', '启动 ≠ 已监听',
  ]) check(`Cursor 契约 ${marker}`, guide.out.includes(marker));
  const jsonGuide = await run(['skills', '--harness', 'cursor', '--json']);
  checkEqual('Cursor JSON 指南', JSON.parse(jsonGuide.out).harness, 'cursor');
  const index = await run(['skills']);
  check('skills 索引包含 Cursor', index.out.includes('cursor'));
  checkEqual('skills 不访问 MCP', tools.length, 0);
  await diagnostic('monitor_check_ok');
  checkEqual('doctor 只调用 network_me', tools.join(','), 'network_me');
  for (const [fault, code] of [
    ['credential', 'credential_invalid'], ['actor', 'actor_mismatch'], ['network', 'service_unreachable'],
    ['protocol', 'protocol_error'], ['tool-error', 'credential_invalid'],
  ]) {
    mode = fault!;
    await diagnostic(code!);
  }
  mode = 'ok';
  const callsBeforeLocalFailures = tools.length;
  await diagnostic('bun_missing', dir);
  await Bun.write(join(dir, 'bun'), '#!/bin/sh\nexit 1\n');
  await chmod(join(dir, 'bun'), 0o700);
  await diagnostic('bun_version_failed', dir);
  await env(undefined, 0o644);
  await diagnostic('env_file_permission');
  await rm(envFile);
  await diagnostic('env_file_invalid');
  await env('');
  const missing = await diagnostic('credentials_required');
  check('缺 URL 与 actor 同时报错', ['missing_agentnet_url', 'actor_required'].every(
    (code) => missing.checks.some((entry: { code: string }) => entry.code === code),
  ));
  checkEqual('本地失败不握手', tools.length, callsBeforeLocalFailures);
  const noEnv = await run(['doctor', '--json']);
  checkEqual('doctor 缺少独立 env 退出 1', noEnv.code, 1);
  check('缺少 env 有结构化分类', noEnv.out.includes('env_file_required'));
  await env();
  const tokenFile = join(dir, 'token');
  await Bun.write(tokenFile, secret);
  await chmod(tokenFile, 0o600);
  await env(`AGENTNET_URL=${server.url.origin}\n`);
  const explicit = await run(['--env-file', envFile, '--token-file', tokenFile, '--expect-actor', 'actor_mock', 'doctor', '--json']);
  checkEqual('doctor 支持显式 token-file/actor', explicit.code, 0);
  await chmod(tokenFile, 0o644);
  await env(`AGENTNET_URL=${server.url.origin}\nAGENTNET_TOKEN_FILE=${tokenFile}\nAGENTNET_EXPECT_ACTOR=actor_mock\n`);
  await diagnostic('token_file_invalid');

  const app = new Hono();
  registerPublicAssetRoutes(app, {});
  for (const file of ['harness-cursor.md', 'harness-cursor-supervisor.md']) {
    const response = await app.request(`/skills/${file}`);
    checkEqual(`skills 路由读取 ${file}`, response.status, 200);
    checkEqual('返回 Markdown MIME', response.headers.get('content-type'), 'text/markdown; charset=utf-8');
    check('路由正文逐字节一致', await response.text() === await Bun.file(join(root, 'public/skills', file)).text());
  }
  checkEqual('不提供可执行 supervisor 路由', (await app.request('/skills/supervise.mjs')).status, 404);

  // 执行文档里的真实代码块，而非测试复制品。
  const doc = await Bun.file(join(root, 'public/skills/harness-cursor-supervisor.md')).text();
  const code = /```js\n([\s\S]*?)\n```/u.exec(doc)?.[1];
  check('supervisor 有可提取代码块', code);
  const reference = join(dir, 'supervise.mjs');
  await Bun.write(reference, code!);
  const module = await import(reference);
  for (const [text, status] of [['CREDENTIAL_INVALID', 3], ['actor_mismatch', 4], ['protocol_error', 5], ['service_unreachable', 75], ['unknown', 2]]) {
    checkEqual(`supervisor 分类 ${text}`, module.classify(text), status);
  }
  checkEqual('定位白名单丢弃正文/token', JSON.stringify(module.pointer({ type: 'delivery', body: secret, token: secret })), '{"type":"delivery"}');
  const fakeCli = join(dir, 'fake-cli.ts');
  const countFile = join(dir, 'count');
  const callsFile = join(dir, 'calls');
  await Bun.write(fakeCli, `
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(callsFile)}, JSON.stringify(args) + '\\n');
if (args.includes('--check')) { console.log('{}'); process.exit(0); }
if (args.includes('inbox')) {
  console.log(JSON.stringify({items:[{state:'claimed',delivery_id:'dlv_old',room_id:'rm_mock',message_id:'msg_old',attempt:1,claim_id:'clm_old',message:{body:${JSON.stringify(secret)}}}],has_more:false}));
  process.exit(0);
}
let count = 0; try { count = Number(readFileSync(${JSON.stringify(countFile)}, 'utf8')); } catch {}
writeFileSync(${JSON.stringify(countFile)}, String(count + 1));
console.log('{\\n  "actor_id": "actor_mock"\\n}');
if (count === 0) {
 console.log(JSON.stringify({type:'delivery',alert:true,delivery_id:'dlv_new',message_id:'msg_new',body:${JSON.stringify(secret)}}));
 console.log(JSON.stringify({type:'reminder',alert:false,delivery_id:'dlv_new'}));
 console.log(JSON.stringify({type:'delivery_state',alert:false,stop:true,delivery_id:'dlv_new'}));
 console.log(JSON.stringify({type:'expiring',alert:true}));
} else if (count === 1) console.log(JSON.stringify({type:'expired',alert:false}));
else console.log(JSON.stringify({type:'error',code:'CREDENTIAL_INVALID'}));
await Bun.sleep(30000);
`);
  const runtime = join(dir, 'runtime');
  await mkdir(runtime);
  const result = await module.supervise(fakeCli, envFile, 'actor_mock', runtime);
  checkEqual('supervisor 到期轮换后凭据错误停止', result, 3);
  checkEqual('EXPIRING 与 EXPIRED 各重启一次', await Bun.file(countFile).text(), '3');
  const calls = (await Bun.file(callsFile).text()).trim().split('\n').map((line) => JSON.parse(line) as string[]);
  checkEqual('每轮重启补读 inbox', calls.filter((args) => args.includes('inbox')).length, 3);
  const queue = await Bun.file(join(runtime, 'wake.queue')).text();
  check('队列无正文或 token', !queue.includes(secret) && !queue.includes('body'));
  check('非 alert reminder/stop 仍入队', queue.includes('reminder') && queue.includes('"stop":true'));
  check('claimed leftovers 被恢复', queue.includes('dlv_old'));
  check('终止时释放锁', !await Bun.file(join(runtime, 'supervisor.lock')).exists());
  const networkCli = join(dir, 'network-cli.ts');
  const networkCount = join(dir, 'network-count');
  await Bun.write(networkCli, `
import { readFileSync, writeFileSync } from 'node:fs';
let n = 0; try { n = Number(readFileSync(${JSON.stringify(networkCount)}, 'utf8')); } catch {}
writeFileSync(${JSON.stringify(networkCount)}, String(n + 1));
console.error(n === 0 ? 'ERROR service_unreachable' : 'ERROR actor_mismatch');
process.exit(1);
`);
  checkEqual('网络失败可重启但 actor mismatch 立即停止', await module.supervise(networkCli, envFile, 'actor_mock', join(dir, 'network-runtime')), 4);
  checkEqual('网络只重试一次，actor 错误不再重启', await Bun.file(networkCount).text(), '2');
  await env();
  const plain = await run(['--env-file', envFile, 'doctor']);
  checkEqual('doctor 文本成功', plain.code, 0);
  check('doctor 文本输出分类', plain.out.includes('OK [monitor_check_ok]'));
  console.log(`\n${checksPassed()} checks passed`);
} finally {
  server.stop(true);
  await rm(dir, { recursive: true, force: true });
}
