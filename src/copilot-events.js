import { isDeepStrictEqual } from 'node:util';
import { copilotId } from './copilot-profile.js';

export const COPILOT_REQUEST = 'copilot/permission';

const pathText = value => typeof value === 'string' && value.startsWith('/') && value.length <= 16384 && !/[\p{Cc}\p{Cf}]/u.test(value);
const strings = value => Array.isArray(value) && value.length <= 128 && value.every(copilotId);
const record = value => value && typeof value === 'object' && !Array.isArray(value);
const counter = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const usageCode = value => typeof value === 'string' && /^[a-zA-Z0-9._:/-]{1,160}$/.test(value) ? value : null;

function usageAccounting(value) {
  if (!record(value) || !copilotId(value.sourceSessionId) || !copilotId(value.usageId) || counter(value.sequence) === null)
    return null;
  return { sourceSessionId: value.sourceSessionId, sequence: value.sequence, usageId: value.usageId };
}

function usageFields(data) {
  return {
    model: [data.responseModel, data.model].find(value => copilotId(value) && value !== 'auto') ?? null,
    reasoningEffort: usageCode(data.reasoningEffort), auto: typeof data.isAuto === 'boolean' ? data.isAuto : null,
    inputTokens: counter(data.inputTokens), outputTokens: counter(data.outputTokens),
    cacheReadTokens: counter(data.cacheReadTokens), cacheWriteTokens: counter(data.cacheWriteTokens),
    reasoningTokens: counter(data.reasoningTokens),
    durationMs: Number.isFinite(data.duration) && data.duration >= 0 ? data.duration : null,
    interactionType: usageCode(data.interactionType), initiator: usageCode(data.initiator),
    accounting: usageAccounting(data.accounting),
  };
}

function childUsage(event) {
  const data = event?.data;
  return event?.type === 'assistant.usage' && (data?.parentToolCallId != null
    || data?.interactionType === 'conversation-subagent' || data?.initiator === 'sub-agent');
}

export function copilotStartupUsage(event) {
  const data = event?.data;
  if (event?.type !== 'assistant.usage' || event.checkpoint === true || data?.checkpoint === true || !record(data)
    || !copilotId(event.id) || event.agentId != null || data.agentId != null || childUsage(event)
    || event.sessionId != null && !copilotId(event.sessionId) || data.sessionId != null && !copilotId(data.sessionId))
    return null;
  const fields = usageFields(data);
  if (!fields.accounting) return null;
  const { auto, durationMs, ...usage } = fields;
  return {
    type: event.type, id: event.id, sessionId: event.sessionId, timestamp: copilotReplayTimestamp(event.timestamp),
    data: { ...usage, sessionId: data.sessionId, isAuto: auto, duration: durationMs },
  };
}

export const copilotReplayId = value => typeof value === 'string' && value.length <= 256
  && value.trim().length > 0 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value);

export function copilotReplayTimestamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

