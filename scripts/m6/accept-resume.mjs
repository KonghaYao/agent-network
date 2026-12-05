#!/usr/bin/env bun
/** W11 stream-resume: submit a live Coordinator run, kill/restart the app, verify recovery. */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { RUNTIME, bffApi, loginHuman, readEnv, required, sleep, waitFor } from './lib.mjs';

const RUN = process.env.M6_ACCEPT_RUN ?? `m6-05-resume-${Date.now().toString(36)}`;
const OUT = `${RUNTIME}/evidence/${RUN}`;
mkdirSync(OUT, { recursive: true, mode: 0o700 });
const facts = JSON.parse(readFileSync(`${RUNTIME}/m6-seed.json`, 'utf8'));
const logto = JSON.parse(readFileSync(`${RUNTIME}/m6-facts.json`, 'utf8'));
const humans = readEnv(`${RUNTIME}/logto-humans.env`);
const projectId = facts.projects.research.id;
const results = [];
function check(id, name, ok, detail = {}) { const row = { id, name, ok: Boolean(ok), detail }; results.push(row); console.log(JSON.stringify({ check: id, name, ok: row.ok, detail })); return row; }
async function login() {
  const h = logto.humans.m6_jia;
  return loginHuman({ username: h.username, password: required(humans.M6_HUMAN_M6_JIA_PASSWORD, 'password'), organizationId: h.organization_id });
}
let jia = await login();
const submit = await bffApi(jia.session, 'POST', `/api/projects/${projectId}/coordinator/messages`, {
  request_key: `${RUN}:resume`,
  body: `请读取调研群（room_id=${facts.projects.research.rooms.research}）最近 20 条消息，逐条整理成一段详细摘要，并给出你实际读取的 message_id。不要创建任务，不要发 invoke。这是一次真实的断流续接验收。`,
});
const runId = submit.json?.run?.id;
check('W11', 'long Coordinator run submitted before the forced app restart', (submit.status === 202 || submit.status === 200) && typeof runId === 'string', { status: submit.status, runId });
if (typeof runId !== 'string') {
  writeFileSync(`${OUT}/resume.json`, JSON.stringify({ run: RUN, results }, null, 2));
  process.exit(1);
}
await sleep(300);
const recreate = execFileSync('docker', [
  'compose', '-p', 'wbnext-m6',
  '-f', 'compose.yaml',
  '-f', '/opt/webots-next-m6/compose.acd.override.yaml',
  '--env-file', '/opt/webots-next-m6/.env',
  'up', '-d', '--force-recreate', '--no-deps', '--wait', 'app',
], { cwd: '/opt/webots-next-m6/repo/deploy/next', encoding: 'utf8' });
check('W11', 'app was force-recreated while the run was live', recreate.includes('Healthy') || recreate.includes('Started'), { tail: recreate.slice(-500) });
// A fresh login proves the session/db survived the restart.
await sleep(1500);
jia = await login();
const final = await waitFor('recovered coordinator run', async () => {
  const current = await bffApi(jia.session, 'GET', `/api/projects/${projectId}/coordinator/runs/${runId}`);
  if (current.status !== 200) return null;
  const run = current.json?.run;
  return run?.status === 'succeeded' || run?.status === 'failed' || run?.status === 'cancelled' ? run : null;
}, 10 * 60 * 1000, 3000);
check('W11', 'the Coordinator run resumes after restart and reaches a terminal state', final.status === 'succeeded', {
  status: final.status,
  errorCode: final.errorCode ?? null,
  result: final.result ?? null,
});
writeFileSync(`${OUT}/resume.json`, JSON.stringify({ run: RUN, checked_at: new Date().toISOString(), runId, results }, null, 2));
const passed = results.filter((row) => row.ok).length;
console.log(JSON.stringify({ out: `${OUT}/resume.json`, checks: results.length, passed }));
if (passed !== results.length) process.exitCode = 1;
