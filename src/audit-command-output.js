import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, opendir, realpath, mkdir, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { ownedActor } from './audit-explanation.js';
import { validId } from './codex-decoder.js';
import { privateDirectory } from './metadata.js';

const LOGS = '.bench-logs';
const WRAPPER = 'bench.py';
const MAX_RECEIPTS = 128;
const MAX_PAYLOAD = 8 * 1024 * 1024;
const MAX_RETAINED = 32 * 1024 * 1024;
const FILE = /^[0-9]{5}\.(?:json|returned|log|pending)$/;
const RECEIPT_ID = /^[0-9]{5}$/;
const modes = ['conventional', 'compact'];
const statuses = ['linked', 'unknown', 'deviated'];
const reasons = ['no-task-end', 'wrapper-unavailable', 'wrapper-changed', 'preexisting-ledger',
  'no-receipts', 'incomplete-ledger', 'mode-mismatch', 'receipt-mismatch', 'require-independent-verification',
  'receipt-retention-unavailable', 'runner-output-truncated', 'snapshot-mismatch'];
const size = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value) ? value : null;
const receiptId = value => typeof value === 'string' && RECEIPT_ID.test(value) ? value : null;
const mode = value => modes.includes(value) ? value : null;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const bytesEvidence = bytes => ({ bytes: bytes.length, sha256: sha256(bytes) });
const projectBytes = value => digest(value?.sha256) && size(value?.bytes) !== null
  ? { bytes: value.bytes, sha256: value.sha256 } : null;

// A report can contain a valid-looking receipt from a different snapshot or setup.
export function projectRunCommandOutput(run) {
  const requestedMode = mode(run.comparisonConditions?.requestedTemporary?.outputMode);
  const output = projectCommandOutput(run.commandOutput);
  if (!output) return requestedMode ? projectCommandOutput({ schemaVersion: 1, requestedMode, reason: 'no-receipts' }) : null;
  const snapshot = run.workspace?.taskEnd?.fingerprint ?? run.taskEnd?.fingerprint;
  if (output.snapshotFingerprint && output.snapshotFingerprint !== snapshot)
    return projectCommandOutput({ ...output, originalsRetained: false, reason: 'snapshot-mismatch' });
  if (requestedMode && output.requestedMode !== requestedMode)
    return projectCommandOutput({ ...output, requestedMode, originalsRetained: false, reason: 'receipt-mismatch' });
  if (!output.observations.some(row => row.native)) return output;
  const actors = Array.isArray(run.agents) ? run.agents.filter(agent => validId(agent?.id)) : [];
  const events = new Map();
  for (const event of Array.isArray(run.events) ? run.events : []) {
    if (event?.kind !== 'item/completed' || event.itemType !== 'commandExecution') continue;
    const key = commandKey(event);
    const previous = events.get(key);
    if (!events.has(key)) events.set(key, event);
    else if (previous?.exitCode !== event.exitCode) events.set(key, null);
  }
  let mismatch = false;
  for (const row of output.observations) {
    if (!row.native) continue;
    const event = events.get(commandKey(row.native));
    if (event && event.sourceLine === row.native.sourceLine && event.exitCode === row.native.exitCode
      && ownedActor(row.native.agentId, actors, run.source?.threadId)) continue;
    row.native = null;
    mismatch = true;
  }
  // Recheck the read chain as well. A read cannot outlive its original command link.
  return mismatch ? projectCommandOutput({ ...output, reason: 'receipt-mismatch', unlinkedCommandResults: null }) : output;
}

const commandKey = row => JSON.stringify([row.agentId, row.turnId, row.itemId]);

