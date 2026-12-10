import type { CoordinatorRun, CoordinatorService, MeetingSummaryPromptContext } from '@webots/coordinator';
import type { MeetingSummaryService } from '@webots/meetings';

export interface MeetingSummaryContextBuilder {
  build(run: CoordinatorRun): Promise<MeetingSummaryPromptContext | null>;
}

export function createMeetingSummaryContextBuilder(
  meetings: MeetingSummaryService,
  coordinator: CoordinatorService,
): MeetingSummaryContextBuilder {
  return {
    async build(run) {
      if (run.sourceMeetingId === null) return null;
      const binding = await coordinator.getBinding(run.bindingId);
      const context = await meetings.buildCoordinatorContext(run.sourceMeetingId, binding.organizationId);
      if (context === null || context.projectId === null) return null;
      return {
        runId: run.id,
        meetingId: context.meetingId,
        parentRoomId: context.parentRoomId,
        projectId: context.projectId,
        title: context.title,
        startedAt: context.startedAt,
        endedAt: context.endedAt,
        participants: context.participants.map(({ displayName, kind }) => ({ displayName, kind })),
        transcript: context.transcript.messages
          .map((message) => `[${message.createdAt}] ${message.displayName} (${message.kind}): ${message.body}`)
          .join('\n'),
        minutesPath: `/Deliverables/meeting-${new Date(context.endedAt ?? context.startedAt).toISOString().slice(0, 10).replaceAll('-', '')}-${context.meetingId.slice(0, 8)}.md`,
        requestId: `meeting-minutes:${context.meetingId}`,
      };
    },
  };
}
