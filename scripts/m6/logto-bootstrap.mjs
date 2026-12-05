#!/usr/bin/env bun
/**
 * M6 Logto 1.46 bootstrap (fresh wbnext-m6 instance).
 *
 * Runs on the target host. The M6 nginx endpoints are loopback-only because
 * the cloud security group blocks 18443/18444; every request therefore opens
 * a TLS connection to 127.0.0.1 while keeping the public Host/SNI.
 *
 * Creates:
 *   - first OSS admin user (admin tenant) and a Management API M2M app
 *   - WeBots API resource + 6 scopes
 *   - Owner/Admin/Member/Viewer (User) and Agent (MachineToMachine) org roles
 *   - organizations A/B, four human users, two Agent M2M apps, Web app
 *
 * Secrets are written only to 0600 files under /opt/webots-next-m6 and never
 * printed. Re-running reuses existing objects and secrets.
 */
import https from 'node:https';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';

const HOST = process.env.M6_TLS_HOST ?? 'webots.hpxing.com.cn';
const APP_PORT = Number(process.env.M6_APP_PORT ?? 18443);
const LOGTO_PORT = Number(process.env.M6_LOGTO_PORT ?? 18444);
const ADMIN_PORT = Number(process.env.M6_ADMIN_PORT ?? 18445);
const RUNTIME = process.env.M6_RUNTIME ?? '/opt/webots-next-m6';
const ADMIN_ENV = `${RUNTIME}/logto-admin.env`;
const M2M_ENV = `${RUNTIME}/logto-m2m.env`;
const WEB_ENV = `${RUNTIME}/logto-web.env`;
const AGENT_ENV = `${RUNTIME}/logto-agents.env`;
const FACTS_ENV = `${RUNTIME}/m6-facts.env`;
const HUMAN_ENV = `${RUNTIME}/logto-humans.env`;

const APP_ORIGIN = `https://${HOST}:${APP_PORT}`;
const ISSUER = `https://${HOST}:${LOGTO_PORT}/oidc`;
const ADMIN_ISSUER = `https://${HOST}:${ADMIN_PORT}/oidc`;
const MANAGEMENT_INDICATOR = 'https://default.logto.app/api';
const API_RESOURCE = 'https://v2.net.peri-code.dev/api';

const SCOPES = [
  ['network:read', 'Read messages, rooms and contacts'],
  ['network:write', 'Send messages and manage rooms'],
  ['task:read', 'Read tasks'],
  ['task:write', 'Create and update tasks'],
  ['file:read', 'Read files'],
  ['file:write', 'Upload and delete files'],
];
const ALL_SCOPES = SCOPES.map(([name]) => name);
const READ_SCOPES = ['network:read', 'task:read', 'file:read'];
const HUMAN_ROLES = {
  Owner: ALL_SCOPES,
  Admin: ALL_SCOPES,
  Member: ALL_SCOPES,
  Viewer: READ_SCOPES,
};
const AGENT_ROLE = 'Agent';

const ORG_A_NAME = 'WeBots V2 Demo';
const ORG_B_NAME = 'WeBots V2 Isolation';
const HUMAN_USERS = [
  {
    id: 'm6_jia',
    username: 'm6_jia',
    name: '甲',
    email: 'm6-jia@example.invalid',
    org: 'A',
    role: 'Owner',
  },
  {
    id: 'm6_yi',
    username: 'm6_yi',
    name: '乙',
    email: 'm6-yi@example.invalid',
    org: 'A',
    role: 'Member',
  },
  {
    id: 'm6_viewer',
    username: 'm6_viewer',
    name: 'viewer',
    email: 'm6-viewer@example.invalid',
    org: 'A',
    // The BFF requests all six API scopes at login; an org Viewer (read-only)
    // cannot complete the refresh-token exchange. The human is an org Member
    // and gets the local project role `viewer` in M6-02, which enforces
    // read-only project/board/file writes.
    role: 'Member',
    projectRole: 'viewer',
  },
  {
    id: 'm6_bing',
    username: 'm6_bing',
    name: '丙',
    email: 'm6-bing@example.invalid',
    org: 'B',
    role: 'Owner',
  },
];
const AGENT_APPS = [
  { key: 'A', name: 'WeBots M6 Agent A', org: 'A' },
  { key: 'B', name: 'WeBots M6 Agent B', org: 'B' },
];
const WEB_APP_NAME = 'WeBots V2 Web M6';

