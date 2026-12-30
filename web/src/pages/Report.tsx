import { isSessionMessage } from '@/lib/session-message';
import { pairForReport, setTrayPair, useTray } from '@/lib/tray';
import { CopyButton } from '@/components/copy-button';
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { ArrowLeftRight, Activity, ChevronRight, ClipboardCheck, Download, FileCheck2, GitCompareArrows, Layers3, ShieldHalf, type LucideIcon } from 'lucide-react';
import { apiGet } from '@/api/client';
import type { Report as View, SessionReplay, Side, ComparisonLabel } from '@/api/types';
import { comparisonFacts, RecordedTools, SessionBridge, SaveComparison } from '@/components/session-bridge';
import { ComparisonDecision } from '@/components/comparison-decision';
import { InspectSessionButton } from '@/components/inspect-session-button';
import { ContextPressure } from '@/components/session-harness';
import { SessionReplayView, type ReplayHandle } from '@/components/session-replay';
import { ComparisonBadge, StatusBadge, TagPill } from '@/components/badges';
import { Disclosure } from '@/components/controls';
import { Loading, LoadError, Page, PageTitle, useInfo } from '@/components/layout';
import { ErrorPanel, InfoNotice, SimulatedNote } from '@/components/notices';
import { ProfileChip, SideText } from '@/components/profile';
import { Button } from '@/components/ui/button';
import { Bubble, BubbleContent } from '@/components/ui/bubble';
import { Message, MessageContent } from '@/components/ui/message';
import { useResource } from '@/lib/useResource';
import { deriveAgentSummaries, type AgentEvidence } from '@/lib/replay-agent-summary';
import { WorkflowMeasurements } from '@/components/workflow-measurements';
import { CheckAssessment } from '@/components/check-assessment';
import { SessionControlsComparison } from '@/components/session-controls-comparison';

const EVIDENCE = '#report-overview';
const REPLAY = '#report-activity';
const evidenceAnchors = new Set([EVIDENCE, '#report-tools', '#report-prompts', '#report-context', '#run-facts', '#conditions', '#report-harness', '#report-source', '#time', '#responses', '#outcome', '#assessment']);

function EvidenceGroup({ id, name, icon: Icon, open, children }: {
  id?: string; name: string; icon: LucideIcon; open?: boolean; children: ReactNode;
}) {
  return <details id={id} open={open} className="group/comparison panel scroll-mt-4 p-0">
    <summary className="cursor-pointer list-none [&::-webkit-details-marker]:hidden">
      <h2 className="flex min-h-10 items-center gap-2 px-3 py-2 text-body font-semibold">
        <Icon className="size-4 shrink-0" aria-hidden="true" />
        <span className="flex-1">{name}</span>
        <ChevronRight className="size-4 shrink-0 group-open/comparison:rotate-90" aria-hidden="true" />
      </h2>
    </summary>
    <div className="flex flex-col gap-3 border-t px-3 py-3">{children}</div>
  </details>;
}

