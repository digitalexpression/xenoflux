import test from 'node:test';
import assert from 'node:assert/strict';
import { createDemoProvider } from '../src/ui-demo.js';
import { listedSessionRow, sessionKeys, sessionPreview } from '../src/ui-session-rows.js';

test('Orbit previews bound messages and events, hide instructions and preserve unavailable measurements', () => {
  const events = [
    { kind: 'message', role: 'user', bodyStatus: 'included', body: '# AGENTS.md instructions' },
    { kind: 'message', role: 'user', bodyStatus: 'included', body: 'Which files changed?' },
    ...Array.from({ length: 60 }, () => ({ kind: 'tool-call', bodyStatus: 'included', body: 'private' })),
    { kind: 'message', role: 'assistant', bodyStatus: 'included', body: 'x'.repeat(2000) },
    { kind: 'message', role: 'assistant', label: 'Agent update', bodyStatus: 'included', body: 'private update' },
  ];
  const preview = sessionPreview({}, { status: 'partial', turns: [], metrics: { recordedSpanMs: null },
    sessionReplay: { sessions: [{ id: 'root', events }, { id: 'child', events }] } });
  assert.equal(preview.eventCount, events.length);
  assert.equal(preview.eventKinds.length, 50);
  assert.equal(preview.prompt, 'Which files changed?');
  assert.equal(preview.reply.length, 1200);
  assert.equal(preview.toolCount, 60);
  assert.equal(preview.tokens, undefined);
  assert.equal(preview.durationMs, undefined);
  assert.equal(preview.checkCount, undefined);
  assert.doesNotMatch(JSON.stringify(preview), /private|AGENTS/);
  const keys = sessionKeys();
  assert.equal(keys.groupPrompt(Buffer.from('<environment_context>metadata only')), undefined);
  assert.equal(keys.groupPrompt(Buffer.from('Read [REDACTED]')), undefined);
  const complete = sessionPreview({}, { status: 'ready', turns: [], metrics: {},
    sessionReplay: { sessions: [{ id: 'root', status: 'ready', limits: [], events }] } }, keys.groupPrompt);
  assert.equal(complete.promptGroup, keys.groupPrompt(Buffer.from('Which files changed?')));
  const listed = listedSessionRow({ title: 'Authorization: Bearer abcdef', workspace: '/private/path/app', modifiedAt: null },
    'opaque', 'copilot', 'default');
  assert.equal(listed.project, 'app');
  assert.equal(listed.timestamp, undefined);
  assert.match(listed.clientText, /Copilot/);
  assert.doesNotMatch(JSON.stringify(listed), /abcdef|private/);
});

test('Orbit demo pairs show run facts, retained samples and the actual selected vendor on both sides', async () => {
  const provider = createDemoProvider();
  const { sessions } = await provider.sessions();
  assert.deepEqual(new Set(sessions.map(row => row.vendor)), new Set(['codex', 'claude-code', 'copilot']));
  assert.ok((await provider.report({ ref: 'demo-run' })).overview.length);
  const row = sessions.find(row => row.vendor === 'claude-code');
  const other = sessions.find(candidate => candidate.vendor === 'copilot' && candidate.promptGroup === row.promptGroup);
  const { ref } = await provider.compareSessions({ left: row.key, right: other.key });
  const result = await provider.report({ ref });
  assert.deepEqual([result.a.nativeClient, result.b.nativeClient], ['claude-code', 'copilot']);
  assert.equal(result.association.basis, 'recorded');
  assert.equal(result.overview.find(fact => fact.name === 'Tool calls').a, String(row.toolCount));
  assert.ok(result.sessionHarness.a.contextSamples.length);
  const inspected = await provider.sessionInspection(await provider.inspectSession({ report: ref, side: 'b' }));
  assert.equal(inspected.client, other.vendor);
  assert.equal(inspected.replay.sessions[0].events.length, other.eventCount);
  const list = await provider.claudeSessions({ profile: 'Default' });
  const [left, right] = list.sessions.map(item => ({ client: list.client, token: item.token }));
  const same = await provider.report(await provider.importListedComparison({ left, right }));
  assert.deepEqual([same.a.nativeClient, same.b.nativeClient], ['claude-code', 'claude-code']);
  assert.notEqual(same.a.session, same.b.session);
});
