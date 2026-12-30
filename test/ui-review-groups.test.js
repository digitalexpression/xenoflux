import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createUiRunsFixture } from '../test-support/ui-runs-fixture.js';
import { summarizeReviewers } from '../src/ui-review-groups.js';

const LIVE = ['queued', 'prepared', 'starting', 'running', 'waiting-for-user'];
const digest = value => createHash('sha256').update(value).digest('hex');
async function until(read, predicate, label) {
  const end = Date.now() + 15000;
  let value;
  while (Date.now() < end) { value = await read(); if (predicate(value)) return value; await new Promise(resolve => setTimeout(resolve, 20)); }
  assert.fail(`${label}: ${JSON.stringify(value)}`);
}
const implementationAnswer = verdict => ({ verdict, reason: `Reasoned ${verdict}.`, citations: ['task', 'candidate-1.changes', 'candidate-2.changes'] });
const harnessAnswer = { verdict: 'unclear', reason: 'Checks leave the setups unverified.', nextChange: 'Add a check.', hypotheses: [], inputSavings: null,
  citations: ['implementation', 'candidate-1.completion', 'candidate-2.completion', 'candidate-2.setup'] };

/** `script(profile, call)` returns answer text, throws, or returns 'hold' to wait for cancellation or release. */
async function fixture(t, script) {
  const captures = [], held = new Map();
  let running = 0;
  const app = await createUiRunsFixture({
    beforeCapture: async ({ workspace, profile }) => {
      await writeFile(join(workspace, 'README.md'), `${profile.profileName}\n`);
      return true;
    },
    reviewContext: {
      accessOptions: { inspectResources: async () => ({ clients: [], pids: [], records: 0, partial: false }), processSnapshot: async () => [] },
      capture: async options => {
        const call = captures.length, file = options.task.match(/^Frozen report: (.+)$/m)[1];
        const entry = { profile: options.profile.profileName, workspace: options.workspace, prompt: options.task, file,
          packet: await readFile(file, 'utf8'), concurrent: ++running };
        captures.push(entry);
        const threadId = `thread-${call}`, turnId = `turn-${call}`;
        const run = { status: 'ready', source: { threadId }, agents: [], turns: [], events: [], warnings: [] };
        try {
          await options.onSession(run, { checkpoint: 'native-session-started' });
          await options.onTurn({ threadId, turnId });
          let text = script(entry.profile, call, entry);
          let aborted = false;
          if (text === 'hold') text = await new Promise(resolve => {
            held.set(entry.profile, resolve);
            options.processOptions.signal.addEventListener('abort', () => { aborted = true; resolve('partial answer'); }, { once: true });
          });
          return { process: { status: aborted ? 'cancelled' : 'exited', exitCode: aborted ? null : 0, elapsedMs: 1,
            shutdown: { groupTerminated: true }, output: { bytes: 1, truncated: false } }, run,
          capture: { status: 'ready', checkpoint: 'final', errors: [], effectiveSettings: {} },
          response: { status: aborted ? 'partial' : 'complete', text, threadId, turnId, source: 'thread/read' } };
        } finally { running--; }
      },
    },
  });
  t.after(() => app.close());
  const second = join(app.root, 'second-workspace');
  await mkdir(second, { mode: 0o700 });
  await app.provider.bindProfile({ name: 'strict-review', repository: second });
  const run = await app.provider.runPreview({ task: 'Independent review fixture', files: '', a: 'baseline', b: 'strict-review',
    repository: app.repository, commit: 'HEAD', checks: [] });
  const started = await app.provider.startRun({ previewToken: run.previewToken });
  await until(() => app.provider.run(started), row => row.state !== 'running', 'comparison did not finish');
  const ref = `e.${started.id}`;
  const begin = async (reviewers, stage = { implementation: true }) => {
    const preview = await app.provider.previewReviewGroup({ ref, reviewers, ...stage });
    return { preview, ...(await app.provider.startReviewGroup({ ref, previewToken: preview.previewToken })) };
  };
  const settled = id => until(() => app.provider.reviewGroup({ id }), group => group.reviewers.every(row => !LIVE.includes(row.status)), 'group did not settle');
  return { app, ref, second, captures, held, begin, settled };
}

