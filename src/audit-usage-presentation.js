import { createHash } from 'node:crypto';
import { presentAgentMeasurements } from './audit-agent-measurements.js';
import { compareAuditConditions } from './audit-explanation.js';
import { projectRunRecordedUsage } from './audit-recorded-usage.js';
import { summarizeWorkflowUsage } from './audit-usage.js';
import { workflowReplayComplete } from './audit-workflow-measurements.js';
import { claudeServerName, claudeUsageModel } from './claude-decoder.js';
import { redactValue } from './redact.js';

const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const list = value => Array.isArray(value) ? value : [];
const identity = value => typeof value === 'string' && /^[a-z0-9_][a-z0-9_.:@-]{0,255}$/i.test(value)
  && redactValue(value, 'name') === value ? value : null;
const codexModel = value => typeof value === 'string' && /^[a-z0-9][a-z0-9_.:/@+-]{0,99}$/i.test(value)
  && redactValue(value, 'name') === value ? value : null;
const lineNumber = value => count(value) > 0 ? value : null;
const timestamp = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(value)
  && Number.isFinite(Date.parse(value)) ? value : null;

function sum(...values) {
  return values.some(value => count(value) === null) ? null : count(values.reduce((total, value) => total + value, 0));
}

function measured(scope, note, counters) {
  if (Object.values(counters).every(value => value === null)) return null;
  return { scope, note, counters: { input: null, uncachedInput: null, cacheRead: null, cacheWrite: null,
    output: null, reasoning: null, total: null, ...counters } };
}

function claudeSubmission(usage) {
  if (!Array.isArray(usage?.observations) || usage.observationsOmitted) return null;
  const rows = usage.observations.filter(row => row?.source === 'claude-sdk-result' && row.scope === 'single-submission');
  if (rows.length !== 1) return null;
  const values = rows[0].values;
  const uncachedInput = count(values?.input_tokens), cacheRead = count(values?.cache_read_input_tokens);
  const cacheWrite = count(values?.cache_creation_input_tokens), output = count(values?.output_tokens);
  const input = sum(uncachedInput, cacheRead, cacheWrite);
  return measured('Claude main loop', 'Input includes uncached tokens, cache reads and cache writes. This scope covers the main loop, excluding other query usage.',
    { input, uncachedInput, cacheRead, cacheWrite, output, total: sum(input, output) });
}

function copilotResponse(run) {
  const rootId = run.source.threadId;
  if (typeof rootId !== 'string' || !rootId || !Array.isArray(run.turns) || !Array.isArray(run.usage?.observations)
    || run.usage.observationsOmitted) return null;
  const turns = new Set(run.turns.filter(turn => turn?.agentId === rootId && typeof turn.turnId === 'string' && turn.turnId).map(turn => turn.turnId));
  const rows = run.usage.observations.filter(row => row?.source === 'assistant.usage' && row.agentId === rootId
    && turns.has(row.turnId) && typeof row.nativeEventId === 'string' && row.nativeEventId);
  if (!rows.length || new Set(rows.map(row => row.nativeEventId)).size !== rows.length) return null;
  const last = rows.at(-1);
  return measured('Copilot usage event', 'The latest retained main-session usage event provides these counts. A task total requires whole-task accounting.',
    { input: count(last.inputTokens), output: count(last.outputTokens),
      cacheRead: count(last.cacheReadTokens), cacheWrite: count(last.cacheWriteTokens), reasoning: count(last.reasoningTokens) });
}

