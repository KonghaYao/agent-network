import { readFileSync, writeFileSync, existsSync, chmodSync } from 'node:fs';

const env = Object.fromEntries(
  readFileSync(process.env.M2M_ENV || '/tmp/wbnext-logto/m2m.env', 'utf8').split('\n').filter(Boolean).map((l) => {
    const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1)];
  })
);
const API = env.LOGTO_M2M_API_BASE;

const RESOURCE_NAME = 'WeBots API';
const RESOURCE_INDICATOR = 'https://v2.net.peri-code.dev/api';
const SCOPES = [
  ['network:read', 'Read messages, rooms and contacts'],
  ['network:write', 'Send messages and manage rooms'],
  ['task:read', 'Read tasks'],
  ['task:write', 'Create and update tasks'],
  ['file:read', 'Read files'],
  ['file:write', 'Upload and delete files'],
];
const READ_SCOPES = ['network:read', 'task:read', 'file:read'];
const ALL_SCOPES = SCOPES.map(([n]) => n);
const ROLE_SCOPES = {
  Owner: ALL_SCOPES,
  Admin: ALL_SCOPES,
  Member: ALL_SCOPES,
  Viewer: READ_SCOPES,
};
const ROLE_TYPE = process.env.ROLE_TYPE || 'User';
const ORG_NAME = 'WeBots V2 Demo';
const AGENT_APPS = ['WeBots V2 Agent A', 'WeBots V2 Agent B'];

