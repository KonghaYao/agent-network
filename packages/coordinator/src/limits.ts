/**
 * Proactive triage is bounded autonomy: one coalescing window, one run per
 * project, a hard hourly budget and a bounded queue. Values live here so the
 * repository, controller and UI describe the same limits.
 */
export const PROACTIVE_LIMITS = {
  /** Board events younger than this stay in the current coalescing window. */
  windowMs: 20_000,
  /** A project never starts proactive runs closer together than this. */
  minIntervalMs: 60_000,
  /** Hard ceiling per project over the trailing hour. */
  runsPerHour: 6,
  /** Pending rows per binding; older overflow is dropped as ignored. */
  queueMax: 200,
  /** Event rows scanned and consumed per tick. */
  batchMax: 200,
  /** Events table overlap so same-transaction rows are not skipped. */
  scanOverlapMs: 10_000,
  /** Poll cadence; the trigger is the committed event, not this timer. */
  tickIntervalMs: 5_000,
  /** Context size caps keep the prompt bounded. */
  contextTaskMax: 50,
  contextRecentEventMax: 20,
} as const;
