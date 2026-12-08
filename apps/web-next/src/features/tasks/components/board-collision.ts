import { closestCenter, pointerWithin, type CollisionDetection } from '@dnd-kit/core';

/**
 * The project context pane slides in with a CSS transform. dnd-kit measures
 * the drag overlay inside that pane, so a geometry-only metric can rank an
 * off-screen lane first. Prefer the actual pointer when the sensor provides it
 * and fall back to the rectangle centre for keyboard drags.
 */
export const boardCollisionDetection: CollisionDetection = (args) => {
  const pointerCollisions = pointerWithin(args);
  return pointerCollisions.length > 0 ? pointerCollisions : closestCenter(args);
};
