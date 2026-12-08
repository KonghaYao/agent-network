import { describe, expect, test } from 'bun:test';
import { COORDINATOR_TOOL_NAMES } from './contracts.ts';
import { COORDINATOR_INSTRUCTIONS, buildCoordinatorRunInput } from './prompt.ts';

describe('coordinator prompt', () => {
  test('lists the full 17-tool catalog and forbids implicit invoke', () => {
    expect(COORDINATOR_TOOL_NAMES).toHaveLength(17);
    expect(COORDINATOR_INSTRUCTIONS).toContain('network_send');
    expect(COORDINATOR_INSTRUCTIONS).toContain('Mentions are not dispatch');
    expect(COORDINATOR_INSTRUCTIONS).toContain('never ask for it');
  });

  test('run input carries binding ids and an explicit workflow without secrets', () => {
    const input = buildCoordinatorRunInput({
      runId: 'run-1',
      bindingId: 'binding-1',
      projectId: 'project-1',
      requesterUserId: 'requester-1',
      directRoomId: 'direct-room-1',
      sourceRoomId: 'group-room-1',
      replyRoomId: 'group-room-1',
      request: 'Create a task for agent-2',
    });
    expect(input).toContain('project-1');
    expect(input).toContain('direct-room-1');
    expect(input).toContain('Source room: group-room-1');
    expect(input).toContain('Reply room (post the receipt here): group-room-1');
    expect(input).toContain('network_send to room_id group-room-1');
    expect(input).toContain('task_list');
    expect(input).toContain('task_create');
    expect(input).toContain('invoke: []');
    expect(input).toContain('Create a task for agent-2');
    expect(input).not.toContain('wbc1');
  });
});
