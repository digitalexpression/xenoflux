import { open, realpath, lstat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { resolve } from 'node:path';
import { validateAuditQuality } from './audit-quality.js';
import { validateCaptureRequirements } from './audit-evidence.js';
import { isAuditEvidencePath, readAuditFileGlobs } from './audit-file-scope.js';
import { validateAuditTemporary } from './audit-temporary.js';

const plain = (value, limit = 4096) => typeof value === 'string' && value.trim().length > 0
  && value.length <= limit && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value);
const allowed = (value, keys, label) => {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key)))
    throw new Error(`Invalid or unsupported ${label} field`);
};
const integer = (value, fallback, min, max, label) => {
  const selected = value ?? fallback;
  if (!Number.isSafeInteger(selected) || selected < min || selected > max) throw new Error(`${label} must be an integer between ${min} and ${max}`);
  return selected;
};

const NATIVE_REASONING_EFFORTS = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh']);

export const selectionKey = selection => selection.sideId ?? (selection.client && selection.client !== 'codex' ? `${selection.client}:${selection.name.toLowerCase()}` : selection.name.toLowerCase());

export function validateAuditApprovalsReviewer(value) {
  if (value !== undefined && !['user', 'auto_review'].includes(value)) throw new Error('Choose a supported approval reviewer');
  return value;
}

export function comparisonPermissionMode(client, { approvalsReviewer, autonomous }, selectedMode) {
  const modes = client === 'claude-code' ? { user: 'default', auto_review: 'auto', autonomous: 'dontAsk' }
    : client === 'copilot' ? { user: 'manual', auto_review: 'assisted', autonomous: 'assisted' } : null;
  const mode = modes?.[autonomous ? 'autonomous' : approvalsReviewer];
  if (mode && selectedMode && mode !== selectedMode) throw Object.assign(
    new Error(`The selected ${selectedMode} permission mode conflicts with the comparison’s approval choice. Change Approvals or use the profile default for Permission mode.`),
    { code: 'comparison-approval-mode-conflict' });
  return mode ?? selectedMode;
}

export const CODEX_PERMISSION_MODES = Object.freeze(['read-only', 'workspace-write']);

export function validateExecution(value) {
  if (value === undefined) return undefined;
  allowed(value, ['model', 'reasoningEffort', 'permissionMode', 'route'], 'execution settings');
  if (value.model !== undefined && !plain(value.model, 1024)) throw new Error('Model must be a bounded native model ID');
  if (value.reasoningEffort !== undefined && !plain(value.reasoningEffort, 1024))
    throw new Error('Reasoning effort must be a bounded native option');
  if (value.route !== undefined && (value.model !== 'auto' || !plain(value.route, 1024))) throw new Error('Select Copilot Auto with a bounded route ID');
  if (value.permissionMode !== undefined && !['default', 'acceptEdits', 'plan', 'manual', 'assisted', 'read-only', 'workspace-write'].includes(value.permissionMode))
    throw new Error('Permission mode is not a supported per-job override');
  return { ...(value.route !== undefined ? { route: value.route } : {}), ...(value.permissionMode !== undefined ? { permissionMode: value.permissionMode } : {}), ...(value.model !== undefined ? { model: value.model } : {}),
    ...(value.reasoningEffort !== undefined ? { reasoningEffort: value.reasoningEffort } : {}) };
}

/** Validate the narrow set of per-process native Codex config overrides accepted by audit recipes. */
export function validateAuditNativeConfig(value) {
  if (value === undefined) return undefined;
  allowed(value, ['model', 'model_reasoning_effort', 'plan_mode_reasoning_effort', 'forced_login_method', 'agents.max_depth', 'features.multi_agent'], 'native config');
  const result = {};
  if (value.model !== undefined) {
    if (!plain(value.model, 120)) throw new Error('Native config model must be a plain string');
    result.model = value.model;
  }
  for (const key of ['model_reasoning_effort', 'plan_mode_reasoning_effort']) if (value[key] !== undefined) {
    if (typeof value[key] !== 'string' || !NATIVE_REASONING_EFFORTS.has(value[key]))
      throw new Error(`Native config ${key} must be a recognized reasoning effort`);
    result[key] = value[key];
  }
  if (value['agents.max_depth'] !== undefined)
    result['agents.max_depth'] = integer(value['agents.max_depth'], 1, 1, 4, 'Native config agents.max_depth');
  if (value['features.multi_agent'] !== undefined) {
    if (value['features.multi_agent'] !== false) throw new Error('Native config features.multi_agent may only be false');
    result['features.multi_agent'] = false;
  }
  if (value.forced_login_method !== undefined) {
    if (!['chatgpt', 'api'].includes(value.forced_login_method))
      throw new Error('Native config forced_login_method must be chatgpt or api');
    result.forced_login_method = value.forced_login_method;
  }
  return Object.keys(result).length ? Object.fromEntries(Object.entries(result).sort(([a], [b]) => a.localeCompare(b))) : {};
}

