import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { ApiError, apiGet, apiPost } from '@/api/client';
import type { ReviewGroupPreview, ReviewGroupReviewer, ReviewGroupView } from '@/api/types';
import { StatusBadge, TagPill } from '@/components/badges';
import { Disclosure } from '@/components/controls';
import { Loading } from '@/components/layout';
import { ErrorPanel, InfoNotice, WarningAlert } from '@/components/notices';
import { Button } from '@/components/ui/button';
import { clientLabel, harnessHref, harnessVerdictLabel, recommendationLabel, reviewHref, reviewStatusLabel } from '@/components/review-labels';

const live = new Set<ReviewGroupReviewer['status']>(['queued', 'prepared', 'starting', 'running', 'waiting-for-user']);
const statusKind = (status: ReviewGroupReviewer['status']) => status === 'failed' || status === 'not-started' ? 'error'
  : status === 'interrupted' || status === 'uncertain' ? 'warning' : 'neutral';
const numbers = (values: number[]) => values.length === 1 ? `reviewer ${values[0]}` : `reviewers ${values.slice(0, -1).join(', ')} and ${values.at(-1)}`;
const unique = (values: string[]) => [...new Set(values)];

/** Everything the reviewers share is shown once; only their own launch facts repeat. */
export function ReviewGroupPreviewFields({ preview }: { preview: ReviewGroupPreview }) {
  const [first] = preview.reviewers;
  if (!first) return null;
  const packet = first[preview.stage];
  return <>
    <p className="text-ui">Every reviewer receives the same packet and prompt. No reviewer is given another reviewer’s answer from this set.</p>
    <section className="flex flex-col gap-2" aria-labelledby="group-shared-inputs">
      <h4 id="group-shared-inputs" className="text-body font-semibold">Shared inputs</h4>
      <p className="text-ui">{first.contentChoice}</p>
      <p className="text-ui">Candidate 1 corresponds to side A. Candidate 2 corresponds to side B.</p>
      <p className="text-ui">Model turn limit for each reviewer: {first.timeoutMs === null ? 'uncapped' : `${Math.ceil(first.timeoutMs / 60000)} minutes`}</p>
      {packet ? <>
        <Disclosure label="Show exact evidence packet" expandedLabel="Hide evidence packet">
          <pre className="font-mono text-ui whitespace-pre-wrap wrap-anywhere overflow-auto max-h-96">{packet.packet}</pre>
        </Disclosure>
        <p className="hint wrap-anywhere">Packet SHA-256 <span className="font-mono">{preview.packetSha256}</span></p>
        {packet.limitations.length ? <ul className="text-ui list-disc pl-5">{packet.limitations.map((limit, index) => <li key={index}>{limit}</li>)}</ul> : null}
      </> : null}
    </section>
    <div className="review-annotations">
      {preview.reviewers.map((reviewer, index) => {
        const overlap = reviewer[preview.stage]?.overlap ?? [];
        return <section key={reviewer.previewToken ?? index} className="review-annotation flex flex-col gap-2 text-ui" aria-labelledby={`group-preview-${index}`}>
          <h4 id={`group-preview-${index}`} className="text-body font-semibold">Reviewer {index + 1} · {reviewer.profile}</h4>
          <p>{reviewer.client ? clientLabel[reviewer.client] : 'Codex'} · model {reviewer.model ?? 'profile default'} · effort {reviewer.reasoningEffort ?? 'profile default'}</p>
          <p>Working directory: <span className="font-mono break-all">{reviewer.cwd}</span></p>
          <p>Executable: <span className="font-mono break-all">{reviewer.executable}</span></p>
          <p>{reviewer.waitsFor.length ? `Shares a workspace, so it starts after ${numbers(reviewer.waitsFor)}.` : 'Starts right away.'}</p>
          {overlap.length ? <WarningAlert title="Reviewer used in the comparison">
            <p>Uses the same client and profile as {overlap.length === 2 ? 'both sides' : `side ${overlap[0]}`}.</p>
          </WarningAlert> : null}
          <Disclosure label={`Show prompt and files for reviewer ${index + 1}`} expandedLabel={`Hide prompt and files for reviewer ${index + 1}`}>
            <p className="hint">Each reviewer reads its own private copy, so only the file path differs.</p>
            <pre className="font-mono text-ui whitespace-pre-wrap break-words">{reviewer.effectivePrompt}</pre>
            {reviewer.inputs.map(file => <p className="hint break-all" key={file.name}>{file.path} · {file.bytes} bytes · SHA-256 {file.sha256}</p>)}
          </Disclosure>
        </section>;
      })}
    </div>
    <section className="review-section flex flex-col gap-2" aria-labelledby="group-scope-limits">
      <h4 id="group-scope-limits" className="text-body font-semibold">Scope and limits</h4>
      <p className="text-ui">Each reviewer is a separate native session and uses its own tokens. Native permissions decide what a session can read, so separation is not enforced by a sandbox. Reviewers that share a workspace can see files an earlier one left there.</p>
      <div className="review-effects">
        <div><h5 className="text-ui font-semibold">Will do</h5><ul className="text-ui list-disc pl-5">{unique(preview.reviewers.flatMap(row => row.willDo)).map(item => <li key={item}>{item}</li>)}</ul></div>
        <div><h5 className="text-ui font-semibold">Will not do</h5><ul className="text-ui list-disc pl-5">{unique(preview.reviewers.flatMap(row => row.never)).map(item => <li key={item}>{item}</li>)}</ul></div>
      </div>
      <ul className="text-ui list-disc pl-5">{unique(preview.reviewers.flatMap(row => row.limits)).map(item => <li key={item}>{item}</li>)}</ul>
    </section>
  </>;
}

