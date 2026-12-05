import { getRoom, listRooms } from './network-api.ts';

export interface KnownPerson {
  readonly userId: string;
  readonly displayName: string;
  readonly kind: 'human' | 'agent';
  readonly roomTitle: string | null;
}

let cached: readonly KnownPerson[] | null = null;
let inflight: Promise<readonly KnownPerson[]> | null = null;

/**
 * There is no organization-wide user directory API. Member pickers therefore
 * reuse the people the current user already shares rooms with; manual User ID
 * entry stays available for anyone else.
 */
export function loadKnownPeople(): Promise<readonly KnownPerson[]> {
  if (cached !== null) return Promise.resolve(cached);
  if (inflight !== null) return inflight;
  inflight = (async () => {
    try {
      const rooms = await listRooms(12);
      const details = await Promise.allSettled(
        rooms.slice(0, 12).map((room) => getRoom(room.id)),
      );
      const seen = new Map<string, KnownPerson>();
      for (const result of details) {
        if (result.status !== 'fulfilled') continue;
        const room = result.value;
        for (const member of room.members) {
          if (seen.has(member.userId)) continue;
          seen.set(member.userId, {
            userId: member.userId,
            displayName: member.displayName,
            kind: member.kind,
            roomTitle: room.kind === 'group' ? room.title : null,
          });
        }
      }
      cached = [...seen.values()].sort((a, b) => a.displayName.localeCompare(b.displayName));
      return cached;
    } catch {
      return [];
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

export function recentProjectsKey(userId: string): string {
  return `webots-recent-projects:${userId}`;
}

export function readRecentProjectIds(userId: string): readonly string[] {
  try {
    const raw = window.localStorage.getItem(recentProjectsKey(userId));
    if (raw === null) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((value): value is string => typeof value === 'string').slice(0, 6);
  } catch {
    return [];
  }
}

export function rememberProject(userId: string, projectId: string): void {
  try {
    const next = [projectId, ...readRecentProjectIds(userId).filter((id) => id !== projectId)];
    window.localStorage.setItem(recentProjectsKey(userId), JSON.stringify(next.slice(0, 6)));
  } catch {
    // Private browsing or quota errors must not break navigation.
  }
}
