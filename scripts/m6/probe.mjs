#!/usr/bin/env bun
/** Read-only probe of the live m6 stack. Prints response shapes and IDs only. */
import { readFileSync } from 'node:fs';
import {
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
const logtoFacts = JSON.parse(readFileSync(`${RUNTIME}/m6-facts.json`, 'utf8'));
const humansEnv = readEnv(`${RUNTIME}/logto-humans.env`);
const agentsEnv = readEnv(`${RUNTIME}/logto-agents.env`);

function loginById(id) {
  const fact = logtoFacts.humans[id];
  return loginHuman({
    username: fact.username,
    password: required(humansEnv[`M6_HUMAN_${id.toUpperCase()}_PASSWORD`], `${id} password`),
    organizationId: fact.organization_id,
  });
}

function summarize(value, depth = 0) {
  if (depth > 2) return '…';
  if (Array.isArray(value)) return value.length === 0 ? [] : [summarize(value[0], depth + 1)];
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value)) out[key] = summarize(value[key], depth + 1);
    return out;
  }
  if (typeof value === 'string' && value.length > 80) return `${value.slice(0, 77)}...`;
  return value;
}

const { session: jia, me: jiaMe } = await loginById('m6_jia');
const projectId = facts.projects.research.id;
const taskId = facts.tasks.A.id;

const calls = [
  ['me', 'GET', '/api/me'],
  ['projects', 'GET', '/api/projects'],
  ['project', 'GET', `/api/projects/${projectId}`],
  ['tasks', 'GET', `/api/projects/${projectId}/tasks`],
  ['myTasks', 'GET', '/api/tasks/my'],
  ['task', 'GET', `/api/tasks/${taskId}`],
  ['activity', 'GET', `/api/projects/${projectId}/activity?limit=5`],
  ['rooms', 'GET', '/api/network/rooms?limit=50'],
  ['researchRoom', 'GET', `/api/network/rooms/${facts.projects.research.rooms.research}`],
  ['roomMessages', 'GET', `/api/network/rooms/${facts.projects.research.rooms.research}/messages?limit=5`],
  ['agents', 'GET', '/api/agents?scope=all'],
  ['agentA', 'GET', `/api/agents/${facts.agents.A.agent_id}`],
  ['agentDevices', 'GET', `/api/agents/${facts.agents.A.agent_id}/devices`],
  ['devices', 'GET', '/api/network/devices'],
  ['inbox', 'GET', '/api/network/inbox?limit=5'],
  ['contacts', 'GET', '/api/network/contacts'],
  ['coordinator', 'GET', `/api/projects/${projectId}/coordinator`],
  ['files', 'GET', `/api/files/projects/${projectId}/entries?path=/`],
  ['spaces', 'GET', '/api/files/spaces'],
];

const out = { me: summarize(jiaMe) };
for (const [name, method, path] of calls) {
  const response = await bffApi(jia, method, path);
  out[name] = { status: response.status, body: summarize(response.json) };
  if (response.status >= 400) out[name].text = response.text.slice(0, 300);
}

const token = await agentToken({
  appId: agentsEnv.AGENT_A_APP_ID,
  appSecret: agentsEnv.AGENT_A_APP_SECRET,
  organizationId: ORG_A,
  scopes: ['network:read', 'network:write', 'task:read', 'task:write', 'file:read', 'file:write'],
});
const client = await connectMcp(token.token, 'm6-probe');
out.mcpTools = (await listTools(client)).length;
for (const [name, args] of [
  ['network_me', {}],
  ['task_list', { project_id: projectId }],
  ['file_list', { project_id: projectId }],
  ['network_rooms', { limit: 10 }],
]) {
  const result = await client.callTool({ name, arguments: args });
  const text = result.content.find((item) => item.type === 'text');
  let payload = null;
  try {
    payload = JSON.parse(text?.text ?? '{}');
  } catch {
    payload = text?.text;
  }
  out[`mcp_${name}`] = {
    isError: result.isError ?? false,
    body: summarize(payload),
  };
}
await client.close();
console.log(JSON.stringify(out, null, 2));
