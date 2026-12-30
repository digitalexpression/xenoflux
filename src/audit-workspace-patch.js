import { createHash } from 'node:crypto';
import { redactText } from './redact.js';

export const MAX_AUDIT_WORKSPACE_PATCH_BYTES = 256 * 1024;
const SHA256 = /^[0-9a-f]{64}$/;
const GIT_OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const SOURCE_BASIS = 'source-baseline-to-task-end';
export const IMPLEMENTATION_PATCH_BASIS = 'post-setup-to-task-end';
const OMIT_REASONS = new Set(['binary-content', 'size-limit', 'invalid-utf8', 'unsafe-redaction', 'no-changes', 'source-baseline-unavailable', 'recorded-content-not-included', 'task-isolation-unavailable']);
const MAX_TEST_PATHS = 64;

const isTestPath = path => /(?:^|\/)(?:__tests__|tests?|specs?|src\/(?:androidTest|test)|test-support)(?:\/|$)/i.test(path)
  || /(?:\.(?:test|spec)\.[^/]+|(?:Test|Tests|Spec|Specs)\.(?:swift|kt|java)|(?:^|\/)test_[^/]+\.py|_test\.(?:go|py|rb))$/.test(path);

function sha256(value) { return createHash('sha256').update(value).digest('hex'); }

function redactUnifiedDiff(text) {
  const lines = text.split('\n');
  let inHunk = false;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (/^(?:diff --git |diff --cc |diff --combined )/.test(line)) { inHunk = false; lines[index] = redactText(line, 'task-end.patch'); continue; }
    if (/^@{2,3} /.test(line)) { inHunk = true; lines[index] = redactText(line, 'task-end.patch'); continue; }
    if (!inHunk || ![' ', '+', '-'].includes(line[0])) { lines[index] = redactText(line, 'task-end.patch'); continue; }
    const prefix = line[0], payload = line.slice(1);
    const privateKeyStart = /-----BEGIN(?: [A-Z0-9]+)? PRIVATE KEY-----/.exec(payload);
    if (privateKeyStart) {
      const endPattern = /-----END(?: [A-Z0-9]+)? PRIVATE KEY-----/;
      let end = index;
      for (; end < lines.length; end++) {
        const candidate = lines[end];
        if (![' ', '+', '-'].includes(candidate[0])) break;
        if (endPattern.test(candidate.slice(1))) { end++; break; }
      }
      const before = payload.slice(0, privateKeyStart.index);
      lines[index] = `${prefix}${before}[REDACTED PRIVATE KEY]`;
      for (let row = index + 1; row < end; row++) lines[row] = `${lines[row][0]}[REDACTED PRIVATE KEY CONTINUED]`;
      index = end - 1;
      continue;
    }
    lines[index] = `${prefix}${redactText(payload, 'task-end.patch')}`;
  }
  return lines.join('\n');
}

function binding(taskEndFingerprint, baselineFingerprint, sourcePatchSha256, basis = SOURCE_BASIS) {
  return { basis, taskEndFingerprint, baselineFingerprint, sourcePatchSha256 };
}

function baseline(commit, tree) {
  return { commit: GIT_OBJECT_ID.test(commit ?? '') ? commit : null, tree: GIT_OBJECT_ID.test(tree ?? '') ? tree : null };
}

function patchBody(patch, bound, hasBinary) {
  let reason = null;
  if (!bound.sourceBaseline.commit || !bound.sourceBaseline.tree) reason = 'source-baseline-unavailable';
  else if (hasBinary) reason = 'binary-content';
  else if (patch.length === 0) reason = 'no-changes';
  else if (patch.length > MAX_AUDIT_WORKSPACE_PATCH_BYTES) reason = 'size-limit';
  if (reason) return { status: 'omitted', reason, ...bound };

  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(patch);
    text = redactUnifiedDiff(text);
  } catch (error) {
    const omission = error instanceof TypeError ? 'invalid-utf8' : 'unsafe-redaction';
    return { status: 'omitted', reason: omission, ...bound };
  }
  const bytes = Buffer.byteLength(text);
  if (bytes > MAX_AUDIT_WORKSPACE_PATCH_BYTES)
    return { status: 'omitted', reason: 'size-limit', ...bound };
  return { status: 'available', ...bound,
    text, textSha256: sha256(Buffer.from(text)), bytes, redacted: true };
}

