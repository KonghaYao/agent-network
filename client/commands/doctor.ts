/** 只读接入诊断；不输出配置值，也不把子进程原始输出写入诊断。 */
import type { LoadedEnvFile } from '../env-file';
import { findExplicitCredential, findExplicitExpectActor } from '../credentials';
import type { GlobalOptions } from '../options';

export interface DoctorCheck {
  name: string;
  ok: boolean;
  code: string;
  message: string;
}

export function emitDoctorReport(checks: DoctorCheck[], json: boolean): number {
  const ok = checks.every((check) => check.ok);
  if (json) {
    process.stdout.write(`${JSON.stringify({ type: 'doctor', ok, checks })}\n`);
  } else {
    for (const check of checks) {
      process.stdout.write(`${check.ok ? 'OK' : 'ERROR'} [${check.code}] ${check.message}\n`);
    }
  }
  return ok ? 0 : 1;
}

/** 所有进程输出仅在内存解析，超时会终止并等待回收。 */
async function capture(args: string[], timeoutMs: number) {
  const child = Bun.spawn(args, { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' });
  const timer = setTimeout(() => child.kill(), timeoutMs);
  try {
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
    ]);
    return { stdout, stderr, code };
  } finally {
    clearTimeout(timer);
  }
}

function liveCode(stdout: string, stderr: string): string {
  // 只认可本地 monitor 的已知分类；远端 message/details 绝不回显。
  const text = `${stdout}\n${stderr}`;
  for (const code of [
    'actor_mismatch', 'credential_invalid', 'agent_token_required',
    'service_unreachable', 'protocol_error', 'identity_missing', 'invalid_agentnet_url',
  ]) {
    if (text.toLowerCase().includes(code)) return code;
  }
  return 'monitor_check_failed';
}

export async function doctor(options: GlobalOptions, files: readonly LoadedEnvFile[]): Promise<number> {
  const checks: DoctorCheck[] = [];
  const add = (name: string, ok: boolean, code: string, message: string) =>
    checks.push({ name, ok, code, message });
  const bun = Bun.which('bun');
  if (!bun) {
    add('bun', false, 'bun_missing', 'PATH 中没有 bun；请先安装 Bun');
  } else {
    try {
      const version = await capture([bun, '--version'], 5_000);
      const valid = version.code === 0 && /^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/u.test(version.stdout.trim());
      add('bun', valid, valid ? 'bun_ok' : 'bun_version_failed',
        valid ? `Bun ${version.stdout.trim()}` : '无法确认 Bun 版本');
    } catch {
      add('bun', false, 'bun_version_failed', '无法执行 bun --version');
    }
  }
  // 文件存在性和 POSIX 600 已由 main 的加载器检查，失败时不会进入这里。
  add('env_file', files.length > 0, files.length > 0 ? 'env_file_ok' : 'env_file_required',
    files.length > 0 ? 'env 文件可读，POSIX 权限已校验为 600（Windows 不适用）' : '需要独立的 --env-file');
  const url = options.url ?? process.env.AGENTNET_URL;
  add('url', Boolean(url), url ? 'url_present' : 'missing_agentnet_url',
    url ? '服务地址已配置（不显示值）' : '缺少 AGENTNET_URL 或 --url');
  try {
    const credential = findExplicitCredential(options);
    add('credential', credential !== null, credential ? 'credential_present' : 'credentials_required',
      credential ? '显式凭据已配置（不显示值）' : '缺少显式 token 或 token-file');
  } catch {
    add('credential', false, 'token_file_invalid', 'token-file 无法读取、为空或 POSIX 权限不是 600');
  }
  const actor = findExplicitExpectActor(options);
  add('actor', Boolean(actor), actor ? 'actor_present' : 'actor_required',
    actor ? '预期身份已配置（不显示值）' : '缺少 AGENTNET_EXPECT_ACTOR 或 --expect-actor');
  if (checks.every((check) => check.ok)) {
    const args = [process.execPath, process.argv[1]!];
    for (const file of files) args.push('--env-file', file.path);
    if (options.url !== undefined) args.push('--url', options.url);
    if (options.token !== undefined) args.push('--token', options.token);
    if (options.tokenFile !== undefined) args.push('--token-file', options.tokenFile);
    if (options.expectActor !== undefined) args.push('--expect-actor', options.expectActor);
    args.push('monitor', '--harness', 'peri', '--check', '--json');
    try {
      const result = await capture(args, 20_000);
      add('monitor_check', result.code === 0,
        result.code === 0 ? 'monitor_check_ok' : liveCode(result.stdout, result.stderr),
        result.code === 0 ? '只读 monitor --check 成功，服务可达且 Agent 身份匹配' : 'monitor --check 失败；按 code 修复后重试');
    } catch {
      add('monitor_check', false, 'monitor_check_failed', '无法运行只读 monitor --check');
    }
  } else {
    add('monitor_check', false, 'check_skipped', '本地检查失败，未连接服务');
  }
  return emitDoctorReport(checks, options.json === true);
}
