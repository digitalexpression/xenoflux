import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { freezeAuditComparisonEvidence } from './audit-explanation.js';
import { retainedAuditSelectionOptions } from './audit-selection.js';
import { privateDirectory, readJSON, record } from './metadata.js';
import { UiError } from './ui-server.js';

const CHOICES = new Set(['a', 'b', 'neither', 'unclear', 'undecided']);
const EMPTY = { code: 'undecided', setup: 'undecided', rationale: '', revision: 0 };
const text = value => typeof value === 'string' && value.length ? value : null;

export function comparisonKey(subject) {
  const { kind, left, right, selection, comparisonId } = subject ?? {};
  if (kind !== 'audit-comparison' || !text(left?.id) || !text(right?.id))
    throw new UiError(422, 'Decisions require a report with two identified sides.', 'unsupported-decision-source');
  const side = run => {
    const core = freezeAuditComparisonEvidence(run);
    const patch = run.workspace?.taskEnd?.patchContent;
    // Export can omit the patch body and still retain its digests.
    return [run.id, text(run.profile?.profileId ?? run.profile?.id ?? run.profileId),
      core.binding, core.fingerprint ?? null, text(patch?.isolatedPatchSha256 ?? patch?.sourcePatchSha256), text(patch?.textSha256)];
  };
  const declarations = retainedAuditSelectionOptions(selection);
  return createHash('sha256').update(JSON.stringify([
    'ui-comparison-decision-v1', text(comparisonId), side(left), side(right),
    declarations.taskAssociation?.taskId ?? null, [...(declarations.declaredVariables ?? [])].sort(),
  ])).digest('hex');
}

function validDecision({ code, setup, rationale, revision }) {
  return CHOICES.has(code) && CHOICES.has(setup) && typeof rationale === 'string' && rationale.length <= 2000
    && Number.isSafeInteger(revision) && revision >= 0;
}

export function createUiDecisions(store) {
  const directory = join(store.directory, 'ui-decisions');

  async function load(key) {
    try {
      await privateDirectory(store.directory);
      await privateDirectory(directory);
      const { schemaVersion, code, setup, rationale, revision } = await readJSON(join(directory, `${key}.json`));
      const decision = { code, setup, rationale, revision };
      if (schemaVersion !== 1 || !validDecision(decision) || revision === 0) throw new Error('Invalid decision data');
      return decision;
    } catch (error) {
      if (error.code === 'ENOENT') return { ...EMPTY };
      throw new UiError(500, 'Couldn’t read this local decision.', 'decision-read-failed');
    }
  }

  return {
    read(subject) { return load(comparisonKey(subject)); },
    async save(subject, { code, setup, rationale = '', revision }) {
      const input = { code, setup, rationale, revision };
      if (!validDecision(input) || revision === Number.MAX_SAFE_INTEGER)
        throw new UiError(400, 'Choose a code and setup decision, with up to 2,000 characters for your reasoning.', 'invalid-decision');
      const key = comparisonKey(subject);
      const deadline = Date.now() + 5000;
      while (true) {
        try {
          return await store.withLock(async () => {
            const current = await load(key);
            if (current.revision !== revision)
              throw new UiError(409, 'This decision changed. Refresh the report before saving again.', 'decision-stale');
            await privateDirectory(directory, true);
            const decision = { ...input, revision: revision + 1 };
            await record(join(directory, `${key}.json`), { schemaVersion: 1, ...decision });
            return decision;
          });
        } catch (error) {
          if (error instanceof UiError) throw error;
          if (!error.message.startsWith('Store is locked:'))
            throw new UiError(500, 'Couldn’t save this local decision.', 'decision-save-failed');
          if (Date.now() >= deadline)
            throw new UiError(409, 'Local storage is busy. Try saving again.', 'decision-busy');
          await delay(25);
        }
      }
    },
  };
}
