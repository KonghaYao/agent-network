#!/usr/bin/env bun
/**
 * Shared M6 helpers. All public TLS endpoints are loopback-only on the target
 * (cloud security group), so TLS connections go to 127.0.0.1 while keeping the
 * public Host/SNI. Plain HTTP app/Swarm ports use 127.0.0.1 directly.
 */
import https from 'node:https';
import { readFileSync } from 'node:fs';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

export const HOST = 'webots.hpxing.com.cn';
export const APP_PORT = 18443;
export const LOGTO_PORT = 18444;
export const ADMIN_PORT = 18445;
export const RUNTIME = '/opt/webots-next-m6';
export const APP_ORIGIN = `https://${HOST}:${APP_PORT}`;
export const APP_HTTP = 'http://127.0.0.1:18091';
export const SWARM_HTTP = 'http://127.0.0.1:18088';
export const ORG_A = '01j6jo4yvept';
export const AGENT_SCOPES = [
  'network:read',
  'network:write',
  'task:read',
  'task:write',
  'file:read',
  'file:write',
];

export function readEnv(path) {
  const values = {};
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return values;
  }
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#') || !trimmed.includes('=')) continue;
    const index = trimmed.indexOf('=');
    values[trimmed.slice(0, index).trim()] = trimmed
      .slice(index + 1)
      .trim()
      .replace(/^['"]|['"]$/g, '');
  }
  return values;
}

export function required(value, name) {
  if (value === undefined || value === null || value === '') {
    throw new Error(`${name} is required`);
  }
  return value;
}

