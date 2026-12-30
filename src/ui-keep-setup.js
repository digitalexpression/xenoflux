import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { auditTemporaryRequest } from './audit-temporary.js';
import { validateProfileComparisonDefaults } from './profile-comparison-defaults.js';
import { PROFILE_CLIENTS } from './profiles.js';
import { redactValue } from './redact.js';
import { UiError } from './ui-server.js';

const STOCK_ID = { codex: 'default', 'claude-code': 'default-claude-code', copilot: 'default-copilot' };
const PLAN_AGE_MS = 15 * 60_000;
const stale = () => new UiError(409, 'The setup choice or profile changed. Review a new preview before applying.', 'keep-setup-changed');

export function createUiKeepSetup({ store, runs, comparisonFor, subjectOf, decisions, copyPlan, copyApply, createPlan, createApply }) {
  const plans = new Map();

  async function resolveChoice(ref) {
    if (typeof ref !== 'string' || !ref) throw new UiError(400, 'Choose a comparison report.', 'invalid-report-ref');
    const { value, execution: localId } = await comparisonFor(ref);
    const { subject } = subjectOf(value);
    const { setup: side, revision } = await decisions.read(subject);
    if (!['a', 'b'].includes(side))
      throw new UiError(422, 'Save setup A or B in Your choices before keeping it.', 'keep-setup-choice-required');
    const run = side === 'a' ? subject.left : subject.right;
    const client = run.clientIdentity?.client ?? run.profile?.client ?? 'codex';
    if (!PROFILE_CLIENTS.includes(client) || run.status === 'not-started')
      throw new UiError(422, 'The chosen side has no supported profile evidence.', 'keep-setup-source-unavailable');

    const data = await store.read();
    const profileId = run.profile?.profileId ?? run.profile?.id;
    const profiles = data.profiles.filter(profile => (profile.client ?? 'codex') === client && profile.native);
    const stock = profileId === STOCK_ID[client];
    const source = stock ? 'Default' : profiles.find(profile => profile.id === profileId)?.name ?? null;
    const targets = source ? profiles.filter(profile => profile.id !== profileId).map(({ name }) => ({ name })) : [];
    const limitations = [];
    if (!source) limitations.push('The original profile is unavailable. Its current settings cannot be copied.');
    else limitations.push('Selected files and settings come from the profile as it is today. The comparison does not store a copy of that profile.');
    if (source && client === 'codex') limitations.push('Configure approvals, sandbox access and command rules separately in Codex.');

    let comparisonDefaults = null;
    if (localId) {
      try {
        const { request } = await runs.runInputs(localId);
        const temporary = request.temporary?.[side];
        const settings = request.execution?.[side] ?? {};
        const execution = Object.fromEntries(['model', 'reasoningEffort', 'route'].filter(key => settings[key] !== undefined)
          .map(key => [key, settings[key]]));
        const retained = run.comparisonConditions;
        const recordedExecution = retained?.requestedExecution ?? run.profile?.execution ?? {};
        if ((request.clients?.[side] ?? 'codex') === client
          && ['model', 'reasoningEffort', 'route'].every(key => execution[key] === recordedExecution[key])
          && isDeepStrictEqual(auditTemporaryRequest(temporary), retained?.requestedTemporary)
          && (Object.keys(execution).length || temporary))
          comparisonDefaults = validateProfileComparisonDefaults({ execution, temporary }, client);
      } catch { /* Missing or ambiguous private inputs cannot be kept. */ }
    }
    if (comparisonDefaults && !isDeepStrictEqual(comparisonDefaults, redactValue(comparisonDefaults))) {
      comparisonDefaults = null;
      limitations.push('The temporary settings appear to contain credentials. They cannot be saved as profile defaults.');
    } else if (!comparisonDefaults) limitations.push('No verified temporary comparison settings are available to save as a profile.');
    if (comparisonDefaults?.temporary?.outputMode)
      limitations.push('Command output mode still requires a compatible wrapper in the project.');
    if (comparisonDefaults)
      limitations.push('Saved comparison settings are editable when you select this profile for a new comparison.');
    return { subject, revision, profileId, side, source, client, targets, comparisonDefaults, limitations };
  }

  function identity({ subject, revision, profileId, side, source, client, comparisonDefaults }) {
    return { sides: [subject.left.id, subject.right.id], revision, profileId, side, source, client, comparisonDefaults };
  }

  function remember(planToken, ref, destination, mode, choice) {
    for (const [key, plan] of plans) if (plan.expires < Date.now()) plans.delete(key);
    if (plans.size >= 100) plans.delete(plans.keys().next().value);
    const token = randomUUID();
    plans.set(token, { ref, destination, mode, planToken, choice: identity(choice), expires: Date.now() + PLAN_AGE_MS });
    return token;
  }

  async function recheck({ ref, side, planToken }, destination, mode) {
    const saved = plans.get(planToken);
    if (!saved || saved.ref !== ref || saved.expires < Date.now() || (side !== undefined && saved.choice.side !== side) || saved.destination !== destination || saved.mode !== mode)
      throw stale();
    const choice = await resolveChoice(ref);
    if (plans.get(planToken) !== saved || saved.expires < Date.now()
      || !isDeepStrictEqual(saved.choice, identity(choice))) throw stale();
    if (mode === 'copy' && !choice.targets.some(profile => profile.name === destination)) throw stale();
    plans.delete(planToken);
    return { choice, innerToken: saved.planToken };
  }

  return {
    async candidate({ ref } = {}) {
      const { side, source, client, targets, comparisonDefaults: temporary, limitations } = await resolveChoice(ref);
      return { side, source, client, targets, temporary, limitations };
    },
    async copy({ ref, side, target } = {}) {
      const choice = await resolveChoice(ref);
      if (choice.side !== side) throw stale();
      if (!choice.targets.some(profile => profile.name === target))
        throw new UiError(400, 'Choose a different managed profile using the same client.', 'invalid-keep-setup-target');
      const plan = await copyPlan({ target, from: choice.source });
      const planToken = remember(plan.planToken, ref, target, 'copy', choice);
      return { ...plan, planToken, limitations: choice.limitations };
    },
    async copyApply({ ref, side, target, planToken, items, manualItems } = {}) {
      const { choice, innerToken } = await recheck({ ref, side, planToken }, target, 'copy');
      return copyApply({ target, from: choice.source, planToken: innerToken, items, manualItems });
    },
    async preview({ ref, side, name } = {}) {
      const choice = await resolveChoice(ref);
      if (choice.side !== side) throw stale();
      if (!choice.comparisonDefaults) throw new UiError(422, 'No verified temporary settings could be restored from this comparison.', 'keep-setup-no-defaults');
      const plan = await createPlan({ name, from: choice.source ?? undefined, client: choice.client });
      const planToken = remember(plan.planToken, ref, name, 'create', choice);
      return { ...plan, planToken, title: `Create ${name} with comparison settings`,
        intro: choice.source ? `Save the settings below. You can also select items from ${choice.source} to copy.`
          : 'Save the settings below in a new profile.',
        comparisonDefaults: choice.comparisonDefaults, limitations: choice.limitations };
    },
    async apply({ ref, side, name, planToken, items, manualItems } = {}) {
      const { choice, innerToken } = await recheck({ ref, side, planToken }, name, 'create');
      const { source, client, comparisonDefaults } = choice;
      return createApply({ name, from: source ?? undefined, client, planToken: innerToken, items, manualItems }, { comparisonDefaults });
    },
  };
}
