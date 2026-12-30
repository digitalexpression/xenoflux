import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { Check, ChevronRight, Circle, CircleAlert, Columns2, CornerDownRight, FilePenLine, ListChecks, Minus, Play, ShieldCheck } from 'lucide-react';
import { ApiError, apiGet, apiPost } from '@/api/client';
import type { ExecutionSelection, ReviewTaskDecision, RunAdvanced, RunOptions, RunPreview, RunProfileOption, RunRequest, RunView } from '@/api/types';
import { NativeReviewRequest } from '@/components/NativeReviewRequest';
import { StatusBadge } from '@/components/badges';
import { Loading, LoadError, Page, PageTitle, useInfo } from '@/components/layout';
import { ErrorPanel, InfoNotice, SimulatedNote, WarningAlert } from '@/components/notices';
import { ProfileChip, SideText } from '@/components/profile';
import { RunSetupDifferences, RunSetupPair, runProfileKey, runSetupDifferenceCount } from '@/components/run-setup-pair';
import { CheckSuggestions, CriteriaDraft, RestoreTask, SavedTaskList, SaveTask, TaskSource } from '@/components/saved-tasks';
import { Button } from '@/components/ui/button';
import { useResource } from '@/lib/useResource';
import { cn } from '@/lib/cn';
import { clearDraft, loadDraft, saveDraft } from '@/lib/run-draft';

function notifyInfoChanged() { window.dispatchEvent(new Event('xenoflux-info-changed')); }

function defaultRepository(repositories: RunOptions['repositories'], profiles: (RunProfileOption | undefined)[]) {
  return repositories.find(({ path }) => profiles.every(profile => profile?.boundRepositories?.includes(path) ?? true));
}

/** Autonomous runs replace the native permission mode, so an explicit conflicting choice rules them out. */
function allowsAutonomous(client: RunProfileOption['client'], permissionMode?: string) {
  return !permissionMode || !client || client === 'codex' || (client === 'copilot' && permissionMode === 'assisted');
}

function RunStages({ review = false }: { review?: boolean }) {
  return <nav className="run-stages" aria-label="Preparation stages"><ol>
    {[
      { label: 'Task and source', target: 'task-heading', Icon: FilePenLine },
      { label: 'Two setups', target: 'profiles-heading', Icon: Columns2 },
      { label: 'Checks and limits', target: 'checks-heading', Icon: ShieldCheck },
    ].map(({ label, target, Icon }) => <li key={target}><Link to={`${review ? '/runs/new' : ''}#${target}`}><Icon size={16} aria-hidden="true" />{label}</Link></li>)}
    <li><span className="run-stage-review" aria-current={review ? 'step' : undefined}><ListChecks size={16} aria-hidden="true" />Review and start</span></li>
  </ol></nav>;
}

function NotInThisBuild() {
  return (
    <Page current="compare" title="Run a new task">
      <PageTitle title="Run a new task" />
      <InfoNotice title="Not available in this build yet">Running a new task from the app comes in a later build. Use <span className="font-mono">xfx audit run</span> in the meantime, or compare sessions you already have.</InfoNotice>
      <div><Link className="btn" to="/compare/sessions">Use existing sessions</Link></div>
    </Page>
  );
}

export function RunNew() {
  const info = useInfo();
  const [params] = useSearchParams();
  const [generation, setGeneration] = useState(0);
  if (!info?.features.runs) return <NotInThisBuild />;
  const from = params.get('from') ?? undefined, savedTask = params.get('task') ?? undefined;
  if (from || savedTask) return <Page current="compare" title="Run a new task">
    <PageTitle breadcrumb={[{ label: 'Comparisons', to: '/comparisons' }, { label: 'Run a new task' }]} title="Run a new task" />
    <RestoreTask key={from ?? savedTask} from={from} task={savedTask} />
  </Page>;
  return <RunForm key={generation} onClear={() => { clearDraft(); setGeneration(value => value + 1); }} />;
}

