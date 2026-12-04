import { z } from 'zod';
import { FOCUS_COLUMNS, FOCUS_TODO_STATES, focusTodoChanges } from './focus';
import { LIMITS } from './limits';

const id = z.string().min(1).max(128);
const text = z.string().max(LIMITS.focusSecretaryTextMax);
export const roomBoardGetSchema = z.object({ room_id: id }).strict();
export const roomBoardCommitSchema = z.object({
  room_id: id,
  attempt_ref: id,
  request_id: id,
  items: z.array(z.object({
    item_id: id.optional(),
    expected_version: z.number().int().positive().optional(),
    title: text.min(1),
    column_key: z.enum(FOCUS_COLUMNS),
    ...focusTodoChanges,
    summary: text.default(''),
    next_step: text.default(''),
    waiting_on: text.nullable().optional(),
    due_at: z.number().int().nonnegative().nullable().optional(),
    due_text: text.nullable().optional(),
    evidence: z.array(id).min(1).max(LIMITS.focusSecretaryEvidenceMax),
  }).strict()).max(LIMITS.focusJobCandidatesMax),
}).strict();
export const roomBoardPersonSchema = z.object({
  actor_id: id, name: z.string(), kind: z.enum(['human', 'agent']),
  /** 该人在本事项来源消息中的最新可见一条，用于网页引用。 */
  latest_source: z.object({ message_id: id, preview: z.string() }),
});
export const roomBoardItemSchema = z.object({
  item_id: id, room_id: id, title: z.string(), column_key: z.enum(FOCUS_COLUMNS),
  todos: z.array(z.object({ id, text: z.string(), state: z.enum(FOCUS_TODO_STATES) })),
  people: z.array(roomBoardPersonSchema),
  progress: z.number().int(), summary: z.string(), next_step: z.string(),
  waiting_on: z.string().nullable(), due_at: z.number().nullable(), due_text: z.string().nullable(),
  version: z.number().int(), created_at: z.number(), updated_at: z.number(),
});
export const roomBoardResultSchema = z.object({
  room_board: z.object({ enabled_at: z.number(), message_count: z.number() }).nullable(),
  items: z.array(roomBoardItemSchema),
});
export const roomBoardCommitResultSchema = z.object({
  items: z.array(z.object({ item_id: id, version: z.number().int() })),
});
export type RoomBoardResult = z.infer<typeof roomBoardResultSchema>;
export type RoomBoardItem = z.infer<typeof roomBoardItemSchema>;
export type RoomBoardPerson = z.infer<typeof roomBoardPersonSchema>;
export type RoomBoardCommitInput = z.input<typeof roomBoardCommitSchema>;
