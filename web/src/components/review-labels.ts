import type { ReviewGroupReviewer } from '@/api/types';

export const reviewStatusLabel: Record<ReviewGroupReviewer['status'], string> = {
  queued: 'Waiting for the workspace', 'not-started': 'Not started',
  prepared: 'Prepared', starting: 'Starting', running: 'Running', 'waiting-for-user': 'Waiting for your response',
  completed: 'Completed', failed: 'Failed', cancelled: 'Cancelled', interrupted: 'Interrupted', uncertain: 'Uncertain',
};
export const clientLabel = { codex: 'Codex', 'claude-code': 'Claude Code', copilot: 'Copilot CLI' };
export const recommendationLabel = {
  'candidate-1': 'Candidate 1 (side A)', 'candidate-2': 'Candidate 2 (side B)',
  both: 'Both implementations are acceptable', neither: 'Neither implementation', unclear: 'Unclear',
};
export const harnessVerdictLabel = {
  'candidate-1': 'Setup A', 'candidate-2': 'Setup B', neither: 'Neither setup', unclear: 'Unclear',
};
export const harnessHref = (ref: string, reviewId: string) =>
  `/reports/${encodeURIComponent(ref)}/reviews?new=1&implementationReview=${encodeURIComponent(reviewId)}`;
export const reviewHref = (id: string) => `/reports/r.${encodeURIComponent(id)}/reviews?task=${encodeURIComponent(id)}`;
export const groupHref = (ref: string, id: string) => `/reports/${encodeURIComponent(ref)}/reviews?group=${encodeURIComponent(id)}`;
