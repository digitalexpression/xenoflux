import { createHash } from 'node:crypto';

const workflows = {
  solo: 'Complete this task yourself. Do not delegate work to subagents.',
  delegated: 'Delegate a distinct part of the task to a subagent if the client and its permissions allow it. Review its result before completing the task.',
};
const workflowMode = value => typeof value === 'string' && Object.hasOwn(workflows, value);
const outputMode = value => value === 'conventional' || value === 'compact';
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function validateAuditTemporary(value) {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some(key => !['instructions', 'workflow', 'outputMode'].includes(key)))
    throw new Error('Invalid or unsupported temporary setup field');
  const { instructions, workflow, outputMode: mode } = value;
  if (instructions !== undefined && (typeof instructions !== 'string' || !instructions.trim()
    || Buffer.byteLength(instructions) > 8192
    || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(instructions.replace(/[\t\n\r]/g, ''))))
    throw new Error('Temporary instructions must be nonempty visible text of at most 8 KiB');
  if (workflow !== undefined && !workflowMode(workflow)) throw new Error('Choose solo or delegated workflow guidance');
  if (mode !== undefined && !outputMode(mode)) throw new Error('Choose conventional or compact command output');
  return Object.keys(value).length
    ? { ...(instructions !== undefined ? { instructions } : {}), ...(workflow !== undefined ? { workflow } : {}),
      ...(mode !== undefined ? { outputMode: mode } : {}) }
    : undefined;
}

export function requireAuditTemporarySupport(selection, profile) {
  if (selection.temporary?.outputMode !== undefined && (profile.client ?? 'codex') !== 'codex')
    throw Object.assign(new Error('Temporary command output mode is supported only by Codex CLI.'),
      { code: 'temporary-output-mode-unsupported' });
}

export function auditTemporaryRequest(temporary) {
  return temporary && {
    ...(temporary.instructions !== undefined ? { instructionsFingerprint: digest(temporary.instructions) } : {}),
    ...(temporary.workflow !== undefined ? { workflow: temporary.workflow } : {}),
    ...(temporary.outputMode !== undefined ? { outputMode: temporary.outputMode } : {}),
  };
}

export function projectAuditTemporaryRequest(value) {
  const { instructionsFingerprint, workflow, outputMode: mode } = value ?? {};
  const fields = {
    ...(typeof instructionsFingerprint === 'string' && /^[a-f0-9]{64}$/.test(instructionsFingerprint) ? { instructionsFingerprint } : {}),
    ...(workflowMode(workflow) ? { workflow } : {}),
    ...(outputMode(mode) ? { outputMode: mode } : {}),
  };
  return Object.keys(fields).length ? fields : undefined;
}

export function taskWithTemporaryGuidance(task, temporary) {
  const { instructions, workflow } = temporary ?? {};
  return task + (instructions ? '\n\nInstructions for this side\n\n' + instructions : '')
    + (workflow ? '\n\nWorkflow guidance for this side\n\n' + workflows[workflow] : '');
}