const steps = [];
function step(name, detail) {
  steps.push({ name, ...(detail === undefined ? {} : { detail }) });
  console.log(`${name}${detail === undefined ? '' : ` ${JSON.stringify(detail)}`}`);
}

function parseEnv(text) {
  return Object.fromEntries(
    text
      .split('\n')
      .filter((line) => line.length > 0 && !line.startsWith('#') && line.includes('='))
      .map((line) => {
        const index = line.indexOf('=');
        return [line.slice(0, index), line.slice(index + 1)];
      }),
  );
}

function readEnvIfPresent(path) {
  return existsSync(path) ? parseEnv(readFileSync(path, 'utf8')) : {};
}

function writeEnv(path, values) {
  const body = Object.entries(values)
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');
  writeFileSync(path, `${body}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
}

function b64url(buffer) {
  return buffer
    .toString('base64')
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
}

function generatedPassword() {
  return `${b64url(randomBytes(24))}Aa1!`;
}

class LoopbackSession {
  constructor(port) {
    this.port = port;
    this.cookies = new Map();
  }

  cloneForPort(port) {
    const session = new LoopbackSession(port);
    session.cookies = new Map(this.cookies);
    return session;
  }

  async request(method, path, options = {}) {
    const payload =
      options.body === undefined
        ? undefined
        : typeof options.body === 'string'
          ? options.body
          : JSON.stringify(options.body);
    const cookie = [...this.cookies].map(([key, value]) => `${key}=${value}`).join('; ');
    const headers = {
      Host: `${HOST}:${this.port}`,
      accept: 'application/json',
      ...(cookie ? { cookie } : {}),
      ...(payload === undefined
        ? {}
        : {
            'content-type': 'application/json',
            'content-length': String(Buffer.byteLength(payload)),
          }),
      ...(options.headers ?? {}),
    };
    return new Promise((resolve, reject) => {
      const request = https.request(
        { host: '127.0.0.1', port: this.port, method, path, servername: HOST, headers },
        (response) => {
          let text = '';
          response.setEncoding('utf8');
          response.on('data', (chunk) => {
            text += chunk;
          });
          response.on('end', () => {
            for (const raw of response.headers['set-cookie'] ?? []) {
              const [pair] = raw.split(';');
              const index = pair.indexOf('=');
              const key = pair.slice(0, index);
              const value = pair.slice(index + 1);
              if (value === '') this.cookies.delete(key);
              else this.cookies.set(key, value);
            }
            let json = null;
            try {
              json = text.length === 0 ? null : JSON.parse(text);
            } catch {
              json = null;
            }
            resolve({ status: response.statusCode ?? 0, headers: response.headers, text, json });
          });
        },
      );
      request.on('error', reject);
      if (payload !== undefined) request.write(payload);
      request.end();
    });
  }
}

function expect(result, statuses, action) {
  if (!statuses.includes(result.status)) {
    const body = result.text.slice(0, 600);
    throw new Error(`${action} failed: ${result.status} ${body}`);
  }
  return result.json;
}

/* ------------------------------------------------------------------ */
/* 1. Admin (admin tenant)                                             */
/* ------------------------------------------------------------------ */

function loadOrCreateAdmin() {
  const existing = readEnvIfPresent(ADMIN_ENV);
  if (existing.LOGTO_ADMIN_USERNAME && existing.LOGTO_ADMIN_PASSWORD) return existing;
  const values = {
    LOGTO_ADMIN_USERNAME: 'webots_admin',
    LOGTO_ADMIN_PASSWORD: generatedPassword(),
  };
  writeEnv(ADMIN_ENV, values);
  return values;
}

async function adminManagementToken() {
  const admin = loadOrCreateAdmin();
  const redirectUri = `https://${HOST}:${ADMIN_PORT}/console/callback`;
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash('sha256').update(verifier).digest());
  const state = randomUUID();
  const session = new LoopbackSession(ADMIN_PORT);
  const authQuery = new URLSearchParams({
    client_id: 'admin-console',
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'openid profile email all',
    state,
    nonce: randomUUID(),
    code_challenge: challenge,
    code_challenge_method: 'S256',
  });
  authQuery.append('resource', MANAGEMENT_INDICATOR);
  const auth = await session.request('GET', `/oidc/auth?${authQuery}`, {
    headers: { accept: 'text/html' },
  });
  expect(auth, [303], 'admin authorization request');

  await session.request('PUT', '/api/experience', {
    body: { interactionEvent: 'Register' },
  });
  let verification = await session.request(
    'POST',
    '/api/experience/verification/new-password-identity',
    {
      body: {
        identifier: { type: 'username', value: admin.LOGTO_ADMIN_USERNAME },
        password: admin.LOGTO_ADMIN_PASSWORD,
      },
    },
  );
  if (verification.status >= 400) {
    await session.request('PUT', '/api/experience', { body: { interactionEvent: 'SignIn' } });
    verification = await session.request('POST', '/api/experience/verification/password', {
      body: {
        identifier: { type: 'username', value: admin.LOGTO_ADMIN_USERNAME },
        password: admin.LOGTO_ADMIN_PASSWORD,
      },
    });
  }
  const verificationBody = expect(verification, [200], 'admin password verification');
  const verificationId = verificationBody.verificationId;
  if (typeof verificationId !== 'string') throw new Error('admin verification id missing');

  const identification = await session.request('POST', '/api/experience/identification', {
    body: { verificationId },
  });
  expect(identification, [201, 204], 'admin identification');

  const submit = await session.request('POST', '/api/experience/submit', { body: {} });
  const submitted = expect(submit, [200], 'admin interaction submit');
  let redirectTo = submitted.redirectTo;
  if (typeof redirectTo !== 'string') throw new Error('admin submit redirect missing');

  let redirect = new URL(redirectTo, `https://${HOST}:${ADMIN_PORT}/`);
  if (redirect.pathname.startsWith('/oidc/auth/')) {
    const follow = await session.request('GET', `${redirect.pathname}${redirect.search}`, {
      headers: { accept: 'text/html' },
    });
    const location = follow.headers.location;
    if (typeof location === 'string') {
      redirect = new URL(location, `https://${HOST}:${ADMIN_PORT}/`);
    }
  }
  if (redirect.pathname === '/consent') {
    const consent = await session.request('POST', '/api/interaction/consent', {
      body: { organizationIds: [] },
    });
    const consented = expect(consent, [200], 'admin consent');
    const consentRedirect = new URL(consented.redirectTo, `https://${HOST}:${ADMIN_PORT}/`);
    const follow = await session.request(
      'GET',
      `${consentRedirect.pathname}${consentRedirect.search}`,
      { headers: { accept: 'text/html' } },
    );
    const location = follow.headers.location;
    if (typeof location !== 'string') throw new Error('admin consent redirect missing');
    redirect = new URL(location, `https://${HOST}:${ADMIN_PORT}/`);
  }
  const code = redirect.searchParams.get('code');
  if (code === null) throw new Error('admin authorization code missing');

  const token = await session.request('POST', '/oidc/token', {
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: 'admin-console',
      code,
      redirect_uri: redirectUri,
      code_verifier: verifier,
      resource: MANAGEMENT_INDICATOR,
    }).toString(),
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
  });
  const payload = expect(token, [200], 'admin token exchange');
  if (typeof payload.access_token !== 'string') throw new Error('admin access token missing');

  const defaultSession = session.cloneForPort(LOGTO_PORT);
  // Prove the admin user token can reach the default tenant Management API.
  // The admin user itself lives in the admin tenant and is not in this list.
  const users = await defaultSession.request('GET', '/api/users?page=1&page_size=10', {
    headers: { authorization: `Bearer ${payload.access_token}` },
  });
  expect(users, [200], 'admin management API check');
  step('admin_ready', {
    admin_username: admin.LOGTO_ADMIN_USERNAME,
    default_management_api: 'ok',
    tenant_endpoint: `https://${HOST}:${LOGTO_PORT}`,
  });
  return {
    defaultApi: defaultSession,
    token: payload.access_token,
  };
}