/** Project scoped usage from retained evidence without changing comparison eligibility. */
export function presentReportedUsage(run, agentMeasurements = []) {
  const source = run?.source;
  if (source?.kind === 'claude-agent-sdk') return claudeSubmission(run.usage);
  if (source?.kind === 'copilot-sdk-stdio') return copilotResponse(run);
  if (source?.kind !== 'native-app-server-v2' && source?.kind !== 'native-rollout') return null;
  const rootId = source.threadId ?? source.nativeSessionId;
  const roots = agentMeasurements.filter(agent => agent?.parentId === null);
  if (!rootId || roots.length !== 1 || roots[0].id !== rootId) return null;
  const root = roots[0];
  const input = count(root.counters?.input), cacheRead = count(root.counters?.cachedInput);
  const output = count(root.counters?.output), reasoning = count(root.counters?.reasoning);
  const total = count(root.counters?.total);
  const raw = source.kind === 'native-app-server-v2' ? run.usage?.[rootId]?.total : null;
  const matchesSnapshot = raw && ![input, cacheRead, output, reasoning, total].includes(null)
    && raw.inputTokens === input && raw.cachedInputTokens === cacheRead && raw.outputTokens === output
    && raw.reasoningOutputTokens === reasoning && raw.totalTokens === total;
  const cacheWrite = matchesSnapshot ? count(raw.cacheWriteInputTokens) : null;
  return measured('Codex main session', 'Cached tokens are included in input. Reasoning is included in output. Cache writes are shown as a separate counter.',
    { input, uncachedInput: input !== null && cacheRead !== null ? count(input - cacheRead) : null,
      cacheRead, cacheWrite, output, reasoning, total });
}

function codexCounters(values) {
  const { inputTokens: input, outputTokens: output, cachedInputTokens: cacheRead, cacheWriteInputTokens: cacheWrite,
    reasoningOutputTokens: reasoning, totalTokens: total } = values;
  return { input, output, cacheRead, cacheWrite, reasoning, total,
    uncachedInput: input === null || cacheRead === null ? null : count(input - cacheRead) };
}

function measuredScope(run, workflow) {
  if (workflow?.status !== 'unavailable' && workflow?.values) {
    const measurement = measured('Codex owned workflow', 'Counts each verified session once. Input includes cache reads. Output includes reasoning.',
      codexCounters(workflow.values));
    if (measurement) return measurement;
  }
  if (run?.source?.kind === 'native-rollout') {
    const recorded = projectRunRecordedUsage(run);
    if (recorded?.status === 'complete')
      return measured('Codex recorded responses', 'Selected responses only. Earlier history and missing responses are outside this scope.',
        codexCounters(recorded.values));
  }
  return presentReportedUsage(run, presentAgentMeasurements(run));
}

/** Revalidate workflow quantities from the frozen source rows. Other scopes remain descriptive. */
export function compareUsageScopes(left, right, selection = {}) {
  const pair = [left, right];
  const workflow = pair.map(run => run?.source?.kind === 'native-app-server-v2' ? summarizeWorkflowUsage(run) : null);
  const [a, b] = pair.map((run, index) => measuredScope(run, workflow[index]));
  const withhold = (status, reason) => ({ status, reason, a, b, inputDelta: null, inputPercentDelta: null });
  if (pair.some(hasCommandOutputVariation))
    return withhold('unavailable', 'A command output comparison requires independent verification of both modes.');
  if (a && b && a.scope !== b.scope)
    return withhold('incompatible', 'The retained token measurements cover different scopes.');
  if (workflow.some((summary, index) => count(summary?.values?.inputTokens) === null
    || !workflowReplayComplete(pair[index])))
    return withhold('unavailable', 'Both sides need complete input accounting for the owned workflow. Retained scoped counts are shown separately.');
  const [contractA, contractB] = workflow.map(summary => summary.contract);
  if (contractA.contract !== contractB.contract || contractA.version !== contractB.version)
    return withhold('incompatible', 'The client accounting versions differ.');
  const conditions = compareAuditConditions(left, right, selection);
  if (!conditions.sameTaskEligible || conditions.taskAssociation.status !== 'recorded')
    return withhold('unavailable', 'The evidence does not establish a shared task.');
  if (!conditions.codeComparable)
    return withhold('unavailable', 'The starting commit and source tree must be recorded and match on both sides.');
  const inputDelta = b.counters.input - a.counters.input;
  return { status: 'comparable', reason: 'Matching client accounting for the complete owned workflows. This difference is descriptive.',
    a, b, inputDelta, inputPercentDelta: a.counters.input === 0 ? null : (inputDelta / a.counters.input) * 100 };
}

