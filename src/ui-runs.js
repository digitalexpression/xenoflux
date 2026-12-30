import { isDeepStrictEqual } from 'node:util';
// The UI's two-profile adapter over the existing durable experiment runner.
// Preview is read-only; only an explicitly submitted preview token starts work.
import { randomUUID } from 'node:crypto';
import { lstat, readdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exists, privateDirectory, readJSON, record } from './metadata.js';
import { listHomes } from './homes.js';
import { taskWithTemporaryGuidance } from './audit-temporary.js';
import { validateAuditSpec } from './audit-spec.js';
import { previewAuditExperiment, runAuditExperiment } from './audit-runner.js';
import { resolveAuditRepositoryCommit } from './audit-workspace.js';
import { resolveAuditExecutionProfile, snapshotAuditProfileSettings, compareAuditProfileSettings, auditSettingsIdentity, observeAuditProfileAccess } from './audit-profile.js';
import { readAuditRecord } from './audit-experiment-store.js';
import { showAuditRecord, recoverAuditExperiment } from './audit-experiment.js';
import { nativeLimitReached } from './audit-presentation.js';
import { summarizeRunCompletion, completionFactsText } from './audit-completion.js';
import { compareAuditRuns } from './audit-report.js';
import { resolveAuditProfile } from './audit-discovery.js';
import { buildAuditComparisonConditions } from './audit-conditions.js';
import { validateClientNativeResponse } from './native-requests.js';
import { UiError } from './ui-server.js';
import { withProfileOperation } from './desktop-instances.js';
import { inspectComparisonProjectTrust, applyComparisonProjectTrust } from './comparison-project-trust.js';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const taskSettings = snapshot => auditSettingsIdentity(snapshot, { forTaskReuse: true });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const errorText = reason => reason instanceof Error ? reason.message : String(reason);
const minutes = value => value === null ? 'No time cap' : Number.isFinite(value) ? `${Math.ceil(value / 60000)} min` : 'not recorded';
const IDENTITY_FIELDS = ['profileId', 'home', 'nativeRoot', 'environmentId', 'executable', 'executableIdentity', 'bindingRepository', 'client', 'surface', 'rootMode', 'accountQualification'];
const identity = profile => IDENTITY_FIELDS.map(key => profile[key] ?? null);
const checkedId = id => { if (!UUID.test(id ?? '')) throw new UiError(400, 'Choose a saved task run.', 'invalid-run'); return id; };

function requestFileRules(request) {
  const lines = request.fileRulesFormat === 'lines';
  if (lines && request.files !== undefined && typeof request.files !== 'string') throw new Error('Enter one file path or wildcard pattern per line.');
  const rules = typeof request.files === 'string' ? request.files.split(lines ? '\n' : /[,\n]/).map(value => value.trim()).filter(Boolean) : [];
  const editableFiles = [], editableFileGlobs = [];
  for (const rule of rules) {
    if (lines && /[*?]/.test(rule)) editableFileGlobs.push(rule);
    else editableFiles.push(rule);
  }
  return { rules, taskContract: rules.length ? { id: 'ui-task', editableFiles, ...(lines ? { editableFileGlobs } : {}) } : undefined };
}

const CRITERIA = '\n\nAcceptance criteria:\n';
/** The exact text both agents receive and the private record keeps. */
export function requestTask({ task, criteria }) {
  if (criteria !== undefined && typeof criteria !== 'string') throw new Error('Enter acceptance criteria as text.');
  if (typeof task !== 'string' || !task.trim()) throw new Error('Describe the task first.');
  return criteria?.trim() ? `${task.trimEnd()}${CRITERIA}${criteria.trim()}` : task;
}

export function commandTimeoutMs(value = 1) {
  if (!Number.isInteger(value) || value < 1 || value > 60) throw new Error('Choose a setup and check time limit from 1 to 60 whole minutes.');
  return value * 60000;
}

export function requestSpec(request) {
  if (!request || typeof request !== 'object' || Array.isArray(request)) throw new Error('Describe the task first.');
  if (request.fileRulesFormat !== undefined && request.fileRulesFormat !== 'lines') throw new Error('Enter one file path or wildcard pattern per line.');
  const advanced = request.advanced ?? {};
  if (Object.hasOwn(advanced, 'sandbox')) throw new Error('Choose permission mode on each comparison side.');
  const { execution, clients, temporary } = request;
  if (temporary !== undefined && (!temporary || typeof temporary !== 'object' || Array.isArray(temporary)
    || Object.keys(temporary).some(key => !['a', 'b'].includes(key))))
    throw new Error('Choose temporary changes for comparison sides A and B.');
  if (clients !== undefined && (!clients || typeof clients !== 'object' || Array.isArray(clients)
    || Object.entries(clients).some(([side, client]) => !['a', 'b'].includes(side) || !['codex', 'claude-code', 'copilot'].includes(client))))
    throw new Error('Choose a supported native client for each side');
  if (execution !== undefined && (!execution || typeof execution !== 'object' || Array.isArray(execution)
    || Object.keys(execution).some(key => key !== 'a' && key !== 'b')))
    throw new Error('Choose execution settings for comparison sides A and B');
  const commandList = (rows = [], timeoutMs) => {
    if (!Array.isArray(rows) || rows.length > 20) throw new Error('Choose at most twenty commands.');
    return rows.map(row => {
      if (typeof row?.command !== 'string' || !row.command.trim()) throw new Error('Each setup or verification command must contain the command you want to run.');
      return { name: row.name, argv: ['/bin/sh', '-lc', row.command], timeoutMs };
    });
  };
  const defaultExecution = advanced.reasoningEffort ? { reasoningEffort: advanced.reasoningEffort } : {};
  const runMs = advanced.timeMinutes === null ? null : (advanced.timeMinutes ?? 15) * 60000;
  const { rules, taskContract } = requestFileRules(request);
  const spec = validateAuditSpec({ schemaVersion: 1, repository: request.repository, revision: request.commit,
    task: requestTask(request), profiles: ['a', 'b'].map(sideId => ({ name: request[sideId], sideId,
      ...(temporary && Object.hasOwn(temporary, sideId) ? { temporary: temporary[sideId] } : {}),
      ...(clients?.[sideId] ? { client: clients[sideId] } : {}),
      ...(advanced.program && (!clients?.[sideId] || clients[sideId] === 'codex') ? { executable: advanced.program } : {}), execution: execution && Object.hasOwn(execution, sideId) ? execution[sideId] : defaultExecution })),
    limits: { runMs, ...(runMs === null ? { experimentMs: null } : {}), outputBytes: (advanced.outputMiB ?? 8) * 1024 * 1024, maxRuns: 2 },
    checks: commandList(request.checks, commandTimeoutMs(advanced.checkTimeoutMinutes)),
    setup: commandList(advanced.setup, commandTimeoutMs(advanced.setupTimeoutMinutes)),
    parallel: true, networkAccess: Object.hasOwn(advanced, 'networkAccess') ? advanced.networkAccess : true,
    ...(Object.hasOwn(advanced, 'approvalsReviewer') ? { approvalsReviewer: advanced.approvalsReviewer } : {}),
    ...(Object.hasOwn(advanced, 'autonomous') ? { autonomous: advanced.autonomous } : {}),
    allowIncompleteCapture: true, taskContract });
  return { spec, files: rules.join('\n') };
}

