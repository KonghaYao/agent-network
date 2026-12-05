/**
 * M2-05 isolated load fixture. Runs only against the disposable PostgreSQL
 * instance named by M205_DATABASE_URL; it never reads the demo database.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { createDb, runMigrations } from '@webots/db';
import {
  createNetworkService,
  type NetworkPrincipal,
  type NetworkService,
} from '@webots/network';

export const ORG_ID = '11111111-1111-4111-8111-111111111111';
export const HUMAN_1 = '22222222-2222-4222-8222-222222222222';
export const HUMAN_2 = '33333333-3333-4333-8333-333333333333';
export const AGENT_A = '44444444-4444-4444-8444-444444444444';
export const AGENT_B = '55555555-5555-4555-8555-555555555555';
export const SESSION_ID = '66666666-6666-4666-8666-666666666666';
export const CSRF = 'm205-csrf-token';

export function principal(userId: string, kind: 'human' | 'agent' = 'human'): NetworkPrincipal {
  return {
    userId,
    organizationId: ORG_ID,
    kind,
    scopes: ['network:read', 'network:write', 'task:read', 'task:write', 'file:read', 'file:write'],
  };
}

export interface Fixture {
  readonly network: NetworkService;
  readonly groupRoomId: string;
  readonly directRoomId: string;
}

export async function resetSchema(db: ReturnType<typeof createDb>): Promise<void> {
  await db.unsafe('drop schema if exists webots cascade');
  await db.unsafe('create schema webots');
}

export async function seedIdentity(db: ReturnType<typeof createDb>): Promise<void> {
  await db.begin(async (tx) => {
    await tx`
      insert into organizations (id, name, status, synced_at)
      values (${ORG_ID}, 'M2-05 Load Isolated Org', 'active', now())
    `;
    await tx`
      insert into users (id, kind, display_name, status, default_organization_id)
      values
        (${HUMAN_1}, 'human', '载荷测试·小周', 'active', ${ORG_ID}),
        (${HUMAN_2}, 'human', '载荷测试·小林', 'active', ${ORG_ID}),
        (${AGENT_A}, 'agent', 'Agent 青禾', 'active', ${ORG_ID}),
        (${AGENT_B}, 'agent', 'Agent 远山', 'active', ${ORG_ID})
    `;
    await tx`
      insert into organization_members (organization_id, user_id, roles, status, synced_at)
      values
        (${ORG_ID}, ${HUMAN_1}, array['Owner'], 'active', now()),
        (${ORG_ID}, ${HUMAN_2}, array['Member'], 'active', now()),
        (${ORG_ID}, ${AGENT_A}, array['Agent'], 'active', now()),
        (${ORG_ID}, ${AGENT_B}, array['Agent'], 'active', now())
    `;
    await tx`
      insert into identity_bindings (user_id, issuer, subject, binding_type, last_seen_at)
      values
        (${HUMAN_1}, 'http://127.0.0.1:18081/oidc', 'm205-human-1', 'oidc_user', now()),
        (${HUMAN_2}, 'http://127.0.0.1:18081/oidc', 'm205-human-2', 'oidc_user', now())
    `;
    await tx`
      insert into web_sessions (
        id, user_id, active_organization_id, refresh_token_enc,
        scopes, last_seen_at, expires_at
      ) values (
        ${SESSION_ID}, ${HUMAN_1}, ${ORG_ID}, decode('00', 'hex'),
        array['network:read', 'network:write', 'task:read', 'task:write', 'file:read', 'file:write'],
        now(), now() + interval '2 days'
      )
    `;
  });
}

export async function seedRooms(
  network: NetworkService,
): Promise<{ groupRoomId: string; directRoomId: string }> {
  const group = await network.rooms.createGroup(principal(HUMAN_1), {
    title: 'M2-05 万条载荷测试',
    memberUserIds: [HUMAN_2, AGENT_A, AGENT_B],
  });
  const direct = await network.rooms.createDirect(principal(HUMAN_1), {
    peerUserId: HUMAN_2,
  });
  return { groupRoomId: group.id, directRoomId: direct.id };
}

export async function bootstrap(): Promise<Fixture> {
  const url = process.env.M205_DATABASE_URL;
  if (!url) throw new Error('M205_DATABASE_URL is required');
  const db = createDb(url, { max: 10 });
  await resetSchema(db);
  await runMigrations(db);
  await seedIdentity(db);
  const network = createNetworkService(db);
  const rooms = await seedRooms(network);
  return { network, ...rooms };
}

export async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(path.slice(0, path.lastIndexOf('/')), { recursive: true });
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
}
