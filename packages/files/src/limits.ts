/** File-domain thresholds live here; call sites must not copy them. */
export const FILE_LIMITS = {
  pathMaxBytes: 1800,
  queryMaxLength: 512,
  metadataMaxBytes: 16 * 1024,
  requestIdMaxLength: 200,
  uploadMaxBytes: 16 * 1024 * 1024,
  attachmentMaxCount: 5,
  /** A composer upload that no message claims is cleaned after this TTL. */
  attachmentOrphanTtlMs: 24 * 60 * 60 * 1000,
  attachmentCleanupBatchSize: 50,
  attachmentCleanupMaxAttempts: 10,
  attachmentCleanupRetryBaseMs: 60 * 1000,
  attachmentCleanupRetryMaxMs: 60 * 60 * 1000,
  /** A crashed sweep's `deleting` lease is retried after this period. */
  attachmentCleanupLeaseMs: 10 * 60 * 1000,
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
