import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeRunCompletion, completionFactsText } from '../src/audit-completion.js';
import { buildAuditCheckEvidence } from '../src/audit-check-evidence.js';
import { buildAuditComparisonConditions } from '../src/audit-conditions.js';

test('Copilot step completion cannot establish that the submitted task finished', () => {
  const run = { source: { kind: 'copilot-sdk-stdio', threadId: 'root' },
    turns: [{ agentId: 'root', status: 'completed' }], warnings: ['autonomous-input-required'] };
  assert.equal(summarizeRunCompletion(run).mainTurn, 'unknown');
  run.outcome = { task: { nativeTurnStatus: 'interrupted' } };
  assert.equal(summarizeRunCompletion(run).mainTurn, 'failed');
  run.outcome.task.nativeTurnStatus = 'completed';
  assert.equal(summarizeRunCompletion(run).mainTurn, 'completed');
  run.capture = { shutdown: { nativeAbortedIdle: true } };
  assert.equal(summarizeRunCompletion(run).mainTurn, 'failed');
});

test('lack of child visibility does not establish that delegation stopped or never happened', () => {
  const run = { outcome: { nativeTurnStatus: 'completed' }, agents: [{ id: 'main', parentId: null }],
    execution: { status: 'exited', exitCode: 0 }, capture: { status: 'partial' } };
  const facts = summarizeRunCompletion(run);
  assert.equal(facts.mainTurn, 'completed');
  assert.equal(facts.delegatedWork.state, 'unknown');
  assert.equal(facts.shutdown, 'unknown');
  assert.equal(facts.snapshot, 'unavailable');
  assert.ok(completionFactsText(facts).includes('Delegated work completion is unknown.'));
});

test('a linked child without terminal evidence remains unconfirmed even without a warning', () => {
  const facts = summarizeRunCompletion({ outcome: { nativeTurnStatus: 'completed' },
    agents: [{ id: 'main' }, { id: 'child', parentId: 'main' }],
    capture: { capabilities: { childHydration: 'partial' } },
    workspace: { taskEnd: { fingerprint: 'snapshot', timing: 'task-end', captureComplete: true } } });
  assert.deepEqual(facts.delegatedWork, { state: 'unconfirmed', unconfirmedCount: 1 });
  assert.equal(facts.snapshot, 'unverified');
});

test('selected checks distinguish failure, confirmed skip and missing results', () => {
  const checks = [
    { name: 'failure', argv: ['false'] },
    { name: 'skipped', argv: ['true'] },
    { name: 'missing', argv: ['true'] },
  ];
  const results = [{ name: 'failure', status: 'failed', exitCode: 1 }];
  const run = { outcome: { nativeTurnStatus: 'completed' }, checks: results,
    comparisonConditions: buildAuditComparisonConditions({ spec: { checks } }),
    checkEvidence: buildAuditCheckEvidence({ checks, results }),
  };
  run.checkEvidence.records.pop();
  const facts = summarizeRunCompletion(run);
  assert.deepEqual(facts.checks, ['failed', 'skipped', 'unavailable']);
  assert.ok(completionFactsText(facts).includes('Verification checks: 1 failed, 1 skipped, 1 unavailable.'));
  assert.ok(completionFactsText(summarizeRunCompletion(run, { selectedChecks: [] })).includes('No verification checks selected.'));
});
