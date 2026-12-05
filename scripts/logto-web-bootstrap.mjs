import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';

/**
 * Creates/reuses the M1 Logto Traditional Web application and the default-tenant
 * demo user, then writes both credential files with mode 0600.
 *
 * Logto OSS keeps the Admin Console account in the `admin` tenant; end-user apps
 * and organizations live in the `default` tenant, so the console admin cannot be
 * used as an end-user login. This script therefore provisions a dedicated demo
 * user in the tenant where `WeBots API` and the organization exist.
 */

const env = parseEnv(readFileSync(process.env.M2M_ENV || '/tmp/wbnext-logto/m2m.env', 'utf8'));
const API = env.LOGTO_M2M_API_BASE;
const WEB_ENV_OUT = process.env.WEB_ENV_OUT || '/opt/webots-next-runtime/logto-web.env';
const USER_ENV_OUT = process.env.USER_ENV_OUT || '/opt/webots-next-runtime/logto-web-user.env';
const ORG_ID = process.env.ORG_ID || 'mbprd6p0bkvy';
const APP_NAME = 'WeBots V2 Web';
const APP_REDIRECT_URIS = [
  'http://127.0.0.1:18090/auth/callback',
  'http://localhost:18090/auth/callback',
];
const APP_POST_LOGOUT_URIS = ['http://127.0.0.1:18090/', 'http://localhost:18090/'];
// Defaults preserve the original M1-04 demo user; M1-09 passes a second
// identity and role through env so both humans share the same real flow.
const DEMO_USER_ID = process.env.DEMO_USER_ID || 'webots_demo';
const DEMO_USERNAME = process.env.DEMO_USERNAME || DEMO_USER_ID;
const DEMO_EMAIL = process.env.DEMO_USER_EMAIL || 'webots-demo@example.com';
const DEMO_NAME = process.env.DEMO_USER_NAME || 'WeBots Demo';
const ROLE_NAME = process.env.ORG_ROLE_NAME || 'Owner';

function parseEnv(text) {
  return Object.fromEntries(
    text
      .split('\n')
      .filter((line) => line && !line.startsWith('#'))
      .map((line) => {
        const index = line.indexOf('=');
        return [line.slice(0, index), line.slice(index + 1)];
      }),
  );
}

function readEnvIfPresent(path) {
  return existsSync(path) ? parseEnv(readFileSync(path, 'utf8')) : null;
}

