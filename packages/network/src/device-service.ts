import { createHash } from 'node:crypto';
import { AppError } from '@webots/contracts';
import type { Db, DbExecutor } from '@webots/db';
import type {
  ConfirmPairingCodeInput,
  CreatePairingCodeInput,
  DeviceConnectionView,
  DeviceView,
  NetworkPrincipal,
  OpenConnectionInput,
  PairingCodeView,
  PairingResult,
  ProvisionedAgentDevice,
  ProvisionAgentDeviceInput,
  RevokeAgentDevicesInput,
  RevokeAgentDevicesResult,
} from './contracts.ts';
import { loadDeviceBinding } from './access.ts';
import { adjustInboxPendingCount, appendEvent, inboxStreamKey } from './events.ts';
import { NETWORK_LIMITS } from './limits.ts';
import {
  normalizePairingTtlSeconds,
  optionalString,
  parseUuid,
  requiredString,
} from './sql.ts';
import {
  bindingView,
  connectionView,
  type BindingRow,
  type ConnectionRow,
  type DeviceRow,
} from './views.ts';

const PAIRING_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const PAIRING_HASH_PREFIX = 'webots:v2:device-pairing:';

interface PairingCodeRow {
  readonly id: string;
  readonly code_hash: string;
  readonly user_id: string;
  readonly device_name: string;
  readonly expires_at: Date | string;
  readonly expired: boolean;
  readonly consumed_at: Date | string | null;
  readonly cancelled_at: Date | string | null;
  readonly created_at: Date | string;
}

interface ClaimReleaseRow {
  readonly id: string;
  readonly attempt: number;
  readonly room_id: string | null;
  readonly source_message_id: string | null;
  readonly recipient_user_id: string;
}

export class DeviceService {
  readonly #db: Db;

  constructor(db: Db) {
    this.#db = db;
  }