export function Report() {
  const { ref = '' } = useParams();
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const info = useInfo();
  const tray = useTray();
  const original = pairForReport(ref);
  const editable = original && !tray.left && !tray.right ? original : undefined;
  const viewsRef = useRef<HTMLElement>(null);
  const replayRef = useRef<ReplayHandle>(null);
  const pendingReplay = useRef<{ report: string; open: (replay: ReplayHandle) => void } | null>(null);
  const handledCitation = useRef<string | null>(null);
  const returnHash = useRef(EVIDENCE);
  const returnFocus = useRef<HTMLButtonElement | null>(null);
  const view = useResource(() => apiGet<View>(`/api/reports/${encodeURIComponent(ref)}`), ref);
  const data = view.data;
  const base = `/reports/${encodeURIComponent(ref)}`;
  const replayVisible = location.hash === REPLAY;
  const citation = searchParams.get('event');
  const workspaceParams = new URLSearchParams(searchParams);
  workspaceParams.delete('event');
  workspaceParams.delete('pin');
  workspaceParams.delete('record');
  const workspaceSearch = workspaceParams.toString();
  const workspaceTo = (hash: string) => ({ hash, search: workspaceSearch });

  function openReplay(open: (replay: ReplayHandle) => void, trigger?: HTMLButtonElement) {
    if (replayVisible && replayRef.current) {
      open(replayRef.current);
      return;
    }
    if (trigger) returnHash.current = location.hash || EVIDENCE;
    pendingReplay.current = { report: ref, open };
    navigate(workspaceTo(REPLAY), { replace: Boolean(trigger), preventScrollReset: true });
  }

  function returnToEvidence(trigger: HTMLButtonElement) {
    if (!replayVisible || !trigger.isConnected) return;
    returnFocus.current = trigger;
    navigate(workspaceTo(returnHash.current), { replace: true, preventScrollReset: true });
  }

  useLayoutEffect(() => {
    if (!data) return;
    if (replayVisible) {
      const pending = pendingReplay.current;
      pendingReplay.current = null;
      if (pending?.report === ref && replayRef.current) pending.open(replayRef.current);
      else if (!citation) viewsRef.current?.scrollIntoView({ block: 'start' });
      return;
    }
    const trigger = returnFocus.current;
    returnFocus.current = null;
    if (trigger?.isConnected) {
      trigger.focus();
      return;
    }
    if (!evidenceAnchors.has(location.hash)) return;
    const anchor = document.getElementById(location.hash.slice(1));
    for (let details = anchor?.closest('details'); details; details = details.parentElement?.closest('details')) {
      details.open = true;
    }
    if (anchor) {
      // Keep Tab beside the evidence that was just revealed.
      if (anchor.tabIndex < 0) anchor.tabIndex = -1;
      anchor.focus({ preventScroll: true });
    }
    anchor?.scrollIntoView({ block: 'start' });
  }, [citation, data, location.hash, location.key, ref, replayVisible]);

  useEffect(() => {
    if (!citation) { handledCitation.current = null; return; }
    if (!data || handledCitation.current === `${ref}:${citation}`) return;
    try {
      const parsed: unknown = JSON.parse(citation);
      if (!Array.isArray(parsed) || parsed.length !== 3) return;
      const [side, sessionId, eventId]: unknown[] = parsed;
      if ((side !== 'a' && side !== 'b') || typeof sessionId !== 'string' || typeof eventId !== 'string') return;
      const session = data.replay?.[side]?.sessions.find(item => item.id === sessionId);
      if (!session?.events.some(event => event.id === eventId)) return;
      handledCitation.current = `${ref}:${citation}`;
      if (replayVisible) replayRef.current?.openSourceEvent(side, sessionId, eventId);
      else {
        pendingReplay.current = { report: ref, open: replay => replay.openSourceEvent(side, sessionId, eventId) };
        navigate({ hash: REPLAY, search: location.search }, { replace: true, preventScrollReset: true });
      }
    } catch { /* Ignore malformed citation links; report viewing remains available. */ }
  }, [citation, data, location.search, navigate, ref, replayVisible]);
  return (
    <Page current="compare" title={data?.title ?? 'Comparison report'}>
      <div className="comparison-report">
      {view.error ? <LoadError error={view.error} onRetry={view.reload} /> : null}
      {view.loading && !data ? <Loading label="Comparing sessions… reading recorded history only." rows={4} /> : null}
      {data ? <>
        <PageTitle breadcrumb={[{ label: 'Comparisons', to: '/comparisons' }, { label: data.breadcrumb, to: data.progressHref ?? (data.retained ? '/sessions' : data.saved ? '/reports/open' : '/compare/sessions') }, { label: 'Report' }]}
          title={data.title} actions={<>
            <Link className="btn btn-link" to="/compare/sessions" onClick={() => { if (editable) setTrayPair(...editable); }}>Change pair</Link>
            {editable && <Button size="icon" aria-label="Swap sides in picker" title="Review a new comparison with sides swapped"
              onClick={() => { setTrayPair(editable[1],editable[0]); navigate('/compare/sessions'); }}><ArrowLeftRight/></Button>}
            <SaveComparison key={ref} href={base} />
            <Link className="btn btn-secondary" to={`${base}/export`}><Download data-icon="inline-start" />Export report</Link>
            <Link className={info?.mode === 'engine' ? 'btn btn-link' : 'btn btn-primary'} to={`${base}/reviews?new=1`}>Review</Link>
            {info?.mode === 'engine' ? <Link className="btn btn-primary" to={`${base}/reviews?new=1&implementation=1`}>
              <ClipboardCheck data-icon="inline-start" />Review implementations
            </Link> : null}
          </>} />
        {data.attempt ? data.attempt.cells.every(cell => cell.state === 'completed') ? null : data.attempt.notStarted ? <InfoNotice title={data.attempt.title}>{data.attempt.text}</InfoNotice>
          : <div className="flex flex-col gap-1"><p className="text-body font-semibold">{data.attempt.title}</p><p className="hint">{data.attempt.text}</p></div>
          : data.verification.cells.some(cell => cell.executionFailures?.length) ? <ErrorPanel live={false} title="Native startup problem recorded">
          <ul className="list-disc pl-5">{data.verification.cells.flatMap(cell => (cell.executionFailures ?? []).map(failure => `${cell.profile}: ${failure}`)).map(failure => <li key={failure}>{failure}</li>)}</ul>
        </ErrorPanel> : null}
        {info?.mode === 'demo' ? <SimulatedNote /> : null}
        {data.retained ? <InfoNotice title="Retained comparison">
          <p>Both sides use the evidence already inspected. Native histories and today’s profile files are not reread. Export this comparison to keep it after the app closes.</p>
        </InfoNotice> : null}
        {data.saved ? <InfoNotice title={<span className="inline-flex flex-wrap gap-2 items-center"><TagPill>Saved report</TagPill>Shown exactly as saved</span>}>
          <p>Saved {data.saved.savedAt}{data.saved.recordedAt === 'time not recorded' ? '' : ` · session recorded ${data.saved.recordedAt}`}. Today’s setup and project files aren’t used.</p>
          {data.saved.notInReport.length ? <p>Not in this report: {data.saved.notInReport.join(', ')}.</p> : null}
        </InfoNotice> : null}

        <section aria-labelledby="report-result-heading" className="flex flex-col gap-2">
        <h2 id="report-result-heading" className="text-heading">Task result</h2>
        <div className="report-sides comparison-identities" role="group" aria-label="Compared profiles">
          {[data.a, data.b].map((side, index) => {
            const attempt = data.attempt?.cells.find(cell => cell.side === side.side);
            return <section aria-label={`${side.profile} task outcome`} key={side.side} className="comparison-identity">
            <div className="comparison-identity-heading">
            <div className="flex items-center gap-2 min-w-0">
            <span className={index ? 'report-b' : 'report-a'}>{side.side.toUpperCase()}</span>
            <ProfileChip side={side.side} name={`${index ? 'Right' : 'Left'} · ${side.profile}`} meta={side.client.replace(/^Run here · /, '')} /></div>
            <InspectSessionButton selection={{ report: ref, side: side.side }} label="Inspect" ariaLabel="Inspect session" busyLabel="Reading…" />
            <details className="comparison-side-details">
            <summary className="btn btn-link" aria-label={`Recorded session details for ${side.profile}`}>Details</summary>
            <div>
            <p className="meta">Client · {side.client}</p>
            {side.provenance ? <p className="meta">{[
              side.provenance.basis, side.provenance.profileName, side.provenance.surface?.toUpperCase(),
              side.provenance.rootMode === 'implicit' ? 'stock root' : side.provenance.rootMode === 'explicit' ? 'managed root' : 'root mode unknown',
              side.provenance.executionLocation ?? 'location unknown',
            ].filter(Boolean).join(' · ')}</p> : null}
            {side.permissions ? <p className="meta">Permission mode · requested {side.permissions.requested ?? 'inherited'} · sent {side.permissions.sent ?? 'not recorded'} · confirmed {side.permissions.confirmed ?? 'not recorded'} · turn reported {side.permissions.observed ?? 'not recorded'}</p> : null}
            {side.autoTurns ? <div>
              <p className="text-ui font-medium">Copilot Auto · repeating this pair may route to different models.</p>
              {side.autoTurns.length ? <ul className="list-disc pl-5 text-ui">{side.autoTurns.map((turn, index) =>
                <li key={turn.turnId}>Turn {index + 1} · {turn.models.join(', ') || 'model not recorded'}</li>)}</ul> : <p className="hint">No turn model recorded.</p>}
            </div> : null}
            {data.replay?.[side.side] ? <>
              <p className="meta">Root model (reported): {data.replayRootContext?.[side.side].model ?? 'Not recorded'}</p>
              <p className="meta">Root reasoning effort (reported): {data.replayRootContext?.[side.side].effort ?? 'Not recorded'}</p>
              {data.replayRootContext?.[side.side].requestedModel
                ? <p className="meta">Requested model: {data.replayRootContext?.[side.side].requestedModel}</p> : null}
              {data.replayRootContext?.[side.side].requestedEffort
                ? <p className="meta">Requested reasoning effort: {data.replayRootContext?.[side.side].requestedEffort}</p> : null}
            </> : null}
            </div></details>
            </div>
            <div className="report-identity-tags">
              <span>{side.time}</span>
              {data.replayRootContext?.[side.side].model ? <span>{data.replayRootContext[side.side].model}</span> : null}
              {data.sessionHarness?.[side.side].outcomeStatus ? <span>{data.sessionHarness[side.side].outcomeStatus?.replaceAll('-', ' ')}</span> : null}
            </div>
            <p className="text-ui font-medium">{attempt?.text ?? 'Task completion not recorded'}</p>
            {attempt?.detail ? <p className="hint">{attempt.detail}</p> : null}
            <VerificationSummary data={data} side={side.side} />
          </section>;
          })}
        </div>
        <p className="text-body"><strong className="font-semibold">{associationLead(data.association.basis)}</strong> {data.association.text}</p>
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-ui" role="group" aria-label="Verification and coverage">
          <span className="hint">{data.summaryLine}</span>
          <Link to={workspaceTo('#assessment')} preventScrollReset>View verification</Link>
          <Link to={workspaceTo('#outcome')} preventScrollReset>View code changes</Link>
          <Link to={workspaceTo('#report-source')} preventScrollReset>View coverage and limits</Link>
        </div>
        </section>

        <nav ref={viewsRef} aria-label="Report views" className="session-facets report-jumps">
          <Link className="gap-2" to={workspaceTo(EVIDENCE)} preventScrollReset aria-current={!replayVisible ? 'page' : undefined}>
            <Layers3 className="size-4" aria-hidden="true" />Grouped evidence
          </Link>
          <Link to={workspaceTo('#responses')} preventScrollReset aria-current={location.hash === '#responses' ? 'location' : undefined}>Responses</Link>
          <Link className="gap-2" to={workspaceTo(REPLAY)} preventScrollReset aria-current={replayVisible ? 'page' : undefined}>
            <Activity className="size-4" aria-hidden="true" />Session replay
          </Link>
          {[
            ['Harness', '#report-tools'],
            ['Context', '#report-context'], ['Usage', '#time'], ['Outcome', '#assessment'], ['Source', '#report-source'],
          ].map(([label, hash]) => <Link key={label} to={workspaceTo(hash!)} preventScrollReset aria-current={location.hash === hash ? 'location' : undefined}>{label}</Link>)}
          <div className="sticky-pair text-meta">
            <SideText side="a">A · {data.a.profile}</SideText><SideText side="b">B · {data.b.profile}</SideText>
          </div>
        </nav>
        <div id="report-overview" hidden={replayVisible}>
          <div className="flex flex-col gap-2">
            <section aria-labelledby="report-measurements-heading" className="flex flex-col gap-2">
              <h2 id="report-measurements-heading" className="text-heading">Recorded time and usage</h2>
              <MeasurementSummary data={data} />
              {data.usageComparison ? <p className="hint">
                {data.usageComparison.status === 'comparable' && data.usageComparison.inputDelta !== null
                  ? <strong>Input tokens, B compared with A: {data.usageComparison.inputDelta.toLocaleString('en-GB', { signDisplay: 'exceptZero' })}
                    {data.usageComparison.inputPercentDelta !== null ? ` (${data.usageComparison.inputPercentDelta.toLocaleString('en-GB', { maximumFractionDigits: 2, signDisplay: 'exceptZero' })}%)` : ''}. </strong>
                  : null}
                {data.usageComparison.reason}
              </p> : null}
              <Link to={workspaceTo('#time')} className="text-ui self-start" preventScrollReset>Compare time and tokens</Link>
            </section>
            <section aria-labelledby="report-behavior-heading" className="flex flex-col gap-2">
              <h2 id="report-behavior-heading" className="text-heading">Observed differences</h2>
              <BehaviorSummary data={data} toEvidence={workspaceTo} />
              {data.sessionControls?.rows.some(row => row.id.startsWith('temporary-')) ?
                <Link className="text-ui self-start" to={workspaceTo('#report-harness')} preventScrollReset>Inspect temporary changes and observed behavior</Link> : null}
            </section>
            {info?.mode === 'engine' && ref === data.ref
              ? <ComparisonDecision key={ref} refId={ref} profiles={[data.a.profile, data.b.profile]} /> : null}
            {info?.mode === 'engine' && ref === data.ref
              ? <Link className="btn btn-secondary self-start" to={`/runs/new?from=${encodeURIComponent(ref)}`}>Try another setup</Link>
              : null}
            <div className="orbit-summary">
            <SessionBridge key={ref} data={data} search={workspaceSearch} />
            <EvidenceGroup id="run-facts" name="Run facts" icon={GitCompareArrows} open>
              <RunFacts data={data} />
              <Disclosure label="Show analytical finding counts" expandedLabel="Hide analytical finding counts">
                <div className="comparison-counts" role="group" aria-label="Recorded finding counts">
                  <div className="comparison-count comparison-count-primary"><strong>{data.counts.different}</strong><span>Different</span></div>
                  <div className="comparison-count"><strong>{data.counts.same}</strong><span>Same</span></div>
                  <div className="comparison-count"><strong>{data.counts.cannotCompare}</strong><span>Inconclusive</span></div>
                  <div className="comparison-count"><strong>{data.verification.none ? 0 : data.verification.rows?.length || 'Unknown'}</strong><span>Checks selected</span></div>
                </div>
              </Disclosure>
            </EvidenceGroup>

            </div>
            <div className="report-sides">
              {(['a', 'b'] as const).map(side => <article key={side} className="panel min-w-0 flex flex-col gap-2 p-4">
                <h3 className="text-body font-semibold"><SideText side={side}>{side.toUpperCase()}</SideText> · Last reply</h3>
                <p className="text-ui wrap-anywhere whitespace-pre-wrap">{excerpt(data.replay?.[side], 'assistant')}</p>
              </article>)}
            </div>
            <Link to={workspaceTo('#responses')} className="text-ui self-center" preventScrollReset>Read both responses</Link>
            <EvidenceGroup id="report-prompts" name="Opening messages" icon={Layers3}>
              <p className="hint">First retained user messages. Earlier instructions and effective context may be missing.</p>
              <div className="report-sides">
                {(['a', 'b'] as const).map(side => <article key={side} className="min-w-0">
                  <SideText side={side}>{side.toUpperCase()} · {data[side].profile}</SideText>
                  <p className="text-body max-h-80 overflow-auto wrap-anywhere whitespace-pre-wrap">{excerpt(data.replay?.[side], 'user')}</p>
                </article>)}
              </div>
            </EvidenceGroup>

            <EvidenceGroup id="time" name="Time and tokens" icon={Layers3}>
              <section className="flex flex-col gap-3" aria-label="Time and tokens evidence">
                {data.attempt?.notStarted ? <p className="text-body">Model token usage is unavailable because neither task started.</p> : null}
                <WorkflowMeasurements profiles={[data.a.profile, data.b.profile]} workflow={data.workflowMeasurements}
                  agents={data.agentMeasurements} replay={data.replay} timeRows={data.timeTokens.rows} reportedUsage={data.reportedUsage}
                  footer={data.timeTokens.footer} noTask={data.attempt?.notStarted ?? false} />
                <p className="hint">{data.timeTokens.footer}</p>
              </section>
            </EvidenceGroup>

            <EvidenceGroup name="Outcome" icon={FileCheck2}>
              <section className="flex flex-col gap-3" aria-labelledby="responses">
                <h2 id="responses" className="text-heading">Last recorded response</h2>
                <p className="hint">Responses are shown as recorded. Completion and response text do not verify task success.</p>
                {data.replay?.a || data.replay?.b ? <div className="report-sides">
                  {([['a', data.a.profile], ['b', data.b.profile]] as const).map(([side, profile]) => data.replay?.[side]
                    ? <ClosingResponse key={side} replay={data.replay[side]!} side={side} profile={profile}
                        onOpen={(sourceSide, evidence, trigger) => openReplay(replay => replay.openEvent(sourceSide, evidence, trigger), trigger)} />
                    : <ResponseUnavailable key={side} profile={profile} />)}
                </div> : <p className="text-body">No session replay is attached to this report, so a response excerpt cannot be shown.</p>}
              </section>

              <CheckAssessment rows={data.verification.rows ?? []} cells={data.verification.cells} none={data.verification.none} profiles={[data.a.profile, data.b.profile]} />
              <section className="flex flex-col gap-2" aria-label="Reviews">
                <p className="text-ui"><span className="font-medium">Reviews:</span> {data.verification.reviews.href ? <Link to={data.verification.reviews.href}>{data.verification.reviews.text}</Link> : <StatusBadge status="neutral">{data.verification.reviews.text}</StatusBadge>}</p>
              </section>

              <section className="flex flex-col gap-3" aria-labelledby="outcome">
                <h3 id="outcome" tabIndex={-1} className="text-heading">Outcome and code</h3>
                {data.outcome.cells ? <><PairRows label="Outcome" names={[data.a.profile, data.b.profile]} rows={[{ name: 'File-change result', a: data.outcome.cells[0], b: data.outcome.cells[1] }]} />
                  <p className="hint">No automatic winner is selected. Review judgments, when attached, are linked above.</p></> : <p className="text-body">{data.outcome.summary}</p>}
                {data.outcome.scopeNote ? <p className="hint">{data.outcome.scopeNote}</p> : null}
                {data.outcome.files.length || data.outcome.code !== null ? <Disclosure label="Show changed files and code" expandedLabel="Hide changed files and code">
                  <div className="flex flex-col gap-3">
                    {data.outcome.files.length ? <div className="overflow-x-auto">
                      <table aria-label="Changed files comparison" className="text-ui border-collapse w-full">
                        <thead><tr className="text-left"><th className="py-1 pr-4">File</th><th className="py-1 pr-4">Evidence type</th><th className="py-1 pr-4"><SideText side="a">{data.a.profile}</SideText></th><th className="py-1"><SideText side="b">{data.b.profile}</SideText></th></tr></thead>
                        {(['tracked', 'ignored', 'mixed', 'observed'] as const).map(category => {
                          const files = data.outcome.files.filter(file => (file.category ?? 'observed') === category);
                          if (!files.length) return null;
                          const categoryTitle = category === 'tracked' ? 'Tracked task changes'
                            : category === 'ignored' ? 'Ignored workspace changes'
                              : category === 'mixed' ? 'Mixed snapshot and observed evidence' : 'Observed edit paths only';
                          return <tbody key={category}><tr><th colSpan={4} className="pt-3 pb-1 text-left font-semibold">{categoryTitle}</th></tr>
                            {files.map(file => <tr key={file.path} className="border-t" style={{ borderColor: 'var(--color-divider)' }}>
                              <td className="py-1 pr-4 font-mono wrap-anywhere">{file.path}</td><td className="py-1 pr-4">{category === 'ignored' ? 'Ignored' : category === 'mixed' ? 'Mixed' : category === 'tracked' ? 'Tracked' : 'Observed event'}</td>
                              <td className="py-1 pr-4">{file.a}</td><td className="py-1">{file.b}</td>
                            </tr>)}</tbody>;
                        })}
                      </table>
                    </div> : null}
                    {data.outcome.code !== null ? <pre className="code-block" style={{ background: 'var(--color-surface-raised)' }}>{data.outcome.code}</pre> : null}
                  </div>
                </Disclosure> : null}
                {data.outcome.patches ? <div className="report-sides">
                  {(['a', 'b'] as const).map(side => {
                    const patch = data.outcome.patches![side];
                    return <section key={side} className="panel flex flex-col gap-2 min-w-0" aria-label={`${data[side].profile} task-end patch`}>
                      <h3 className="text-body font-semibold"><SideText side={side}>{data[side].profile}</SideText> · Task-end patch</h3>
                      <p className="hint">{patch.note}</p>
                      {patch.sourceCommit ? <p className="meta wrap-anywhere">Source baseline: <span className="font-mono">{patch.sourceCommit}</span></p> : null}
                      {patch.text !== null ? <Disclosure label={`Inspect ${data[side].profile} patch`} expandedLabel={`Hide ${data[side].profile} patch`}>
                        <pre className="code-block max-h-[480px] overflow-auto" tabIndex={0} aria-label={`${data[side].profile} captured patch`}>{patch.text}</pre>
                      </Disclosure> : <StatusBadge status="neutral">{patch.status === 'unchanged' ? 'No patch changes' : patch.status === 'omitted' ? 'Content omitted' : 'Not captured'}</StatusBadge>}
                    </section>;
                  })}
                </div> : null}
              </section>
            </EvidenceGroup>

            <EvidenceGroup name="Conditions and coverage" icon={ShieldHalf}>
              <section id="conditions" className="comparison-conditions flex flex-col p-0" aria-labelledby="recorded-conditions">
                <h3 id="recorded-conditions" className="text-heading">Conditions</h3>
                <p className="hint">Recorded when each session ran.</p>
                {data.conditions.scopeNote ? <p className="hint">{data.conditions.scopeNote}</p> : null}
                {data.conditions.rows.length === 0 ? <p className="text-body">No recorded condition differs between the two sessions.</p> : null}
                {(data.conditions.allRows ?? data.conditions.rows).length ? <PairRows classify label="Recorded conditions" names={[data.a.profile, data.b.profile]} rows={(data.conditions.allRows ?? data.conditions.rows).map(row => {
                  const intent = data.conditions.rows.find(item => item.name === row.name)?.intent;
                  return { ...row, note: intent === 'intended' ? <span className="badge badge-selected">You meant to vary this</span>
                    : intent === 'not-marked' ? <span className="badge">Not marked as intended</span> : undefined };
                })} /> : null}
                <p className="hint">{data.conditions.footer}</p>
                {!data.conditions.allRows ? <Disclosure label="Show all recorded conditions" expandedLabel="Hide all recorded conditions">
                  <dl className="grid gap-x-6 gap-y-1 text-ui" style={{ gridTemplateColumns: 'minmax(140px, auto) 1fr' }}>
                    {data.conditions.all.map(fact => <div key={fact.label} className="contents"><dt className="font-medium">{fact.label}</dt><dd className="wrap-anywhere">{fact.value}</dd></div>)}
                  </dl>
                </Disclosure> : null}
                {data.conditions.setupHref ? <Link to={data.conditions.setupHref}>Today’s setup (a separate snapshot)</Link> : null}
              </section>
              <section id="report-context" className="flex flex-col gap-2">
                <h3 className="text-heading">Context</h3>
                <p className="hint">Compaction replaces earlier messages with a shorter summary. A replay may omit these events or parts of the original instructions.</p>
                <div className="report-sides">
                  {(['a', 'b'] as const).map(side => <div key={side} className="min-w-0 flex flex-col gap-2">
                    <SideText side={side}>{side.toUpperCase()} · {data[side].profile}</SideText>
                    {data.sessionHarness?.[side] ? <ContextPressure data={data.sessionHarness[side]} /> : null}
                    {data.sessionHarness?.[side].compactions.length ? data.sessionHarness[side].compactions.map((entry, i) =>
                      <Button key={i} onClick={() => openReplay(replay => replay.openSourceEvent(side, entry.sessionId, entry.eventId))}>Inspect summary {i + 1}</Button>)
                      : <p className="text-ui">No summaries available</p>}
                  </div>)}
                </div>
                <Link to={workspaceTo('#report-prompts')} preventScrollReset>Compare opening messages</Link>
              </section>
              <RecordedTools data={data} onOpen={(side, event) => openReplay(replay => replay.openSourceEvent(side, event.sessionId, event.id))} />
              <div id="report-harness">
                {data.sessionControls || data.sessionHarness ? <SessionControlsComparison controls={data.sessionControls} harness={data.sessionHarness}
                  profiles={{ a: data.a.profile, b: data.b.profile }}
                  onOpenCompaction={(side, sessionId, eventId) => openReplay(replay => replay.openSourceEvent(side, sessionId, eventId))} /> : null}
              </div>
              <div id="report-source" className="scroll-mt-4"><InfoNotice as="section" title="What we could not see" headingLevel={3}>
                {data.attempt?.notStarted ? <p>Neither task started. This attempt has no model activity or token usage.</p> : null}
                {data.limits.length ? <Disclosure label="Show recorded coverage limits" expandedLabel="Hide recorded coverage limits">
                  <ul className="list-disc pl-5 flex flex-col gap-1">{data.limits.map(limit => <li key={limit}>{limit}</li>)}</ul>
                </Disclosure> : <p>All evidence used by this report was available.</p>}
              </InfoNotice></div>
            </EvidenceGroup>
          </div>
        </div>

        <div id="report-activity" hidden={!replayVisible}>
          {data.replay?.a || data.replay?.b ? <SessionReplayView ref={replayRef} visible={replayVisible} workspace="stacked"
            onReturnToEvidence={returnToEvidence} sides={[
              { side: 'a', profile: data.a.profile, client: data.a.client, replay: data.replay?.a ?? null },
              { side: 'b', profile: data.b.profile, client: data.b.client, replay: data.replay?.b ?? null },
            ]} /> : <InfoNotice title="Session replay unavailable">This report has no retained replay for either side.</InfoNotice>}
        </div>

        {data.cliCommand ? <footer className="border-t pt-3"><CopyButton text={data.cliCommand} label="Copy CLI command" /></footer> : null}
      </> : null}
      </div>
    </Page>
  );
}

