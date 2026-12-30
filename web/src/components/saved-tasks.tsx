import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { Bookmark, ChevronRight, Plus } from 'lucide-react';
import { apiGet, apiPost } from '@/api/client';
import type { RunRequest, SavedTask, SavedTasks, TaskCheckSuggestions, TaskCommandSuggestion, TaskDraft, TaskOrigin } from '@/api/types';
import { Loading } from '@/components/layout';
import { ErrorPanel, InfoNotice } from '@/components/notices';
import { Button } from '@/components/ui/button';
import { saveDraft } from '@/lib/run-draft';
import { useResource } from '@/lib/useResource';

type Command = { name: string; command: string };
const when = (value: string) => new Date(value).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
const message = (reason: unknown) => reason instanceof Error ? reason.message : String(reason);

/** Load saved inputs into this tab's draft, then hand over to the ordinary form. Starts nothing. */
export function RestoreTask({ from, task }: { from?: string; task?: string }) {
  const navigate = useNavigate();
  const draft = useResource(() => apiGet<TaskDraft>('/api/tasks/draft', { from, task }), `task-draft:${from ?? ''}:${task ?? ''}`);
  useEffect(() => {
    if (!draft.data) return;
    saveDraft(draft.data.request);
    navigate('/runs/new', { replace: true });
  }, [draft.data, navigate]);
  if (draft.error) return <ErrorPanel title="Couldn’t restore this task" actions={<>
    <Button onClick={() => void draft.reload()}>Try again</Button><Link className="btn" to="/runs/new">Describe a new task</Link>
  </>}>{draft.error.message}</ErrorPanel>;
  return <Loading label="Restoring the saved task…" />;
}

/** Say where the form's inputs came from and what has moved since. */
export function TaskSource({ origin, onClear }: { origin: TaskOrigin; onClear: () => void }) {
  const from = origin.run ? `e.${origin.run}` : origin.report;
  const task = from ? undefined : origin.task?.id;
  const context = useResource(() => apiGet<TaskDraft>('/api/tasks/draft', { from, task }), `task-source:${from ?? task}`);
  const clear = <Button onClick={onClear}>Start with a blank task</Button>;
  if (context.error) return <ErrorPanel title="Couldn’t check what changed" live={false}
    actions={<><Button onClick={() => void context.reload()}>Check again</Button>{clear}</>}>{context.error.message} The restored fields are still here.</ErrorPanel>;
  if (!context.data) return <Loading label="Checking what changed since this task was saved…" rows={1} />;
  const { source, changes, missing } = context.data;
  const sessions = source.kind === 'sessions';
  const title = sessions ? 'These sessions have no saved task inputs' : source.kind === 'run' ? 'Restored from an earlier comparison' : 'Restored from a saved task';
  return <InfoNotice as="section" headingLevel={2} title={<span className="text-body">{title}</span>}
    action={<>{source.href ? <Link className="btn" to={source.href}>{sessions ? 'Open the report' : 'Open the earlier comparison'}</Link> : null}{clear}</>}>
    {sessions ? <p>Recorded history doesn’t contain everything a new run needs. Available profiles are filled in; add the rest yourself.</p>
      : <p className="wrap-anywhere">{source.title}{source.savedAt ? <span className="muted"> · {when(source.savedAt)}</span> : null}</p>}
    {missing.length ? <div><p className="font-medium">{sessions ? 'Not recorded' : 'Needs your choice'}</p><NoteList items={missing} /></div> : null}
    {changes.length ? <div><p className="font-medium">Changed since then</p><NoteList items={changes} /></div>
      : !sessions && !missing.length ? <p>No changes detected in the source or saved setup files.</p> : null}
  </InfoNotice>;
}

function NoteList({ items }: { items: TaskDraft['changes'] }) {
  return <ul className="list-disc pl-5 wrap-anywhere">{items.map(item => <li key={`${item.kind}:${item.side ?? ''}`}>{item.text}</li>)}</ul>;
}

export function SavedTaskList() {
  const saved = useResource(() => apiGet<SavedTasks>('/api/tasks'), 'saved-tasks');
  if (saved.error) return <ErrorPanel title="Couldn’t read saved tasks" live={false} actions={<Button onClick={() => void saved.reload()}>Try again</Button>}>{saved.error.message}</ErrorPanel>;
  if (!saved.data || !(saved.data.tasks.length + saved.data.unreadable)) return null;
  const { tasks, unreadable } = saved.data;
  return <details className="run-review-disclosure">
    <summary className="btn btn-link"><ChevronRight size={14} aria-hidden="true" /> Use a saved task ({tasks.length})</summary>
    <ul className="panel p-0 list-none landing-recent mt-2">{tasks.map(task => <li key={task.id}>
      <Link className="landing-recent-link" to={`/runs/new?task=${task.id}`}>
        <Bookmark size={16} aria-hidden="true" />
        <span className="text-ui font-medium wrap-anywhere">{task.title}</span>
        <span className="meta landing-recent-meta wrap-anywhere">{task.repository.split('/').at(-1)} · {task.commit.slice(0, 8)} · {when(task.updatedAt)}</span>
        <ChevronRight size={16} aria-hidden="true" />
      </Link></li>)}</ul>
    {unreadable ? <p className="hint mt-1">{unreadable} saved {unreadable === 1 ? 'task' : 'tasks'} couldn’t be read. The files haven’t been changed.</p> : null}
  </details>;
}

