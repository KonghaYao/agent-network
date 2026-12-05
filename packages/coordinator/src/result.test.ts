import { describe, expect, test } from 'bun:test';
import { normalizeRunResult } from './result.ts';
import type { SwarmItem, SwarmTurn } from '@webots/peri-swarm';

const TURN: SwarmTurn = {
  id: 'turn_input_input-1',
  status: 'completed',
  error: null,
  createdAt: 10,
  completedAt: 20,
  usage: { calls: 4, input_tokens: 100, output_tokens: 20, total_tokens: 120 },
};

function item(partial: Partial<SwarmItem>): SwarmItem {
  return {
    type: null,
    id: null,
    turnId: TURN.id,
    name: null,
    callId: null,
    role: null,
    status: null,
    content: [],
    output: null,
    error: null,
    ...partial,
  };
}

describe('coordinator result summary', () => {
  test('keeps reference ids and counters, never assistant text', () => {
    const items: SwarmItem[] = [
      item({
        type: 'function_call',
        id: 'call-item',
        name: 'mcp__webots_coordinator__task_create',
        callId: 'call-1',
      }),
      item({
        type: 'function_call_output',
        id: 'output-item',
        callId: 'call-1',
        output: JSON.stringify({
          task: { id: 'task-1' },
          replayed: false,
        }),
      }),
      item({
        type: 'function_call',
        id: 'call-item-2',
        name: 'mcp__webots_coordinator__network_send',
        callId: 'call-2',
      }),
      item({
        type: 'function_call_output',
        id: 'output-item-2',
        callId: 'call-2',
        output: JSON.stringify({
          message_id: 'message-1',
          delivery_ids: ['delivery-1'],
        }),
      }),
      item({
        type: 'message',
        id: 'assistant-1',
        role: 'assistant',
        content: [{ type: 'output_text', text: 'secret body' }],
      }),
    ];

    const result = normalizeRunResult('run-1', TURN, items);
    expect(result.task_ids).toEqual(['task-1']);
    expect(result.message_ids).toEqual(['message-1']);
    expect(result.delivery_ids).toEqual(['delivery-1']);
    expect(result.assistant_message_ids).toEqual(['assistant-1']);
    expect(result.missing_reply).toBe(false);
    expect(result.tool_calls).toEqual({
      count: 2,
      names: [
        'mcp__webots_coordinator__task_create',
        'mcp__webots_coordinator__network_send',
      ],
      failed: 0,
    });
    expect(JSON.stringify(result)).not.toContain('secret body');
  });

  test('flags a missing assistant reply and failed tool outputs', () => {
    const result = normalizeRunResult('run-1', TURN, [
      item({
        type: 'function_call',
        name: 'mcp__webots_coordinator__network_me',
        callId: 'call-1',
      }),
      item({
        type: 'function_call_output',
        callId: 'call-1',
        status: 'failed',
        error: 'FORBIDDEN',
      }),
    ]);
    expect(result.missing_reply).toBe(true);
    expect(result.tool_calls).toMatchObject({ count: 1, failed: 1 });
  });

  test('uses the nested MCP call name when the wrapper shares a call id', () => {
    const result = normalizeRunResult('run-1', TURN, [
      item({
        type: 'function_call',
        name: 'ToolInvoke',
        callId: 'call-1',
      }),
      item({
        type: 'function_call',
        name: 'mcp__webots_coordinator__network_me',
        callId: 'call-1',
      }),
      item({
        type: 'function_call_output',
        callId: 'call-1',
        output: JSON.stringify({ user_id: 'coordinator-1' }),
      }),
    ]);
    expect(result.tool_calls).toEqual({
      count: 1,
      names: ['mcp__webots_coordinator__network_me'],
      failed: 0,
    });
  });
});
