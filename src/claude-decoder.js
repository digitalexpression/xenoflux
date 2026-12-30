import { isDeepStrictEqual } from 'node:util';
import { redactValue } from './redact.js';

export const nativeText = value => typeof value === 'string' && value.trim() && value.length <= 1024
  && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value) ? value : null;
const body = value => typeof value === 'string' && Buffer.byteLength(value) <= 1024 * 1024 ? value : null;
export const CLAUDE_PERMISSION_MODES = ['default', 'acceptEdits', 'plan'];
export const CLAUDE_REQUEST = 'claude/tool/requestApproval';
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const object = value => value && typeof value === 'object' && !Array.isArray(value);

export function claudeModels(value) {
  if (!Array.isArray(value) || !value.length || value.length > 5000) throw new Error('Claude did not advertise a usable model catalog');
  const seen = new Set();
  return value.map(row => {
    const model = nativeText(row?.value);
    if (!model || seen.has(model)) throw new Error('Invalid or duplicate Claude model');
    seen.add(model);
    const levels = row.supportedEffortLevels;
    if (levels != null && (!Array.isArray(levels) || levels.length > 128 || !levels.every(nativeText)
      || new Set(levels).size !== levels.length || row.supportsEffort === false && levels.length))
      throw new Error('Invalid Claude model effort metadata');
    return { id: model, model, resolvedModel: nativeText(row.resolvedModel), displayName: nativeText(row.displayName),
      hidden: null, isDefault: null, defaultReasoningEffort: null, supportsEffort: typeof row.supportsEffort === 'boolean' ? row.supportsEffort : null,
      supportedReasoningEfforts: levels == null ? row.supportsEffort === false ? [] : null
        : levels.filter(level => EFFORTS.includes(level)).map(reasoningEffort => ({ reasoningEffort, description: null })),
      effortCapability: row.supportsEffort === false ? 'unsupported' : levels?.some(level => EFFORTS.includes(level)) ? 'supported' : 'unknown' };
  });
}

export function validateClaudeDecision(request, value) {
  if (request?.method !== CLAUDE_REQUEST || !object(value) || Object.keys(value).length !== 1
    || !['accept', 'acceptForSession', 'decline'].includes(value.decision) || !request.params?.availableDecisions?.includes(value.decision))
    throw new Error('Choose an offered response for this Claude tool request');
  return value;
}

function sessionPermissionUpdate(name, meta) {
  if (meta.suppressAlwaysAllowRule || !Array.isArray(meta.suggestions) || meta.suggestions.length > 20) return null;
  const rules = [];
  for (const suggestion of meta.suggestions) {
    if (suggestion?.type !== 'addRules' || suggestion.behavior !== 'allow'
      || !['localSettings', 'session'].includes(suggestion.destination)
      || !Array.isArray(suggestion.rules) || !suggestion.rules.length || rules.length + suggestion.rules.length > 20
      || !suggestion.rules.every(rule => rule?.toolName === name && nativeText(rule.ruleContent) && rule.ruleContent.trim() !== '*')) continue;
    rules.push(...suggestion.rules.map(({ toolName, ruleContent }) => ({ toolName, ruleContent })));
  }
  return rules.length ? { type: 'addRules', behavior: 'allow', destination: 'session', rules } : null;
}

function usage(value) {
  if (!object(value)) return null;
  const keys = ['input_tokens', 'output_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens'];
  const out = Object.fromEntries(keys.filter(key => Number.isSafeInteger(value[key]) && value[key] >= 0).map(key => [key, value[key]]));
  return Object.keys(out).length ? out : null;
}

const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const identifier = value => typeof value === 'string' && /^[a-z0-9_][a-z0-9_.:@-]{0,127}$/i.test(value)
  && redactValue(value, 'name') === value ? value : null;
export const claudeServerName = value => typeof value === 'string' && value.length <= 128
  && value.split(' ').every(identifier) && redactValue(value, 'name') === value ? value : null;
export const claudeUsageModel = value => typeof value === 'string' && value.length <= 128
  && identifier(value.replace(/\[\d+[km]\]$/i, '')) && redactValue(value, 'name') === value ? value : null;
const inventoryList = (value, project = identifier) => {
  if (!Array.isArray(value) || value.length > 256) return null;
  const rows = value.map(project);
  return rows.every(row => row !== null) ? rows : null;
};

function startupInventory(frame) {
  const row = (value, key, details, validate = identifier) => {
    const name = validate(value?.[key]);
    return name ? { name, ...Object.fromEntries(details.map(field => [field, identifier(value[field])])) } : null;
  };
  return {
    tools: inventoryList(frame.tools),
    skills: inventoryList(frame.skills),
    agents: inventoryList(frame.agents),
    mcpServers: inventoryList(frame.mcp_servers, value => row(value, 'name', ['status', 'source'], claudeServerName)),
    plugins: inventoryList(frame.plugins, value => row(value, 'name', ['version'])),
    pluginErrors: inventoryList(frame.plugin_errors, value => row(value, 'plugin', ['type'])),
  };
}