function VerificationSummary({ data, side }: { data: View; side: Side }) {
  if (data.verification.none) return <p className="hint">No checks selected. Task success is unverified.</p>;
  const rows = data.verification.rows ?? [];
  if (!rows.length) {
    const checks = data.verification.cells.find(cell => cell.side === side)?.checks ?? [];
    return <p className="hint">{checks.length ? checks.map(check => check.text).join(' · ') : 'Check results unavailable.'}</p>;
  }
  const results = new Map<string, number>();
  for (const row of rows) {
    const status = row[side]?.status.replaceAll('-', ' ') ?? 'unavailable';
    results.set(status, (results.get(status) ?? 0) + 1);
  }
  return <p className="text-ui">
    <span className="font-medium">Checks</span>{' · '}
    {[...results].map(([status, count]) => `${count} ${status}`).join(' · ')}
  </p>;
}

function MeasurementSummary({ data }: { data: View }) {
  const recorded = data.timeTokens.rows.find(row => row.name === 'Recorded time span');
  const timing = data.timeTokens.rows.find(row => row.name === 'Runner task phase');
  const knownTime = (value: string | undefined) => Boolean(value && !['—', 'Not recorded', 'Unavailable'].includes(value));
  const hasRunnerTime = timing && [timing.a, timing.b].every(knownTime);
  const time = hasRunnerTime ? timing : recorded;
  const workflow = data.workflowMeasurements;
  const tokenText = (side: Side) => {
    const measurement = workflow?.[side];
    if (measurement?.usageStatus === 'validated' && measurement.counters.total !== null) {
      return measurement.counters.total.toLocaleString('en-GB');
    }
    if (measurement?.usageStatus === 'partial') return 'Partial';
    if (measurement?.usageStatus === 'unvalidated') return 'Unvalidated';
    return 'Unavailable';
  };
  const input = (side: Side) => {
    const measurement = data.usageComparison?.[side];
    return measurement?.counters.input != null ? measurement.counters.input.toLocaleString('en-GB') : 'Unavailable';
  };
  const available = (value: string | undefined) => !value || value === '—' ? 'Unavailable' : value;
  return <PairRows label="Recorded time and usage" names={[data.a.profile, data.b.profile]} rows={[
    { name: time?.name ?? 'Recorded time span', a: available(time?.a), b: available(time?.b),
      scope: time?.scope, caveat: time?.caveat },
    ...(data.usageComparison?.a || data.usageComparison?.b ? [{ name: 'Measured input tokens', a: input('a'), b: input('b'),
      scope: { a: data.usageComparison.a?.scope ?? 'Unknown scope', b: data.usageComparison.b?.scope ?? 'Unknown scope' } }] : []),
    { name: 'Whole-workflow tokens', a: tokenText('a'), b: tokenText('b'),
      caveat: 'A token comparison needs compatible accounting and complete coverage on both sides.' },
  ]} />;
}