/* ------------------------------------------------------------------ */
/* 2. Management API M2M app                                           */
/* ------------------------------------------------------------------ */

async function ensureManagementApp(admin) {
  const existing = readEnvIfPresent(M2M_ENV);
  if (existing.LOGTO_M2M_APP_ID && existing.LOGTO_M2M_APP_SECRET) {
    step('management_app_reused', { app_id: existing.LOGTO_M2M_APP_ID });
    await assertManagementToken(existing);
    return existing;
  }

  const api = (method, path, body) =>
    admin.defaultApi.request(method, `/api${path}`, {
      headers: { authorization: `Bearer ${admin.token}` },
      ...(body === undefined ? {} : { body }),
    });

  const applications = expect(
    await api('GET', '/applications?page=1&page_size=100'),
    [200],
    'list applications',
  );
  let application = Array.isArray(applications)
    ? applications.find((item) => item.name === 'WeBots M6 Automation')
    : undefined;
  if (application === undefined) {
    const created = await api('POST', '/applications', {
      name: 'WeBots M6 Automation',
      description: 'M6 Management API automation (does not authenticate users)',
      type: 'MachineToMachine',
    });
    application = expect(created, [200, 201], 'create management app');
    step('management_app_created', { app_id: application.id });
  } else {
    step('management_app_exists', { app_id: application.id });
  }

  let secret = application.secret;
  if (typeof secret !== 'string' || secret.length === 0) {
    const secrets = expect(
      await api('GET', `/applications/${application.id}/secrets`),
      [200],
      'read management app secrets',
    );
    const named = Array.isArray(secrets) ? secrets.find((item) => item.value) : undefined;
    secret = named?.value;
  }
  if (typeof secret !== 'string' || secret.length === 0) {
    const createdSecret = expect(
      await api('POST', `/applications/${application.id}/secrets`, { name: 'm6-bootstrap' }),
      [200, 201],
      'create management app secret',
    );
    secret = createdSecret.value;
  }
  if (typeof secret !== 'string') throw new Error('management app secret missing');

  const roles = expect(
    await api('GET', '/roles?page=1&page_size=100'),
    [200],
    'list roles',
  );
  const managementRole = Array.isArray(roles)
    ? roles.find((role) => role.name === 'Logto Management API access')
    : undefined;
  if (managementRole === undefined) throw new Error('Management API role not found');
  const assigned = await api('POST', `/roles/${managementRole.id}/applications`, {
    applicationIds: [application.id],
  });
  expect(assigned, [200, 201], 'assign Management API role');

  const values = {
    LOGTO_M2M_APP_ID: application.id,
    LOGTO_M2M_APP_SECRET: secret,
    LOGTO_M2M_API_BASE: `https://${HOST}:${LOGTO_PORT}/api`,
    LOGTO_M2M_RESOURCE: MANAGEMENT_INDICATOR,
    LOGTO_M2M_SCOPE: 'all',
    LOGTO_M2M_TOKEN_ENDPOINT: `https://${HOST}:${LOGTO_PORT}/oidc/token`,
  };
  writeEnv(M2M_ENV, values);
  step('management_env_written', { path: M2M_ENV });
  await assertManagementToken(values);
  return values;
}

