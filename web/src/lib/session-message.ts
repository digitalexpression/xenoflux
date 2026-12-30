import type { ReplayEvent } from '@/api/types';

// Native histories may wrap project instructions as user messages and emit
// progress updates as assistant messages. Keep every event in the replay.
export function isSessionMessage(event: ReplayEvent, role: 'user' | 'assistant') {
  if (event.kind !== 'message' || event.role !== role) return false;
  return role === 'assistant' ? event.label !== 'Agent update'
    : !/^\s*(?:#\s*AGENTS\.md\b|<INSTRUCTIONS>|<environment_context>)/i.test(event.body ?? '');
}
