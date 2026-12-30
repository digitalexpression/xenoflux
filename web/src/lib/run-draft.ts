import type { RunRequest } from '@/api/types';

const DRAFT = 'xenoflux-run-draft';
let fallback: RunRequest | null | undefined;

/** The unsent form, kept for this tab only. */
export function loadDraft(): RunRequest | null {
  if (fallback !== undefined) return fallback;
  try { const value = sessionStorage.getItem(DRAFT); return value ? JSON.parse(value) as RunRequest : null; } catch { return null; }
}
export function saveDraft(request: RunRequest) {
  try { sessionStorage.setItem(DRAFT, JSON.stringify(request)); fallback = undefined; }
  catch { fallback = request; }
}
export function clearDraft() {
  try { sessionStorage.removeItem(DRAFT); fallback = undefined; }
  catch { fallback = null; }
}