function Agreement({ group }: { group: ReviewGroupView }) {
  const { status, pending, validated, total } = group.agreement;
  const labels: Record<string, string> = group.stage === 'harness' ? harnessVerdictLabel : recommendationLabel;
  const verdicts = new Map<string, string[]>();
  for (const row of group.reviewers) if (row.recommendation) {
    const label = labels[row.recommendation.verdict] ?? row.recommendation.verdict;
    verdicts.set(label, [...(verdicts.get(label) ?? []), `reviewer ${row.number}`]);
  }
  const title = status === 'disagree' ? 'Reviewers disagree' : status === 'agree' ? 'Reviewers returned the same verdict'
    : status === 'pending' ? 'Reviews in progress' : 'Not enough verdicts to compare';
  return <div role="status" aria-live="polite"><InfoNotice title={title}>
    {verdicts.size ? <ul className="list-disc pl-5">{[...verdicts].map(([label, names]) => <li key={label}><span className="font-semibold">{label}</span>: {names.join(', ')}</li>)}</ul> : null}
    <p>{validated} of {total} reviewers returned a validated verdict.{pending ? ` ${pending} still pending; finished reviews are ready to read.` : ''}</p>
    {status === 'disagree' ? <p>Compare their reasons and citations. Xenoflux does not vote or pick a winner.</p>
      : status === 'agree' ? <p>Agreement does not prove the verdict is right.</p> : null}
  </InfoNotice></div>;
}

