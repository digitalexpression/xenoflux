import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { ApiError, apiGet, apiPost } from '@/api/client';
import type { ExecutionSelection, ReviewGroupPreview, ReviewGroupSummary, ReviewTaskDecision, ReviewTaskOptions, ReviewTaskPendingRequest, ReviewTaskPreview, ReviewTaskRequest, ReviewTaskStartResponse, ReviewTaskSummary, ReviewTaskView } from '@/api/types';
import { MAX_REVIEWERS, ReviewerFields, matchesProfile, nextReviewer, profileKey, reviewerRequest, type ReviewerDraft } from '@/components/ReviewerFields';
import { ReviewGroupPreviewFields } from '@/components/ReviewGroup';
import { clientLabel, groupHref, harnessHref, harnessVerdictLabel, recommendationLabel, reviewHref, reviewStatusLabel as labels } from '@/components/review-labels';
import { Disclosure } from '@/components/controls';
import { Loading } from '@/components/layout';
import { ErrorPanel, InfoNotice, SimulatedNote, WarningAlert } from '@/components/notices';
import { Button } from '@/components/ui/button';
import { NativeReviewRequest } from '@/components/NativeReviewRequest';

const terminal = new Set<ReviewTaskView['status']>(['completed', 'failed', 'cancelled', 'interrupted', 'uncertain']);
const knownPreStartRefusals = new Set(['review-preview-stale', 'review-profile-changed', 'invalid-review-task',
  'review-profile-access-blocked', 'review-profile-access-unavailable', 'review-profile-busy',
  'job-capacity', 'review-workspace-busy', 'run-active', 'review-active', 'review-uncertain', 'review-task-source-mismatch', 'review-source-changed', 'harness-implementation-unavailable']);

