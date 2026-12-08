import { describe, expect, it } from 'vitest';
import type { CollisionDetection } from '@dnd-kit/core';
import { boardCollisionDetection } from './board-collision';

const LANES = ['pending', 'running', 'blocked', 'done', 'closed'] as const;

function rect(left: number, top: number, width: number, height: number) {
  return { left, top, width, height, right: left + width, bottom: top + height };
}

const droppableRects = new Map(
  LANES.map((id, index) => [id, rect(100 + index * 300, 0, 280, 200)]),
);

const droppableContainers = LANES.map((id) => ({
  id,
  disabled: false,
  node: { current: null },
  rect: { current: droppableRects.get(id) ?? null },
}));

function collisionArgs(
  collisionRect: ReturnType<typeof rect>,
  pointerCoordinates: { x: number; y: number } | null,
): Parameters<CollisionDetection>[0] {
  return {
    active: { id: 'task-1', data: { current: {} }, rect: { current: collisionRect } },
    collisionRect,
    droppableRects,
    droppableContainers,
    pointerCoordinates,
  } as unknown as Parameters<CollisionDetection>[0];
}

describe('board collision detection', () => {
  it('uses the pointer even when the measured drag rectangle is far to the right', () => {
    // The project pane's transform used to shift the measured overlay, making
    // closestCorners choose the right-most lane while the pointer was over
    // "running". pointerWithin must win before any geometry fallback.
    const collisions = boardCollisionDetection(
      collisionArgs(rect(2600, 0, 280, 120), { x: 450, y: 40 }),
    );

    expect(collisions[0]?.id).toBe('running');
  });

  it('falls back to closestCenter for keyboard drags without pointer coordinates', () => {
    const collisions = boardCollisionDetection(collisionArgs(rect(380, 20, 240, 120), null));

    expect(collisions[0]?.id).toBe('running');
  });

  it('resolves a pointer over an off-screen lane after horizontal scroll', () => {
    const collisions = boardCollisionDetection(
      collisionArgs(rect(2600, 0, 280, 120), { x: 1350, y: 40 }),
    );

    expect(collisions[0]?.id).toBe('closed');
  });
});
