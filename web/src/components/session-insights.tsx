import { useMemo, useState } from 'react';
import { Bookmark, Fingerprint, NotebookPen, RotateCcw } from 'lucide-react';
import type { ReplayEvent, SessionInspection } from '@/api/types';
import { useOrbitLibrary } from '@/lib/orbit-library';
import { Button } from '@/components/ui/button';
import './session-insights.css';

export function SessionNote({ id, event = false }: { id: string; event?: boolean }) {
  const { bookmarks, notes, saveNote, toggleBookmark } = useOrbitLibrary();
  const [editing, setEditing] = useState(false);
  const pinned = bookmarks.includes(id);
  const note = notes[id];
  const subject = event ? 'event' : 'session';
  return <div className="flex flex-col gap-2 min-w-0">
    <div className="flex flex-wrap gap-2">
      <Button variant="ghost-link" aria-pressed={pinned} onClick={() => toggleBookmark(id)}>
        <Bookmark data-icon="inline-start" fill={pinned ? 'currentColor' : 'none'} />{pinned ? 'Unpin' : 'Pin'} {subject}
      </Button>
      <Button variant="ghost-link" aria-expanded={editing} onClick={() => setEditing(!editing)}>
        <NotebookPen data-icon="inline-start" />{note ? 'Edit' : 'Add'} {subject} note
      </Button>
    </div>
    {editing ? <form className="flex flex-col gap-2" onSubmit={submit => {
      submit.preventDefault();
      saveNote(id, String(new FormData(submit.currentTarget).get('note') ?? ''));
      setEditing(false);
    }}>
      <label className="text-ui">My note
        <textarea autoFocus name="note" maxLength={2000} defaultValue={note} rows={4} className="input w-full min-h-24" />
      </label>
      <p className="hint">Private to this tab. Leave blank to remove.</p>
      <div className="flex flex-wrap gap-2"><Button variant="primary" type="submit">Save note</Button>
        <Button onClick={() => setEditing(false)}>Cancel</Button></div>
    </form> : note ? <p className="text-ui whitespace-pre-wrap wrap-anywhere">{note}</p> : null}
  </div>;
}

export function errorEvent(event: ReplayEvent) {
  return event.kind === 'error' || ['failed', 'error'].includes(event.status ?? '');
}

function analyze(data: SessionInspection) {
  const events = data.replay?.sessions.flatMap(session => session.events) ?? [];
  const groupSize = Math.ceil(events.length / 28);
  const groups = [];
  for (let i = 0; i < events.length; i += groupSize) {
    const group = events.slice(i, i + groupSize);
    const kinds = new Set(group.map(row => row.kind));
    const error = group.find(errorEvent);
    const change = group.find(item => item.kind === 'file-change');
    const summary = group.find(item => item.kind === 'compaction');
    groups.push({ first: i + 1, last: i + group.length, kinds: [...kinds], target: error ?? summary ?? change ?? group[0]!,
      tone: error ? 'error' : summary ? 'warning' : change ? 'profile-selection' : 'neutral' });
  }
  const failures = data.replay?.sessions.flatMap(session => {
    let next: ReplayEvent | undefined;
    const rows = [];
    for (let i = session.events.length - 1; i >= 0; i--) {
      const current = session.events[i]!;
      if (errorEvent(current)) rows.push({ current, next });
      if (current.kind === 'tool-call') next = current;
    }
    return rows.reverse();
  }) ?? [];
  const turns = data.replay?.sessions.reduce((sum, session) => sum + new Set(session.events.map(row => row.turnId).filter(Boolean)).size, 0);
  return { groups, failures, turns, events };
}