function writeSecretEnv(path, values) {
  const body = Object.entries(values)
    .filter(([, value]) => value !== undefined && value !== '')
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');
  writeFileSync(path, `${body}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
}

async function token() {
  const response = await fetch(env.LOGTO_M2M_TOKEN_ENDPOINT, {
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
  const body = await response.json();
  if (!body.access_token) throw new Error(`management token failed: ${response.status}`);
  return body.access_token;
}

const accessToken = await token();

async function api(method, path, body) {
  const response = await fetch(`${API}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${accessToken}`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: response.status, json };
}

function ok(statuses, result, action) {
  if (!statuses.includes(result.status)) {
    throw new Error(`${action} failed: ${result.status} ${JSON.stringify(result.json)}`);
  }
}

// ---------- Traditional Web application ----------
const applications = await api('GET', '/applications?page=1&page_size=100');
ok([200], applications, 'list applications');
let application = applications.json.find((item) => item.name === APP_NAME);

if (!application) {
  const created = await api('POST', '/applications', {
    name: APP_NAME,
    description: 'WeBots V2 BFF login (M1)',
    type: 'Traditional',
    oidcClientMetadata: {
      redirectUris: APP_REDIRECT_URIS,
      postLogoutRedirectUris: APP_POST_LOGOUT_URIS,
    },
  });
  ok([200, 201], created, 'create web application');
  application = created.json;
  console.log(`web app: CREATED id=${application.id}`);
} else {
  const updated = await api('PATCH', `/applications/${application.id}`, {
    oidcClientMetadata: {
      redirectUris: APP_REDIRECT_URIS,
      postLogoutRedirectUris: APP_POST_LOGOUT_URIS,
    },
    // Logto otherwise requires prompt=consent before issuing a refresh token.
    customClientMetadata: { alwaysIssueRefreshToken: true },
  });
  ok([200], updated, 'update web application redirect URIs');
  console.log(`web app: EXISTS id=${application.id}`);
}

const existingWebEnv = readEnvIfPresent(WEB_ENV_OUT);
let webSecret =
  application.secret ||
  existingWebEnv?.LOGTO_CLIENT_SECRET ||
  existingWebEnv?.LOGTO_WEB_APP_SECRET;
if (!webSecret) {
  // Logto 1.46 returns client secrets from the dedicated secrets endpoint only.
  const secrets = await api('GET', `/applications/${application.id}/secrets`);
  ok([200], secrets, 'read web application secrets');
  const defaultSecret = secrets.json.find((secret) => secret.name === 'Default secret');
  webSecret = defaultSecret?.value || secrets.json[0]?.value;
}
if (!webSecret) {
  const createdSecret = await api('POST', `/applications/${application.id}/secrets`, {
    name: 'bff-m1',
  });
  ok([201], createdSecret, 'create web application secret');
  webSecret = createdSecret.json.value;
}
writeSecretEnv(WEB_ENV_OUT, {
  LOGTO_CLIENT_ID: application.id,
  LOGTO_CLIENT_SECRET: webSecret,
  LOGTO_WEB_ISSUER: 'http://127.0.0.1:18081/oidc',
  LOGTO_WEB_REDIRECT_URI: APP_REDIRECT_URIS[0],
  LOGTO_WEB_POST_LOGOUT_REDIRECT_URI: APP_POST_LOGOUT_URIS[0],
});
console.log(`web env: WROTE ${WEB_ENV_OUT} (0600)`);

// ---------- Demo human user in the default tenant ----------
const existingUserEnv = readEnvIfPresent(USER_ENV_OUT);
const existingPassword =
  process.env.DEMO_USER_PASSWORD || existingUserEnv?.LOGTO_WEB_USER_PASSWORD;
const demoPassword =
  existingPassword ||
  `${Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString('hex')}Aa1!`;

const foundUser = await api('GET', `/users/${encodeURIComponent(DEMO_USER_ID)}`);
let demoUser;
if (foundUser.status === 404) {
  const created = await api('POST', '/users', {
    id: DEMO_USER_ID,
    username: DEMO_USERNAME,
    primaryEmail: DEMO_EMAIL,
    name: DEMO_NAME,
    password: demoPassword,
  });
  ok([200, 201], created, 'create demo user');
  demoUser = created.json;
  console.log(`demo user: CREATED id=${demoUser.id}`);
} else {
  ok([200], foundUser, 'read demo user');
  demoUser = foundUser.json;
  console.log(`demo user: EXISTS id=${demoUser.id}`);
  if (!existingPassword) {
    const reset = await api('PATCH', `/users/${encodeURIComponent(demoUser.id)}/password`, {
      password: demoPassword,
    });
    ok([200, 204], reset, 'reset demo user password');
    console.log('demo user: PASSWORD RESET (runtime env was missing)');
  }
}

writeSecretEnv(USER_ENV_OUT, {
  LOGTO_WEB_USER_ID: demoUser.id,
  LOGTO_WEB_USERNAME: DEMO_USERNAME,
  LOGTO_WEB_USER_EMAIL: DEMO_EMAIL,
  LOGTO_WEB_USER_PASSWORD: demoPassword,
});
console.log(`demo user env: WROTE ${USER_ENV_OUT} (0600)`);

// ---------- Organization membership ----------
const roles = await api('GET', '/organization-roles?page=1&page_size=100');
ok([200], roles, 'list organization roles');
const role = roles.json.find((item) => item.name === ROLE_NAME && item.type === 'User');
if (!role) throw new Error(`${ROLE_NAME} organization role not found`);

const added = await api('POST', `/organizations/${ORG_ID}/users`, { userIds: [demoUser.id] });
ok([200, 201], added, 'add demo user to organization');
const assigned = await api('POST', `/organizations/${ORG_ID}/users/roles`, {
  userIds: [demoUser.id],
  organizationRoleIds: [role.id],
});
ok([200, 201], assigned, `assign ${role.name} role`);
console.log(`organization: MEMBER ${ORG_ID} ${role.name}`);

// ---------- Read back non-secret facts ----------
const detail = await api('GET', `/applications/${application.id}`);
ok([200], detail, 'read web application');
const redirectUris = detail.json.oidcClientMetadata?.redirectUris ?? [];
const postLogoutRedirectUris = detail.json.oidcClientMetadata?.postLogoutRedirectUris ?? [];
console.log(
  JSON.stringify({
    web_app_id: detail.json.id,
    web_app_type: detail.json.type,
    redirect_uris: redirectUris,
    post_logout_redirect_uris: postLogoutRedirectUris,
    app_level_access_control: detail.json.appLevelAccessControlEnabled,
    demo_user_id: demoUser.id,
    organization_id: ORG_ID,
    organization_role: role.name,
  }),
);