export function hasCommandOutputVariation(run) {
  return Boolean(run?.commandOutput || run?.comparisonConditions?.requestedTemporary?.outputMode);
}

const formatCounter = value => count(value)?.toLocaleString('en-GB') ?? 'Not recorded';
const inputOutput = (input, output) => `${formatCounter(input)} input · ${formatCounter(output)} output`;
const displayLimit = 50;

function inventoryValue(value, details, validate = identity) {
  if (!Array.isArray(value) || value.length > 256) return 'Not recorded';
  const rows = value.map(row => {
    const name = validate(details ? row?.name : row);
    if (!name) return null;
    return [name, ...(details ?? []).map(key => identity(row[key]))].filter(Boolean).join(' · ');
  });
  if (rows.includes(null)) return 'Not recorded';
  if (!rows.length) return 'None reported';
  return rows.slice(0, displayLimit).join(', ')
    + (rows.length > displayLimit ? ` · ${rows.length - displayLimit} more in the JSON record` : '');
}

function claudeEvidence(run) {
  const groups = [];
  const root = run.source.threadId;
  const owned = row => row?.agentId === root && (row.turnId == null
    || list(run.turns).some(turn => turn.agentId === root && turn.turnId === row.turnId));
  const inv = run.claudeStartupInventory;
  if (inv?.source === 'claude-system-init' && owned(inv) && lineNumber(inv.sourceLine)) {
    groups.push({ title: 'Claude startup inventory',
      note: `Availability reported at startup · source line ${inv.sourceLine}. Use is recorded separately.`,
      rows: [
        ['Tools', 'tools'], ['Skills', 'skills'], ['Agents', 'agents'],
        ['MCP servers', 'mcpServers', ['status', 'source'], claudeServerName], ['Plugins', 'plugins', ['version']],
        ['Plugin load errors', 'pluginErrors', ['type']],
      ].map(([label, key, details, validate]) => ({ label, value: inventoryValue(inv[key], details, validate) })) });
  }
  const ledger = list(run.usage?.observations).filter(row => row?.source === 'claude-sdk-model-usage');
  const report = ledger.length === 1 && ledger[0];
  if (report && report.scope === 'query-pipeline' && owned(report) && lineNumber(report.sourceLine)
    && !run.usage?.observationsOmitted && Array.isArray(report.models) && report.models.length > 0
    && report.models.length <= 128 && report.models.every(row => claudeUsageModel(row?.model))
    && new Set(report.models.map(row => row.model)).size === report.models.length) {
    const models = report.models.map(({ model, values }) => {
      const cacheRead = count(values?.cacheReadInputTokens), cacheWrite = count(values?.cacheCreationInputTokens);
      return { model, input: sum(count(values?.inputTokens), cacheRead, cacheWrite), output: count(values?.outputTokens),
        cacheRead, cacheWrite, reasoning: count(values?.thinkingTokens) };
    });
    const main = claudeSubmission(run.usage);
    const rows = [
      ...(main ? [{ label: 'Main loop', value: inputOutput(main.counters.input, main.counters.output) }] : []),
      { label: 'Query pipeline', value: inputOutput(sum(...models.map(row => row.input)), sum(...models.map(row => row.output))),
        detail: `Claude result · source line ${report.sourceLine}` },
      ...models.slice(0, displayLimit).map(row => ({ label: row.model, value: inputOutput(row.input, row.output),
        detail: `Cache read ${formatCounter(row.cacheRead)} · cache write ${formatCounter(row.cacheWrite)} · reasoning ${formatCounter(row.reasoning)}` })),
    ];
    if (models.length > displayLimit) rows.push({ label: 'Further models', value: `${models.length - displayLimit} more in the JSON record` });
    groups.push({ title: 'Claude usage scopes',
      note: 'The cumulative query ledger can include the main loop, delegated work and compaction. These scopes overlap. Helper activity outside the query may be missing.',
      rows });
  }
  const compactions = list(run.events).filter(row => row?.kind === 'claude-compaction'
    && row.source === 'claude-agent-sdk' && owned(row) && lineNumber(row.sourceLine));
  if (compactions.length) groups.push({ title: 'Claude compaction boundaries', area: 'context',
    note: 'Reported context counts before and after each boundary.'
      + (compactions.length > displayLimit ? ` ${compactions.length - displayLimit} earlier boundaries appear in the JSON record.` : ''),
    rows: compactions.slice(-displayLimit).map(row => ({ label: ['auto', 'manual'].includes(row.trigger) ? `${row.trigger} compaction` : 'Compaction',
      value: `${formatCounter(row.preTokens)} before · ${formatCounter(row.postTokens)} after`,
      detail: [`Claude compact boundary · source line ${row.sourceLine}`,
        count(row.durationMs) !== null && `${formatCounter(row.durationMs)} ms reported`].filter(Boolean).join(' · ') })) });
  return groups;
}

