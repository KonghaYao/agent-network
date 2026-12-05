import type { SwarmItem, SwarmTurn } from '@webots/peri-swarm';

/**
 * Summarizes one completed turn as references only. Assistant text, tool
 * arguments and model reasoning stay in Swarm; the run row keeps ids/counters
 * so Board/Network rows remain the source of truth.
 */
export function normalizeRunResult(
  runId: string,
  turn: SwarmTurn,
  items: readonly SwarmItem[],
): Record<string, unknown> {
  const scoped = items.filter(
    (item) => item.turnId === null || item.turnId === turn.id,
  );
  const calls = uniqueCalls(scoped.filter((item) => item.type === 'function_call'));
  const outputs = new Map<string, SwarmItem>();
  for (const item of scoped) {
    if (item.type === 'function_call_output' && item.callId !== null) {
      outputs.set(item.callId, item);
    }
  }

  const taskIds = new Set<string>();
  const messageIds = new Set<string>();
  const deliveryIds = new Set<string>();
  const fileRefs = new Set<string>();
  let failedTools = 0;

  for (const call of calls) {
    const output = call.callId === null ? undefined : outputs.get(call.callId);
    if (
      (output?.error !== null && output?.error !== undefined) ||
      output?.status === 'failed' ||
      call.status === 'failed'
    ) {
      failedTools += 1;
    }
    const parsed = parseOutput(output?.output);
    collectIds(parsed, taskIds, ['task', 'task_id']);
    collectIds(parsed, messageIds, ['message', 'message_id']);
    collectDeliveryIds(parsed, deliveryIds);
    collectFileRefs(parsed, fileRefs);
  }

  const assistantIds = scoped
    .filter((item) => item.type === 'message' && item.role === 'assistant')
    .map((item) => item.id)
    .filter((id): id is string => id !== null);

  return {
    run_id: runId,
    turn_id: turn.id,
    turn_status: turn.status,
    usage: numericUsage(turn.usage),
    tool_calls: {
      count: calls.length,
      names: [...new Set(calls.map((call) => call.name).filter(isString))],
      failed: failedTools,
    },
    task_ids: [...taskIds],
    message_ids: [...messageIds],
    delivery_ids: [...deliveryIds],
    file_refs: [...fileRefs],
    assistant_message_ids: assistantIds,
    missing_reply: assistantIds.length === 0,
  };
}

/**
 * Peri emits both the ToolInvoke wrapper and the nested MCP call with the same
 * call_id. Keep one representative per call, preferring the MCP tool name so
 * run results describe the actual tool instead of the wrapper.
 */
function uniqueCalls(items: readonly SwarmItem[]): readonly SwarmItem[] {
  const byCall = new Map<string, SwarmItem>();
  for (const item of items) {
    if (item.callId === null) continue;
    const existing = byCall.get(item.callId);
    if (existing === undefined) {
      byCall.set(item.callId, item);
      continue;
    }
    if (toolPriority(item) > toolPriority(existing)) byCall.set(item.callId, item);
  }
  return [...byCall.values()];
}

function toolPriority(item: SwarmItem): number {
  if (item.name?.startsWith('mcp__') === true) return 3;
  if (item.name === 'ToolInvoke' || item.name === 'ToolSearch') return 1;
  return 2;
}

function parseOutput(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return null;
  }
}

function collectIds(value: unknown, target: Set<string>, keys: readonly string[]): void {
  const record = asRecord(value);
  if (record === null) return;
  for (const key of keys) {
    const candidate = record[key];
    if (typeof candidate === 'string') target.add(candidate);
    const nested = asRecord(candidate);
    if (nested !== null && typeof nested.id === 'string') target.add(nested.id);
  }
  for (const nested of Object.values(record)) {
    if (Array.isArray(nested)) {
      for (const entry of nested) collectIds(entry, target, keys);
    } else if (typeof nested === 'object' && nested !== null) {
      collectIds(nested, target, keys);
    }
  }
}

function collectDeliveryIds(value: unknown, target: Set<string>): void {
  const record = asRecord(value);
  if (record === null) return;
  const direct = record.delivery_ids;
  if (Array.isArray(direct)) {
    for (const id of direct) if (typeof id === 'string') target.add(id);
  }
  const deliveries = record.deliveries;
  if (Array.isArray(deliveries)) {
    for (const entry of deliveries) {
      const nested = asRecord(entry);
      if (typeof nested?.id === 'string') target.add(nested.id);
    }
  }
}

function collectFileRefs(value: unknown, target: Set<string>): void {
  const record = asRecord(value);
  if (record === null) return;
  const direct = record.file_ref_id ?? record.file_id;
  if (typeof direct === 'string') target.add(direct);
  const refs = record.file_refs;
  if (Array.isArray(refs)) {
    for (const entry of refs) {
      const nested = asRecord(entry);
      const id = nested?.file_id ?? nested?.id;
      if (typeof id === 'string') target.add(id);
    }
  }
}

function numericUsage(
  usage: Readonly<Record<string, unknown>> | null,
): Record<string, number> {
  if (usage === null) return {};
  const result: Record<string, number> = {};
  for (const key of ['calls', 'input_tokens', 'output_tokens', 'total_tokens']) {
    const value = usage[key];
    if (typeof value === 'number' && Number.isFinite(value)) result[key] = value;
  }
  return result;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}
