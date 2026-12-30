import { summarizeWorkflowUsage } from './audit-usage.js';
import { projectRunRecordedUsage } from './audit-recorded-usage.js';
import { presentAgentMeasurements } from './audit-agent-measurements.js';
import { replaySpanTimestamps } from './audit-session-replay.js';

const blank = () => ({ input: null, cachedInput: null, output: null, reasoning: null, total: null });
const safe = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const clientNames = new Map([['codex', 'Codex'], ['claude-code', 'Claude Code'], ['copilot', 'GitHub Copilot']]);
const sourceClients = new Map([
  ['native-app-server-v2', 'codex'], ['native-rollout', 'codex'],
  ['claude-agent-sdk', 'claude-code'], ['claude-code-sdk-file-import', 'claude-code'],
  ['copilot-sdk-stdio', 'copilot'], ['copilot-sdk-persisted-import', 'copilot'],
]);

function counters(values) {
  const result = { input: safe(values?.inputTokens), cachedInput: safe(values?.cachedInputTokens),
    output: safe(values?.outputTokens), reasoning: safe(values?.reasoningOutputTokens), total: safe(values?.totalTokens) };
  if (result.input !== null && result.output !== null && result.total !== null
    && (!Number.isSafeInteger(result.input + result.output) || result.input + result.output !== result.total)) return blank();
  if (result.cachedInput !== null && result.input !== null && result.cachedInput > result.input) return blank();
  if (result.reasoning !== null && result.output !== null && result.reasoning > result.output) return blank();
  return result;
}

function workflowSpan(run) {
  const agents = Array.isArray(run?.agents) ? run.agents : [];
  const sessions = Array.isArray(run?.sessionReplay?.sessions) ? run.sessionReplay.sessions : [];
  const unknown = { durationMs: null, timingNote: 'A workflow span cannot be established from the retained session timestamps.' };
  if (agents.some(agent => !agent || typeof agent.id !== 'string' || !agent.id)) return unknown;
  const byId = new Map(agents.map(agent => [agent.id, agent]));
  const roots = agents.filter(agent => agent.parentId === null);
  if (roots.length !== 1 || byId.size !== agents.length) return unknown;
  for (const agent of agents) {
    const seen = new Set(); let current = agent;
    while (current?.parentId !== null) {
      if (!current || seen.has(current.id)) return unknown;
      seen.add(current.id); current = byId.get(current.parentId);
    }
    if (current.id !== roots[0].id) return unknown;
  }
  const seen = new Set();
  const events = [];
  for (const session of sessions) {
    if (!session || typeof session.id !== 'string') return unknown;
    const agent = byId.get(session.id);
    if (!agent || seen.has(session.id) || session.parentId !== agent.parentId) return unknown;
    seen.add(session.id);
    for (const event of session.events ?? []) events.push(event);
  }
  const { timestamps, receipt, missing, otherClock } = replaySpanTimestamps(events);
  if (timestamps.length < 2) return unknown;
  const elapsed = Math.max(...timestamps) - Math.min(...timestamps);
  if (!Number.isSafeInteger(elapsed)) return unknown;
  const gap = missing || seen.size !== agents.length
    ? ' Some sessions or event timestamps are missing; the full workflow duration is unknown.' : '';
  const clockNote = otherClock ? ' Events on a different clock are excluded.' : '';
  return { durationMs: elapsed,
    timingNote: `Earliest to latest ${receipt ? 'locally observed' : 'recorded'} event across captured sessions. Concurrent agent spans are not added; this is not active working time.${gap}${clockNote}` };
}

export function workflowReplayComplete(run) {
  const agents = Array.isArray(run?.agents) ? run.agents : [];
  const sessions = Array.isArray(run?.sessionReplay?.sessions) ? run.sessionReplay.sessions : [];
  return sessions.length > 0 && sessions.length === agents.length
    && new Set(sessions.map(session => session?.id)).size === agents.length
    && sessions.every(session => session && agents.some(agent => agent?.id === session.id && agent.parentId === session.parentId)
      && (session.limits == null || Array.isArray(session.limits)
        && !session.limits.some(limit => /^child-(discovery|count|depth)/.test(limit?.kind))));
}

/** Revalidate retained evidence; never promote a stored aggregate or sum display rows. */
export function presentWorkflowMeasurements(run) {
  const agents = presentAgentMeasurements(run);
  const measured = agents.filter(agent => agent.counters.total !== null).length;
  const recordedResponses = run?.source?.kind === 'native-rollout';
  const usage = recordedResponses ? projectRunRecordedUsage(run) : summarizeWorkflowUsage(run);
  const available = ['complete', 'partial'].includes(usage?.status) && run?.coverage?.agents === 'complete';
  const values = available ? counters(usage.values) : blank();
  const validated = available && values.total !== null;
  const discoveryPartial = !workflowReplayComplete(run);
  const version = run?.source?.version ?? run?.source?.clientVersion;
  const client = clientNames.get(run?.clientIdentity?.client ?? run?.nativeReference?.client ?? run?.profile?.client
    ?? sourceClients.get(run?.source?.kind));
  const accountingTarget = client ? ` for ${client}${version ? ` ${version}` : ''}` : '';
  const reason = usage?.reason;
  const unverified = reason === 'accounting-contract-unverified' || reason === 'source-version-unsupported' || !usage;
  const usageStatus = validated ? discoveryPartial || recordedResponses ? 'partial' : 'validated'
    : unverified ? 'unvalidated' : Object.values(values).some(value => value !== null) ? 'partial' : 'unavailable';
  const usageNote = validated && recordedResponses
    ? 'Validated counts for selected recorded responses. Earlier history and missing responses are outside this scope.'
    : validated
    ? `Validated from independently owned session usage, counted once per captured session. Includes the main session and captured descendants; not billed cost.${discoveryPartial ? ' This captured total is not a validated whole-workflow total: additional native sessions cannot be ruled out.' : ''}`
    : unverified
      ? `Workflow token accounting${accountingTarget} has not been validated. Parent and child source counters are not added until their ownership and starting baselines are proven.`
      : `A complete workflow token total cannot be established from the retained evidence (${reason ?? 'agent coverage incomplete'}). Missing usage is not zero.`;
  return { ...workflowSpan(run), counters: values, usageStatus, usageNote, recordedResponses,
    coverageNote: `${agents.length} captured sessions; ${measured} with reported token totals.${discoveryPartial ? ' Replay discovery is incomplete or unavailable; the replay alone does not prove that every child was found.' : ''}`,
    runnerDurationMs: safe(run?.metrics?.taskMs) };
}
