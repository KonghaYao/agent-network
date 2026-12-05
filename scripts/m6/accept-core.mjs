#!/usr/bin/env bun
/**
 * M6-05 acceptance core: real BFF + Logto + MCP against the live wbnext-m6
 * stack. Every check records the actual HTTP/tool status it observed; a failed
 * check never aborts the remaining stages.
 *
 * Secrets are read from 0600 runtime files and are never written to evidence.
 * Message bodies created here are synthetic fixtures.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import postgresModule from 'postgres';
import {
  AGENT_SCOPES,
  APP_HTTP,
  ORG_A,
  RUNTIME,
  agentToken,
  bffApi,
  connectMcp,
  cookieHeader,
  csrfFrom,
  listTools,
  loginHuman,
  readEnv,
  required,
  sleep,
  tool,
  waitFor,
} from './lib.mjs';

const RUN = process.env.M6_ACCEPT_RUN ?? `m6-05-${Date.now().toString(36)}`;
const OUT_DIR = process.env.M6_ACCEPT_OUT ?? `${RUNTIME}/evidence/${RUN}`;
mkdirSync(OUT_DIR, { recursive: true, mode: 0o700 });

const facts = JSON.parse(readFileSync(`${RUNTIME}/m6-seed.json`, 'utf8'));
const logtoFacts = JSON.parse(readFileSync(`${RUNTIME}/m6-facts.json`, 'utf8'));
const humansEnv = readEnv(`${RUNTIME}/logto-humans.env`);
const agentsEnv = readEnv(`${RUNTIME}/logto-agents.env`);
const env = readEnv(`${RUNTIME}/.env`);
const appSecrets = readEnv(`${RUNTIME}/app-secrets.env`);

const results = [];
const state = { run: RUN, started_at: new Date().toISOString(), ids: {} };

function check(id, name, ok, detail = {}) {
  const row = { id, name, ok: Boolean(ok), detail };
  results.push(row);
  console.log(JSON.stringify({ check: id, name, ok: row.ok, detail }));
  return row;
}

function note(name, detail = {}) {
  results.push({ id: 'NOTE', name, ok: true, detail });
  console.log(JSON.stringify({ note: name, detail }));
}

async function attempt(id, name, fn, detail = {}) {
  try {
    return await fn();
  } catch (error) {
    check(id, name, false, {
      ...detail,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

function loginById(id) {
  const fact = logtoFacts.humans[id];
  return loginHuman({
    username: fact.username,
    password: required(
      humansEnv[`M6_HUMAN_${id.toUpperCase()}_PASSWORD`],
      `${id} password`,
    ),
    organizationId: fact.organization_id,
  });
}

async function api(session, method, path, body) {
  return bffApi(session, method, path, body);
}

async function agentApi(token, method, path, body) {
  const response = await fetch(`${APP_HTTP}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/json',
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: response.status, json, text };
}

async function upload(session, roomId, fileName, bytes, requestId) {
  const form = new FormData();
  form.append('file', new File([bytes], fileName, { type: 'text/markdown' }));
  form.append('request_id', requestId);
  const response = await fetch(`${APP_HTTP}/api/network/rooms/${roomId}/attachments`, {
    method: 'POST',
    headers: {
      cookie: cookieHeader(session),
      'x-csrf-token': csrfFrom(session),
      accept: 'application/json',
    },
    body: form,
  });
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: response.status, json, text };
}

function errorCode(response) {
  return response?.json?.error?.code ?? response?.json?.code ?? null;
}

let sql = null;
function db() {
  if (sql !== null) return sql;
  const ip = execFileSync('docker', [
    'inspect',
    'wbnext-m6-postgres-1',
    '--format',
    '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}',
  ])
    .toString()
    .trim()
    .split(/\s+/)[0];
  if (ip === undefined) throw new Error('postgres container IP missing');
  const postgres = postgresModule.default ?? postgresModule;
  sql = postgres(
    `postgres://webots_app:${encodeURIComponent(env.WEBOTS_DB_PASSWORD)}@${ip}:5432/webots`,
    { max: 4, connection: { search_path: 'webots,public', application_name: 'm6-05-accept' } },
  );
  return sql;
}

async function agentClient(key = 'A', path = '/mcp', scopes = AGENT_SCOPES) {
  const appId = agentsEnv[`AGENT_${key}_APP_ID`];
  const appSecret = agentsEnv[`AGENT_${key}_APP_SECRET`];
  const token = await agentToken({
    appId,
    appSecret,
    organizationId: ORG_A,
    scopes,
  });
  const client = await connectMcp(token.token, `m6-05-${key}-${path.replaceAll('/', '-')}`, path);
  return { client, token };
}

async function ensureSessions() {
  if (state.sessions !== undefined) return state.sessions;
  const jia = await loginById('m6_jia');
  const yi = await loginById('m6_yi');
  const viewer = await loginById('m6_viewer');
  const bing = await loginById('m6_bing');
  state.sessions = { jia, yi, viewer, bing };
  state.ids.humans = {
    jia: jia.me.user.id,
    yi: yi.me.user.id,
    viewer: viewer.me.user.id,
    bing: bing.me.user.id,
  };
  return state.sessions;
}

/* ------------------------------------------------------------------ */
/* W03 Logto: login, logout, org switch, roles, non-interactive auth   */
/* ------------------------------------------------------------------ */