function commands(value = [], label) {
  if (!Array.isArray(value) || value.length > 20) throw new Error(`${label} must contain at most twenty commands`);
  const names = new Set();
  return value.map(command => {
    allowed(command, ['name', 'argv', 'timeoutMs'], label);
    if (!plain(command.name, 100) || names.has(command.name) || !Array.isArray(command.argv)
      || command.argv.length < 1 || command.argv.length > 64
      || command.argv.some(arg => typeof arg !== 'string' || arg.length > 4096 || arg.includes('\0'))
      || !plain(command.argv[0])) throw new Error(`Each ${label} command needs a unique name and argv array`);
    names.add(command.name);
    return { name: command.name, argv: [...command.argv], timeoutMs: integer(command.timeoutMs, 60000, 1, 3600000, `${label} timeoutMs`) };
  });
}

function taskContract(value) {
  if (value === undefined) return undefined;
  allowed(value, ['id', 'editableFiles', 'editableFileGlobs'], 'task contract');
  if (!plain(value.id, 120) || !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(value.id)
    || !Array.isArray(value.editableFiles) || value.editableFiles.length > 100
    || value.editableFiles.some(path => typeof path !== 'string' || !path || path.length > 500
      || path.startsWith('/') || path.includes('\\') || path.split('/').some(part => !part || part === '.' || part === '..')
      || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(path))
    || new Set(value.editableFiles).size !== value.editableFiles.length)
    throw new Error('Task contract requires a safe ID and distinct relative editable paths');
  const editableFileGlobs = value.editableFileGlobs === undefined ? [] : readAuditFileGlobs(value.editableFileGlobs);
  if (!editableFileGlobs || editableFileGlobs.length + value.editableFiles.length > 100
    || value.editableFileGlobs !== undefined && [...value.editableFiles].some(path => !isAuditEvidencePath(path)))
    throw new Error('Use at most 100 distinct repository-relative files or wildcard patterns. Use ** as a whole path segment.');
  return { id: value.id, editableFiles: [...value.editableFiles], ...(value.editableFileGlobs !== undefined ? { editableFileGlobs } : {}) };
}

