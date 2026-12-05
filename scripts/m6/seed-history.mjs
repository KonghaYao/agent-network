#!/usr/bin/env bun
/** Create a synthetic room with 10k messages for the Web history/scroll test. */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { RUNTIME, bffApi, loginHuman, readEnv, required } from './lib.mjs';

const RUN = process.env.M6_ACCEPT_RUN ?? 'm6-05-history';
const OUT = `${RUNTIME}/evidence/${RUN}`;
mkdirSync(OUT, { recursive: true, mode: 0o700 });
const facts = JSON.parse(readFileSync(`${RUNTIME}/m6-seed.json`, 'utf8'));
const logtoFacts = JSON.parse(readFileSync(`${RUNTIME}/m6-facts.json`, 'utf8'));
const humansEnv = readEnv(`${RUNTIME}/logto-humans.env`);

async function login(id) {
  const fact = logtoFacts.humans[id];
  return loginHuman({
    username: fact.username,
    password: required(humansEnv[`M6_HUMAN_${id.toUpperCase()}_PASSWORD`], `${id} password`),
    organizationId: fact.organization_id,
  });
}

const jia = await login('m6_jia');
const roomTitle = `M6-05 万条历史 ${RUN}`;
const list = await bffApi(jia.session, 'GET', '/api/network/rooms?limit=100');
let room = (list.json?.rooms ?? []).find((row) => row.title === roomTitle);
if (room === undefined) {
  const created = await bffApi(jia.session, 'POST', '/api/network/rooms/group', {
    title: roomTitle,
    memberUserIds: [facts.humans.yi.local_id],
  });
  room = created.json?.room;
  if (room === undefined) throw new Error(`room create failed: ${created.status} ${created.text.slice(0, 200)}`);
}

const total = Number(process.env.M6_HISTORY_COUNT ?? 10000);
const concurrency = Number(process.env.M6_HISTORY_CONCURRENCY ?? 20);
const started = Date.now();
let sent = 0;
let failed = 0;
let next = 0;

async function sender(workerIndex) {
  while (true) {
    const index = next;
    next += 1;
    if (index >= total) return;
    const response = await bffApi(jia.session, 'POST', `/api/network/rooms/${room.id}/messages`, {
      clientMessageId: `history-${RUN}-${index}`,
      body: `万条历史第 ${index + 1} 条 · synthetic history message for virtualization and scroll acceptance`,
    });
    if (response.status === 200 || response.status === 201) sent += 1;
    else {
      failed += 1;
      if (failed < 5) console.error(JSON.stringify({ index, status: response.status, code: response.json?.error?.code ?? null }));
    }
    if ((sent + failed) % 1000 === 0) {
      console.log(JSON.stringify({ progress: sent + failed, sent, failed, elapsed_ms: Date.now() - started }));
    }
  }
}

await Promise.all(Array.from({ length: concurrency }, (_, index) => sender(index)));
const result = {
  room_id: room.id,
  title: roomTitle,
  total,
  sent,
  failed,
  elapsed_ms: Date.now() - started,
  finished_at: new Date().toISOString(),
};
writeFileSync(`${OUT}/history.json`, `${JSON.stringify(result, null, 2)}\n`, { mode: 0o600 });
console.log(JSON.stringify(result));
