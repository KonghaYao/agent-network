import { AppError } from './errors.ts';

/**
 * ID format: `<prefix>_<32 lowercase hex>`, where the suffix is a UUIDv4
 * without dashes. Prefixes make logs and foreign keys readable while the
 * branded types prevent mixing IDs at compile time.
 */
export const ID_PREFIXES = {
  user: 'usr',
  organization: 'org',
  project: 'prj',
  room: 'room',
  message: 'msg',
  task: 'task',
  todo: 'todo',
  file: 'file',
  delivery: 'dlv',
  session: 'ses',
} as const;

export type IdKind = keyof typeof ID_PREFIXES;

declare const idBrand: unique symbol;

export type BrandedId<K extends IdKind> = string & { readonly [idBrand]: K };

export type UserId = BrandedId<'user'>;
export type OrganizationId = BrandedId<'organization'>;
export type ProjectId = BrandedId<'project'>;
export type RoomId = BrandedId<'room'>;
export type MessageId = BrandedId<'message'>;
export type TaskId = BrandedId<'task'>;
export type TodoId = BrandedId<'todo'>;
export type FileId = BrandedId<'file'>;
export type DeliveryId = BrandedId<'delivery'>;
export type SessionId = BrandedId<'session'>;

const BODY_PATTERN = /^[0-9a-f]{32}$/;

export function createId<K extends IdKind>(kind: K): BrandedId<K> {
  const body = crypto.randomUUID().replaceAll('-', '');
  return `${ID_PREFIXES[kind]}_${body}` as BrandedId<K>;
}

export function isId<K extends IdKind>(kind: K, value: unknown): value is BrandedId<K> {
  if (typeof value !== 'string') return false;
  const prefix = `${ID_PREFIXES[kind]}_`;
  return value.startsWith(prefix) && BODY_PATTERN.test(value.slice(prefix.length));
}

export function parseId<K extends IdKind>(kind: K, value: string): BrandedId<K> {
  if (!isId(kind, value)) {
    // The message intentionally excludes the value: IDs may appear in logs.
    throw new AppError('INVALID_ARGUMENT', `Invalid ${kind} id`);
  }
  return value;
}
