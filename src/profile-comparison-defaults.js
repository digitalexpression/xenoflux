import { validateExecution } from './audit-spec.js';
import { requireAuditTemporarySupport, validateAuditTemporary } from './audit-temporary.js';

/** Reusable comparison inputs carry no native configuration or approval grants. */
export function validateProfileComparisonDefaults(value, client) {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some(key => key !== 'execution' && key !== 'temporary'))
    throw new Error('Unsupported profile comparison defaults');
  const execution = validateExecution(value.execution) ?? {};
  if (execution.permissionMode !== undefined || (execution.route !== undefined && client !== 'copilot'))
    throw new Error('Unsupported execution setting in profile comparison defaults');
  const temporary = validateAuditTemporary(value.temporary);
  requireAuditTemporarySupport({ temporary }, { client });
  if (!Object.keys(execution).length && !temporary) throw new Error('Choose a comparison setting to keep');
  return { execution, ...(temporary ? { temporary } : {}) };
}