test('reviewers in separate workspaces get identical inputs, disagree visibly and share one harness prerequisite', async t => {
  const { app, ref, second, captures, begin, settled } = await fixture(t, (profile, _call, { file }) =>
    JSON.stringify(file.endsWith('harness.json') ? harnessAnswer : implementationAnswer(profile === 'baseline' ? 'candidate-1' : 'candidate-2')));
  const reviewers = [{ profile: 'baseline', cwd: app.repository }, { profile: 'strict-review', cwd: second }];
  const { preview, id } = await begin(reviewers);
  assert.deepEqual(preview.reviewers.map(row => row.waitsFor), [[], []]);
  assert.deepEqual(preview.reviewers.map(row => row.implementation.overlap), [['A'], ['B']]);
  const done = await settled(id);
  assert.deepEqual(done.reviewers.map(row => [row.status, row.recommendation?.verdict]), [['completed', 'candidate-1'], ['completed', 'candidate-2']]);
  assert.deepEqual(done.agreement, { status: 'disagree', pending: 0, validated: 2, total: 2 });
  assert.equal(captures.length, 2);
  assert.equal(captures[0].packet, captures[1].packet);
  assert.equal(digest(captures[0].packet), done.packetSha256);
  // Only the private path of each reviewer's own copy differs.
  const [one, two] = captures.map(row => row.prompt.replace(row.file, '<file>'));
  assert.equal(one, two);
  for (const row of captures) for (const other of done.reviewers.filter(item => !row.file.includes(item.id)))
    assert.ok(!row.prompt.includes(other.id) && !row.packet.includes(other.id));

  // The judgment chosen for stage two is the only earlier answer any harness reviewer receives.
  const chosen = done.reviewers[1];
  const harness = await begin(reviewers, { implementationReviewId: chosen.id, priorities: 'Fewer interventions' });
  const harnessDone = await settled(harness.id);
  assert.equal(harnessDone.implementationReviewId, chosen.id);
  assert.equal(harnessDone.agreement.status, 'agree');
  const [left, right] = captures.slice(2).map(row => row.packet);
  assert.equal(left, right);
  assert.match(left, /Reasoned candidate-2/);
  assert.doesNotMatch(left, /Reasoned candidate-1/);

  await app.restartServer();
  assert.deepEqual(await app.provider.startReviewGroup({ ref, previewToken: id }), { id });
  assert.deepEqual(await app.provider.reviewGroup({ id }), done);
  assert.equal(captures.length, 4, 'a repeated Start never submits again');
  const listed = await app.provider.reviews({ ref });
  assert.deepEqual(new Set(listed.reviewGroups.map(row => row.id)), new Set([id, harness.id]));
  assert.equal((await app.provider.reviewTask({ id: chosen.id })).groupId, id);
  // A damaged group must not credit a valid answer to the wrong reviewer.
  const file = join(app.store.directory, 'review-groups', id, 'group.json');
  const stored = JSON.parse(await readFile(file, 'utf8'));
  stored.reviewers[0].profile = 'different-profile';
  await writeFile(file, JSON.stringify(stored));
  const reopened = await app.provider.reviewGroup({ id });
  assert.equal(reopened.reviewers[0].status, 'uncertain');
  assert.equal(reopened.reviewers[0].recommendation, null);
  assert.deepEqual(reopened.reviewers[1], chosen);
});

test('reviewers sharing a workspace run in order, and one failure leaves the others usable', async t => {
  const { app, captures, begin, settled } = await fixture(t, (_profile, call) =>
    call === 0 ? '' : JSON.stringify(implementationAnswer('candidate-2')));
  const nested = join(app.repository, 'nested');
  await mkdir(nested, { mode: 0o700 });
  await app.provider.bindProfile({ name: 'baseline', repository: nested });
  const baselineId = (await app.store.read()).profiles.find(profile => profile.name === 'baseline').id;
  const { preview, id } = await begin([{ profile: 'baseline', cwd: app.repository }, { profile: baselineId, cwd: nested },
    { profile: 'strict-review', cwd: app.repository }]);
  assert.deepEqual(preview.reviewers.map(row => row.waitsFor), [[], [1], [1, 2]]);
  const done = await settled(id);
  assert.deepEqual(done.reviewers.map(row => row.status), ['failed', 'completed', 'completed']);
  assert.equal(done.reviewers[0].error, 'response-text-unavailable');
  assert.deepEqual(done.agreement, { status: 'agree', pending: 0, validated: 2, total: 3 });
  assert.ok(captures.every(row => row.concurrent === 1), 'overlapping workspaces are never used at once');
});