function queryUsage(value) {
  if (!object(value)) return null;
  const entries = Object.entries(value);
  if (!entries.length || entries.length > 128) return null;
  const keys = ['inputTokens', 'outputTokens', 'cacheReadInputTokens', 'cacheCreationInputTokens', 'thinkingTokens'];
  const rows = [];
  for (const [model, entry] of entries) {
    if (!claudeUsageModel(model) || !object(entry)) return null;
    const values = Object.fromEntries(keys.map(key => [key, count(entry[key])]));
    if (values.outputTokens !== null && values.thinkingTokens > values.outputTokens) values.thinkingTokens = null;
    rows.push({ model, values });
  }
  return rows.some(row => Object.values(row.values).some(value => value !== null)) ? rows : null;
}

export function createClaudeDecoder({ sessionId, promptId, workspace }) {
  const tools = new Map(), requests = new Set(), events = [], assistant = [], replayRows = [], seenItems = new Set();
  let init = null, inventory = null, result = null, turnId = null, sourceLine = 0, observedModel = null, resetObserved = false;
  let timing = {}, observedAt;
  function event(kind, values = {}, replay) {
    if (events.length >= 10000) throw new Error('Claude event limit exceeded');
    events.push({ kind, agentId: sessionId, turnId, source: 'claude-agent-sdk', sourceLine,
      ...(observedAt ? { observedAt } : {}),
      ...(timing.timestamp ? { recordedAt: timing.timestamp, timestampSource: timing.timestampSource } : {}), ...values });
    if (replay) replayRows.push({ timestamp: null, ...timing, ...replay });
  }
  function consume(frame, clock = {}) {
    sourceLine++;
    ({ observedAt, ...timing } = clock);
    if (!object(frame) || !nativeText(frame.type)) throw new Error('Invalid Claude event');
    if (frame.type === 'tool_progress' && (frame.session_id !== sessionId || !tools.has(frame.tool_use_id)
      || frame.parent_tool_use_id != null)) {
      event('claude-advisory-tool-progress', { itemId: nativeText(frame.tool_use_id),
        reportedSessionId: nativeText(frame.session_id), parentToolUseId: nativeText(frame.parent_tool_use_id),
        advisory: true, executionProven: false });
      return;
    }
    if (frame.session_id !== sessionId) throw new Error('Claude event does not match the owned session');
    if (result) throw new Error('Claude event arrived after the terminal result');
    if (frame.user_message_uuid != null && frame.user_message_uuid !== promptId) throw new Error('Claude event belongs to another user message');
    const nativeTurn = nativeText(frame.turn_id);
    if (nativeTurn && turnId && nativeTurn !== turnId) throw new Error('Claude turn identity changed');
    turnId ??= nativeTurn;
    if (frame.type === 'system' && frame.subtype === 'init') {
      if (init || frame.cwd !== workspace || frame.apiKeySource != null && frame.apiKeySource !== 'none')
        throw new Error('Claude did not confirm the selected workspace and native account route');
      init = { source: 'claude-system-init', model: nativeText(frame.model), permissionMode: nativeText(frame.permissionMode),
        reasoningEffort: nativeText(frame.effort), version: nativeText(frame.claude_code_version), cwd: frame.cwd };
      inventory = { source: 'claude-system-init', agentId: sessionId, turnId, sourceLine, ...startupInventory(frame) };
      event('claude-system-init', { itemId: nativeText(frame.uuid) });
      return;
    }
    if (frame.type === 'conversation_reset') resetObserved = true;
    if (frame.type === 'system' && frame.subtype === 'compact_boundary' && init && frame.parent_tool_use_id == null) {
      const metadata = frame.compact_metadata;
      event('claude-compaction', { itemId: identifier(frame.uuid),
        trigger: ['manual', 'auto'].includes(metadata?.trigger) ? metadata.trigger : null,
        preTokens: count(metadata?.pre_tokens), postTokens: count(metadata?.post_tokens),
        durationMs: count(metadata?.duration_ms) });
      return;
    }
    if (frame.type === 'assistant') {
      const itemId = nativeText(frame.uuid);
      if (frame.parent_tool_use_id != null) {
        event('claude-advisory-child-message', { itemId, parentToolUseId: nativeText(frame.parent_tool_use_id), advisory: true });
        return;
      }
      if (!Array.isArray(frame.message?.content)) throw new Error('Invalid Claude assistant message');
      if (itemId && seenItems.has(itemId)) return;
      if (itemId) seenItems.add(itemId);
      observedModel = nativeText(frame.message.model) ?? observedModel;
      for (const block of frame.message.content) {
        if (block?.type === 'text' && body(block.text) !== null) {
          assistant.push({ itemId, text: block.text });
          event('assistant-message', { itemId }, { kind: 'message', role: 'assistant', label: 'Assistant message', text: block.text,
            ...(itemId && itemId.length <= 256 ? { itemId } : {}) });
        }
        if (block?.type === 'tool_use') {
          const id = nativeText(block.id), name = nativeText(block.name);
          if (!id || !name || !object(block.input)) throw new Error('Invalid Claude tool action');
          if (tools.has(id)) {
            if (tools.get(id).name !== name || !isDeepStrictEqual(tools.get(id).input, block.input))
              throw new Error('Conflicting Claude tool action');
            continue;
          }
          tools.set(id, { id, name, input: structuredClone(block.input), status: 'proposed', started: false });
          event('claude-tool-proposed', { itemId: id, name }, id.length <= 256 ? {
            kind: 'tool-call', callId: id, label: name.length <= 200 ? name : 'Tool call', text: block.input,
          } : null);
        }
      }
    } else if (frame.type === 'tool_progress') {
      const tool = tools.get(frame.tool_use_id);
      if (frame.tool_name !== tool.name) throw new Error('Claude tool progress identity changed');
      if (!tool.started) event('claude-tool-running', { itemId: tool.id, name: tool.name });
      tool.started = true;
    } else if (frame.type === 'user' && Array.isArray(frame.message?.content)) {
      for (const block of frame.message.content) {
        if (block?.type !== 'tool_result') continue;
        const tool = tools.get(block.tool_use_id);
        if (!tool || frame.parent_tool_use_id != null) { event('claude-advisory-tool-result', { itemId: nativeText(block.tool_use_id), advisory: true }); continue; }
        const content = typeof block.content === 'string' ? block.content : Array.isArray(block.content)
          ? block.content.filter(x => x?.type === 'text' && typeof x.text === 'string').map(x => x.text).join('\n') : '';
        tool.status = block.is_error === true
          ? /(?:stopped|interrupted|aborted) while (?:running|executing)/i.test(content) ? 'stopped-while-running' : 'failed'
          : block.is_error === false ? 'completed' : 'result-observed';
        event('claude-tool-result', { itemId: tool.id, status: tool.status, name: tool.name }, tool.id.length <= 256 ? {
          kind: 'tool-result', callId: tool.id, label: 'Tool result', status: tool.status, text: content || null,
          ...(Array.isArray(block.content) && block.content.some(value => value?.type !== 'text') ? { contentOmitted: true } : {}),
        } : null);
      }
    } else if (frame.type === 'result') {
      if (!init) throw new Error('Claude result arrived without matching native initialization');
      result = { id: nativeText(frame.uuid), complete: frame.subtype === 'success' && frame.is_error === false,
        subtype: nativeText(frame.subtype), text: body(frame.result), usage: usage(frame.usage),
        durationMs: Number.isFinite(frame.duration_ms) && frame.duration_ms >= 0 ? frame.duration_ms : null,
        reasoningEffort: nativeText(frame.effort), sourceLine };
      // The ledger is cumulative. A reset, alternate prompt, or resumed query cannot use a zero baseline.
      const exactPromptList = isDeepStrictEqual(frame.user_message_uuids, [promptId]);
      const exactPrompt = frame.user_message_uuid === promptId || frame.user_message_uuid == null && exactPromptList;
      if (result.complete && !resetObserved && exactPrompt
        && (frame.user_message_uuids === undefined || exactPromptList)
        && frame.parent_tool_use_id == null && !frame.resume_reason && !frame.local_command
        && (frame.result_index == null || frame.result_index === 0)
        && (frame.queued_turn_count == null || frame.queued_turn_count === 0))
        result.queryUsage = queryUsage(frame.modelUsage);
      event('claude-result', { itemId: result.id, status: result.complete ? 'completed' : 'failed',
        apiDurationMs: count(frame.duration_api_ms), mainLoopTurns: count(frame.num_turns),
        permissionDenials: Array.isArray(frame.permission_denials) ? frame.permission_denials.length : null });
    }
  }
  function request(name, input, meta, comparison = false) {
    const id = nativeText(meta.requestId), itemId = nativeText(meta.toolUseID);
    const tool = tools.get(itemId);
    if (!init || result || !id || !tool || requests.has(id) || tool.name !== name
      || tool.requestId || !isDeepStrictEqual(tool.input, input))
      throw new Error('Claude permission request does not match the current exact tool action');
    requests.add(id); tool.requestId = id;
    const sessionUpdate = comparison ? sessionPermissionUpdate(name, meta) : null;
    const params = { threadId: sessionId, turnId, itemId, toolName: name, input: structuredClone(tool.input),
      availableDecisions: sessionUpdate ? ['accept', 'acceptForSession', 'decline'] : ['accept', 'decline'],
      ...(sessionUpdate ? { sessionRules: structuredClone(sessionUpdate.rules) } : {}),
      title: nativeText(meta.title), blockedPath: nativeText(meta.blockedPath) };
    return { request: { id, method: CLAUDE_REQUEST, params }, item: { id: itemId, name, input: structuredClone(tool.input) }, sessionUpdate };
  }
  return { consume, request, events, tools, assistant, replayRows,
    get init() { return init; }, get inventory() { return inventory; }, get result() { return result; }, get turnId() { return turnId; },
    get observedModel() { return observedModel; } };
}
