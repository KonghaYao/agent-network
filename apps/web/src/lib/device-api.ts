import { ApiError, readCsrfToken, request } from './api.ts';

export interface DeviceBindingView {
  readonly id: string;
  readonly deviceId: string;
  readonly userId: string;
  readonly status: 'active' | 'revoked';
  readonly connectionGeneration: string;
  readonly boundAt: string;
  readonly revokedAt: string | null;
}

export interface DeviceConnectionView {
  readonly id: string;
  readonly bindingId: string;
  readonly deviceId: string;
  readonly userId: string;
  readonly generation: string;
  readonly connectedAt: string;
  readonly lastHeartbeatAt: string;
  readonly closedAt: string | null;
  readonly closedReason: string | null;
}

export interface DeviceView {
  readonly id: string;
  readonly ownerUserId: string;
  readonly name: string;
  readonly platform: string | null;
  readonly status: 'active' | 'revoked';
  readonly createdAt: string;
  readonly lastSeenAt: string | null;
  readonly revokedAt: string | null;
  readonly bindings: readonly DeviceBindingView[];
  readonly activeConnectionCount: number;
  readonly recentConnections: readonly DeviceConnectionView[];
}

export interface PairingCodeView {
  readonly id: string;
  /** Returned exactly once; only the digest is stored. */
  readonly code: string;
  readonly deviceName: string;
  readonly expiresAt: string;
}

export interface PairingResult {
  readonly device: DeviceView;
  readonly binding: DeviceBindingView;
}

function mutationHeaders(): Record<string, string> {
  const csrf = readCsrfToken();
  if (csrf === null) throw new ApiError(403, 'FORBIDDEN', '缺少 CSRF 令牌，请刷新页面');
  return { 'x-csrf-token': csrf };
}

function post<T>(path: string, body: unknown): Promise<T> {
  return request<T>(path, {
    method: 'POST',
    headers: mutationHeaders(),
    body: JSON.stringify(body),
  });
}

function remove<T>(path: string): Promise<T> {
  return request<T>(path, { method: 'DELETE', headers: mutationHeaders() });
}

export function listDevices(): Promise<readonly DeviceView[]> {
  return request<{ devices: DeviceView[] }>('/api/network/devices').then(
    (body) => body.devices,
  );
}

export function createPairingCode(deviceName: string): Promise<PairingCodeView> {
  return post<{ pairing: PairingCodeView }>('/api/network/devices/pairing-codes', {
    deviceName,
  }).then((body) => body.pairing);
}

export function cancelPairingCode(pairingCodeId: string): Promise<void> {
  return post<{ ok: true }>(
    `/api/network/devices/pairing-codes/${encodeURIComponent(pairingCodeId)}/cancel`,
    {},
  ).then(() => undefined);
}

export function confirmPairingCode(code: string): Promise<PairingResult> {
  return post<PairingResult>('/api/network/devices/pairing-codes/confirm', { code });
}

export function revokeDevice(deviceId: string): Promise<DeviceView> {
  return remove<{ device: DeviceView }>(
    `/api/network/devices/${encodeURIComponent(deviceId)}`,
  ).then((body) => body.device);
}

export function listAgentDevices(agentId: string): Promise<readonly DeviceView[]> {
  return request<{ devices: DeviceView[] }>(
    `/api/agents/${encodeURIComponent(agentId)}/devices`,
  ).then((body) => body.devices);
}

export function revokeAgentDevice(
  agentId: string,
  deviceId: string,
): Promise<DeviceView> {
  return remove<{ device: DeviceView }>(
    `/api/agents/${encodeURIComponent(agentId)}/devices/${encodeURIComponent(deviceId)}`,
  ).then((body) => body.device);
}
