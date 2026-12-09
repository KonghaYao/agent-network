#!/usr/bin/env bun
/**
 * m6-30 acceptance against the live M6 stack.
 *
 * Verifies:
 * - G26 (attachment orphan cleanup): an unclaimed composer upload is removed
 *   after the TTL; a version claimed by a committed message is retained.
 * - G32 (send reconciliation): send-status, idempotent resend after a stale
 *   generation failure, and exactly one committed message per clientMessageId.
 *
 * All messages are sent in the direct room between m6_jia and m6_yi. No group
 * message is sent. Secrets are read from the target host through SSH and never
 * printed or written to evidence.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';

const APP = 'https://tmp-1.peri-code.dev';
const AUTH = 'https://auth.peri-code.dev';
const ORG = '01j6jo4yvept';
const OUT_DIR = 'evidence/m6/m6-30-attachment-outbox';
mkdirSync(OUT_DIR, { recursive: true, mode: 0o700 });

const results = [];
function check(id, name, ok, detail = {}) {
  const row = { id, name, ok: Boolean(ok), detail };
  results.push(row);
  console.log(JSON.stringify(row));
  return row;
}

function ssh(command) {
  return execFileSync('ssh', ['webots', command], { encoding: 'utf8' });
}

function readRuntimeEnv(path) {
  const text = ssh(`cat ${path}`);
  const values = {};
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#') || !trimmed.includes('=')) continue;
    const index = trimmed.indexOf('=');
    values[trimmed.slice(0, index).trim()] = trimmed.slice(index + 1).trim();
  }
  return values;
}

function psql(sql, database = 'webots', user = 'webots_app') {
  const escaped = sql.replaceAll("'", "'\\''");
  const text = ssh(
    `docker exec wbnext-m6-postgres-1 psql -U ${user} -d ${database} -At -F '|' -c '${escaped}'`,
  );
  return text
    .trim()
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => line.split('|'));
}

function acdDeletedAt(spaceId, fileId) {
  const rows = psql(
    `select coalesce(deleted_at::text, '') from acd.files where space_id='${spaceId}' and entry_id='${fileId}'`,
    'acd',
    'acd',
  );
  return rows[0]?.[0] ?? '';
}

const humans = readRuntimeEnv('/opt/webots-next-m6/logto-humans.env');

class Session {
  constructor(origin) {
    this.origin = origin;
    this.cookies = new Map();
  }

  cookieHeader() {
    return [...this.cookies].map(([key, value]) => `${key}=${value}`).join('; ');
  }

  async request(method, target, options = {}) {
    const url = new URL(target, `${this.origin}/`);
    const isForm = options.body instanceof FormData;
    const payload =
      options.body === undefined || isForm
        ? options.body
        : typeof options.body === 'string'
          ? options.body
          : JSON.stringify(options.body);
    const headers = {
      accept: 'application/json',
      ...(this.cookieHeader() === '' ? {} : { cookie: this.cookieHeader() }),
      ...(payload === undefined || isForm ? {} : { 'content-type': 'application/json' }),
      ...(options.headers ?? {}),
    };
    const response = await fetch(url, { method, headers, body: payload, redirect: 'manual' });
    for (const [raw, value] of response.headers) {
      if (raw.toLowerCase() !== 'set-cookie') continue;
      const [pair] = value.split(';');
      const index = pair.indexOf('=');
      if (index < 0) continue;
      const key = pair.slice(0, index);
      const cookieValue = pair.slice(index + 1);
      if (cookieValue === '') this.cookies.delete(key);
      else this.cookies.set(key, cookieValue);
    }
    const text = await response.text();
    let json = null;
    try {
      json = text.length === 0 ? null : JSON.parse(text);
    } catch {
      json = null;
    }
    return { status: response.status, headers: response.headers, text, json };
  }
}

async function loginHuman(username, password) {
  const bff = new Session(APP);
  const start = await bff.request('GET', '/auth/login', { headers: { accept: 'text/html' } });
  if (start.status !== 302) throw new Error(`login start failed: ${start.status}`);
  let next = new URL(start.headers.get('location'), `${APP}/`);

  const auth = new Session(AUTH);
  const authorize = await auth.request('GET', next, { headers: { accept: 'text/html' } });
  if (authorize.status !== 302 && authorize.status !== 303) {
    throw new Error(`authorize failed: ${authorize.status}`);
  }
  next = new URL(authorize.headers.get('location'), `${AUTH}/`);

  const init = await auth.request('PUT', '/api/experience', {
    body: { interactionEvent: 'SignIn' },
  });
  if (init.status !== 204) throw new Error(`sign-in init failed: ${init.status}`);
  const verification = await auth.request('POST', '/api/experience/verification/password', {
    body: { identifier: { type: 'username', value: username }, password },
  });
  if (verification.status !== 200 || typeof verification.json?.verificationId !== 'string') {
    throw new Error(`password verification failed: ${verification.status}`);
  }
  const identification = await auth.request('POST', '/api/experience/identification', {
    body: { verificationId: verification.json.verificationId },
  });
  if (identification.status !== 204 && identification.status !== 201) {
    throw new Error(`identification failed: ${identification.status}`);
  }
  const submit = await auth.request('POST', '/api/experience/submit', { body: {} });
  if (submit.status !== 200 || typeof submit.json?.redirectTo !== 'string') {
    throw new Error(`interaction submit failed: ${submit.status}`);
  }
  next = new URL(submit.json.redirectTo, `${APP}/`);

  for (let step = 0; step < 8; step += 1) {
    if (next.origin === new URL(APP).origin && next.pathname === '/auth/callback') {
      const callback = await bff.request('GET', next, { headers: { accept: 'text/html' } });
      if (callback.status !== 302) throw new Error(`callback failed: ${callback.status}`);
      break;
    }
    if (next.pathname === '/consent') {
      const consent = await auth.request('POST', '/api/interaction/consent', {
        body: { organizationIds: [ORG] },
      });
      if (consent.status !== 200 || typeof consent.json?.redirectTo !== 'string') {
        throw new Error(`consent failed: ${consent.status}`);
      }
      next = new URL(consent.json.redirectTo, `${APP}/`);
      continue;
    }
    if (next.pathname.startsWith('/oidc/auth/')) {
      const follow = await auth.request('GET', next, { headers: { accept: 'text/html' } });
      const location = follow.headers.get('location');
      if (location === null) throw new Error(`interaction redirect missing: ${follow.status}`);
      next = new URL(location, `${AUTH}/`);
      continue;
    }
    throw new Error(`unexpected login redirect: ${next.pathname}`);
  }
  if (!bff.cookies.has('webots_session')) throw new Error('BFF session cookie missing');

  return {
    async api(method, path, body) {
      const csrf = bff.cookies.get('webots_csrf');
      return bff.request(method, `${APP}/api${path}`, {
        ...(body === undefined ? {} : { body }),
        headers: {
          ...(csrf === undefined ? {} : { 'x-csrf-token': decodeURIComponent(csrf) }),
        },
      });
    },
    async upload(path, form) {
      const csrf = bff.cookies.get('webots_csrf');
      return bff.request('POST', `${APP}/api${path}`, {
        body: form,
        headers: {
          ...(csrf === undefined ? {} : { 'x-csrf-token': decodeURIComponent(csrf) }),
        },
      });
    },
  };
}

function must(label, response, expected = 200) {
  if (response.status !== expected) {
    throw new Error(`${label} failed: ${response.status} ${response.text.slice(0, 300)}`);
  }
  return response.json;
}

const marker = `m6-30 ${new Date().toISOString()}`;
const jia = await loginHuman('m6_jia', humans.M6_HUMAN_M6_JIA_PASSWORD);
const yi = await loginHuman('m6_yi', humans.M6_HUMAN_M6_YI_PASSWORD);

const jiaMe = must('jia me', await jia.api('GET', '/me'));
const yiMe = must('yi me', await yi.api('GET', '/me'));
const jiaId = jiaMe.user.id;
const yiId = yiMe.user.id;
check('login', 'm6_jia and m6_yi real Logto sessions', Boolean(jiaId && yiId), {
  jia: jiaId,
  yi: yiId,
});

const rooms = psql(
  `select r.id, fs.acd_space_id from webots.rooms r
   join webots.room_memberships a on a.room_id=r.id and a.user_id='${jiaId}' and a.left_at is null
   join webots.room_memberships b on b.room_id=r.id and b.user_id='${yiId}' and b.left_at is null
   join webots.file_spaces fs on fs.room_id=r.id and fs.purpose='room' and fs.status='ready'
   where r.kind='direct'
   order by r.created_at desc limit 1`,
);
const roomId = rooms[0]?.[0];
const acdSpaceId = rooms[0]?.[1];
if (roomId === undefined || acdSpaceId === undefined) {
  throw new Error('no ready direct room between m6_jia and m6_yi');
}
check('direct-room', 'use the direct room (no group message)', true, { roomId, acdSpaceId });

// ---------------------------------------------------------------------------
// G32: send status, failed attempt, idempotent retry.
// ---------------------------------------------------------------------------

const unknownClientId = `m6-30-unknown-${crypto.randomUUID()}`;
const unknown = must(
  'send status unknown',
  await jia.api(
    'GET',
    `/network/rooms/${roomId}/messages/send-status?clientMessageId=${encodeURIComponent(unknownClientId)}`,
  ),
);
check('send-status-unknown', 'unknown clientMessageId is not_found', unknown.status === 'not_found', unknown);

const retryClientId = `m6-30-retry-${crypto.randomUUID()}`;
const retryRequestId = `m6-30-req-${crypto.randomUUID()}`;
const retryBody = `${marker} 失败后重试`;
const stale = await jia.api('POST', `/network/rooms/${roomId}/messages`, {
  requestId: retryRequestId,
  clientMessageId: retryClientId,
  senderMembershipGeneration: '999',
  body: retryBody,
});
check(
  'stale-send-fails',
  'a stale membership generation is visible as a failure',
  stale.status === 409 && stale.json?.error?.code === 'MEMBERSHIP_GENERATION_STALE',
  { status: stale.status, code: stale.json?.error?.code },
);
const beforeRetry = must(
  'status before retry',
  await jia.api(
    'GET',
    `/network/rooms/${roomId}/messages/send-status?clientMessageId=${encodeURIComponent(retryClientId)}`,
  ),
);
check('status-before-retry', 'failed attempt did not commit', beforeRetry.status === 'not_found', beforeRetry);

const retried = must(
  'retry send',
  await jia.api('POST', `/network/rooms/${roomId}/messages`, {
    requestId: retryRequestId,
    clientMessageId: retryClientId,
    body: retryBody,
  }),
);
const replayed = must(
  'resend same ids',
  await jia.api('POST', `/network/rooms/${roomId}/messages`, {
    requestId: retryRequestId,
    clientMessageId: retryClientId,
    body: retryBody,
  }),
);
const statusAfter = must(
  'status after send',
  await jia.api(
    'GET',
    `/network/rooms/${roomId}/messages/send-status?clientMessageId=${encodeURIComponent(retryClientId)}`,
  ),
);
const retryCount = Number(
  psql(
    `select count(*) from webots.messages where client_message_id='${retryClientId}' and sender_user_id='${jiaId}'`,
  )[0]?.[0] ?? -1,
);
check(
  'send-idempotent',
  'retry and replay return the same message exactly once',
  replayed.replayed === true &&
    replayed.message.id === retried.message.id &&
    statusAfter.status === 'sent' &&
    statusAfter.result.message.id === retried.message.id &&
    retryCount === 1,
  {
    messageId: retried.message.id,
    replayed: replayed.replayed,
    status: statusAfter.status,
    dbCount: retryCount,
  },
);

// ---------------------------------------------------------------------------
// G26: orphan upload cleanup, claimed upload retention.
// ---------------------------------------------------------------------------

async function upload(name, text) {
  const requestId = `m6-30-upload-${crypto.randomUUID()}`;
  const form = new FormData();
  form.append('file', new Blob([text], { type: 'text/plain' }), name);
  form.append('request_id', requestId);
  const body = must('upload', await jia.upload(`/network/rooms/${roomId}/attachments`, form), 201);
  return { requestId, attachment: body.attachment };
}

function ledger(requestId) {
  const rows = psql(
    `select au.status, au.acd_file_id, au.acd_version_id, fs.acd_space_id, au.message_id
     from webots.attachment_uploads au
     join webots.file_spaces fs on fs.id=au.space_id
     where au.request_id='${requestId}' limit 1`,
  );
  if (rows[0] === undefined) return null;
  return {
    status: rows[0][0],
    fileId: rows[0][1],
    versionId: rows[0][2],
    acdSpaceId: rows[0][3],
    messageId: rows[0][4] || null,
  };
}

function runSweep() {
  const text = ssh(
    'docker exec wbnext-m6-app-1 bun apps/server/src/cli/sweep-attachment-orphans.ts --limit=20',
  );
  const line = text
    .split('\n')
    .map((item) => item.trim())
    .find((item) => item.startsWith('{'));
  if (line === undefined) throw new Error(`sweep produced no JSON: ${text.slice(0, 300)}`);
  return JSON.parse(line);
}

const orphan = await upload('m6-30-orphan.txt', 'orphan uploaded but never sent');
const orphanBefore = ledger(orphan.requestId);
check(
  'orphan-uploaded',
  'upload is recorded as an unclaimed version',
  orphanBefore?.status === 'uploaded' && orphanBefore.fileId === orphan.attachment.fileId,
  orphanBefore,
);
const orphanLive = acdDeletedAt(orphanBefore.acdSpaceId, orphanBefore.fileId);
check('orphan-live', 'ACD version is live before the sweep', orphanLive === '', { deletedAt: orphanLive });

psql(
  `update webots.attachment_uploads set created_at = now() - interval '25 hours' where request_id='${orphan.requestId}'`,
);
const firstSweep = runSweep();
const orphanAfter = ledger(orphan.requestId);
const orphanDeleted = acdDeletedAt(orphanBefore.acdSpaceId, orphanBefore.fileId);
check(
  'orphan-cleaned',
  'TTL sweep soft-deletes an unreferenced version',
  orphanAfter?.status === 'deleted' && orphanDeleted !== '',
  { sweep: firstSweep, ledger: orphanAfter, acdDeletedAt: orphanDeleted },
);

const secondSweep = runSweep();
const orphanStill = ledger(orphan.requestId);
check(
  'orphan-idempotent',
  'a repeated sweep does not delete again',
  orphanStill?.status === 'deleted' && secondSweep.deleted === 0,
  { sweep: secondSweep, ledger: orphanStill },
);

const kept = await upload('m6-30-kept.txt', 'kept by a committed message');
const keptMessage = must(
  'send attachment',
  await jia.api('POST', `/network/rooms/${roomId}/messages`, {
    requestId: `m6-30-req-${crypto.randomUUID()}`,
    clientMessageId: `m6-30-keep-${crypto.randomUUID()}`,
    body: `${marker} 引用附件保留`,
    attachments: [{ fileId: kept.attachment.fileId, versionId: kept.attachment.versionId }],
  }),
);
const keptBefore = ledger(kept.requestId);
psql(
  `update webots.attachment_uploads set created_at = now() - interval '25 hours' where request_id='${kept.requestId}'`,
);
const keptSweep = runSweep();
const keptAfter = ledger(kept.requestId);
const keptDeleted = acdDeletedAt(keptBefore.acdSpaceId, keptBefore.fileId);
check(
  'referenced-kept',
  'a message-claimed version survives the sweep',
  keptBefore.status === 'claimed' &&
    keptAfter.status === 'claimed' &&
    keptAfter.messageId === keptMessage.message.id &&
    keptDeleted === '',
  { sweep: keptSweep, ledger: keptAfter, acdDeletedAt: keptDeleted },
);

const evidence = {
  generatedAt: new Date().toISOString(),
  roomId,
  acdSpaceId,
  marker,
  directMessages: [retried.message.id, keptMessage.message.id],
  sendStatus: {
    retryClientId,
    retryRequestId,
    messageId: retried.message.id,
    replayed: replayed.replayed,
    dbCount: retryCount,
  },
  orphan: {
    requestId: orphan.requestId,
    fileId: orphanBefore.fileId,
    versionId: orphanBefore.versionId,
    firstSweep,
    secondSweep,
    ledger: orphanAfter,
    acdDeletedAt: orphanDeleted,
  },
  kept: {
    requestId: kept.requestId,
    fileId: keptBefore.fileId,
    versionId: keptBefore.versionId,
    messageId: keptMessage.message.id,
    sweep: keptSweep,
    ledger: keptAfter,
    acdDeletedAt: keptDeleted,
  },
  results,
};
writeFileSync(`${OUT_DIR}/acceptance.json`, JSON.stringify(evidence, null, 2));
console.log(JSON.stringify({ ok: results.every((row) => row.ok), results }, null, 2));
process.exit(results.every((row) => row.ok) ? 0 : 1);