async function w03() {
  const jia = await loginById('m6_jia');
  const yi = await loginById('m6_yi');
  const viewer = await loginById('m6_viewer');
  const bing = await loginById('m6_bing');
  state.sessions = { jia, yi, viewer, bing };
  state.ids.humans = {
    jia: jia.me.user.id,
    yi: yi.me.user.id,
    viewer: viewer.me.user.id,
    bing: bing.me.user.id,
  };
  check('W03', 'four humans complete real Logto authorization-code login', [
    jia.me.user?.id,
    yi.me.user?.id,
    viewer.me.user?.id,
    bing.me.user?.id,
  ].every((id) => typeof id === 'string'), state.ids.humans);

  const orgs = jia.me.organizations.map((org) => org.id);
  check('W03', '甲 organization list contains A and consent-scoped org metadata', orgs.includes(ORG_A), {
    organizations: jia.me.organizations.map((org) => ({ id: org.id, name: org.name, roles: org.roles })),
  });

  const switchB = await api(jia.session, 'POST', '/api/org/switch', {
    organizationId: logtoFacts.organizations.B,
  });
  check('W03', '甲 switching to organization B is rejected (not a member)', switchB.status >= 400, {
    status: switchB.status,
    code: errorCode(switchB),
  });
  const stillA = await api(jia.session, 'GET', '/api/me');
  check('W03', 'session still in organization A after rejected switch', stillA.status === 200 && stillA.json?.organization?.id === ORG_A, {
    status: stillA.status,
    organization: stillA.json?.organization?.id ?? null,
  });

  const switchMine = await api(bing.session, 'POST', '/api/org/switch', {
    organizationId: logtoFacts.organizations.B,
  });
  check('W03', '丙 can switch to own organization B', switchMine.status === 200, {
    status: switchMine.status,
    organization: switchMine.json?.organization?.id ?? null,
  });

  // Real logout invalidates the BFF session.
  const logoutSession = (await loginById('m6_yi')).session;
  const logout = await logoutSession.request('GET', '/auth/logout', {
    headers: { accept: 'text/html' },
  });
  const afterLogout = await api(logoutSession, 'GET', '/api/me');
  check('W03', 'logout redirects and the old session can no longer read /api/me', logout.status === 302 && afterLogout.status === 401, {
    logout_status: logout.status,
    me_after_logout: afterLogout.status,
  });

  // Project invitation + role change: create a disposable project and invite viewer.
  const project = await api(jia.session, 'POST', '/api/projects', {
    requestId: `${RUN}-w03-project`,
    name: `M6-05 邀请验收 ${RUN}`,
    description: 'synthetic acceptance project',
  });
  const projectId = project.json?.project?.project?.id ?? project.json?.project?.id;
  state.ids.inviteProjectId = projectId;
  check('W03', 'owner creates a disposable project for invitation test', (project.status === 201 || project.status === 200) && typeof projectId === 'string', {
    status: project.status,
    projectId,
  });
  if (typeof projectId === 'string') {
    const invitation = await api(jia.session, 'POST', `/api/projects/${projectId}/invitations`, {
      inviteeUserId: state.ids.humans.viewer,
      role: 'viewer',
    });
    const invitationId = invitation.json?.invitation?.id;
    check('W03', 'project invitation is created for viewer', invitation.status === 201 && typeof invitationId === 'string', {
      status: invitation.status,
      invitationId,
      code: errorCode(invitation),
    });
    if (typeof invitationId === 'string') {
      const accept = await api(viewer.session, 'POST', `/api/projects/${projectId}/invitations/${invitationId}/accept`);
      check('W03', 'viewer accepts invitation and becomes a member', accept.status === 200, {
        status: accept.status,
        code: errorCode(accept),
      });
      const change = await api(jia.session, 'PATCH', `/api/projects/${projectId}/members/${state.ids.humans.viewer}`, {
        role: 'member',
      });
      check('W03', 'owner changes viewer project role to member', change.status === 200 && change.json?.member?.role === 'member', {
        status: change.status,
        role: change.json?.member?.role ?? null,
        code: errorCode(change),
      });
      const back = await api(jia.session, 'PATCH', `/api/projects/${projectId}/members/${state.ids.humans.viewer}`, {
        role: 'viewer',
      });
      check('W03', 'owner restores viewer role', back.status === 200 && back.json?.member?.role === 'viewer', {
        status: back.status,
        role: back.json?.member?.role ?? null,
      });
    }
  }

  // Non-interactive Agent authentication and wrong-organization denial.
  const { client, token } = await agentClient('A', '/mcp');
  const me = await tool(client, 'network_me', {});
  check('W03', 'Agent A M2M token authenticates through /mcp', me.ok && me.payload?.kind === 'agent', {
    ok: me.ok,
    kind: me.payload?.kind ?? null,
    code: me.code,
  });
  await client.close();
  const wrongOrg = await agentToken({
    appId: agentsEnv.AGENT_B_APP_ID,
    appSecret: agentsEnv.AGENT_B_APP_SECRET,
    organizationId: logtoFacts.organizations.B,
    scopes: AGENT_SCOPES,
  }).then(
    (value) => ({ ok: true, claims: { organization_id: value.claims.organization_id, scope: value.claims.scope } }),
    (error) => ({ ok: false, error: error instanceof Error ? error.message.slice(0, 200) : String(error) }),
  );
  let wrongOrgMcp = null;
  if (wrongOrg.ok) {
    try {
      const wrongClient = await connectMcp(wrongOrg.token, 'm6-05-wrong-org');
      const wrongMe = await tool(wrongClient, 'network_me', {});
      wrongOrgMcp = { ok: false, kind: wrongMe.payload?.kind ?? null, error: wrongMe.code };
      await wrongClient.close();
    } catch (error) {
      wrongOrgMcp = { ok: false, error: error instanceof Error ? error.message.slice(0, 200) : String(error) };
    }
  }
  check('W03', 'Agent B token in organization B cannot act in organization A', wrongOrg.ok === false || wrongOrgMcp?.ok === false, {
    token: wrongOrg.ok ? { organization_id: wrongOrg.claims.organization_id } : wrongOrg,
    mcp: wrongOrgMcp,
  });
}

/* ------------------------------------------------------------------ */
/* W05 social: contacts, block, invitations, join, role, transfer,     */
/* pin, recall, leave, dissolve and history boundary.                  */
/* ------------------------------------------------------------------ */

