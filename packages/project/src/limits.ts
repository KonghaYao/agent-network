export const PROJECT_LIMITS = {
  nameMax: 200,
  descriptionMax: 20000,
  memberBatchMax: 100,
  invitationTtlSecondsDefault: 7 * 24 * 60 * 60,
  invitationTtlSecondsMax: 30 * 24 * 60 * 60,
  invitationListMax: 100,
  projectListMax: 200,
} as const;