export function projectCommandOutput(value) {
  if (value?.schemaVersion !== 1 || !mode(value.requestedMode)) return null;
  const observations = (Array.isArray(value.observations) ? value.observations.slice(0, MAX_RECEIPTS) : []).flatMap(row => {
    if (!receiptId(row?.id) || !['native', 'read'].includes(row.kind)) return [];
    const native = row.native;
    return [{
      id: row.id, kind: row.kind, operation: ['test', 'build', 'read'].includes(row.operation) ? row.operation : null,
      mode: mode(row.mode), status: statuses.includes(row.status) ? row.status : 'unknown',
      exitCode: size(row.exitCode), raw: projectBytes(row.raw), returned: projectBytes(row.returned),
      read: row.kind === 'read' && receiptId(row.read?.logId)
        ? { logId: row.read.logId, first: size(row.read.first), last: size(row.read.last) } : null,
      native: validId(native?.agentId) && validId(native?.turnId) && validId(native?.itemId) && size(native.sourceLine)
        ? { agentId: native.agentId, turnId: native.turnId, itemId: native.itemId, sourceLine: native.sourceLine,
          exitCode: size(native.exitCode) } : null,
    }];
  });
  const resultId = row => row.native && commandKey(row.native);
  const counts = (rows, key) => {
    const seen = new Map();
    for (const row of rows) {
      const id = key(row);
      if (id) seen.set(id, (seen.get(id) ?? 0) + 1);
    }
    return seen;
  };
  const receipts = counts(observations, row => row.id);
  const nativeResults = counts(observations, resultId);
  const snapshotFingerprint = digest(value.snapshotFingerprint);
  const sentMode = mode(value.sentMode);
  const originalsRetained = value.originalsRetained === true && snapshotFingerprint !== null;
  const wrapper = { beforeSha256: digest(value.wrapper?.beforeSha256), taskEndSha256: digest(value.wrapper?.taskEndSha256) };
  function unlink(row) { row.native = null; row.status = 'unknown'; }
  for (const row of observations) {
    if (!originalsRetained || !sentMode || receipts.get(row.id) !== 1 || nativeResults.get(resultId(row)) !== 1
      || !row.raw || !row.returned || !row.native || row.exitCode !== row.native.exitCode
      || row.exitCode === null || row.exitCode > 255 || row.status === 'unknown') unlink(row);
    else if (row.kind === 'native') {
      const status = row.mode === value.requestedMode ? 'linked' : 'deviated';
      if (!row.mode || !['build', 'test'].includes(row.operation) || row.status !== status) unlink(row);
    } else if (row.status !== 'linked' || row.operation !== 'read' || row.mode || row.exitCode !== 0
      || !row.read || !row.read.first || row.read.last !== null && row.read.last < row.read.first) unlink(row);
  }
  for (const row of observations) {
    if (row.kind !== 'read' || !row.native) continue;
    const origin = observations.find(candidate => candidate.id === row.read.logId);
    if (!origin?.native || origin.kind !== 'native' || origin.id >= row.id
      || origin.native.sourceLine >= row.native.sourceLine || origin.raw.bytes !== row.raw.bytes
      || origin.raw.sha256 !== row.raw.sha256) unlink(row);
  }
  const observed = new Set(observations.filter(row => row.kind === 'native' && row.native).map(row => row.mode));
  const deviatedMode = (sentMode && sentMode !== value.requestedMode) || observations.some(row => row.status === 'deviated');
  const differentWrapper = wrapper.beforeSha256 && wrapper.taskEndSha256 && wrapper.beforeSha256 !== wrapper.taskEndSha256;
  const recordedReason = deviatedMode ? 'mode-mismatch' : differentWrapper ? 'wrapper-changed'
    : reasons.includes(value.reason) && !['mode-mismatch', 'wrapper-changed'].includes(value.reason)
      ? value.reason : 'require-independent-verification';
  // A single valid receipt can establish an observed mode, but cannot clear gaps elsewhere.
  const incomplete = observations.length !== value.observations?.length || observations.some(row => !row.native);
  const reason = recordedReason !== 'require-independent-verification' ? recordedReason
    : incomplete ? 'incomplete-ledger'
      : !wrapper.beforeSha256 || !wrapper.taskEndSha256 ? 'wrapper-unavailable' : recordedReason;
  return { schemaVersion: 1, requestedMode: value.requestedMode, sentMode,
    observedMode: observed.size === 1 ? observed.values().next().value : null,
    status: deviatedMode || differentWrapper ? 'deviated' : 'unknown',
    reason, snapshotFingerprint, unlinkedCommandResults: size(value.unlinkedCommandResults),
    wrapper, originalsRetained, observations };
}