export function SaveTask({ saved, request, onSaved }: { saved?: TaskOrigin['task']; request: () => RunRequest | null; onSaved: (task: SavedTask, input: RunRequest) => void }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ error?: boolean; text: string } | null>(null);
  // A slow save must not restore an outdated form over a new source selection.
  const latest = useRef<typeof onSaved | null>(null);
  useLayoutEffect(() => {
    latest.current = onSaved;
    return () => { latest.current = null; };
  }, [onSaved]);
  async function save(update: boolean) {
    const input = request();
    if (!input || busy) return;
    setBusy(true); setResult(null);
    try {
      const task = await apiPost<SavedTask>('/api/tasks', { request: input, ...(update ? saved : {}) });
      latest.current?.(task, input);
      setResult({ text: `Saved at commit ${task.commit.slice(0, 8)}` });
    } catch (reason) { setResult({ error: true, text: message(reason) }); }
    finally { setBusy(false); }
  }
  return <div className="flex flex-wrap items-center gap-2 min-w-0">
    {saved ? <Button busy={busy} busyLabel="Saving…" onClick={() => void save(true)}>Update saved task</Button> : null}
    <Button busy={busy && !saved} busyLabel="Saving…" disabled={busy} onClick={() => void save(false)}>{saved ? 'Save as new' : 'Save task'}</Button>
    <p role="status" className="text-ui wrap-anywhere" style={result?.error ? { color: 'var(--color-error)' } : undefined}>{result?.text}</p>
  </div>;
}

/** A local checklist built from the form itself. No model call. */
export function CriteriaDraft({ task, files, checks, onUse }: { task: string; files: string; checks: Command[]; onUse: (text: string) => void }) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  function suggest() {
    const goal = task.trim().split('\n', 1)[0]!.replace(/[.\s]+$/, '');
    const scope = files.split('\n').map(line => line.trim()).filter(Boolean).join(', ');
    const names = checks.filter(check => check.command.trim()).map(check => check.name.trim() || check.command.trim()).join(', ');
    setDraft([`- Done when: ${goal}.`, '- Behavior the task doesn’t mention stays the same.',
      ...(scope ? [`- Only these files change: ${scope}.`] : []), ...(names ? [`- These checks pass: ${names}.`] : [])].join('\n'));
  }
  if (draft === null) return <Button variant="ghost-link" disabled={!task.trim()} onClick={suggest}>Draft criteria</Button>;
  return <div className="flex flex-col gap-2 mt-2">
    <label htmlFor={id} className="field-label">Suggested criteria</label>
    <textarea id={id} className="input" rows={4} value={draft} aria-describedby={`${id}-hint`} onChange={event => setDraft(event.target.value)} />
    <p id={`${id}-hint`} className="hint">Built from this form, without a model. Edit it to say how you’ll know the task is done.</p>
    <div className="flex flex-wrap gap-2">
      <Button disabled={!draft.trim()} onClick={() => { onUse(draft.trim()); setDraft(null); }}>Add to criteria</Button>
      <Button onClick={() => setDraft(null)}>Discard</Button>
    </div>
  </div>;
}

export function CheckSuggestions({ repository, commit, checks, setup, onAddCheck, onAddSetup }: {
  repository: string; commit: string; checks: Command[]; setup: Command[]; onAddCheck: (check: Command) => void; onAddSetup: (command: Command) => void;
}) {
  const [found, setFound] = useState<TaskCheckSuggestions | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function suggest() {
    setBusy(true); setError(null);
    try { setFound(await apiGet<TaskCheckSuggestions>('/api/tasks/checks', { repository, commit })); }
    catch (reason) { setError(message(reason)); }
    finally { setBusy(false); }
  }
  const row = (item: TaskCommandSuggestion, current: Command[], label: string, onAdd: (command: Command) => void) => {
    const added = current.some(entry => entry.command.trim() === item.command);
    return <li key={`${label}:${item.command}`} className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <Button disabled={added} aria-label={`Add ${label} ${item.command}`} onClick={() => onAdd({ name: current.some(entry => entry.name.trim() === item.name) ? item.command : item.name, command: item.command })}>
        <Plus size={14} aria-hidden="true" /> {added ? 'Added' : 'Add'}</Button>
      <code className="wrap-anywhere">{item.command}</code><span className="meta">{label} · {item.source}</span>
    </li>;
  };
  return <div className="flex flex-col gap-2">
    <div><Button variant="ghost-link" disabled={busy || !repository.startsWith('/') || !commit.trim()} onClick={() => void suggest()}>{busy ? 'Reading the commit…' : 'Suggest checks'}</Button></div>
    {error ? <p role="alert" className="text-ui" style={{ color: 'var(--color-error)' }}>{error}</p> : null}
    {found ? <div role="group" aria-label="Suggested commands" className="flex flex-col gap-2">
      {found.checks.length ? <ul className="flex flex-col gap-2 list-none p-0 text-ui">
        {found.setup.map(item => row(item, setup, 'setup command', onAddSetup))}
        {found.checks.map(item => row(item, checks, 'check', onAddCheck))}
      </ul> : null}
      <p role="status" className="hint">{found.checks.length ? `Found in commit ${found.commit.slice(0, 8)}. Nothing runs until you review and start.${found.setup.length ? ' Each copy starts without installed dependencies.' : ''}`
        : 'No declared checks found in this commit. Add a command you already use.'}</p>
    </div> : null}
  </div>;
}
