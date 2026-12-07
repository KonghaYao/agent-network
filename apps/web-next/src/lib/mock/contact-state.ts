import type {
  BlockView,
  ContactAnnotationView,
  ContactRequestStatus,
  ContactRequestView,
  ContactTagView,
  NetworkContact,
  PersonKind,
  UpdateContactAnnotationInput,
} from '@/lib/api/types';
import { mockContacts } from './fixtures';

const CURRENT_USER_ID = 'user_grok_build';

interface MockAnnotationRecord {
  remark: string | null;
  tagIds: string[];
}

interface MockContactRequestRecord {
  id: string;
  requesterUserId: string;
  requesterDisplayName: string;
  recipientUserId: string;
  recipientDisplayName: string;
  message: string | null;
  status: ContactRequestStatus;
  createdAt: string;
  respondedAt: string | null;
  requesterKind: PersonKind;
  recipientKind: PersonKind;
}

interface MockContactState {
  tags: ContactTagView[];
  annotations: Map<string, MockAnnotationRecord>;
  requests: MockContactRequestRecord[];
  blocks: BlockView[];
  removedContacts: Set<string>;
  extraContacts: Map<string, NetworkContact>;
  sequence: number;
}

function createState(): MockContactState {
  return {
    tags: [],
    annotations: new Map(),
    requests: [],
    blocks: [],
    removedContacts: new Set(),
    extraContacts: new Map(),
    sequence: 1,
  };
}

let state = createState();

export class MockContactError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'MockContactError';
    this.status = status;
    this.code = code;
  }
}

export function isMockContactError(error: unknown): error is MockContactError {
  return error instanceof MockContactError;
}

export function resetContactState(): void {
  state = createState();
}

function nextId(prefix: string): string {
  const id = `${prefix}_${String(state.sequence)}`;
  state.sequence += 1;
  return id;
}

function personKind(userId: string): PersonKind {
  return (
    mockContacts.find((contact) => contact.userId === userId)?.kind ??
    state.extraContacts.get(userId)?.kind ??
    'human'
  );
}

function personName(userId: string): string {
  return (
    mockContacts.find((contact) => contact.userId === userId)?.displayName ??
    state.extraContacts.get(userId)?.displayName ??
    userId
  );
}

export function listMockContacts(): readonly NetworkContact[] {
  const blocked = new Set(state.blocks.map((block) => block.userId));
  const base = mockContacts.filter(
    (contact) => !blocked.has(contact.userId) && !state.removedContacts.has(contact.userId),
  );
  const merged = new Map<string, NetworkContact>();
  for (const contact of base) merged.set(contact.userId, contact);
  for (const contact of state.extraContacts.values()) {
    if (blocked.has(contact.userId) || state.removedContacts.has(contact.userId)) continue;
    merged.set(contact.userId, contact);
  }
  return [...merged.values()];
}

export function listMockTags(): readonly ContactTagView[] {
  return [...state.tags];
}

export function createMockTag(name: string): ContactTagView {
  const trimmed = name.trim();
  if (trimmed.length < 1 || trimmed.length > 32) {
    throw new MockContactError(400, 'INVALID_ARGUMENT', 'name must be between 1 and 32 characters');
  }
  if (state.tags.length >= 50) {
    throw new MockContactError(400, 'INVALID_ARGUMENT', 'At most 50 tags are allowed');
  }
  if (state.tags.some((tag) => tag.name === trimmed)) {
    throw new MockContactError(409, 'CONFLICT', 'A tag with this name already exists');
  }
  const tag: ContactTagView = { id: nextId('tag'), name: trimmed };
  state.tags.push(tag);
  return tag;
}

export function deleteMockTag(tagId: string): boolean {
  const index = state.tags.findIndex((tag) => tag.id === tagId);
  if (index === -1) return false;
  state.tags.splice(index, 1);
  for (const annotation of state.annotations.values()) {
    annotation.tagIds = annotation.tagIds.filter((id) => id !== tagId);
  }
  return true;
}

function annotationView(userId: string): ContactAnnotationView {
  const record = state.annotations.get(userId);
  const tags = (record?.tagIds ?? [])
    .map((tagId) => state.tags.find((tag) => tag.id === tagId))
    .filter((tag): tag is ContactTagView => tag !== undefined);
  return { userId, remark: record?.remark ?? null, tags };
}

export function getMockAnnotations(userIds: readonly string[]): readonly ContactAnnotationView[] {
  if (userIds.length > 50) {
    throw new MockContactError(400, 'INVALID_ARGUMENT', 'userIds must contain at most 50 ids');
  }
  return userIds.map((userId) => annotationView(userId));
}