  async createPairingCode(
    principal: NetworkPrincipal,
    input: CreatePairingCodeInput,
  ): Promise<PairingCodeView> {
    const deviceName = requiredString(input.deviceName, 'deviceName', 200);
    const ttlSeconds = normalizePairingTtlSeconds(input.ttlSeconds);

    return this.#db.begin(async (tx) => {
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const code = generatePairingCode();
        const rows = (await tx`
          insert into device_pairing_codes (
            code_hash, user_id, device_name, expires_at
          ) values (
            ${hashPairingCode(code)}, ${principal.userId}, ${deviceName},
            clock_timestamp() + (${ttlSeconds}::int * interval '1 second')
          )
          on conflict (code_hash) do nothing
          returning id, expires_at
        `) as unknown as { id: string; expires_at: Date | string }[];
        const row = rows[0];
        if (row) {
          return {
            id: row.id,
            code,
            deviceName,
            expiresAt: new Date(row.expires_at).toISOString(),
          };
        }
      }
      throw new AppError('CONFLICT', 'Could not allocate a pairing code; retry');
    });
  }

  async cancelPairingCode(
    principal: NetworkPrincipal,
    pairingCodeIdInput: string,
  ): Promise<void> {
    const pairingCodeId = parseUuid(pairingCodeIdInput, 'pairingCodeId');
    await this.#db.begin(async (tx) => {
      const rows = (await tx`
        select * from device_pairing_codes
        where id = ${pairingCodeId} and user_id = ${principal.userId}
        for update
      `) as unknown as PairingCodeRow[];
      const row = rows[0];
      if (!row) throw new AppError('NOT_FOUND', 'Pairing code not found');
      if (row.consumed_at !== null) {
        throw new AppError('CONFLICT', 'Pairing code was already used');
      }
      if (row.cancelled_at !== null) return;
      await tx`
        update device_pairing_codes
        set cancelled_at = clock_timestamp()
        where id = ${pairingCodeId}
      `;
    });
  }

  async confirmPairingCode(
    principal: NetworkPrincipal,
    codeInput: string,
    input: ConfirmPairingCodeInput = {},
  ): Promise<PairingResult> {
    const code = normalizePairingCode(codeInput);
    const overrideName = optionalString(input.deviceName, 'deviceName', 200);

    return this.#db.begin(async (tx) => {
      const rows = (await tx`
        select *, (expires_at <= clock_timestamp()) as expired
        from device_pairing_codes
        where code_hash = ${hashPairingCode(code)}
        for update
      `) as unknown as PairingCodeRow[];
      const row = rows[0];
      // An unknown code and a code owned by another user are indistinguishable.
      if (!row || row.user_id !== principal.userId) {
        throw new AppError('NOT_FOUND', 'Pairing code not found');
      }
      if (row.consumed_at !== null) {
        throw new AppError('CONFLICT', 'Pairing code was already used');
      }
      if (row.cancelled_at !== null) {
        throw new AppError('CONFLICT', 'Pairing code was cancelled');
      }
      if (row.expired) {
        throw new AppError('CONFLICT', 'Pairing code has expired');
      }

      const deviceName = overrideName ?? row.device_name;
      const devices = (await tx`
        insert into devices (owner_user_id, name)
        values (${principal.userId}, ${deviceName})
        returning *
      `) as unknown as DeviceRow[];
      const device = devices[0];
      if (!device) throw new Error('device insert failed');

      const bindings = (await tx`
        insert into device_bindings (device_id, user_id)
        values (${device.id}, ${principal.userId})
        returning *
      `) as unknown as BindingRow[];
      const binding = bindings[0];
      if (!binding) throw new Error('device binding insert failed');

      await tx`
        update device_pairing_codes
        set consumed_at = clock_timestamp()
        where id = ${row.id}
      `;

      await appendEvent(tx, {
        streamKey: inboxStreamKey(principal.userId),
        type: 'device.paired',
        actorUserId: principal.userId,
        entityType: 'device',
        entityId: device.id,
        payload: {
          deviceId: device.id,
          bindingId: binding.id,
          deviceName: device.name,
        },
      });

      return {
        device: (await this.#deviceViews(tx, principal.userId, [device]))[0]!,
        binding: bindingView(binding),
      };
    });
  }

  /**
   * Creates the device, active binding and initial connection for a claimed
   * Agent inside the caller's transaction. This is intentionally not exposed
   * over HTTP: only the claim use case may provision an Agent device without a
   * human pairing code.
   */
  async provisionAgentDevice(
    tx: DbExecutor,
    input: ProvisionAgentDeviceInput,
  ): Promise<ProvisionedAgentDevice> {
    const devices = (await tx`
      insert into devices (owner_user_id, name, platform)
      values (${input.agentUserId}, ${input.name}, ${input.platform})
      returning *
    `) as unknown as DeviceRow[];
    const device = devices[0];
    if (!device) throw new Error('device insert failed');

    const bindings = (await tx`
      insert into device_bindings (
        device_id, user_id, status, connection_generation
      ) values (
        ${device.id}, ${input.agentUserId}, 'active', 1
      )
      returning *
    `) as unknown as BindingRow[];
    const binding = bindings[0];
    if (!binding) throw new Error('device binding insert failed');

    const connections = (await tx`
      insert into connections (
        binding_id, device_id, user_id, generation
      ) values (
        ${binding.id}, ${device.id}, ${input.agentUserId}, 1
      )
      returning *
    `) as unknown as ConnectionRow[];
    const connection = connections[0];
    if (!connection) throw new Error('connection insert failed');

    await touchDevice(tx, device.id);

    const view = (await this.#deviceViews(tx, input.agentUserId, [device]))[0];
    if (!view) throw new Error('device view failed');
    return {
      device: view,
      binding: bindingView(binding),
      connection: connectionView(connection),
    };
  }

  /**
   * Revokes every active Agent device and connection. Used when a claim
   * rotates the Agent subject: the old device must fail on its next request.
   */
  async revokeAgentDevices(
    tx: DbExecutor,
    input: RevokeAgentDevicesInput,
  ): Promise<RevokeAgentDevicesResult> {
    const connections = (await tx`
      update connections
      set closed_at = clock_timestamp(),
          closed_reason = ${input.reason}
      where user_id = ${input.agentUserId}
        and closed_at is null
      returning id
    `) as unknown as { id: string }[];

    const deviceBindings = (await tx`
      update device_bindings
      set status = 'revoked',
          revoked_at = clock_timestamp(),
          revoked_by = ${input.actorUserId}
      where user_id = ${input.agentUserId}
        and status = 'active'
      returning id
    `) as unknown as { id: string }[];

    const devices = (await tx`
      update devices
      set status = 'revoked',
          revoked_at = clock_timestamp(),
          revoked_by = ${input.actorUserId}
      where owner_user_id = ${input.agentUserId}
        and status = 'active'
      returning id
    `) as unknown as { id: string }[];

    for (const device of devices) {
      await this.#releaseClaims(
        tx,
        input.agentUserId,
        'device_revoked',
        'device',
        device.id,
      );
    }

    return {
      devices: devices.length,
      deviceBindings: deviceBindings.length,
      connections: connections.length,
    };
  }

  async openConnection(
    principal: NetworkPrincipal,
    deviceIdInput: string,
    input: OpenConnectionInput = {},
  ): Promise<DeviceConnectionView> {
    const deviceId = parseUuid(deviceIdInput, 'deviceId');
    const bindingIdInput =
      input.bindingId === undefined || input.bindingId === null
        ? null
        : parseUuid(input.bindingId, 'bindingId');

    return this.#db.begin(async (tx) => {
      const { device, binding } = await loadDeviceBinding(
        tx,
        principal.userId,
        deviceId,
        { forUpdate: true },
      );
      if (bindingIdInput !== null && bindingIdInput !== binding.id) {
        throw new AppError('NOT_FOUND', 'Device binding not found');
      }
      const generation = BigInt(binding.connection_generation) + 1n;
      await tx`
        update device_bindings
        set connection_generation = ${generation.toString()}
        where id = ${binding.id}
      `;
      const rows = (await tx`
        insert into connections (
          binding_id, device_id, user_id, generation
        ) values (
          ${binding.id}, ${device.id}, ${principal.userId}, ${generation.toString()}
        )
        returning *
      `) as unknown as ConnectionRow[];
      const connection = rows[0];
      if (!connection) throw new Error('connection insert failed');
      await touchDevice(tx, device.id);
      return connectionView(connection);
    });
  }

  async closeConnection(
    principal: NetworkPrincipal,
    connectionIdInput: string,
  ): Promise<DeviceConnectionView> {
    const connectionId = parseUuid(connectionIdInput, 'connectionId');
    return this.#db.begin(async (tx) => {
      const rows = (await tx`
        select * from connections
        where id = ${connectionId} and user_id = ${principal.userId}
        for update
      `) as unknown as ConnectionRow[];
      const connection = rows[0];
      if (!connection) throw new AppError('NOT_FOUND', 'Connection not found');
      if (connection.closed_at !== null) return connectionView(connection);

      const closed = (await tx`
        update connections
        set closed_at = clock_timestamp(), closed_reason = 'client_closed'
        where id = ${connectionId}
        returning *
      `) as unknown as ConnectionRow[];
      await this.#releaseClaims(
        tx,
        principal.userId,
        'connection_closed',
        'connection',
        connectionId,
      );
      await touchDevice(tx, connection.device_id);
      return connectionView(closed[0]!);
    });
  }

  async revokeDevice(
    principal: NetworkPrincipal,
    deviceIdInput: string,
  ): Promise<DeviceView> {
    return this.revokeDeviceForUser(principal.userId, deviceIdInput, {
      actorUserId: principal.userId,
      reason: 'device_revoked',
    });
  }

  /**
   * Owner-facing revocation used through Agent management. Authorization is
   * enforced by the Agent route before calling; this method only proves the
   * device belongs to the expected Agent so a manager cannot revoke a human
   * device by guessing its id.
   */
  async revokeDeviceForUser(
    ownerUserIdInput: string,
    deviceIdInput: string,
    input: { readonly actorUserId: string; readonly reason: string },
  ): Promise<DeviceView> {
    const ownerUserId = parseUuid(ownerUserIdInput, 'ownerUserId');
    const deviceId = parseUuid(deviceIdInput, 'deviceId');
    const actorUserId = parseUuid(input.actorUserId, 'actorUserId');

    return this.#db.begin(async (tx) => {
      const rows = (await tx`
        select * from devices
        where id = ${deviceId} and owner_user_id = ${ownerUserId}
        for update
      `) as unknown as DeviceRow[];
      const device = rows[0];
      if (!device) throw new AppError('NOT_FOUND', 'Device not found');
      if (device.status === 'revoked') {
        return (await this.#deviceViews(tx, ownerUserId, [device]))[0]!;
      }

      const revoked = (await tx`
        update devices
        set status = 'revoked',
            revoked_at = clock_timestamp(),
            revoked_by = ${actorUserId}
        where id = ${deviceId}
        returning *
      `) as unknown as DeviceRow[];

      await tx`
        update device_bindings
        set status = 'revoked',
            revoked_at = clock_timestamp(),
            revoked_by = ${actorUserId}
        where device_id = ${deviceId} and status = 'active'
      `;

      await tx`
        update connections
        set closed_at = clock_timestamp(), closed_reason = ${input.reason}
        where device_id = ${deviceId} and closed_at is null
      `;

      // Release work tied to this device so the user's other devices can take
      // over. The attempt number is kept, so a late write is STALE_ATTEMPT.
      await this.#releaseClaims(
        tx,
        ownerUserId,
        'device_revoked',
        'device',
        deviceId,
      );

      await appendEvent(tx, {
        streamKey: inboxStreamKey(ownerUserId),
        type: 'device.revoked',
        actorUserId,
        entityType: 'device',
        entityId: deviceId,
        payload: { deviceId },
      });

      return (await this.#deviceViews(tx, ownerUserId, [revoked[0]!]))[0]!;
    });
  }

  async listDevices(principal: NetworkPrincipal): Promise<DeviceView[]> {
    return this.listDevicesForUser(principal.userId);
  }

  /**
   * Read-only inventory for an Agent owner/manager. The caller must have
   * already resolved the management role; no identity data is included.
   */
  async listDevicesForUser(userIdInput: string): Promise<DeviceView[]> {
    const userId = parseUuid(userIdInput, 'userId');
    return this.#db.begin(async (tx) => {
      const devices = (await tx`
        select * from devices
        where owner_user_id = ${userId}
        order by coalesce(last_seen_at, created_at) desc, created_at desc
        limit ${NETWORK_LIMITS.deviceListMax}
      `) as unknown as DeviceRow[];
      return this.#deviceViews(tx, userId, devices);
    });
  }

  async getDevice(
    principal: NetworkPrincipal,
    deviceIdInput: string,
  ): Promise<DeviceView> {
    const deviceId = parseUuid(deviceIdInput, 'deviceId');
    return this.#db.begin(async (tx) => {
      const devices = (await tx`
        select * from devices
        where id = ${deviceId} and owner_user_id = ${principal.userId}
      `) as unknown as DeviceRow[];
      const device = devices[0];
      if (!device) throw new AppError('NOT_FOUND', 'Device not found');
      return (await this.#deviceViews(tx, principal.userId, [device]))[0]!;
    });
  }

  async touchConnection(
    principal: NetworkPrincipal,
    connectionIdInput: string,
  ): Promise<DeviceConnectionView> {
    const connectionId = parseUuid(connectionIdInput, 'connectionId');
    return this.#db.begin(async (tx) => {
      const rows = (await tx`
        update connections
        set last_heartbeat_at = clock_timestamp()
        where id = ${connectionId}
          and user_id = ${principal.userId}
          and closed_at is null
        returning *
      `) as unknown as ConnectionRow[];
      const connection = rows[0];
      if (!connection) throw new AppError('UNAUTHORIZED', 'Device connection is not active');
      await touchDevice(tx, connection.device_id);
      return connectionView(connection);
    });
  }

  async #releaseClaims(
    tx: DbExecutor,
    actorUserId: string,
    reason: 'device_revoked' | 'connection_closed',
    owner: 'device' | 'connection',
    ownerId: string,
  ): Promise<void> {
    const rows = owner === 'device'
      ? ((await tx`
          select id, attempt, room_id, source_message_id, recipient_user_id
          from deliveries
          where claimed_by_device_id = ${ownerId} and status = 'claimed'
          for update
        `) as unknown as ClaimReleaseRow[])
      : ((await tx`
          select id, attempt, room_id, source_message_id, recipient_user_id
          from deliveries
          where claimed_by_connection_id = ${ownerId} and status = 'claimed'
          for update
        `) as unknown as ClaimReleaseRow[]);

    for (const row of rows) {
      await tx`
        update deliveries
        set status = 'pending',
            claim_id = null,
            claimed_by_user_id = null,
            claimed_by_device_id = null,
            claimed_by_connection_id = null,
            claimed_at = null,
            lease_expires_at = null,
            next_attempt_at = clock_timestamp(),
            updated_at = clock_timestamp()
        where id = ${row.id}
      `;
      await tx`
        update delivery_attempts
        set outcome = 'released',
            finished_at = clock_timestamp(),
            report = ${reason}
        where delivery_id = ${row.id}
          and attempt = ${row.attempt}
          and outcome is null
      `;
      await adjustInboxPendingCount(tx, row.recipient_user_id, 1);
      await appendEvent(tx, {
        streamKey: inboxStreamKey(row.recipient_user_id),
        type: 'delivery.released',
        actorUserId,
        entityType: 'delivery',
        entityId: row.id,
        payload: {
          deliveryId: row.id,
          roomId: row.room_id,
          sourceMessageId: row.source_message_id,
          status: 'pending',
          reason,
        },
      });
    }
  }

  async #deviceViews(
    tx: DbExecutor,
    userId: string,
    devices: readonly DeviceRow[],
  ): Promise<DeviceView[]> {
    if (devices.length === 0) return [];
    const deviceIds = devices.map((device) => device.id);
    const bindings = (await tx`
      select * from device_bindings
      where user_id = ${userId} and device_id = any(${deviceIds}::uuid[])
      order by bound_at desc
    `) as unknown as BindingRow[];
    const connections = (await tx`
      select * from (
        select c.*,
          row_number() over (
            partition by c.device_id order by c.connected_at desc
          ) as recent_rank
        from connections c
        where c.device_id = any(${deviceIds}::uuid[])
      ) ranked
      where recent_rank <= ${NETWORK_LIMITS.deviceConnectionsShown}
      order by connected_at desc
    `) as unknown as ConnectionRow[];
    const activeCounts = (await tx`
      select device_id, count(*)::int as active_count
      from connections
      where device_id = any(${deviceIds}::uuid[]) and closed_at is null
      group by device_id
    `) as unknown as { device_id: string; active_count: number }[];

    const bindingsByDevice = groupBy(bindings, (row) => row.device_id);
    const connectionsByDevice = groupBy(connections, (row) => row.device_id);
    const activeByDevice = new Map(
      activeCounts.map((row) => [row.device_id, row.active_count] as const),
    );

    return devices.map((device) => {
      const deviceConnections = connectionsByDevice.get(device.id) ?? [];
      return {
        id: device.id,
        ownerUserId: device.owner_user_id,
        name: device.name,
        platform: device.platform,
        status: device.status,
        createdAt: new Date(device.created_at).toISOString(),
        lastSeenAt:
          device.last_seen_at === null ? null : new Date(device.last_seen_at).toISOString(),
        revokedAt:
          device.revoked_at === null ? null : new Date(device.revoked_at).toISOString(),
        bindings: (bindingsByDevice.get(device.id) ?? []).map(bindingView),
        activeConnectionCount: activeByDevice.get(device.id) ?? 0,
        recentConnections: deviceConnections
          .slice(0, NETWORK_LIMITS.deviceConnectionsShown)
          .map(connectionView),
      };
    });
  }
}

function groupBy<T>(rows: readonly T[], key: (row: T) => string): Map<string, T[]> {
  const result = new Map<string, T[]>();
  for (const row of rows) {
    const value = key(row);
    const list = result.get(value) ?? [];
    list.push(row);
    result.set(value, list);
  }
  return result;
}

async function touchDevice(tx: DbExecutor, deviceId: string): Promise<void> {
  await tx`
    update devices set last_seen_at = clock_timestamp() where id = ${deviceId}
  `;
}

function normalizePairingCode(value: string): string {
  const code = value.trim().toUpperCase();
  if (code.length !== NETWORK_LIMITS.pairingCodeLength) {
    throw new AppError('INVALID_ARGUMENT', 'pairingCode is invalid');
  }
  return code;
}

function generatePairingCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(NETWORK_LIMITS.pairingCodeLength));
  let code = '';
  for (const byte of bytes) {
    code += PAIRING_ALPHABET[byte % PAIRING_ALPHABET.length];
  }
  return code;
}

function hashPairingCode(code: string): string {
  return createHash('sha256').update(`${PAIRING_HASH_PREFIX}${code}`).digest('hex');
}
