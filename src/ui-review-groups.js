// Independent reviewers over one frozen input. Each reviewer remains an ordinary
// review task; this module only plans, orders and presents them together.
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { UiError } from './ui-server.js';
import { privateDirectory, readJSON, record } from './metadata.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256 = /^[a-f0-9]{64}$/;
export const MAX_REVIEWERS = 4;
const digest = value => createHash('sha256').update(value).digest('hex');
const message = error => (error instanceof Error ? error.message : String(error)).slice(0, 1000);
const checkedId = id => {
  if (typeof id !== 'string' || !UUID.test(id)) throw new UiError(400, 'Review group ID is invalid.', 'invalid-review-group');
  return id.toLowerCase();
};
const within = (parent, child) => child === parent || child.startsWith(parent.endsWith('/') ? parent : `${parent}/`);
const overlaps = (a, b) => within(a, b) || within(b, a);
const LIVE = new Set(['queued', 'prepared', 'starting', 'running', 'waiting-for-user']);

/** Neutral summary of validated verdicts. It never votes or picks a winner. */
export function summarizeReviewers(reviewers) {
  const verdicts = reviewers.flatMap(row => row.recommendation ? [row.recommendation.verdict] : []);
  const pending = reviewers.filter(row => LIVE.has(row.status)).length;
  const status = new Set(verdicts).size > 1 ? 'disagree' : pending ? 'pending' : verdicts.length > 1 ? 'agree' : 'insufficient';
  return { status, pending, validated: verdicts.length, total: reviewers.length };
}