export function updateMockAnnotation(
  userId: string,
  input: UpdateContactAnnotationInput,
): ContactAnnotationView {
  const hasRemark = input.remark !== undefined;
  const hasTags = input.tagIds !== undefined;
  if (!hasRemark && !hasTags) {
    throw new MockContactError(400, 'INVALID_ARGUMENT', 'remark or tagIds is required');
  }

  let remark: string | null | undefined;
  if (hasRemark) {
    if (input.remark === null) {
      remark = null;
    } else if (typeof input.remark === 'string') {
      const trimmed = input.remark.trim();
      if (trimmed.length < 1 || trimmed.length > 64) {
        throw new MockContactError(
          400,
          'INVALID_ARGUMENT',
          'remark must be between 1 and 64 characters',
        );
      }
      remark = trimmed;
    } else {
      throw new MockContactError(400, 'INVALID_ARGUMENT', 'remark must be a string or null');
    }
  }

  let tagIds: string[] | undefined;
  if (hasTags) {
    if (!Array.isArray(input.tagIds)) {
      throw new MockContactError(400, 'INVALID_ARGUMENT', 'tagIds must be an array');
    }
    if (input.tagIds.length > 10) {
      throw new MockContactError(400, 'INVALID_ARGUMENT', 'tagIds must contain at most 10 ids');
    }
    tagIds = [...new Set(input.tagIds)];
    if (tagIds.some((tagId) => !state.tags.some((tag) => tag.id === tagId))) {
      throw new MockContactError(403, 'FORBIDDEN', 'Tag does not belong to the current user');
    }
  }

  const existing = state.annotations.get(userId);
  state.annotations.set(userId, {
    remark: remark === undefined ? (existing?.remark ?? null) : remark,
    tagIds: tagIds === undefined ? (existing?.tagIds ?? []) : tagIds,
  });
  return annotationView(userId);
}

export function seedMockTag(name: string): ContactTagView {
  return createMockTag(name);
}

export function seedMockAnnotation(
  userId: string,
  annotation: { readonly remark?: string | null; readonly tagIds?: readonly string[] },
): ContactAnnotationView {
  return updateMockAnnotation(userId, annotation);
}

interface SeedRequestInput {
  readonly id?: string;
  readonly requesterUserId: string;
  readonly requesterDisplayName?: string;
  readonly recipientUserId: string;
  readonly recipientDisplayName?: string;
  readonly message?: string | null;
  readonly status?: ContactRequestStatus;
  readonly createdAt?: string;
  readonly respondedAt?: string | null;
}

export function seedMockContactRequest(input: SeedRequestInput): ContactRequestView {
  const request: MockContactRequestRecord = {
    id: input.id ?? nextId('request'),
    requesterUserId: input.requesterUserId,
    requesterDisplayName: input.requesterDisplayName ?? personName(input.requesterUserId),
    requesterKind: personKind(input.requesterUserId),
    recipientUserId: input.recipientUserId,
    recipientDisplayName: input.recipientDisplayName ?? personName(input.recipientUserId),
    recipientKind: personKind(input.recipientUserId),
    message: input.message ?? null,
    status: input.status ?? 'pending',
    createdAt: input.createdAt ?? new Date().toISOString(),
    respondedAt: input.respondedAt ?? null,
  };
  state.requests.push(request);
  return publicRequest(request);
}

function publicRequest(request: MockContactRequestRecord): ContactRequestView {
  return {
    id: request.id,
    requesterUserId: request.requesterUserId,
    requesterDisplayName: request.requesterDisplayName,
    recipientUserId: request.recipientUserId,
    recipientDisplayName: request.recipientDisplayName,
    message: request.message,
    status: request.status,
    createdAt: request.createdAt,
    respondedAt: request.respondedAt,
  };
}

export function listMockRequests(
  direction: 'incoming' | 'outgoing',
  status: ContactRequestStatus | null,
): readonly ContactRequestView[] {
  return state.requests
    .filter((request) =>
      direction === 'incoming'
        ? request.recipientUserId === CURRENT_USER_ID
        : request.requesterUserId === CURRENT_USER_ID,
    )
    .filter((request) => status === null || request.status === status)
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
    .map(publicRequest);
}