export function ReviewTaskPanel({ refId, title, options, tasks, groups, demo, implementation, implementationReviewId }: {
  refId: string; title: string; options: ReviewTaskOptions; tasks: ReviewTaskSummary[]; groups: ReviewGroupSummary[]; demo: boolean; implementation: boolean; implementationReviewId: string | null;
}) {
  const navigate = useNavigate();
  const [search, setSearch] = useSearchParams();
  const taskId = search.get('task');
  const taskIdRef = useRef(taskId);
  taskIdRef.current = taskId;
  const refIdRef = useRef(refId);
  refIdRef.current = refId;
  const initialProfile = options.profiles.find(item => item.ready) ?? options.profiles[0];
  const [profileKeyValue, setProfile] = useState(initialProfile ? profileKey(initialProfile) : '');
  const selectedProfile = options.profiles.find(item => profileKey(item) === profileKeyValue);
  const profile = selectedProfile?.name ?? '';
  const [extraReviewers, setExtraReviewers] = useState<ReviewerDraft[]>([]);
  const reviewerKey = useRef(1);
  const addReviewer = useRef<HTMLButtonElement>(null);
  const [cwd, setCwd] = useState(options.workspaces.find(item => item.available && matchesProfile(item, initialProfile))?.path ?? '');
  const [execution, setExecution] = useState<ExecutionSelection>({});
  const harness = Boolean(implementationReviewId);
  const defaultPrompt = harness ? options.harnessPrompt ?? '' : implementation ? options.implementationPrompt ?? '' : options.prompt;
  const [prompt, setPrompt] = useState(defaultPrompt);
  const [includeContent, setIncludeContent] = useState(options.includeRecordedContent);
  const [priorities, setPriorities] = useState('');
  const [includeCheckOutput, setIncludeCheckOutput] = useState(false);
  const [capped, setCapped] = useState(options.defaults.timeoutMs !== null);
  const [timeoutMs, setTimeoutMs] = useState(options.defaults.timeoutMs ?? 60000);
  const [preview, setPreview] = useState<ReviewTaskPreview | null>(null);
  const [groupPreview, setGroupPreview] = useState<ReviewGroupPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [task, setTask] = useState<ReviewTaskView | null>(null);
  const [taskError, setTaskError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [pollRevision, setPollRevision] = useState(0);
  const [unavailableRequests, setUnavailableRequests] = useState<string[]>([]);
  const taskEpoch = useRef(0);
  const loadedTaskId = useRef<string | null>(null);
  const busyRef = useRef(false);
  const pendingStartId = useRef<string | null>(null);
  const mounted = useRef(true);
  const formInitialized = useRef(options.profiles.length > 0);
  const startOutcomeUnknown = useRef(false);
  const formError = useRef<HTMLDivElement>(null);
  const previewPanel = useRef<HTMLElement>(null);
  const previewTrigger = useRef<HTMLButtonElement>(null);
  const actionErrorSummary = useRef<HTMLDivElement>(null);
  const base = `/api/reports/${encodeURIComponent(refId)}/review-tasks`;
  const setBusyNow = (value: boolean) => { busyRef.current = value; setBusy(value); };
  const inputChanged = () => { setPreview(null); setGroupPreview(null); setError(null); };
  const reviewTitle = harness ? 'Review the harness' : implementation ? 'Review implementations' : 'Review this comparison';
  const formSearch: Record<string, string> = implementationReviewId ? { new: '1', implementationReview: implementationReviewId }
    : implementation ? { new: '1', implementation: '1' } : {};

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { if (error) formError.current?.focus(); }, [error]);
  useEffect(() => {
    if (preview || groupPreview) { previewPanel.current?.focus({ preventScroll: true }); previewPanel.current?.scrollIntoView({ block: 'start' }); }
  }, [preview, groupPreview]);
  useEffect(() => { if (actionError) actionErrorSummary.current?.focus(); }, [actionError]);
  useEffect(() => {
    // Direct task links can load their record before the report's form defaults.
    if (formInitialized.current || !options.profiles.length) return;
    formInitialized.current = true;
    const selected = options.profiles.find(item => item.ready) ?? options.profiles[0];
    if (!selected) return;
    setProfile(profileKey(selected)); setCwd(options.workspaces.find(item => item.available && matchesProfile(item, selected))?.path ?? '');
    setPrompt(defaultPrompt); setIncludeContent(options.includeRecordedContent);
    setCapped(options.defaults.timeoutMs !== null); setTimeoutMs(options.defaults.timeoutMs ?? 60000);
  }, [options, defaultPrompt]);

  const refreshTask = useCallback(async (id: string, epoch = taskEpoch.current) => {
    try {
      const result = await apiGet<ReviewTaskView>(`/api/review-tasks/${encodeURIComponent(id)}`);
      if (!mounted.current || taskIdRef.current !== id || taskEpoch.current !== epoch) return null;
      setTask(result); setTaskError(null);
      if (startOutcomeUnknown.current) { startOutcomeUnknown.current = false; setActionError(null); }
      return result;
    } catch (reason) {
      if (!mounted.current || taskIdRef.current !== id || taskEpoch.current !== epoch) return null;
      setTaskError(reason instanceof ApiError ? reason.message : String(reason));
      return null;
    }
  }, []);

  useEffect(() => {
    const epoch = ++taskEpoch.current;
    if (!taskId) { loadedTaskId.current = null; setTask(null); setTaskError(null); setActionError(null); return; }
    if (pendingStartId.current === taskId) { loadedTaskId.current = taskId; return; }
    if (loadedTaskId.current !== taskId) {
      loadedTaskId.current = taskId; setTask(null); setTaskError(null); setActionError(null); setUnavailableRequests([]);
    }
    let active = true;
    let timer: number | undefined;
    const poll = async () => {
      if (!active) return;
      const result = await refreshTask(taskId, epoch);
      if (!active || taskEpoch.current !== epoch) return;
      if (result && !terminal.has(result.status)) timer = window.setTimeout(poll, 1500);
    };
    void poll();
    return () => { active = false; if (timer !== undefined) window.clearTimeout(timer); if (taskEpoch.current === epoch) taskEpoch.current++; };
  }, [taskId, pollRevision, refreshTask]);

  useEffect(() => { setUnavailableRequests([]); }, [taskId]);
  useEffect(() => {
    if (pendingStartId.current !== taskId) { pendingStartId.current = null; setBusyNow(false); }
  }, [taskId]);

  function reconnectTask() {
    if (!taskId || busyRef.current) return;
    setTaskError(null); setActionError(null); setPollRevision(value => value + 1);
  }

  async function prepare(event: React.FormEvent) {
    event.preventDefault();
    if (busyRef.current) return;
    setBusyNow(true); setError(null);
    const sourceRef = refId;
    const first = reviewerRequest(options, { profileKey: profileKeyValue, cwd, execution });
    const shared: Omit<ReviewTaskRequest, keyof typeof first> = { prompt, includeRecordedContent: !harness && !implementation && includeContent, timeoutMs: capped ? timeoutMs : null,
      ...(implementationReviewId ? { implementationReviewId, ...(priorities.trim() ? { priorities: priorities.trim() } : {}) }
        : implementation ? { implementation: true, includeCheckOutput } : {}) };
    try {
      if (extraReviewers.length) {
        const result = await apiPost<ReviewGroupPreview>(`/api/reports/${encodeURIComponent(refId)}/review-groups/preview`,
          { ...shared, reviewers: [first, ...extraReviewers.map(row => reviewerRequest(options, row))] });
        if (mounted.current && refIdRef.current === sourceRef) setGroupPreview(result);
        return;
      }
      const result = await apiPost<ReviewTaskPreview>(`${base}/preview`, { ...first, ...shared });
      if (harness && result.ready && !result.harness) throw new Error('The review preview did not include the harness evidence packet.');
      if (implementation && result.ready && !result.implementation) throw new Error('The review preview did not include the implementation packet.');
      if (mounted.current && refIdRef.current === sourceRef) setPreview(result);
    } catch (reason) { if (mounted.current && refIdRef.current === sourceRef) setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { if (mounted.current) setBusyNow(false); }
  }

  async function start() {
    if (!preview?.ready || !preview.previewToken || busyRef.current) return;
    const token = preview.previewToken;
    setBusyNow(true); setError(null); setActionError(null); pendingStartId.current = token;
    setTask(null); setTaskError(null); setSearch({ ...formSearch, task: token }, { replace: true });
    try {
      const started = await apiPost<ReviewTaskStartResponse>(base, { previewToken: token });
      if (!mounted.current || pendingStartId.current !== token || taskIdRef.current !== token) return;
      pendingStartId.current = null;
      window.dispatchEvent(new Event('xenoflux-info-changed'));
      setPreview(null);
      setPollRevision(value => value + 1);
      navigate(`/reports/r.${encodeURIComponent(started.id)}/reviews?task=${encodeURIComponent(started.id)}${implementationReviewId ? `&implementationReview=${encodeURIComponent(implementationReviewId)}` : implementation ? '&implementation=1' : ''}`, { replace: true });
    } catch (reason) {
      if (!mounted.current || pendingStartId.current !== token || taskIdRef.current !== token) return;
      pendingStartId.current = null;
      const message = reason instanceof ApiError ? reason.message : String(reason);
      if (reason instanceof ApiError && (knownPreStartRefusals.has(reason.code) || reason.code?.startsWith('catalog-'))) {
        setSearch(formSearch, { replace: true }); setTask(null); setTaskError(null); setPreview(null); setError(message);
      } else {
        startOutcomeUnknown.current = true;
        setActionError(`${message} The start outcome is unknown. The task ID remains in the URL; reconnect to check it. No automatic retry was sent.`);
        setPollRevision(value => value + 1);
      }
    } finally { if (mounted.current && taskIdRef.current === token) setBusyNow(false); }
  }

  async function startGroup() {
    if (!groupPreview || busyRef.current) return;
    const { previewToken } = groupPreview;
    setBusyNow(true); setError(null);
    try { await apiPost(`/api/reports/${encodeURIComponent(refId)}/review-groups`, { previewToken }); }
    catch (reason) {
      if (!mounted.current) return;
      // A refusal means nothing started. Otherwise the group page checks the outcome without sending Start again.
      if (reason instanceof ApiError && reason.status >= 400 && reason.status < 500) {
        setGroupPreview(null); setError(reason.message); setBusyNow(false);
        return;
      }
    }
    if (!mounted.current || refIdRef.current !== refId) return;
    window.dispatchEvent(new Event('xenoflux-info-changed'));
    setBusyNow(false); setGroupPreview(null);
    navigate(groupHref(refId, previewToken));
  }

  async function cancel() {
    if (!taskId || busyRef.current || !task || terminal.has(task.status)) return;
    const epoch = ++taskEpoch.current;
    setBusyNow(true); setActionError(null);
    try { await apiPost(`/api/review-tasks/${encodeURIComponent(taskId)}/cancel`); }
    catch (reason) { if (taskIdRef.current === taskId && taskEpoch.current === epoch) setActionError(reason instanceof ApiError ? reason.message : String(reason)); }
    finally { if (taskIdRef.current === taskId && taskEpoch.current === epoch) { setBusyNow(false); setPollRevision(value => value + 1); } }
  }

  async function respond(request: ReviewTaskPendingRequest, response: ReviewTaskDecision) {
    if (!taskId || busyRef.current) return;
    const epoch = ++taskEpoch.current;
    setBusyNow(true); setActionError(null);
    try {
      await apiPost(`/api/review-tasks/${encodeURIComponent(taskId)}/requests/${encodeURIComponent(request.requestId)}`, { response });
    } catch (reason) {
      if (taskIdRef.current === taskId && taskEpoch.current === epoch) {
        setActionError(reason instanceof ApiError ? reason.message : String(reason));
        if (reason instanceof ApiError && reason.code === 'stale-review-request') setUnavailableRequests(ids => [...new Set([...ids, request.requestId])]);
      }
    } finally { if (taskIdRef.current === taskId && taskEpoch.current === epoch) { setBusyNow(false); setPollRevision(value => value + 1); } }
  }

  const assessment = task?.implementation;
  const recommendation = assessment?.recommendation;
  const harnessAssessment = task?.harness;
  const harnessRecommendation = harnessAssessment?.recommendation;
  const disclosure = preview?.harness ?? preview?.implementation;
  const originalRef = task?.sourceRef ?? refId;
  const earlierReview = task?.implementationReviewId ?? implementationReviewId;

  if (taskId) return <section className="review-task flex flex-col gap-4 min-w-0 wrap-anywhere" aria-labelledby="review-task-state">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h2 id="review-task-state" className="text-heading">{harnessAssessment || earlierReview ? 'Harness review' : assessment || implementation ? 'Implementation review' : 'Review task'}</h2>
      {task ? <span className="meta" role="status" aria-live="polite">{labels[task.status]}</span> : null}
    </div>
    {taskError ? <ErrorPanel title="Review task unavailable" actions={<Button variant="secondary" disabled={busy} onClick={reconnectTask}>Retry connection</Button>}>{taskError}</ErrorPanel> : null}
    {actionError ? <div ref={actionErrorSummary} tabIndex={-1}><ErrorPanel title="Review task action failed">{actionError}</ErrorPanel></div> : null}
    {!task && !taskError ? <Loading label={pendingStartId.current === taskId ? 'Starting review…' : 'Reconnecting to review task…'} /> : null}
    {task ? <>
      <div className="review-task-facts">
      <p className="text-ui">{task.title} · profile <span className="font-medium">{task.profile}</span>{task.client ? ` · ${clientLabel[task.client]}` : ''}</p>
      {!terminal.has(task.status) ? <p className="hint">Working directory <span className="font-mono">{task.cwd || 'Unavailable'}</span></p> : null}
      <Link className="link text-ui self-start" to={`/reports/${encodeURIComponent(task.reportRef)}`}>Open its comparison and evidence</Link>
      </div>
      {task.pendingRequests.length && task.status !== 'waiting-for-user' ? <InfoNotice title="Native request unavailable"><p>The saved request is not waiting in a live native session and cannot be replayed.</p></InfoNotice> : null}
      {task.pendingRequests.filter(request => task.status === 'waiting-for-user' && !unavailableRequests.includes(request.requestId)).map(request => <NativeReviewRequest key={request.requestId} request={request} busy={busy || task.pendingRequests[0]?.requestId !== request.requestId} onRespond={(response: ReviewTaskDecision) => respond(request, response)} />)}
      {unavailableRequests.length ? <InfoNotice title="Native request unavailable"><p>This request is no longer active. No response was submitted; it cannot be replayed.</p></InfoNotice> : null}
      {task.groupId && task.sourceRef ? <Link className="link text-ui self-start" to={groupHref(task.sourceRef, task.groupId)}>Compare with the other reviewers</Link> : null}
      {earlierReview ? <Link className="link text-ui self-start" to={reviewHref(earlierReview)}>
        Open the implementation judgment
      </Link> : null}
      {assessment && terminal.has(task.status) ? <section className="panel flex flex-col gap-2" aria-labelledby="implementation-recommendation">
        <h3 id="implementation-recommendation" className="text-body font-semibold">Reviewer recommendation</h3>
        {recommendation ? <>
          <p className="text-ui font-semibold">{recommendationLabel[recommendation.verdict]}</p>
          <p className="text-ui whitespace-pre-wrap">{recommendation.reason}</p>
          {recommendation.citations.length ? <p className="text-ui">Evidence cited <span className="font-mono">{recommendation.citations.join(' · ')}</span></p> : null}
        </> : <p className="text-ui font-semibold">No validated recommendation</p>}
        {assessment.note ? <p className="hint">{assessment.note}</p> : null}
        {!demo && task.status === 'completed' && recommendation
          ? <Link className="btn btn-secondary self-start" to={harnessHref(task.reportRef, task.id)}>Review the harness</Link> : null}
        <p className="hint">Your code and setup choices are saved separately on the comparison.</p>
        {assessment.limitations.length ? <ul className="text-ui list-disc pl-5">{assessment.limitations.map((limit, index) => <li key={index}>{limit}</li>)}</ul> : null}
        {assessment.packet ? <Disclosure label="Show frozen evidence packet" expandedLabel="Hide frozen evidence packet">
          <pre className="font-mono text-ui whitespace-pre-wrap wrap-anywhere overflow-auto max-h-96">{assessment.packet}</pre>
        </Disclosure> : null}
      </section> : null}
      {harnessAssessment && terminal.has(task.status) ? <section className="panel flex flex-col gap-2" aria-labelledby="harness-recommendation">
        <h3 id="harness-recommendation" className="text-body font-semibold">Setup recommendation</h3>
        {harnessRecommendation ? <>
          <p className="text-ui font-semibold">{harnessVerdictLabel[harnessRecommendation.verdict]}</p>
          {harnessRecommendation.inputSavings ? <p className="text-ui">
            {harnessVerdictLabel[harnessRecommendation.inputSavings]} recorded fewer input tokens within the comparable scope.
          </p> : <p className="text-ui">No verified input savings.</p>}
          <p className="hint">AI interpretation. Xenoflux checks citations, but the reviewer’s claims may be wrong.</p>
          <p className="text-ui whitespace-pre-wrap">{harnessRecommendation.reason}</p>
          {harnessRecommendation.hypotheses.length ? <div>
            <h4 className="text-ui font-semibold">Hypotheses</h4>
            <ul className="text-ui list-disc pl-5">{harnessRecommendation.hypotheses.map((item, index) => <li key={index}>{item}</li>)}</ul>
          </div> : null}
          {harnessRecommendation.nextChange ? <div>
            <h4 className="text-ui font-semibold">One change to try</h4>
            <p className="text-ui whitespace-pre-wrap">{harnessRecommendation.nextChange}</p>
          </div> : null}
          {harnessRecommendation.citations.length ? <p className="text-ui">Evidence cited <span className="font-mono">{harnessRecommendation.citations.join(' · ')}</span></p> : null}
        </> : <p className="text-ui font-semibold">No validated setup recommendation</p>}
        {harnessAssessment.note ? <p className="hint">{harnessAssessment.note}</p> : null}
        {harnessAssessment.limitations.length ? <ul className="text-ui list-disc pl-5">{harnessAssessment.limitations.map((limit, index) => <li key={index}>{limit}</li>)}</ul> : null}
        {harnessAssessment.packet ? <Disclosure label="Show frozen evidence packet" expandedLabel="Hide frozen evidence packet">
          <pre className="font-mono text-ui whitespace-pre-wrap wrap-anywhere overflow-auto max-h-96">{harnessAssessment.packet}</pre>
        </Disclosure> : null}
      </section> : null}
      {task.response ? <section className="review-response panel flex flex-col gap-3" aria-labelledby="review-task-response">
        <h3 id="review-task-response" className="text-body font-semibold">{task.response.status === 'complete' ? 'Captured response' : task.response.status === 'partial' ? 'Partial response' : 'Response unavailable'}</h3>
        {task.response.text && (recommendation || harnessRecommendation) ? <Disclosure label="Show captured text" expandedLabel="Hide captured text">
          <div className="text-ui whitespace-pre-wrap break-words">{task.response.text}</div>
        </Disclosure> : task.response.text ? <div className="text-ui whitespace-pre-wrap break-words">{task.response.text}</div>
          : <p className="text-ui">{task.response.reason ?? 'No response text was captured.'}</p>}
        {!assessment && !harnessAssessment ? <p className="hint">Natural-language output is shown as captured; it does not create ratings or a verdict.</p> : null}
      </section> : null}
      {task.error ? <ErrorPanel title="Review task did not complete">{task.error}</ErrorPanel> : null}
      <Disclosure label="Show run details" expandedLabel="Hide run details">
        <div className="flex flex-col gap-3">
          <div className="review-record-note">
            {terminal.has(task.status) ? <p className="hint">Working directory <span className="font-mono">{task.cwd || 'Unavailable'}</span></p> : null}
            {task.context ? <p className="hint">{task.context.surface.toUpperCase()} · {task.context.rootMode} root · {task.context.executionLocation}</p> : null}
            <p className="hint">{task.threadId ? 'Native session recorded. Identifiers are in the technical details.' : 'Native session identity has not been recorded.'}</p>
            <p className="hint">Requested model {task.execution?.model ?? 'profile default'} · effort {task.execution?.reasoningEffort ?? 'profile default'}</p>
          </div>
          <section className="review-record-note">
            <h3 className="text-ui font-semibold">{task.nativeSettings ? 'Native settings reported' : 'Native settings unknown'}</h3>
            <p className="hint">{task.nativeSettings ? 'These settings come from the native session. Effective provider settings remain unverified.' : 'The task record does not establish the settings or provider used.'}</p>
            {task.nativeSettings && Object.entries(task.nativeSettings).filter(([key, value]) => /model|provider|effort/i.test(key) && (typeof value === 'string' || typeof value === 'number')).map(([key, value]) => <p className="hint" key={key}>{key} <span className="font-mono">{String(value)}</span></p>)}
          </section>
          {task.shutdown ? <section className="review-record-note"><h3 className="text-ui font-semibold">Native process shutdown</h3><p className="hint">{task.shutdown.status}{task.shutdown.groupTerminated ? ' · process group terminated' : ' · process-group shutdown is not confirmed'}</p></section>
            : terminal.has(task.status) ? <section className="review-record-note"><h3 className="text-ui font-semibold">Native process shutdown unknown</h3><p className="hint">The saved task contains no shutdown result.</p></section> : null}
          {task.limits.map(limit => <p className="hint" key={limit}>{limit}</p>)}
          {task.threadId || task.nativeSettings || task.shutdown ? <Disclosure label="Show task technical details" expandedLabel="Hide task technical details"><pre className="font-mono text-ui whitespace-pre-wrap wrap-anywhere">{JSON.stringify({ threadId: task.threadId, turnId: task.turnId, responseThreadId: task.response?.threadId ?? null, responseTurnId: task.response?.turnId ?? null, requestedExecution: task.execution, nativeSettings: task.nativeSettings, sourceEvidenceFingerprint: task.sourceEvidenceFingerprint, inputFingerprint: task.inputFingerprint, promptSha256: task.promptSha256, includeRecordedContent: task.includeRecordedContent, shutdown: task.shutdown }, null, 2)}</pre></Disclosure> : null}
          {task.frozenPrompt ? <Disclosure label="Show frozen review prompt" expandedLabel="Hide frozen review prompt">
            <pre className="font-mono text-ui whitespace-pre-wrap wrap-anywhere">{task.frozenPrompt}</pre>
          </Disclosure> : null}
        </div>
      </Disclosure>
      {demo ? <SimulatedNote>Demo task result is simulated; no model task starts.</SimulatedNote> : null}
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" disabled={busy} onClick={reconnectTask}>{task ? 'Refresh task' : 'Retry task connection'}</Button>
        {task && !terminal.has(task.status) ? <Button variant="secondary" busy={busy} busyLabel="Cancelling…" onClick={() => void cancel()}>Cancel review</Button> : null}
      </div>
    </> : null}
    {task?.sourceRef && task.sourceRef !== refId ? <Link className="btn self-start" to={`/reports/${encodeURIComponent(task.sourceRef)}/reviews${assessment || implementation ? '?new=1&implementation=1' : ''}`}>Open source report reviews</Link> : null}
    <Button variant="secondary" disabled={busy} onClick={() => {
      if (earlierReview) {
        navigate(harnessHref(originalRef, earlierReview));
      } else if (assessment && task?.sourceRef) {
        navigate(`/reports/${encodeURIComponent(task.sourceRef)}/reviews?new=1&implementation=1`);
      } else {
        setPreview(null); setSearch(formSearch); setTask(null);
      }
    }}>Return to review form</Button>
  </section>;

  if (!options.profiles.length) return <section className="panel flex flex-col gap-3" aria-labelledby="start-review"><h2 id="start-review" tabIndex={-1} className="text-heading">{reviewTitle}</h2><WarningAlert title="No profiles available">Configure a profile before starting a review task.</WarningAlert></section>;
  if (harness && !options.harnessPrompt) return <section className="panel flex flex-col gap-3" aria-labelledby="start-review">
    <h2 id="start-review" className="text-heading">{reviewTitle}</h2>
    <InfoNotice title="Harness review unavailable"><p>Open a completed implementation review to choose the evidence for this stage.</p></InfoNotice>
  </section>;
  if (implementation && !options.implementationPrompt) return <section className="panel flex flex-col gap-3" aria-labelledby="start-review">
    <h2 id="start-review" tabIndex={-1} className="text-heading">{reviewTitle}</h2><InfoNotice title="Implementation review unavailable">
      <p>Open the comparison review to work with the report evidence available here.</p>
      <Link className="link" to={`/reports/${encodeURIComponent(refId)}/reviews?new=1`}>Review this comparison</Link>
    </InfoNotice>
  </section>;
  return <section className="review-preparation flex flex-col gap-4 min-w-0 wrap-anywhere" aria-labelledby="start-review">
    <h2 id="start-review" tabIndex={-1} className="text-heading">{reviewTitle}</h2>
    <p className="text-ui">{harness
      ? 'Preview the implementation judgment, setup differences and scoped measurements the reviewer will receive.'
      : implementation
      ? 'Choose a reviewer, then preview the task, candidate changes, and check evidence available for this comparison.'
      : 'Choose a profile and its normal workspace, inspect the prompt and retained report content, then preview the exact inputs. No model starts until you select Start review.'}</p>
    {demo ? <SimulatedNote>The demo uses this same form and shows a simulated review result. No model task starts.</SimulatedNote> : null}
    <form className="review-prepare-grid" onSubmit={prepare}>
      <div className="review-prepare-fields panel flex flex-col gap-4">
      {extraReviewers.length ? <h3 className="text-body font-semibold">Reviewer 1</h3> : null}
      <ReviewerFields idPrefix="review" options={options} value={{ profileKey: profileKeyValue, cwd, execution }} disabled={busy}
        onChange={next => { setProfile(next.profileKey); setCwd(next.cwd); setExecution(next.execution); inputChanged(); }} />
      {extraReviewers.map((reviewer, index) => <fieldset key={reviewer.key} className="review-section flex flex-col gap-4 min-w-0">
        <legend className="sr-only">Reviewer {index + 2}</legend>
        <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-body font-semibold">Reviewer {index + 2}</h3>
          <Button variant="secondary" disabled={busy} aria-label={`Remove reviewer ${index + 2}`}
            onClick={() => { setExtraReviewers(rows => rows.filter(row => row.key !== reviewer.key)); inputChanged(); addReviewer.current?.focus(); }}>Remove</Button></div>
        <ReviewerFields idPrefix={`review-${reviewer.key}`} options={options} value={reviewer} disabled={busy}
          onChange={next => { setExtraReviewers(rows => rows.map(row => row.key === reviewer.key ? { ...next, key: row.key } : row)); inputChanged(); }} />
      </fieldset>)}
      {harness || implementation ? <div className="flex flex-col gap-2">
        <Button ref={addReviewer} variant="secondary" className="self-start" disabled={busy || extraReviewers.length + 1 >= MAX_REVIEWERS}
          onClick={() => { setExtraReviewers(rows => [...rows, nextReviewer(options, [{ profileKey: profileKeyValue, cwd }, ...rows], ++reviewerKey.current)]); inputChanged(); }}>Add another reviewer</Button>
        <p className="hint">{extraReviewers.length ? 'Reviewers in separate workspaces run at the same time. Those sharing a workspace take turns.'
          : `Up to ${MAX_REVIEWERS} reviewers can judge the same evidence independently.`}</p>
      </div> : <p className="hint">Choose a separate workspace for each simultaneous review.</p>}
      {implementationReviewId ? <div>
        <Link className="link text-ui" to={reviewHref(implementationReviewId)}>
          Open the implementation judgment
        </Link>
        <label htmlFor="harness-priorities" className="field-label mt-2">Setup priorities <span className="muted font-normal">(optional)</span></label>
        <textarea id="harness-priorities" className="input" rows={3} maxLength={1000} value={priorities} disabled={busy}
          onChange={event => { setPriorities(event.target.value); inputChanged(); }} />
      </div> : null}
      <div><label htmlFor="review-prompt" className="field-label">Review prompt</label><textarea id="review-prompt" className="input" rows={6} value={prompt} disabled={busy} onChange={event => { setPrompt(event.target.value); inputChanged(); }} /></div>
      </div><section className="review-prepare-limits panel flex flex-col gap-4" aria-labelledby="review-content-limits"><h3 id="review-content-limits" className="text-body font-semibold">Content and limits</h3>
      {harness ? <p className="text-ui">The packet includes the frozen judgment and scoped evidence. Preview its contents before starting.</p> : implementation
        ? <label className="flex gap-2 items-start text-ui"><input type="checkbox" checked={includeCheckOutput} disabled={busy} onChange={event => { setIncludeCheckOutput(event.target.checked); inputChanged(); }} />Include retained, redacted check output</label>
        : <label className="flex gap-2 items-start text-ui"><input type="checkbox" checked={includeContent} disabled={busy} onChange={event => { setIncludeContent(event.target.checked); inputChanged(); }} />Include recorded report content</label>}
      <fieldset className="flex flex-col gap-2"><legend className="field-label">Model turn time limit</legend>
        <label className="flex gap-2 items-center text-ui"><input type="radio" name="review-time-cap" checked={!capped} disabled={busy} onChange={() => { setCapped(false); inputChanged(); }} />No time cap (default)</label>
        <label className="flex flex-wrap gap-2 items-center text-ui"><input type="radio" name="review-time-cap" checked={capped} disabled={busy} onChange={() => { setCapped(true); inputChanged(); }} />Limit to <input aria-label="Time limit in minutes" className="input w-24" type="number" min={1} max={1440} value={Math.max(1, Math.round(timeoutMs / 60000))} onChange={event => { setTimeoutMs(Math.max(60000, Number(event.target.value) * 60000)); setCapped(true); inputChanged(); }} disabled={!capped || busy} /> minutes</label>
      </fieldset>
      {error ? <div ref={formError} tabIndex={-1}><ErrorPanel title="Review could not start">{error}</ErrorPanel></div> : null}
      <Button ref={previewTrigger} type="submit" variant="primary" busy={busy} busyLabel="Preparing…" disabled={!profile || !prompt.trim() || extraReviewers.some(row => !row.profileKey)}>{extraReviewers.length ? 'Preview reviews' : 'Preview review'}</Button>
      <p className="hint">Preview freezes the inputs without starting a model. Starting uses the selected profile’s normal native workspace and permissions.</p></section>
    </form>
    {preview ? <section ref={previewPanel} tabIndex={-1} className="review-preview panel flex flex-col gap-4" role="region" aria-label="Review task preview">
      <h3 className="text-body font-semibold">Review preview · {preview.title}</h3>
      {!preview.ready ? <WarningAlert title={preview.blocked?.title ?? 'Review is not ready'}>{preview.blocked?.reason ?? 'Resolve the reported issue before starting.'}</WarningAlert> : null}
      {disclosure?.overlap.length ? <WarningAlert title="Reviewer used in the comparison">
        <p>This reviewer uses the same client and profile as {disclosure.overlap.length === 2 ? 'both sides' : `side ${disclosure.overlap[0]}`}.</p>
      </WarningAlert> : null}
      <section className="review-preview-inputs flex flex-col gap-2" aria-labelledby="exact-review-inputs"><h4 id="exact-review-inputs" className="text-body font-semibold">Exact task inputs</h4>
        <p>Source comparison: {title} · report reference <span className="font-mono">{refId}</span></p>
        <p>Profile: <span className="font-mono">{preview.profile}</span>{preview.client ? ` · ${clientLabel[preview.client]}` : ''}
          {preview.surface ? ` · ${preview.surface.toUpperCase()} · ${preview.rootMode ? preview.rootMode + ' root' : 'root mode unknown'} · ${preview.executionLocation ?? 'location unknown'}` : ''}</p>
        <p>Working directory: <span className="font-mono break-all">{preview.cwd}</span></p>
        <p>Executable: <span className="font-mono">{preview.executable}</span></p>
        <p>Requested model {preview.model ?? 'profile default'} · reasoning effort {preview.reasoningEffort ?? 'profile default'}</p>
        <p>Model turn limit: {preview.timeoutMs === null ? 'uncapped' : `${Math.ceil(preview.timeoutMs / 60000)} minutes`}</p>
        <p>Recorded content: {preview.contentChoice}</p>
        <p>{preview.summary}</p>
        <p>Effective prompt (sent unchanged):</p><pre className="font-mono text-ui whitespace-pre-wrap break-words">{preview.effectivePrompt}</pre>
        {disclosure ? <>
          <p>Candidate 1 corresponds to side A. Candidate 2 corresponds to side B.</p>
          <Disclosure label="Show exact evidence packet" expandedLabel="Hide evidence packet">
            <pre className="font-mono text-ui whitespace-pre-wrap wrap-anywhere overflow-auto max-h-96">{disclosure.packet}</pre>
          </Disclosure>
          {disclosure.limitations.length ? <ul className="text-ui list-disc pl-5">{disclosure.limitations.map((limit, index) => <li key={index}>{limit}</li>)}</ul> : null}
        </> : null}
      </section>
      <section className="review-section flex flex-col gap-2" aria-labelledby="review-scope-limits"><h4 id="review-scope-limits" className="text-body font-semibold">Scope and limits</h4>
        {disclosure ? <>
          <p>The prompt asks the reviewer to read the packet without making changes. Actual access to the workspace, other files, and tools follows the selected profile’s native permissions.</p>
          <p>Xenoflux retains the comparison separately for reopening. Inspect the packet for private content.</p>
        </> : <>
          <p>The task uses normal native history and runtime behavior. The prompt refers to this report; it does not isolate the session from other files or local tools.</p>
          <p>Redacting recorded session content does not remove private prose or code from report files that are included.</p>
        </>}
        <div className="review-effects">
          <div><h5 className="text-ui font-semibold">Will do</h5><ul className="text-ui list-disc pl-5">{preview.willDo.map(item => <li key={item}>{item}</li>)}</ul></div>
          <div><h5 className="text-ui font-semibold">Will not do</h5><ul className="text-ui list-disc pl-5">{preview.never.map(item => <li key={item}>{item}</li>)}</ul></div>
        </div>
        {preview.limits.length ? <div><h5 className="text-ui font-semibold">Limits</h5><ul className="text-ui list-disc pl-5">{preview.limits.map(item => <li key={item}>{item}</li>)}</ul></div> : null}
      </section>
      <div className="review-input-files"><h4 className="text-ui font-semibold">Input files</h4>{preview.inputs.map(file => <div className="text-ui" key={file.name}><p className="m-0">{file.name}</p><p className="hint break-all">Location: {file.path}</p><Disclosure label="Show file size and SHA-256" expandedLabel="Hide file details"><p className="font-mono text-ui">{file.bytes} bytes · SHA-256 {file.sha256}</p></Disclosure></div>)}</div>
      <div className="flex flex-wrap gap-2"><Button variant="primary" busy={busy} busyLabel="Starting…" disabled={!preview.ready || !preview.previewToken} onClick={() => void start()}>Start review</Button>
        <Button variant="secondary" disabled={busy} onClick={() => { setPreview(null); previewTrigger.current?.focus(); }}>Edit review</Button></div>
    </section> : null}
    {groupPreview ? <section ref={previewPanel} tabIndex={-1} className="review-preview panel flex flex-col gap-4" role="region" aria-label="Independent reviews preview">
      <h3 className="text-body font-semibold">Review preview · {groupPreview.title}</h3>
      <ReviewGroupPreviewFields preview={groupPreview} />
      <div className="flex flex-wrap gap-2"><Button variant="primary" busy={busy} busyLabel="Starting…" onClick={() => void startGroup()}>Start {groupPreview.reviewers.length} reviews</Button>
        <Button variant="secondary" disabled={busy} onClick={() => { setGroupPreview(null); previewTrigger.current?.focus(); }}>Edit reviews</Button></div>
    </section> : null}
    {groups.length ? <section className="flex flex-col gap-2" aria-labelledby="prior-review-groups"><h3 id="prior-review-groups" className="text-body font-semibold">Independent reviews</h3>
      {groups.map(item => <div key={item.id} className="review-task-row flex flex-wrap gap-3 items-center justify-between">
        <div className="min-w-0"><p className="text-ui m-0">{item.stage === 'harness' ? 'Harness' : 'Implementation'} · {item.reviewers.length} reviewers · {item.reviewers.join(', ')}</p><p className="hint">{item.createdAt}</p></div>
        <Link className="btn btn-secondary" to={groupHref(refId, item.id)} aria-label={`Open ${item.reviewers.length} independent ${item.stage} reviews from ${item.createdAt}`}>Open reviews</Link>
      </div>)}
    </section> : null}
    {tasks.length ? <section className="flex flex-col gap-2" aria-labelledby="prior-review-tasks"><h3 id="prior-review-tasks" className="text-body font-semibold">Review tasks</h3>
      {tasks.map(item => <div key={item.id} className="review-task-row flex flex-wrap gap-3 items-center justify-between">
        <div className="min-w-0"><p className="text-ui m-0">{item.stage ? (item.stage === 'harness' ? 'Harness review · ' : 'Implementation review · ') : ''}{item.profile}{item.client ? ` · ${clientLabel[item.client]}` : ''} · {labels[item.status]}</p><p className="hint">{item.createdAt}</p>
          {item.execution ? <p className="hint">Requested {item.execution.model ?? 'profile default'} · effort {item.execution.reasoningEffort ?? 'profile default'}</p> : null}
          {item.observedModel || item.observedEffort ? <p className="hint">Reported {item.observedModel ?? 'unknown model'} · effort {item.observedEffort ?? 'unknown'}</p> : null}
          <p className="text-ui m-0">{item.summary}</p></div><div className="flex flex-wrap gap-2">
        {!demo && item.canReviewHarness ? <Link className="btn btn-secondary" to={harnessHref(refId, item.id)}>Review the harness</Link> : null}
        <Button variant="secondary" aria-label={`Open review by ${item.profile} from ${item.createdAt}`} onClick={() => navigate(`/reports/r.${encodeURIComponent(item.id)}/reviews?task=${encodeURIComponent(item.id)}`)}>Open task</Button></div>
      </div>)}
    </section> : null}
  </section>;
}