export function ReviewGroupPanel({ groupId, refId }: { groupId: string; refId: string }) {
  const [group, setGroup] = useState<ReviewGroupView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState<string[]>([]);
  const [revision, setRevision] = useState(0);
  const readId = useRef(0);

  useEffect(() => {
    let timer: number | undefined, active = true;
    const poll = async () => {
      const read = ++readId.current;
      try {
        const next = await apiGet<ReviewGroupView>(`/api/review-groups/${encodeURIComponent(groupId)}`);
        if (!active) return;
        if (read === readId.current) { setGroup(next); setError(null); }
        if (next.reviewers.some(row => live.has(row.status))) timer = window.setTimeout(poll, 1500);
      } catch (reason) { if (active) setError(reason instanceof Error ? reason.message : String(reason)); }
    };
    void poll();
    return () => { active = false; window.clearTimeout(timer); };
  }, [groupId, revision]);

  const cancel = useCallback(async (reviewer: ReviewGroupReviewer) => {
    setCancelling(ids => [...ids, reviewer.id]); setActionError(null);
    try {
      const next = await apiPost<ReviewGroupView>(`/api/review-groups/${encodeURIComponent(groupId)}/reviewers/${encodeURIComponent(reviewer.id)}/cancel`);
      readId.current++; // A poll sent before this answer is older.
      setGroup(next);
    } catch (reason) { setActionError(`Reviewer ${reviewer.number}: ${reason instanceof ApiError ? reason.message : String(reason)}`); }
    finally { setCancelling(ids => ids.filter(id => id !== reviewer.id)); }
  }, [groupId]);

  const labels: Record<string, string> = group?.stage === 'harness' ? harnessVerdictLabel : recommendationLabel;
  const formQuery = group?.stage === 'harness' && group.implementationReviewId
    ? `?new=1&implementationReview=${encodeURIComponent(group.implementationReviewId)}` : '?new=1&implementation=1';
  return <section className="flex flex-col gap-4 min-w-0 wrap-anywhere" aria-labelledby="review-group-title">
    <h2 id="review-group-title" className="text-heading">{group ? group.stage === 'harness' ? 'Independent harness reviews' : 'Independent implementation reviews' : 'Independent reviews'}</h2>
    {error ? <ErrorPanel title="Reviews unavailable" actions={<Button variant="secondary" onClick={() => { setError(null); setRevision(value => value + 1); }}>Retry connection</Button>}>{error}</ErrorPanel> : null}
    {actionError ? <ErrorPanel title="Reviewer was not cancelled">{actionError}</ErrorPanel> : null}
    {!group && !error ? <Loading label="Reading reviews…" /> : null}
    {group ? <>
      <Agreement group={group} />
      {group.implementationReviewId ? <Link className="link text-ui self-start" to={reviewHref(group.implementationReviewId)}>Open the implementation judgment all reviewers received</Link> : null}
      <div className="review-annotations">
        {group.reviewers.map(reviewer => {
          const name = `reviewer ${reviewer.number}`;
          return <article key={reviewer.id} className="review-annotation flex flex-col gap-2" aria-labelledby={`reviewer-${reviewer.id}`}>
            <h3 id={`reviewer-${reviewer.id}`} className="text-body font-semibold">Reviewer {reviewer.number} · {reviewer.profile}</h3>
            <div className="flex flex-wrap items-center gap-2"><TagPill>AI agent</TagPill><StatusBadge status={statusKind(reviewer.status)}>{reviewStatusLabel[reviewer.status]}</StatusBadge></div>
            <p className="hint">{clientLabel[reviewer.client]} · requested model {reviewer.execution.model ?? 'profile default'} · effort {reviewer.execution.reasoningEffort ?? 'profile default'}</p>
            {reviewer.recommendation ? <>
              <p className="text-ui font-semibold">{labels[reviewer.recommendation.verdict]}</p>
              <p className="text-ui whitespace-pre-wrap">{reviewer.recommendation.reason}</p>
              {reviewer.recommendation.citations.length ? <p className="text-ui">Evidence cited <span className="font-mono">{reviewer.recommendation.citations.join(' · ')}</span></p> : null}
            </> : reviewer.status === 'completed' ? <p className="text-ui font-semibold">No validated verdict</p> : null}
            {reviewer.error ? <p className="text-ui">{reviewer.error}</p> : null}
            {reviewer.note && !live.has(reviewer.status) ? <p className="hint">{reviewer.note}</p> : null}
            <div className="flex flex-wrap gap-2">
              {reviewer.hasTask ? <Link className="btn btn-secondary" to={reviewHref(reviewer.id)} aria-label={`${reviewer.status === 'waiting-for-user' ? 'Respond to' : 'Open'} ${name}`}>{reviewer.status === 'waiting-for-user' ? 'Respond' : 'Open review'}</Link> : null}
              {group.stage === 'implementation' && reviewer.recommendation
                ? <Link className="btn btn-secondary" to={harnessHref(group.sourceRef, reviewer.id)} aria-label={`Review the harness using ${name}`}>Review the harness</Link> : null}
              {live.has(reviewer.status) ? <Button variant="secondary" aria-label={`Cancel ${name}`} busy={cancelling.includes(reviewer.id)} busyLabel="Cancelling…" onClick={() => void cancel(reviewer)}>Cancel</Button> : null}
            </div>
          </article>;
        })}
      </div>
      {group.stage === 'implementation' ? <p className="hint">A harness review uses the one judgment you open it from. Every harness reviewer in that set receives the same judgment.</p> : null}
      <p className="hint">Your code and setup choices are saved separately on the comparison.</p>
      <Disclosure label="Show shared input details" expandedLabel="Hide shared input details">
        <p className="hint">Created {group.createdAt}</p>
        <p className="hint">Packet SHA-256 <span className="font-mono">{group.packetSha256}</span></p>
      </Disclosure>
    </> : null}
    <Link className="btn btn-secondary self-start" to={`/reports/${encodeURIComponent(group?.sourceRef ?? refId)}/reviews${group ? formQuery : ''}`}>Return to review form</Link>
  </section>;
}