/** Rebuild the editable form from a frozen spec, so a retry needs no second copy of the inputs. */
export function requestFromSpec(spec, text = spec.task, criteriaOffset) {
  // Older receipts kept only the composed prompt.
  const at = criteriaOffset === undefined ? text.lastIndexOf(CRITERIA)
    : Number.isSafeInteger(criteriaOffset) && text.startsWith(CRITERIA, criteriaOffset) ? criteriaOffset : -1;
  const split = at < 0 ? null : { task: text.slice(0, at), criteria: text.slice(at + CRITERIA.length) };
  const { task, criteria } = split && split.task.trim() && split.criteria.trim() && requestTask(split) === text ? split : { task: text, criteria: '' };
  const command = ({ name, argv }) => {
    if (argv.length !== 3 || argv[0] !== '/bin/sh' || argv[1] !== '-lc')
      throw new UiError(422, `The saved command “${name}” cannot be edited here. Its original record is unchanged.`, 'task-inputs-unsupported');
    return { name, command: argv[2] };
  };
  const commandMinutes = commands => Math.max(1, ...commands.map(({ timeoutMs }) => Math.ceil(timeoutMs / 60000)));
  const [a, b] = ['a', 'b'].map((side, index) => spec.profiles.find(profile => profile.sideId === side) ?? spec.profiles[index]);
  const named = profile => profile.client && profile.client !== 'codex' ? profile.client : null;
  const clients = { ...(named(a) ? { a: a.client } : {}), ...(named(b) ? { b: b.client } : {}) };
  const temporary = { ...(a.temporary ? { a: a.temporary } : {}), ...(b.temporary ? { b: b.temporary } : {}) };
  const { editableFiles = [], editableFileGlobs } = spec.taskContract ?? {};
  return { task, criteria, files: [...editableFiles, ...(editableFileGlobs ?? [])].join('\n'),
    // Rules saved without wildcard support keep their literal meaning.
    ...(!spec.taskContract || editableFileGlobs ? { fileRulesFormat: 'lines' } : {}),
    a: a.name, b: b.name, ...(Object.keys(clients).length ? { clients } : {}),
    execution: { a: { ...a.execution }, b: { ...b.execution } }, ...(Object.keys(temporary).length ? { temporary } : {}),
    repository: spec.repository, commit: spec.revision, checks: spec.checks.map(command),
    advanced: { timeMinutes: spec.limits.runMs === null ? null : spec.limits.runMs / 60000, outputMiB: spec.limits.outputBytes / 1024 / 1024,
      program: a.executable ?? b.executable ?? '', setup: spec.setup.map(command),
      setupTimeoutMinutes: commandMinutes(spec.setup), checkTimeoutMinutes: commandMinutes(spec.checks),
      networkAccess: spec.networkAccess ?? false, autonomous: spec.autonomous === true,
      ...(spec.approvalsReviewer ? { approvalsReviewer: spec.approvalsReviewer } : {}) } };
}

const temporaryNote = temporary => temporary && ['This run only:',
  ...(temporary.workflow ? [`${temporary.workflow} workflow guidance.`] : []),
  ...(temporary.outputMode ? [`${temporary.outputMode} command output.`] : []),
  ...(temporary.instructions ? ['Extra instructions included.'] : [])].join(' ');

const defaultLabel = profile => ({ 'claude-code': 'Claude Code Default', copilot: 'Copilot CLI Default' }[profile.client] ?? 'Codex Default');
const profileLabel = (profile, profiles) => profile.profileName === 'Default'
  && profiles.some(side => side.client && side.client !== 'codex') ? defaultLabel(profile) : profile.profileName;