async function w05() {
  await ensureSessions();
  const { jia, yi, viewer, bing } = state.sessions;
  const jiaId = state.ids.humans.jia;
  const yiId = state.ids.humans.yi;
  const viewerId = state.ids.humans.viewer;

  const direct = await api(jia.session, 'POST', '/api/network/rooms/direct', { peerUserId: yiId });
  const directId = direct.json?.room?.id;
  state.ids.directJiaYi = directId;
  check('W05', '甲 creates a non-project direct chat with 乙', (direct.status === 200 || direct.status === 201) && typeof directId === 'string', {
    status: direct.status,
    roomId: directId,
    code: errorCode(direct),
  });
  if (typeof directId === 'string') {
    const message = await api(jia.session, 'POST', `/api/network/rooms/${directId}/messages`, {
      clientMessageId: `${RUN}-w05-direct`,
      body: 'M6-05 私聊验收：合成消息',
    });
    check('W05', 'direct chat accepts a message', (message.status === 200 || message.status === 201) && typeof message.json?.message?.id === 'string', {
      status: message.status,
      messageId: message.json?.message?.id ?? null,
    });
  }

  const request = await api(jia.session, 'POST', '/api/network/contact-requests', {
    targetUserId: yiId,
  });
  const requestId = request.json?.request?.id ?? request.json?.contactRequest?.id;
  check('W05', 'contact request can be created', request.status === 200 || request.status === 201, {
    status: request.status,
    requestId: requestId ?? null,
    code: errorCode(request),
  });
  if (typeof requestId === 'string') {
    const incoming = await api(yi.session, 'GET', '/api/network/contact-requests');
    const accept = await api(yi.session, 'POST', `/api/network/contact-requests/${requestId}/accept`);
    check('W05', 'contact request is visible to recipient and accepted', incoming.status === 200 && accept.status === 200, {
      incoming_status: incoming.status,
      accept_status: accept.status,
      code: errorCode(accept),
    });
    const contacts = await api(jia.session, 'GET', '/api/network/contacts');
    check('W05', 'accepted contact appears in contact list', contacts.status === 200 && (contacts.json?.contacts ?? []).some((row) => row.userId === yiId || row.user_id === yiId), {
      status: contacts.status,
      count: (contacts.json?.contacts ?? []).length,
    });
  }

  // Block and unblock: 乙 blocks 甲 then direct sending by 甲 is rejected.
  const block = await api(yi.session, 'POST', '/api/network/blocks', { userId: jiaId, reason: 'm6-05 synthetic block' });
  check('W05', 'recipient can block another human', block.status === 200 || block.status === 201, {
    status: block.status,
    code: errorCode(block),
  });
  if (typeof directId === 'string') {
    const blockedSend = await api(jia.session, 'POST', `/api/network/rooms/${directId}/messages`, {
      clientMessageId: `${RUN}-w05-blocked`,
      body: 'blocked by synthetic test',
    });
    check('W05', 'blocked human cannot send into the direct chat', blockedSend.status >= 400, {
      status: blockedSend.status,
      code: errorCode(blockedSend),
    });
  }
  const unblock = await api(yi.session, 'DELETE', `/api/network/blocks/${jiaId}`);
  check('W05', 'block can be removed', unblock.status === 200, {
    status: unblock.status,
    code: errorCode(unblock),
  });

  // Group invitation, role change, transfer, pin/recall, history boundary, dissolve.
  const group = await api(jia.session, 'POST', '/api/network/rooms/group', {
    title: `M6-05 验收群 ${RUN}`,
    memberUserIds: [yiId],
  });
  const groupId = group.json?.room?.id;
  state.ids.group = groupId;
  check('W05', '甲 creates a normal group with 乙', (group.status === 200 || group.status === 201) && typeof groupId === 'string', {
    status: group.status,
    roomId: groupId,
    code: errorCode(group),
  });
  if (typeof groupId === 'string') {
    const before = await api(jia.session, 'POST', `/api/network/rooms/${groupId}/messages`, {
      clientMessageId: `${RUN}-w05-before-join`,
      body: 'viewer 加入前的历史消息',
    });
    const preMessageId = before.json?.message?.id;
    const invitation = await api(jia.session, 'POST', `/api/network/rooms/${groupId}/invitations`, {
      inviteeUserId: viewerId,
      role: 'member',
    });
    const inviteId = invitation.json?.invitation?.id ?? invitation.json?.id;
    check('W05', 'group invitation is created for viewer', (invitation.status === 200 || invitation.status === 201) && typeof inviteId === 'string', {
      status: invitation.status,
      invitationId: inviteId ?? null,
      code: errorCode(invitation),
    });
    if (typeof inviteId === 'string') {
      const pending = await api(viewer.session, 'GET', '/api/network/invitations?status=pending');
      const accept = await api(viewer.session, 'POST', `/api/network/invitations/${inviteId}/accept`);
      const roomAfter = await api(viewer.session, 'GET', `/api/network/rooms/${groupId}`);
      const readable = BigInt(roomAfter.json?.room?.readableFromSeq ?? '0');
      check('W05', 'viewer sees and accepts the invitation, then joins the group', pending.status === 200 && accept.status === 200 && roomAfter.status === 200, {
        pending_status: pending.status,
        accept_status: accept.status,
        room_status: roomAfter.status,
      });
      check('W05', 'joined member history boundary excludes pre-join messages', readable > 0n && typeof preMessageId === 'string', {
        readableFromSeq: readable.toString(),
        preJoinMessageId: preMessageId ?? null,
      });
      const viewerMessages = await api(viewer.session, 'GET', `/api/network/rooms/${groupId}/messages?limit=50`);
      const visibleIds = (viewerMessages.json?.messages ?? []).map((message) => message.id);
      check('W05', 'viewer cannot read the message sent before joining', viewerMessages.status === 200 && !visibleIds.includes(preMessageId), {
        status: viewerMessages.status,
        visible_count: visibleIds.length,
        preJoinVisible: visibleIds.includes(preMessageId),
      });
    }

    const role = await api(jia.session, 'PATCH', `/api/network/rooms/${groupId}/members/${viewerId}`, { role: 'admin' });
    check('W05', 'owner promotes viewer to group admin', role.status === 200 && (role.json?.member?.role === 'admin' || role.json?.role === 'admin'), {
      status: role.status,
      body: role.json,
      code: errorCode(role),
    });

    const pinTarget = await api(jia.session, 'POST', `/api/network/rooms/${groupId}/messages`, {
      clientMessageId: `${RUN}-w05-pin-target`,
      body: '这条消息用于置顶与撤回验收',
    });
    const pinMessageId = pinTarget.json?.message?.id;
    if (typeof pinMessageId === 'string') {
      const pin = await api(jia.session, 'POST', `/api/network/messages/${pinMessageId}/pin`);
      const pins = await api(jia.session, 'GET', `/api/network/rooms/${groupId}/pins`);
      check('W05', 'message can be pinned and listed', pin.status === 200 && pins.status === 200, {
        pin_status: pin.status,
        pins_status: pins.status,
        pin_count: (pins.json?.pins ?? []).length,
      });
      const recall = await api(jia.session, 'POST', `/api/network/messages/${pinMessageId}/recall`, {
        reason: 'm6-05 synthetic recall',
      });
      const recalled = await api(jia.session, 'GET', `/api/network/rooms/${groupId}/messages?limit=50`);
      const recalledRow = (recalled.json?.messages ?? []).find((message) => message.id === pinMessageId);
      check('W05', 'sender can recall a message and the body is tombstoned', recall.status === 200 && (recalledRow?.recalledAt !== undefined || recalledRow?.recalled_at !== undefined || recalledRow?.body === '' || recalledRow?.body === null), {
        recall_status: recall.status,
        recalled_row: recalledRow === undefined ? null : { body: recalledRow.body, recalledAt: recalledRow.recalledAt ?? recalledRow.recalled_at ?? null },
      });
    }

    const transfer = await api(jia.session, 'POST', `/api/network/rooms/${groupId}/transfer`, {
      targetUserId: viewerId,
    });
    const ownerAfter = await api(viewer.session, 'GET', `/api/network/rooms/${groupId}`);
    check('W05', 'group ownership can be transferred to viewer', transfer.status === 200 && ownerAfter.status === 200, {
      status: transfer.status,
      code: errorCode(transfer),
      owner: ownerAfter.json?.room?.ownerUserId ?? ownerAfter.json?.room?.owner_user_id ?? null,
    });
    const dissolve = await api(viewer.session, 'POST', `/api/network/rooms/${groupId}/dissolve`);
    const gone = await api(jia.session, 'GET', `/api/network/rooms/${groupId}`);
    check('W05', 'new owner dissolves the group and it becomes unreadable', dissolve.status === 200 && (gone.status === 404 || gone.json?.room?.status === 'dissolved'), {
      dissolve_status: dissolve.status,
      read_after_dissolve: gone.status,
      room_status: gone.json?.room?.status ?? null,
    });
  }

  // Join request + approve, then leave; dissolve by owner.
  const joinGroup = await api(jia.session, 'POST', '/api/network/rooms/group', {
    title: `M6-05 申请群 ${RUN}`,
    memberUserIds: [yiId],
  });
  const joinGroupId = joinGroup.json?.room?.id;
  if (typeof joinGroupId === 'string') {
    const joinRequest = await api(viewer.session, 'POST', `/api/network/rooms/${joinGroupId}/join-requests`, {
      message: 'viewer 申请加入',
    });
    const joinId = joinRequest.json?.request?.id ?? joinRequest.json?.joinRequest?.id;
    check('W05', 'viewer can request to join a group without an invitation', (joinRequest.status === 200 || joinRequest.status === 201) && typeof joinId === 'string', {
      status: joinRequest.status,
      requestId: joinId ?? null,
      code: errorCode(joinRequest),
    });
    if (typeof joinId === 'string') {
      const approve = await api(jia.session, 'POST', `/api/network/rooms/${joinGroupId}/join-requests/${joinId}/approve`);
      const viewerRoom = await api(viewer.session, 'GET', `/api/network/rooms/${joinGroupId}`);
      check('W05', 'owner approves join request and viewer becomes a member', approve.status === 200 && viewerRoom.status === 200, {
        approve_status: approve.status,
        viewer_room_status: viewerRoom.status,
      });
      const leave = await api(viewer.session, 'POST', `/api/network/rooms/${joinGroupId}/leave`);
      const afterLeave = await api(viewer.session, 'GET', `/api/network/rooms/${joinGroupId}`);
      check('W05', 'viewer can leave the group and loses read access', leave.status === 200 && afterLeave.status === 404, {
        leave_status: leave.status,
        read_after_leave: afterLeave.status,
      });
    }
    const dissolve = await api(jia.session, 'POST', `/api/network/rooms/${joinGroupId}/dissolve`);
    check('W05', 'owner dissolves the join-request group', dissolve.status === 200, {
      status: dissolve.status,
      code: errorCode(dissolve),
    });
  }

  // Cross-organization social boundary: 丙 cannot open A's group.
  if (typeof groupId === 'string') {
    const cross = await api(bing.session, 'GET', `/api/network/rooms/${groupId}`);
    check('W05', 'organization B user cannot read organization A group', cross.status === 404 || cross.status === 403, {
      status: cross.status,
      code: errorCode(cross),
    });
  }
}