function usageIdentity(value) {
  if (identity(value)) return `Usage ID ${value}`;
  // Live Copilot receipts can carry opaque, several-hundred-byte IDs.
  // Keep the full ID in JSON and show a short reference in the report.
  if (typeof value === 'string' && value.length > 256 && value.length <= 1024)
    return 'Usage ID fingerprint ' + createHash('sha256').update(value).digest('hex').slice(0, 16);
  return null;
}

function copilotEvidence(run) {
  const root = run.source.threadId;
  const turns = new Set(list(run.turns).filter(turn => turn?.agentId === root).map(turn => turn.turnId));
  const children = new Set(list(run.usage?.childAgents).filter(row => row?.agentId !== root && identity(row?.agentId)
    && identity(row.nativeEventId) && identity(row.toolCallId) && turns.has(row.rootTurnId)).map(row => row.agentId));
  const attributed = list(run.usage?.observations).filter(row => row?.source === 'assistant.usage' && identity(row.nativeEventId)
    && row.scope === 'request' && (row.attribution === 'root' && row.agentId === root && (turns.has(row.turnId)
      || row.phase === 'startup' && row.turnId === null && row.accounting?.sourceSessionId === root)
    || row.attribution === 'child' && children.has(row.agentId)));
  const distinct = new Set(attributed.map(row => row.nativeEventId));
  const duplicates = distinct.size !== attributed.length;
  const withheld = count(run.usage?.unattributedChildUsage) ?? 0;
  const withheldRoot = count(run.usage?.unattributedRootUsage) ?? 0;
  const withheldStartup = count(run.usage?.startupUsageOmitted) ?? 0;
  if (!attributed.length && !withheld && !withheldRoot && !withheldStartup) return [];
  const note = [
    'These are client-reported request observations. Whole-task usage remains unavailable here.',
    withheld ? `Child observations withheld because ownership is unconfirmed: ${withheld}.` : '',
    withheldRoot ? `Main-session observations withheld because attribution is unconfirmed: ${withheldRoot}.` : '',
    withheldStartup ? `Startup observations omitted: ${withheldStartup}.` : '',
    duplicates ? 'Duplicate event identities prevent showing the request records.' : '',
    count(run.usage?.observationsOmitted) > 0 ? 'Some observations were omitted from the retained evidence.' : '',
    !duplicates && attributed.length > displayLimit ? `${attributed.length - displayLimit} earlier request records appear in the JSON record.` : '',
  ].filter(Boolean).join(' ');
  return [{ title: 'Copilot request usage', note, rows: duplicates ? [] : attributed.slice(-displayLimit).map(row => ({
    label: [row.attribution === 'child' ? 'Child request' : row.phase === 'startup' ? 'Startup request' : 'Main-session request',
      identity(row.model)].filter(Boolean).join(' · '),
    value: inputOutput(row.inputTokens, row.outputTokens),
    detail: [`Cache read ${formatCounter(row.cacheReadTokens)} · cache write ${formatCounter(row.cacheWriteTokens)} · reasoning ${formatCounter(row.reasoningTokens)}`,
      identity(row.interactionType), identity(row.initiator), identity(row.agentId) && `Actor ${row.agentId}`,
      Number.isFinite(row.durationMs) && row.durationMs >= 0 && `${row.durationMs.toLocaleString('en-GB')} ms reported`,
      timestamp(row.nativeAt) && `Native time ${row.nativeAt}`, timestamp(row.observedAt) && `Observed time ${row.observedAt}`,
      `Event ${row.nativeEventId}`, usageIdentity(row.accounting?.usageId),
      identity(row.accounting?.sourceSessionId) && `Accounting session ${row.accounting.sourceSessionId}`,
      count(row.accounting?.sequence) !== null && `Accounting sequence ${row.accounting.sequence}`].filter(Boolean).join(' · '),
  })) }];
}