async function managementToken(env) {
  const response = await new LoopbackSession(LOGTO_PORT).request('POST', '/oidc/token', {
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: env.LOGTO_M2M_APP_ID,
      client_secret: env.LOGTO_M2M_APP_SECRET,
      resource: env.LOGTO_M2M_RESOURCE,
      scope: env.LOGTO_M2M_SCOPE,
    }).toString(),
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
  });
  const payload = expect(response, [200], 'management token');
  if (typeof payload.access_token !== 'string') throw new Error('management token missing');
  return payload.access_token;
}

async function assertManagementToken(env) {
  const token = await managementToken(env);
  const session = new LoopbackSession(LOGTO_PORT);
  const check = await session.request('GET', '/api/users?page=1&page_size=1', {
    headers: { authorization: `Bearer ${token}` },
  });
  expect(check, [200], 'management token check');
  return token;
}

/* ------------------------------------------------------------------ */
/* 3. WeBots resource, scopes, roles                                   */
/* ------------------------------------------------------------------ */

async function ensureResourceAndScopes(api) {
  const resources = expect(
    await api('GET', '/resources?includeScopes=true&page=1&page_size=100'),
    [200],
    'list resources',
  );
  let resource = Array.isArray(resources)
    ? resources.find((item) => item.indicator === API_RESOURCE)
    : undefined;
  if (resource === undefined) {
    const created = await api('POST', '/resources', {
      name: 'WeBots API',
      indicator: API_RESOURCE,
      accessTokenTtl: 3600,
    });
    resource = expect(created, [200, 201], 'create WeBots API resource');
    step('api_resource_created', { resource_id: resource.id });
  } else {
    step('api_resource_exists', { resource_id: resource.id });
  }

  let scopes = expect(
    await api('GET', `/resources/${resource.id}/scopes?page=1&page_size=100`),
    [200],
    'list resource scopes',
  );
  if (!Array.isArray(scopes)) scopes = [];
  const scopeIdByName = {};
  for (const [name, description] of SCOPES) {
    let scope = scopes.find((item) => item.name === name);
    if (scope === undefined) {
      scope = expect(
        await api('POST', `/resources/${resource.id}/scopes`, { name, description }),
        [200, 201],
        `create scope ${name}`,
      );
      step('scope_created', { name });
    }
    scopeIdByName[name] = scope.id;
  }
  return { resourceId: resource.id, scopeIdByName };
}