const isCanonical = async path => await realpath(path) === path;
function sameFile(a, b) {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mode === b.mode
    && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs && a.nlink === b.nlink;
}
async function readOriginal(path, cap) {
  const stat = await lstat(path, { bigint: true });
  if (!stat.isFile() || stat.nlink !== 1n || stat.uid !== BigInt(process.getuid()) || stat.mode & 0o022n
    || stat.size > BigInt(cap) || !await isCanonical(path)) throw new Error('unsafe-output-receipt-file');
  const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!sameFile(stat, await fd.stat({ bigint: true }))) throw new Error('changed-output-receipt-file');
    const data = Buffer.alloc(Number(stat.size) + 1);
    let at = 0;
    while (at < data.length) {
      const { bytesRead } = await fd.read(data, at, data.length - at, at);
      if (!bytesRead) break;
      at += bytesRead;
    }
    if (at !== data.length - 1 || !sameFile(stat, await fd.stat({ bigint: true }))
      || !sameFile(stat, await lstat(path, { bigint: true })) || !await isCanonical(path))
      throw new Error('changed-output-receipt-file');
    return data.subarray(0, at);
  } finally { await fd.close(); }
}

function operation(command) {
  if (typeof command !== 'string' || command.length > 512) return null;
  const shell = /^\/(?:usr\/local\/|usr\/)?bin\/(?:sh|bash|zsh) -l?c (['"])([\s\S]*)\1$/.exec(command);
  return /^(?:\/usr\/bin\/)?python3 (?:\.\/)?bench\.py (build|test|read)(?: (\.bench-logs\/[0-9]{5}\.log)(?: ([0-9]+)(?: ([0-9]+))?)?)?$/.exec(shell?.[2] ?? command);
}

function pythonLineSlice(raw, first, last) {
  let index = 0, line = 1, start = first === 1 ? 0 : null;
  while (index < raw.length) {
    const byte = raw[index++];
    if (byte !== 10 && byte !== 13) continue;
    if (byte === 13 && raw[index] === 10) index++;
    if (line++ === last) return raw.subarray(start, index);
    if (line === first) start = index;
  }
  return start === null ? Buffer.alloc(0) : raw.subarray(start);
}
function withFooter(body, footer) {
  return Buffer.concat([body, Buffer.from((body.length && body.at(-1) !== 10 ? '\n' : '') + footer)]);
}

export async function beginCommandOutput(requestedMode, workspace) {
  const evidence = { schemaVersion: 1, requestedMode, sentMode: null, observedMode: null, status: 'unknown',
    reason: 'no-task-end', wrapper: { beforeSha256: null, taskEndSha256: null }, observations: [] };
  try { evidence.wrapper.beforeSha256 = sha256(await readOriginal(join(workspace, WRAPPER), 1024 * 1024)); }
  catch {}
  const preexisting = await lstat(join(workspace, LOGS)).then(() => true, error => error.code !== 'ENOENT');
  const nativeResults = new Map(), overflow = { value: false };
  return {
    evidence, preexisting, nativeResults, overflow,
    consume({ item, agentId, turnId, sourceLine }) {
      if (item?.type !== 'commandExecution' || !validId(item.id) || !validId(turnId) || !size(sourceLine)) return;
      const key = `${agentId}\0${turnId}\0${item.id}`;
      const match = item.cwd === workspace ? operation(item.command) : null;
      const eligible = match && ['completed', 'failed'].includes(item.status)
        && size(item.exitCode) !== null && item.outputTruncated !== true && item.truncated !== true
        && typeof item.aggregatedOutput === 'string'
        && Buffer.byteLength(item.aggregatedOutput) <= MAX_PAYLOAD;
      const row = { agentId, turnId, itemId: item.id, sourceLine, exitCode: size(item.exitCode),
        command: match?.slice(1) ?? null,
        result: eligible ? bytesEvidence(Buffer.from(item.aggregatedOutput)) : null };
      const previous = nativeResults.get(key);
      if (!previous && nativeResults.size >= MAX_RECEIPTS * 4) { overflow.value = true; return; }
      if (!previous) nativeResults.set(key, row);
      else if (previous.result?.sha256 !== row.result?.sha256 || previous.exitCode !== row.exitCode
        || JSON.stringify(previous.command) !== JSON.stringify(row.command)) previous.result = null;
    },
  };
}

async function loadOriginals(workspace, snapshot) {
  const directory = join(workspace, LOGS), stat = await lstat(directory);
  if (!stat.isDirectory() || stat.uid !== process.getuid() || stat.mode & 0o022 || !await isCanonical(directory))
    throw new Error('unsafe-output-receipt-directory');
  const frozen = new Map(snapshot.files.filter(file => file?.ignored === true && !file.symlink).map(file => [file.path, file]));
  const files = new Map();
  let total = 0;
  for await (const entry of await opendir(directory)) {
    if (!entry.isFile() || !FILE.test(entry.name) || files.size >= MAX_RECEIPTS * 3)
      throw new Error('unsupported-output-receipt-file');
    const record = frozen.get(`${LOGS}/${entry.name}`);
    const cap = entry.name.endsWith('.json') ? 4096 : MAX_PAYLOAD;
    if (!record || size(record.size) === null || record.size > Math.min(cap, MAX_RETAINED - total))
      throw new Error('unbound-output-receipt-file');
    const bytes = await readOriginal(join(directory, entry.name), Math.min(cap, MAX_RETAINED - total));
    if (sha256(bytes) !== record.sha256 || bytes.length !== record.size) throw new Error('changed-output-receipt-file');
    files.set(entry.name, bytes);
    total += bytes.length;
  }
  const after = await lstat(directory);
  if (stat.dev !== after.dev || stat.ino !== after.ino || !await isCanonical(directory))
    throw new Error('changed-output-receipt-directory');
  return files;
}

function readReceipt(id, files) {
  const receipt = JSON.parse(files.get(`${id}.json`).toString('utf8'));
  const log = typeof receipt?.log === 'string' && /^\.bench-logs\/([0-9]{5})\.log$/.exec(receipt.log);
  const raw = log && files.get(`${log[1]}.log`);
  const returned = files.get(`${id}.returned`);
  if (receipt?.event !== id || !raw || !returned) throw new Error('missing-output-receipt-file');
  const kind = receipt.kind;
  const rawEvidence = bytesEvidence(raw), returnedEvidence = bytesEvidence(returned);
  if (rawEvidence.sha256 !== receipt.raw_sha256 || returnedEvidence.sha256 !== receipt.returned_sha256
    || returnedEvidence.bytes !== receipt.returned_bytes) throw new Error('invalid-output-receipt-digest');

  const result = { id, kind, status: 'unknown', raw: rawEvidence, returned: returnedEvidence, native: null };
  if (kind === 'native' && ['build', 'test'].includes(receipt.operation) && log[1] === id
    && mode(receipt.mode) && size(receipt.exit) !== null && receipt.exit <= 255 && receipt.raw_bytes === raw.length) {
    const footer = `Exit ${receipt.exit} | ${receipt.log}\n`;
    const trailer = Buffer.from(footer);
    if (!returned.subarray(-trailer.length).equals(trailer)
      || (receipt.mode === 'conventional' && !returned.equals(withFooter(raw, footer))))
      throw new Error('invalid-output-receipt-payload');
    return { ...result, mode: receipt.mode, operation: receipt.operation, exitCode: receipt.exit };
  }
  if (kind === 'read' && log[1] < id && size(receipt.first) > 0
    && (receipt.last === null || size(receipt.last) !== null && receipt.last >= receipt.first)) {
    const footer = `Read ${receipt.log} lines ${receipt.first}..${receipt.last ?? 'end'} | event ${id}\n`;
    if (!returned.equals(withFooter(pythonLineSlice(raw, receipt.first, receipt.last), footer)))
      throw new Error('invalid-output-receipt-read');
    return { ...result, mode: null, operation: 'read', exitCode: 0,
      read: { logId: log[1], first: receipt.first, last: receipt.last } };
  }
  throw new Error('invalid-output-receipt');
}

function matchResult(row, native) {
  const [op, log, first, last] = native.command ?? [];
  if (row.operation !== op || row.exitCode !== native.exitCode || row.returned.sha256 !== native.result?.sha256
    || row.returned.bytes !== native.result.bytes) return false;
  return row.kind === 'native' ? !log
    : log === `${LOGS}/${row.read.logId}.log` && row.read.first === Number(first ?? 1)
      && row.read.last === (last === undefined ? null : Number(last));
}

export async function finishCommandOutput(state, { workspace, directory, snapshot, truncated }) {
  const { evidence, nativeResults } = state;
  if (!digest(snapshot?.fingerprint) || !Array.isArray(snapshot.files) || snapshot.directory !== workspace) return;
  evidence.snapshotFingerprint = snapshot.fingerprint;
  evidence.unlinkedCommandResults = nativeResults.size;
  if (state.preexisting) { evidence.reason = 'preexisting-ledger'; return; }
  let wrapperBytes;
  try {
    wrapperBytes = await readOriginal(join(workspace, WRAPPER), 1024 * 1024);
    evidence.wrapper.taskEndSha256 = sha256(wrapperBytes);
  }
  catch {}
  const wrapper = evidence.wrapper;
  let files;
  try { files = await loadOriginals(workspace, snapshot); }
  catch (error) {
    evidence.reason = error.code === 'ENOENT' ? 'no-receipts' : 'incomplete-ledger';
    return;
  }
  if (!files.size) { evidence.reason = 'no-receipts'; return; }
  try {
    await privateDirectory(directory);
    const outside = relative(workspace, directory);
    if (!isAbsolute(outside) && outside !== '..' && !outside.startsWith(`..${sep}`))
      throw new Error('receipt-destination-inside-workspace');
    const target = join(directory, 'command-output-originals');
    await mkdir(target, { mode: 0o700 });
    await privateDirectory(target);
    for (const [file, bytes] of files)
      await writeFile(join(target, file), bytes, { flag: 'wx', mode: 0o600 });
    if (wrapperBytes) await writeFile(join(target, WRAPPER), wrapperBytes, { flag: 'wx', mode: 0o600 });
    evidence.originalsRetained = true;
  } catch { evidence.reason = 'receipt-retention-unavailable'; return; }

  let invalid = [...files.keys()].some(name => name.endsWith('.pending') || !files.has(`${name.slice(0, 5)}.json`));
  const nativeModes = new Set();
  for (const file of [...files.keys()].filter(name => name.endsWith('.json')).sort()) {
    if (evidence.observations.length >= MAX_RECEIPTS) { invalid = true; break; }
    try {
      const row = readReceipt(file.slice(0, 5), files);
      const matching = [...nativeResults.values()].filter(native => matchResult(row, native));
      if (matching.length === 1 && !truncated && !state.overflow.value) {
        const { command, result, ...native } = matching[0];
        row.native = native;
        row.status = row.kind === 'native' && row.mode !== evidence.requestedMode ? 'deviated' : 'linked';
        if (row.kind === 'native') nativeModes.add(row.mode);
        evidence.unlinkedCommandResults--;
      }
      evidence.observations.push(row);
    } catch { invalid = true; }
  }
  for (const row of evidence.observations) {
    if (row.kind !== 'read' || row.status !== 'linked') continue;
    const origin = evidence.observations.find(candidate => candidate.id === row.read.logId);
    if (!origin?.native || origin.native.sourceLine >= row.native.sourceLine) {
      row.status = 'unknown';
      row.native = null;
      evidence.unlinkedCommandResults++;
    }
  }
  if (nativeModes.size === 1) evidence.observedMode = nativeModes.values().next().value;
  if (evidence.observations.some(row => row.status === 'deviated')) {
    evidence.status = 'deviated';
    evidence.reason = 'mode-mismatch';
  } else if (wrapper.beforeSha256 && wrapper.taskEndSha256 && wrapper.beforeSha256 !== wrapper.taskEndSha256) {
    evidence.status = 'deviated';
    evidence.reason = 'wrapper-changed';
  } else if (truncated || state.overflow.value) evidence.reason = 'runner-output-truncated';
  else if (invalid) evidence.reason = 'receipt-mismatch';
  else if (!wrapper.beforeSha256 || !wrapper.taskEndSha256) evidence.reason = 'wrapper-unavailable';
  else evidence.reason = 'require-independent-verification';
}