/** Freeze one task, committed baseline, selected setups and bounded execution recipe. */
export function validateAuditSpec(value) {
  allowed(value, ['schemaVersion', 'repository', 'revision', 'task', 'taskContract', 'profiles', 'limits', 'setup', 'checks', 'sandbox', 'networkAccess', 'parallel', 'approvalsReviewer', 'autonomous', 'allowIncompleteCapture', 'captureRequirements', 'quality', 'trials', 'variables'], 'experiment specification');
  if (value.schemaVersion !== 1 || !plain(value.repository) || !value.repository.startsWith('/')
    || resolve(value.repository) !== value.repository || !plain(value.revision, 200))
    throw new Error('Specify schemaVersion 1, an absolute repository and explicit Git revision');
  if (typeof value.task !== 'string' || !value.task.trim() || Buffer.byteLength(value.task) > 65536 || value.task.includes('\0'))
    throw new Error('Experiment task must be nonempty text of at most 64 KiB');
  if (!Array.isArray(value.profiles) || value.profiles.length < 2 || value.profiles.length > 8)
    throw new Error('Select between two and eight distinct profiles');
  const keys = new Set();
  const names = new Set();
  const profiles = value.profiles.map(selection => {
    const profile = typeof selection === 'string' ? { name: selection } : selection;
    allowed(profile, ['name', 'client', 'executable', 'version', 'skills', 'nativeConfig', 'sideId', 'execution', 'temporary'], 'profile selection');
    if (profile.client !== undefined && !['codex', 'claude-code', 'copilot'].includes(profile.client))
      throw new Error('Choose a supported native client');
    const scopedName = plain(profile.name, 200) ? `${profile.client ?? 'codex'}:${profile.name.toLowerCase()}` : null;
    if (!scopedName || (profile.sideId !== undefined && !/^[a-z][a-z0-9-]{0,39}$/.test(profile.sideId))
      || (profile.sideId === undefined && names.has(scopedName)))
      throw new Error('Select distinct plain profile names or give each side a distinct side ID');
    const key = selectionKey(profile);
    if (keys.has(key)) throw new Error('Choose distinct side IDs');
    keys.add(key);
    names.add(scopedName);
    if ((profile.executable !== undefined && (!plain(profile.executable) || !profile.executable.startsWith('/')
        || resolve(profile.executable) !== profile.executable))
      || (profile.version !== undefined && !plain(profile.version, 100)))
      throw new Error('An explicit profile executable requires an absolute path; optional version text is descriptive only');
    const skills = profile.skills ?? [];
    if (!Array.isArray(skills) || skills.length > 50 || skills.some(skill => !plain(skill, 160)) || new Set(skills).size !== skills.length)
      throw new Error('Selected skills must be distinct plain names');
    const nativeConfig = validateAuditNativeConfig(profile.nativeConfig);
    const execution = validateExecution(profile.execution);
    const temporary = validateAuditTemporary(profile.temporary);
    if (execution && (nativeConfig?.model !== undefined || nativeConfig?.model_reasoning_effort !== undefined))
      throw new Error('Choose one way to specify the model and reasoning effort');
    return { name: profile.name, ...(profile.client ? { client: profile.client } : {}), ...(profile.sideId ? { sideId: profile.sideId } : {}),
      ...(execution !== undefined ? { execution } : {}), ...(profile.executable ? { executable: profile.executable } : {}),
      ...(profile.version !== undefined ? { version: profile.version } : {}), skills: [...skills],
      ...(nativeConfig !== undefined ? { nativeConfig } : {}), ...(temporary ? { temporary } : {}) };
  });
  allowed(value.limits ?? {}, ['runMs', 'experimentMs', 'outputBytes', 'maxRuns'], 'experiment limits');
  const nullableInteger = (selected, fallback, label) => selected === null ? null : integer(selected, fallback, 1, 86400000, label);
  const runMs = nullableInteger(value.limits?.runMs, 900000, 'runMs');
  const defaultExperimentMs = runMs === null ? 900000 : Math.min(86400000, runMs * (value.parallel === true ? 1 : profiles.length) + 120000);
  const limits = { runMs,
    experimentMs: nullableInteger(value.limits?.experimentMs, defaultExperimentMs, 'experimentMs'),
    outputBytes: integer(value.limits?.outputBytes, 8 * 1024 * 1024, 1024, 64 * 1024 * 1024, 'outputBytes'),
    maxRuns: integer(value.limits?.maxRuns, profiles.length, profiles.length, 8, 'maxRuns') };
  const sandbox = value.sandbox ?? 'workspace-write';
  if (!['read-only', 'workspace-write'].includes(sandbox)) throw new Error('Audit sandbox must be read-only or workspace-write');
  const approvalsReviewer = validateAuditApprovalsReviewer(value.approvalsReviewer);
  for (const key of ['networkAccess', 'parallel', 'autonomous']) {
    if (value[key] !== undefined && typeof value[key] !== 'boolean') throw new Error(`${key} must be a boolean`);
  }
  if (approvalsReviewer && value.autonomous) throw new Error('Choose an approval reviewer or autonomous execution.');
  if (value.allowIncompleteCapture !== undefined && typeof value.allowIncompleteCapture !== 'boolean') throw new Error('allowIncompleteCapture must be a boolean');
  const setup = commands(value.setup, 'setup'), checks = commands(value.checks, 'check');
  const contract = taskContract(value.taskContract);
  const captureRequirements = validateCaptureRequirements(value.captureRequirements);
  const quality = validateAuditQuality(value.quality, checks);
  let trials;
  if (value.trials !== undefined || quality !== undefined) {
    allowed(value.trials ?? {}, ['count', 'order', 'budgetMs'], 'trial schedule');
    if (!quality) throw new Error('Repeated trials require an explicit versioned quality definition');
    const count = integer(value.trials?.count, 1, 1, 20, 'trial count');
    const order = value.trials?.order ?? 'balanced';
    if (!['balanced', 'listed'].includes(order)) throw new Error('Trial order must be balanced or listed');
    trials = { count, order, budgetMs: integer(value.trials?.budgetMs,
      Math.min(86400000, count * (limits.experimentMs ?? 86400000)), count, 86400000, 'series budgetMs') };
  }
  if (value.variables !== undefined && (!trials || !Array.isArray(value.variables) || value.variables.length > 20
    || value.variables.some(item => !plain(item, 160)) || new Set(value.variables).size !== value.variables.length))
    throw new Error('Intended setup variables require a trial schedule and distinct plain labels');
  return { schemaVersion: 1, repository: value.repository, revision: value.revision, task: value.task, profiles, limits,
    setup, checks, sandbox, ...(approvalsReviewer ? { approvalsReviewer } : {}), allowIncompleteCapture: value.allowIncompleteCapture ?? false,
    ...(value.networkAccess !== undefined ? { networkAccess: value.networkAccess } : {}), ...(value.parallel ? { parallel: true } : {}),
    ...(value.autonomous ? { autonomous: true } : {}),
    ...(contract ? { taskContract: contract } : {}),
    ...(captureRequirements ? { captureRequirements } : {}),
    ...(quality ? { quality } : {}), ...(trials ? { trials, variables: value.variables ?? [] } : {}) };
}

export async function readAuditInput(path) {
  const selected = resolve(path), before = await lstat(selected);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size > 1024 * 1024 || await realpath(selected) !== selected)
    throw new Error('Experiment spec must be a bounded regular JSON file');
  const handle = await open(selected, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (stat.dev !== before.dev || stat.ino !== before.ino || stat.size !== before.size) throw new Error('Experiment specification changed');
    const bytes = Buffer.alloc(stat.size); let offset = 0;
    while (offset < bytes.length) { const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset); if (!bytesRead) break; offset += bytesRead; }
    const after = await handle.stat();
    if (offset !== stat.size || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs) throw new Error('Experiment specification changed');
    let value;
    try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
    catch { throw new Error('Experiment specification must contain valid UTF-8 JSON'); }
    return value;
  } finally { await handle.close(); }
}

export async function readAuditSpec(path) { return validateAuditSpec(await readAuditInput(path)); }
