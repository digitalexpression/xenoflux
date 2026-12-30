import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beginCommandOutput, finishCommandOutput, projectCommandOutput, projectRunCommandOutput } from '../src/audit-command-output.js';
import { validateAuditNativeConfig } from '../src/audit-spec.js';
import { buildHarnessPacket } from '../src/audit-harness-review.js';
import { exportAuditReport, readAuditReport } from '../src/audit-store.js';

const hash = value => createHash('sha256').update(value).digest('hex');
const raw = 'PRIVATE RAW OUTPUT\nerror: second line\n';
const read = 'error: second line\n';

async function fixture(t, requestedMode, observedMode = requestedMode, { duplicateResult = false, changeReceipt = false,
  tamperedLog = false, changeWrapper = false, badExit = false } = {}) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'xfx-command-output-')));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const workspace = join(directory, 'repo');
  await mkdir(workspace);
  await writeFile(join(workspace, 'bench.py'), 'fixture wrapper');
  const state = await beginCommandOutput(requestedMode, workspace);
  state.evidence.sentMode = requestedMode;
  if (changeWrapper) await writeFile(join(workspace, 'bench.py'), 'changed wrapper');
  const ledger = join(workspace, '.bench-logs');
  await mkdir(ledger, { mode: 0o700 });
  const snapshot = { directory: workspace, fingerprint: 'a'.repeat(64), files: [] };
  const retain = async (name, body) => {
    await writeFile(join(ledger, name), body);
    snapshot.files.push({ path: `.bench-logs/${name}`, ignored: true, size: Buffer.byteLength(body), sha256: hash(body) });
  };
  const log = '.bench-logs/00001.log';
  const emitted = `${observedMode === 'conventional' ? raw : read}Exit 1 | ${log}\n`;
  await retain('00001.log', raw);
  await retain('00001.returned', emitted);
  await retain('00001.json', JSON.stringify({ event: '00001', kind: 'native', operation: 'test',
    log, mode: observedMode, exit: 1, raw_sha256: hash(raw), raw_bytes: Buffer.byteLength(raw),
    returned_bytes: Buffer.byteLength(emitted), returned_sha256: hash(emitted) }));
  if (tamperedLog) {
    await rm(join(ledger, '00001.log'));
    await symlink(join(workspace, 'bench.py'), join(ledger, '00001.log'));
  }
  const receive = (itemId, command, aggregatedOutput, exitCode, sourceLine) => state.consume({
    item: { id: itemId, type: 'commandExecution', cwd: workspace, status: exitCode === 0 ? 'completed' : 'failed',
      command, aggregatedOutput, exitCode },
    agentId: 'native-thread', turnId: 'native-turn', sourceLine,
  });
  const nativeOutput = changeReceipt ? emitted.replace('second', 'changed') : emitted;
  receive('test-call', '/bin/zsh -lc "python3 bench.py test"', nativeOutput, badExit ? 2 : 1, 21);
  receive('test-call', '/bin/zsh -lc "python3 bench.py test"', nativeOutput, badExit ? 2 : 1, 22);
  if (duplicateResult) receive('another-test-call', 'python3 bench.py test', nativeOutput, 1, 23);
  for (const [index, id] of ['00002', '00003'].entries()) {
    const output = `${read}Read ${log} lines 2..2 | event ${id}\n`;
    await retain(`${id}.returned`, output);
    await retain(`${id}.json`, JSON.stringify({ event: id, kind: 'read', log, first: 2, last: 2,
      raw_sha256: hash(raw), returned_bytes: Buffer.byteLength(output), returned_sha256: hash(output) }));
    receive(`read-call-${index}`, `python3 bench.py read ${log} 2 2`, output, 0, 30 + index);
  }
  await finishCommandOutput(state, { workspace, directory, snapshot });
  return { evidence: projectCommandOutput(state.evidence), directory };
}

test('retains the same original command bytes under both modes, links each distinct read and deduplicates replayed IDs', async t => {
  const a = await fixture(t, 'conventional');
  const b = await fixture(t, 'compact');
  for (const { evidence, directory } of [a, b]) {
    assert.equal(evidence.observedMode, evidence.requestedMode);
    assert.equal(evidence.status, 'unknown', 'wire corroboration does not prove treatment eligibility');
    assert.equal(evidence.originalsRetained, true);
    assert.equal(evidence.unlinkedCommandResults, 0);
    assert.deepEqual(evidence.observations.map(row => [row.id, row.native.itemId, row.status]), [
      ['00001', 'test-call', 'linked'], ['00002', 'read-call-0', 'linked'], ['00003', 'read-call-1', 'linked'],
    ]);
    assert.equal(evidence.observations[0].native.sourceLine, 21);
    assert.equal(await readFile(join(directory, 'command-output-originals', '00001.log'), 'utf8'), raw);
    assert.doesNotMatch(JSON.stringify(evidence), /PRIVATE RAW OUTPUT|error: second line|bench-logs/);
  }
  assert.deepEqual(a.evidence.observations[0].raw, b.evidence.observations[0].raw);
  assert.notDeepEqual(a.evidence.observations[0].returned, b.evidence.observations[0].returned);
  assert.equal(a.evidence.observations[0].exitCode, b.evidence.observations[0].exitCode);
});