export function createUiReviewGroups({ store, reviewTasks }) {
  const previews = new Map(), starting = new Map(), live = new Map();
  let closing = false;

  async function groupsRoot(create = false) {
    const directory = await realpath(store.directory), root = join(directory, 'review-groups');
    await privateDirectory(root, create);
    return root;
  }
  async function readGroup(id) {
    const directory = join(await groupsRoot(), checkedId(id));
    await privateDirectory(directory);
    const group = await readJSON(join(directory, 'group.json'));
    if (group?.schemaVersion !== 1 || group.kind !== 'xfx-review-group' || group.id !== id.toLowerCase()
      || typeof group.sourceRef !== 'string' || !['implementation', 'harness'].includes(group.stage)
      || ![group.packetSha256, group.evidenceSha256, group.sourceEvidenceFingerprint].every(value => SHA256.test(value ?? ''))
      || !Array.isArray(group.reviewers) || group.reviewers.length < 2 || group.reviewers.length > MAX_REVIEWERS
      || group.reviewers.some(row => !UUID.test(row?.id ?? '') || typeof row.profile !== 'string' || typeof row.cwd !== 'string')
      || new Set(group.reviewers.map(row => row.id)).size !== group.reviewers.length)
      throw new Error('Review group record is invalid');
    return group;
  }

  async function preview({ ref, reviewers, ...shared } = {}) {
    if (!Array.isArray(reviewers) || reviewers.length < 2 || reviewers.length > MAX_REVIEWERS
      || reviewers.some(row => !row || typeof row !== 'object' || Array.isArray(row)))
      throw new UiError(400, `Choose 2 to ${MAX_REVIEWERS} reviewers.`, 'invalid-reviewers');
    const { implementation, implementationReviewId, prompt, priorities, includeCheckOutput, timeoutMs } = shared;
    if (implementation !== true && implementationReviewId === undefined)
      throw new UiError(400, 'Several reviewers can judge the implementations or the harness.', 'invalid-review-stage');
    const stage = implementation ? 'implementation' : 'harness', groupId = randomUUID();
    const views = [], members = [];
    for (const [index, { profile, client, cwd, execution }] of reviewers.entries()) {
      try {
        const view = await reviewTasks.previewReviewTask({ ref, profile, client, cwd, execution,
          implementation, implementationReviewId, prompt, priorities, includeCheckOutput, timeoutMs });
        members.push({ ...reviewTasks.takePreview(view.previewToken), groupId });
        views.push(view);
      } catch (error) {
        if (error instanceof UiError) throw new UiError(error.status, `Reviewer ${index + 1}: ${error.message}`, error.code);
        throw error;
      }
    }
    const [first] = members;
    if (members.some(row => ['reportMarkdownSha256', 'inputReportSha256', 'inputFingerprint', 'originalFingerprint', 'prompt']
      .some(key => row[key] !== first[key])))
      throw new UiError(409, 'The evidence changed while the reviewers were prepared. Preview again.', 'review-source-changed');
    previews.set(groupId, { ref, stage, members });
    while (previews.size > 5) previews.delete(previews.keys().next().value);
    return { ready: true, previewToken: groupId, stage, title: first.sourceTitle, packetSha256: first.reportMarkdownSha256,
      reviewers: views.map((view, index) => ({ ...view,
        waitsFor: members.slice(0, index).flatMap((row, earlier) => overlaps(row.cwd, members[index].cwd) ? [earlier + 1] : []) })) };
  }

  async function launch(id, ref) {
    const prepared = previews.get(id);
    if (!prepared) throw new UiError(409, 'This review preview expired. Review the inputs again before Start.', 'review-preview-stale');
    if (ref !== prepared.ref) throw new UiError(409, 'This preview belongs to a different report.', 'review-preview-stale');
    for (const member of prepared.members) await reviewTasks.acceptPreview(member);
    if (closing) throw new UiError(409, 'The app is stopping. Start it again before reviewing.', 'stopping');
    const [first] = prepared.members;
    const group = { schemaVersion: 1, kind: 'xfx-review-group', id, stage: prepared.stage, sourceRef: ref, title: first.sourceTitle,
      createdAt: new Date().toISOString(), sourceEvidenceFingerprint: first.originalFingerprint,
      packetSha256: first.reportMarkdownSha256, evidenceSha256: first.inputReportSha256,
      ...(first.implementationReviewId ? { implementationReviewId: first.implementationReviewId } : {}),
      reviewers: prepared.members.map(row => ({ id: row.id, profile: row.profile.profileName, client: row.profile.client ?? 'codex',
        cwd: row.cwd, execution: row.execution, outcome: null })) };
    const directory = join(await groupsRoot(true), id);
    await mkdir(directory, { mode: 0o700 });
    let writes = Promise.resolve();
    const save = () => {
      const snapshot = structuredClone(group);
      writes = writes.catch(() => {}).then(() => record(join(directory, 'group.json'), snapshot));
      return writes;
    };
    await save();
    previews.delete(id);
    const work = { group, save, states: new Map(group.reviewers.map(row => [row.id, 'queued'])), starts: new Map() };
    live.set(id, work);
    const runs = [];
    for (const [index, member] of prepared.members.entries()) {
      const earlier = runs.filter((_, position) => overlaps(prepared.members[position].cwd, member.cwd));
      runs.push(Promise.all(earlier).then(() => runMember(work, group.reviewers[index], member)));
    }
    work.done = Promise.all(runs).then(() => writes.catch(() => {})).finally(() => live.delete(id));
    return { id };
  }
  async function runMember(work, reviewer, member) {
    try {
      if (reviewer.outcome) return;
      if (closing) throw new Error('The app stopped before this reviewer started.');
      work.states.set(reviewer.id, 'starting');
      const started = reviewTasks.startReviewTask({ ref: work.group.sourceRef, previewToken: member.id }, member);
      work.starts.set(reviewer.id, started);
      await started;
      await reviewTasks.reviewTaskSettled(reviewer.id);
    } catch (error) {
      // A reviewer that got as far as its own task record explains itself there.
      reviewer.outcome = { status: 'not-started', reason: message(error) };
      await work.save().catch(() => {});
    } finally { work.states.set(reviewer.id, 'settled'); }
  }

  async function start({ ref, previewToken } = {}) {
    const id = checkedId(previewToken);
    if (starting.has(id)) {
      const current = starting.get(id);
      if (current.ref !== ref) throw new UiError(409, 'This review group is bound to a different report.', 'review-task-source-mismatch');
      return current.operation;
    }
    const operation = (async () => {
      let existing;
      try { existing = await readGroup(id); }
      catch (error) {
        if (error.code !== 'ENOENT') throw new UiError(409, 'This review group already exists but its saved state is unusable. Its files were preserved.', 'review-group-uncertain');
      }
      if (existing && existing.sourceRef !== ref) throw new UiError(409, 'This review group is bound to a different report.', 'review-task-source-mismatch');
      return existing ? { id } : launch(id, ref);
    })();
    starting.set(id, { ref, operation });
    try { return await operation; } finally { starting.delete(id); }
  }

  async function reviewerView(group, reviewer, index) {
    const work = live.get(group.id), state = work?.states.get(reviewer.id);
    const base = { id: reviewer.id, number: index + 1, profile: reviewer.profile, client: reviewer.client, cwd: reviewer.cwd,
      execution: reviewer.execution, recommendation: null, note: null, error: null, pendingRequests: 0, hasTask: false };
    let task = null;
    try { task = await reviewTasks.reviewTask({ id: reviewer.id }); }
    catch (error) { if (error.code !== 'review-task-not-found') return { ...base, status: 'uncertain', error: message(error) }; }
    if (!task) {
      const outcome = reviewer.outcome;
      if (outcome) return { ...base, status: outcome.status, error: outcome.reason };
      if (state === 'queued' || state === 'starting') return { ...base, status: state };
      return { ...base, status: 'not-started', error: 'No start was recorded. The app session that owned this review is not managing it here.' };
    }
    // The task directory exists briefly before its first record. This controller still owns that Start.
    if (state === 'starting' && task.status === 'uncertain') return { ...base, status: 'starting' };
    if (task.groupId !== group.id || task.sourceEvidenceFingerprint !== group.sourceEvidenceFingerprint
      || task.implementationReviewId !== group.implementationReviewId || task.profile !== reviewer.profile
      || task.client !== reviewer.client || task.cwd !== reviewer.cwd)
      return { ...base, status: 'uncertain', error: 'The saved task does not match this reviewer. Its verdict was excluded.' };
    const assessment = task[group.stage];
    const sameInput = assessment?.packet && digest(assessment.packet) === group.packetSha256;
    return { ...base, status: task.status, hasTask: true, error: task.error, pendingRequests: task.pendingRequests.length,
      recommendation: sameInput ? assessment.recommendation : null,
      note: !assessment ? null : sameInput ? assessment.note : 'This reviewer’s frozen input changed or is unavailable.' };
  }
  async function read({ id } = {}) {
    id = checkedId(id);
    let group;
    try { group = await readGroup(id); }
    catch (error) {
      if (error.code === 'ENOENT') throw new UiError(404, 'This review group has not been recorded.', 'review-group-not-found');
      throw new UiError(409, 'The saved review group is unreadable. Its reviews remain listed on the comparison.', 'review-group-uncertain');
    }
    const reviewers = await Promise.all(group.reviewers.map((row, index) => reviewerView(group, row, index)));
    return { id, stage: group.stage, title: group.title, sourceRef: group.sourceRef, createdAt: group.createdAt,
      packetSha256: group.packetSha256, ...(group.implementationReviewId ? { implementationReviewId: group.implementationReviewId } : {}),
      reviewers, agreement: summarizeReviewers(reviewers) };
  }
  async function cancel({ id, reviewerId } = {}) {
    id = checkedId(id); reviewerId = checkedId(reviewerId);
    const work = live.get(id), group = work?.group ?? await readGroup(id).catch(() => null);
    const reviewer = group?.reviewers.find(row => row.id === reviewerId);
    if (!reviewer) throw new UiError(404, 'This reviewer is not part of the group.', 'review-group-not-found');
    // Historical records cannot authorize stopping work in another group.
    if (!work) return read({ id });
    if (work.states.get(reviewerId) === 'queued' && !reviewer.outcome) {
      reviewer.outcome = { status: 'cancelled', reason: 'Cancelled before this reviewer started.' };
      await work.save();
      return read({ id });
    }
    await work.starts.get(reviewerId)?.catch(() => {});
    try { await reviewTasks.cancelReviewTask({ id: reviewerId }); }
    catch (error) { if (error.code !== 'review-task-not-found') throw error; }
    return read({ id });
  }
  async function summaries(evidenceFingerprint) {
    let names;
    try { names = await readdir(await groupsRoot()); }
    catch (error) { if (error.code === 'ENOENT') return []; throw error; }
    const groups = [];
    for (const name of names) {
      if (!UUID.test(name)) continue;
      const group = await readGroup(name).catch(() => null); // Unreadable records stay in place.
      if (group?.sourceEvidenceFingerprint === evidenceFingerprint)
        groups.push({ id: group.id, stage: group.stage, createdAt: group.createdAt, reviewers: group.reviewers.map(row => row.profile) });
    }
    return groups.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  /** Reviewers still waiting for a workspace. Started ones are reported by their own task. */
  const activeJobs = () => [...live.values()].flatMap(({ group, states }) => group.reviewers
    .filter(row => states.get(row.id) === 'queued' && !row.outcome)
    .map(row => ({ id: row.id, kind: 'review', task: group.title, profiles: [row.profile],
      href: `/reports/${encodeURIComponent(group.sourceRef)}/reviews?group=${group.id}` })));
  async function close() {
    closing = true;
    await Promise.allSettled([...starting.values()].map(item => item.operation));
    await Promise.allSettled([...live.values()].map(work => work.done));
  }
  return { preview, start, read, cancel, summaries, activeJobs, close };
}
