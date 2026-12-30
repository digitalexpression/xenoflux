// Browse uses only whitelisted index metadata. A preview of one selected row
// uses the same bounded, owned evidence as inspection. Missing fields stay absent.
import { createHmac, randomBytes } from 'node:crypto';
import { basename } from 'node:path';
import { presentAgentMeasurements } from './audit-agent-measurements.js';
import { canonicalAuditChecks } from './audit-explanation.js';
import { recordedHistoryClient } from './history.js';
import { redactText } from './redact.js';

const instructions = /^\s*(?:#\s*AGENTS\.md\b|<INSTRUCTIONS>|<environment_context>)/i;

function excerpt(value, limit = 500) {
  if (typeof value !== 'string' || value.length > 65536) return undefined;
  const text = redactText(value, 'session.txt').replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/gu, ' ').trim();
  return text.length > limit ? text.slice(0, limit - 1) + '…' : text || undefined;
}

function projectName(path) {
  return typeof path === 'string' && excerpt(basename(path.replaceAll('\\', '/')), 160) || 'Project unknown';
}

function when(ms) {
  const date = new Date(ms);
  if (!Number.isFinite(date.getTime())) return 'date not recorded';
  const now = new Date(), sameDay = date.toDateString() === now.toDateString();
  const yesterday = new Date(now.getTime() - 86400000).toDateString() === date.toDateString();
  const time = date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  if (sameDay) return `today ${time}`;
  if (yesterday) return `yesterday ${time}`;
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(date.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) });
}

function timestamp(ms) {
  return Number.isSafeInteger(ms) && ms > 0 && Number.isFinite(new Date(ms).getTime()) ? ms : undefined;
}

// A fresh key for each controller prevents prompt hashes from being used to
// guess private inputs offline. Bind native rows to the reader's exact selection.
export function sessionKeys() {
  const secret = randomBytes(32);
  const digest = value => createHmac('sha256', secret).update(value).digest('base64url');
  return {
    groupPrompt: bytes => {
      const text = Buffer.from(bytes).toString('utf8');
      return bytes.length <= 16384 && text.trim() && !instructions.test(text) && !text.includes('[REDACTED') ? digest(bytes) : undefined;
    },
    listed: (vendor, profileId, selection) => 'listed.' + digest(JSON.stringify([vendor, profileId, selection])),
  };
}

export async function codexSessionRow(entry) {
  const client = await recordedHistoryClient(entry.rolloutPath, entry.indexSource);
  const time = timestamp(entry.updatedAt * 1000);
  return { key: `${entry.profileId}:${entry.id}`, title: excerpt(entry.title) ?? 'Untitled task', profile: entry.profileName,
    vendor: 'codex', client, clientText: { cli: 'Codex CLI', desktop: 'Codex Desktop', unknown: 'client not recorded' }[client],
    project: projectName(entry.cwd), recordedAt: when(time), timestamp: time,
    turns: entry.archived ? 'archived' : '', history: 'unknown', historyText: 'Checked when compared',
    model: excerpt(entry.model, 160), promptGroup: entry.promptGroup,
    ...(entry.tokens ? { tokens: entry.tokens, tokenBasis: 'Codex index counter' } : {}) };
}

export function listedSessionRow(item, key, vendor, profile) {
  const time = timestamp(typeof item.modifiedAt === 'string' ? Date.parse(item.modifiedAt) : item.modifiedAt);
  return { key, vendor, profile, title: excerpt(item.title) ?? 'Untitled session',
    // The reader's current surface is not the historical session's surface.
    client: 'unknown', clientText: (vendor === 'claude-code' ? 'Claude Code' : 'GitHub Copilot') + ' · surface unknown',
    project: projectName(item.cwd ?? item.workspace),
    recordedAt: when(time), timestamp: time, turns: '', history: 'unknown', historyText: 'Checked when inspected' };
}

function usagePreview(run, sessionId) {
  const measured = presentAgentMeasurements(run).find(agent => agent.id === sessionId);
  if (measured?.counters.total == null) return {};
  const { total, input, output } = measured.counters;
  return { tokens: total, inputTokens: input ?? undefined, outputTokens: output ?? undefined,
    tokenBasis: run.usage?.recorded?.status === 'complete' ? 'Recorded response usage' : 'Selected session cumulative snapshot' };
}

export function sessionPreview(row, run, groupPrompt) {
  const sessions = run.sessionReplay?.sessions ?? [];
  const root = sessions[0];
  // Keep the selected session in its own source order. Child recordings have
  // independent clocks and are available separately in the full inspector.
  const events = root?.events ?? [];
  const message = (role, last = false) => {
    const matches = event => event.kind === 'message' && event.role === role
      && (role === 'assistant' ? event.label !== 'Agent update' : !instructions.test(event.body ?? ''));
    const event = last ? root?.events.findLast(matches) : root?.events.find(matches);
    return event?.bodyStatus === 'included' && typeof event.body === 'string' ? event.body : undefined;
  };
  const prompt = message('user'), reply = message('assistant', true);
  const turns = run.turns.filter(turn => turn.agentId === root?.id);
  const turnCount = new Set(turns.map(turn => turn.turnId).filter(Boolean)).size;
  const models = new Set(turns.map(turn => excerpt(turn.model, 160)).filter(Boolean));
  const durationMs = run.metrics.recordedSpanMs;
  const checkCount = canonicalAuditChecks(run).length;
  const history = run.status === 'ready' && sessions.length && sessions.every(session => session.status === 'ready' && !session.limits.length)
    ? 'complete' : 'partial';
  const count = kind => events.filter(event => event.kind === kind).length || undefined;
  return { ...row, history, historyText: history === 'complete' ? 'Recorded history available' : 'Partly recorded',
    model: models.size ? [...models].slice(0, 3).join(', ') : row.model,
    prompt: excerpt(prompt, 1200), reply: excerpt(reply, 1200),
    promptGroup: row.promptGroup ?? (prompt && history === 'complete' ? groupPrompt?.(Buffer.from(prompt)) : undefined),
    ...(turnCount ? { turnCount, turns: `${turnCount} ${turnCount === 1 ? 'turn' : 'turns'}` } : {}),
    ...(Number.isFinite(durationMs) && durationMs >= 0 ? { durationMs, durationBasis: 'Span of recorded events' } : {}),
    ...usagePreview(run, root?.id),
    ...(events.length ? { eventCount: events.length, eventKinds: events.slice(0, 50).map(event => event.kind) } : {}),
    ...(checkCount ? { checkCount } : {}),
    toolCount: count('tool-call'), changeCount: count('file-change'), compactionCount: count('compaction'),
    errorCount: events.filter(event => event.kind === 'error' || ['failed', 'error'].includes(event.status)).length || undefined,
    outcome: run.outcome?.status !== 'claim-recorded' ? 'Unverified'
      : run.outcome.claim?.success === false ? 'Failure reported' : 'Completion reported' };
}