/** Build bounded redacted patch evidence from a trusted, in-memory Git snapshot. */
export function captureAuditWorkspacePatch(patch, metadata, { sourceBaselineCommit, sourceBaselineTree, baselineFingerprint,
  hasBinary = false, captureProvenance = 'runner-in-memory-snapshot' } = {}) {
  if (!Buffer.isBuffer(patch) || !metadata || !SHA256.test(metadata.fingerprint ?? '')
    || !SHA256.test(metadata.patchSha256 ?? '') || sha256(patch) !== metadata.patchSha256
    || !SHA256.test(baselineFingerprint ?? '')
    || !['runner-in-memory-snapshot', 'verified-retained-artifact'].includes(captureProvenance))
    throw new Error('Task-end patch snapshot binding is invalid');
  return patchBody(patch, { ...binding(metadata.fingerprint, baselineFingerprint, metadata.patchSha256),
    sourceBaseline: baseline(sourceBaselineCommit, sourceBaselineTree), sourcePatchBytes: patch.length, captureProvenance }, hasBinary);
}

/** Project the exact delta between the post-setup and verified task-end trees. */
export function captureAuditImplementationPatch(metadata, baselineFingerprint, source, derived = null) {
  const bound = { ...binding(metadata.fingerprint, baselineFingerprint, metadata.patchSha256, IMPLEMENTATION_PATCH_BASIS),
    sourceBaseline: baseline(source.commit, source.tree), sourcePatchBytes: metadata.patchBytes,
    captureProvenance: 'runner-in-memory-snapshot' };
  if (!derived) return { status: 'omitted', reason: 'task-isolation-unavailable', ...bound };
  const testPaths = [...new Set(derived.paths.filter(isTestPath).slice(0, MAX_TEST_PATHS).map(path => redactText(path, 'task-end.patch')))];
  return patchBody(derived.patch, { ...bound,
    isolatedPatchSha256: sha256(derived.patch), isolatedPatchBytes: derived.patch.length,
    postSetupTree: derived.postSetupTree, taskEndTree: derived.taskEndTree, testPaths,
  }, derived.hasBinary);
}