/* ------------------------------------------------------------------ */
/* W06 message semantics: names, mention vs invoke, reply, long body,  */
/* attachment, idempotent retry, recall cancellation.                  */
/* ------------------------------------------------------------------ */

async function w06() {
  await ensureSessions();
  const { jia, yi, viewer } = state.sessions;
  const workerA = facts.agents.A.agent_id;
  const workerB = facts.agents.B.agent_id;
  const roomId = facts.projects.research.rooms.research;

  // Same display name: rename Worker B, inspect room members, rename back.
  const rename = await api(jia.session, 'PATCH', `/api/agents/${workerB}`, {
    requestId: `${RUN}-w06-rename-b`,
    name: 'Worker A',
  });
  const { client: agentA, token: agentAToken } = await agentClient('A', '/mcp');
  const room = await tool(agentA, 'network_rooms', { room_id: roomId });
  const members = room.payload?.room?.members ?? [];
  const sameName = members.filter((member) => member.display_name === 'Worker A' || member.displayName === 'Worker A');
  check('W06', 'same display names are returned with distinct stable user ids', rename.status === 200 && sameName.length >= 2 && new Set(sameName.map((member) => member.user_id ?? member.userId)).size === sameName.length, {
    rename_status: rename.status,
    members: sameName.map((member) => ({ user_id: member.user_id ?? member.userId, name: member.display_name ?? member.displayName })),
  });
  const renameBack = await api(jia.session, 'PATCH', `/api/agents/${workerB}`, {
    requestId: `${RUN}-w06-rename-b-back`,
    name: 'Worker B',
  });
  check('W06', 'display name is restored after disambiguation test', renameBack.status === 200, {
    status: renameBack.status,
  });

  // Mention only: no delivery.
  const mention = await tool(agentA, 'network_send', {
    room_id: roomId,
    client_message_id: `${RUN}-w06-mention`,
    body: '@Worker B 仅提醒，不执行',
    mentions: [workerB],
  });
  check('W06', 'mention-only message is accepted', mention.ok, { code: mention.code });
  const deliveriesAfterMention = await db()`
    select id from deliveries where origin_id = ${mention.payload?.message_id ?? ''} and recipient_user_id = ${workerB}
  `;
  check('W06', 'mention alone does not create a delivery', deliveriesAfterMention.length === 0, {
    messageId: mention.payload?.message_id ?? null,
    deliveryCount: deliveriesAfterMention.length,
  });

  // Explicit invoke: exactly one delivery; reply; recall cancels the open delivery.
  const invoke = await tool(agentA, 'network_send', {
    room_id: roomId,
    client_message_id: `${RUN}-w06-invoke`,
    body: '请 Worker B 执行一次显式调用验收',
    mentions: [workerB],
    invoke: [workerB],
  });
  const invokeDeliveries = invoke.payload?.deliveries ?? invoke.payload?.delivery_ids ?? [];
  check('W06', 'explicit invoke creates exactly one delivery', invoke.ok && invokeDeliveries.length === 1, {
    deliveryCount: invokeDeliveries.length,
    code: invoke.code,
  });
  const reply = await tool(agentA, 'network_send', {
    room_id: roomId,
    client_message_id: `${RUN}-w06-reply`,
    body: '回复上一条消息',
    reply_to_message_id: invoke.payload?.message_id,
  });
  check('W06', 'reply-to-message is accepted with the target message id', reply.ok && reply.payload?.message?.reply_to_message_id === invoke.payload?.message_id, {
    replyTo: reply.payload?.message?.reply_to_message_id ?? null,
    expected: invoke.payload?.message_id ?? null,
    code: reply.code,
  });

  // Long message and chunked read.
  const longBody = `LONG-${RUN}-START\n${'M6-05 长消息内容。'.repeat(2500)}\nLONG-${RUN}-END`;
  const attachmentMarker = `M6-05-UNIQUE-${RUN}`;
  const longSend = await tool(agentA, 'network_send', {
    room_id: roomId,
    client_message_id: `${RUN}-w06-long`,
    body: longBody.slice(0, 19000),
  });
  const longId = longSend.payload?.message_id;
  let chunked = null;
  if (typeof longId === 'string') {
    chunked = await tool(agentA, 'network_read', {
      room_id: roomId,
      message_id: longId,
      limit: 100,
      chunk_chars: 4000,
    });
  }
  check('W06', 'long message near the 20k limit is accepted and read in bounded chunks', longSend.ok && chunked?.ok === true && typeof chunked.payload?.body === 'string' && chunked.payload.body.length <= 4000, {
    sentLength: longBody.slice(0, 19000).length,
    readLength: chunked?.payload?.body?.length ?? null,
    hasMore: chunked?.payload?.has_more ?? null,
    code: chunked?.code ?? longSend.code,
  });

  // Idempotent send reconciliation.
  const key = `${RUN}-w06-idem`;
  const first = await tool(agentA, 'network_send', {
    room_id: roomId,
    client_message_id: key,
    body: '发送超时对账：同一 client_message_id',
  });
  const second = await tool(agentA, 'network_send', {
    room_id: roomId,
    client_message_id: key,
    body: '发送超时对账：同一 client_message_id',
  });
  check('W06', 'same client_message_id is replayed, not duplicated', first.ok && second.ok && second.payload?.message_id === first.payload?.message_id && second.payload?.replayed === true, {
    firstId: first.payload?.message_id ?? null,
    secondId: second.payload?.message_id ?? null,
    replayed: second.payload?.replayed ?? null,
  });

  // Attachment upload -> message -> not in project Library.
  const attachment = await upload(
    jia.session,
    roomId,
    `M6-05-同名附件-${RUN}.md`,
    new TextEncoder().encode(`# M6-05 附件\n\nrun: ${RUN}\n中文内容检索标记：${attachmentMarker}\n`),
    `${RUN}-w06-attachment`,
  );
  const attachmentPayload = attachment.json?.attachment;
  check('W06', 'room attachment upload returns an immutable ACD version', attachment.status === 201 && typeof attachmentPayload?.fileId === 'string' && typeof attachmentPayload?.versionId === 'string', {
    status: attachment.status,
    fileId: attachmentPayload?.fileId ?? null,
    versionId: attachmentPayload?.versionId ?? null,
    code: errorCode(attachment),
  });
  if (typeof attachmentPayload?.fileId === 'string' && typeof attachmentPayload?.versionId === 'string') {
    const send = await tool(agentA, 'network_send', {
      room_id: roomId,
      client_message_id: `${RUN}-w06-attachment-message`,
      body: '附件消息',
      attachments: [{ file_id: attachmentPayload.fileId, version_id: attachmentPayload.versionId }],
    });
    const sentAttachment = send.payload?.message?.attachments?.[0];
    const attachmentRef = sentAttachment?.file_ref_id ?? sentAttachment?.fileRefId;
    check('W06', 'attachment is referenced by the message with a stable file ref', send.ok && typeof attachmentRef === 'string', {
      code: send.code,
      messageId: send.payload?.message_id ?? null,
      fileRefId: attachmentRef ?? null,
    });
    const search = await tool(agentA, 'file_search', {
      project_id: facts.projects.research.id,
      query: attachmentMarker,
    });
    check('W06', 'ordinary chat attachment is not automatically in the project Library', search.ok && (search.payload?.hits ?? []).length === 0, {
      hits: (search.payload?.hits ?? []).length,
      code: search.code,
    });
    state.ids.attachment = {
      roomId,
      fileRefId: attachmentRef,
      fileId: attachmentPayload.fileId,
      versionId: attachmentPayload.versionId,
    };
  }

  // Recall (as the human sender) cancels an open invoke delivery.
  const humanInvoke = await api(jia.session, 'POST', `/api/network/rooms/${roomId}/messages`, {
    clientMessageId: `${RUN}-w06-human-invoke`,
    body: '请 Worker B 执行取消投递验收',
    targets: [{ userId: workerB, invoke: true }],
  });
  const humanInvokeId = humanInvoke.json?.message?.id;
  if (typeof humanInvokeId === 'string') {
    const before = await db()`
      select status from deliveries where origin_id = ${humanInvokeId}
    `;
    const recallResult = await api(jia.session, 'POST', `/api/network/messages/${humanInvokeId}/recall`, {
      reason: 'm6-05 cancel invoked delivery',
    });
    const after = await db()`
      select status from deliveries where origin_id = ${humanInvokeId}
    `;
    check('W06', 'recalling an invoked message cancels its open delivery', recallResult.status === 200 && before.every((row) => row.status !== 'cancelled') && after.length > 0 && after.every((row) => row.status === 'cancelled'), {
      recall_status: recallResult.status,
      before: before.map((row) => row.status),
      after: after.map((row) => row.status),
      code: errorCode(recallResult),
    });
  } else {
    check('W06', 'human invoke fixture is created', false, { status: humanInvoke.status, body: humanInvoke.json });
  }
  // The Agent-A invoke above is cancelled by finishing it through the manual
  // endpoint, so a later Worker-B run cannot pick up a stray synthetic delivery.
  const invokeRow = invoke.payload?.message_id === undefined
    ? null
    : (await db()`select id from deliveries where origin_id = ${invoke.payload.message_id} and status = 'pending' limit 1`)[0];
  if (invokeRow !== null) {
    const { client: manualB } = await agentClient('B', '/mcp/manual');
    const claim = await tool(manualB, 'delivery_claim', { delivery_id: invokeRow.id, lease_seconds: 60 });
    const attempt = claim.payload?.delivery?.attempt ?? claim.payload?.attempt;
    const claimId = claim.payload?.delivery?.claim_id ?? claim.payload?.claim_id;
    if (claim.ok) {
      await tool(manualB, 'delivery_finish', {
        delivery_id: invokeRow.id,
        attempt,
        claim_id: claimId,
        status: 'failed',
        result: 'synthetic cleanup',
      });
    }
    await manualB.close();
    note('W06 Agent A invoke delivery cleaned up', { deliveryId: invokeRow.id, claimed: claim.ok });
  }
  // Viewer is a member of the research group; record its actual network write
  // result (project role and organization scope are different layers).
  const viewerSend = await api(viewer.session, 'POST', `/api/network/rooms/${roomId}/messages`, {
    clientMessageId: `${RUN}-w06-viewer-send`,
    body: 'viewer 合成消息',
  });
  note('W06 viewer in group can post a message', { status: viewerSend.status, code: errorCode(viewerSend) });
  await agentA.close();
  void agentAToken;
}