export function createUiRuns({ store, defaultUserHome, context = {}, admission }) {
  const root = join(store.directory, 'ui-runs');
  const previews = new Map(), starts = new Map(), active = new Map(), finished = new Map(), recoveryPlans = new Map();
  let closing = false;
  const baseContext = { ...context,
    resolveProfile: (selectedStore, selection, options = {}) => (context.resolveProfile ?? resolveAuditExecutionProfile)(selectedStore, selection, { defaultUserHome, terminalEnvironment: context.terminalEnvironment ?? process.env, profileResolvers: context.profileResolvers, ...options }) };
  // Recovery checks the saved home/lease identity; it never prepares execution.
  const recoveryContext = { ...context, resolveProfile: (selectedStore, selection) =>
    (context.recoverProfile ?? resolveAuditProfile)(selectedStore, selection, { defaultUserHome }) };
  const snapshot = context.snapshotSettings ?? snapshotAuditProfileSettings;
  const compareSettings = context.compareSettings ?? compareAuditProfileSettings;
  const observeAccess = context.observeAccess ?? observeAuditProfileAccess;
  const setupFile = id => join(root, `${id}.setup.json`);
  const boundedSet = (map, key, value) => { map.set(key, value); while (map.size > 30) map.delete(map.keys().next().value); };

  async function receipt(id) {
    checkedId(id);
    try {
      await privateDirectory(root);
      const value = await readJSON(join(root, `${id}.json`));
      if (value?.id !== id || !Array.isArray(value.profiles) || value.profiles.length !== 2
        || (value.sideIds !== undefined && !same(value.sideIds, ['a', 'b']))
        || (value.approvalsReviewer !== undefined && !['user', 'auto_review'].includes(value.approvalsReviewer))
        || value.profiles.some(name => typeof name !== 'string' || !name.trim()) || !Number.isFinite(Date.parse(value.createdAt))) throw new Error('Invalid UI run receipt');
      return value;
    }
    catch { throw new UiError(404, 'This task run was not found. Its existing records have not been changed.', 'run-missing'); }
  }
  async function receiptList() {
    try {
      await privateDirectory(root);
      const files = (await readdir(root)).filter(name => UUID.test(name.replace(/\.json$/, '')) && name.endsWith('.json'));
      const rows = await Promise.all(files.map(name => receipt(name.slice(0, -5)).catch(() => null)));
      return rows.filter(Boolean).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
  }
  async function inspect(spec) {
    for (const selection of spec.profiles)
      await context.validateSelection?.({ profile: selection.name, ...(selection.client ? { client: selection.client } : {}), workspace: spec.repository, executable: selection.executable }, selection.execution);
    const profiles = [], snapshots = [], resolved = [];
    const preview = await previewAuditExperiment(store, spec, { ...baseContext,
      resolveProfile: async (selectedStore, selection, options) => {
        const value = await baseContext.resolveProfile(selectedStore, selection, { ...options, allowUntrustedRepository: true });
        profiles.push(identity(value)); resolved.push(value); return value;
      },
      snapshotSettings: async profile => { const value = await snapshot(profile); snapshots.push(value); return value; } });
    const trust = [];
    if (preview.status === 'ready') {
      const repository = preview.baseline.repository;
      const unique = new Map(resolved.map(profile => [profile.reservationRoot, profile]));
      for (const profile of unique.values()) {
        try {
          const plan = await inspectComparisonProjectTrust(profile, repository);
          if (plan.status === 'denied') throw new Error('The native client explicitly marks this project untrusted. Change that decision in the native client to continue.');
          trust.push({ profile, plan });
        } catch (error) {
          preview.status = 'blocked';
          preview.failures.push({ profile: profile.profileName, code: 'project-trust-unavailable', message: errorText(error) });
        }
      }
    }
    return { preview, profiles, snapshots, resolved, trust };
  }

  /** Read-only setup identity, used later to show that a profile changed. Starts no client. */
  async function setupState(repository, selections) {
    return Promise.all(selections.map(async ({ sideId, ...selection }) => {
      try {
        const profile = await baseContext.resolveProfile(store, selection, { repository, allowUntrustedRepository: true, probe: async () => null });
        return { sideId, profileId: profile.profileId, settings: taskSettings(await snapshot(profile)) };
      } catch { return { sideId, profileId: null, settings: null }; }
    }));
  }
  async function saveSetupState(id, { spec, origin, criteriaOffset }, { resolved, snapshots, trust, preview }) {
    const trusted = new Set(trust.filter(({ plan }) => plan.status === 'needs-trust').map(({ profile }) => profile.reservationRoot));
    const profiles = await Promise.all(resolved.map(async (profile, index) => ({ sideId: spec.profiles[index].sideId, profileId: profile.profileId,
      // Start may have just added project trust; that is not later drift.
      settings: taskSettings(trusted.has(profile.reservationRoot) ? await snapshot(profile) : snapshots[index]) })));
    await record(setupFile(id), { schemaVersion: 1, profiles, criteriaOffset });
    if (origin?.task && trusted.size) await context.refreshTaskTrust?.(origin.task, preview.baseline.repository,
      profiles.flatMap((row, index) => trusted.has(resolved[index].reservationRoot)
        ? [{ ...row, before: taskSettings(snapshots[index]) }] : []));
  }

  /** An unavailable saved task cannot invalidate inputs already restored into the form. */
  async function requestOrigin({ run: runId, task } = {}) {
    if (runId !== undefined) await receipt(runId);
    if (task !== undefined) {
      if (typeof task?.id !== 'string' || !UUID.test(task.id) || !Number.isSafeInteger(task.revision) || task.revision < 1)
        throw new UiError(400, 'Choose a saved task.', 'invalid-task');
      try {
        const saved = await context.readTask?.(task.id);
        if (!saved || saved.revision < task.revision) task = undefined;
      } catch (error) {
        if (!['task-read-failed', 'task-missing'].includes(error.code)) throw error;
        task = undefined;
      }
    }
    return runId || task ? { ...(runId ? { run: runId } : {}), ...(task ? { task: { id: task.id, revision: task.revision } } : {}) } : undefined;
  }

  async function applyTrust({ preview, trust }, signal) {
    const pending = trust.filter(({ plan }) => plan.status === 'needs-trust');
    if (!pending.length) return;
    const repository = preview.baseline.repository;
    const saved = [];
    await withProfileOperation(store, pending[0].profile.profileId, { ...context.lockOptions, waitMs: 5000, recovery: true }, async () => {
      // Hold the admission gate and validate all targets before changing any file.
      for (const { profile } of pending) {
        signal.throwIfAborted();
        const access = await observeAccess(profile, { store });
        if (access.status !== 'ready' || access.clients?.length || access.sourceReservation
          || await exists(join(profile.reservationRoot, '.run-lock')))
          throw new Error(`Finish active work in ${profile.profileName} before saving project trust. No task started.`);
      }
      try {
        for (const { profile, plan } of pending) {
          signal.throwIfAborted();
          await applyComparisonProjectTrust(profile, repository, plan);
          saved.push(profile.profileName);
        }
      } catch (error) {
        if (!saved.length) throw error;
        throw new Error(`${errorText(error)} Saved project trust for ${saved.join(', ')} before the run stopped.`);
      }
    });
  }

  function previewChanges(reviewed, fresh) {
    const changes = [];
    const trustStatus = ({ trust }) => trust.map(({ profile, plan }) => [profile.profileId, plan.status,
      plan.status === 'needs-trust' ? plan.fingerprint : null]);
    if (!same(trustStatus(reviewed), trustStatus(fresh))) changes.push({ reason: 'project-trust-changed' });
    if (fresh.preview.status !== 'ready') changes.push({ reason: 'readiness-changed', status: fresh.preview.status,
      failures: fresh.preview.failures.map(({ code, scope, profile }) => ({ code, scope, ...(profile ? { profile } : {}) })),
      profiles: fresh.preview.profiles.map((profile, index) => ({ side: reviewed.spec.profiles[index].sideId,
        profile: profile.profileName, checks: (profile.checks ?? [])
          .filter(check => ['profile-access', 'settings-snapshot'].includes(check.name) && check.status !== 'ready')
          .map(({ name, status, reason }) => ({ name, status, ...(reason ? { reason } : {}) })) }))
        .filter(profile => profile.checks.length) });
    if (!same(fresh.preview.baseline, reviewed.preview.baseline)) changes.push({ reason: 'baseline-changed',
      fields: [...new Set([...Object.keys(reviewed.preview.baseline ?? {}), ...Object.keys(fresh.preview.baseline ?? {})])]
        .filter(key => !same(reviewed.preview.baseline?.[key], fresh.preview.baseline?.[key])) });
    if (fresh.preview.limits?.approvalsReviewer !== reviewed.preview.limits?.approvalsReviewer)
      changes.push({ reason: 'approval-reviewer-changed', fields: ['approvalsReviewer'] });
    if (!same(fresh.profiles, reviewed.profiles)) {
      if (fresh.profiles.length !== reviewed.profiles.length) changes.push({ reason: 'profile-identity-changed', fields: ['resolved-profile-count'] });
      else for (const [index, before] of reviewed.profiles.entries()) {
        const fields = IDENTITY_FIELDS.filter((_, field) => !same(before[field], fresh.profiles[index]?.[field]));
        if (fields.length) changes.push({ reason: 'profile-identity-changed', side: reviewed.spec.profiles[index].sideId,
          profile: reviewed.spec.profiles[index].name, fields });
      }
    }
    for (const [index, before] of reviewed.snapshots.entries()) {
      const compared = compareSettings(before, fresh.snapshots[index]);
      if (compared.status !== 'unchanged') changes.push({
        reason: compared.status === 'changed' ? 'profile-settings-changed' : 'profile-settings-unavailable',
        side: reviewed.spec.profiles[index].sideId, profile: reviewed.spec.profiles[index].name,
        changedPaths: compared.changedPaths ?? [] });
    }
    return changes;
  }

  async function runOptions() {
    const homes = await listHomes(store), data = await store.read();
    const paths = [...new Set(data.profiles.flatMap(profile => profile.repositories.map(repo => repo.path)))];
    const repositories = await Promise.all(paths.map(async path => {
      try { const repo = await resolveAuditRepositoryCommit(path, 'HEAD'); return { path, commit: repo.commit }; }
      catch { return { path, commit: 'HEAD' }; }
    }));
    const profiles = homes.map(home => ({ name: home.name, surface: 'cli', rootMode: 'explicit', executionLocation: 'local', ready: home.state === 'ready',
      readiness: home.state === 'ready' ? 'Profile available; sign-in and access are checked before Start.' : home.reason ?? 'Set up this profile in Profiles first.' })),
      defaults = { timeMinutes: 15, access: 'its workspace copy with network access', outputCap: '8 MiB', outputMiB: 8, program: '' };
    const otherClients = await context.nativeExecutionOptions?.() ?? [];
    if (await lstat(join(defaultUserHome, '.codex')).then(info => info.isDirectory(), () => false)) profiles.push({ name: 'Default', surface: 'cli', rootMode: 'explicit', executionLocation: 'local', ...(otherClients.length ? { label: 'Codex Default' } : {}), ready: false,
      readiness: 'Choose the Codex program in Advanced settings to preview Default. Its saved setup is not changed.' });
    profiles.push(...otherClients);
    const profileKey = ({ name, client = 'codex' }) => JSON.stringify([client, name]);
    const bindings = new Map(data.profiles.map(profile => [profileKey(profile), profile]));
    return { profiles: profiles.map(profile => {
      const saved = bindings.get(profileKey(profile));
      return saved ? { ...profile, boundRepositories: saved.repositories.map(repo => repo.path),
        ...(saved.comparisonDefaults ? { comparisonDefaults: saved.comparisonDefaults } : {}) } : profile;
    }), repositories, defaults, simulated: false };
  }

  async function runPreview(request) {
    let prepared;
    try { prepared = requestSpec(request); }
    catch (error) { throw new UiError(400, errorText(error), 'invalid-run'); }
    const { spec, files } = prepared;
    const origin = await requestOrigin(request.origin ?? {});
    const reviewed = await inspect(spec), { preview } = reviewed;
    const ready = preview.status === 'ready', token = ready ? randomUUID() : null;
    if (ready) boundedSet(previews, token, { ...reviewed, spec, origin, at: Date.now(),
      criteriaOffset: request.criteria?.trim() ? request.task.trimEnd().length : null });
    const mixed = new Set(preview.profiles.map(profile => profile.client)).size > 1;
    const profileText = profile => `${profile.executable ?? 'Native CLI unavailable'} · ${profile.version ?? 'version not known'} · ${profile.status}${profile.busy ? ' · existing clients stay open' : ''}`;
    return { ready, previewToken: token, blocked: ready ? null : { title: 'This task cannot start yet',
      reason: preview.failures.map(failure => `${failure.profile ? `${failure.profile}: ` : ''}${failure.message}`).join(' ') },
      projectTrust: reviewed.trust.filter(({ plan }) => plan.status === 'needs-trust').map(({ profile }) => ({
        profile: profile.profileName, client: profile.client, paths: [preview.baseline.repository],
      })),
      summary: `2 parallel model runs · ${minutes(spec.limits.experimentMs)}`, limit: minutes(spec.limits.experimentMs),
      task: spec.task, files,
      guidance: Object.fromEntries(spec.profiles.flatMap(({ temporary, sideId }) => {
        const extra = taskWithTemporaryGuidance('', temporary);
        return extra ? [[sideId, extra]] : [];
      })),
      ...(spec.approvalsReviewer ? { approvalsReviewer: spec.approvalsReviewer } : {}),
      runs: preview.profiles.map((profile, index) => ({ side: index ? 'b' : 'a', profile: profileLabel(profile, preview.profiles), text: `${profileText(profile)} · Model: ${spec.profiles[index].execution.model ?? 'profile default'} · Effort: ${spec.profiles[index].execution.reasoningEffort ?? 'profile default'} · Permissions: ${spec.profiles[index].execution.permissionMode ?? ((profile.client ?? 'codex') === 'codex' ? spec.sandbox : 'profile default')} · ${[profile.client, profile.surface, profile.rootMode, profile.executionLocation].filter(Boolean).join(' / ')}`,
        ...(spec.profiles[index].temporary ? { note: temporaryNote(spec.profiles[index].temporary) } : {}) })),
      where: [preview.baseline?.repository ?? spec.repository, `Pinned commit: ${preview.baseline?.commit ?? 'not available'}`,
        'Each profile starts in a separate checkout of this commit. Uncommitted edits and untracked or ignored files are excluded.',
        'Workspace preparation preserves the source checkout. Task, setup and check commands can have effects outside their copy.'],
      checks: spec.checks.map(check => `${check.name}: ${check.argv[2]} (up to ${minutes(check.timeoutMs)})`),
      limits: [`${minutes(spec.limits.runMs)} per profile; ${minutes(spec.limits.experimentMs)} overall.`,
        `Output per program: ${spec.limits.outputBytes / 1024 / 1024} MiB.`,
        spec.autonomous ? 'Both clients run without approval prompts under their native permission rules. If an action still needs a person, Xenoflux keeps the partial work and never retries or widens permissions.' : spec.approvalsReviewer === 'user'
          ? 'Each client asks you to approve actions that need permission.' : spec.approvalsReviewer === 'auto_review'
            ? 'Both clients use native automatic review. Requests that need your decision appear in progress.' : 'Each client uses the selected profile’s approval policy.',
        ...preview.profiles.map((profile, index) => {
          const side = index ? 'Right' : 'Left';
          const network = spec.networkAccess ? 'enabled' : 'disabled';
          if (profile.client === 'claude-code') return `${side} Claude Code uses the profile’s network and tool rules.`;
          if (profile.client === 'copilot') return `${side} Copilot CLI requests ${network === 'enabled' ? 'outbound network access' : 'an outbound network block'} in its sandbox. Native restrictions apply.`;
          return `${side} Codex uses ${spec.profiles[index].execution.permissionMode ?? spec.sandbox} with network access ${network}.`;
        }),
        ...(spec.profiles.some(side => side.temporary?.outputMode) ? [
          'Command output mode sets XFX_OUTPUT_MODE only for the Codex agent shell. It requires a compatible project wrapper. Commands that bypass the wrapper can still produce full output. Setup and verification commands are unchanged.',
        ] : []),
        ...(mixed ? ['These sides use different native permission rules.'] : []),
        ...(!spec.approvalsReviewer && !spec.autonomous && preview.profiles.some((profile, index) => profile.client && profile.client !== 'codex' && !spec.profiles[index].execution.permissionMode)
          ? ['Inherited permissions can allow native actions without asking. The profile’s effective permission mode is unknown before launch.'] : []),
        ...(spec.profiles.some(profile => profile.execution.model === 'auto') ? ['Copilot Auto can select a different model per turn. This pair may not be reproducible.'] : []),
        ...spec.setup.map(command => `Setup before each task: ${command.name}: ${command.argv[2]} (up to ${minutes(command.timeoutMs)}; ordinary program outside the model sandbox).`),
        ...((spec.setup.length || spec.checks.length) && spec.limits.runMs !== null
          ? ['A setup or check command stops at its own limit or when its side’s time runs out, whichever comes first.'] : []),
        'Native skill-use capture is best effort. No automatic scoring is run.'],
      willDo: ['Start exactly two real model tasks using the selected profiles’ sign-ins.', 'Run only the setup and verification commands listed here.', 'Retain the evidence and open the shared comparison report.'],
      never: ['Never silently swap or sign in a profile.', 'Never quit existing Codex or Terminal clients.', 'Never automatically restart interrupted model tasks.'],
      cliCommand: 'xfx audit run --spec PATH_TO_REVIEWED_SPEC.json', simulated: false };
  }

  async function launch(token) {
    checkedId(token);
    try { await receipt(token); return { id: token }; } catch (error) { if (error.code !== 'run-missing') throw error; }
    const reviewed = previews.get(token);
    if (!reviewed || Date.now() - reviewed.at > 20 * 60000) throw new UiError(409, 'This preview expired. Refresh the preview before starting.', 'preview-stale');
    if (closing) throw new UiError(409, 'Xenoflux is stopping. Start it again before reviewing a new task.', 'stopping');
    let admitted = false, launched = false;
    try {
      if (admission) { await admission.acquire(token); admitted = true; }
      const fresh = await inspect(reviewed.spec);
      const changes = previewChanges(reviewed, fresh);
      if (changes.length) throw new UiError(409, 'The commit, profile setup or access changed after review. Nothing started; refresh the preview.',
        'preview-stale', { changes });
      if (closing) throw new UiError(409, 'Xenoflux stopped while checking the preview. No task started.', 'stopping');
      await privateDirectory(store.directory, true); await privateDirectory(root, true);
      const entry = { id: token, createdAt: new Date().toISOString(), profiles: reviewed.preview.profiles.map(profile => profileLabel(profile, reviewed.preview.profiles)), sideIds: reviewed.spec.profiles.map(profile => profile.sideId),
        ...(reviewed.spec.approvalsReviewer ? { approvalsReviewer: reviewed.spec.approvalsReviewer } : {}),
        ...(reviewed.origin ? { origin: reviewed.origin } : {}) };
      try { await writeFile(join(root, `${token}.json`), JSON.stringify(entry) + '\n', { flag: 'wx', mode: 0o600 }); }
      catch (error) { if (error.code === 'EEXIST') return { id: token }; throw error; }
      if (closing) {
        // This attempt exclusively created the receipt, but has not created an audit.
        await unlink(join(root, `${token}.json`));
        throw new UiError(409, 'Xenoflux stopped before the experiment started. No task started.', 'stopping');
      }
      const controller = new AbortController();
      const clientBySide = new Map(reviewed.spec.profiles.map((side, index) => [side.sideId, reviewed.preview.profiles[index].client ?? 'codex']));
      const work = { ...entry, task: reviewed.spec.task, spec: reviewed.spec, controller, done: false, pendingRequests: new Map() };
      active.set(token, work);
      launched = true;
      work.promise = applyTrust(fresh, controller.signal)
        // Drift detection is optional evidence; failing to save it cannot stop the run.
        .then(() => saveSetupState(token, reviewed, fresh).catch(() => {}))
        .then(() => runAuditExperiment(store, { ...reviewed.spec, revision: reviewed.preview.baseline.commit },
        { ...baseContext, experimentId: token, signal: controller.signal,
          onNativeRequest: (legId, side, request, { signal, item }) => {
            if (signal.aborted || controller.signal.aborted) throw new Error('Comparison stopped');
            const requestId = randomUUID();
            return new Promise((resolve, reject) => {
              const abort = () => { work.pendingRequests.delete(requestId); reject(new Error('Comparison leg stopped')); };
              signal.addEventListener('abort', abort, { once: true });
              work.pendingRequests.set(requestId, { legId, side, requestId, client: clientBySide.get(side),
                request: structuredClone(request), item: structuredClone(item), sourceRequest: request, sourceItem: item,
                signal, resolve: value => { signal.removeEventListener('abort', abort); resolve(value); } });
            });
          } }))
        .then(async result => {
          work.result = result;
          if (result.kind === 'audit-experiment-preview') {
            work.error = result.failures.map(failure => failure.message).join(' ') || 'Native preflight could not complete.';
            await record(join(root, `${token}.json`), { ...entry, startFailure: work.error }).catch(() => {});
          }
        }, async error => {
          work.error = errorText(error);
          await record(join(root, `${token}.json`), { ...entry, startFailure: work.error }).catch(() => {});
        })
        .finally(() => { work.done = true; active.delete(token); boundedSet(finished, token, work); admission?.release(token); });
      return { id: token };
    } finally {
      if (admitted && !launched) admission.release(token);
    }
  }
  async function startRun({ previewToken } = {}) {
    if (starts.has(previewToken)) return starts.get(previewToken);
    const promise = launch(previewToken);
    boundedSet(starts, previewToken, promise);
    try { return await promise; }
    catch (error) { starts.delete(previewToken); throw error; }
  }

  async function load(id) {
    const work = active.get(id) ?? finished.get(id);
    let saved;
    try { saved = await receipt(id); }
    catch (error) {
      if (!work) throw error;
      saved = work;
    }
    let current = null;
    try { current = await readAuditRecord(store, id); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    return { saved, current, work };
  }
  /** The frozen inputs of one attempt. Reads its record and changes nothing. */
  async function runInputs(id) {
    const { saved, current } = await load(checkedId(id));
    if (!current) throw new UiError(404, 'This attempt stopped before its inputs were saved. Describe the task again.', 'task-inputs-missing');
    const { spec, task, profiles, baseline, createdAt } = current.record;
    const setup = await readJSON(setupFile(id)).catch(() => null);
    return { request: requestFromSpec(spec, task, setup?.criteriaOffset), title: task.trim().split('\n', 1)[0].slice(0, 200), savedAt: createdAt,
      sourceHead: baseline?.repository?.sourceHead ?? null, origin: { run: saved.id },
      setup: ['a', 'b'].map((sideId, index) => ({ sideId, profileId: profiles[index]?.profileId ?? null,
        settings: setup?.profiles?.[index]?.settings ?? null })) };
  }
  /** Reports copied out of the app keep their run IDs; use them to find the local attempt. */
  async function runForSides(ids) {
    try {
      const [left, right] = await Promise.all(ids.map(id => readAuditRecord(store, id)));
      const id = left.record.experimentId;
      if (!id || id !== right.record.experimentId || ids[0] === ids[1]) return null;
      const { state } = await readAuditRecord(store, id);
      if (!same(state.runs.map(run => run.id), ids)) return null;
      await receipt(id);
      return id;
    } catch { return null; }
  }
  async function run({ id }) {
    const { saved, current, work } = await load(id);
    const live = work && !work.done;
    const state = current?.state, report = current?.report ?? work?.result;
    const spec = current?.record.spec ?? work?.spec;
    const runRecords = await Promise.all((state?.runs ?? []).map(reference => readAuditRecord(store, reference.id)));
    const completion = (report?.runs ?? []).map(run => summarizeRunCompletion(run, { selectedChecks: spec?.checks }));
    const checksFailed = completion.some(item => item.checks.includes('failed'));
    const tasksCompleted = completion.length === saved.profiles.length && completion.every(item => item.mainTurn === 'completed')
      && !report.runs.some(run => (run.task?.status ?? run.outcome?.task?.status) === 'failed');
    const delegationUnconfirmed = completion.some(item => item.delegatedWork.state === 'unconfirmed');
    let status = live ? 'running' : !current ? 'failed' : !current.finalized ? 'interrupted'
      : report.status === 'timeout' ? 'time-limit' : report.status === 'cancelled' ? saved.stoppedAt ? 'interrupted' : 'cancelled'
        : report.status === 'interrupted' ? 'interrupted' : report.status === 'complete' ? delegationUnconfirmed ? 'finished-partial' : 'finished'
          : checksFailed ? 'check-failed' : report.status === 'partial' && tasksCompleted && !report.failures?.length ? 'finished-partial' : 'failed';
    let recovery = null;
    if (!live && current && !current.finalized) {
      const plan = await recoverAuditExperiment(store, id, { ...recoveryContext, apply: false });
      if (plan.status === 'blocked') status = 'cannot-tidy';
      else {
        const fingerprint = JSON.stringify(plan.actions);
        const previous = recoveryPlans.get(id);
        const previewToken = previous?.fingerprint === fingerprint ? previous.previewToken : randomUUID();
        boundedSet(recoveryPlans, id, { fingerprint, previewToken });
        recovery = { previewToken, facts: plan.actions.map(action => `Run ${action.runId}: ${action.status}${action.releasesOwnedReservation ? '; release its owned reservation' : ''}${action.reason ? `; ${action.reason}` : ''}. No task will resume.`) };
      }
    }
    const partialText = delegationUnconfirmed ? 'Main turns completed · delegated work unconfirmed' : 'Tasks completed · evidence partial';
    const stateText = { running: 'Running', finished: 'Finished', 'finished-partial': partialText, 'check-failed': 'A check failed', cancelled: 'Cancelled', 'time-limit': 'Time limit reached', interrupted: 'Interrupted', 'cannot-tidy': 'Cannot tidy up yet', failed: 'Could not finish' }[status];
    const started = Date.parse(current?.record.createdAt ?? saved.createdAt), ended = Date.parse(report?.execution?.completedAt ?? '') || Date.now();
    const elapsedMs = Math.max(0, ended - started), limit = spec?.limits.experimentMs;
    const columns = saved.profiles.map((profile, index) => {
      const record = runRecords.find(item => (saved.sideIds ? item.record.profile.sideId === saved.sideIds[index] : item.record.profile.profileName === profile));
      const phase = record?.state.phase ?? 'waiting';
      const outcome = record?.report ?? report?.runs?.find(item => item.id === record?.id) ?? {};
      const task = outcome.outcome?.task ?? record?.state.outcome?.task;
      const nativeStatus = task?.nativeTurnStatus ?? outcome.outcome?.nativeTurnStatus
        ?? record?.captureCheckpoint?.run?.outcome?.nativeTurnStatus;
      const setup = outcome.setup ?? [], checks = outcome.outcome?.checks ?? outcome.checks ?? record?.state.outcome?.checks ?? [];
      const observed = record?.captureCheckpoint;
      const facts = summarizeRunCompletion({
        ...observed?.run, ...outcome,
        status: phase === 'not-started' ? 'not-started' : outcome.status,
        outcome: { ...(outcome.outcome ?? record?.state.outcome), nativeTurnStatus: nativeStatus },
        capture: outcome.capture ?? observed?.capture,
        taskEnd: outcome.taskEnd ?? record?.state.taskEnd,
      }, { selectedChecks: spec?.checks });
      const captureErrors = [
        ...(Array.isArray(outcome.capture?.errors) ? outcome.capture.errors : []),
        ...(Array.isArray(record?.captureCheckpoint?.capture?.errors) ? record.captureCheckpoint.capture.errors : []),
      ];
      const hasNativeActivity = (outcome.turns?.length ?? record?.captureCheckpoint?.run?.turns?.length ?? 0) > 0
        || ['completed', 'failed'].includes(nativeStatus) || checks.length > 0;
      const startupSandboxUnavailable = !hasNativeActivity && captureErrors.some(error => error?.code === 'startup-command-sandbox-unavailable');
      const reviewerUnavailable = !hasNativeActivity && captureErrors.some(error => error?.code === 'requested-approval-reviewer-unconfirmed');
      const settingsUnavailable = !hasNativeActivity && captureErrors.some(error => ['requested-execution-unconfirmed', 'requested-permission-unconfirmed'].includes(error?.code));
      const preflightUnavailable = startupSandboxUnavailable || reviewerUnavailable || settingsUnavailable;
      const limitReached = nativeLimitReached(outcome) || nativeLimitReached(record?.captureCheckpoint?.run);
      const started = phase !== 'not-started' && Boolean(outcome.sourceWorkspace?.directory || record?.state.workspace?.finalFingerprint
        || (['setup', 'task', 'capture', 'checks', 'complete'].includes(phase) && record?.state.workspace?.directory));
      // Process elapsed time is not evidence that a native model turn began or completed.
      const taskCompleted = facts.mainTurn === 'completed';
      const neverStarted = !record || phase === 'not-started';
      const checksSkipped = preflightUnavailable || (facts.checks.length > 0 && facts.checks.every(check => check === 'skipped'));
      const phaseAt = /workspace/.test(phase) ? 0 : phase === 'setup' ? 1 : ['task', 'capture'].includes(phase) ? 2
        : phase === 'checks' ? 3 : phase === 'complete' ? 4 : -1;
      const phaseState = (position, done) => done ? 'done' : live && phaseAt === position ? 'active'
        : record?.finalized ? phase === 'not-started' ? 'skipped' : 'waiting' : 'waiting';
      const steps = [
        { text: 'Prepared copy', state: phaseState(0, started) },
        { text: spec?.setup?.length ? 'Setup commands' : 'No setup commands selected', state: !spec?.setup?.length ? 'skipped'
          : setup.some(item => item.status === 'failed') ? 'failed' : phaseState(1, phaseAt > 1 || (setup.length === spec.setup.length && setup.every(item => item.status === 'passed'))) },
        { text: neverStarted ? 'Model task not started' : preflightUnavailable ? 'Model task did not start' : !live && !taskCompleted ? 'Model task stopped; completion not recorded' : 'Model task',
          state: neverStarted ? 'skipped' : preflightUnavailable || limitReached || nativeStatus === 'failed' ? 'failed' : phaseState(2, taskCompleted) },
        { text: !spec?.checks?.length ? 'No verification checks selected' : checksSkipped ? 'Verification checks skipped' : 'Verification checks', state: checksSkipped || !spec?.checks?.length ? 'skipped'
          : checks.some(item => item.status === 'failed') ? 'failed' : phaseState(3, checks.length === spec.checks.length && checks.every(item => item.status === 'passed')) },
        { text: 'Evidence saved', state: record?.finalized ? 'done' : phaseState(4, false) },
      ];
      const side = index ? 'b' : 'a';
      const waitingForUser = live && [...work.pendingRequests.values()].some(request => request.side === side);
      return { side, profile, state: waitingForUser ? 'Waiting for your response' : record?.state.status ?? 'Not started',
        ...((!live || record?.finalized) && !neverStarted ? { completion: completionFactsText(facts) } : {}),
        failure: limitReached ? 'The native client reported a usage or rate limit.' : startupSandboxUnavailable ? 'The native command sandbox could not be verified, so the model task did not start.'
          : reviewerUnavailable ? 'The native client did not confirm the requested approval mode, so the model task did not start.'
          : settingsUnavailable ? 'The native client did not confirm the requested settings. The model turn did not start.'
            : captureErrors.some(error => error?.code === 'native-request-failed') ? 'The native approval or input request could not be handled.' : null,
        steps };
    });
    const counts = runRecords.reduce((total, record) => total + (record.captureCheckpoint?.run?.events?.length ?? record.report?.events?.length ?? 0), 0);
    return { id, task: current?.record.task ?? work?.task ?? 'Task comparison',
      meta: `${saved.profiles.join(spec?.parallel ? ' and ' : ' then ')} · commit ${current?.record.baseline?.repository?.commit ?? work?.result?.baseline?.commit ?? 'recorded in the reviewed preview'} · ${id}`,
      state: status, stateText, headline: live ? work.controller.signal.aborted ? 'Cancelling the owned run and preserving its evidence…' : 'Reading the recorded progress of the two profiles'
        : work?.error ?? saved.startFailure ?? (status === 'cannot-tidy' ? 'A coordinator or owned process is still running or uncertain. Existing resources are preserved.' : stateText),
      elapsed: `${Math.floor(elapsedMs / 1000)} s elapsed · overall limit ${minutes(limit)}`, timeUsed: Number.isFinite(limit) && limit > 0 ? Math.min(1, elapsedMs / limit) : null, columns,
      sofar: `${counts} recorded events retained so far. Messages and command output are not shown here.${status === 'finished-partial' ? ' Some evidence could not be captured; see the report’s limits.' : ''}`,
      pendingRequests: live ? [...work.pendingRequests.values()].map(({ legId, side, requestId, request, item }) =>
        ({ legId, side, requestId, method: request.method, params: request.params, item })) : [],
      reportHref: !live && current && (current.finalized || runRecords.length) ? `/reports/e.${id}` : null, recovery,
      retryHref: !live && current ? `/runs/new?from=e.${id}` : null,
      ...(saved.origin?.run ? { startedFromHref: `/runs/${saved.origin.run}` } : {}), simulated: false };
  }
  async function respondRun({ id, requestId, response }) {
    checkedId(id);
    const work = active.get(id), request = work?.pendingRequests.get(requestId);
    if (!request || request.signal.aborted || work.controller.signal.aborted)
      throw new UiError(409, 'This comparison request is no longer waiting for an answer.', 'stale-run-request');
    if ([...work.pendingRequests.values()].find(pending => pending.legId === request.legId) !== request)
      throw new UiError(409, 'Answer the earlier native request on this side first.', 'run-request-queued');
    if (!isDeepStrictEqual(request.request, request.sourceRequest) || !isDeepStrictEqual(request.item, request.sourceItem))
      throw new UiError(409, 'The native request action changed.', 'stale-run-request');
    try { validateClientNativeResponse(request.client, request.request, response); }
    catch (error) { throw new UiError(400, errorText(error), 'invalid-run-request'); }
    work.pendingRequests.delete(requestId);
    request.resolve(response);
    return run({ id });
  }
  async function cancelRun({ id }) {
    checkedId(id);
    const work = active.get(id);
    if (!work || work.done) return run({ id });
    work.controller.abort('user-cancelled');
    await work.promise;
    return run({ id });
  }
  async function recoverRun({ id, previewToken }) {
    await receipt(id);
    const plan = recoveryPlans.get(id);
    if (!plan || previewToken !== plan.previewToken) throw new UiError(409, 'Read the recovery preview again before tidying up.', 'preview-stale');
    if (active.get(id) && !active.get(id).done) throw new UiError(409, 'This run is still active. Cancel it first.', 'run-active');
    const fresh = await recoverAuditExperiment(store, id, { ...recoveryContext, apply: false });
    if (fresh.status === 'blocked' || JSON.stringify(fresh.actions) !== plan.fingerprint) throw new UiError(409, 'The recovery conditions changed. Check the run again; nothing was changed.', 'preview-stale');
    await recoverAuditExperiment(store, id, { ...recoveryContext, apply: true });
    recoveryPlans.delete(id);
    return run({ id });
  }
  async function comparison(id) {
    const { current, saved } = await load(id);
    if (!current) throw new UiError(404, 'No experiment evidence was created for this attempt.', 'report-missing');
    const evidence = await showAuditRecord(store, id, { includeReplay: true });
    const runs = saved.profiles.map((name, index) => evidence.runs.find(item => (saved.sideIds ? item.profile?.sideId === saved.sideIds[index] : (item.profile?.profileName ?? item.profile?.name) === name))
      ?? { schemaVersion: 1, kind: 'audit-run', id: `not-started-${index}`, profile: { profileName: name }, status: 'not-started',
        agents: [], events: [], turns: [], skills: [], metrics: {}, outcome: { status: 'unverified', checks: [] }, coverage: { execution: 'unavailable' } });
    const spec = { ...current.record.spec, task: current.record.task };
    const withConditions = runs.map((run, index) => run.comparisonConditions ? run : { ...run,
      comparisonConditions: buildAuditComparisonConditions({ spec, baseline: current.record.baseline?.repository,
        profile: spec.profiles[index], profileOrder: saved.profiles }) });
    return compareAuditRuns(withConditions[0], withConditions[1]);
  }
  function activeJobs() {
    return [...active.values()].map(work => ({ id: work.id, kind: 'comparison', task: work.task.split('\n')[0], profiles: work.profiles, href: `/runs/${work.id}` }));
  }
  const activeRun = () => activeJobs()[0] ?? null;
  async function recent() {
    return (await receiptList()).slice(0, 5).map(row => ({ kind: 'task', title: 'Task comparison', meta: `started ${new Date(row.createdAt).toLocaleString('en-GB')}`, href: `/runs/${row.id}` }));
  }
  async function close() {
    closing = true;
    await Promise.allSettled([...starts.values()]);
    const working = [...active.values()].filter(entry => !entry.done);
    for (const work of working) {
      work.stoppedAt = new Date().toISOString();
      work.controller.abort('server-stopped');
    }
    const receipts = await Promise.allSettled(working.map(async work => {
      const saved = await receipt(work.id);
      await record(join(root, `${work.id}.json`), { ...saved, stoppedAt: work.stoppedAt });
    }));
    await Promise.allSettled(working.map(work => work.promise));
    const failures = receipts.filter(result => result.status === 'rejected').map(result => result.reason);
    if (failures.length) throw new AggregateError(failures, 'Owned comparisons stopped; some shutdown receipts could not be saved');
  }
  // Only the private implementation review can request the original instructions.
  const reviewTaskText = async id => (await load(id)).current?.record?.task;
  return { runOptions, runPreview, startRun, run, runInputs, runForSides, setupState, respondRun, cancelRun, recoverRun, comparison, reviewTaskText, activeJobs, activeRun, recent, close };
}
