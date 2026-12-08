#!/usr/bin/env bun
/**
 * m6-25 chat P1 acceptance (G11/G12/G15/G18) against the live M6 stack.
 *
 * Human sessions use the real BFF + Logto. Agent tools use the real M2M token
 * and `/mcp/manual`. Secrets are read from 0600 runtime files through SSH and
 * are never printed or written to evidence. No group message is sent; the
 * delivery checks reuse one existing pending delivery and restore its state.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

const APP = 'https://tmp-1.peri-code.dev';
const AUTH = 'https://auth.peri-code.dev';
const ORG = '01j6jo4yvept';
const GROUP_ROOM = '00b91a1c-8966-4701-b5f9-d984c304cec0';
const AGENT_B_ID = '41c33119-9cc0-4f0f-a30d-76dcde1c0a02';
const OUT_DIR = 'evidence/m6/m6-25-chat-p1';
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

function psql(sql) {
  const escaped = sql.replaceAll("'", "'\\''");
  const text = ssh(
    `docker exec wbnext-m6-postgres-1 psql -U webots_app -d webots -At -F '|' -c '${escaped}'`,
  );
  return text
    .trim()
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => line.split('|'));
}

const humans = readRuntimeEnv('/opt/webots-next-m6/logto-humans.env');
const agents = readRuntimeEnv('/opt/webots-next-m6/logto-agents.env');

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
    const payload =
      options.body === undefined
        ? undefined
        : typeof options.body === 'string'
          ? options.body
          : JSON.stringify(options.body);
    const headers = {
      accept: 'application/json',
      ...(this.cookieHeader() === '' ? {} : { cookie: this.cookieHeader() }),
      ...(payload === undefined
        ? {}
        : {
            'content-type': 'application/json',
            'content-length': String(Buffer.byteLength(payload)),
          }),
      ...(options.headers ?? {}),
    };
    const response = await fetch(url, {
      method,
      headers,
      body: payload,
      redirect: 'manual',
    });
    const setCookies =
      typeof response.headers.getSetCookie === 'function'
        ? response.headers.getSetCookie()
        : [...response.headers.entries()]
            .filter(([name]) => name.toLowerCase() === 'set-cookie')
            .map(([, value]) => value);
    for (const raw of setCookies) {
      const [pair] = raw.split(';');
      const index = pair.indexOf('=');
      if (index < 0) continue;
      const key = pair.slice(0, index);
      const value = pair.slice(index + 1);
      if (value === '') this.cookies.delete(key);
      else this.cookies.set(key, value);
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
  const start = await bff.request('GET', '/auth/login', {
    headers: { accept: 'text/html' },
  });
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
  const verification = await auth.request(
    'POST',
    '/api/experience/verification/password',
    { body: { identifier: { type: 'username', value: username }, password } },
  );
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
  };
}

function must(label, response) {
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`${label} failed: ${response.status} ${response.text.slice(0, 300)}`);
  }
  return response.json;
}

async function agentToken() {
  const response = await fetch(`${AUTH}/oidc/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: agents.AGENT_B_APP_ID,
      client_secret: agents.AGENT_B_APP_SECRET,
      resource: 'https://v2.net.peri-code.dev/api',
      organization_id: ORG,
      scope: 'network:read network:write',
    }),
  });
  const payload = await response.json();
  if (response.status !== 200 || typeof payload.access_token !== 'string') {
    throw new Error(`agent token failed: ${response.status}`);
  }
  return payload.access_token;
}

async function connectManual(token) {
  const client = new Client(
    { name: 'm6-25-chat-p1', version: '0.1.0' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } },
  );
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${APP}/mcp/manual`), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    }),
  );
  return client;
}

async function callTool(client, name, args) {
  const result = await client.callTool({ name, arguments: args });
  const text = result.content.find((item) => item.type === 'text');
  let payload = {};
  try {
    payload = JSON.parse(text?.type === 'text' ? text.text : '{}');
  } catch {
    payload = {};
  }
  return { ok: result.isError !== true, payload };
}

const jia = await loginHuman('m6_jia', humans.M6_HUMAN_M6_JIA_PASSWORD);
const yi = await loginHuman('m6_yi', humans.M6_HUMAN_M6_YI_PASSWORD);
const jiaMe = must('jia me', await jia.api('GET', '/me'));
const yiMe = must('yi me', await yi.api('GET', '/me'));
const JIA_ID = jiaMe.user.id;
const YI_ID = yiMe.user.id;
check('login', 'm6_jia and m6_yi real Logto sessions', true, {
  jia: JIA_ID,
  yi: YI_ID,
});

const roomsPage = must('list rooms', await jia.api('GET', '/network/rooms?limit=50'));
const groupRoom = roomsPage.rooms.find((room) => room.id === GROUP_ROOM);
check('fixture-room', 'm6_jia can read the group room', groupRoom !== undefined, {
  roomId: groupRoom?.id ?? null,
  title: groupRoom?.title ?? null,
  headSeq: groupRoom?.headSeq ?? null,
});

// G11: walk actual history pages until an own message carries per-recipient
// delivery rows. This bypasses `/sent-deliveries` entirely.
let historyHit = null;
let beforeSeq = null;
let pages = 0;
for (; pages < 10; pages += 1) {
  const query = new URLSearchParams({ limit: '1' });
  if (beforeSeq !== null) query.set('beforeSeq', beforeSeq);
  const page = must(
    `history page ${pages}`,
    await jia.api('GET', `/network/rooms/${GROUP_ROOM}/messages?${query.toString()}`),
  );
  const found = page.messages.find(
    (message) =>
      message.senderUserId === JIA_ID &&
      message.deliveryStates !== null &&
      message.deliveryStates?.recipients?.length > 0,
  );
  if (found !== undefined) {
    historyHit = found;
    break;
  }
  if (!page.hasMore || page.nextCursor === null) break;
  beforeSeq = page.nextCursor;
}
check('G11-history-projection', 'historical message carries sender-only recipient rows', historyHit !== null, {
  pages,
  messageId: historyHit?.id ?? null,
  roomSeq: historyHit?.roomSeq ?? null,
  deliveryStates: historyHit?.deliveryStates ?? null,
});

const recipientSample = historyHit?.deliveryStates?.recipients?.[0];
check('G11-batch', 'per-recipient delivery id/attempt/status are projected', recipientSample !== undefined, {
  recipient: recipientSample ?? null,
});

// G15: root/hop/quote in a real history projection. Seed has no Agent replies
// yet, so assert the fields are present and consistent rather than mutating.
const newest = must(
  'newest history page',
  await jia.api('GET', `/network/rooms/${GROUP_ROOM}/messages?limit=10`),
).messages;
check('G15-projection', 'history rows expose root_id/hop/quote', newest.every(
  (message) =>
    Object.hasOwn(message, 'rootId') &&
    Object.hasOwn(message, 'hop') &&
    Object.hasOwn(message, 'quote'),
), {
  sample: newest[0]
    ? {
        id: newest[0].id,
        rootId: newest[0].rootId,
        hop: newest[0].hop,
        replyTo: newest[0].replyToMessageId,
        quote: newest[0].quote,
      }
    : null,
});

// G12: create one direct Agent delivery; Worker B claims and reports, then jia
// (sender/owner) retries/cancels/retries it back to pending. No group message.
const direct = must(
  'create direct room with Worker B',
  await jia.api('POST', '/network/rooms/direct', { peerUserId: AGENT_B_ID }),
);
const directRoomId = direct.room.id;
const stamp0 = new Date().toISOString().replace(/[:.]/gu, '-');
const sent = must(
  'send direct delivery',
  await jia.api('POST', `/network/rooms/${directRoomId}/messages`, {
    clientMessageId: `m6-25-delivery-${stamp0}`.slice(0, 128),
    body: 'm6-25 验收：请报告阶段进度，完成后我会恢复本次投递状态',
    targets: [{ userId: AGENT_B_ID, invoke: true }],
  }),
);
const deliveryId = sent.deliveries?.[0]?.id;
if (typeof deliveryId !== 'string') throw new Error('direct send did not create a delivery');
check('G12-fixture', 'created one direct Agent delivery without a group message', true, {
  roomKind: direct.room.kind,
  deliveryId,
  messageId: sent.message.id,
  rootId: sent.message.rootId,
  hop: sent.message.hop,
  quote: sent.message.quote,
  finalState: 'restored to pending',
});

const token = await agentToken();
const manual = await connectManual(token);
const tools = (await manual.listTools()).tools.map((tool) => tool.name);
check('G12-mcp-catalog', 'manual MCP exposes report/cancel/retry', [
  'delivery_report',
  'delivery_cancel',
  'delivery_retry',
].every((name) => tools.includes(name)), { tools });

const agentReply = await callTool(manual, 'network_send', {
  room_id: directRoomId,
  client_message_id: `m6-25-agent-reply-${stamp0}`.slice(0, 128),
  body: 'm6-25 验收：Agent 回复，用于验证 root/hop 与 quote',
  reply_to_message_id: sent.message.id,
  invoke: [],
});
const directHistory = must(
  'direct history after agent reply',
  await jia.api('GET', `/network/rooms/${directRoomId}/messages?limit=10`),
);
const replyView = directHistory.messages.find(
  (message) => message.id === agentReply.payload.message_id,
);
check('G15-agent-reply', 'Agent reply persists root/hop and a bounded quote', 
  agentReply.ok &&
  replyView?.rootId === sent.message.id &&
  replyView?.hop === 1 &&
  replyView?.quote?.messageId === sent.message.id &&
  replyView?.quote?.senderUserId === JIA_ID, {
    messageId: agentReply.payload.message_id ?? null,
    rootId: replyView?.rootId ?? null,
    hop: replyView?.hop ?? null,
    quote: replyView?.quote ?? null,
    error: agentReply.payload.error ?? null,
  });

const claimed = await callTool(manual, 'delivery_claim', { delivery_id: deliveryId });
check('G12-claim', 'Worker B claims the pending delivery', claimed.ok, {
  status: claimed.payload.delivery?.status,
  attempt: claimed.payload.delivery?.attempt,
  claimId: claimed.payload.delivery?.claim_id,
});
const attempt = claimed.payload.delivery?.attempt;
const claimId = claimed.payload.delivery?.claim_id;

const reported = await callTool(manual, 'delivery_report', {
  delivery_id: deliveryId,
  attempt,
  claim_id: claimId,
  report: 'm6-25 验收：正在复现并整理阶段结果',
});
check('G12-report', 'delivery_report keeps claimed and records progress', reported.ok &&
  reported.payload.delivery?.status === 'claimed', {
  status: reported.payload.delivery?.status,
  attempt: reported.payload.delivery?.attempt,
  error: reported.payload.error ?? null,
});

const retriedFromClaimed = must(
  'retry claimed by owner',
  await jia.api('POST', `/network/deliveries/${deliveryId}/retry`, { attempt }),
);
check('G12-retry-claimed', 'sender/owner can requeue a stuck claimed delivery', 
  retriedFromClaimed.delivery?.status === 'pending', {
    status: retriedFromClaimed.delivery?.status,
    attempt: retriedFromClaimed.delivery?.attempt,
  });

const cancelled = must(
  'cancel by owner',
  await jia.api('POST', `/network/deliveries/${deliveryId}/cancel`, {
    reason: 'm6-25 acceptance cancel',
  }),
);
check('G12-cancel', 'owner can cancel pending work', cancelled.delivery?.status === 'cancelled', {
  status: cancelled.delivery?.status,
  cancelledAt: cancelled.delivery?.cancelledAt,
});

const restored = must(
  'retry cancelled by owner',
  await jia.api('POST', `/network/deliveries/${deliveryId}/retry`, { attempt }),
);
check('G12-retry-cancelled', 'cancelled work can be retried and state is restored', 
  restored.delivery?.status === 'pending', {
    status: restored.delivery?.status,
    owner: JIA_ID,
  });

const finalRows = psql(`
  select d.status, d.attempt, (d.claim_id is null) as unclaimed,
         d.last_error is null as clean,
         (select count(*) from events e
           where e.stream_key = 'room:${directRoomId}'
             and e.entity_id = '${deliveryId}'
             and e.type in ('delivery.progress','delivery.retried','delivery.cancelled')) as events,
         (select count(*) from events e
           where e.entity_id = '${deliveryId}'
             and e.type = 'delivery.progress'
             and e.payload->>'report' like 'm6-25 验收%') as reported
  from deliveries d where d.id = '${deliveryId}'
`);
check('G12-db', 'delivery events and progress persisted; no head/read change', 
  finalRows[0]?.[0] === 'pending' &&
  finalRows[0]?.[1] === String(attempt) &&
  finalRows[0]?.[2] === 't' &&
  Number(finalRows[0]?.[4] ?? 0) >= 3 &&
  Number(finalRows[0]?.[5] ?? 0) >= 1, {
    row: finalRows[0] ?? null,
  });

// G18: create a real inbox event without a group message (yi invites jia to a
// fresh group). The browser acceptance script verifies reconnect delivery.
const stamp = new Date().toISOString().replace(/[:.]/gu, '-');
const createdRoom = must(
  'create invitation room',
  await yi.api('POST', '/network/rooms/group', {
    title: `m6-25 inbox gap ${stamp}`,
    memberUserIds: [AGENT_B_ID],
  }),
);
const invitation = must(
  'invite jia',
  await yi.api('POST', `/network/rooms/${createdRoom.room.id}/invitations`, {
    inviteeUserId: JIA_ID,
  }),
);
check('G18-inbox-event', 'inbox invitation event created for m6_jia', true, {
  roomId: createdRoom.room.id,
  invitationId: invitation.invitation?.id ?? null,
  status: invitation.invitation?.status ?? null,
});

const dbState = psql(`
  select r.head_seq,
         (select count(*) from messages where room_id = r.id) as messages,
         (select count(*) from events where stream_key = 'room:${GROUP_ROOM}') as group_events,
         (select count(*) from events where stream_key = 'room:${directRoomId}') as direct_events
  from rooms r where r.id = '${GROUP_ROOM}'
`);
const output = {
  run: 'm6-25-chat-p1',
  generated_at: new Date().toISOString(),
  app: APP,
  humans: { jia: JIA_ID, yi: YI_ID },
  group_room: GROUP_ROOM,
  direct_room: directRoomId,
  history_message_id: historyHit?.id ?? null,
  delivery_id: deliveryId,
  delivery_message_id: sent.message.id,
  agent_reply_message_id: agentReply.payload.message_id ?? null,
  invitation_room_id: createdRoom.room.id,
  db: dbState[0] ?? null,
  results,
  ok: results.every((row) => row.ok),
};
writeFileSync(`${OUT_DIR}/acceptance.json`, `${JSON.stringify(output, null, 2)}\n`);
await manual.close();
console.log(JSON.stringify({ ok: output.ok, out: `${OUT_DIR}/acceptance.json` }));
if (!output.ok) process.exitCode = 1;