const eventFindings = new Set(['Tool labels', 'Compactions seen', 'Errors seen', 'Delegations seen']);

function BehaviorSummary({ data, toEvidence }: {
  data: View; toEvidence: (hash: string) => { hash: string; search: string };
}) {
  const findings = data.behaviorFindings ?? [];
  const observations = data.sessionControls?.rows.filter(row => row.status === 'different'
    && ['submitted-answers', 'temporary-delegation', 'output-observed'].includes(row.id))
    .map(row => ({ ...row, target: '#report-harness' })) ?? [];
  const events = [...observations, ...comparisonFacts(data).filter(fact => eventFindings.has(fact.name) && fact.status === 'different')]
    .slice(0, Math.max(0, 4 - findings.length));
  if (!findings.length && !events.length)
    return <p className="hint">No behavioral difference could be established from the available evidence.</p>;
  return <ul className="flex flex-col gap-2">
    {findings.map(finding => <li className="border-t py-2" key={finding.id}>
      <h3 className="text-body font-semibold">{finding.title}</h3>
      <div className="report-sides text-ui">
        {finding.cells.map(cell => <p className="min-w-0 wrap-anywhere" key={cell.side}>
          <SideText side={cell.side} className="font-medium">{cell.side.toUpperCase()} · {cell.profile}</SideText>{' · '}{cell.text}
        </p>)}
      </div>
      <Disclosure label={`Inspect evidence for ${finding.title}`} expandedLabel={`Hide evidence for ${finding.title}`}>
        <p className="hint">{finding.note}</p>
        <div className="report-sides">
          {finding.cells.map(cell => <div key={cell.side} className="min-w-0 flex flex-col gap-1">
            <SideText side={cell.side} className="font-medium">{cell.side.toUpperCase()} · {cell.profile}</SideText>
            {cell.steps.length ? <ul className="list-disc pl-5 text-ui">
              {cell.steps.map(step => <li key={step.id} className="wrap-anywhere">{step.text}
                {step.sourceLine !== null ? <span className="hint"> · Source line {step.sourceLine}</span> : null}
              </li>)}
            </ul> : <p className="hint">No cited step was retained for this side.</p>}
          </div>)}
        </div>
      </Disclosure>
    </li>)}
    {events.map(fact => <li className="border-t py-2" key={fact.name}>
      <h3 className="text-body font-semibold">{fact.name}</h3>
      <div className="report-sides text-ui">
        <p className="min-w-0 wrap-anywhere"><SideText side="a" className="font-medium">A · {data.a.profile}</SideText> · {fact.a}</p>
        <p className="min-w-0 wrap-anywhere"><SideText side="b" className="font-medium">B · {data.b.profile}</SideText> · {fact.b}</p>
      </div>
      <p className="hint">{fact.note}</p>
      <Link to={toEvidence(fact.target)} className="text-ui" preventScrollReset>Inspect evidence for {fact.name.toLowerCase()}</Link>
    </li>)}
  </ul>;
}