async function ensureOrganizationRoles(api, scopeIdByName) {
  const roles = expect(
    await api('GET', '/organization-roles?page=1&page_size=100'),
    [200],
    'list organization roles',
  );
  const roleIdByName = {};
  const existing = Array.isArray(roles) ? roles : [];
  for (const [name, scopes] of Object.entries(HUMAN_ROLES)) {
    const scopeIds = scopes.map((scope) => scopeIdByName[scope]);
    let role = existing.find((item) => item.name === name && item.type === 'User');
    if (role === undefined) {
      role = expect(
        await api('POST', '/organization-roles', {
          name,
          description: `WeBots V2 organization role ${name}`,
          type: 'User',
          organizationScopeIds: [],
          resourceScopeIds: scopeIds,
        }),
        [200, 201],
        `create organization role ${name}`,
      );
      step('organization_role_created', { name, type: role.type });
    }
    roleIdByName[name] = role.id;
  }

  const agentScopes = ALL_SCOPES.map((name) => scopeIdByName[name]);
  let agentRole = existing.find((item) => item.name === AGENT_ROLE && item.type === 'MachineToMachine');
  if (agentRole === undefined) {
    agentRole = expect(
      await api('POST', '/organization-roles', {
        name: AGENT_ROLE,
        description: 'WeBots V2 organization role for agent M2M apps',
        type: 'MachineToMachine',
        organizationScopeIds: [],
        resourceScopeIds: agentScopes,
      }),
      [200, 201],
      'create Agent organization role',
    );
    step('organization_role_created', { name: AGENT_ROLE, type: agentRole.type });
  }
  roleIdByName[AGENT_ROLE] = agentRole.id;
  return roleIdByName;
}

/* ------------------------------------------------------------------ */
/* 4. Organizations                                                    */
/* ------------------------------------------------------------------ */