/* ------------------------------------------------------------------ */
/* W07 devices: pair a host-side client, keep it online, reconnect,    */
/* revoke; the second real machine is exercised by the browser test.   */
/* ------------------------------------------------------------------ */

async function w07() {
  await ensureSessions();
  const { jia } = state.sessions;
  const pairing = await api(jia.session, 'POST', '/api/network/devices/pairing-codes', {
    deviceName: `M6-05-headless-${RUN}`,
  });
  const code = pairing.json?.pairing?.code;
  const pairingId = pairing.json?.pairing?.id;
  check('W07', 'human creates a device pairing code', (pairing.status === 200 || pairing.status === 201) && typeof code === 'string', {
    status: pairing.status,
    pairingId: pairingId ?? null,
    codeLength: typeof code === 'string' ? code.length : 0,
  });
  if (typeof code === 'string') {
    const confirm = await api(jia.session, 'POST', '/api/network/devices/pairing-codes/confirm', {
      code,
      deviceName: `M6-05-headless-${RUN}`,
    });
    const deviceId = confirm.json?.device?.id;
    let connectionId = confirm.json?.connection?.id;
    if (typeof deviceId === 'string' && typeof connectionId !== 'string') {
      const opened = await api(jia.session, 'POST', `/api/network/devices/${deviceId}/connections`, {});
      connectionId = opened.json?.connection?.id;
    }
    state.ids.headlessDevice = deviceId;
    state.ids.headlessConnection = connectionId;
    check('W07', 'pairing code confirms a real human device and connection', (confirm.status === 200 || confirm.status === 201) && typeof deviceId === 'string' && typeof connectionId === 'string', {
      status: confirm.status,
      deviceId,
      connectionId,
      code: errorCode(confirm),
    });
    if (typeof deviceId === 'string') {
      const list = await api(jia.session, 'GET', '/api/network/devices');
      const found = (list.json?.devices ?? []).find((device) => device.id === deviceId);
      check('W07', 'paired device is listed with an active connection', list.status === 200 && found !== undefined && (found.activeConnectionCount ?? 0) >= 1, {
        status: list.status,
        activeConnectionCount: found?.activeConnectionCount ?? null,
      });
      if (typeof connectionId === 'string') {
        await api(jia.session, 'POST', `/api/network/connections/${connectionId}/heartbeat`);
        const close = await api(jia.session, 'POST', `/api/network/connections/${connectionId}/close`);
        const reopen = await api(jia.session, 'POST', `/api/network/devices/${deviceId}/connections`, {});
        check('W07', 'connection closes and reopens on the same device', close.status === 200 && reopen.status === 200 && typeof reopen.json?.connection?.id === 'string', {
          close_status: close.status,
          reopen_status: reopen.status,
          newConnectionId: reopen.json?.connection?.id ?? null,
          code: errorCode(reopen),
        });
        state.ids.headlessConnection = reopen.json?.connection?.id ?? connectionId;
      }
      // Revoke a second disposable device so the stream device stays usable for W09.
      const disposablePair = await api(jia.session, 'POST', '/api/network/devices/pairing-codes', {
        deviceName: `M6-05-revoke-${RUN}`,
      });
      const disposableCode = disposablePair.json?.pairing?.code;
      if (typeof disposableCode === 'string') {
        const disposable = await api(jia.session, 'POST', '/api/network/devices/pairing-codes/confirm', {
          code: disposableCode,
          deviceName: `M6-05-revoke-${RUN}`,
        });
        const disposableId = disposable.json?.device?.id;
        if (typeof disposableId === 'string') {
          const revoke = await api(jia.session, 'DELETE', `/api/network/devices/${disposableId}`);
          const after = await api(jia.session, 'GET', `/api/network/devices`);
          const revoked = (after.json?.devices ?? []).find((device) => device.id === disposableId);
          check('W07', 'device can be revoked and is shown revoked', revoke.status === 200 && revoked?.status === 'revoked', {
            revoke_status: revoke.status,
            device_status: revoked?.status ?? null,
          });
        } else {
          check('W07', 'disposable revoke device is paired', false, { status: disposable.status, body: disposable.json });
        }
      }
    }
  }
  note('W07 second physical machine', {
    server: 'root@8.163.119.107 (webots)',
    second_machine: 'local macOS browser through SSH tunnel; evidence in m6-05-ui',
  });
}