function RunFacts({ data }: { data: View }) {
  const rows = useMemo(() => {
    function paired(name: string, value: (side: Side) => string) {
      return { name, a: value('a'), b: value('b') };
    }
    const verification = paired('Verification', side => {
      if (data.verification.none) return 'None selected';
      const checks = data.verification.cells.find(cell => cell.side === side)?.checks ?? [];
      if (checks.some(check => check.status === 'error')) return 'Failure recorded';
      if (checks.length && checks.every(check => check.status === 'success')) return 'Checks passed';
      return 'Incomplete';
    });
    if (data.overview?.length) return [verification, ...data.overview];
    // Older reports have no measurement overview. Keep counts explicitly
    // scoped to recorded events instead of inferring task totals.
    const events = (side: Side) => data.replay?.[side]?.sessions.flatMap(session => session.events);
    const count = (name: string, kind?: string) => paired(name, side => {
      const entries = events(side);
      if (!entries?.length) return 'Unknown';
      return (kind ? entries.filter(event => event.kind === kind) : entries).length.toLocaleString();
    });
    return [verification, paired('Client', side => data[side].client),
      count('Replay events'), count('Tool calls seen', 'tool-call'), count('File events seen', 'file-change')];
  }, [data]);
  return <section className="comparison-run-facts flex flex-col p-0" aria-label="Run facts">
    <PairRows label="Run facts" names={[data.a.profile, data.b.profile]} rows={rows.map(row => ({ ...row, caveat: undefined }))} />
    {data.overview?.some(row => row.caveat) && <details className="hint pt-2">
      <summary>What the numbers cover</summary>
      {data.overview.map(row => row.caveat && <p key={row.name} className="mt-2"><strong>{row.name}</strong> · {row.caveat}</p>)}
    </details>}
    {!data.overview?.length ? <p className="hint">Only retained events are counted. Missing history can hide other activity.</p>
      : data.overview.some(row => row.name === 'Task and capture time') ? <p className="hint">Task and capture time includes startup and shutdown.</p> : null}
  </section>;
}