test('missing or ambiguous ownership, different bytes or an exit conflict cannot link a result', async t => {
  for (const options of [{ duplicateResult: true }, { changeReceipt: true }, { badExit: true }]) {
    const { evidence } = await fixture(t, 'compact', 'compact', options);
    assert.equal(evidence.observedMode, null);
    assert.deepEqual(evidence.observations.map(row => row.status), ['unknown', 'unknown', 'unknown']);
  }
});

test('separates an observed mode deviation and wrapper drift from an unsafe ledger', async t => {
  const modeConflict = await fixture(t, 'compact', 'conventional');
  assert.equal(modeConflict.evidence.status, 'deviated');
  assert.equal(modeConflict.evidence.reason, 'mode-mismatch');
  const wrapperConflict = await fixture(t, 'compact', 'compact', { changeWrapper: true });
  assert.equal(wrapperConflict.evidence.status, 'deviated');
  assert.equal(wrapperConflict.evidence.reason, 'wrapper-changed');
  const unsafe = await fixture(t, 'compact', 'compact', { tamperedLog: true });
  assert.equal(unsafe.evidence.status, 'unknown');
  assert.equal(unsafe.evidence.reason, 'incomplete-ledger');
  assert.equal(unsafe.evidence.originalsRetained, false);
  assert.deepEqual(unsafe.evidence.observations, []);
  assert.throws(() => validateAuditNativeConfig({ 'shell_environment_policy.set.XFX_OUTPUT_MODE': 'compact' }));
});

function boundRun(evidence) {
  return { schemaVersion: 1, kind: 'audit-run', id: 'output-run', commandOutput: evidence,
    source: { kind: 'native-app-server-v2', threadId: 'native-thread' },
    agents: [{ id: 'native-thread', parentId: null }],
    events: evidence.observations.map(row => ({ kind: 'item/completed', itemType: 'commandExecution', ...row.native })),
    comparisonConditions: { requestedTemporary: { outputMode: evidence.requestedMode } },
    workspace: { taskEnd: { fingerprint: evidence.snapshotFingerprint } } };
}

test('reopened evidence downgrades unsupported links and drops imported content', async t => {
  const { evidence, directory } = await fixture(t, 'conventional');
  const output = join(directory, 'command-output.audit.json');
  await exportAuditReport(boundRun(evidence), { output });
  assert.deepEqual((await readAuditReport(output)).commandOutput, evidence);
  assert.doesNotMatch(await readFile(output, 'utf8'), /PRIVATE RAW OUTPUT/);
  for (const damage of [
    row => { row.native = null; },
    row => { row.raw.sha256 = 'bogus'; },
    row => { row.returned.bytes = -1; },
    row => { row.mode = 'compact'; },
    (row, value) => { value.observations.push({ ...row }); },
    (row, value) => { value.observations[1].native = { ...row.native }; },
  ]) {
    const modified = structuredClone(evidence);
    damage(modified.observations[0], modified);
    modified.observations[0].raw.payload = raw;
    modified.observations[0].body = raw;
    const reopened = projectCommandOutput(modified);
    assert.equal(reopened.observedMode, null);
    assert.ok(reopened.observations.every(row => row.status === 'unknown' && row.native === null));
    assert.doesNotMatch(JSON.stringify(reopened), /PRIVATE RAW OUTPUT/);
  }
});

test('one valid command cannot clear a broken receipt for harness review', async t => {
  const { evidence } = await fixture(t, 'compact');
  const left = boundRun(evidence);
  const packet = () => buildHarnessPacket({ left, right: boundRun(evidence) }, { verdict: 'both' });
  const blocked = () => packet().limitations.some(note => note.includes('Command output delivery'));
  assert.equal(blocked(), false);
  left.commandOutput = structuredClone(evidence);
  left.commandOutput.observations[2].native = null;
  assert.equal(blocked(), true);
  const output = projectRunCommandOutput(left);
  assert.equal(output.observedMode, 'compact');
  assert.equal(output.reason, 'incomplete-ledger');
  assert.deepEqual(output.observations.map(row => row.status), ['linked', 'linked', 'unknown']);
  left.commandOutput = structuredClone(evidence);
  delete left.commandOutput.wrapper;
  assert.equal(blocked(), true);
});

test('receipt links stay bound to the selected mode and task-end files when reopening', async t => {
  const { evidence } = await fixture(t, 'compact');
  const run = boundRun(evidence);
  for (const change of [
    value => { value.events[0].itemId = 'other-id'; },
    value => { value.events[0].exitCode = 0; },
    value => { value.events[0].sourceLine++; },
    value => { value.agents = []; },
    value => { delete value.workspace; },
  ]) {
    const modified = structuredClone(run);
    change(modified);
    const output = projectRunCommandOutput(modified);
    assert.equal(output.observedMode, null);
    assert.ok(output.observations.every(row => row.status === 'unknown' && !row.native));
  }
  assert.deepEqual(projectRunCommandOutput(run), evidence);
  assert.equal(projectRunCommandOutput({ ...run, commandOutput: null }).reason, 'no-receipts');
  assert.equal(projectRunCommandOutput({ ...run, commandOutput: { ...evidence, sentMode: 'conventional' } }).status, 'deviated');
  run.workspace.taskEnd.fingerprint = 'b'.repeat(64);
  const mismatch = projectRunCommandOutput(run);
  assert.equal(mismatch.reason, 'snapshot-mismatch');
  assert.equal(mismatch.observedMode, null);
  assert.ok(mismatch.observations.every(row => row.status === 'unknown'));
});