function RunForm({ onClear }: { onClear: () => void }) {
  const navigate = useNavigate();
  const location = useLocation();
  const options = useResource(() => apiGet<RunOptions>('/api/runs/new'), 'run-options');
  const draft = loadDraft();
  const [restoredFrom] = useState(draft?.origin);
  const [origin, setOrigin] = useState(draft?.origin);
  const [task, setTask] = useState(draft?.task ?? '');
  const [criteria, setCriteria] = useState(draft?.criteria ?? '');
  const [files, setFiles] = useState(() => draft?.fileRulesFormat === 'lines' ? draft.files : draft?.files.replaceAll(',', '\n') ?? '');
  const [fileRulesFormat, setFileRulesFormat] = useState<RunRequest['fileRulesFormat']>(() => draft ? draft.fileRulesFormat : 'lines');
  const [a, setA] = useState(draft?.a ? runProfileKey({ name: draft.a, client: draft.clients?.a }) : '');
  const [b, setB] = useState(draft?.b ? runProfileKey({ name: draft.b, client: draft.clients?.b }) : '');
  const profileEdits = useRef<Partial<Record<'a' | 'b', string>>>({});
  const inherited: ExecutionSelection = { reasoningEffort: draft?.advanced?.reasoningEffort || undefined };
  const [temporary, setTemporary] = useState<NonNullable<RunRequest['temporary']>>(draft?.temporary ?? {});
  const [execution, setExecution] = useState(draft?.execution ?? { a: inherited, b: inherited });
  const [repository, setRepository] = useState(draft?.repository ?? '');
  const repositoryEdited = useRef(false);
  const [repositoryEditing, setRepositoryEditing] = useState(false);
  const [repositoryError, setRepositoryError] = useState(false);
  const [commit, setCommit] = useState(draft?.commit ?? '');
  const [checks, setChecks] = useState(draft?.checks ?? []);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [advanced, setAdvanced] = useState<RunAdvanced | null>(() => {
    if (!draft?.advanced) return null;
    const { timeMinutes, outputMiB, program, setup, reasoningEffort, networkAccess, approvalsReviewer, autonomous, approvalsDefault, setupTimeoutMinutes, checkTimeoutMinutes } = draft.advanced;
    return { timeMinutes, outputMiB, program, setup, reasoningEffort, networkAccess, approvalsReviewer,
      autonomous: approvalsDefault ? undefined : autonomous, setupTimeoutMinutes, checkTimeoutMinutes };
  });
  const [taskError, setTaskError] = useState(false);
  const ids = { task: useId(), criteria: useId(), files: useId(), repo: useId(), commit: useId(), taskError: useId(), advanced: useId(), repos: useId() };
  const data = options.data;
  useEffect(() => {
    // Restored inputs never fall back to another profile or repository.
    if (!data || restoredFrom) return;
    const ready = data.profiles.filter(p => p.ready).map(runProfileKey);
    const defaultA = ready[0] || '', defaultB = ready[1] || defaultA;
    // A user can select a profile between the first form paint and this effect.
    // Keep that selection and its settings together, including an explicit clear.
    const edits = profileEdits.current;
    if (!a && edits.a === undefined && defaultA) chooseProfile('a', defaultA);
    if (!b && edits.b === undefined && defaultB) chooseProfile('b', defaultB);
    if (!repository && !repositoryEdited.current) {
      const initialProfiles = [edits.a ?? (a || defaultA), edits.b ?? (b || defaultB)]
        .map(key => data.profiles.find(profile => runProfileKey(profile) === key));
      const first = defaultRepository(data.repositories, initialProfiles);
      if (first) { setRepository(first.path); setCommit(first.commit); }
    }
  }, [data]);
  useEffect(() => {
    if (!data || !['#task-heading', '#profiles-heading', '#checks-heading'].includes(location.hash)) return;
    const heading = document.getElementById(location.hash.slice(1));
    heading?.focus({ preventScroll: true });
    heading?.scrollIntoView({ block: 'start' });
  }, [data, location.hash, location.key]);

  const left = data?.profiles.find(profile => runProfileKey(profile) === a);
  const right = data?.profiles.find(profile => runProfileKey(profile) === b);
  const hasNetworkToggle = [left, right].some(profile => profile && profile.client !== 'claude-code');
  const hasClaude = [left, right].some(profile => profile?.client === 'claude-code');
  const setups = {
    a: { name: left?.name ?? a, client: left?.client, execution: execution.a, temporary: temporary.a },
    b: { name: right?.name ?? b, client: right?.client, execution: execution.b, temporary: temporary.b },
  };
  const differences = runSetupDifferenceCount(setups);
  const autonomousAvailable = allowsAutonomous(left?.client, execution.a.permissionMode) && allowsAutonomous(right?.client, execution.b.permissionMode);
  // An untouched control follows the default; any explicit choice stays, including Profile default.
  const approvalsDefault = !advanced?.approvalsReviewer && advanced?.autonomous === undefined;
  const approvals = advanced?.approvalsReviewer ?? ((approvalsDefault ? autonomousAvailable : advanced?.autonomous) ? 'autonomous' : '');
  function chooseProfile(side: 'a' | 'b', key: string) {
    const defaults = data?.profiles.find(profile => runProfileKey(profile) === key)?.comparisonDefaults;
    (side === 'a' ? setA : setB)(key);
    setTemporary(current => ({ ...current, [side]: defaults?.temporary }));
    setExecution(current => ({ ...current, [side]: defaults?.execution ?? {} }));
  }
  function changeRepository(path: string) {
    repositoryEdited.current = true;
    setRepository(path);
    setRepositoryError(false);
    setExecution({ a: left?.comparisonDefaults?.execution ?? {}, b: right?.comparisonDefaults?.execution ?? {} });
    setTemporary({ a: left?.comparisonDefaults?.temporary, b: right?.comparisonDefaults?.temporary });
    const match = data?.repositories.find(item => item.path === path.trim());
    setCommit(match?.commit ?? 'HEAD');
  }
  function currentDraft(): RunRequest {
    const clients = { a: left?.client, b: right?.client };
    return { ...(origin ? { origin } : {}), ...(temporary.a || temporary.b ? { temporary } : {}), task, criteria, files, fileRulesFormat, a: left?.name ?? a, b: right?.name ?? b,
      ...(clients.a || clients.b ? { clients } : {}), repository: repository.trim(), commit, checks, execution,
      advanced: { ...(advanced ?? defaultAdvanced()), autonomous: approvals === 'autonomous', approvalsDefault } };
  }
  function validSource() {
    if (!task.trim()) { setTaskError(true); document.getElementById(ids.task)?.focus(); return false; }
    if (!data?.simulated && !repository.trim().startsWith('/')) { setRepositoryError(true); document.getElementById(ids.repo)?.focus(); return false; }
    return true;
  }
  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!validSource()) return;
    const request = currentDraft();
    saveDraft(request);
    navigate('/runs/new/review', { state: request });
  }
  const cap = data?.defaults;
  function defaultAdvanced(): RunAdvanced {
    return { timeMinutes: cap?.timeMinutes ?? 15, outputMiB: cap?.outputMiB ?? 8, program: '', setup: [] };
  }
  function updateAdvanced(change: Partial<RunAdvanced> | ((settings: RunAdvanced) => Partial<RunAdvanced>)) {
    setAdvanced(old => {
      const settings = old ?? defaultAdvanced();
      return { ...settings, ...(typeof change === 'function' ? change(settings) : change) };
    });
  }
  return (
    <Page current="compare" title="Run a new task">
      <PageTitle breadcrumb={[{ label: 'Comparisons', to: '/comparisons' }, { label: 'Compare a task' }, { label: 'Run a new task' }]} title="Run a new task" />
      <RunStages />
      {data?.simulated ? <SimulatedNote>Runs are simulated; no model task starts and no files are copied.</SimulatedNote> : null}
      {options.error ? <LoadError error={options.error} onRetry={options.reload} /> : null}
      {options.loading && !data ? <Loading label="Checking profiles and projects…" /> : null}
      {data && !data.simulated ? restoredFrom ? <TaskSource origin={restoredFrom} onClear={onClear} /> : <SavedTaskList /> : null}
      {data ? (
        <form className="run-preparation" onSubmit={submit} noValidate>
            <section className="panel p-0" aria-labelledby="task-heading">
              <div className="panel-head run-paired-panel-head"><h2 id="task-heading" className="run-paired-title" tabIndex={-1}><FilePenLine size={16} aria-hidden="true" /> Task and source</h2></div>
              <div className="run-preparation-section">
              <div>
                <label htmlFor={ids.task} className="field-label">What should both profiles do?</label>
                <textarea id={ids.task} className="input" rows={2} value={task} onChange={event => { setTask(event.target.value); setTaskError(false); }}
                  aria-invalid={taskError || undefined} aria-describedby={`${ids.task}-hint${taskError ? ` ${ids.taskError}` : ''}`} />
                {taskError ? <p id={ids.taskError} className="text-ui mt-1" style={{ color: 'var(--color-error)' }}>Describe the task both profiles should do.</p> : null}
                <p id={`${ids.task}-hint`} className="hint mt-1">Both sides share this task. Add separate guidance under Two setups.</p>
              </div>
              <div>
                <label htmlFor={ids.criteria} className="field-label">Acceptance criteria <span className="muted font-normal">(optional)</span></label>
                <textarea id={ids.criteria} className="input" rows={2} value={criteria} aria-describedby={`${ids.criteria}-hint`} onChange={event => setCriteria(event.target.value)} />
                <p id={`${ids.criteria}-hint`} className="hint mt-1">What a finished result must do. Added below the task; the next step shows the exact text both agents receive.</p>
                <CriteriaDraft task={task} files={files} checks={checks} onUse={text => setCriteria(current => current.trim() ? `${current.trimEnd()}\n${text}` : text)} />
              </div>
            <div className="run-source" role="group" aria-label="Source">
              <div className="run-source-fields">
                <div className="min-w-0">
                  <label htmlFor={ids.repo} className="field-label">Repository</label>
                  <input id={ids.repo} list={ids.repos} className="input font-mono" value={repository}
                    aria-invalid={repositoryError || undefined} aria-describedby={`${ids.repo}-hint`}
                    onFocus={() => setRepositoryEditing(true)} onBlur={() => setRepositoryEditing(false)} onChange={event => changeRepository(event.target.value)} />
                  <datalist id={ids.repos}>{data.repositories.map(r => <option key={r.path} value={r.path} />)}</datalist>
                  <p id={`${ids.repo}-hint`} className={repositoryError ? 'text-ui mt-1' : 'meta mt-1'} style={repositoryError ? { color: 'var(--color-error)' } : undefined}>
                    {repositoryError ? 'Enter the full path to a Git repository, starting with /.' : 'Enter a full Git repository path or choose a saved project.'}
                  </p>
                </div>
                <div className="min-w-0">
                  <label htmlFor={ids.commit} className="field-label">Commit or branch</label>
                  <input id={ids.commit} className="input font-mono" value={commit} onChange={event => setCommit(event.target.value)} />
                </div>
              </div>
              <p className="hint">Each profile starts in its own copy of this commit. Uncommitted edits and untracked or ignored files aren’t included.</p>
              <div className="min-w-0">
                <label htmlFor={ids.files} className="field-label">Files it may change <span className="muted font-normal">(optional)</span></label>
                <textarea id={ids.files} className="input font-mono" rows={2} value={files} aria-describedby={`${ids.files}-hint`}
                  onChange={event => { setFiles(event.target.value); setFileRulesFormat('lines'); }} />
                <p id={`${ids.files}-hint`} className="meta mt-1">Enter one relative path or wildcard per line, such as <code>src/**/*.ts</code>. Reports flag edits outside this list.</p>
              </div>
            </div>
            </div>
            </section>
            <RunSetupPair setups={setups} selected={{ a, b }} profiles={data.profiles} workspace={repository}
              workspaceEditing={repositoryEditing} simulated={data.simulated}
              onTemporaryChange={(side, value) => setTemporary(current => ({ ...current, [side]: value }))}
              onProfileChange={(side, key) => { profileEdits.current[side] = key; chooseProfile(side, key); }}
              onExecutionChange={(side, value) => setExecution(current => ({ ...current, [side]: value }))}
              onSwap={() => { setA(b); setB(a); setTemporary(current => ({ a: current.b, b: current.a })); setExecution(current => ({ a: current.b, b: current.a })); }} />
            <section className="panel p-0" aria-labelledby="checks-heading">
              <div className="panel-head run-paired-panel-head">
                <h2 id="checks-heading" className="run-paired-title" tabIndex={-1}><ShieldCheck size={16} aria-hidden="true" /> Checks and limits</h2>
                <Button variant="ghost-link" onClick={() => setChecks(list => [...list, { name: '', command: '' }])}>Add a check command</Button>
              </div>
              <div className="run-preparation-section">
              {checks.length === 0 ? <p className="text-ui"><span className="font-medium">No verification checks selected.</span> <span className="muted">Checks are optional and verify only their stated criteria.</span></p> : null}
              {!data.simulated ? <CheckSuggestions key={`${repository.trim()}\n${commit}`} repository={repository.trim()} commit={commit}
                checks={checks} setup={advanced?.setup ?? []} onAddCheck={check => setChecks(list => [...list, check])}
                onAddSetup={command => { updateAdvanced(old => ({ setup: [...old.setup, command] })); setSettingsOpen(true); }} /> : null}
              {checks.map((check, index) => (
                <div key={index} className="flex flex-wrap gap-3 items-end">
                  <div className="min-w-[160px]"><label className="field-label" htmlFor={`check-name-${index}`}>Name</label>
                    <input id={`check-name-${index}`} className="input" value={check.name} onChange={event => setChecks(list => list.map((c, i) => i === index ? { ...c, name: event.target.value } : c))} /></div>
                  <div className="flex-1 min-w-[220px]"><label className="field-label" htmlFor={`check-cmd-${index}`}>Command you already use</label>
                    <input id={`check-cmd-${index}`} className="input font-mono" value={check.command} onChange={event => setChecks(list => list.map((c, i) => i === index ? { ...c, command: event.target.value } : c))} /></div>
                  <Button onClick={() => setChecks(list => list.filter((_, i) => i !== index))}>Remove</Button>
                </div>
              ))}
              {checks.length ? <p className="text-ui" style={{ color: 'var(--color-warning)' }}>Checks run in each profile’s copy after its task, as ordinary programs on this Mac, outside the model sandbox. Only add commands you trust.</p> : null}
            <div className="run-limits" role="group" aria-labelledby="advanced-heading">
              <h3 id="advanced-heading" className="text-body font-semibold">Run settings</h3>
              <div className="flex flex-wrap gap-x-6 gap-y-3 items-end">
                <div className="flex-1 min-w-[180px]">
                  <label className="field-label" htmlFor={`${ids.advanced}-approvals`}>Approvals</label>
                  <select id={`${ids.advanced}-approvals`} className="input" value={approvals} aria-describedby={`${ids.advanced}-approvals-hint`}
                    onChange={event => {
                      const value = event.target.value;
                      updateAdvanced({ autonomous: value === 'autonomous', approvalsReviewer: value === 'user' || value === 'auto_review' ? value : undefined });
                    }}>
                    <option value="">Profile default</option>
                    <option value="user">Ask me</option>
                    <option value="auto_review">Automatic review</option>
                    <option value="autonomous">Autonomous</option>
                  </select>
                </div>
                {hasNetworkToggle ? <label className="flex items-center gap-2 min-h-9 text-ui">
                  <input type="checkbox" checked={advanced?.networkAccess ?? true} aria-describedby={hasClaude ? `${ids.advanced}-network` : undefined}
                    onChange={event => updateAdvanced({ networkAccess: event.target.checked })} />
                  Allow network access
                </label> : null}
              </div>
              <p id={`${ids.advanced}-approvals-hint`} className="hint">{approvals === 'autonomous'
                ? 'Agents work without asking you. Xenoflux never retries a blocked side or widens its permissions.'
                : approvalsDefault ? 'A selected permission mode conflicts with autonomous execution, so each profile’s approval policy applies.'
                  : 'A side may wait for your answer in Comparison progress.'}</p>
              {hasClaude ? <p id={`${ids.advanced}-network`} className="hint">Claude Code uses the selected profile’s network policy.</p> : null}
              <button type="button" className="btn btn-link self-start text-left" aria-expanded={settingsOpen} aria-controls={ids.advanced} onClick={() => setSettingsOpen(value => !value)}>
                <ChevronRight size={14} aria-hidden="true" />{settingsOpen ? 'Hide advanced settings' : `${advanced?.timeMinutes ?? cap?.timeMinutes} min per run · ${advanced?.outputMiB ?? cap?.outputMiB ?? 8} MiB output · ${advanced?.setup.length ?? 0} setup commands`}
              </button>
              <div id={ids.advanced} hidden={!settingsOpen} className="flex flex-col gap-3 text-ui">
                <div className="flex flex-wrap gap-3">
                  <div className="flex-1 min-w-[140px]"><label className="field-label" htmlFor={`${ids.advanced}-time`}>Time per run (minutes)</label><input id={`${ids.advanced}-time`} type="number" min="1" max="240" className="input" value={advanced?.timeMinutes ?? cap?.timeMinutes ?? 15} onChange={event => updateAdvanced({ timeMinutes: Number(event.target.value) })} /></div>
                  <div className="flex-1 min-w-[140px]"><label className="field-label" htmlFor={`${ids.advanced}-output`}>Output cap (MiB)</label><input id={`${ids.advanced}-output`} type="number" min="1" max="64" className="input" value={advanced?.outputMiB ?? cap?.outputMiB ?? 8} onChange={event => updateAdvanced({ outputMiB: Number(event.target.value) })} /></div>
                  {([['setupTimeoutMinutes', 'Time per setup command (minutes)'], ['checkTimeoutMinutes', 'Time per check (minutes)']] as const).map(([key, label]) =>
                    <div key={key} className="flex-1 min-w-[180px]"><label className="field-label" htmlFor={`${ids.advanced}-${key}`}>{label}</label><input id={`${ids.advanced}-${key}`} type="number" min="1" max="60" className="input" aria-describedby={`${ids.advanced}-timeouts`} value={advanced?.[key] ?? 1} onChange={event => updateAdvanced({ [key]: Number(event.target.value) })} /></div>)}
                </div>
                <p id={`${ids.advanced}-timeouts`} className="hint">Setup and checks also count toward the time per run.</p>
                <div className="flex flex-wrap gap-3">
                  <div className="flex-1 min-w-[200px]"><label className="field-label" htmlFor={`${ids.advanced}-program`}>Codex program <span className="font-normal muted">(blank uses profile default)</span></label><input id={`${ids.advanced}-program`} placeholder={cap?.program || 'Profile default'} className="input font-mono" value={advanced?.program ?? ''} onChange={event => updateAdvanced({ program: event.target.value })} /></div>
                </div>
                {(advanced?.setup ?? []).map((item, index) => {
                  const nameId = `${ids.advanced}-setup-${index}-name`;
                  const commandId = `${ids.advanced}-setup-${index}-command`;
                  return (
                    <div key={index} className="flex flex-wrap gap-3 items-end">
                      <div className="flex-1 min-w-[160px]">
                        <label className="field-label" htmlFor={nameId}>Setup name</label>
                        <input id={nameId} className="input" value={item.name} onChange={event => updateAdvanced({ setup: (advanced?.setup ?? []).map((entry, i) => i === index ? { ...entry, name: event.target.value } : entry) })} />
                      </div>
                      <div className="flex-[2] min-w-[220px]">
                        <label className="field-label" htmlFor={commandId}>Command</label>
                        <input id={commandId} className="input font-mono" value={item.command} onChange={event => updateAdvanced({ setup: (advanced?.setup ?? []).map((entry, i) => i === index ? { ...entry, command: event.target.value } : entry) })} />
                      </div>
                      <Button onClick={() => setAdvanced(old => old && ({ ...old, setup: old.setup.filter((_, i) => i !== index) }))}>Remove</Button>
                    </div>
                  );
                })}
                <div><Button className="border-dashed" onClick={() => updateAdvanced(old => ({ setup: [...old.setup, { name: '', command: '' }] }))}>Add setup command</Button></div>
                <p className="hint">Overrides apply to this run only; saved profile settings stay as they are.</p>
              </div>
            </div></div></section>
          <div className="run-action-bar">
            <p className="meta">{differences} {differences === 1 ? 'difference' : 'differences'} · Runs in parallel</p>
            {!data.simulated ? <SaveTask saved={origin?.task} request={() => validSource() ? currentDraft() : null} onSaved={(task, input) => {
              if (repository.trim() !== input.repository || commit !== input.commit) return;
              const next = { ...origin, task: { id: task.id, revision: task.revision } };
              setOrigin(next); setCommit(task.commit);
              saveDraft({ ...currentDraft(), commit: task.commit, origin: next });
            }} /> : null}
            <Button type="submit" variant="primary" disabled={!a || !b}>Review before starting <ListChecks size={16} aria-hidden="true" /></Button>
          </div>
        </form>
      ) : null}
    </Page>
  );
}