export function copilotPermission(event, sessionId, turnId, cwd, { allowSessionGrant = false } = {}) {
  const { requestId, ownerSessionId, permissionRequest: action, promptRequest: prompt } = event.data ?? {};
  if (ownerSessionId !== sessionId || !copilotId(requestId) || !copilotId(turnId)
    || !record(action) || !record(prompt) || !copilotId(action.toolCallId)
    || prompt.toolCallId !== action.toolCallId || action.requestSandboxBypass === true || prompt.requestSandboxBypass === true)
    throw new Error('Unbound Copilot permission request.');
  if (action.kind === 'shell') {
    if (action.shellType !== 'bash' || typeof action.fullCommandText !== 'string' || !action.fullCommandText.trim()
      || action.hasParseErrors !== false || action.resolvedWorkingDirectory != null && action.resolvedWorkingDirectory !== cwd
      || !Array.isArray(action.commandSegments) || !action.commandSegments.length
      || action.commandSegments.some(segment => !record(segment) || segment.workingDirectory !== cwd
        || segment.hasUnboundExecutableContent !== false || !copilotId(segment.identifier)
        || !(segment.staticTokens === null || strings(segment.staticTokens))))
      throw new Error('Unsupported Copilot shell permission context.');
    if (prompt.kind === 'commands' && (prompt.fullCommandText !== action.fullCommandText
      || !strings(prompt.commandIdentifiers)
      || !isDeepStrictEqual(new Set(prompt.commandIdentifiers), new Set(action.commandSegments.map(segment => segment.identifier)))))
      throw new Error('Copilot commands approval does not match the shell action.');
    if (prompt.kind === 'path' && (prompt.accessKind !== 'shell' || !strings(prompt.paths)
      || !prompt.paths.length || !prompt.paths.every(path => pathText(path) && action.possiblePaths?.includes(path))))
      throw new Error('Copilot path approval does not match the shell action.');
    if (!['commands', 'path'].includes(prompt.kind)) throw new Error('Unsupported Copilot shell approval category.');
  } else {
    const fields = { read: ['path', 'resolvedPath'], write: ['fileName', 'resolvedPath', 'diff', 'fileEdits', 'newFileContents'],
      url: ['url', 'redirectedFrom'], mcp: ['serverName', 'toolName', 'args'], 'custom-tool': ['toolName', 'args'] }[action.kind];
    if (prompt.kind !== action.kind || !Array.isArray(fields) || !copilotId(action[fields[0]])
      || fields.some(key => !isDeepStrictEqual(action[key], prompt[key])))
      throw new Error('Unsupported or mismatched Copilot permission category.');
  }
  const canOfferSessionApproval = allowSessionGrant && prompt.kind === 'commands' && prompt.canOfferSessionApproval === true
    && action.canOfferSessionApproval === true && prompt.commandIdentifiers.length > 0;
  return { id: requestId, method: COPILOT_REQUEST, params: {
    threadId: sessionId, turnId, itemId: action.toolCallId, cwd, category: prompt.kind,
    action: structuredClone(action), prompt: structuredClone(prompt),
    availableDecisions: ['approve-once', ...(canOfferSessionApproval ? ['approve-for-session'] : []), 'reject'],
  } };
}

export function copilotDecision(answer, request) {
  if (!record(answer) || Object.keys(answer).length !== 1) throw new Error('Choose Approve once or Reject for this Copilot request.');
  if (answer.kind === 'approve-for-session' && request?.method === COPILOT_REQUEST
    && request.params?.availableDecisions?.includes(answer.kind) && request.params.prompt?.kind === 'commands'
    && strings(request.params.prompt.commandIdentifiers) && request.params.prompt.commandIdentifiers.length)
    return { kind: answer.kind, approval: { kind: 'commands', commandIdentifiers: [...request.params.prompt.commandIdentifiers] } };
  if (!['approve-once', 'reject'].includes(answer.kind)) throw new Error('Choose Approve once or Reject for this Copilot request.');
  return { kind: answer.kind };
}