export class LoopbackSession {
  constructor(port) {
    this.port = port;
    this.cookies = new Map();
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

export function cookieHeader(session) {
  return [...session.cookies].map(([key, value]) => `${key}=${value}`).join('; ');
}

export function csrfFrom(session) {
  const value = session.cookies.get('webots_csrf');
  return value === undefined ? '' : decodeURIComponent(value);
}

export async function bffApi(session, method, path, body) {
  const headers = {
    accept: 'application/json',
    cookie: cookieHeader(session),
  };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) headers['x-csrf-token'] = csrfFrom(session);
  const response = await session.request(method, path, {
    ...(body === undefined ? {} : { body }),
    headers,
  });
  return response;
}

function redirectTarget(session, response) {
  const location = response.headers.location;
  if (typeof location !== 'string') return null;
  return new URL(location, APP_ORIGIN);
}

function pathOf(url) {
  return `${url.pathname}${url.search}`;
}

/**
 * Real BFF + Logto authorization-code login for one human. The human password
 * is used only in memory. Returns the BFF session with webots_session/csrf.
 */
export async function loginHuman({ username, password, organizationId }) {
  const bff = new LoopbackSession(APP_PORT);
  const start = await bff.request('GET', '/auth/login', {
    headers: { accept: 'text/html' },
  });
  if (start.status !== 302) throw new Error(`BFF login start failed: ${start.status}`);
  const authorize = redirectTarget(bff, start);
  if (authorize === null) throw new Error('BFF login redirect missing');

  const logto = new LoopbackSession(LOGTO_PORT);
  const authorizeResponse = await logto.request('GET', pathOf(authorize), {
    headers: { accept: 'text/html' },
  });
  if (authorizeResponse.status !== 303 && authorizeResponse.status !== 302) {
    throw new Error(`Logto authorize failed: ${authorizeResponse.status}`);
  }

  const init = await logto.request('PUT', '/api/experience', {
    body: { interactionEvent: 'SignIn' },
  });
  if (init.status !== 204) throw new Error(`Logto SignIn init failed: ${init.status}`);

  const verification = await logto.request('POST', '/api/experience/verification/password', {
    body: {
      identifier: { type: 'username', value: username },
      password,
    },
  });
  if (verification.status !== 200 || typeof verification.json?.verificationId !== 'string') {
    throw new Error(`Logto password verification failed: ${verification.status}`);
  }
  const identification = await logto.request('POST', '/api/experience/identification', {
    body: { verificationId: verification.json.verificationId },
  });
  if (identification.status !== 204 && identification.status !== 201) {
    throw new Error(`Logto identification failed: ${identification.status}`);
  }
  const submit = await logto.request('POST', '/api/experience/submit', { body: {} });
  if (submit.status !== 200 || typeof submit.json?.redirectTo !== 'string') {
    throw new Error(`Logto interaction submit failed: ${submit.status}`);
  }

  let next = new URL(submit.json.redirectTo, `${APP_ORIGIN}/`);
  let callbackUrl = null;
  for (let step = 0; step < 6; step += 1) {
    if (next.origin === APP_ORIGIN && next.pathname === '/auth/callback') {
      callbackUrl = next;
      break;
    }
    if (next.pathname === '/consent') {
      const consent = await logto.request('POST', '/api/interaction/consent', {
        body: { organizationIds: organizationId === undefined ? [] : [organizationId] },
      });
      if (consent.status !== 200 || typeof consent.json?.redirectTo !== 'string') {
        throw new Error(`Logto consent failed: ${consent.status}`);
      }
      next = new URL(consent.json.redirectTo, `${APP_ORIGIN}/`);
      continue;
    }
    if (next.pathname.startsWith('/oidc/auth/')) {
      const follow = await logto.request('GET', pathOf(next), {
        headers: { accept: 'text/html' },
      });
      const target = redirectTarget(logto, follow);
      if (target === null) throw new Error('Logto interaction redirect missing');
      next = target;
      continue;
    }
    throw new Error(`Unexpected login redirect: ${next.origin}${next.pathname}`);
  }
  if (callbackUrl === null) throw new Error('BFF callback URL not reached');

  const callback = await bff.request('GET', pathOf(callbackUrl), {
    headers: { accept: 'text/html' },
  });
  if (callback.status !== 302) throw new Error(`BFF callback failed: ${callback.status}`);
  const after = redirectTarget(bff, callback);
  if (after === null || after.searchParams.get('auth_error') !== null) {
    throw new Error(`BFF login rejected: ${after?.search ?? 'no redirect'}`);
  }
  if (!bff.cookies.has('webots_session')) throw new Error('BFF session cookie missing');
  const me = await bffApi(bff, 'GET', '/api/me');
  if (me.status !== 200) throw new Error(`BFF /api/me failed: ${me.status}`);
  return { session: bff, me: me.json };
}

export async function agentToken({ appId, appSecret, organizationId, scopes }) {
  const response = await fetch('http://127.0.0.1:18085/oidc/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: appId,
      client_secret: appSecret,
      resource: 'https://v2.net.peri-code.dev/api',
      organization_id: organizationId,
      scope: scopes.join(' '),
    }),
  });
  const payload = await response.json();
  if (response.status !== 200 || typeof payload.access_token !== 'string') {
    throw new Error(`agent token failed: ${response.status} ${payload.error ?? ''}`);
  }
  const claims = JSON.parse(
    Buffer.from(payload.access_token.split('.')[1], 'base64url').toString('utf8'),
  );
  return { token: payload.access_token, claims };
}

export async function connectMcp(token, name, path = '/mcp') {
  const client = new Client(
    { name, version: '0.1.0' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } },
  );
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${APP_HTTP}${path}`), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    }),
  );
  return client;
}

export async function tool(client, name, args) {
  const result = await client.callTool({ name, arguments: args });
  const text = result.content.find((item) => item.type === 'text');
  const raw = text?.type === 'text' ? text.text : '{}';
  let payload = {};
  try {
    payload = JSON.parse(raw);
  } catch {
    payload = {};
  }
  return {
    ok: result.isError !== true,
    payload,
    code: typeof payload?.error?.code === 'string' ? payload.error.code : null,
  };
}

export async function listTools(client) {
  const listed = await client.listTools();
  return listed.tools.map((item) => item.name);
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitFor(description, fn, timeoutMs, intervalMs = 1000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value !== undefined && value !== null && value !== false) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(intervalMs);
  }
  throw new Error(
    `${description} timed out${lastError === null ? '' : `: ${lastError.message ?? lastError}`}`,
  );
}