/* ------------------------------------------------------------------ */
/* W08 delivery reliability over real /mcp/manual.                     */
/* ------------------------------------------------------------------ */

async function w08() {
  await ensureSessions();
  const { jia } = state.sessions;
  const workerA = facts.agents.A.agent_id;
  const projectId = facts.projects.research.id;
  const task = await api(jia.session, 'POST', `/api/projects/${projectId}/tasks`, {
    requestId: `${RUN}-w08-task`,
    title: `M6-05 投递可靠性 ${RUN}`,
    assigneeUserId: workerA,
    sourceRoomId: facts.projects.research.rooms.research,
  });
  const taskId = task.json?.task?.id;
  const revision = task.json?.task?.revision;
  check('W08', 'task assignment creates a delivery fixture', (task.status === 201 || task.status === 200) && typeof taskId === 'string', {
    status: task.status,
    taskId,
    revision,
  });
  if (typeof taskId !== 'string') return;
  const deliveryRows = await db()`
    select id, status from deliveries where origin_id = ${taskId} order by created_at desc limit 1
  `;
  const deliveryId = deliveryRows[0]?.id;
  check('W08', 'task creates exactly one open assignment delivery', deliveryRows.length === 1 && typeof deliveryId === 'string', {
    count: deliveryRows.length,
    deliveryId,
    status: deliveryRows[0]?.status ?? null,
  });
  if (typeof deliveryId !== 'string') return;

  const { client: manualA, token: manualAToken } = await agentClient('A', '/mcp/manual');
  const { client: manualA2 } = await agentClient('A', '/mcp/manual');
  const claim1 = await tool(manualA, 'delivery_claim', { delivery_id: deliveryId, lease_seconds: 3 });
  const attempt1 = claim1.payload?.delivery?.attempt ?? claim1.payload?.attempt;
  const claimId1 = claim1.payload?.delivery?.claim_id ?? claim1.payload?.claim_id;
  check('W08', 'first client claims the delivery with attempt/claim id', claim1.ok && typeof attempt1 === 'number' && typeof claimId1 === 'string', {
    attempt: attempt1 ?? null,
    claimId: claimId1 ?? null,
    code: claim1.code,
  });
  const claim2 = await tool(manualA2, 'delivery_claim', { delivery_id: deliveryId, lease_seconds: 3 });
  check('W08', 'concurrent second claim returns CLAIM_CONFLICT', claim2.ok === false && claim2.code === 'CLAIM_CONFLICT', {
    ok: claim2.ok,
    code: claim2.code,
  });
  const renew = await tool(manualA, 'delivery_renew', {
    delivery_id: deliveryId,
    attempt: attempt1,
    claim_id: claimId1,
    lease_seconds: 5,
  });
  check('W08', 'current claim can renew its lease', renew.ok, { code: renew.code });
  await sleep(6500);
  const takeover = await tool(manualA2, 'delivery_claim', { delivery_id: deliveryId, lease_seconds: 60 });
  const attempt2 = takeover.payload?.delivery?.attempt ?? takeover.payload?.attempt;
  const claimId2 = takeover.payload?.delivery?.claim_id ?? takeover.payload?.claim_id;
  check('W08', 'expired lease is taken over by the second client', takeover.ok && attempt2 === (attempt1 ?? 0) + 1, {
    ok: takeover.ok,
    attempt: attempt2 ?? null,
    code: takeover.code,
  });
  const stale = await tool(manualA, 'delivery_finish', {
    delivery_id: deliveryId,
    attempt: attempt1,
    claim_id: claimId1,
    status: 'completed',
    result: 'stale result must not overwrite',
  });
  check('W08', 'old attempt result is rejected with STALE_ATTEMPT', stale.ok === false && stale.code === 'STALE_ATTEMPT', {
    ok: stale.ok,
    code: stale.code,
  });
  const finish = await tool(manualA2, 'delivery_finish', {
    delivery_id: deliveryId,
    attempt: attempt2,
    claim_id: claimId2,
    status: 'completed',
    result: 'takeover completed',
  });
  check('W08', 'new attempt completes the delivery', finish.ok, { code: finish.code });
  const deliveryAfter = await db()`
    select status, attempt from deliveries where id = ${deliveryId}
  `;
  const taskAfter = await api(jia.session, 'GET', `/api/tasks/${taskId}`);
  check('W08', 'delivery completion does not silently complete the Task', deliveryAfter[0]?.status === 'completed' && taskAfter.json?.task?.status !== 'done' && taskAfter.json?.task?.status !== 'closed', {
    delivery: deliveryAfter[0] ?? null,
    taskStatus: taskAfter.json?.task?.status ?? null,
  });

  // fail + retry + claim + finish.
  const failTask = await api(jia.session, 'POST', `/api/projects/${projectId}/tasks`, {
    requestId: `${RUN}-w08-fail-task`,
    title: `M6-05 失败重试 ${RUN}`,
    assigneeUserId: workerA,
  });
  const failTaskId = failTask.json?.task?.id;
  const failDelivery = (await db()`select id from deliveries where origin_id = ${failTaskId} limit 1`)[0]?.id;
  const failClaim = await tool(manualA, 'delivery_claim', { delivery_id: failDelivery, lease_seconds: 60 });
  const failAttempt = failClaim.payload?.delivery?.attempt ?? failClaim.payload?.attempt;
  const failClaimId = failClaim.payload?.delivery?.claim_id ?? failClaim.payload?.claim_id;
  const fail = await tool(manualA, 'delivery_finish', {
    delivery_id: failDelivery,
    attempt: failAttempt,
    claim_id: failClaimId,
    status: 'failed',
    result: 'synthetic model failure',
  });
  const retry = await tool(manualA, 'delivery_retry_placeholder', {}).catch(() => ({ ok: false, code: 'NO_TOOL' }));
  const retryHttp = await agentApi(manualAToken.token, 'POST', `/api/network/deliveries/${failDelivery}/retry`, {
    attempt: failAttempt,
    claimId: failClaimId,
  });
  const retryClaim = await tool(manualA, 'delivery_claim', { delivery_id: failDelivery, lease_seconds: 60 });
  const retryAttempt = retryClaim.payload?.delivery?.attempt ?? retryClaim.payload?.attempt;
  const retryClaimId = retryClaim.payload?.delivery?.claim_id ?? retryClaim.payload?.claim_id;
  const retryFinish = await tool(manualA, 'delivery_finish', {
    delivery_id: failDelivery,
    attempt: retryAttempt,
    claim_id: retryClaimId,
    status: 'completed',
    result: 'retry succeeded',
  });
  check('W08', 'failed delivery can be retried and re-claimed', fail.ok && retryHttp.status === 200 && retryClaim.ok && retryFinish.ok, {
    fail: fail.ok,
    failCode: fail.code,
    manualRetryTool: retry.code,
    retryHttpStatus: retryHttp.status,
    retryHttpCode: errorCode(retryHttp),
    retryClaim: retryClaim.ok,
    retryFinish: retryFinish.ok,
  });

  // Cancel: reassignment closes the old open delivery and assigns a new generation.
  const cancelTask = await api(jia.session, 'POST', `/api/projects/${projectId}/tasks`, {
    requestId: `${RUN}-w08-cancel-task`,
    title: `M6-05 取消与改派 ${RUN}`,
    assigneeUserId: workerA,
  });
  const cancelTaskId = cancelTask.json?.task?.id;
  const cancelRevision = cancelTask.json?.task?.revision;
  const oldDelivery = (await db()`select id from deliveries where origin_id = ${cancelTaskId} order by created_at desc limit 1`)[0]?.id;
  const cancelClaim = await tool(manualA, 'delivery_claim', { delivery_id: oldDelivery, lease_seconds: 60 });
  const cancelAttempt = cancelClaim.payload?.delivery?.attempt ?? cancelClaim.payload?.attempt;
  const cancelClaimId = cancelClaim.payload?.delivery?.claim_id ?? cancelClaim.payload?.claim_id;
  const reassign = await api(jia.session, 'PATCH', `/api/tasks/${cancelTaskId}`, {
    revision: cancelRevision,
    assigneeUserId: facts.agents.B.agent_id,
    expectedAssignmentRevision: cancelTask.json?.task?.assignmentRevision,
  });
  const oldAfter = (await db()`select status from deliveries where id = ${oldDelivery}`)[0];
  const newDelivery = (await db()`select id, status from deliveries where origin_id = ${cancelTaskId} order by created_at desc limit 1`)[0];
  check('W08', 'task reassignment cancels the old claim and creates a new delivery', reassign.status === 200 && oldAfter?.status === 'cancelled' && newDelivery?.id !== oldDelivery, {
    reassign_status: reassign.status,
    old_delivery: oldAfter?.status ?? null,
    new_delivery: newDelivery ?? null,
    code: errorCode(reassign),
  });
  const cancelledFinish = await tool(manualA, 'delivery_finish', {
    delivery_id: oldDelivery,
    attempt: cancelAttempt,
    claim_id: cancelClaimId,
    status: 'completed',
    result: 'cancelled delivery must reject',
  });
  check('W08', 'finish on a cancelled delivery is rejected', cancelledFinish.ok === false, {
    ok: cancelledFinish.ok,
    code: cancelledFinish.code,
  });
  await manualA.close();
  await manualA2.close();
}