export function sendMockContactRequest(
  targetUserId: string,
  message: string | null,
): { readonly request: ContactRequestView; readonly replayed: boolean } {
  if (targetUserId === CURRENT_USER_ID) {
    throw new MockContactError(400, 'INVALID_ARGUMENT', 'A contact request needs another user');
  }
  if (
    mockContacts.some((contact) => contact.userId === targetUserId) &&
    !state.removedContacts.has(targetUserId)
  ) {
    throw new MockContactError(409, 'CONFLICT', 'The user is already a contact');
  }
  const pending = state.requests.find(
    (request) =>
      request.requesterUserId === CURRENT_USER_ID &&
      request.recipientUserId === targetUserId &&
      request.status === 'pending',
  );
  if (pending !== undefined) {
    return { request: publicRequest(pending), replayed: true };
  }
  const reverse = state.requests.find(
    (request) =>
      request.requesterUserId === targetUserId &&
      request.recipientUserId === CURRENT_USER_ID &&
      request.status === 'pending',
  );
  if (reverse !== undefined) {
    throw new MockContactError(409, 'CONFLICT', 'The other user already sent a contact request');
  }
  const request = seedMockContactRequest({
    requesterUserId: CURRENT_USER_ID,
    requesterDisplayName: 'Grok Build',
    recipientUserId: targetUserId,
    message,
  });
  return { request, replayed: false };
}

export function respondMockContactRequest(
  requestId: string,
  action: 'accept' | 'decline' | 'cancel',
): { readonly request: ContactRequestView; readonly replayed: boolean } {
  const request = state.requests.find((item) => item.id === requestId);
  if (request === undefined) {
    throw new MockContactError(404, 'NOT_FOUND', 'Contact request not found');
  }
  if (action === 'cancel') {
    if (request.requesterUserId !== CURRENT_USER_ID) {
      throw new MockContactError(404, 'NOT_FOUND', 'Contact request not found');
    }
    if (request.status === 'cancelled') {
      return { request: publicRequest(request), replayed: true };
    }
    if (request.status !== 'pending') {
      throw new MockContactError(409, 'CONFLICT', 'Contact request is no longer pending');
    }
    request.status = 'cancelled';
    request.respondedAt = new Date().toISOString();
    return { request: publicRequest(request), replayed: false };
  }

  if (request.recipientUserId !== CURRENT_USER_ID) {
    throw new MockContactError(404, 'NOT_FOUND', 'Contact request not found');
  }
  if (action === 'accept' && request.status === 'accepted') {
    return { request: publicRequest(request), replayed: true };
  }
  if (action === 'decline' && request.status === 'declined') {
    return { request: publicRequest(request), replayed: true };
  }
  if (request.status !== 'pending') {
    throw new MockContactError(409, 'CONFLICT', 'Contact request is no longer pending');
  }
  request.status = action === 'accept' ? 'accepted' : 'declined';
  request.respondedAt = new Date().toISOString();
  if (action === 'accept') {
    state.extraContacts.set(request.requesterUserId, {
      userId: request.requesterUserId,
      displayName: request.requesterDisplayName,
      kind: request.requesterKind,
    });
  }
  return { request: publicRequest(request), replayed: false };
}

export function listMockBlocks(): readonly BlockView[] {
  return [...state.blocks];
}

export function blockMockContact(userId: string, reason: string | null): BlockView {
  if (userId === CURRENT_USER_ID) {
    throw new MockContactError(400, 'INVALID_ARGUMENT', 'A user cannot block themselves');
  }
  const existingIndex = state.blocks.findIndex((block) => block.userId === userId);
  if (existingIndex !== -1) {
    const current = state.blocks[existingIndex];
    if (current !== undefined) {
      const updated = { ...current, reason };
      state.blocks[existingIndex] = updated;
      return updated;
    }
  }
  const block: BlockView = {
    userId,
    displayName: personName(userId),
    kind: personKind(userId),
    reason,
    createdAt: new Date().toISOString(),
  };
  state.blocks.push(block);
  state.removedContacts.add(userId);
  for (const request of state.requests) {
    if (
      request.status === 'pending' &&
      (request.requesterUserId === userId || request.recipientUserId === userId)
    ) {
      request.status = 'cancelled';
      request.respondedAt = new Date().toISOString();
    }
  }
  return block;
}

export function unblockMockContact(userId: string): boolean {
  const index = state.blocks.findIndex((block) => block.userId === userId);
  if (index === -1) return false;
  state.blocks.splice(index, 1);
  return true;
}

export function removeMockContact(userId: string): boolean {
  if (!mockContacts.some((contact) => contact.userId === userId)) {
    if (!state.extraContacts.has(userId)) return false;
  }
  state.removedContacts.add(userId);
  state.extraContacts.delete(userId);
  return true;
}