/** Validate and project persisted patch evidence against its owning task-end record. */
export function projectAuditWorkspacePatch(value, { taskEndFingerprint, baselineFingerprint, sourcePatchSha256,
  sourceBaselineCommit, sourceBaselineTree, captureComplete, timing } = {}) {
  if (value == null) return null;
  const sourceBaselineValid = GIT_OBJECT_ID.test(value?.sourceBaseline?.commit ?? '') && GIT_OBJECT_ID.test(value?.sourceBaseline?.tree ?? '');
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || ![SOURCE_BASIS, IMPLEMENTATION_PATCH_BASIS].includes(value.basis)
    || !SHA256.test(value.taskEndFingerprint ?? '') || value.taskEndFingerprint !== taskEndFingerprint
    || !SHA256.test(value.baselineFingerprint ?? '') || value.baselineFingerprint !== baselineFingerprint
    || !SHA256.test(value.sourcePatchSha256 ?? '') || value.sourcePatchSha256 !== sourcePatchSha256
    || !Number.isSafeInteger(value.sourcePatchBytes) || value.sourcePatchBytes < 0
    || !['runner-in-memory-snapshot', 'verified-retained-artifact'].includes(value.captureProvenance)
    || !value.sourceBaseline || (value.status === 'available' && !sourceBaselineValid)
    || (value.status === 'omitted' && !sourceBaselineValid && value.reason !== 'source-baseline-unavailable')
    || (sourceBaselineCommit !== undefined && value.sourceBaseline.commit !== sourceBaselineCommit)
    || (sourceBaselineTree !== undefined && value.sourceBaseline.tree !== sourceBaselineTree))
    throw new Error('Invalid or unbound task-end patch evidence');
  const out = { status: value.status, ...binding(value.taskEndFingerprint, value.baselineFingerprint, value.sourcePatchSha256, value.basis),
    sourceBaseline: { commit: GIT_OBJECT_ID.test(value.sourceBaseline.commit ?? '') ? value.sourceBaseline.commit : null,
      tree: GIT_OBJECT_ID.test(value.sourceBaseline.tree ?? '') ? value.sourceBaseline.tree : null },
    sourcePatchBytes: value.sourcePatchBytes, captureProvenance: value.captureProvenance };
  const unavailableIsolation = value.status === 'omitted' && value.reason === 'task-isolation-unavailable';
  if (value.basis === IMPLEMENTATION_PATCH_BASIS && !unavailableIsolation) {
    if ((captureComplete !== undefined && captureComplete !== true) || (timing !== undefined && timing !== 'task-end')
      || !SHA256.test(value.isolatedPatchSha256 ?? '') || !Number.isSafeInteger(value.isolatedPatchBytes) || value.isolatedPatchBytes < 0
      || !GIT_OBJECT_ID.test(value.postSetupTree ?? '') || !GIT_OBJECT_ID.test(value.taskEndTree ?? '')
      || !Array.isArray(value.testPaths) || value.testPaths.length > MAX_TEST_PATHS || new Set(value.testPaths).size !== value.testPaths.length
      || value.testPaths.some(path => typeof path !== 'string' || Buffer.byteLength(path) > 4096
        || path.startsWith('/') || /[\u0000-\u001f\u007f]/u.test(path) || redactText(path, 'task-end.patch') !== path)
      || (value.reason === 'no-changes' && (value.isolatedPatchBytes !== 0 || value.isolatedPatchSha256 !== sha256('') || value.postSetupTree !== value.taskEndTree))
      || (value.status === 'available' && (value.isolatedPatchBytes === 0 || value.postSetupTree === value.taskEndTree)))
      throw new Error('Invalid isolated task-end patch evidence');
    Object.assign(out, { isolatedPatchSha256: value.isolatedPatchSha256, isolatedPatchBytes: value.isolatedPatchBytes,
      postSetupTree: value.postSetupTree, taskEndTree: value.taskEndTree, testPaths: [...value.testPaths] });
  }
  if (value.status === 'omitted') {
    if (!OMIT_REASONS.has(value.reason) || (value.reason === 'task-isolation-unavailable' && value.basis !== IMPLEMENTATION_PATCH_BASIS)
      || Object.hasOwn(value, 'text') || Object.hasOwn(value, 'bytes') || Object.hasOwn(value, 'redacted'))
      throw new Error('Invalid omitted task-end patch evidence');
    out.reason = value.reason;
    if (value.textSha256 !== undefined) {
      if (!SHA256.test(value.textSha256)) throw new Error('Invalid omitted task-end patch digest');
      out.textSha256 = value.textSha256;
    }
    return out;
  }
  if (value.status !== 'available' || !value.redacted || typeof value.text !== 'string'
    || Buffer.byteLength(value.text) > MAX_AUDIT_WORKSPACE_PATCH_BYTES || value.bytes !== Buffer.byteLength(value.text)
    || !SHA256.test(value.textSha256 ?? '') || value.textSha256 !== sha256(Buffer.from(value.text))
    || redactUnifiedDiff(value.text) !== value.text)
    throw new Error('Invalid or unsafe task-end patch content');
  return { ...out, text: value.text, textSha256: value.textSha256, bytes: value.bytes, redacted: true };
}