export function SessionHighlights({ data, onOpen, tools }: {
  data: SessionInspection; onOpen: (sessionId: string, eventId: string) => void; tools: boolean;
}) {
  const highlights = useMemo(() => {
    const rows = new Map<string, { first: ReplayEvent; count: number }>();
    for (const session of data.replay?.sessions ?? []) {
      for (const event of session.events) {
        const name = tools ? event.kind === 'tool-call' ? event.label : null
          : errorEvent(event) ? 'Errors' : event.kind === 'file-change' ? 'File events'
          : event.kind === 'compaction' ? 'Compactions' : event.kind === 'delegation' || event.childSessionIds?.length ? 'Delegations' : null;
        if (!name) continue;
        const entry = rows.get(name);
        if (entry) entry.count++;
        else rows.set(name, { first: event, count: 1 });
      }
    }
    return [...rows.entries()];
  }, [data, tools]);
  if (!highlights.length && !tools) return null;
  return <section className="flex flex-col gap-2">
    <h2 className="text-heading">{tools ? 'Recorded tool calls' : 'Worth a look'}</h2>
    <div className="flex flex-wrap gap-2">
      {highlights.map(([name, { first, count }]) => <Button key={name} className="max-w-full wrap-anywhere" onClick={() => onOpen(first.sessionId, first.id)}>
        {name} · {count.toLocaleString()}
      </Button>)}
    </div>
    <p className="hint">{!highlights.length ? 'No tool calls available in this replay.'
      : tools ? 'Select a tool label to inspect the first call seen in replay order.'
      : 'Select a count to see the first event in replay order. A file event does not establish a final change on disk.'}</p>
  </section>;
}

export function SessionInsights({ data, onOpen, noteKey }: {
  data: SessionInspection; onOpen: (sessionId: string, eventId: string) => void; noteKey: string;
}) {
  const { groups, failures, turns, events } = useMemo(() => analyze(data), [data]);
  const [expanded, setExpanded] = useState(false);
  const open = (event: ReplayEvent) => onOpen(event.sessionId, event.id);
  return <aside aria-label="Session insights" className="session-insights">
    <section className="panel flex flex-col gap-3">
      <h2 className="flex items-center gap-2 font-semibold text-body"><Fingerprint size={18} aria-hidden="true" />Session fingerprint</h2>
      {groups.length ? <>
        <div className="session-print" role="group" aria-label="Explore recorded events">
          {groups.map(group => {
            const label = `Events ${group.first}–${group.last} · ${group.kinds.join(', ')} · Open ${group.target.label}`;
            return <button key={group.first} type="button" aria-label={label} title={label} onClick={() => open(group.target)}>
              <span style={{ height: Math.min(100, 12 + group.kinds.length * 13) + '%', background: `var(--color-${group.tone})` }} />
            </button>;
          })}
        </div>
        <p className="hint">Each bar groups consecutive events in session order. Taller bars contain more event types. Select a bar to inspect an event.</p>
        <dl className="flex flex-col text-ui tabular-nums">
          <div><dt>Recorded events</dt><dd>{events.length.toLocaleString()}</dd></div>
          <div><dt>Distinct turn IDs</dt><dd>{turns || 'Unknown'}</dd></div>
          <div><dt>Tool calls seen</dt><dd>{events.filter(row => row.kind === 'tool-call').length}</dd></div>
          <div><dt>File changes seen</dt><dd>{events.filter(row => row.kind === 'file-change').length}</dd></div>
          <div><dt>Output tokens</dt><dd>{data.workflow.counters.output?.toLocaleString() ?? 'Unknown'}</dd></div>
        </dl>
        <p className="hint">Capture gaps may hide other activity.</p>
      </> : <p className="hint">No events available for a fingerprint.</p>}
    </section>
    <section className="panel flex flex-col gap-2">
      <h2 className="font-semibold text-body">My notes</h2>
      <SessionNote key={noteKey} id={noteKey} />
    </section>
    {failures.length ? <section className="panel flex flex-col gap-3">
      <h2 className="flex gap-2 items-center text-body font-semibold"><RotateCcw className="size-4" aria-hidden="true" />Errors and possible retries</h2>
      <p className="hint">A later tool call in the same session might be a retry. The sequence alone cannot confirm intent.</p>
      {failures.slice(0, expanded ? failures.length : 4).map(({ current, next }, i) => <div key={i} className="flex flex-wrap gap-2 items-center">
        <Button onClick={() => open(current)}>Error {i + 1}</Button>
        {next ? <Button variant="ghost-link" onClick={() => open(next)}>Next tool call</Button> : <span className="hint">No later call recorded</span>}
      </div>)}
      {failures.length > 4 ? <Button aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? 'Show fewer' : `Show all ${failures.length} errors`}</Button> : null}
    </section> : null}
  </aside>;
}
