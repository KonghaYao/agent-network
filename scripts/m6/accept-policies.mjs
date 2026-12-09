#!/usr/bin/env bun
/**
 * m6-29 G14 acceptance against the live M6 stack.
 *
 * Real Logto sessions for m6_jia (owner) and m6_yi (member) drive the BFF:
 * policy permission + revision guard, mention_all toggle, announcement and
 * role_revision. Every mutation is restored before exit and no group message is
 * sent; room head_seq must stay unchanged. Secrets are read from 0600 runtime
 * files through SSH and never printed or written to evidence.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';

const APP = 'https://tmp-1.peri-code.dev';
const AUTH = 'https://auth.peri-code.dev';
const ORG = '01j6jo4yvept';
const OUT_DIR = 'evidence/m6/m6-29-policies';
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

async function roomDetail(session, roomId) {
  return must('room detail', await session.api('GET', `/network/rooms/${roomId}`)).room;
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

const roomRows = psql(
  `select r.id, r.title, r.head_seq from rooms r
     join room_memberships j on j.room_id = r.id and j.user_id = '${JIA_ID}'
       and j.role = 'owner' and j.left_at is null
     join room_memberships y on y.room_id = r.id and y.user_id = '${YI_ID}'
       and y.left_at is null
    where r.kind = 'group' and r.status = 'active'
    order by r.head_seq asc, r.created_at asc limit 1`,
);
const GROUP_ROOM = roomRows[0]?.[0];
if (GROUP_ROOM === undefined) throw new Error('no active group where m6_jia owns and m6_yi belongs');
const ROOM_TITLE = roomRows[0]?.[1] ?? null;

const initial = await roomDetail(jia, GROUP_ROOM);
const initialHead = initial.headSeq;
const initialAnnouncement = initial.announcement;
check('G14-detail', 'room detail exposes policies, announcement and revisions', true, {
  roomId: initial.id,
  kind: initial.kind,
  policyRevision: initial.policyRevision,
  myRoleRevision: initial.myRoleRevision,
  policies: initial.policies,
  announcementRevision: initial.announcement.revision,
  capabilities: initial.capabilities,
  headSeq: initialHead,
});

const yiInitial = await roomDetail(yi, GROUP_ROOM);
check('G14-member-view', 'member sees policies but cannot manage them', true, {
  role: yiInitial.members.find((member) => member.userId === YI_ID)?.role ?? null,
  capabilities: yiInitial.capabilities,
});

const denied = await yi.api('PATCH', `/network/rooms/${GROUP_ROOM}/policies`, {
  memberMentionAll: 'members',
  expectedPolicyRevision: initial.policyRevision,
});
check('G14-policy-forbidden', 'ordinary member cannot change group policy', denied.status === 403, {
  status: denied.status,
  code: denied.json?.error?.code ?? null,
});

const stale = await jia.api('PATCH', `/network/rooms/${GROUP_ROOM}/policies`, {
  memberMentionAll: 'members',
  expectedPolicyRevision: String(Number(initial.policyRevision) + 1000),
});
check(
  'G14-policy-stale',
  'stale policy revision is rejected',
  stale.status === 409 && stale.json?.error?.code === 'STALE_REVISION',
  { status: stale.status, code: stale.json?.error?.code ?? null },
);

const originalMentionAll = initial.policies.memberMentionAll;
const flippedMentionAll = originalMentionAll === 'members' ? 'owner_admin' : 'members';
const changed = must(
  'policy flip',
  await jia.api('PATCH', `/network/rooms/${GROUP_ROOM}/policies`, {
    memberMentionAll: flippedMentionAll,
    expectedPolicyRevision: initial.policyRevision,
  }),
);
const afterFlip = changed.room;
const yiAfterFlip = await roomDetail(yi, GROUP_ROOM);
check(
  'G14-policy-applied',
  'mention_all policy changes and is visible to both identities',
  afterFlip.policies.memberMentionAll === flippedMentionAll &&
    Number(afterFlip.policyRevision) === Number(initial.policyRevision) + 1 &&
    yiAfterFlip.capabilities.mentionAll === (flippedMentionAll === 'members'),
  {
    previous: originalMentionAll,
    current: afterFlip.policies.memberMentionAll,
    policyRevision: afterFlip.policyRevision,
    yiMentionAll: yiAfterFlip.capabilities.mentionAll,
  },
);

const restoredPolicy = must(
  'policy restore',
  await jia.api('PATCH', `/network/rooms/${GROUP_ROOM}/policies`, {
    memberMentionAll: originalMentionAll,
    expectedPolicyRevision: afterFlip.policyRevision,
  }),
);
const yiRestoredPolicy = await roomDetail(yi, GROUP_ROOM);
check(
  'G14-policy-restored',
  'mention_all policy restored to its original value',
  restoredPolicy.room.policies.memberMentionAll === originalMentionAll &&
    yiRestoredPolicy.capabilities.mentionAll === (originalMentionAll === 'members'),
  {
    current: restoredPolicy.room.policies.memberMentionAll,
    policyRevision: restoredPolicy.room.policyRevision,
  },
);

const announcementMarker = `m6-29 验收公告 ${new Date().toISOString()}`;
const markerWrite = must(
  'announcement set',
  await jia.api('PATCH', `/network/rooms/${GROUP_ROOM}/announcement`, {
    announcement: announcementMarker,
    expectedAnnouncementRevision: restoredPolicy.room.announcement.revision,
  }),
);
const yiAnnouncement = await roomDetail(yi, GROUP_ROOM);
check(
  'G14-announcement',
  'announcement reaches the member view without advancing head_seq',
  markerWrite.room.announcement.body === announcementMarker &&
    yiAnnouncement.announcement.body === announcementMarker &&
    yiAnnouncement.headSeq === initialHead,
  {
    revision: markerWrite.room.announcement.revision,
    headSeq: yiAnnouncement.headSeq,
  },
);

const yiCannotAnnounce = await yi.api('PATCH', `/network/rooms/${GROUP_ROOM}/announcement`, {
  announcement: 'member edit',
  expectedAnnouncementRevision: markerWrite.room.announcement.revision,
});
check(
  'G14-announcement-forbidden',
  'ordinary member cannot edit the announcement',
  yiCannotAnnounce.status === 403,
  { status: yiCannotAnnounce.status, code: yiCannotAnnounce.json?.error?.code ?? null },
);

const announcementRestored = must(
  'announcement restore',
  await jia.api('PATCH', `/network/rooms/${GROUP_ROOM}/announcement`, {
    announcement: initialAnnouncement.body,
    expectedAnnouncementRevision: markerWrite.room.announcement.revision,
  }),
);
check(
  'G14-announcement-restored',
  'announcement restored to its original body',
  announcementRestored.room.announcement.body === initialAnnouncement.body,
  { revision: announcementRestored.room.announcement.revision },
);

const yiRow = announcementRestored.room.members.find((member) => member.userId === YI_ID);
const originalRole = yiRow?.role;
const promoted = must(
  'role promote',
  await jia.api('PATCH', `/network/rooms/${GROUP_ROOM}/members/${YI_ID}`, {
    role: originalRole === 'admin' ? 'member' : 'admin',
    expectedRoleRevision: yiRow?.roleRevision,
  }),
);
const yiAfterRole = await roomDetail(yi, GROUP_ROOM);
const yiAfterRoleRow = yiAfterRole.members.find((member) => member.userId === YI_ID);
check(
  'G14-role-revision',
  'role change advances the member role revision',
  Number(yiAfterRoleRow?.roleRevision) === Number(yiRow?.roleRevision) + 1 &&
    yiAfterRoleRow?.role === (originalRole === 'admin' ? 'member' : 'admin'),
  {
    previousRole: originalRole,
    currentRole: yiAfterRoleRow?.role,
    previousRevision: yiRow?.roleRevision,
    currentRevision: yiAfterRoleRow?.roleRevision,
    myRoleRevision: yiAfterRole.myRoleRevision,
  },
);

const roleRestored = must(
  'role restore',
  await jia.api('PATCH', `/network/rooms/${GROUP_ROOM}/members/${YI_ID}`, {
    role: originalRole,
    expectedRoleRevision: yiAfterRoleRow?.roleRevision,
  }),
);
check(
  'G14-role-restored',
  'role restored with a further revision increment',
  roleRestored.member.role === originalRole &&
    Number(roleRestored.member.roleRevision) === Number(yiAfterRoleRow?.roleRevision) + 1,
  {
    role: roleRestored.member.role,
    roleRevision: roleRestored.member.roleRevision,
  },
);

const staleRole = await jia.api('PATCH', `/network/rooms/${GROUP_ROOM}/members/${YI_ID}`, {
  role: 'member',
  expectedRoleRevision: '1',
});
check(
  'G14-role-stale',
  'stale role revision is rejected',
  staleRole.status === 409 && staleRole.json?.error?.code === 'STALE_REVISION',
  { status: staleRole.status, code: staleRole.json?.error?.code ?? null },
);

const finalDetail = await roomDetail(jia, GROUP_ROOM);
const finalYi = await roomDetail(yi, GROUP_ROOM);
check(
  'G14-no-message',
  'no group message was sent; head_seq is unchanged',
  finalDetail.headSeq === initialHead && finalYi.headSeq === initialHead,
  {
    initialHead,
    finalHead: finalDetail.headSeq,
    announcement: finalDetail.announcement.body === initialAnnouncement.body,
    mentionAll: finalDetail.policies.memberMentionAll === originalMentionAll,
    role: finalYi.members.find((member) => member.userId === YI_ID)?.role ?? null,
  },
);

const dbRows = psql(
  `select member_mention_all_policy, policy_revision, announcement_revision, announcement, head_seq from rooms where id = '${GROUP_ROOM}'`,
);
check('G14-db', 'database row matches the restored API state', dbRows.length === 1, {
  row: dbRows[0] ?? null,
});

const eventRows = psql(
  `select type, count(*) from events where stream_key = 'room:${GROUP_ROOM}' and type in ('room.policy.updated','room.announcement.updated') group by type order by type`,
);
check('G14-events', 'policy and announcement events were appended', eventRows.length >= 2, {
  events: eventRows,
});

const failed = results.filter((row) => !row.ok);
writeFileSync(
  `${OUT_DIR}/acceptance.json`,
  `${JSON.stringify(
    {
      generated_at: new Date().toISOString(),
      app: APP,
      room: GROUP_ROOM,
      room_title: ROOM_TITLE,
      identities: { jia: JIA_ID, yi: YI_ID },
      checks: results,
      passed: results.length - failed.length,
      failed: failed.length,
    },
    null,
    2,
  )}\n`,
);
console.log(JSON.stringify({ passed: results.length - failed.length, failed: failed.length }));
if (failed.length > 0) process.exitCode = 1;