async function token() {
  const res = await fetch(env.LOGTO_M2M_TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: env.LOGTO_M2M_APP_ID,
      client_secret: env.LOGTO_M2M_APP_SECRET,
      resource: env.LOGTO_M2M_RESOURCE,
      scope: env.LOGTO_M2M_SCOPE,
    }),
  });
  const j = await res.json();
  if (!j.access_token) throw new Error(`token failed ${res.status}`);
  return j.access_token;
}
const AT = await token();
const api = async (method, path, body) => {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { authorization: `Bearer ${AT}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  return { status: res.status, json };
};
const step = (msg) => console.log(msg);

// ---------- 1. API resource ----------
let resources = (await api('GET', '/resources?includeScopes=true&page=1&page_size=100')).json;
let resource = resources.find((r) => r.indicator === RESOURCE_INDICATOR);
if (!resource) {
  const r = await api('POST', '/resources', { name: RESOURCE_NAME, indicator: RESOURCE_INDICATOR, accessTokenTtl: 3600 });
  if (r.status !== 200 && r.status !== 201) throw new Error(`create resource ${r.status} ${JSON.stringify(r.json)}`);
  resource = r.json;
  step(`resource: CREATED ${resource.name} id=${resource.id}`);
} else {
  step(`resource: EXISTS ${resource.name} id=${resource.id}`);
}

// ---------- 2. scopes ----------
let scopes = (await api('GET', `/resources/${resource.id}/scopes?page=1&page_size=100`)).json;
const scopeIdByName = {};
for (const [name, description] of SCOPES) {
  let s = scopes.find((x) => x.name === name);
  if (!s) {
    const r = await api('POST', `/resources/${resource.id}/scopes`, { name, description });
    if (r.status !== 200 && r.status !== 201) throw new Error(`create scope ${name} ${r.status} ${JSON.stringify(r.json)}`);
    s = r.json;
    step(`scope: CREATED ${name}`);
  } else {
    step(`scope: EXISTS ${name}`);
  }
  scopeIdByName[name] = s.id;
}

// ---------- 3. organization roles ----------
let roles = (await api('GET', '/organization-roles?page=1&page_size=100')).json;
for (const [roleName, scopeNames] of Object.entries(ROLE_SCOPES)) {
  const scopeIds = scopeNames.map((n) => scopeIdByName[n]);
  let role = roles.find((r) => r.name === roleName);
  if (!role) {
    const r = await api('POST', '/organization-roles', {
      name: roleName,
      description: `WeBots V2 organization role ${roleName}`,
      type: ROLE_TYPE,
      organizationScopeIds: [],
      resourceScopeIds: scopeIds,
    });
    if (r.status !== 200 && r.status !== 201) throw new Error(`create role ${roleName} ${r.status} ${JSON.stringify(r.json)}`);
    role = r.json;
    step(`org role: CREATED ${roleName} type=${role.type} scopes=${scopeNames.length}`);
  } else {
    const current = (role.resourceScopes || []).map((s) => s.name).sort();
    const want = [...scopeNames].sort();
    if (current.join(',') !== want.join(',')) {
      const r = await api('PUT', `/organization-roles/${role.id}/resource-scopes`, { scopeIds });
      step(`org role: UPDATED ${roleName} scopes=${scopeNames.length} status=${r.status}`);
    } else {
      step(`org role: EXISTS ${roleName} type=${role.type} scopes=${current.length}`);
    }
  }
}

// ---------- 4. organization ----------
let orgs = (await api('GET', '/organizations?page=1&page_size=100')).json;
let org = orgs.find((o) => o.name === ORG_NAME);
if (!org) {
  const r = await api('POST', '/organizations', { name: ORG_NAME, description: 'WeBots V2 demo organization (M1 bootstrap)' });
  if (r.status !== 200 && r.status !== 201) throw new Error(`create org ${r.status} ${JSON.stringify(r.json)}`);
  org = r.json;
  step(`organization: CREATED ${org.name} id=${org.id}`);
} else {
  step(`organization: EXISTS ${org.name} id=${org.id}`);
}

// ---------- 5. agent M2M apps ----------
let apps = (await api('GET', '/applications?page=1&page_size=100')).json;
const agentCreds = [];
for (const name of AGENT_APPS) {
  let app = apps.find((a) => a.name === name && a.type === 'MachineToMachine');
  if (!app) {
    const r = await api('POST', '/applications', {
      name,
      type: 'MachineToMachine',
      description: 'WeBots V2 demo agent (M1 bootstrap)',
    });
    if (r.status !== 200 && r.status !== 201) throw new Error(`create app ${name} ${r.status} ${JSON.stringify(r.json)}`);
    app = r.json;
    step(`agent app: CREATED ${name} id=${app.id}`);
    agentCreds.push({ name, id: app.id, secret: r.json.secret });
  } else {
    step(`agent app: EXISTS ${name} id=${app.id}`);
    agentCreds.push({ name, id: app.id, secret: null });
  }
}

// persist agent creds (only newly created ones have a plaintext secret)
const file = process.env.AGENT_ENV_OUT || '/opt/webots-next-runtime/logto-agents.env';
let existing = existsSync(file) ? readFileSync(file, 'utf8') : '';
const lines = existing.split('\n').filter(Boolean);
for (const [i, a] of agentCreds.entries()) {
  if (!a.secret) continue;
  const prefix = `AGENT_${i + 1}`;
  const kept = lines.filter((l) => !l.startsWith(`${prefix}_`));
  kept.push(`${prefix}_NAME=${a.name}`, `${prefix}_APP_ID=${a.id}`, `${prefix}_APP_SECRET=${a.secret}`);
  existing = kept.join('\n');
}
if (existing && !existing.endsWith('\n')) existing += '\n';
writeFileSync(file, existing, { mode: 0o600 });
chmodSync(file, 0o600);
step(`agent creds file: ${file} (0600), entries with new secret: ${agentCreds.filter((a) => a.secret).length}`);

// ---------- 6. M2M role for agents (Logto requires MachineToMachine type for apps) ----------
roles = (await api('GET', '/organization-roles?page=1&page_size=100')).json;
let agentRole = roles.find((r) => r.name === 'Agent');
const allScopeIds = ALL_SCOPES.map((n) => scopeIdByName[n]);
if (!agentRole) {
  const r = await api('POST', '/organization-roles', {
    name: 'Agent',
    description: 'WeBots V2 organization role for machine-to-machine agent apps',
    type: 'MachineToMachine',
    organizationScopeIds: [],
    resourceScopeIds: allScopeIds,
  });
  if (r.status !== 200 && r.status !== 201) throw new Error(`create agent role ${r.status} ${JSON.stringify(r.json)}`);
  agentRole = r.json;
  step(`org role: CREATED Agent type=MachineToMachine scopes=${ALL_SCOPES.length}`);
} else {
  step(`org role: EXISTS Agent type=${agentRole.type}`);
}

// ---------- 7. associate agents with org + role ----------
for (const a of agentCreds) {
  const r = await api('POST', `/organizations/${org.id}/applications`, { applicationIds: [a.id] });
  step(`org membership: ${a.name} status=${r.status}`);
}
const roleAssign = await api('POST', `/organizations/${org.id}/applications/roles`, {
  applicationIds: agentCreds.map((a) => a.id),
  organizationRoleIds: [agentRole.id],
});
step(`org role assign (Agent -> both agent apps): status=${roleAssign.status}`);

// ---------- 8. agent secrets ----------
for (const [i, a] of agentCreds.entries()) {
  if (a.secret) continue;
  const list = (await api('GET', `/applications/${a.id}/secrets`)).json;
  const existingSecret = Array.isArray(list) ? list.find((s) => s.name === 'bootstrap') : null;
  if (existingSecret) { step(`agent secret: EXISTS ${a.name}`); continue; }
  const r = await api('POST', `/applications/${a.id}/secrets`, { name: 'bootstrap' });
  if (r.status !== 200 && r.status !== 201) throw new Error(`create secret ${a.name} ${r.status} ${JSON.stringify(r.json)}`);
  a.secret = r.json.value;
  step(`agent secret: CREATED ${a.name}`);
  const prefix = `AGENT_${i + 1}`;
  const kept = lines.filter((l) => !l.startsWith(`${prefix}_`));
  kept.push(`${prefix}_NAME=${a.name}`, `${prefix}_APP_ID=${a.id}`, `${prefix}_APP_SECRET=${a.secret}`);
  lines.length = 0;
  lines.push(...kept);
  writeFileSync(file, lines.join('\n') + '\n', { mode: 0o600 });
  chmodSync(file, 0o600);
}
step(`agent creds file: ${file} (0600)`);
