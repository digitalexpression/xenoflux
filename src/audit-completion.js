import { freezeAuditComparisonEvidence } from './audit-explanation.js';
import { normalizeAuditCheckEvidence } from './audit-check-evidence.js';

const list = value => Array.isArray(value) ? value : [];
const checkStates = ['passed', 'failed', 'timeout', 'cancelled', 'recovery-required', 'spawn-failed', 'output-limit'];
const preflightRefusals = new Set([
  'startup-command-sandbox-unavailable', 'requested-permission-unconfirmed',
  'requested-approval-reviewer-unconfirmed', 'requested-execution-unconfirmed',
]);

/** Separate observed execution, verification, and capture boundaries for one side. */
export function summarizeRunCompletion(value, { selectedChecks } = {}) {
  const run = value ?? {};
  const core = freezeAuditComparisonEvidence(run);
  const verification = core.verification;
  const checkResults = list(verification.checks).filter(check => check.origin === 'runner-check');
  // Older comparisons treated Copilot's last assistant step as the
  // submission result even when the SDK explicitly reported an abort.
  const aborted = run.source?.kind === 'copilot-sdk-stdio' && run.capture?.shutdown?.nativeAbortedIdle === true;
  const nativeCompletion = aborted ? 'failed'
    : ['completed', 'failed'].includes(verification.nativeCompletion) ? verification.nativeCompletion : 'unknown';
  const nativeActivity = nativeCompletion !== 'unknown' || list(run.turns).length > 0 || checkResults.length > 0;
  const captureErrors = [...list(run.capture?.errors), ...list(run.captureCheckpoint?.capture?.errors)];
  const refused = !nativeActivity && captureErrors.some(error => preflightRefusals.has(error?.code));
  const mainTurn = run.status === 'not-started' || refused ? 'not-started' : nativeCompletion;

  const children = list(run.agents).filter(agent => agent?.parentId != null);
  const childCoverage = run.capture?.capabilities?.childHydration;
  const knownOpen = children.filter(agent => agent.terminal === false
    || (agent.terminal !== true && ['partial', 'available'].includes(childCoverage))).length;
  const incompleteChild = knownOpen > 0 || list(run.warnings).some(warning => (warning?.code ?? warning) === 'linked-child-incomplete');
  const hasCompletedChildren = children.length > 0 && children.every(agent => agent.terminal === true);
  const delegatedWork = mainTurn === 'not-started' ? { state: 'not-applicable' }
    : incompleteChild ? { state: 'unconfirmed', ...(knownOpen > 0 ? { unconfirmedCount: knownOpen } : {}) }
      : childCoverage === 'no-linked-children' && core.coverage.agents === 'complete' ? { state: 'none-observed' }
        : childCoverage === 'available' && hasCompletedChildren ? { state: 'confirmed' } : { state: 'unknown' };

  const taskEnd = run.workspace?.taskEnd ?? run.outcome?.taskEndWorkspace ?? run.taskEnd;
  const snapshot = !taskEnd?.fingerprint ? 'unavailable'
    : taskEnd.captureComplete === true && taskEnd.timing === 'task-end' && !incompleteChild ? 'verified' : 'unverified';
  const stopped = run.execution?.processGroupStopped ?? run.capture?.shutdown?.groupTerminated;
  const shutdown = stopped === true ? 'confirmed' : stopped === false || run.phase === 'process-shutdown' ? 'unconfirmed' : 'unknown';
  const recipes = selectedChecks ?? run.comparisonConditions?.checkRecipes ?? core.conditions?.checkRecipes;
  const checkRecords = normalizeAuditCheckEvidence(run)?.records ?? [];
  const checks = Array.isArray(recipes) ? recipes.map(recipe => {
    const result = checkResults.find(check => check.name === recipe.name);
    if (checkStates.includes(result?.status)) return result.status;
    if (result?.status === 'not-run' || result?.status === 'skipped' || mainTurn === 'not-started') return 'skipped';
    if (result) return 'unavailable';
    const retained = checkRecords.find(check => check.name === recipe.name);
    return retained?.execution?.status === 'not-run' ? 'skipped' : 'unavailable';
  }) : checkResults.map(check => checkStates.includes(check.status) ? check.status : 'unavailable');
  const coverage = run.capture?.status ?? verification.capture?.status;
  const inputRequired = list(run.warnings).some(warning => (warning?.code ?? warning) === 'autonomous-input-required');
  return { mainTurn, delegatedWork, shutdown, snapshot, checks, selectionKnown: Array.isArray(recipes), coverage, inputRequired };
}

export function completionFactsText({ mainTurn, delegatedWork, shutdown, snapshot, checks, selectionKnown, coverage, inputRequired }) {
  const turnText = {
    completed: 'Main turn completed.', failed: 'Main turn failed or stopped.',
    'not-started': 'Model task did not start.', unknown: 'Main turn completion was not recorded.',
  }[mainTurn];
  const delegated = {
    unconfirmed: delegatedWork.unconfirmedCount
      ? `Completion is unconfirmed for ${delegatedWork.unconfirmedCount} delegated ${delegatedWork.unconfirmedCount === 1 ? 'agent' : 'agents'}.`
      : 'Delegated work completion is unconfirmed.',
    unknown: 'Delegated work completion is unknown.',
    confirmed: 'Completion was recorded for the linked agents.',
    'none-observed': 'No delegated agents were recorded within the observed coverage.',
  }[delegatedWork.state];
  const checkCounts = [...new Set(checks)].map(status => `${checks.filter(value => value === status).length} ${status}`);
  const checkText = checks.length ? `Verification checks: ${checkCounts.join(', ')}.`
    : selectionKnown ? 'No verification checks selected.' : 'Runner check results were not recorded.';
  const checkBoundary = snapshot === 'unverified' && checks.some(status => status === 'passed' || status === 'failed')
    ? 'Checks describe the captured files. The task-end boundary is unverified.' : null;
  return [turnText, delegated,
    inputRequired ? 'An action needed human input and was blocked in autonomous mode.' : null,
    shutdown === 'confirmed' ? 'Owned process group stopped.' : shutdown === 'unconfirmed' ? 'Process-group shutdown is unconfirmed.' : 'Process-group shutdown was not recorded.',
    snapshot === 'verified' ? 'Task-end snapshot verified.' : snapshot === 'unverified' ? 'Task-end snapshot boundary unverified.' : 'Task-end snapshot unavailable.',
    checkText, checkBoundary,
    coverage === 'partial' ? 'Some execution evidence is missing.' : coverage === 'unavailable' ? 'Execution evidence was unavailable.' : null,
  ].filter(Boolean);
}
