export const rankedFinishRejections = [
  'invalidReplay', 'unsupportedVersion', 'attemptMismatch', 'missingInput', 'invalidTransition',
  'resourceLimit', 'checkpointLimit', 'attemptClosed', 'finishWindowClosed', 'evidenceExpired',
] as const;

export type RankedFinishRejection = typeof rankedFinishRejections[number];
export type RankedFinishReceipt = { readonly runId: string } & (
  | { readonly status: 'pending' }
  | { readonly status: 'verified' }
  | { readonly status: 'rejected'; readonly reason: RankedFinishRejection }
);