function excerpt(replay: SessionReplay | null | undefined, role: 'user' | 'assistant') {
  const roots = replay?.sessions.filter(session => session.parentId === null);
  const events = roots?.length === 1 ? roots[0]!.events : [];
  const matches = events.filter(event => isSessionMessage(event,role));
  const event = role === 'user' ? matches[0] : matches.at(-1);
  if (!event?.body?.trim() || event.bodyStatus !== 'included') return 'No complete message available.';
  return role === 'assistant' && event.body.length > 230 ? event.body.slice(0, 230) + '…' : event.body;
}

export function ClosingResponse({ replay, side, profile, onOpen, single = false }: { replay: SessionReplay; side: Side; profile: string; single?: boolean;
  onOpen: (side: Side, evidence: AgentEvidence, trigger: HTMLButtonElement) => void;
}) {
  const summary = useMemo(() => {
    const roots = replay.sessions.filter(session => session.parentId === null);
    return roots.length === 1 ? deriveAgentSummaries(replay).get(roots[0]!.id) : null;
  }, [replay]);
  const roots = replay.sessions.filter(session => session.parentId === null);
  const fallback = single && !summary?.result && roots.length === 1 ? [...roots[0]!.events].reverse().find(event =>
    event.kind === 'message' && event.role === 'assistant' && event.bodyStatus === 'included' && event.body?.trim()) : null;
  const result = summary?.result ?? (fallback?.body ? { event: fallback, sessionId: fallback.sessionId, text: fallback.body } : null);
  const event = result ? replay.sessions.find(session => session.id === result.sessionId)?.events.find(item => item.id === result.event.id) : null;
  const body = event?.bodyStatus === 'included' && typeof event.body === 'string' ? event.body : null;
  return <article className="panel min-w-0 flex flex-col gap-3" aria-label={`${profile} last recorded response`} style={single ? undefined : { borderTop: `3px solid var(--color-side-${side})` }}>
    {single ? <span className="font-semibold wrap-anywhere">{profile}</span> : <SideText side={side} className="font-semibold">{profile}</SideText>}
    {result && body !== null ? <>
      <p className="hint">{fallback ? 'Last recorded assistant message. Completion and final-answer status are unknown.' : summary?.resultNote ?? 'Recorded main-session response.'} This is not verification of success.</p>
      <Message align="start"><MessageContent><Bubble variant="secondary" className="max-w-full"><BubbleContent className="max-h-64 overflow-y-auto"><pre className="font-sans whitespace-pre-wrap wrap-break-word">{body}</pre></BubbleContent></Bubble></MessageContent></Message>
      <Disclosure label="Read full response" expandedLabel="Hide full response">
        <pre className="code-block max-h-[70vh] overflow-auto whitespace-pre-wrap wrap-break-word" style={{ background: 'var(--color-surface-raised)' }}>{body}</pre>
      </Disclosure>
      <Button variant="secondary" onClick={event => onOpen(side, { ...result, text: body }, event.currentTarget)}>Open response event</Button>
    </> : <p className="hint">{summary?.resultNote ?? 'A closing response cannot be identified for a unique main session.'}</p>}
  </article>;
}