test('cancelling a queued or running reviewer leaves the others alone', async t => {
  const { app, second, captures, held, begin, settled } = await fixture(t, () => 'hold');
  const { id } = await begin([{ profile: 'baseline', cwd: app.repository }, { profile: 'baseline', cwd: app.repository },
    { profile: 'strict-review', cwd: second }]);
  const read = () => app.provider.reviewGroup({ id });
  const running = await until(read, group => group.reviewers[0].status === 'running' && group.reviewers[2].status === 'running', 'reviewers did not start');
  assert.deepEqual(running.reviewers.map(row => row.status), ['running', 'queued', 'running']);
  assert.equal(running.agreement.status, 'pending');
  assert.deepEqual(new Set((await app.provider.info()).activeJobs.map(row => row.id)), new Set(running.reviewers.map(row => row.id)));
  await assert.rejects(app.provider.cancelGroupReviewer({ id, reviewerId: randomUUID() }), { code: 'review-group-not-found' });

  const queued = await app.provider.cancelGroupReviewer({ id, reviewerId: running.reviewers[1].id });
  assert.deepEqual(queued.reviewers.map(row => row.status), ['running', 'cancelled', 'running']);
  const first = await app.provider.cancelGroupReviewer({ id, reviewerId: running.reviewers[0].id });
  assert.deepEqual(first.reviewers.map(row => row.status), ['cancelled', 'cancelled', 'running']);
  held.get('strict-review')(JSON.stringify(implementationAnswer('candidate-1')));
  const done = await settled(id);
  assert.equal(done.reviewers[2].recommendation.verdict, 'candidate-1');
  assert.deepEqual(done.agreement, { status: 'insufficient', pending: 0, validated: 1, total: 3 });
  assert.equal(captures.length, 2, 'the queued reviewer never started');
});

test('shutdown never starts queued reviewers, and a restart does not retry them', async t => {
  const { app, ref, captures, begin } = await fixture(t, () => 'hold');
  const { id } = await begin([{ profile: 'baseline', cwd: app.repository }, { profile: 'strict-review', cwd: app.repository }]);
  await until(() => app.provider.reviewGroup({ id }), group => group.reviewers[0].status === 'running', 'first reviewer did not start');
  await app.restartServer();
  await app.provider.startReviewGroup({ ref, previewToken: id });
  const after = await app.provider.reviewGroup({ id });
  assert.deepEqual(after.reviewers.map(row => row.status), ['cancelled', 'not-started']);
  assert.match(after.reviewers[1].error, /stopped before this reviewer started/);
  assert.equal(captures.length, 1);
});

test('group preview validates every reviewer and writes nothing', async t => {
  const { app, ref } = await fixture(t, () => '');
  const reviewer = { profile: 'baseline', cwd: app.repository };
  const preview = input => app.provider.previewReviewGroup({ ref, implementation: true, ...input });
  await assert.rejects(preview({ reviewers: [reviewer] }), { code: 'invalid-reviewers' });
  await assert.rejects(preview({ reviewers: Array(5).fill(reviewer) }), { code: 'invalid-reviewers' });
  await assert.rejects(preview({ reviewers: [reviewer, null] }), { code: 'invalid-reviewers' });
  await assert.rejects(preview({ implementation: false, reviewers: [reviewer, reviewer] }), { code: 'invalid-review-stage' });
  await assert.rejects(preview({ reviewers: [reviewer, { ...reviewer, profile: 'missing' }] }),
    error => error.code === 'review-profile-unavailable' && error.message.startsWith('Reviewer 2: '));
  const ready = await preview({ reviewers: [reviewer, reviewer] });
  await assert.rejects(app.provider.startReviewTask({ ref, previewToken: ready.reviewers[0].previewToken }), { code: 'review-preview-stale' });
  await assert.rejects(app.provider.startReviewGroup({ ref: 'e.other', previewToken: ready.previewToken }), { code: 'review-preview-stale' });
  const entries = await readdir(app.store.directory);
  assert.ok(!entries.includes('review-groups') && !entries.includes('review-tasks'));
});

test('reviewer summary keeps disagreement ahead of pending work and never counts unvalidated answers', () => {
  const row = (status, verdict) => ({ status, recommendation: verdict ? { verdict } : null });
  const status = (...rows) => summarizeReviewers(rows).status;
  assert.equal(status(row('completed', 'both'), row('completed', 'neither'), row('running')), 'disagree');
  assert.equal(status(row('completed', 'both'), row('completed', 'both'), row('queued')), 'pending');
  assert.equal(status(row('completed', 'both'), row('completed')), 'insufficient');
  assert.equal(status(row('completed', 'both'), row('completed', 'both'), row('failed')), 'agree');
});