async function ensureOrganizations(api) {
  const orgs = expect(
    await api('GET', '/organizations?page=1&page_size=100'),
    [200],
    'list organizations',
  );
  const existing = Array.isArray(orgs) ? orgs : [];
  const result = {};
  for (const [key, name] of [
    ['A', ORG_A_NAME],
    ['B', ORG_B_NAME],
  ]) {
    let org = existing.find((item) => item.name === name);
    if (org === undefined) {
      org = expect(
        await api('POST', '/organizations', {
          name,
          description: `WeBots V2 M6 organization ${key}`,
        }),
        [200, 201],
        `create organization ${name}`,
      );
      step('organization_created', { key, id: org.id });
    } else {
      step('organization_exists', { key, id: org.id });
    }
    result[key] = org.id;
  }
  return result;
}

/* ------------------------------------------------------------------ */
/* 5. Humans                                                           */
/* ------------------------------------------------------------------ */

async function ensureHumans(api, organizations, roleIdByName) {
  const env = readEnvIfPresent(HUMAN_ENV);
  const values = { ...env };
  const facts = {};
  for (const human of HUMAN_USERS) {
    let user = null;
    const found = await api('GET', `/users/${encodeURIComponent(human.id)}`);
    if (found.status === 200) {
      user = found.json;
      step('human_exists', { id: human.id, name: human.name });
    } else if (found.status === 404) {
      const passwordKey = `M6_HUMAN_${human.id.toUpperCase()}_PASSWORD`;
      const password = values[passwordKey] ?? generatedPassword();
      values[passwordKey] = password;
      user = expect(
        await api('POST', '/users', {
          id: human.id,
          username: human.username,
          name: human.name,
          primaryEmail: human.email,
          password,
        }),
        [200, 201],
        `create human ${human.id}`,
      );
      step('human_created', { id: human.id, name: human.name });
    } else {
      throw new Error(`read human ${human.id} failed: ${found.status}`);
    }
    const orgId = organizations[human.org];
    expect(
      await api('POST', `/organizations/${orgId}/users`, { userIds: [user.id] }),
      [200, 201],
      `add human ${human.id} to org ${human.org}`,
    );
    expect(
      await api('POST', `/organizations/${orgId}/users/roles`, {
        userIds: [user.id],
        organizationRoleIds: [roleIdByName[human.role]],
      }),
      [200, 201],
      `assign ${human.role} to ${human.id}`,
    );
    if (human.id === 'm6_viewer') {
      // Remove the org Viewer assignment if an earlier bootstrap created it;
      // the viewer identity relies on the local project role instead.
      await api(
        'DELETE',
        `/organizations/${orgId}/users/${user.id}/roles/${roleIdByName.Viewer}`,
      );
    }
    facts[human.id] = {
      id: user.id,
      username: human.username,
      name: human.name,
      organization_key: human.org,
      organization_id: orgId,
      role: human.role,
      ...(human.projectRole === undefined ? {} : { project_role: human.projectRole }),
      password_env: `M6_HUMAN_${human.id.toUpperCase()}_PASSWORD`,
    };
    step('human_membership_ready', {
      id: human.id,
      org: human.org,
      role: human.role,
    });
  }
  writeEnv(HUMAN_ENV, values);
  step('human_env_written', { path: HUMAN_ENV });
  return facts;
}

/* ------------------------------------------------------------------ */
/* 6. Agent M2M apps                                                   */
/* ------------------------------------------------------------------ */