export function RunReview() {
  const info = useInfo();
  const navigate = useNavigate();
  const request = loadDraft();
  const preview = useResource(() => request ? apiPost<RunPreview>('/api/runs/preview', request) : Promise.reject(new Error('Nothing to review. Describe the task first.')), JSON.stringify(request));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!info?.features.runs) return <NotInThisBuild />;
  const data = preview.data;
  const projectTrust = data?.ready ? data.projectTrust ?? [] : [];

  async function start() {
    if (!request || !preview.data?.previewToken || busy) return;
    setBusy(true); setError(null);
    try {
      const run = await apiPost<{ id: string }>('/api/runs', { previewToken: preview.data.previewToken });
      notifyInfoChanged();
      clearDraft();
      navigate(`/runs/${encodeURIComponent(run.id)}`);
    } catch (reason) { setError(reason instanceof ApiError ? reason.message : String(reason)); setBusy(false); }
  }
  const startButton = data?.ready && data.previewToken ? <Button variant="primary" busy={busy} busyLabel="Starting…"
    aria-describedby={projectTrust.length ? 'run-project-trust-description' : undefined} onClick={() => void start()}>
    <Play size={16} aria-hidden="true" /> Start 2 model runs
  </Button> : null;
  return (
    <Page current="compare" title="Review before starting">
      <div className="run-review">
      <PageTitle breadcrumb={[{ label: 'Comparisons', to: '/comparisons' }, { label: 'Run a new task', to: '/runs/new' }, { label: 'Review' }]} title="Review before starting" />
      <RunStages review />
      {data?.simulated ? <SimulatedNote>Starting is simulated; no model task starts.</SimulatedNote> : null}
      {preview.error ? <ErrorPanel title="Can’t review this run" actions={<><Button onClick={preview.reload}>Refresh preview</Button><Link className="btn" to="/runs/new">Back to edit</Link></>}>{preview.error.message}</ErrorPanel> : null}
      {preview.loading && !data ? <Loading label="Checking profiles, project and commit…" rows={2} /> : null}
      {data?.ready && !data.previewToken ? <ErrorPanel title="Preview cannot be started" actions={<><Button onClick={preview.reload}>Refresh preview</Button><Link className="btn" to="/runs/new">Back to edit</Link></>}>The app did not return a start token. Nothing has started.</ErrorPanel> : null}
      {data ? (
        <>
          {data.blocked ? (
            <WarningAlert title={data.blocked.title} actions={<><Link className="btn btn-primary" to="/profiles">Open Profiles</Link><Link className="btn" to="/runs/new">Choose another profile</Link></>}>
              <p>{data.blocked.reason}</p>
              <p className="mt-2"><Button disabled aria-describedby="start-reason">Start 2 model runs</Button> <span id="start-reason" className="hint">Unavailable until this is resolved.</span></p>
            </WarningAlert>
          ) : (
            <section className="run-ready" aria-labelledby="ready">
              <p id="ready" className="flex flex-wrap gap-2 items-center"><StatusBadge status="success">Ready to start</StatusBadge><span className="hint">Profiles, project and commit checked · nothing has started</span></p>
              <p className="flex flex-wrap items-center gap-2"><ProfileChip side="a" name={data.runs[0]!.profile} /><ProfileChip side="b" name={data.runs[1]!.profile} /><span className="text-ui">{data.summary}</span></p>
              {request?.origin?.run ? <p className="hint">Start creates a new comparison linked to the <Link to={`/runs/${request.origin.run}`}>earlier one</Link>. The earlier comparison doesn’t change.</p> : null}
              {data.checks.length ? <p className="text-ui">{data.checks.length} {data.checks.length === 1 ? 'check runs' : 'checks run'} after each task.</p>
                : <div className="run-verification-note"><p className="text-ui font-medium">No verification checks selected.</p><p className="hint">The result will be unverified. Finishing the task won’t show whether the change works.</p><Link to="/runs/new#checks-heading">Add a check</Link></div>}
            </section>
          )}
          <div className="run-review-details">
            <section className="panel p-0" aria-labelledby="d-task">
              <div className="panel-head run-paired-panel-head"><h2 id="d-task" className="run-paired-title"><FilePenLine size={16} aria-hidden="true" /> Task and pinned source</h2>
                <Link to="/runs/new#task-heading" className="btn btn-link">Edit task and source</Link></div>
              <div className="run-preparation-section">
                <p className="text-ui">{data.guidance?.a || data.guidance?.b ? 'Shared task before the additions below' : 'Both agents receive exactly this text:'}</p>
                <blockquote className="run-task-text text-ui m-0 whitespace-pre-wrap wrap-anywhere">{data.task}</blockquote>
                {(['a', 'b'] as const).map(side => data.guidance?.[side] ? <div key={side} className="flex flex-col gap-1">
                  <SideText side={side}>{side === 'a' ? 'Left' : 'Right'} only · appended to the task</SideText>
                  <blockquote className="run-task-text text-ui m-0 whitespace-pre-wrap wrap-anywhere">{data.guidance[side]?.trimStart()}</blockquote>
                </div> : null)}
                {data.files ? <div className="text-ui"><p>Files it may change</p><p className="font-mono whitespace-pre-wrap wrap-anywhere">{data.files}</p></div> : null}
                <DetailList id="d-where" title="Where each run starts" items={data.where} />
              </div>
            </section>
            {request ? <RunSetupDifferences request={request} profiles={{ a: data.runs.find(run => run.side === 'a')?.profile ?? request.a,
              b: data.runs.find(run => run.side === 'b')?.profile ?? request.b }} /> : null}
            <div className="flex flex-wrap gap-2">
              <Link className="btn btn-link" to="/runs/new#profiles-heading">Edit the two setups</Link>
              <Link className="btn btn-link" to="/runs/new#checks-heading">Edit checks and limits</Link>
            </div>
            <section className="panel p-0" aria-labelledby="review-limits">
              <div className="panel-head run-paired-panel-head"><h2 id="review-limits" className="run-paired-title"><ShieldCheck size={16} aria-hidden="true" /> Checks and limits</h2></div>
              <div className="run-preparation-section">
                {data.checks.length ? <DetailList id="d-checks" title="Verification" items={[...data.checks, 'Checks run in each copy as ordinary programs on this Mac, outside the model sandbox.']} /> : null}
                <DetailList id="d-limits" title="Execution limits" items={data.limits} />
                <details className="run-review-disclosure">
                  <summary className="btn btn-link"><ChevronRight size={14} aria-hidden="true" /> Prepared run details</summary>
                  <div className="run-preparation-section px-0">
                    <section className="flex flex-col gap-2" aria-labelledby="d-runs"><h3 id="d-runs" className="text-body font-semibold">Comparison sides</h3>
                      <ul className="run-review-sides">{data.runs.map(run => (
                        <li key={run.side} className="run-review-side">
                          <SideText side={run.side}>{run.side === 'a' ? 'Left' : 'Right'} · {run.profile}</SideText><span className="text-ui wrap-anywhere">{run.text}</span>{run.note ? <span className="hint wrap-anywhere">{run.note}</span> : null}
                        </li>))}</ul></section>
                    <DetailList id="d-advanced" title="Run settings" items={request?.advanced ? [`Time limit: ${request.advanced.timeMinutes} minutes per run`, `Output cap: ${request.advanced.outputMiB} MiB`, `Codex program: ${request.advanced.program || 'profile default'}`, ...(request.advanced.setup.length ? request.advanced.setup.map(item => `Setup ${item.name || '(unnamed)'}: ${item.command}`) : ['No setup commands'])] : ['Profile defaults apply.']} />
                    <div className="flex flex-wrap gap-4">
                      <DetailList id="d-will" title="Starting will" items={data.willDo} />
                      <DetailList id="d-never" title="It never" items={data.never} />
                    </div>
                  </div>
                </details>
              </div>
            </section>
          </div>
          {error ? <ErrorPanel title="Start request failed" actions={<Button onClick={() => { setError(null); preview.reload(); }}>Refresh preview</Button>}>{error} The preview token is retained. Refresh it only after checking the error; a network failure may leave the start outcome uncertain.</ErrorPanel> : null}
          {projectTrust.length ? <WarningAlert title="Project trust">
            <p id="run-project-trust-description">Start saves these folders as trusted projects in the listed profiles. The entries remain after the comparison.</p>
            <ul className="mt-2 flex flex-col gap-1 wrap-anywhere">{projectTrust.map(({ profile, client, paths }) => (
              <li key={`${client ?? 'codex'}:${profile}`}>
                <span className="font-medium">{profile}</span>
                <ul>{paths.map(path => <li key={path}><code>{path}</code></li>)}</ul>
              </li>
            ))}</ul>
          </WarningAlert> : null}
          {!data.blocked ? <div className="run-action-bar" data-sticky={Boolean(startButton && !projectTrust.length) || undefined}><Link className="btn" to="/runs/new">Back to edit</Link>{startButton}</div> : null}
        </>
      ) : null}
      </div>
    </Page>
  );
}