/** Undefined denotes an earlier capture with no final-model projection. */
export function finalCodexModel(run) {
  const observation = run.settingsEvidence?.observed;
  // A thread/start confirmation is not a turn report. Current clients
  // can finish successfully without emitting any model-bearing turn event.
  if (run.source?.kind === 'native-app-server-v2' && observation === null) return null;
  if (run.source?.kind !== 'native-app-server-v2' || !['observed', 'ambiguous', 'unavailable'].includes(observation?.modelStatus))
    return undefined;
  const root = run.source.threadId;
  return observation.modelStatus === 'observed' && identity(root) && observation.threadId === root
    && identity(observation.turnId) && list(run.turns).some(turn => turn.agentId === root && turn.turnId === observation.turnId)
    && ['model/rerouted', 'turn/completed'].includes(observation.modelSource) ? codexModel(observation.model) : null;
}

function codexEvidence(run) {
  const model = finalCodexModel(run);
  if (model === undefined) return [];
  const observation = run.settingsEvidence.observed ?? {};
  const observations = list(run.turns);
  const owned = (threadId, turnId) => observations.some(turn => turn.agentId === threadId && turn.turnId === turnId);
  const root = run.source.threadId;
  const reroutes = list(observation.reroutes).filter(row => codexModel(row?.fromModel) && codexModel(row?.toModel)
    && owned(row.threadId, row.turnId) && lineNumber(row.sourceLine));
  return [{ title: 'Codex model routing',
    note: 'Model changes reported by the native client. Missing events leave the final model unknown.'
      + (reroutes.length > displayLimit ? ` ${reroutes.length - displayLimit} earlier reroutes appear in the JSON record.` : ''),
    rows: [
      { label: 'Final observed model', value: model || (observation.modelStatus === 'ambiguous' ? 'Conflicting observations' : 'Not recorded'),
        ...(model ? { detail: [observation.modelSource, lineNumber(observation.modelSourceLine)
          && `source line ${observation.modelSourceLine}`].filter(Boolean).join(' · ') } : {}) },
      ...reroutes.slice(-displayLimit).map(row => ({ label: row.threadId === root ? 'Main-session reroute' : 'Child-session reroute',
        value: `${row.fromModel} → ${row.toModel}`, detail: `model/rerouted · source line ${row.sourceLine}` })),
    ] }];
}

/** Details for inspection only. These observations never enter comparison arithmetic. */
export function presentProviderEvidence(run) {
  if (!identity(run?.source?.threadId)) return [];
  switch (run.source.kind) {
    case 'claude-agent-sdk': return claudeEvidence(run);
    case 'copilot-sdk-stdio': return copilotEvidence(run);
    case 'native-app-server-v2': return codexEvidence(run);
    default: return [];
  }
}
