/** File-domain thresholds live here; call sites must not copy them. */
export const FILE_LIMITS = {
  pathMaxBytes: 1800,
  queryMaxLength: 512,
  metadataMaxBytes: 16 * 1024,
  requestIdMaxLength: 200,
  uploadMaxBytes: 16 * 1024 * 1024,
  inlineTextMaxBytes: 256 * 1024,
  listPageDefault: 50,
  listPageMax: 200,
  historyPageDefault: 50,
  historyPageMax: 200,
  searchPageDefault: 50,
  searchPageMax: 200,
  downloadTicketTtlSeconds: 300,
  downloadTicketTtlMaxSeconds: 900,
  spaceTemplate: ['/Research', '/Decisions', '/Deliverables'] as const,
  lastErrorMaxLength: 500,
} as const;