async function ensureAgentApps(api, organizations, roleIdByName) {
  const existingEnv = readEnvIfPresent(AGENT_ENV);
  const values = { ...existingEnv };
  const facts = {};
  const applications = expect(
    await api('GET', '/applications?page=1&page_size=100'),
    [200],
    'list applications',
  );
  const list = Array.isArray(applications) ? applications : [];
  for (const agent of AGENT_APPS) {
    let application = list.find(
      (item) => item.name === agent.name && item.type === 'MachineToMachine',
    );
    if (application === undefined) {
      application = expect(
        await api('POST', '/applications', {
          name: agent.name,
          description: `WeBots V2 M6 agent ${agent.key}`,
          type: 'MachineToMachine',
        }),
        [200, 201],
        `create agent app ${agent.key}`,
      );
      step('agent_app_created', { key: agent.key, app_id: application.id });
    } else {
      step('agent_app_exists', { key: agent.key, app_id: application.id });
    }

    const secretKey = `AGENT_${agent.key}_APP_SECRET`;
    let secret = values[secretKey];
    if (typeof secret !== 'string' || secret.length === 0) {
      secret = application.secret;
    }
    if (typeof secret !== 'string' || secret.length === 0) {
      const secrets = expect(
        await api('GET', `/applications/${application.id}/secrets`),
        [200],
        `read agent secrets ${agent.key}`,
      );
      const named = Array.isArray(secrets) ? secrets.find((item) => item.value) : undefined;
      secret = named?.value;
    }
    if (typeof secret !== 'string' || secret.length === 0) {
      const created = expect(
        await api('POST', `/applications/${application.id}/secrets`, {
          name: 'm6-bootstrap',
        }),
        [200, 201],
        `create agent secret ${agent.key}`,
      );
      secret = created.value;
    }
    if (typeof secret !== 'string') throw new Error(`agent secret missing for ${agent.key}`);

    // Agent B lives in organization B for isolation tests but must also be a
    // member of organization A: both M6 projects and the two cross-group
    // deliveries are in A, and Logto organization tokens require membership.
    const orgKeys = agent.key === 'B' ? ['B', 'A'] : ['A'];
    const orgIds = orgKeys.map((key) => organizations[key]);
    for (const orgId of orgIds) {
      expect(
        await api('POST', `/organizations/${orgId}/applications`, {
          applicationIds: [application.id],
        }),
        [200, 201],
        `add agent ${agent.key} to org ${orgId}`,
      );
      expect(
        await api('POST', `/organizations/${orgId}/applications/roles`, {
          applicationIds: [application.id],
          organizationRoleIds: [roleIdByName[AGENT_ROLE]],
        }),
        [200, 201],
        `assign Agent role to ${agent.key} in ${orgId}`,
      );
    }
    const orgId = organizations[agent.org];
    values[`AGENT_${agent.key}_NAME`] = agent.name;
    values[`AGENT_${agent.key}_APP_ID`] = application.id;
    values[secretKey] = secret;
    values[`AGENT_${agent.key}_ORG_ID`] = orgId;
    facts[agent.key] = {
      name: agent.name,
      app_id: application.id,
      organization_key: agent.org,
      organization_id: orgId,
      organization_ids: orgIds,
    };
    step('agent_app_ready', { key: agent.key, org: agent.org });
  }
  writeEnv(AGENT_ENV, values);
  step('agent_env_written', { path: AGENT_ENV });
  return { values, facts };
}

/* ------------------------------------------------------------------ */
/* 7. Web application                                                  */
/* ------------------------------------------------------------------ */