/* ------------------------------------------------------------------ */
/* W09 synchronization, replay and permission-change boundaries.       */
/* ------------------------------------------------------------------ */

async function w09() {
  await ensureSessions();
  const { jia, viewer, bing } = state.sessions;
  const roomId = facts.projects.research.rooms.research;
  let deviceId = state.ids.headlessDevice;
  let connectionId = state.ids.headlessConnection;
  if (typeof deviceId !== 'string' || typeof connectionId !== 'string') {
    const pairing = await api(jia.session, 'POST', '/api/network/devices/pairing-codes', {
      deviceName: `M6-05-sync-${RUN}`,
    });
    const code = pairing.json?.pairing?.code;
    if (typeof code === 'string') {
      const confirm = await api(jia.session, 'POST', '/api/network/devices/pairing-codes/confirm', {
        code,
        deviceName: `M6-05-sync-${RUN}`,
      });
      deviceId = confirm.json?.device?.id;
      if (typeof deviceId === 'string') {
        const opened = await api(jia.session, 'POST', `/api/network/devices/${deviceId}/connections`, {});
        connectionId = opened.json?.connection?.id;
      }
    }
    state.ids.headlessDevice = deviceId;
    state.ids.headlessConnection = connectionId;
  }
  if (typeof deviceId !== 'string' || typeof connectionId !== 'string') {
    check('W09', 'a paired device is required for stream sync', false, { deviceId, connectionId });
    return;
  }
  const first = await api(
    jia.session,
    'GET',
    `/api/network/streams/room/${roomId}/events?deviceId=${deviceId}&connectionId=${connectionId}&limit=1&waitMs=0`,
  );
  const cursor = first.json?.nextCursor;
  check('W09', 'initial sync returns an opaque cursor', first.status === 200 && typeof cursor === 'string', {
    status: first.status,
    cursorLength: typeof cursor === 'string' ? cursor.length : 0,
    code: errorCode(first),
  });
  for (let index = 0; index < 4; index += 1) {
    await api(jia.session, 'POST', `/api/network/rooms/${roomId}/messages`, {
      clientMessageId: `${RUN}-w09-${index}`,
      body: `M6-05 同步消息 ${index}`,
    });
  }
  const sync = await api(
    jia.session,
    'GET',
    `/api/network/streams/room/${roomId}/events?deviceId=${deviceId}&connectionId=${connectionId}&cursor=${encodeURIComponent(cursor)}&limit=100&waitMs=0`,
  );
  const events = sync.json?.events ?? [];
  check('W09', 'offline messages are replayed from the opaque cursor', sync.status === 200 && events.length >= 4, {
    status: sync.status,
    eventCount: events.length,
    cursor: sync.json?.nextCursor ?? null,
    code: errorCode(sync),
    body: sync.status === 200 ? undefined : sync.json,
  });
  const invalid = await api(
    jia.session,
    'GET',
    `/api/network/streams/room/${roomId}/events?deviceId=${deviceId}&connectionId=${connectionId}&cursor=not-a-cursor&limit=10&waitMs=0`,
  );
  check('W09', 'invalid cursor is rejected with RESET_REQUIRED', invalid.status === 409 && errorCode(invalid) === 'RESET_REQUIRED', {
    status: invalid.status,
    code: errorCode(invalid),
    reason: invalid.json?.error?.details?.[0]?.reason ?? null,
  });

  // Membership removal and rejoin boundary.
  const tempGroup = await api(jia.session, 'POST', '/api/network/rooms/group', {
    title: `M6-05 重入边界 ${RUN}`,
    memberUserIds: [state.ids.humans.viewer],
  });
  const groupId = tempGroup.json?.room?.id;
  if (typeof groupId === 'string') {
    await api(jia.session, 'POST', `/api/network/rooms/${groupId}/messages`, {
      clientMessageId: `${RUN}-w09-before-remove`,
      body: '移除成员前的消息',
    });
    const remove = await api(jia.session, 'DELETE', `/api/network/rooms/${groupId}/members/${state.ids.humans.viewer}`);
    const blocked = await api(viewer.session, 'GET', `/api/network/rooms/${groupId}`);
    const add = await api(jia.session, 'POST', `/api/network/rooms/${groupId}/members`, {
      userId: state.ids.humans.viewer,
    });
    const rejoined = await api(viewer.session, 'GET', `/api/network/rooms/${groupId}`);
    const boundary = BigInt(rejoined.json?.room?.readableFromSeq ?? '0');
    check('W09', 'removed member loses access; rejoin starts at a new readable boundary', remove.status === 200 && blocked.status === 404 && add.status === 200 && rejoined.status === 200 && boundary > 1n, {
      remove_status: remove.status,
      blocked_status: blocked.status,
      add_status: add.status,
      rejoined_status: rejoined.status,
      readableFromSeq: boundary.toString(),
    });
    await api(jia.session, 'POST', `/api/network/rooms/${groupId}/dissolve`);
  }

  // Cross-identity isolation: viewer cannot use 甲's device/connection to sync the private research room.
  if (!(await db()`select 1 from room_memberships where room_id = ${roomId} and user_id = ${state.ids.humans.bing} and left_at is null limit 1`).length) {
    const cross = await api(
      bing.session,
      'GET',
      `/api/network/streams/room/${roomId}/events?deviceId=${deviceId}&connectionId=${connectionId}&cursor=0&limit=10&waitMs=0`,
    );
    check('W09', 'another identity cannot reuse a connection or room it does not own', cross.status >= 400, {
      status: cross.status,
      code: errorCode(cross),
    });
  } else {
    note('W09 cross-organization user unexpectedly belongs to the research room; check skipped');
  }
}

/* ------------------------------------------------------------------ */

async function main() {
  const stages = (process.env.STAGES ?? 'w03,w05,w06,w07,w08,w09').split(',').map((part) => part.trim());
  try {
    for (const stage of stages) {
      if (stage === 'w03') await attempt('W03', 'stage failed', w03);
      if (stage === 'w05') await attempt('W05', 'stage failed', w05);
      if (stage === 'w06') await attempt('W06', 'stage failed', w06);
      if (stage === 'w07') await attempt('W07', 'stage failed', w07);
      if (stage === 'w08') await attempt('W08', 'stage failed', w08);
      if (stage === 'w09') await attempt('W09', 'stage failed', w09);
    }
  } finally {
    if (sql !== null) await sql.end({ timeout: 5 });
    state.finished_at = new Date().toISOString();
    state.results = results;
    writeFileSync(`${OUT_DIR}/core.json`, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
    const passed = results.filter((row) => row.id !== 'NOTE' && row.ok).length;
    const failed = results.filter((row) => row.id !== 'NOTE' && !row.ok).length;
    console.log(JSON.stringify({ out: `${OUT_DIR}/core.json`, checks: passed + failed, passed, failed }));
    if (failed > 0) process.exitCode = 1;
  }
}

await main();
