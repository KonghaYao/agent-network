import type { ActorPrincipal } from '@webots/contracts';
import type { MeetingMinutesContext } from './contracts.ts';

export interface MeetingLibraryPort {
  writeMinutes(input: {
    readonly principal: ActorPrincipal;
    readonly projectId: string;
    readonly path: string;
    readonly markdown: string;
    readonly requestId: string;
    readonly meetingId: string;
    readonly parentRoomId: string;
  }): Promise<{
    readonly fileRefId: string;
    readonly path: string;
    readonly fileId: string;
    readonly versionId: string;
    readonly mediaType: string;
    readonly sizeBytes: number;
    readonly metadata: Readonly<Record<string, unknown>>;
    readonly contentText: string | null;
  }>;
}

export interface MeetingFileWriter {
  write(principal: ActorPrincipal, input: {
    readonly projectId: string;
    readonly requestId: string;
    readonly path: string;
    readonly text: string;
    readonly metadata: Readonly<Record<string, string>>;
  }): Promise<{
    readonly fileRefId: string;
    readonly entry: {
      readonly path: string;
      readonly fileId: string | null;
      readonly versionId: string | null;
      readonly mediaType: string | null;
      readonly sizeBytes: number | null;
    };
  }>;
}

export function createMeetingLibraryPort(files: MeetingFileWriter): MeetingLibraryPort {
  return {
    async writeMinutes(input) {
      const metadata = {
        kind: 'meeting_minutes',
        meeting_id: input.meetingId,
        parent_room_id: input.parentRoomId,
        project_id: input.projectId,
      };
      const result = await files.write(input.principal, {
        projectId: input.projectId,
        requestId: input.requestId,
        path: input.path,
        text: input.markdown,
        metadata,
      });
      return {
        fileRefId: result.fileRefId,
        path: result.entry.path,
        fileId: result.entry.fileId ?? '',
        versionId: result.entry.versionId ?? '',
        mediaType: result.entry.mediaType ?? 'text/markdown',
        sizeBytes: result.entry.sizeBytes ?? Buffer.byteLength(input.markdown),
        metadata,
        contentText: input.markdown,
      };
    },
  };
}

export function meetingMinutesPath(context: MeetingMinutesContext, meetingId: string): string {
  const date = context.endedAt ?? context.startedAt;
  const day = new Date(date).toISOString().slice(0, 10).replaceAll('-', '');
  return `/Deliverables/meeting-${day}-${meetingId.slice(0, 8)}.md`;
}