function ResponseUnavailable({ profile }: { profile: string }) {
  return <article className="panel flex flex-col gap-2"><span className="font-semibold">{profile}</span><p className="hint">No native replay was captured for this side.</p></article>;
}

function PairRows({ label, names, rows, classify = false }: { label: string; names: [string, string]; classify?: boolean; rows: {
  name: string; a: ReactNode; b: ReactNode; label?: ComparisonLabel; caveat?: string; note?: ReactNode; scope?: { a: string; b: string };
}[] }) {
  return <div className={`report-pairs${classify ? ' report-pairs-classified' : ''}`} role="table" aria-label={`${label} comparison`}>
    <div className="report-pair-heading" role="row"><span role="columnheader">Item</span>
      {names.map((name, index) => <span role="columnheader" key={index}><SideText side={index ? 'b' : 'a'}>{name}</SideText></span>)}
      {classify ? <span role="columnheader">Recorded result</span> : null}</div>
    {rows.map(row => <Fragment key={row.name}><div className="report-pair-row" role="row">
      <div role="rowheader" className="report-pair-label"><span className="font-medium">{row.name}</span>{row.note}</div>
      {(['a', 'b'] as const).map((side, index) => <div role="cell" className={`report-pair-value report-pair-${side}`} key={side}>
        <span className="report-mobile-label"><SideText side={side}>{names[index]}</SideText></span>{classify && row.label === 'different' ? <SideText side={side}>{row[side]}</SideText> : row[side]}{row.scope ? <p className="hint">{row.scope[side]}</p> : null}
      </div>)}
      {classify ? <div role="cell" className="report-pair-result"><ComparisonBadge label={row.label ?? 'cannot-compare'} /></div> : null}
    </div>{row.caveat ? <div role="row"><div role="cell" aria-colspan={classify ? 4 : 3} className="report-pair-caveat hint">{row.caveat}</div></div> : null}</Fragment>)}
  </div>;
}

function associationLead(basis: View['association']['basis']) {
  return basis === 'recorded' || basis === 'recorded-later-differ' ? 'Same task:' : basis === 'user-declared' ? 'Your statement:' : 'Same task not shown:';
}
