/** Network-facing limits live here so routes, use cases and tests share them. */
export const NETWORK_LIMITS = {
  roomListMax: 100,
  groupMembersMax: 50,
  titleMax: 200,
  messagePageDefault: 50,
  messagePageMax: 200,
  inboxPageDefault: 50,
  inboxPageMax: 200,
  messageBodyMax: 20_000,
  clientMessageIdMax: 128,
  requestIdMax: 128,
  targetsMax: 50,
  reportMax: 1000,
  leaseSecondsDefault: 90,
  leaseSecondsMin: 1,
  leaseSecondsMax: 900,
} as const;