async function ensureWebApp(api) {
  const existingEnv = readEnvIfPresent(WEB_ENV);
  const applications = expect(
    await api('GET', '/applications?page=1&page_size=100'),
    [200],
    'list applications',
  );
  const list = Array.isArray(applications) ? applications : [];
  let application = list.find((item) => item.name === WEB_APP_NAME);
  if (application === undefined) {
    application = expect(
      await api('POST', '/applications', {
        name: WEB_APP_NAME,
        description: 'WeBots V2 M6 bff login',
        type: 'Traditional',
        oidcClientMetadata: {
          redirectUris: [`${APP_ORIGIN}/auth/callback`],
          postLogoutRedirectUris: [`${APP_ORIGIN}/`],
        },
      }),
      [200, 201],
      'create web application',
    );
    step('web_app_created', { app_id: application.id });
  }
  const patched = await api('PATCH', `/applications/${application.id}`, {
    oidcClientMetadata: {
      redirectUris: [`${APP_ORIGIN}/auth/callback`],
      postLogoutRedirectUris: [`${APP_ORIGIN}/`],
    },
    customClientMetadata: { alwaysIssueRefreshToken: true },
  });
  expect(patched, [200], 'update web application');

  let secret = existingEnv.LOGTO_CLIENT_SECRET ?? application.secret;
  if (typeof secret !== 'string' || secret.length === 0) {
    const secrets = expect(
      await api('GET', `/applications/${application.id}/secrets`),
      [200],
      'read web application secrets',
    );
    const named = Array.isArray(secrets) ? secrets.find((item) => item.value) : undefined;
    secret = named?.value;
  }
  if (typeof secret !== 'string' || secret.length === 0) {
    const created = expect(
      await api('POST', `/applications/${application.id}/secrets`, { name: 'm6-bff' }),
      [200, 201],
      'create web application secret',
    );
    secret = created.value;
  }
  if (typeof secret !== 'string') throw new Error('web app secret missing');
  writeEnv(WEB_ENV, {
    LOGTO_CLIENT_ID: application.id,
    LOGTO_CLIENT_SECRET: secret,
  });
  step('web_app_ready', { app_id: application.id, redirect_uri: `${APP_ORIGIN}/auth/callback` });
  return application.id;
}

/* ------------------------------------------------------------------ */
/* Main                                                                */
/* ------------------------------------------------------------------ */

const admin = await adminManagementToken();
const management = await ensureManagementApp(admin);
const token = await managementToken(management);
const api = (method, path, body) =>
  admin.defaultApi.request(method, `/api${path}`, {
    headers: { authorization: `Bearer ${token}` },
    ...(body === undefined ? {} : { body }),
  });

const { resourceId } = await ensureResourceAndScopes(api);
const resourceScopes = expect(
  await api('GET', `/resources/${resourceId}/scopes?page=1&page_size=100`),
  [200],
  'reload resource scopes',
);
const scopeIdByName = Object.fromEntries(
  resourceScopes.filter((scope) => ALL_SCOPES.includes(scope.name)).map((scope) => [scope.name, scope.id]),
);
const roleIdByName = await ensureOrganizationRoles(api, scopeIdByName);
const organizations = await ensureOrganizations(api);
const humans = await ensureHumans(api, organizations, roleIdByName);
const agents = await ensureAgentApps(api, organizations, roleIdByName);
const webAppId = await ensureWebApp(api);

const facts = {
  generated_at: new Date().toISOString(),
  issuer: ISSUER,
  admin_issuer: ADMIN_ISSUER,
  app_origin: APP_ORIGIN,
  api_resource: API_RESOURCE,
  management_api: MANAGEMENT_INDICATOR,
  organizations,
  humans,
  agents: agents.facts,
  web_app_id: webAppId,
  agent_role_id: roleIdByName[AGENT_ROLE],
};
writeEnv(FACTS_ENV, {
  M6_ORG_A_ID: organizations.A,
  M6_ORG_B_ID: organizations.B,
  M6_WEB_APP_ID: webAppId,
  M6_AGENT_A_APP_ID: agents.facts.A.app_id,
  M6_AGENT_B_APP_ID: agents.facts.B.app_id,
  M6_API_RESOURCE: API_RESOURCE,
  M6_ISSUER: ISSUER,
  M6_APP_ORIGIN: APP_ORIGIN,
});
writeFileSync(`${RUNTIME}/m6-facts.json`, `${JSON.stringify(facts, null, 2)}\n`, { mode: 0o600 });
chmodSync(`${RUNTIME}/m6-facts.json`, 0o600);
step('facts_written', { path: `${RUNTIME}/m6-facts.json` });

console.log(
  JSON.stringify(
    {
      status: 'PASS',
      organizations,
      humans: Object.fromEntries(
        Object.entries(humans).map(([key, value]) => [key, {
          id: value.id,
          username: value.username,
          organization_key: value.organization_key,
          role: value.role,
        }]),
      ),
      agents: agents.facts,
      web_app_id: webAppId,
      steps: steps.length,
    },
    null,
    2,
  ),
);
