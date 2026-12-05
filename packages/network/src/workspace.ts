/**
 * Post-commit hook for room workspace isolation. The files domain owns ACD and
 * implements this; network only signals that room membership or status changed.
 * ACD failures are persisted by the implementation and never roll back the
 * membership transaction.
 */
export interface RoomWorkspacePort {
  reconcileRoom(roomId: string): Promise<unknown>;
}
