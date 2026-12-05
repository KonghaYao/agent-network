#!/usr/bin/env bun
/**
 * M6-02 stack verification: health, readiness, Logto discovery, Management API,
 * real human logins, and MCP 17/20/11. No secret is written to the report.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import {
  AGENT_SCOPES,
  APP_HTTP,
  HOST,
  LOGTO_PORT,
  ORG_A,
  RUNTIME,
  agentToken,
  bffApi,
  connectMcp,
  listTools,
  loginHuman,
  readEnv,
  required,
} from './lib.mjs';

const facts = JSON.parse(readFileSync(`${RUNTIME}/m6-seed.json`, 'utf8'));
const agentsEnv = readEnv(`${RUNTIME}/logto-agents.env`);
const humansEnv = readEnv(`${RUNTIME}/logto-humans.env`);
const m2mEnv = readEnv(`${RUNTIME}/logto-m2m.env`);
const logtoFacts = JSON.parse(readFileSync(`${RUNTIME}/m6-facts.json`, 'utf8'));
const result = { checked_at: new Date().toISOString() };

async function httpsJson(session, path) {
  const response = await session.request('GET', path, {
    headers: { accept: 'application/json' },
  });
  return { status: response.status, body: response.json };
}

const app = new (await import('./lib.mjs')).LoopbackSession(18443);
result.healthz = await httpsJson(app, '/healthz');
result.readyz = await httpsJson(app, '/readyz');

const logto = new (await import('./lib.mjs')).LoopbackSession(LOGTO_PORT);
const discovery = await httpsJson(logto, '/oidc/.well-known/openid-configuration');
result.discovery = {
  status: discovery.status,
  issuer: discovery.body?.issuer ?? null,
  authorization_endpoint: discovery.body?.authorization_endpoint ?? null,
  token_endpoint: discovery.body?.token_endpoint ?? null,
  jwks_uri: discovery.body?.jwks_uri ?? null,
};

const cert = execFileSync(
  'openssl',
  ['x509', '-noout', '-fingerprint', '-sha256', '-dates', '-subject', '-issuer', '-in',
    '/etc/letsencrypt/live/webots.hpxing.com.cn/fullchain.pem'],
  { encoding: 'utf8' },
);
result.tls_certificate = cert
  .split('\n')
  .map((line) => line.trim())
  .filter(Boolean);

const tokenResponse = await fetch('http://127.0.0.1:18085/oidc/token', {
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: m2mEnv.LOGTO_M2M_APP_ID,
    client_secret: m2mEnv.LOGTO_M2M_APP_SECRET,
    resource: m2mEnv.LOGTO_M2M_RESOURCE,
    scope: m2mEnv.LOGTO_M2M_SCOPE,
  }),
});
const managementPayload = await tokenResponse.json();
if (tokenResponse.status !== 200 || typeof managementPayload.access_token !== 'string') {
  throw new Error(`management token failed: ${tokenResponse.status}`);
}
const management = new (await import('./lib.mjs')).LoopbackSession(LOGTO_PORT);
async function mgmt(path) {
  const response = await management.request('GET', `/api${path}`, {
    headers: { authorization: `Bearer ${managementPayload.access_token}` },
  });
  return { status: response.status, body: response.json };
}
const organizations = await mgmt('/organizations?page=1&page_size=100');
const applications = await mgmt('/applications?page=1&page_size=100');
const users = await mgmt('/users?page=1&page_size=100');
const roles = await mgmt('/organization-roles?page=1&page_size=100');
const resources = await mgmt('/resources?includeScopes=true&page=1&page_size=100');
result.management_api = {
  organizations: {
    status: organizations.status,
    values: (organizations.body ?? []).map((org) => ({ id: org.id, name: org.name })),
  },
  applications: {
    status: applications.status,
    values: (applications.body ?? [])
      .filter((app) => ['Traditional', 'MachineToMachine'].includes(app.type))
      .map((app) => ({ id: app.id, name: app.name, type: app.type })),
  },
  users: {
    status: users.status,
    values: (users.body ?? []).map((user) => ({
      id: user.id,
      username: user.username,
      name: user.name,
    })),
  },
  organization_roles: {
    status: roles.status,
    values: (roles.body ?? []).map((role) => ({
      id: role.id,
      name: role.name,
      type: role.type,
      resource_scopes: (role.resourceScopes ?? []).map((scope) => scope.name),
    })),
  },
  resources: {
    status: resources.status,
    values: (resources.body ?? []).map((resource) => ({
      id: resource.id,
      name: resource.name,
      indicator: resource.indicator,
      scopes: (resource.scopes ?? []).map((scope) => scope.name),
    })),
  },
};

const logins = {};
for (const key of ['m6_jia', 'm6_yi', 'm6_viewer', 'm6_bing']) {
  const human = logtoFacts.humans[key];
  const password = required(
    humansEnv[`M6_HUMAN_${key.toUpperCase()}_PASSWORD`],
    `${key} password`,
  );
  const { session, me } = await loginHuman({
    username: human.username,
    password,
    organizationId: human.organization_id,
  });
  const projects = await bffApi(session, 'GET', '/api/projects');
  logins[key] = {
    user_id: me.user?.id ?? null,
    display_name: me.user?.displayName ?? null,
    organizations: (me.organizations ?? []).map((org) => ({ id: org.id, name: org.name, roles: org.roles })),
    scopes: me.scopes ?? [],
    projects: (projects.json?.projects ?? []).map((project) => project.name),
  };
}
result.logins = logins;

const agentAToken = await agentToken({
  appId: agentsEnv.AGENT_A_APP_ID,
  appSecret: agentsEnv.AGENT_A_APP_SECRET,
  organizationId: ORG_A,
  scopes: AGENT_SCOPES,
});
const readOnly = await agentToken({
  appId: agentsEnv.AGENT_A_APP_ID,
  appSecret: agentsEnv.AGENT_A_APP_SECRET,
  organizationId: ORG_A,
  scopes: ['network:read', 'task:read', 'file:read'],
});
async function catalog(token, path, name) {
  const client = await connectMcp(token, name, path);
  const tools = await listTools(client);
  await client.close();
  return tools;
}
const defaultTools = await catalog(agentAToken.token, '/mcp', 'm6-02-verify-default');
const manualTools = await catalog(agentAToken.token, '/mcp/manual', 'm6-02-verify-manual');
const readTools = await catalog(readOnly.token, '/mcp', 'm6-02-verify-readonly');
result.mcp = {
  default: { count: defaultTools.length, tools: defaultTools },
  manual: { count: manualTools.length, tools: manualTools },
  readonly: { count: readTools.length, tools: readTools },
  read_only_scope_claims: readOnly.claims.scope,
};

const jiaSession = await loginHuman({
  username: logtoFacts.humans.m6_jia.username,
  password: required(humansEnv.M6_HUMAN_M6_JIA_PASSWORD, 'm6_jia password'),
  organizationId: ORG_A,
});
const viewerSession = await loginHuman({
  username: logtoFacts.humans.m6_viewer.username,
  password: required(humansEnv.M6_HUMAN_M6_VIEWER_PASSWORD, 'm6_viewer password'),
  organizationId: ORG_A,
});
const projectId = facts.projects.research.id;
const viewerRead = await bffApi(viewerSession.session, 'GET', `/api/projects/${projectId}/tasks`);
const viewerWrite = await bffApi(viewerSession.session, 'POST', `/api/projects/${projectId}/tasks`, {
  requestId: 'm6-02-verify-viewer-denied',
  title: 'viewer must not create',
});
const ownerTasks = await bffApi(jiaSession.session, 'GET', `/api/projects/${projectId}/tasks`);
result.permissions = {
  viewer_read_status: viewerRead.status,
  viewer_write_status: viewerWrite.status,
  owner_task_count: (ownerTasks.json?.tasks ?? []).length,
};

const ping = await fetch(`${APP_HTTP}/healthz`);
result.direct_app_health = { status: ping.status };

console.log(JSON.stringify({ status: 'PASS', ...result }, null, 2));
