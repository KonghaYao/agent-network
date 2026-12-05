#!/usr/bin/env bun
/** Keep the Linux Worker A device connection online for W07. */
import { readFileSync } from 'node:fs';
import { NetworkClient, FileStateStore } from '@webots/sdk';
import { AGENT_SCOPES, APP_HTTP, ORG_A, RUNTIME, agentToken, readEnv } from './lib.mjs';
const facts = JSON.parse(readFileSync(`${RUNTIME}/m6-seed.json`, 'utf8'));
const agents = readEnv(`${RUNTIME}/logto-agents.env`);
const token = await agentToken({ appId: agents.AGENT_A_APP_ID, appSecret: agents.AGENT_A_APP_SECRET, organizationId: ORG_A, scopes: AGENT_SCOPES });
const client = new NetworkClient({ baseUrl: APP_HTTP, token: token.token, deviceName: 'worker-a', state: new FileStateStore(facts.agents.A.state_path) });
const connection = await client.openConnection();
console.log(JSON.stringify({ event: 'keep_online', device_id: connection.deviceId, connection_id: connection.id, generation: connection.generation }));
process.on('SIGTERM', async () => { await client.closeConnection(); process.exit(0); });
await new Promise((resolve) => setTimeout(resolve, 180000));
await client.closeConnection();