function DetailList({ id, title, items }: { id: string; title: string; items: string[] }) {
  return (
    <section className="flex flex-col gap-1" aria-labelledby={id}>
      <h3 id={id} className="text-body font-semibold">{title}</h3>
      <ul className="text-ui list-disc pl-5 flex flex-col gap-1 wrap-anywhere">{items.map(item => <li key={item}>{item}</li>)}</ul>
    </section>
  );
}

// The recorded task can include acceptance criteria; the heading needs only its first line.
const taskTitle = (task: string) => task.trim().split('\n', 1)[0]!;

const END_STATUS: Record<RunView['state'], 'neutral' | 'warning' | 'error'> = {
  running: 'neutral', finished: 'neutral', 'finished-partial': 'neutral', cancelled: 'neutral', 'check-failed': 'error', 'time-limit': 'warning', interrupted: 'warning', 'cannot-tidy': 'warning', failed: 'error',
};

export function RunProgress() {
  const { id = '' } = useParams();
  const info = useInfo();
  const [data, setData] = useState<RunView | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<Error | null>(null);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [busy, setBusy] = useState(false);
  const [announce, setAnnounce] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);
  const [pollError, setPollError] = useState<string | null>(null);
  const readSequence = useRef(0);
  const routeGeneration = useRef(0);
  const currentRoute = useRef(id);
  currentRoute.current = id;
  const readQueue = useRef<Promise<unknown>>(Promise.resolve());
  const pollInFlight = useRef(false);
  const previousState = useRef<RunView['state'] | null>(null);
  const running = data?.state === 'running';
  const readRun = useCallback((routeId: string) => {
    const route = routeGeneration.current;
    const sequence = ++readSequence.current;
    setLoading(true);
    setLoadError(null);
    const request = readQueue.current.catch(() => undefined).then(() => apiGet<RunView>(`/api/runs/${encodeURIComponent(routeId)}`));
    readQueue.current = request;
    return request.then(next => {
      if (route === routeGeneration.current && routeId === currentRoute.current && sequence === readSequence.current) {
        setData(next); setPollError(null); setLoadError(null);
      }
    }, reason => {
      if (route === routeGeneration.current && routeId === currentRoute.current && sequence === readSequence.current) {
        const error = reason instanceof Error ? reason : new Error(String(reason));
        setLoadError(error); setPollError(error.message);
      }
    }).finally(() => {
      if (route === routeGeneration.current && routeId === currentRoute.current && sequence === readSequence.current) setLoading(false);
    });
  }, []);
  useEffect(() => {
    const route = ++routeGeneration.current;
    setData(null); setLoading(true); setLoadError(null); setPollError(null); setActionError(null); setBusy(false); setConfirmCancel(false);
    previousState.current = null;
    void readRun(id);
    return () => { if (routeGeneration.current === route) routeGeneration.current++; readSequence.current++; };
  }, [id, readRun]);
  useEffect(() => {
    if (previousState.current === 'running' && data && data.state !== 'running') notifyInfoChanged();
    previousState.current = data?.state ?? null;
  }, [data?.state]);
  useEffect(() => {
    if (!running || busy) return;
    let active = true;
    const timer = window.setInterval(() => {
      if (!active || pollInFlight.current) return;
      pollInFlight.current = true;
      void readRun(id).finally(() => { pollInFlight.current = false; });
    }, 2000);
    return () => { active = false; window.clearInterval(timer); };
  }, [running, id, busy, readRun]);
  // Announce at most once per step change, not per event.
  const headline = data ? `${data.headline}${data.columns.map(c => c.steps.find(s => s.state === 'active')?.text ?? '').join(' ')}` : '';
  useEffect(() => { if (data) setAnnounce(data.headline); }, [headline]);

  async function respond(requestId: string, response: ReviewTaskDecision) {
    const route = routeGeneration.current, sequence = ++readSequence.current;
    setActionError(null);
    try {
      const next = await apiPost<RunView>(`/api/runs/${encodeURIComponent(id)}/requests/${encodeURIComponent(requestId)}`, { response });
      if (route === routeGeneration.current && sequence === readSequence.current) setData(next);
    } catch (reason) {
      if (route === routeGeneration.current) setActionError(reason instanceof Error ? reason.message : String(reason));
      throw reason;
    }
  }

  async function act(path: 'cancel' | 'recover') {
    const route = routeGeneration.current;
    const sequence = ++readSequence.current;
    setBusy(true);
    setActionError(null);
    try {
      const next = await apiPost<RunView>(`/api/runs/${encodeURIComponent(id)}/${path}`, path === 'recover' && data?.recovery?.previewToken ? { previewToken: data.recovery.previewToken } : {});
      if (route === routeGeneration.current && id === currentRoute.current && sequence === readSequence.current) { setData(next); setPollError(null); setLoadError(null); notifyInfoChanged(); }
    } catch (reason) {
      if (route === routeGeneration.current && id === currentRoute.current && sequence === readSequence.current) setActionError(reason instanceof ApiError ? `${reason.code}: ${reason.message}` : String(reason));
    } finally {
      if (route === routeGeneration.current && id === currentRoute.current) { setBusy(false); setConfirmCancel(false); }
    }
  }
  if (!info?.features.runs) return <NotInThisBuild />;
  const waitingSides = data?.columns.filter(column => data.pendingRequests?.some(request => request.side === column.side)) ?? [];
  return (
    <Page current="activity" title="Run progress">
      {loadError && !data ? <LoadError error={loadError} onRetry={() => void readRun(id)} /> : null}
      {loading && !data ? <Loading label="Reading the run’s state…" /> : null}
      {data ? (
        <>
          <PageTitle breadcrumb={[{ label: 'Activity', to: '/activity' }, { label: 'Comparison progress' }]} title={running ? `Running: ${taskTitle(data.task)}` : taskTitle(data.task)} subtitle={data.meta} />
          {data.simulated ? <SimulatedNote>This run is simulated.</SimulatedNote> : null}
          <p className="sr-only" role="status" aria-live="polite">{announce}</p>
          <section className="run-progress flex flex-col gap-4" aria-labelledby="run-state">
            <div className="flex flex-wrap items-center gap-3">
              <StatusBadge status={END_STATUS[data.state]}>{data.stateText}</StatusBadge>
              <h2 id="run-state" className="text-heading">{data.headline}</h2>
            </div>
            {data.elapsed ? <p className="text-ui tabular-nums">{data.elapsed}</p> : null}
            {pollError ? <ErrorPanel title="Couldn’t refresh progress" actions={<Button disabled={busy} onClick={() => void readRun(id)}>Retry read</Button>}>{pollError} The last confirmed run state remains shown.</ErrorPanel> : null}
            {actionError ? <ErrorPanel title="Action failed" actions={<Button onClick={() => setActionError(null)}>Dismiss</Button>}>{actionError}</ErrorPanel> : null}
            {waitingSides.length ? <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Pending input">
              <StatusBadge status="warning">Input needed</StatusBadge>
              {waitingSides.map(column => <a className="text-ui" key={column.side} href={`#run-side-${column.side}`}>
                {column.side === 'a' ? 'Left' : 'Right'} · {column.profile}
              </a>)}
            </div> : null}
            {data.recovery ? (
              <WarningAlert title="Before changing anything, here’s what tidying up would do:" actions={<><Button variant="primary" busy={busy} busyLabel="Tidying up…" onClick={() => void act('recover')}>Tidy up and keep the record</Button><Link className="btn" to="/activity">Back to Activity</Link></>}>
                <ul className="list-disc pl-5">{data.recovery.facts.map(fact => <li key={fact}>{fact}</li>)}</ul>
              </WarningAlert>
            ) : null}
            {data.reportHref || data.retryHref ? <div className="flex flex-wrap gap-2">
              {data.reportHref ? <Link className="btn btn-primary" to={data.reportHref}>{['finished', 'finished-partial', 'check-failed'].includes(data.state) ? 'Open the report' : 'Open the partial report'}</Link> : null}
              {data.retryHref ? <Link className="btn" to={data.retryHref}>Try another setup</Link> : null}
            </div> : null}
            {data.startedFromHref ? <p className="hint">Started from an <Link to={data.startedFromHref}>earlier comparison</Link>.</p> : null}
            {running && data.timeUsed !== null ? <div className="progress-track" role="progressbar" aria-label="Time used of the overall limit" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(data.timeUsed * 100)}>
              <div className="progress-fill" style={{ width: `${Math.round(data.timeUsed * 100)}%` }} /></div> : null}
            <div className="run-progress-sides">
              {data.columns.map(column => (
                <section key={column.side} id={`run-side-${column.side}`} tabIndex={-1} className="run-progress-side scroll-mt-4" aria-label={`${column.side === 'a' ? 'Left' : 'Right'} · ${column.profile}`}>
                  <div className="flex flex-wrap justify-between gap-2"><SideText side={column.side}>{column.side === 'a' ? 'Left' : 'Right'} · {column.profile}</SideText><span className="flex flex-wrap items-center gap-2">{!running ? <span className="hint">Last recorded state</span> : null}<span className="badge">{column.state}</span></span></div>
                  {data.pendingRequests?.filter(request => request.side === column.side).map((request, index) =>
                    <NativeReviewRequest key={request.requestId} request={request} busy={busy || index !== 0} onRespond={response => respond(request.requestId, response)} />)}
                  {column.failure ? <ErrorPanel live={false} title={column.failure.includes("rate limit") ? "Native usage limit reached" : "Model task did not start"}>{column.failure}</ErrorPanel> : null}
                  {column.completion?.length ? <p className="hint">{column.completion.join(' ')}</p> : null}
                  {!running ? <p className="hint">Retained step history · these steps are no longer live</p> : null}
                  <ol className="run-step-list text-ui">
                    {column.steps.map(step => (
                      <li key={step.text} className={cn((step.state === 'waiting' || step.state === 'skipped') && 'muted', step.state === 'active' && 'font-semibold')}>
                        <span className="run-step-icon" aria-hidden="true">{step.state === 'done' ? <Check size={16} /> : step.state === 'active' ? <CornerDownRight size={16} /> : step.state === 'failed' ? <CircleAlert size={16} /> : step.state === 'skipped' ? <Minus size={16} /> : <Circle size={12} />}</span>
                        {step.text}<span className="sr-only"> ({step.state})</span>
                      </li>
                    ))}
                  </ol>
                </section>
              ))}
            </div>
            {data.sofar ? <p className="hint">{data.sofar}</p> : null}
            {running ? (
              confirmCancel ? (
                <WarningAlert live title="Cancel the run?" actions={<><Button variant="destructive" busy={busy} busyLabel="Cancelling…" onClick={() => void act('cancel')}>Cancel the run</Button><Button onClick={() => setConfirmCancel(false)}>Keep running</Button></>}>
                  Cancelling stops any work still running and keeps the recorded evidence. A profile that already finished stays complete.
                </WarningAlert>
              ) : (
                <div className="flex flex-wrap items-center gap-3">
                  <Button variant="destructive-outline" onClick={() => setConfirmCancel(true)}>Cancel the run…</Button>
                  <span className="hint">Refreshing or closing this tab doesn’t stop anything; open Xenoflux again to see where it is.</span>
                </div>
              )
            ) : null}
            <p className="hint">Stopping Xenoflux interrupts its owned run and keeps the recorded evidence. Reopening never restarts a model task.</p>
          </section>
        </>
      ) : null}
    </Page>
  );
}
