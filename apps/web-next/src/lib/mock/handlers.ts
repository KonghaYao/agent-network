import { http, HttpResponse } from 'msw';
import type { SendMessageInput } from '@/features/messages/api/types';
import type { CreateMeetingInput } from '@/features/meetings/api/types';
import type { TaskStatus } from '@/lib/api/types';
import { mockMe } from './fixtures';
import {
  blockMockContact,
  createMockTag,
  deleteMockTag,
  getMockAnnotations,
  isMockContactError,
  listMockBlocks,
  listMockContacts,
  listMockRequests,
  listMockTags,
  removeMockContact,
  respondMockContactRequest,
  sendMockContactRequest,
  unblockMockContact,
  updateMockAnnotation,
} from './contact-state';
import {
  addMockMeetingParticipant,
  createMockMeeting,
  endMockMeeting,
  getMockMeeting,
  listMockMeetingEligibleAgents,
  listMockMeetings,
  removeMockMeetingParticipant,
  retryMockMeetingSummary,
  acceptMockInvitation as acceptMockRoomInvitation,
  approveMockJoinRequest,
  cancelMockInvitation,
  createMockDirectRoom,
  declineMockInvitation,
  dissolveMockRoom,
  getMockAttachment,
  getMockSendStatus,
  getNetworkState,
  getRoomDetail,
  inviteMockRoomMember,
  leaveMockRoom,
  listMockInbox,
  listMockJoinRequests,
  listMockMyInvitations,
  listMockPins,
  listMockRoomInvitations,
  listMockSentDeliveries,
  markMockRoomRead,
  pinMockMessage,
  queryRoomMessages,
  recallMockMessage,
  rejectMockJoinRequest,
  removeMockRoomMember,
  searchMockMessages,
  sendMockMessage,
  setMockMemberRole,
  setMockRoomAnnouncement,
  setMockRoomPolicies,
  transferMockOwnership,
  unpinMockMessage,
  uploadMockRoomAttachment,
} from './network-state';
import {
  cancelMockCoordinatorRun,
  disableMockCoordinator,
  enableMockCoordinator,
  getMockCoordinatorSnapshot,
  retryMockCoordinatorRun,
  sendMockCoordinatorMessage,
  setMockCoordinatorProactive,
  setMockCoordinatorWatch,
} from './coordinator-state';
import {
  acceptMockInvitation,
  addMockDependency,
  createMockProject,
  createMockTask,
  createMockTodo,
  deleteMockTodo,
  getMockProjectDetail,
  getMockTaskDetail,
  inviteMockMember,
  isMockProjectError,
  listMockActivity,
  listMockInvitations,
  listMockMyTasks,
  listMockProjects,
  listMockTasks,
  removeMockDependency,
  removeMockMember,
  setMockTaskHidden,
  updateMockMemberRole,
  updateMockTask,
  updateMockTodo,
} from './project-state';
import {
  createMockShare,
  historyMockFile,
  isMockLibraryError,
  listMockFiles,
  moveMockFile,
  readMockFile,
  retryMockLibrary,
  revokeMockShare,
  searchMockFiles,
  writeMockFile,
} from './library-state';
import { listMockDeliveries } from './network-state';

function errorResponse(status: number, code: string, message: string) {
  return HttpResponse.json({ error: { code, message } }, { status });
}

function contactErrorResponse(error: unknown) {
  if (isMockContactError(error)) {
    return errorResponse(error.status, error.code, error.message);
  }
  throw error;
}

function roomIdOf(params: unknown): string {
  return String((params as { roomId?: string | string[] }).roomId ?? '');
}

function meetingIdOf(params: unknown): string {
  return String((params as { meetingId?: string | string[] }).meetingId ?? '');
}

function meetingErrorResponse(kind: string) {
  switch (kind) {
    case 'not-found':
      return errorResponse(404, 'NOT_FOUND', 'Meeting not found');
    case 'forbidden':
      return errorResponse(403, 'FORBIDDEN', 'Only the meeting creator can do this');
    case 'limit':
      return errorResponse(409, 'LIMIT', 'A group can have at most 5 active meetings');
    case 'archived':
      return errorResponse(409, 'MEETING_ARCHIVED', 'The meeting is archived');
    default:
      return errorResponse(400, 'INVALID_ARGUMENT', 'Invalid meeting request');
  }
}

function messageIdOf(params: unknown): string {
  return String((params as { messageId?: string | string[] }).messageId ?? '');
}

function projectIdOf(params: unknown): string {
  return String((params as { projectId?: string | string[] }).projectId ?? '');
}

function userIdOf(params: unknown): string {
  return String((params as { userId?: string | string[] }).userId ?? '');
}

function invitationIdOf(params: unknown): string {
  return String((params as { invitationId?: string | string[] }).invitationId ?? '');
}

function runIdOf(params: unknown): string {
  return String((params as { runId?: string | string[] }).runId ?? '');
}

function taskIdOf(params: unknown): string {
  return String((params as { taskId?: string | string[] }).taskId ?? '');
}

function todoIdOf(params: unknown): string {
  return String((params as { todoId?: string | string[] }).todoId ?? '');
}

function dependsOnTaskIdOf(params: unknown): string {
  return String((params as { dependsOnTaskId?: string | string[] }).dependsOnTaskId ?? '');
}

function fileIdOf(params: unknown): string {
  return String((params as { fileId?: string | string[] }).fileId ?? '');
}

function shareIdOf(params: unknown): string {
  return String((params as { shareId?: string | string[] }).shareId ?? '');
}

function limitOf(url: URL): number {
  const raw = url.searchParams.get('limit');
  if (raw === null) return 50;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) return 50;
  return Math.min(parsed, 200);
}

