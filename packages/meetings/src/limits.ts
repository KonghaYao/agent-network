import { NETWORK_LIMITS } from '@webots/network';

export const MEETING_LIMITS = {
  titleMax: NETWORK_LIMITS.titleMax,
  agentsMax: NETWORK_LIMITS.invokeMax,
  activePerParentMax: 5,
  pageDefault: 20,
  pageMax: 100,
  requestIdMax: NETWORK_LIMITS.requestIdMax,
  summaryMax: 20_000,
  summaryAttemptsMax: 10,
  summaryBatchMax: 20,
  summaryRetrySeconds: 30,
  transcriptMax: 300,
  transcriptFirst: 20,
  transcriptMessageMax: 2_000,
  transcriptCharsMax: 24_000,
} as const;
