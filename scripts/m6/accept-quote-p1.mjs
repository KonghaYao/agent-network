#!/usr/bin/env bun
/**
 * m6-31 quote/reply P0+P1 acceptance against the live M6 stack.
 *
 * Covers Q-01 (from_join stream/pin quote boundary), Q-03 (recalled parent
 * quote), Q-05 (Agent claim attachment + atomic final_body). Messages used for
 * Q-01/Q-03/Q-05 live in a dedicated temporary acceptance group and a direct
 * room between the test accounts; no existing project/human group is used.
 * Q-02 (deleted auto-@ no longer dispatches) is covered by the web component
 * test; the UI path is exercised by accept-quote-p1-ui.py.
 *
 * Secrets are read from 0600 runtime files through SSH and never printed.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

const APP = 'https://tmp-1.peri-code.dev';
const AUTH = 'https://auth.peri-code.dev';
const ORG = '01j6jo4yvept';
const AGENT_B_ID = '41c33119-9cc0-4f0f-a30d-76dcde1c0a02';
const OUT_DIR = 'evidence/m6/m6-31-quote-p1';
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
    const response = await fetch(url, { method, headers, body: payload, redirect: 'manual' });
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
    bff,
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

function must(label, response, expected = 200) {
  if (response.status !== expected) {
    throw new Error(`${label} failed: ${response.status} ${response.text.slice(0, 300)}`);
  }
  return response.json;
}

function errorCode(response) {
  return response.json?.error?.code ?? null;
}

async function agentToken(env, appIdKey, secretKey) {
  const response = await fetch(`${AUTH}/oidc/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: env[appIdKey],
      client_secret: env[secretKey],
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
    { name: 'm6-31-quote-p1', version: '0.1.0' },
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

async function readRoomStream(session, roomId, afterSeq, predicate, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const response = await fetch(
    `${APP}/api/network/streams/web/rooms/${roomId}?afterSeq=${encodeURIComponent(afterSeq)}`,
    {
      headers: {
        accept: 'text/event-stream',
        cookie: session.bff.cookieHeader(),
      },
      signal: controller.signal,
    },
  );
  if (response.status !== 200) {
    clearTimeout(timer);
    throw new Error(`room stream failed: ${response.status}`);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const frames = [];
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let split = buffer.indexOf('\n\n');
      while (split >= 0) {
        const raw = buffer.slice(0, split);
        buffer = buffer.slice(split + 2);
        split = buffer.indexOf('\n\n');
        if (raw.trim() === '' || raw.startsWith(':')) continue;
        let event = 'message';
        const data = [];
        for (const line of raw.split('\n')) {
          if (line.startsWith('event:')) event = line.slice(6).trim();
          else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
        }
        const frame = { event, data: data.join('\n') };
        frames.push(frame);
        if (predicate(frame)) return frames;
      }
    }
  } catch (error) {
    if (error?.name !== 'AbortError') throw error;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
  return frames;
}

const stamp = Date.now();
const jia = await loginHuman('m6_jia', humans.M6_HUMAN_M6_JIA_PASSWORD);
const yi = await loginHuman('m6_yi', humans.M6_HUMAN_M6_YI_PASSWORD);
const jiaMe = must('jia me', await jia.api('GET', '/me'));
const yiMe = must('yi me', await yi.api('GET', '/me'));
const JIA_ID = jiaMe.user.id;
const YI_ID = yiMe.user.id;
check('login', 'm6_jia and m6_yi real Logto sessions', Boolean(JIA_ID && YI_ID), {
  jia: JIA_ID,
  yi: YI_ID,
});

const agentNameRow = psql(
  `select id from webots.users where kind='agent' and status='active' and display_name='${agents.AGENT_B_NAME.replaceAll("'", "''")}' limit 1`,
);
const AGENT_B_USER_ID = agentNameRow[0]?.[0] ?? AGENT_B_ID;
check('agent', 'resolve Agent B identity', Boolean(AGENT_B_USER_ID), {
  agentUserId: AGENT_B_USER_ID,
});

// ---------------------------------------------------------------------------
// Q-05: Agent claim attachment and atomic final_body in a direct room.
// ---------------------------------------------------------------------------
let agentDirect = await jia.api('POST', '/network/rooms/direct', { peerUserId: AGENT_B_USER_ID });
const directRoomId = must('agent direct room', agentDirect).room.id;
const q5Source = must(
  'q5 source',
  await jia.api('POST', `/network/rooms/${directRoomId}/messages`, {
    clientMessageId: `m6-31-q5-source-${stamp}`.slice(0, 128),
    body: `m6-31 Q-05 验收：请回复并写入最终正文 ${stamp}`,
    targets: [{ userId: AGENT_B_USER_ID, invoke: true }],
  }),
);
const q5DeliveryId = q5Source.deliveries?.[0]?.id;
check('Q-05-fixture', 'direct delivery created without a group message', Boolean(q5DeliveryId), {
  roomId: directRoomId,
  messageId: q5Source.message.id,
  deliveryId: q5DeliveryId ?? null,
});

const token = await agentToken(agents, 'AGENT_B_APP_ID', 'AGENT_B_APP_SECRET');
const manual = await connectManual(token);
const claimed = await callTool(manual, 'delivery_claim', { delivery_id: q5DeliveryId });
check('Q-05-claim', 'Agent B claims the delivery', claimed.ok, {
  status: claimed.payload.delivery?.status,
  attempt: claimed.payload.delivery?.attempt,
  claimId: claimed.payload.delivery?.claim_id,
});
const attempt = claimed.payload.delivery?.attempt;
const claimId = claimed.payload.delivery?.claim_id;

const q5ReplyText = `m6-31 Q-05 验收：已接手并回复 ${stamp}`;
const q5Reply = await callTool(manual, 'network_send', {
  room_id: directRoomId,
  client_message_id: `m6-31-q5-reply-${stamp}`.slice(0, 128),
  body: q5ReplyText,
  claim: { delivery_id: q5DeliveryId, attempt, claim_id: claimId },
  invoke: [],
});
check('Q-05-claim-attach', 'network_send claim attaches the source message and root/hop', q5Reply.ok, {
  messageId: q5Reply.payload.message_id ?? null,
  error: q5Reply.payload.error ?? null,
});
const q5History = must(
  'q5 history',
  await jia.api('GET', `/network/rooms/${directRoomId}/messages?limit=20`),
);
const q5View = q5History.messages.find(
  (message) => message.id === q5Reply.payload.message_id,
);
check(
  'Q-05-root-hop',
  'claim reply quotes the source message and continues root/hop',
  q5View?.replyToMessageId === q5Source.message.id &&
    q5View?.rootId === q5Source.message.id &&
    q5View?.hop === 1,
  {
    replyToMessageId: q5View?.replyToMessageId ?? null,
    rootId: q5View?.rootId ?? null,
    hop: q5View?.hop ?? null,
    quote: q5View?.quote ?? null,
  },
);

const finalText = `m6-31 Q-05 最终回复 ${stamp}`;
const finished = await callTool(manual, 'delivery_finish', {
  delivery_id: q5DeliveryId,
  attempt,
  claim_id: claimId,
  status: 'completed',
  final_body: finalText,
  client_message_id: `m6-31-q5-final-${stamp}`.slice(0, 128),
});
check('Q-05-final-body', 'delivery_finish writes the final reply atomically', finished.ok, {
  status: finished.payload.delivery?.status,
  error: finished.payload.error ?? null,
});
const q5After = must(
  'q5 after finish',
  await jia.api('GET', `/network/rooms/${directRoomId}/messages?limit=20`),
);
const finalView = q5After.messages.find((message) => message.body === finalText);
const q5DeliveryCount = psql(
  `select count(*)::int from webots.deliveries where room_id='${directRoomId}' and source_message_id='${q5Source.message.id}'`,
);
check(
  'Q-05-final-shape',
  'final reply continues root/hop and dispatches nothing',
  finalView?.replyToMessageId === q5Source.message.id &&
    finalView?.rootId === q5Source.message.id &&
    finalView?.hop === 1 &&
    q5DeliveryCount[0]?.[0] === '1',
  {
    messageId: finalView?.id ?? null,
    replyToMessageId: finalView?.replyToMessageId ?? null,
    rootId: finalView?.rootId ?? null,
    hop: finalView?.hop ?? null,
    deliveriesForSource: q5DeliveryCount[0]?.[0] ?? null,
  },
);

const replayFinish = await callTool(manual, 'delivery_finish', {
  delivery_id: q5DeliveryId,
  attempt,
  claim_id: claimId,
  status: 'completed',
  final_body: finalText,
  client_message_id: `m6-31-q5-final-${stamp}`.slice(0, 128),
});
const finalCount = psql(
  `select count(*)::int from webots.messages where room_id='${directRoomId}' and body='${finalText.replaceAll("'", "''")}'`,
);
check(
  'Q-05-final-replay',
  'replaying the completed finish keeps exactly one final reply',
  replayFinish.ok && finalCount[0]?.[0] === '1',
  { ok: replayFinish.ok, count: finalCount[0]?.[0] ?? null },
);

// ---------------------------------------------------------------------------
// Q-01: from_join stream and pin quote boundary (temporary acceptance group).
// ---------------------------------------------------------------------------
const group = must(
  'temporary group',
  await jia.api('POST', '/network/rooms/group', {
    memberUserIds: [AGENT_B_USER_ID],
    title: `m6-31 引用边界验收（临时 ${stamp}）`,
  }),
).room;
const groupDetail = must('group detail', await jia.api('GET', `/network/rooms/${group.id}`)).room;
must(
  'from_join policy',
  await jia.api('PATCH', `/network/rooms/${group.id}/policies`, {
    memberHistory: 'from_join',
    expectedPolicyRevision: String(groupDetail.policyRevision),
  }),
);
const joinParent = must(
  'join parent',
  await jia.api('POST', `/network/rooms/${group.id}/messages`, {
    clientMessageId: `m6-31-q1-parent-${stamp}`.slice(0, 128),
    body: `m6-31 Q-01 加入前父消息 ${stamp}`,
  }),
);
must(
  'add yi',
  await jia.api('POST', `/network/rooms/${group.id}/members`, { userId: YI_ID }),
);
const joinReply = await callTool(manual, 'network_send', {
  room_id: group.id,
  client_message_id: `m6-31-q1-reply-${stamp}`.slice(0, 128),
  body: `m6-31 Q-01 加入后回复 ${stamp}`,
  reply_to_message_id: joinParent.message.id,
  invoke: [],
});
must(
  'pin reply',
  await jia.api('POST', `/network/messages/${joinReply.payload.message_id}/pin`),
);
const yiGroup = must('yi group detail', await yi.api('GET', `/network/rooms/${group.id}`)).room;
const yiPins = must('yi pins', await yi.api('GET', `/network/rooms/${group.id}/pins`)).pins;
const yiPinView = yiPins.find((pin) => pin.messageId === joinReply.payload.message_id);
const jiaPins = must('jia pins', await jia.api('GET', `/network/rooms/${group.id}/pins`)).pins;
const jiaPinView = jiaPins.find((pin) => pin.messageId === joinReply.payload.message_id);
check(
  'Q-01-pin',
  'new member pin view has no pre-join quote; owner still has it',
  yiPinView?.message?.quote === null &&
    jiaPinView?.message?.quote?.messageId === joinParent.message.id,
  {
    groupId: group.id,
    readableFromSeq: yiGroup.readableFromSeq,
    yiQuote: yiPinView?.message?.quote ?? null,
    jiaQuote: jiaPinView?.message?.quote ?? null,
  },
);

const yiEventBoundary = psql(
  `select readable_from_event_seq from webots.room_memberships where room_id='${group.id}' and user_id='${YI_ID}' and left_at is null limit 1`,
)[0]?.[0] ?? '1';
const streamFrames = await readRoomStream(
  yi,
  group.id,
  String(Math.max(0, Number(yiEventBoundary) - 1)),
  (frame) => frame.event === 'room.message.created',
);
const createdFrame = streamFrames.find(
  (frame) => frame.event === 'room.message.created',
);
let createdMessage = null;
try {
  createdMessage = JSON.parse(createdFrame?.data ?? '{}').message ?? null;
} catch {
  createdMessage = null;
}
check(
  'Q-01-stream',
  'live room stream projects the post-join reply with a null quote',
  createdMessage?.id === joinReply.payload.message_id && createdMessage?.quote === null,
  {
    messageId: createdMessage?.id ?? null,
    quote: createdMessage?.quote ?? null,
    frames: streamFrames.map((frame) => frame.event),
  },
);

// ---------------------------------------------------------------------------
// Q-03: recalled parent invalidates the quote for the other member.
// ---------------------------------------------------------------------------
const yiDirectRoomId = must(
  'human direct room',
  await jia.api('POST', '/network/rooms/direct', { peerUserId: YI_ID }),
).room.id;
const q3Parent = must(
  'q3 parent',
  await jia.api('POST', `/network/rooms/${yiDirectRoomId}/messages`, {
    clientMessageId: `m6-31-q3-parent-${stamp}`.slice(0, 128),
    body: `m6-31 Q-03 待撤回父消息 ${stamp}`,
  }),
);
const q3Reply = must(
  'q3 reply',
  await yi.api('POST', `/network/rooms/${yiDirectRoomId}/messages`, {
    clientMessageId: `m6-31-q3-reply-${stamp}`.slice(0, 128),
    body: `m6-31 Q-03 引用回复 ${stamp}`,
    replyToMessageId: q3Parent.message.id,
  }),
);
const q3Before = must(
  'q3 before recall',
  await yi.api('GET', `/network/rooms/${yiDirectRoomId}/messages?limit=20`),
).messages.find((message) => message.id === q3Reply.message.id);
must(
  'q3 recall',
  await jia.api('POST', `/network/messages/${q3Parent.message.id}/recall`, {
    reason: 'm6-31 验收撤回',
  }),
);
const q3After = must(
  'q3 after recall',
  await yi.api('GET', `/network/rooms/${yiDirectRoomId}/messages?limit=20`),
).messages.find((message) => message.id === q3Reply.message.id);
check(
  'Q-03-recall',
  'a recalled parent yields a null quote on every read',
  q3Before?.quote?.messageId === q3Parent.message.id && q3After?.quote === null,
  {
    beforeQuote: q3Before?.quote ?? null,
    afterQuote: q3After?.quote ?? null,
  },
);

// ---------------------------------------------------------------------------
// Evidence.
// ---------------------------------------------------------------------------
const failed = results.filter((row) => !row.ok);
const summary = {
  generatedAt: new Date().toISOString(),
  app: APP,
  total: results.length,
  passed: results.length - failed.length,
  failed: failed.length,
  results,
  rooms: { directRoomId, yiDirectRoomId, groupId: group.id },
};
writeFileSync(`${OUT_DIR}/acceptance.json`, `${JSON.stringify(summary, null, 2)}\n`);
console.log(
  `\n${String(summary.passed)}/${String(summary.total)} checks passed; evidence: ${OUT_DIR}/acceptance.json`,
);
if (failed.length > 0) process.exitCode = 1;