export function createCopilotDecoder({ sessionId, cwd, allowSessionGrant = false }) {
  const events = [], turns = [], messages = [], replayEvents = [], tools = new Map(), shells = new Map(), ids = new Set(), usage = [];
  const turnsById = new Map(), childAgents = new Map(), subagentsByCall = new Map();
  let sourceSequence = 0, unattributedChildUsage = 0, unattributedRootUsage = 0;
  let current = null, idle = null, error = null, lastUsage = null, finalTurn = null, childActivity = false;
  function rememberChild(agentId, data, nativeEventId) {
    const parentAgentId = data.parentId ?? sessionId;
    const parent = parentAgentId === sessionId ? null : childAgents.get(parentAgentId);
    if (!copilotId(agentId) || agentId === sessionId || childAgents.has(agentId) || !copilotId(data.toolCallId)
      || (parentAgentId !== sessionId && !parent)) return;
    const tool = parent ? parent.tasks.get(data.toolCallId) : tools.get(data.toolCallId);
    if (tool?.name !== 'task' || tool.completed || tool.spawnedChild) return;
    tool.spawnedChild = true;
    const rootTurnId = parent?.proof.rootTurnId ?? tool.turnId;
    childAgents.set(agentId, { proof: { agentId, parentAgentId, toolCallId: data.toolCallId, nativeEventId, rootTurnId }, tasks: new Map() });
    subagentsByCall.set(data.toolCallId, subagentsByCall.has(data.toolCallId) ? null : agentId);
  }
  function consume(event, { observedAt, phase = 'task' } = {}) {
    sourceSequence++;
    const data = event?.data;
    if (event?.checkpoint === true || data?.checkpoint === true) return;
    const envelopeAgent = event?.agentId;
    const payloadAgent = data?.agentId;
    const legacyParent = event?.type === 'assistant.usage' ? data?.parentToolCallId : null;
    const childEvent = envelopeAgent != null || payloadAgent != null || childUsage(event);
    const identityMatches = copilotId(event?.id) && !ids.has(event.id) && record(data) && typeof event.type === 'string'
      && (event.sessionId == null || event.sessionId === sessionId) && (data.sessionId == null || data.sessionId === sessionId);
    if (!identityMatches) {
      if (childEvent) {
        if (event?.type === 'assistant.usage') unattributedChildUsage++;
        return;
      }
      throw new Error('Unexpected Copilot event identity.');
    }
    if (phase === 'startup' && (childEvent || event.type !== 'assistant.usage' || data.accounting?.sourceSessionId !== sessionId)) return;
    if (childEvent) {
      childActivity = true;
      if (!['subagent.started', 'tool.execution_start', 'tool.execution_complete', 'assistant.usage'].includes(event.type)) return;
    }
    if (ids.size >= 20000) throw new Error('Copilot event limit.');
    ids.add(event.id);
    if (event.type.startsWith('subagent.')) childActivity = true;
    const nativeAt = copilotReplayTimestamp(event.timestamp);
    observedAt = copilotReplayTimestamp(observedAt);
    const at = nativeAt ?? observedAt;
    const timing = at ? { timestampSource: nativeAt ? 'native' : 'observed' } : {};
    const observeUsage = (agentId, turnId, attribution, fields) => {
      usage.push({ source: event.type, nativeEventId: event.id, agentId, turnId, ...fields,
        scope: 'request', attribution, phase, sourceSequence, nativeAt, observedAt, recordedAt: at, ...timing });
    };
    if (childEvent) {
      const byCall = legacyParent != null ? subagentsByCall.get(legacyParent) : undefined;
      const agentId = envelopeAgent ?? payloadAgent ?? byCall;
      if (!copilotId(agentId) || agentId === sessionId || envelopeAgent != null && payloadAgent != null && envelopeAgent !== payloadAgent
        || legacyParent != null && byCall !== agentId) {
        if (event.type === 'assistant.usage') unattributedChildUsage++;
        return;
      }
      if (event.type === 'subagent.started') rememberChild(agentId, data, event.id);
      const child = childAgents.get(agentId);
      if (child && event.type === 'tool.execution_start' && data.toolName === 'task' && copilotId(data.toolCallId)) {
        if (!child.tasks.has(data.toolCallId)) child.tasks.set(data.toolCallId, { name: 'task' });
      } else if (child && event.type === 'tool.execution_complete' && child.tasks.has(data.toolCallId)) {
        child.tasks.get(data.toolCallId).completed = true;
      } else if (event.type === 'assistant.usage') {
        const fields = usageFields(data);
        const accounting = fields.accounting?.sourceSessionId;
        if (!child || accounting && accounting !== sessionId && accounting !== agentId) {
          unattributedChildUsage++;
        } else {
          observeUsage(agentId, copilotId(data.turnId) ? data.turnId : null, 'child', fields);
        }
      }
      return;
    }
    const base = { kind: event.type, itemId: event.id, agentId: sessionId, turnId: copilotId(data.turnId) ? data.turnId : null, recordedAt: at, ...timing };
    const replay = (kind, label, fields = {}) => replayEvents.push({
      id: event.id, turnId: base.turnId, at, ...timing, kind, label, ...fields,
    });
    switch (event.type) {
      case 'assistant.turn_start':
          if (idle || current || !copilotId(data.turnId) || turnsById.has(data.turnId)) throw new Error('Unexpected Copilot turn start.');
        current = { agentId: sessionId, turnId: data.turnId, status: 'in-progress', recordedAt: at, observedStartedAt: at, ...timing };
        turns.push(current);
          turnsById.set(current.turnId, current);
        events.push(base);
        replay('turn', 'Copilot turn started', { status: 'started', text: JSON.stringify({ nativeTurnId: data.turnId }) });
        lastUsage = null;
        return { turnId: current.turnId };
      case 'assistant.turn_end':
        if (!current || current.turnId !== data.turnId) throw new Error('Unmatched Copilot turn end.');
        Object.assign(current, { status: 'completed', observedCompletedAt: at });
        finalTurn = current.turnId;
        events.push(base);
        replay('turn', 'Copilot turn completed', { status: 'completed', text: JSON.stringify({ nativeTurnId: data.turnId }) });
        current = null;
        break;
      case 'user.message':
        if (typeof data.content === 'string') replay('message', 'User message', { text: data.content, role: 'user' });
        break;
      case 'assistant.message':
        if (!current || data.turnId !== current.turnId) throw new Error('Unmatched Copilot assistant message.');
        events.push(base);
        if (typeof data.content === 'string') replay('message', data.phase === 'final_answer' ? 'Assistant final answer' : 'Assistant message',
          { text: data.content, role: 'assistant' });
        if (!current.model && copilotId(data.model) && data.model !== 'auto') current.model = data.model;
        if (typeof data.content === 'string' && (data.phase === 'final_answer'
          || data.phase == null && Array.isArray(data.toolRequests) && data.toolRequests.length === 0))
          messages.push({ id: event.id, turnId: current.turnId, text: data.content, phase: data.phase ?? null, model: copilotId(data.model) ? data.model : null });
        break;
      case 'assistant.usage': {
        const fields = usageFields(data);
        if (fields.accounting && fields.accounting.sourceSessionId !== sessionId) {
          unattributedRootUsage++;
          break;
        }
        // A late event may name a prior turn. Missing turn IDs cannot attach to
        // a turn after it closes or contribute to a task's reported usage.
        const turn = phase === 'startup' ? null : data.turnId == null ? current : turnsById.get(data.turnId);
        observeUsage(sessionId, turn?.turnId ?? null, 'root', fields);
        if (turn && fields.model !== null) turn.model = fields.model;
        if (turn && fields.reasoningEffort !== null) turn.reasoningEffort = fields.reasoningEffort;
        if (turn && (turn === current || !current && turn.turnId === finalTurn))
          lastUsage = { model: fields.model, reasoningEffort: fields.reasoningEffort, auto: fields.auto };
        break;
      }
      case 'tool.execution_start': {
        if (!current || data.turnId !== current.turnId || !copilotId(data.toolCallId) || tools.has(data.toolCallId)
          || !copilotId(data.toolName)) throw new Error('Unmatched Copilot tool start.');
        const tool = { name: data.toolName, turnId: data.turnId, startedAt: at, endedAt: null, completed: false, success: null, shell: null };
        if (tool.name === 'read_bash') {
          tool.shell = shells.get(data.arguments?.shellId) ?? null;
          if (!tool.shell || tool.shell.exitCode !== null || tool.shell.readPending)
            throw new Error('Unowned or overlapping Copilot shell read.');
          tool.shell.readPending = true;
        }
        tools.set(data.toolCallId, tool);
        events.push({ ...base, toolName: tool.name, nativeToolCallId: data.toolCallId });
        const input = tool.name === 'bash' && typeof data.arguments?.command === 'string' ? { command: data.arguments.command }
          : tool.name === 'read_bash' ? { shellId: tool.shell.id } : null;
        replay('tool-call', tool.name, { callId: data.toolCallId, status: 'started', phase: 'started',
          ...(input ? { text: JSON.stringify(input) } : {}) });
        break;
      }
      case 'tool.execution_complete': {
        const tool = tools.get(data.toolCallId);
        if (!tool || tool.completed || data.turnId !== tool.turnId) throw new Error('Unmatched Copilot tool result.');
        tool.completed = true;
        tool.endedAt = at;
        tool.success = typeof data.success === 'boolean' ? data.success : null;
        if (tool.shell) tool.shell.readPending = false;
        const shellId = data.result?.structuredContent?.shellId;
        if (tool.name === 'bash' && data.success === true && copilotId(shellId)) {
          if (shells.has(shellId)) throw new Error('Duplicate Copilot shell identity.');
          tool.shell = { id: shellId, exitCode: null, readPending: false };
          shells.set(shellId, tool.shell);
        }
        const exits = Array.isArray(data.result?.contents) ? data.result.contents.filter(value => value?.type === 'shell_exit') : [];
        if (exits.length) {
          const [exit] = exits;
          if (exits.length !== 1 || !tool.shell || shellId !== tool.shell.id || exit.shellId !== tool.shell.id
            || exit.cwd !== cwd || !Number.isSafeInteger(exit.exitCode) || data.success !== true)
            throw new Error('Unverified Copilot shell exit.');
          tool.shell.exitCode = exit.exitCode;
          tool.shell.endedAt = at;
        }
        replay('tool-result', tool.name, { callId: data.toolCallId, status: data.success === true ? 'completed' : data.success === false ? 'failed' : 'unknown', phase: 'completed',
          text: JSON.stringify({ functionSucceeded: typeof data.success === 'boolean' ? data.success : null,
            ...(tool.shell ? { shellId: tool.shell.id, exitCode: tool.shell.exitCode } : {}) }) });
        events.push({ ...base, toolName: tool.name, nativeToolCallId: data.toolCallId, functionSucceeded: typeof data.success === 'boolean' ? data.success : null,
          shell: tool.shell ? { id: tool.shell.id, exitCode: tool.shell.exitCode, state: tool.shell.exitCode === null ? 'yielded' : 'exited' } : null });
        break;
      }
      case 'permission.requested':
        if (!data.resolvedByHook) return { request: copilotPermission(event, sessionId, current?.turnId, cwd, { allowSessionGrant }) };
        break;
      case 'permission.completed':
        if (copilotId(data.requestId)) return { resolvedRequestId: data.requestId };
        break;
      case 'user_input.requested':
      case 'elicitation.requested':
      case 'exit_plan_mode.requested':
      case 'auto_mode_switch.requested':
        throw new Error(`Unsupported Copilot interaction: ${event.type}.`);
      case 'session.error':
        error = copilotId(data.errorType) ? data.errorType : 'native-error';
        return { failed: error };
      case 'session.idle':
        if (idle) throw new Error('Duplicate Copilot idle event.');
        idle = { id: event.id, at, ...timing, aborted: Object.hasOwn(data, 'aborted') ? data.aborted : null,
          normal: !Object.hasOwn(data, 'aborted') || data.aborted === false };
        events.push(base);
        replay('session', 'Copilot root idle', { status: 'unknown', text: JSON.stringify({ aborted: idle.aborted,
          abortedFieldPresent: Object.hasOwn(data, 'aborted') }) });
        return { idle };
    }
  }

  function snapshot() {
    const last = messages.filter(message => message.turnId === finalTurn);
    const complete = !!(idle?.normal && !error && finalTurn && !current && last.some(item => item.text.trim()));
    const invocations = [...tools].map(([itemId, tool]) => {
      const command = tool.name === 'bash', exitCode = command ? tool.shell?.exitCode ?? null : null;
      const status = tool.success === false || exitCode !== null && exitCode !== 0 ? 'failed'
        : tool.completed && (!command || exitCode !== null) ? 'completed' : command && tool.shell ? 'yielded' : 'unknown';
      return { agentId: sessionId, itemId, turnId: tool.turnId, toolName: tool.name, kind: command ? 'command' : 'tool',
        status, exitCode, success: command ? exitCode !== null ? exitCode === 0 : tool.success === false ? false : null : tool.success,
        observedStartedAtMs: tool.startedAt ? Date.parse(tool.startedAt) : null,
        observedCompletedAtMs: tool.endedAt && (!command || exitCode !== null) ? Date.parse(tool.shell?.endedAt ?? tool.endedAt) : null,
        source: 'copilot-sdk:tool.execution_start/tool.execution_complete' };
    });
    return { events, turns, usage, invocations, childActivity,
      childAgents: [...childAgents.values()].map(child => child.proof), unattributedChildUsage, unattributedRootUsage,
      replayEvents: replayEvents.map(row => row.id === idle?.id ? { ...row, status: complete ? 'completed' : idle.aborted === true ? 'cancelled' : 'unknown' } : row),
      idle, complete, turnId: current?.turnId ?? finalTurn,
      observed: last.length ? { source: 'assistant.message/assistant.usage', model: [lastUsage?.model, last.at(-1).model].find(value => value && value !== 'auto') ?? null,
        reasoningEffort: lastUsage?.reasoningEffort ?? null, route: lastUsage?.auto === true ? 'auto' : null } : null,
      response: { status: complete ? 'complete' : 'partial', threadId: sessionId, turnId: finalTurn, source: 'copilot-sdk:assistant.message',
        items: last, text: last.length ? last.map(item => item.text).join('\n\n') : null },
      toolsComplete: [...tools.values()].every(tool => tool.completed) && [...shells.values()].every(shell => shell.exitCode !== null),
    };
  }
  return { consume, snapshot };
}
