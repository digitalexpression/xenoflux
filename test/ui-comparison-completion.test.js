import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createUiRunsFixture } from '../test-support/ui-runs-fixture.js';

test('a completed main turn and passing checks preserve the unconfirmed child through progress and export', async t => {
  const app = await createUiRunsFixture({ mode: { capture: 'unconfirmed-child' } });
  t.after(() => app.close());
  const preview = await app.provider.runPreview({
    task: 'Record known and unknown completion', files: '', a: 'baseline', b: 'strict-review',
    repository: app.repository, commit: 'HEAD', checks: [{ name: 'smoke', command: 'true' }],
  });
  const started = await app.provider.startRun({ previewToken: preview.previewToken });
  let progress;
  for (let count = 0; count < 300; count++) {
    progress = await app.provider.run(started);
    if (progress.state !== 'running') break;
    await delay(50);
  }
  assert.equal(progress.state, 'finished-partial');
  assert.match(progress.headline, /Main turns completed · delegated work unconfirmed/);
  const child = /Completion is unconfirmed for 1 delegated agent/;
  const boundary = /Checks describe the captured files.+task-end boundary is unverified/is;
  assert.match(progress.columns[1].completion.join(' '), child);
  assert.match(progress.columns[1].completion.join(' '), boundary);
  assert.equal(progress.columns[1].steps.find(step => step.text === 'Verification checks')?.state, 'done');

  const ref = `e.${started.id}`;
  const report = await app.provider.report({ ref });
  assert.equal(report.attempt.cells[1].state, 'partial');
  assert.match(report.attempt.cells[1].detail, child);
  assert.match(report.attempt.cells[1].detail, boundary);
  const review = await app.provider.previewReviewTask({ ref, profile: 'baseline', cwd: app.repository, implementation: true });
  const { evidence, limitations } = JSON.parse(review.implementation.packet);
  assert.match(evidence['candidate-2.completion'].join(' '), child);
  assert.match(evidence['candidate-2.completion'].join(' '), boundary);
  assert.equal(evidence['candidate-2.changes'], undefined);
  assert.ok(limitations.some(reason => reason.includes('Candidate 2')));
  const exported = await app.provider.exportReport({ ref });
  const markdown = await readFile(join(exported.folder, exported.files.find(name => name.endsWith('.md'))), 'utf8');
  assert.match(markdown, child);
  assert.match(markdown, boundary);
  const fileName = exported.files.find(name => name.endsWith('.audit.json'));
  const text = await readFile(join(exported.folder, fileName), 'utf8');
  const reopened = await app.provider.openReport({ fileName, text });
  assert.deepEqual((await app.provider.report({ ref: reopened.ref })).attempt, report.attempt);
  const imported = await app.provider.previewReviewTask({ ref: reopened.ref, profile: 'baseline', cwd: app.repository, implementation: true });
  assert.equal(JSON.parse(imported.implementation.packet).evidence.task, undefined);
  assert.match(imported.implementation.limitations.join(' '), /original task/);
});