function revisionOf(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

function mockError(result: {
  readonly status: number;
  readonly code: string;
  readonly message: string;
  readonly details?: readonly { readonly field?: string; readonly reason: string }[];
}) {
  return HttpResponse.json(
    {
      error: {
        code: result.code,
        message: result.message,
        ...(result.details === undefined ? {} : { details: result.details }),
      },
    },
    { status: result.status },
  );
}

/**
 * Wildcard origins keep the same handlers usable in the browser (relative
 * requests) and under Vitest/jsdom (absolute localhost requests).
 */
export const handlers = [
  http.get('*/api/me', () => HttpResponse.json(mockMe)),
  http.get('*/api/projects', () =>
    HttpResponse.json({ organizationId: 'org_peri', projects: listMockProjects() }),
  ),
  http.post('*/api/projects', async ({ request }) => {
    if (request.headers.get('x-csrf-token') === null) {
      return errorResponse(403, 'FORBIDDEN', 'CSRF token missing');
    }
    const body = (await request.json().catch(() => null)) as {
      name?: unknown;
      description?: unknown;
      memberUserIds?: unknown;
      createGroup?: unknown;
    } | null;
    if (body === null || typeof body.name !== 'string' || body.name.trim().length === 0) {
      return errorResponse(400, 'INVALID_ARGUMENT', 'name is required');
    }
    if (
      body.memberUserIds !== undefined &&
      (!Array.isArray(body.memberUserIds) ||
        body.memberUserIds.some((id) => typeof id !== 'string'))
    ) {
      return errorResponse(400, 'INVALID_ARGUMENT', 'memberUserIds must be an array of ids');
    }
    const memberUserIds = (body.memberUserIds as readonly string[] | undefined) ?? [];
    let createGroup: { title: string | null; memberUserIds: readonly string[] } | undefined;
    if (body.createGroup !== undefined) {
      if (
        typeof body.createGroup !== 'object' ||
        body.createGroup === null ||
        Array.isArray(body.createGroup)
      ) {
        return errorResponse(400, 'INVALID_ARGUMENT', 'createGroup must be an object');
      }
      const raw = body.createGroup as {
        readonly title?: unknown;
        readonly memberUserIds?: unknown;
      };
      if (
        raw.memberUserIds !== undefined &&
        (!Array.isArray(raw.memberUserIds) ||
          raw.memberUserIds.some((id) => typeof id !== 'string'))
      ) {
        return errorResponse(400, 'INVALID_ARGUMENT', 'createGroup.memberUserIds is invalid');
      }
      const groupMemberIds = (raw.memberUserIds as readonly string[] | undefined) ?? memberUserIds;
      const outsider = groupMemberIds.find((id) => !memberUserIds.includes(id));
      if (outsider !== undefined) {
        return errorResponse(422, 'TARGET_INVALID', 'Project room members must be project members');
      }
      if (groupMemberIds.length < 1) {
        return errorResponse(400, 'INVALID_ARGUMENT', 'A project group needs at least two members');
      }
      createGroup = {
        title: typeof raw.title === 'string' ? raw.title : null,
        memberUserIds: groupMemberIds,
      };
    }
    const detail = createMockProject({
      name: body.name.trim(),
      description: typeof body.description === 'string' ? body.description : null,
      memberUserIds,
      ...(createGroup === undefined ? {} : { createGroup }),
    });
    return HttpResponse.json({ project: detail, replayed: false }, { status: 201 });
  }),
  http.get('*/api/projects/:projectId', ({ params }) => {
    const detail = getMockProjectDetail(projectIdOf(params));
    if (detail === null) return errorResponse(404, 'NOT_FOUND', 'Project not found');
    return HttpResponse.json(detail);
  }),
  http.get('*/api/projects/:projectId/invitations', ({ params }) => {
    const projectId = projectIdOf(params);
    if (getMockProjectDetail(projectId) === null) {
      return errorResponse(404, 'NOT_FOUND', 'Project not found');
    }
    return HttpResponse.json({ invitations: listMockInvitations(projectId) });
  }),
  http.post('*/api/projects/:projectId/invitations', async ({ params, request }) => {
    if (request.headers.get('x-csrf-token') === null) {
      return errorResponse(403, 'FORBIDDEN', 'CSRF token missing');
    }
    const body = (await request.json().catch(() => null)) as {
      inviteeUserId?: unknown;
      role?: unknown;
    } | null;
    if (body === null || typeof body.inviteeUserId !== 'string') {
      return errorResponse(400, 'INVALID_ARGUMENT', 'inviteeUserId is required');
    }
    const role =
      body.role === 'owner' || body.role === 'admin' || body.role === 'viewer'
        ? body.role
        : 'member';
    const result = inviteMockMember(projectIdOf(params), body.inviteeUserId, role);
    if (isMockProjectError(result)) return mockError(result);
    return HttpResponse.json({ invitation: result }, { status: 201 });
  }),
  http.post('*/api/projects/:projectId/invitations/:invitationId/accept', ({ params }) => {
    const result = acceptMockInvitation(projectIdOf(params), invitationIdOf(params));
    if (isMockProjectError(result)) return mockError(result);
    return HttpResponse.json({ member: result });
  }),
  http.get('*/api/projects/:projectId/coordinator', () =>
    HttpResponse.json(getMockCoordinatorSnapshot()),
  ),
  http.post('*/api/projects/:projectId/coordinator', ({ params, request }) => {
    if (request.headers.get('x-csrf-token') === null) {
      return errorResponse(403, 'FORBIDDEN', 'CSRF token missing');
    }
    const result = enableMockCoordinator(projectIdOf(params));
    if (!result.ok) {
      return errorResponse(result.error.status, result.error.code, result.error.message);
    }
    return HttpResponse.json(result.value, { status: result.value.replayed ? 200 : 201 });
  }),
  http.delete('*/api/projects/:projectId/coordinator', ({ params }) => {
    const result = disableMockCoordinator(projectIdOf(params));
    if (!result.ok) {
      return errorResponse(result.error.status, result.error.code, result.error.message);
    }
    return HttpResponse.json({ binding: result.value });
  }),
  http.patch('*/api/projects/:projectId/coordinator/proactive', async ({ params, request }) => {
    if (request.headers.get('x-csrf-token') === null) {
      return errorResponse(403, 'FORBIDDEN', 'CSRF token missing');
    }
    const body = (await request.json().catch(() => null)) as { enabled?: unknown } | null;
    if (body === null || typeof body.enabled !== 'boolean') {
      return errorResponse(400, 'INVALID_ARGUMENT', 'enabled must be a boolean');
    }
    const result = setMockCoordinatorProactive(projectIdOf(params), body.enabled);
    if (!result.ok) {
      return errorResponse(result.error.status, result.error.code, result.error.message);
    }
    return HttpResponse.json(result.value);
  }),
  http.post('*/api/projects/:projectId/coordinator/messages', async ({ params, request }) => {
    if (request.headers.get('x-csrf-token') === null) {
      return errorResponse(403, 'FORBIDDEN', 'CSRF token missing');
    }
    const body = (await request.json().catch(() => null)) as {
      request_key?: unknown;
      body?: unknown;
    } | null;
    if (
      body === null ||
      typeof body.request_key !== 'string' ||
      !/^[A-Za-z0-9._:-]{1,200}$/.test(body.request_key) ||
      typeof body.body !== 'string' ||
      body.body.trim().length === 0
    ) {
      return errorResponse(400, 'INVALID_ARGUMENT', 'request_key and body are required');
    }
    const result = sendMockCoordinatorMessage(projectIdOf(params), {
      requestKey: body.request_key,
      body: body.body,
    });
    if (!result.ok) {
      return errorResponse(result.error.status, result.error.code, result.error.message);
    }
    return HttpResponse.json(result.value, { status: 202 });
  }),
  http.post(
    '*/api/projects/:projectId/coordinator/runs/:runId/cancel',
    async ({ params, request }) => {
      const body = (await request.json().catch(() => null)) as {
        cancel_reason?: unknown;
      } | null;
      const result = cancelMockCoordinatorRun(
        runIdOf(params),
        typeof body?.cancel_reason === 'string' ? body.cancel_reason : null,
      );
      if (!result.ok) {
        return errorResponse(result.error.status, result.error.code, result.error.message);
      }
      return HttpResponse.json({ run: result.value });
    },
  ),
  http.post('*/api/projects/:projectId/coordinator/runs/:runId/retry', ({ params }) => {
    const result = retryMockCoordinatorRun(runIdOf(params));
    if (!result.ok) {
      return errorResponse(result.error.status, result.error.code, result.error.message);
    }
    return HttpResponse.json(result.value, { status: 202 });
  }),
  http.put('*/api/projects/:projectId/coordinator/watches/:roomId', async ({ params, request }) => {
    const body = (await request.json().catch(() => null)) as {
      enabled?: unknown;
      mode?: unknown;
    } | null;
    if (body === null || typeof body.enabled !== 'boolean') {
      return errorResponse(400, 'INVALID_ARGUMENT', 'enabled must be a boolean');
    }
    if (body.mode !== undefined && body.mode !== 'mentions' && body.mode !== 'digest') {
      return errorResponse(400, 'INVALID_ARGUMENT', 'mode must be mentions or digest');
    }
    const mode = body.mode === 'mentions' || body.mode === 'digest' ? body.mode : undefined;
    const result = setMockCoordinatorWatch(projectIdOf(params), roomIdOf(params), {
      enabled: body.enabled,
      ...(mode === undefined ? {} : { mode }),
    });
    if (!result.ok) {
      return errorResponse(result.error.status, result.error.code, result.error.message);
    }
    return HttpResponse.json({ watches: result.value });
  }),
  http.patch('*/api/projects/:projectId/members/:userId', async ({ params, request }) => {
    if (request.headers.get('x-csrf-token') === null) {
      return errorResponse(403, 'FORBIDDEN', 'CSRF token missing');
    }
    const body = (await request.json().catch(() => null)) as { role?: unknown } | null;
    if (
      body === null ||
      (body.role !== 'owner' &&
        body.role !== 'admin' &&
        body.role !== 'member' &&
        body.role !== 'viewer')
    ) {
      return errorResponse(400, 'INVALID_ARGUMENT', 'role is invalid');
    }
    const result = updateMockMemberRole(projectIdOf(params), userIdOf(params), body.role);
    if (isMockProjectError(result)) return mockError(result);
    return HttpResponse.json({ member: result });
  }),
  http.delete('*/api/projects/:projectId/members/:userId', ({ params, request }) => {
    if (request.headers.get('x-csrf-token') === null) {
      return errorResponse(403, 'FORBIDDEN', 'CSRF token missing');
    }
    const result = removeMockMember(projectIdOf(params), userIdOf(params));
    if (isMockProjectError(result)) return mockError(result);
    return HttpResponse.json(result);
  }),
  http.get('*/api/projects/:projectId/activity', ({ params, request }) => {
    const projectId = projectIdOf(params);
    if (getMockProjectDetail(projectId) === null) {
      return errorResponse(404, 'NOT_FOUND', 'Project not found');
    }
    const url = new URL(request.url);
    const limit = limitOf(url);
    const taskId = url.searchParams.get('taskId');
    const activity = listMockActivity(projectId).filter(
      (item) => taskId === null || item.taskId === taskId,
    );
    return HttpResponse.json({ activity: activity.slice(0, limit) });
  }),
  http.get('*/api/projects/:projectId/tasks', ({ params, request }) => {
    const projectId = projectIdOf(params);
    if (getMockProjectDetail(projectId) === null) {
      return errorResponse(404, 'NOT_FOUND', 'Project not found');
    }
    const url = new URL(request.url);
    const limit = limitOf(url);
    const status = url.searchParams.get('status');
    const assigneeUserId = url.searchParams.get('assigneeUserId');
    const roomId = url.searchParams.get('roomId');
    return HttpResponse.json({
      tasks: listMockTasks(
        projectId,
        {
          ...(status === null ? {} : { status: status as TaskStatus }),
          ...(assigneeUserId === null ? {} : { assigneeUserId }),
          ...(roomId === null ? {} : { roomId }),
        },
        limit,
      ),
    });
  }),
  http.post('*/api/projects/:projectId/tasks', async ({ params, request }) => {
    if (request.headers.get('x-csrf-token') === null) {
      return errorResponse(403, 'FORBIDDEN', 'CSRF token missing');
    }
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (body === null || typeof body.title !== 'string') {
      return errorResponse(400, 'INVALID_ARGUMENT', 'title is required');
    }
    const todos = Array.isArray(body.todos)
      ? body.todos.flatMap((item) => {
          if (typeof item !== 'object' || item === null) return [];
          const title = (item as { title?: unknown }).title;
          return typeof title === 'string' && title.trim().length > 0 ? [{ title }] : [];
        })
      : [];
    const result = createMockTask(projectIdOf(params), {
      title: body.title,
      description: typeof body.description === 'string' ? body.description : null,
      assigneeUserId: typeof body.assigneeUserId === 'string' ? body.assigneeUserId : null,
      sourceRoomId: typeof body.sourceRoomId === 'string' ? body.sourceRoomId : null,
      todos,
    });
    if (isMockProjectError(result)) return mockError(result);
    return HttpResponse.json({ task: result, replayed: false }, { status: 201 });
  }),
  http.get('*/api/tasks/my', ({ request }) => {
    const url = new URL(request.url);
    const filter = url.searchParams.get('filter') === 'created' ? 'created' : 'assigned';
    const status = url.searchParams.get('status');
    return HttpResponse.json({
      tasks: listMockMyTasks({
        filter,
        ...(status === null ? {} : { status: status as TaskStatus }),
        limit: limitOf(url),
      }),
    });
  }),
  http.get('*/api/tasks/:taskId', ({ params }) => {
    const task = getMockTaskDetail(taskIdOf(params));
    if (task === null) return errorResponse(404, 'NOT_FOUND', 'Task not found');
    return HttpResponse.json({ task });
  }),
  http.patch('*/api/tasks/:taskId', async ({ params, request }) => {
    if (request.headers.get('x-csrf-token') === null) {
      return errorResponse(403, 'FORBIDDEN', 'CSRF token missing');
    }
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (body === null) return errorResponse(400, 'INVALID_ARGUMENT', 'body is required');
    const sharedFields = [
      'title',
      'description',
      'status',
      'assigneeUserId',
      'sortKey',
      'blockedReason',
      'closedReason',
      'resultSummary',
      'expectedAssignmentRevision',
    ].filter((field) => body[field] !== undefined);
    if (body.hidden === true || body.hidden === false) {
      if (sharedFields.length === 0) {
        const hidden = setMockTaskHidden(taskIdOf(params), body.hidden);
        if (isMockProjectError(hidden)) return mockError(hidden);
        return HttpResponse.json({ task: hidden });
      }
    }
    if (body.revision === undefined) {
      return errorResponse(400, 'INVALID_ARGUMENT', 'revision is required');
    }
    const revision = revisionOf(body.revision);
    if (revision === null) {
      return errorResponse(400, 'INVALID_ARGUMENT', 'revision is invalid');
    }
    const expectedAssignmentRevision = revisionOf(body.expectedAssignmentRevision);
    const result = updateMockTask(taskIdOf(params), {
      revision,
      ...(typeof body.title === 'string' ? { title: body.title } : {}),
      ...(body.description === undefined
        ? {}
        : { description: typeof body.description === 'string' ? body.description : null }),
      ...(typeof body.status === 'string' ? { status: body.status as TaskStatus } : {}),
      ...(body.assigneeUserId === undefined
        ? {}
        : { assigneeUserId: typeof body.assigneeUserId === 'string' ? body.assigneeUserId : null }),
      ...(typeof body.blockedReason === 'string' ? { blockedReason: body.blockedReason } : {}),
      ...(typeof body.closedReason === 'string' ? { closedReason: body.closedReason } : {}),
      ...(expectedAssignmentRevision === null ? {} : { expectedAssignmentRevision }),
    });
    if (isMockProjectError(result)) return mockError(result);
    if (body.hidden === true || body.hidden === false) {
      const hidden = setMockTaskHidden(taskIdOf(params), body.hidden);
      if (isMockProjectError(hidden)) return mockError(hidden);
      return HttpResponse.json({ task: hidden });
    }
    return HttpResponse.json({ task: result });
  }),
  http.post('*/api/tasks/:taskId/hide', ({ params, request }) => {
    if (request.headers.get('x-csrf-token') === null) {
      return errorResponse(403, 'FORBIDDEN', 'CSRF token missing');
    }
    const result = setMockTaskHidden(taskIdOf(params), true);
    if (isMockProjectError(result)) return mockError(result);
    return HttpResponse.json({ task: result });
  }),
  http.delete('*/api/tasks/:taskId/hide', ({ params, request }) => {
    if (request.headers.get('x-csrf-token') === null) {
      return errorResponse(403, 'FORBIDDEN', 'CSRF token missing');
    }
    const result = setMockTaskHidden(taskIdOf(params), false);
    if (isMockProjectError(result)) return mockError(result);
    return HttpResponse.json({ task: result });
  }),
  http.post('*/api/tasks/:taskId/todos', async ({ params, request }) => {
    if (request.headers.get('x-csrf-token') === null) {
      return errorResponse(403, 'FORBIDDEN', 'CSRF token missing');
    }
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (body === null || typeof body.title !== 'string') {
      return errorResponse(400, 'INVALID_ARGUMENT', 'title is required');
    }
    const result = createMockTodo(taskIdOf(params), {
      title: body.title,
      ...(typeof body.assigneeUserId === 'string' ? { assigneeUserId: body.assigneeUserId } : {}),
    });
    if (isMockProjectError(result)) return mockError(result);
    return HttpResponse.json({ todo: result }, { status: 201 });
  }),
  http.patch('*/api/tasks/:taskId/todos/:todoId', async ({ params, request }) => {
    if (request.headers.get('x-csrf-token') === null) {
      return errorResponse(403, 'FORBIDDEN', 'CSRF token missing');
    }
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (body === null || body.revision === undefined) {
      return errorResponse(400, 'INVALID_ARGUMENT', 'revision is required');
    }
    const revision = revisionOf(body.revision);
    if (revision === null) {
      return errorResponse(400, 'INVALID_ARGUMENT', 'revision is invalid');
    }
    const result = updateMockTodo(taskIdOf(params), todoIdOf(params), {
      revision,
      ...(typeof body.title === 'string' ? { title: body.title } : {}),
      ...(typeof body.status === 'string' ? { status: body.status as TaskStatus } : {}),
      ...(body.assigneeUserId === undefined
        ? {}
        : { assigneeUserId: typeof body.assigneeUserId === 'string' ? body.assigneeUserId : null }),
    });
    if (isMockProjectError(result)) return mockError(result);
    return HttpResponse.json({ todo: result });
  }),
  http.delete('*/api/tasks/:taskId/todos/:todoId', ({ params, request }) => {
    if (request.headers.get('x-csrf-token') === null) {
      return errorResponse(403, 'FORBIDDEN', 'CSRF token missing');
    }
    const result = deleteMockTodo(taskIdOf(params), todoIdOf(params));
    if (isMockProjectError(result)) return mockError(result);
    return HttpResponse.json({ ok: true });
  }),
  http.post('*/api/tasks/:taskId/dependencies', async ({ params, request }) => {
    if (request.headers.get('x-csrf-token') === null) {
      return errorResponse(403, 'FORBIDDEN', 'CSRF token missing');
    }
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (body === null || typeof body.dependsOnTaskId !== 'string') {
      return errorResponse(400, 'INVALID_ARGUMENT', 'dependsOnTaskId is required');
    }
    const result = addMockDependency(taskIdOf(params), body.dependsOnTaskId);
    if (isMockProjectError(result)) return mockError(result);
    return HttpResponse.json({ dependency: result }, { status: 201 });
  }),
  http.delete('*/api/tasks/:taskId/dependencies/:dependsOnTaskId', ({ params, request }) => {
    if (request.headers.get('x-csrf-token') === null) {
      return errorResponse(403, 'FORBIDDEN', 'CSRF token missing');
    }
    const result = removeMockDependency(taskIdOf(params), dependsOnTaskIdOf(params));
    if (isMockProjectError(result)) return mockError(result);
    return HttpResponse.json({ ok: true });
  }),
  http.get('*/api/network/deliveries', ({ request }) => {
    const url = new URL(request.url);
    const status = url.searchParams.get('status');
    return HttpResponse.json({
      deliveries: listMockDeliveries(
        status === null
          ? undefined
          : (status as 'pending' | 'claimed' | 'completed' | 'failed' | 'cancelled'),
        limitOf(url),
      ),
    });
  }),
  http.get('*/api/files/projects/:projectId/entries', ({ params, request }) => {
    const projectId = projectIdOf(params);
    if (getMockProjectDetail(projectId) === null) {
      return errorResponse(404, 'NOT_FOUND', 'Project not found');
    }
    const url = new URL(request.url);
    const cursor = url.searchParams.get('cursor');
    return HttpResponse.json(
      listMockFiles(projectId, {
        path: url.searchParams.get('path') ?? '/',
        ...(cursor === null ? {} : { cursor }),
        limit: limitOf(url),
      }),
    );
  }),
  http.get('*/api/files/projects/:projectId/search', ({ params, request }) => {
    const projectId = projectIdOf(params);
    if (getMockProjectDetail(projectId) === null) {
      return errorResponse(404, 'NOT_FOUND', 'Project not found');
    }
    const url = new URL(request.url);
    const cursor = url.searchParams.get('cursor');
    const result = searchMockFiles(projectId, {
      ...(url.searchParams.get('q') === null ? {} : { query: url.searchParams.get('q') ?? '' }),
      ...(url.searchParams.get('path_prefix') === null
        ? {}
        : { pathPrefix: url.searchParams.get('path_prefix') ?? '' }),
      ...(cursor === null ? {} : { cursor }),
      limit: limitOf(url),
    });
    if (isMockLibraryError(result)) return mockError(result);
    return HttpResponse.json(result);
  }),
  http.get('*/api/files/projects/:projectId/files/:fileId/versions', ({ params, request }) => {
    const projectId = projectIdOf(params);
    if (getMockProjectDetail(projectId) === null) {
      return errorResponse(404, 'NOT_FOUND', 'Project not found');
    }
    const url = new URL(request.url);
    const cursor = url.searchParams.get('cursor');
    const result = historyMockFile(projectId, fileIdOf(params), {
      ...(cursor === null ? {} : { cursor }),
      limit: limitOf(url),
    });
    if (isMockLibraryError(result)) return mockError(result);
    return HttpResponse.json(result);
  }),
  http.get('*/api/files/projects/:projectId/files/:fileId', ({ params, request }) => {
    const projectId = projectIdOf(params);
    if (getMockProjectDetail(projectId) === null) {
      return errorResponse(404, 'NOT_FOUND', 'Project not found');
    }
    const url = new URL(request.url);
    const versionId = url.searchParams.get('version_id');
    const result = readMockFile(
      projectId,
      fileIdOf(params),
      versionId === null ? undefined : versionId,
    );
    if (isMockLibraryError(result)) return mockError(result);
    return HttpResponse.json(result);
  }),
  http.post('*/api/files/projects/:projectId/writes', async ({ params, request }) => {
    if (request.headers.get('x-csrf-token') === null) {
      return errorResponse(403, 'FORBIDDEN', 'CSRF token missing');
    }
    const projectId = projectIdOf(params);
    if (getMockProjectDetail(projectId) === null) {
      return errorResponse(404, 'NOT_FOUND', 'Project not found');
    }
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (body === null || typeof body.request_id !== 'string') {
      return errorResponse(400, 'INVALID_ARGUMENT', 'request_id is required');
    }
    const result = writeMockFile(projectId, body.request_id, {
      ...(typeof body.path === 'string' ? { path: body.path } : {}),
      ...(typeof body.file_id === 'string' ? { file_id: body.file_id } : {}),
      ...(typeof body.base_version === 'string' ? { base_version: body.base_version } : {}),
      ...(typeof body.text === 'string' ? { text: body.text } : {}),
      ...(typeof body.data_base64 === 'string' ? { data_base64: body.data_base64 } : {}),
    });
    if (isMockLibraryError(result)) return mockError(result);
    return HttpResponse.json(result, { status: result.created ? 201 : 200 });
  }),
  http.patch('*/api/files/projects/:projectId/files/:fileId', async ({ params, request }) => {
    if (request.headers.get('x-csrf-token') === null) {
      return errorResponse(403, 'FORBIDDEN', 'CSRF token missing');
    }
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (body === null || typeof body.path !== 'string') {
      return errorResponse(400, 'INVALID_ARGUMENT', 'path is required');
    }
    const revision =
      typeof body.expected_revision === 'number'
        ? body.expected_revision
        : Number(body.expected_revision);
    if (!Number.isInteger(revision)) {
      return errorResponse(400, 'INVALID_ARGUMENT', 'expected_revision is required');
    }
    const result = moveMockFile(projectIdOf(params), fileIdOf(params), {
      path: body.path,
      expected_revision: revision,
    });
    if (isMockLibraryError(result)) return mockError(result);
    return HttpResponse.json(result);
  }),
  http.post('*/api/files/projects/:projectId/library/retry', ({ params, request }) => {
    if (request.headers.get('x-csrf-token') === null) {
      return errorResponse(403, 'FORBIDDEN', 'CSRF token missing');
    }
    const projectId = projectIdOf(params);
    if (getMockProjectDetail(projectId) === null) {
      return errorResponse(404, 'NOT_FOUND', 'Project not found');
    }
    return HttpResponse.json({ space: retryMockLibrary(projectId) });
  }),
  http.post('*/api/files/projects/:projectId/files/:fileId/shares', async ({ params, request }) => {
    if (request.headers.get('x-csrf-token') === null) {
      return errorResponse(403, 'FORBIDDEN', 'CSRF token missing');
    }
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const result = createMockShare(
      projectIdOf(params),
      fileIdOf(params),
      typeof body?.version_id === 'string' ? body.version_id : undefined,
    );
    if (isMockLibraryError(result)) return mockError(result);
    return HttpResponse.json(result, { status: 201 });
  }),
  http.delete('*/api/files/shares/:shareId', ({ params, request }) => {
    if (request.headers.get('x-csrf-token') === null) {
      return errorResponse(403, 'FORBIDDEN', 'CSRF token missing');
    }
    const result = revokeMockShare(shareIdOf(params));
    if (isMockLibraryError(result)) return mockError(result);
    return HttpResponse.json(result);
  }),
  http.get('*/files/download', () =>
    HttpResponse.text('mock download', {
      headers: { 'content-type': 'application/octet-stream', 'cache-control': 'private, no-store' },
    }),
  ),
  http.get('*/api/agents/people', () => {
    const people = [
      { userId: mockMe.user.id, displayName: mockMe.user.displayName, avatarUrl: null },
      ...listMockContacts()
        .filter((contact) => contact.kind === 'human')
        .map((contact) => ({
          userId: contact.userId,
          displayName: contact.displayName,
          avatarUrl: null,
        })),
    ];
    return HttpResponse.json({ people });
  }),
  http.get('*/api/agents', () => {
    const agents = listMockContacts()
      .filter((contact) => contact.kind === 'agent')
      .map((contact) => ({
        id: contact.userId,
        kind: 'agent',
        displayName: contact.displayName,
        avatarUrl: null,
        description: null,
        status: 'active',
        archivedAt: null,
      }));
    return HttpResponse.json({ agents });
  }),
  http.get('*/api/network/contacts', () => HttpResponse.json({ contacts: listMockContacts() })),
  http.delete('*/api/network/contacts/:userId', ({ params, request }) => {
    if (request.headers.get('x-csrf-token') === null) {
      return errorResponse(403, 'FORBIDDEN', 'CSRF token missing');
    }
    return HttpResponse.json({ removed: removeMockContact(userIdOf(params)) });
  }),
  http.get('*/api/network/contact-requests', ({ request }) => {
    const url = new URL(request.url);
    const direction = url.searchParams.get('direction') === 'outgoing' ? 'outgoing' : 'incoming';
    const status = url.searchParams.get('status');
    try {
      return HttpResponse.json({
        requests: listMockRequests(
          direction,
          status === null ? null : (status as 'pending' | 'accepted' | 'declined' | 'cancelled'),
        ),
      });
    } catch (error) {
      return contactErrorResponse(error);
    }
  }),
  http.post('*/api/network/contact-requests', async ({ request }) => {
    if (request.headers.get('x-csrf-token') === null) {
      return errorResponse(403, 'FORBIDDEN', 'CSRF token missing');
    }
    const body = (await request.json().catch(() => null)) as {
      targetUserId?: unknown;
      message?: unknown;
    } | null;
    if (body === null || typeof body.targetUserId !== 'string') {
      return errorResponse(400, 'INVALID_ARGUMENT', 'targetUserId is required');
    }
    try {
      return HttpResponse.json(
        sendMockContactRequest(
          body.targetUserId,
          typeof body.message === 'string' ? body.message : null,
        ),
      );
    } catch (error) {
      return contactErrorResponse(error);
    }
  }),
  http.post('*/api/network/contact-requests/:requestId/:action', ({ params, request }) => {
    if (request.headers.get('x-csrf-token') === null) {
      return errorResponse(403, 'FORBIDDEN', 'CSRF token missing');
    }
    const action = String(params['action'] ?? '');
    if (action !== 'accept' && action !== 'decline' && action !== 'cancel') {
      return errorResponse(400, 'INVALID_ARGUMENT', 'action is invalid');
    }
    try {
      return HttpResponse.json(
        respondMockContactRequest(String(params['requestId'] ?? ''), action),
      );
    } catch (error) {
      return contactErrorResponse(error);
    }
  }),
  http.get('*/api/network/annotations', ({ request }) => {
    const url = new URL(request.url);
    const raw = url.searchParams.get('userIds');
    if (raw === null || raw.trim() === '') {
      return errorResponse(400, 'INVALID_ARGUMENT', 'userIds is required');
    }
    const userIds = raw
      .split(',')
      .map((value) => value.trim())
      .filter((value) => value.length > 0);
    try {
      return HttpResponse.json({ annotations: getMockAnnotations(userIds) });
    } catch (error) {
      return contactErrorResponse(error);
    }
  }),
  http.put('*/api/network/annotations/:userId', async ({ params, request }) => {
    if (request.headers.get('x-csrf-token') === null) {
      return errorResponse(403, 'FORBIDDEN', 'CSRF token missing');
    }
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (body === null) return errorResponse(400, 'INVALID_ARGUMENT', 'Invalid request body');
    try {
      const annotation = updateMockAnnotation(userIdOf(params), {
        ...(body['remark'] === undefined ? {} : { remark: body['remark'] as string | null }),
        ...(body['tagIds'] === undefined ? {} : { tagIds: body['tagIds'] as string[] }),
      });
      return HttpResponse.json({ annotation });
    } catch (error) {
      return contactErrorResponse(error);
    }
  }),
  http.get('*/api/network/tags', () => HttpResponse.json({ tags: listMockTags() })),
  http.post('*/api/network/tags', async ({ request }) => {
    if (request.headers.get('x-csrf-token') === null) {
      return errorResponse(403, 'FORBIDDEN', 'CSRF token missing');
    }
    const body = (await request.json().catch(() => null)) as { name?: unknown } | null;
    if (body === null || typeof body.name !== 'string') {
      return errorResponse(400, 'INVALID_ARGUMENT', 'name is required');
    }
    try {
      return HttpResponse.json({ tag: createMockTag(body.name) });
    } catch (error) {
      return contactErrorResponse(error);
    }
  }),
  http.delete('*/api/network/tags/:tagId', ({ params, request }) => {
    if (request.headers.get('x-csrf-token') === null) {
      return errorResponse(403, 'FORBIDDEN', 'CSRF token missing');
    }
    if (!deleteMockTag(String(params['tagId'] ?? ''))) {
      return errorResponse(404, 'NOT_FOUND', 'Tag not found');
    }
    return new HttpResponse(null, { status: 204 });
  }),
  http.get('*/api/network/blocks', () => HttpResponse.json({ blocks: listMockBlocks() })),
  http.post('*/api/network/blocks', async ({ request }) => {
    if (request.headers.get('x-csrf-token') === null) {
      return errorResponse(403, 'FORBIDDEN', 'CSRF token missing');
    }
    const body = (await request.json().catch(() => null)) as {
      userId?: unknown;
      reason?: unknown;
    } | null;
    if (body === null || typeof body.userId !== 'string') {
      return errorResponse(400, 'INVALID_ARGUMENT', 'userId is required');
    }
    try {
      return HttpResponse.json({
        block: blockMockContact(body.userId, typeof body.reason === 'string' ? body.reason : null),
      });
    } catch (error) {
      return contactErrorResponse(error);
    }
  }),
  http.delete('*/api/network/blocks/:userId', ({ params, request }) => {
    if (request.headers.get('x-csrf-token') === null) {
      return errorResponse(403, 'FORBIDDEN', 'CSRF token missing');
    }
    return HttpResponse.json({ removed: unblockMockContact(userIdOf(params)) });
  }),
  http.get('*/api/meetings/eligible-agents', ({ request }) => {
    const parentRoomId = new URL(request.url).searchParams.get('parentRoomId') ?? '';
    const agents = listMockMeetingEligibleAgents(parentRoomId);
    if (agents === null) return errorResponse(404, 'NOT_FOUND', 'Parent room not found');
    return HttpResponse.json({ agents });
  }),
  http.get('*/api/meetings', ({ request }) => {
    const url = new URL(request.url);
    const parentRoomId = url.searchParams.get('parentRoomId') ?? '';
    const rawStatus = url.searchParams.get('status') ?? 'active';
    if (rawStatus !== 'active' && rawStatus !== 'archived' && rawStatus !== 'all') {
      return errorResponse(400, 'INVALID_ARGUMENT', 'status is invalid');
    }
    const limit = Math.min(Number(url.searchParams.get('limit') ?? '20') || 20, 50);
    const page = listMockMeetings(parentRoomId, rawStatus, limit, url.searchParams.get('cursor'));
    if (page === null) return errorResponse(404, 'NOT_FOUND', 'Parent room not found');
    return HttpResponse.json(page);
  }),
  http.post('*/api/meetings', async ({ request }) => {
    if (request.headers.get('x-csrf-token') === null) {
      return errorResponse(403, 'FORBIDDEN', 'CSRF token missing');
    }
    const body = (await request.json().catch(() => null)) as Partial<CreateMeetingInput> | null;
    if (
      body === null ||
      typeof body.parentRoomId !== 'string' ||
      typeof body.requestId !== 'string' ||
      !Array.isArray(body.participantUserIds) ||
      body.participantUserIds.some((userId) => typeof userId !== 'string')
    ) {
      return errorResponse(400, 'INVALID_ARGUMENT', 'Invalid create meeting payload');
    }
    if (body.title !== undefined && typeof body.title !== 'string') {
      return errorResponse(400, 'INVALID_ARGUMENT', 'title must be a string');
    }
    const result = createMockMeeting({
      parentRoomId: body.parentRoomId,
      requestId: body.requestId,
      participantUserIds: body.participantUserIds,
      ...(body.title === undefined ? {} : { title: body.title }),
    });
    if (result.kind !== 'ok') return meetingErrorResponse(result.kind);
    return HttpResponse.json({ meeting: result.meeting, replayed: false }, { status: 201 });
  }),
  http.get('*/api/meetings/:meetingId', ({ params }) => {
    const meeting = getMockMeeting(meetingIdOf(params));
    if (meeting === null) return errorResponse(404, 'NOT_FOUND', 'Meeting not found');
    return HttpResponse.json({ meeting });
  }),
  http.post('*/api/meetings/:meetingId/end', ({ params, request }) => {
    if (request.headers.get('x-csrf-token') === null) {
      return errorResponse(403, 'FORBIDDEN', 'CSRF token missing');
    }
    const result = endMockMeeting(meetingIdOf(params));
    if (result.kind !== 'ok') return meetingErrorResponse(result.kind);
    return HttpResponse.json({ meeting: result.meeting, replayed: false });
  }),
  http.post('*/api/meetings/:meetingId/participants', async ({ params, request }) => {
    if (request.headers.get('x-csrf-token') === null) {
      return errorResponse(403, 'FORBIDDEN', 'CSRF token missing');
    }
    const body = (await request.json().catch(() => null)) as { userId?: unknown } | null;
    if (body === null || typeof body.userId !== 'string') {
      return errorResponse(400, 'INVALID_ARGUMENT', 'userId is required');
    }
    const result = addMockMeetingParticipant(meetingIdOf(params), body.userId);
    if (result.kind !== 'ok') return meetingErrorResponse(result.kind);
    return HttpResponse.json({ meeting: result.meeting });
  }),
  http.delete('*/api/meetings/:meetingId/participants/:userId', ({ params, request }) => {
    if (request.headers.get('x-csrf-token') === null) {
      return errorResponse(403, 'FORBIDDEN', 'CSRF token missing');
    }
    const result = removeMockMeetingParticipant(meetingIdOf(params), userIdOf(params));
    if (result.kind !== 'ok') return meetingErrorResponse(result.kind);
    return HttpResponse.json({ meeting: result.meeting });
  }),
  http.post('*/api/meetings/:meetingId/summary/retry', ({ params, request }) => {
    if (request.headers.get('x-csrf-token') === null) {
      return errorResponse(403, 'FORBIDDEN', 'CSRF token missing');
    }
    const result = retryMockMeetingSummary(meetingIdOf(params));
    if (result.kind !== 'ok') return meetingErrorResponse(result.kind);
    return HttpResponse.json({ meeting: result.meeting });
  }),
  http.get('*/api/network/rooms', ({ request }) => {
    const url = new URL(request.url);
    const limit = Math.min(Number(url.searchParams.get('limit') ?? '50') || 50, 100);
    return HttpResponse.json({
      rooms: getNetworkState()
        .rooms.filter((room) => room.kind !== 'meeting')
        .slice(0, limit),
    });
  }),
  http.post('*/api/network/rooms/direct', async ({ request }) => {
    if (request.headers.get('x-csrf-token') === null) {
      return errorResponse(403, 'FORBIDDEN', 'CSRF token missing');
    }
    const body = (await request.json().catch(() => null)) as { peerUserId?: unknown } | null;
    if (body === null || typeof body.peerUserId !== 'string') {
      return errorResponse(400, 'INVALID_ARGUMENT', 'peerUserId is required');
    }
    const room = createMockDirectRoom(body.peerUserId);
    if (room === null) return errorResponse(404, 'NOT_FOUND', 'Contact not found');
    return HttpResponse.json({ room });
  }),
  http.post('*/api/network/rooms/:roomId/leave', ({ params }) => {
    const result = leaveMockRoom(roomIdOf(params));
    if (result === null) return errorResponse(404, 'NOT_FOUND', 'Room not found');
    return HttpResponse.json(result);
  }),
  http.get('*/api/network/rooms/:roomId', ({ params }) => {
    const room = getRoomDetail(roomIdOf(params));
    if (room === null) return errorResponse(404, 'NOT_FOUND', 'Room not found');
    return HttpResponse.json({ room });
  }),
  http.get('*/api/network/rooms/:roomId/mention-suggestions', ({ params }) => {
    const room = getRoomDetail(roomIdOf(params));
    if (room === null) return errorResponse(404, 'NOT_FOUND', 'Room not found');
    // Fixtures have no @ history; tests override this handler when needed.
    return HttpResponse.json({ suggestions: [] });
  }),
  http.get('*/api/network/inbox', ({ request }) => {
    const url = new URL(request.url);
    const category = url.searchParams.get('category') ?? 'all';
    if (!['all', 'notification', 'pending', 'receipt'].includes(category)) {
      return errorResponse(400, 'INVALID_ARGUMENT', 'category is invalid');
    }
    const afterSeq = url.searchParams.get('afterSeq') ?? undefined;
    return HttpResponse.json(
      listMockInbox(
        category as 'all' | 'notification' | 'pending' | 'receipt',
        afterSeq,
        limitOf(url),
      ),
    );
  }),
  http.get('*/api/network/invitations', ({ request }) => {
    const url = new URL(request.url);
    const status = (url.searchParams.get('status') ?? 'pending') as
      'pending' | 'accepted' | 'declined' | 'cancelled' | 'expired';
    return HttpResponse.json({ invitations: listMockMyInvitations(status) });
  }),
  http.get('*/api/network/rooms/:roomId/invitations', ({ params, request }) => {
    const url = new URL(request.url);
    const status = (url.searchParams.get('status') ?? 'pending') as
      'pending' | 'accepted' | 'declined' | 'cancelled' | 'expired';
    return HttpResponse.json({ invitations: listMockRoomInvitations(roomIdOf(params), status) });
  }),
  http.post('*/api/network/rooms/:roomId/invitations', async ({ params, request }) => {
    if (request.headers.get('x-csrf-token') === null) {
      return errorResponse(403, 'FORBIDDEN', 'CSRF token missing');
    }
    const body = (await request.json().catch(() => null)) as {
      inviteeUserId?: unknown;
      role?: unknown;
    } | null;
    if (body === null || typeof body.inviteeUserId !== 'string') {
      return errorResponse(400, 'INVALID_ARGUMENT', 'inviteeUserId is required');
    }
    const role = body.role === 'admin' ? 'admin' : 'member';
    const result = inviteMockRoomMember(roomIdOf(params), body.inviteeUserId, role);
    if (result === null) {
      return errorResponse(400, 'TARGET_INVALID', 'Invitee is not an eligible member');
    }
    return HttpResponse.json(result);
  }),
  http.post('*/api/network/invitations/:invitationId/accept', ({ params }) => {
    const room = acceptMockRoomInvitation(String(params.invitationId ?? ''));
    if (room === null) return errorResponse(404, 'NOT_FOUND', 'Invitation not found');
    return HttpResponse.json({ room });
  }),
  http.post('*/api/network/invitations/:invitationId/decline', ({ params }) => {
    const invitation = declineMockInvitation(String(params.invitationId ?? ''));
    if (invitation === null) return errorResponse(404, 'NOT_FOUND', 'Invitation not found');
    return HttpResponse.json({ invitation });
  }),
  http.post('*/api/network/invitations/:invitationId/cancel', ({ params }) => {
    const invitation = cancelMockInvitation(String(params.invitationId ?? ''));
    if (invitation === null) return errorResponse(404, 'NOT_FOUND', 'Invitation not found');
    return HttpResponse.json({ invitation });
  }),
  http.get('*/api/network/rooms/:roomId/join-requests', ({ params, request }) => {
    const url = new URL(request.url);
    const status = (url.searchParams.get('status') ?? 'pending') as
      'pending' | 'approved' | 'rejected' | 'cancelled' | 'expired';
    return HttpResponse.json({ requests: listMockJoinRequests(roomIdOf(params), status) });
  }),
  http.post('*/api/network/rooms/:roomId/join-requests/:requestId/approve', ({ params }) => {
    const member = approveMockJoinRequest(roomIdOf(params), String(params.requestId ?? ''));
    if (member === null) return errorResponse(404, 'NOT_FOUND', 'Join request not found');
    return HttpResponse.json({ member });
  }),
  http.post('*/api/network/rooms/:roomId/join-requests/:requestId/reject', ({ params }) => {
    const request = rejectMockJoinRequest(roomIdOf(params), String(params.requestId ?? ''));
    if (request === null) return errorResponse(404, 'NOT_FOUND', 'Join request not found');
    return HttpResponse.json({ request });
  }),
  http.patch('*/api/network/rooms/:roomId/members/:userId', async ({ params, request }) => {
    if (request.headers.get('x-csrf-token') === null) {
      return errorResponse(403, 'FORBIDDEN', 'CSRF token missing');
    }
    const body = (await request.json().catch(() => null)) as { role?: unknown } | null;
    if (body?.role !== 'admin' && body?.role !== 'member') {
      return errorResponse(400, 'INVALID_ARGUMENT', 'role must be admin or member');
    }
    const member = setMockMemberRole(roomIdOf(params), String(params.userId ?? ''), body.role);
    if (member === null) return errorResponse(404, 'NOT_FOUND', 'Member not found');
    return HttpResponse.json({ member });
  }),
  http.patch('*/api/network/rooms/:roomId/policies', async ({ params, request }) => {
    if (request.headers.get('x-csrf-token') === null) {
      return errorResponse(403, 'FORBIDDEN', 'CSRF token missing');
    }
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (body === null || typeof body.expectedPolicyRevision !== 'string') {
      return errorResponse(400, 'INVALID_ARGUMENT', 'expectedPolicyRevision is required');
    }
    const patch: Record<string, unknown> = {};
    for (const field of [
      'memberMessage',
      'memberInvite',
      'memberHistory',
      'memberJoin',
      'memberProfile',
      'memberMentionAll',
    ]) {
      if (body[field] !== undefined) patch[field] = body[field];
    }
    const room = setMockRoomPolicies(roomIdOf(params), patch);
    if (room === null) return errorResponse(404, 'NOT_FOUND', 'Room not found');
    return HttpResponse.json({ room, affectedMemberCount: room.members.length });
  }),
  http.patch('*/api/network/rooms/:roomId/announcement', async ({ params, request }) => {
    if (request.headers.get('x-csrf-token') === null) {
      return errorResponse(403, 'FORBIDDEN', 'CSRF token missing');
    }
    const body = (await request.json().catch(() => null)) as {
      announcement?: unknown;
      expectedAnnouncementRevision?: unknown;
    } | null;
    if (
      body === null ||
      typeof body.announcement !== 'string' ||
      typeof body.expectedAnnouncementRevision !== 'string'
    ) {
      return errorResponse(400, 'INVALID_ARGUMENT', 'announcement is required');
    }
    const room = setMockRoomAnnouncement(roomIdOf(params), body.announcement);
    if (room === null) return errorResponse(404, 'NOT_FOUND', 'Room not found');
    return HttpResponse.json({ room, cleared: body.announcement.length === 0 });
  }),
  http.delete('*/api/network/rooms/:roomId/members/:userId', ({ params, request }) => {
    if (request.headers.get('x-csrf-token') === null) {
      return errorResponse(403, 'FORBIDDEN', 'CSRF token missing');
    }
    if (!removeMockRoomMember(roomIdOf(params), String(params.userId ?? ''))) {
      return errorResponse(404, 'NOT_FOUND', 'Member not found');
    }
    return HttpResponse.json({ ok: true });
  }),
  http.post('*/api/network/rooms/:roomId/transfer', async ({ params, request }) => {
    if (request.headers.get('x-csrf-token') === null) {
      return errorResponse(403, 'FORBIDDEN', 'CSRF token missing');
    }
    const body = (await request.json().catch(() => null)) as { targetUserId?: unknown } | null;
    if (body === null || typeof body.targetUserId !== 'string') {
      return errorResponse(400, 'INVALID_ARGUMENT', 'targetUserId is required');
    }
    const result = transferMockOwnership(roomIdOf(params), body.targetUserId);
    if (result === null) return errorResponse(404, 'NOT_FOUND', 'Member not found');
    return HttpResponse.json(result);
  }),
  http.post('*/api/network/rooms/:roomId/dissolve', ({ params, request }) => {
    if (request.headers.get('x-csrf-token') === null) {
      return errorResponse(403, 'FORBIDDEN', 'CSRF token missing');
    }
    const result = dissolveMockRoom(roomIdOf(params));
    if (result === null) return errorResponse(404, 'NOT_FOUND', 'Room not found');
    return HttpResponse.json(result);
  }),
  http.get('*/api/network/rooms/:roomId/messages/search', ({ params, request }) => {
    const url = new URL(request.url);
    const query = url.searchParams.get('q') ?? url.searchParams.get('query');
    if (query === null || query.trim().length === 0) {
      return errorResponse(400, 'INVALID_ARGUMENT', 'q is required');
    }
    const mode = url.searchParams.get('mode') ?? 'exact';
    if (mode !== 'exact' && mode !== 'fuzzy') {
      return errorResponse(400, 'INVALID_ARGUMENT', 'mode is invalid');
    }
    const scope = url.searchParams.get('scope') ?? 'room';
    if (scope !== 'room' && scope !== 'all') {
      return errorResponse(400, 'INVALID_ARGUMENT', 'scope is invalid');
    }
    const rawLimit = url.searchParams.get('limit');
    const limit = rawLimit === null ? 20 : Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
      return errorResponse(400, 'INVALID_ARGUMENT', 'limit must be between 1 and 50');
    }
    const result = searchMockMessages(roomIdOf(params), {
      query,
      mode,
      scope,
      from: url.searchParams.get('from'),
      to: url.searchParams.get('to'),
      senderUserIds: [
        ...url.searchParams.getAll('senderUserIds'),
        ...url.searchParams.getAll('sender'),
      ]
        .flatMap((value) => value.split(','))
        .map((value) => value.trim())
        .filter((value) => value.length > 0),
      cursor: url.searchParams.get('cursor'),
      limit,
    });
    if (result.kind === 'not-found') return errorResponse(404, 'NOT_FOUND', 'Room not found');
    if (result.kind === 'invalid') {
      return errorResponse(400, 'INVALID_ARGUMENT', 'Invalid search cursor');
    }
    return HttpResponse.json(result.page);
  }),
  http.get('*/api/network/rooms/:roomId/messages/send-status', ({ params, request }) => {
    const clientMessageId = new URL(request.url).searchParams.get('clientMessageId');
    if (clientMessageId === null || clientMessageId.trim() === '') {
      return errorResponse(400, 'INVALID_ARGUMENT', 'clientMessageId is required');
    }
    const result = getMockSendStatus(roomIdOf(params), clientMessageId);
    return result === null
      ? HttpResponse.json({ status: 'not_found' })
      : HttpResponse.json({ status: 'sent', result });
  }),
  http.get('*/api/network/rooms/:roomId/messages', ({ params, request }) => {
    const url = new URL(request.url);
    const beforeSeq = url.searchParams.get('beforeSeq') ?? undefined;
    const afterSeq = url.searchParams.get('afterSeq') ?? undefined;
    if (beforeSeq !== undefined && afterSeq !== undefined) {
      return errorResponse(400, 'INVALID_ARGUMENT', 'beforeSeq and afterSeq are exclusive');
    }
    const result = queryRoomMessages(roomIdOf(params), {
      ...(beforeSeq === undefined ? {} : { beforeSeq }),
      ...(afterSeq === undefined ? {} : { afterSeq }),
      limit: limitOf(url),
    });
    if (result.kind === 'not-found') return errorResponse(404, 'NOT_FOUND', 'Room not found');
    if (result.kind === 'invalid') {
      return errorResponse(400, 'INVALID_ARGUMENT', 'Invalid message cursor');
    }
    return HttpResponse.json(result.page);
  }),
  http.post('*/api/network/rooms/:roomId/read', async ({ params, request }) => {
    const body = (await request.json().catch(() => null)) as { lastReadSeq?: unknown } | null;
    const lastReadSeq = body?.lastReadSeq;
    if (typeof lastReadSeq !== 'string' && typeof lastReadSeq !== 'number') {
      return errorResponse(400, 'INVALID_ARGUMENT', 'lastReadSeq is required');
    }
    const result = markMockRoomRead(roomIdOf(params), String(lastReadSeq));
    if (result === null) return errorResponse(404, 'NOT_FOUND', 'Room not found');
    return HttpResponse.json(result);
  }),
  http.post('*/api/network/rooms/:roomId/messages', async ({ params, request }) => {
    const body = (await request.json().catch(() => null)) as SendMessageInput | null;
    if (body === null || typeof body.clientMessageId !== 'string') {
      return errorResponse(400, 'INVALID_ARGUMENT', 'clientMessageId is required');
    }
    if (request.headers.get('x-csrf-token') === null) {
      return errorResponse(403, 'FORBIDDEN', 'CSRF token missing');
    }
    const result = sendMockMessage(roomIdOf(params), body);
    switch (result.kind) {
      case 'ok':
        return HttpResponse.json(result.result);
      case 'not-found':
        return errorResponse(404, 'NOT_FOUND', 'Room not found');
      case 'target-invalid':
        return errorResponse(400, 'TARGET_INVALID', 'Some targets are not active room members');
      case 'limit':
        return errorResponse(409, 'LIMIT', 'Too many targets');
      case 'meeting-archived':
        return errorResponse(409, 'MEETING_ARCHIVED', '会议已结束，不能继续发送消息');
      case 'conflict':
        return errorResponse(409, 'CONFLICT', 'clientMessageId was reused with different content');
      case 'invalid':
        return errorResponse(400, 'INVALID_ARGUMENT', 'Invalid reply target');
    }
  }),
  http.get('*/api/network/rooms/:roomId/pins', ({ params }) => {
    return HttpResponse.json({ pins: listMockPins(roomIdOf(params)) });
  }),
  http.post('*/api/network/messages/:messageId/pin', ({ params, request }) => {
    if (request.headers.get('x-csrf-token') === null) {
      return errorResponse(403, 'FORBIDDEN', 'CSRF token missing');
    }
    const result = pinMockMessage(messageIdOf(params));
    if (result === null) return errorResponse(404, 'NOT_FOUND', 'Message not found');
    return HttpResponse.json(result);
  }),
  http.delete('*/api/network/messages/:messageId/pin', ({ params, request }) => {
    if (request.headers.get('x-csrf-token') === null) {
      return errorResponse(403, 'FORBIDDEN', 'CSRF token missing');
    }
    const result = unpinMockMessage(messageIdOf(params));
    if (result === null) return errorResponse(404, 'NOT_FOUND', 'Message not found');
    return HttpResponse.json(result);
  }),
  http.post('*/api/network/messages/:messageId/recall', ({ params }) => {
    const message = recallMockMessage(messageIdOf(params));
    if (message === null) return errorResponse(404, 'NOT_FOUND', 'Message not found');
    return HttpResponse.json({ message });
  }),
  http.get('*/api/network/rooms/:roomId/sent-deliveries', ({ params }) => {
    return HttpResponse.json({ deliveries: listMockSentDeliveries(roomIdOf(params)) });
  }),
  http.post('*/api/network/rooms/:roomId/attachments', async ({ params, request }) => {
    if (request.headers.get('x-csrf-token') === null) {
      return errorResponse(403, 'FORBIDDEN', 'CSRF token missing');
    }
    const form = await request.formData().catch(() => null);
    const file = form?.get('file');
    const requestId = form?.get('request_id');
    if (
      form === null ||
      file === null ||
      file === undefined ||
      typeof file === 'string' ||
      typeof requestId !== 'string'
    ) {
      return errorResponse(400, 'INVALID_ARGUMENT', 'file and request_id are required');
    }
    if (file.size > 16 * 1024 * 1024) {
      return errorResponse(413, 'INVALID_ARGUMENT', 'Attachment exceeds the 16 MiB limit');
    }
    const upload = uploadMockRoomAttachment(
      roomIdOf(params),
      { name: file.name, type: file.type, size: file.size },
      requestId,
    );
    return HttpResponse.json({ attachment: upload }, { status: 201 });
  }),
  http.get('*/api/network/rooms/:roomId/attachments/:fileRefId', ({ params }) => {
    const attachment = getMockAttachment(roomIdOf(params), String(params.fileRefId ?? ''));
    if (attachment === null) return errorResponse(404, 'NOT_FOUND', 'Attachment not found');
    const textual =
      attachment.mimeType.startsWith('text/') || attachment.mimeType === 'application/json';
    return HttpResponse.json({
      attachment,
      contentText: textual ? `演示附件内容：${attachment.name}` : null,
      contentUrl: `/api/network/rooms/${roomIdOf(params)}/attachments/${attachment.fileRefId}/content`,
      downloadUrl: `/api/network/rooms/${roomIdOf(params)}/attachments/${attachment.fileRefId}/content?download=1`,
      previewable: textual || attachment.mimeType.startsWith('image/'),
      inlineText: textual,
    });
  }),
  http.get('*/api/network/rooms/:roomId/attachments/:fileRefId/content', ({ params }) => {
    const attachment = getMockAttachment(roomIdOf(params), String(params.fileRefId ?? ''));
    if (attachment === null) return errorResponse(404, 'NOT_FOUND', 'Attachment not found');
    return new HttpResponse(`演示附件内容：${attachment.name}`, {
      status: 200,
      headers: { 'content-type': attachment.mimeType, 'content-disposition': 'inline' },
    });
  }),
];
