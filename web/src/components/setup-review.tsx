import { useEffect, useState } from 'react';
import { ArrowRight, Bookmark, CircleCheck, FileDown } from 'lucide-react';
import type { SetupComparison, SetupReading, Side } from '@/api/types';
import { setupLabel } from './setup-inventory';
import { setupSides, type SetupProfiles } from './setup-comparison-layout';
import { categories, only, plural, sourcesFor, status, type Finding } from './setup-findings';
import { Button } from './ui/button';

/** `changed` means the item was reviewed, then a later read found something else. */
type Mark = { star: boolean; done: boolean; changed: boolean };
type Saved = { star?: boolean; reviewed?: string };
type Identity = { key: string; revision: string };
export type Review = {
  mark: (row: Finding) => Mark;
  toggle: (row: Finding, flag: 'star' | 'done') => void;
  ready: boolean;
  persistent: boolean;
};

async function digest(parts: unknown[]) {
  const bytes = new TextEncoder().encode(JSON.stringify(parts));
  const result = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(result), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** What one side showed: the engine's digest when there is one, otherwise the displayed value. */
function revisionOf(row: Finding, side: Side) {
  if (row.kind === 'content') return row.item.revision?.[side] ?? row.values[side];
  if (row.kind === 'skill') return row.sources[side].map((s) => s.revision ?? s.status).sort();
  return row.side === side ? (row.item.revision ?? row.item.status) : '';
}
function parse(text: string | null): Saved {
  const [star, reviewed] = (text ?? '').split(':');
  return { star: star === 's', reviewed: reviewed || undefined };
}
function format({ star, reviewed }: Saved) {
  return (star ? 's' : '') + ':' + (reviewed ?? '');
}

export function useReview(rows: Finding[], profiles: SetupProfiles, repo: string, simulated: boolean): Review {
  const [saved, setSaved] = useState<Record<string, Saved>>({});
  const [persistent, setPersistent] = useState(false);
  const [lookup, setLookup] = useState<{ rows: Finding[]; identities: Map<string, Identity> }>();
  const identities = lookup?.rows === rows ? lookup.identities : undefined;
  const a = setupLabel(profiles.a),
    b = setupLabel(profiles.b);
  useEffect(() => {
    let live = true;
    const pair = { a, b };
    async function identify() {
      const prefix = 'xfx.review.' + (await digest([simulated, repo, ...[a, b].sort()])) + '.';
      return Promise.all(
        rows.map(async (row) => {
          // Sort by profile so swapping sides keeps the same mark.
          const bySide = <T,>(read: (side: Side) => T) =>
            setupSides.map((side) => [pair[side], read(side)] as const).sort(([x], [y]) => (x < y ? -1 : 1));
          const origins = bySide((side) =>
            (row.kind === 'content'
              ? sourcesFor(row, side).map((s) => s.where)
              : row.kind === 'skill'
                ? row.sources[side].map((s) => s.id)
                : row.side === side
                  ? [row.item.id]
                  : []
            ).sort(),
          );
          const owner = only(row);
          const key = prefix + (await digest([row.group, row.name, row.scope, origins, owner && pair[owner]]));
          return [row.id, { key, revision: await digest([key, bySide((side) => revisionOf(row, side))]) }] as const;
        }),
      );
    }
    async function read() {
      let entries: (readonly [string, Identity])[] | undefined;
      let stored: Record<string, Saved> | undefined;
      try {
        entries = await identify();
        stored = Object.fromEntries(entries.map(([, { key }]) => [key, parse(localStorage.getItem(key))]));
      } catch {
        if (!entries) {
          entries = rows.map((row) => [row.id, { key: row.id, revision: 'page' }] as const);
          if (live) setSaved({});
        }
      }
      if (!live) return;
      setLookup({ rows, identities: new Map(entries) });
      if (stored) setSaved(stored);
      setPersistent(!!stored);
    }
    void read();
    return () => {
      live = false;
    };
  }, [rows, a, b, repo, simulated]);
  function mark(row: Finding): Mark {
    const identity = identities?.get(row.id);
    const { star, reviewed } = (identity && saved[identity.key]) ?? {};
    return { star: !!star, done: !!reviewed && reviewed === identity?.revision, changed: !!reviewed && reviewed !== identity?.revision };
  }
  function toggle(row: Finding, flag: 'star' | 'done') {
    const identity = identities?.get(row.id);
    if (!identity) return;
    const { key, revision } = identity;
    const last = saved[key] ?? {};
    const next = flag === 'star' ? { ...last, star: !last.star } : { ...last, reviewed: last.reviewed === revision ? undefined : revision };
    setSaved({ ...saved, [key]: next });
    if (!persistent) return;
    try {
      if (next.star || next.reviewed) localStorage.setItem(key, format(next));
      else localStorage.removeItem(key);
    } catch {
      setPersistent(false);
    }
  }
  return { mark, toggle, persistent, ready: !!identities };
}

export function MarkButtons({ review, row }: { review: Review; row: Finding }) {
  const { star, done, changed } = review.mark(row);
  return (
    <div className="tools marks">
      <Button aria-pressed={star} disabled={!review.ready} onClick={() => review.toggle(row, 'star')}>
        <Bookmark size={15} />
        {star ? 'Shortlisted' : 'Shortlist'}
      </Button>
      <Button aria-pressed={done} disabled={!review.ready} onClick={() => review.toggle(row, 'done')}>
        <CircleCheck size={15} />
        {done ? 'Reviewed' : 'Mark reviewed'}
      </Button>
      {changed && <small>Changed since your review</small>}
    </div>
  );
}

export function ReviewPanel({
  rows,
  review,
  profiles,
  go,
  report,
}: {
  rows: Finding[];
  review: Review;
  profiles: SetupProfiles;
  go: (row: Finding) => void;
  report: () => void;
}) {
  const [filter, setFilter] = useState('My items');
  const done = rows.filter((r) => review.mark(r).done).length;
  const items = rows.filter((row) => {
    const { star, done, changed } = review.mark(row);
    return filter === 'My items' ? star || done || changed : filter === 'Shortlist' ? star : filter === 'Reviewed' ? done : !done;
  });
  const next = rows.find((row) => !review.mark(row).done);
  return (
    <>
      <p>
        {setupLabel(profiles.a)} / {setupLabel(profiles.b)}
      </p>
      <div className="spread">
        <b>
          {done} of {rows.length} reviewed
        </b>
        <small>{review.persistent ? 'Saved in this browser' : 'In this page only'}</small>
      </div>
      <progress aria-label="Review progress" max={rows.length || 1} value={done} />
      <div className="tabs">
        {['My items', 'Shortlist', 'Reviewed', 'To review'].map((f) => (
          <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>
            {f}
          </button>
        ))}
      </div>
      <div className="reviewitems">
        {items.map((row) => (
          <div key={row.id} className="spread">
            <button className="reviewtitle" onClick={() => go(row)}>
              <b>{row.title}</b>
              <small>
                {categories.get(row.group) ?? row.group} · {row.scope || status(row)}
              </small>
            </button>
            <MarkButtons row={row} review={review} />
          </div>
        ))}
        {!items.length && (
          <div className="empty">
            {filter === 'To review' ? 'Review complete' : 'Use Shortlist to save a finding or mark an item reviewed.'}
          </div>
        )}
      </div>
      <div className="tools">
        <Button variant="primary" onClick={report}>
          <FileDown size={16} />
          Prepare report
        </Button>
        <Button disabled={!next} onClick={() => next && go(next)}>
          Next unreviewed
        </Button>
      </div>
    </>
  );
}

type Read = { stamp: string; records: SetupReading[] };
type History = { current: Read; previous?: Read };
type Histories = Partial<Record<Side, History>>;

export function useSnapshots(data: SetupComparison, profiles: SetupProfiles, repo: string) {
  const [history, setHistory] = useState<Histories>({});
  const a = setupLabel(profiles.a),
    b = setupLabel(profiles.b);
  useEffect(() => {
    if (!data.observations || !data.capturedAt) return;
    const result: Histories = {};
    for (const side of setupSides) {
      const key = 'xfx.snapshots.' + JSON.stringify([side === 'a' ? a : b, repo]);
      const current = { stamp: data.capturedAt, records: data.observations[side] };
      let previous: Read | undefined;
      try {
        const saved = JSON.parse(sessionStorage.getItem(key) ?? 'null') as History | null;
        const read = saved?.current?.stamp === current.stamp ? saved.previous : saved?.current;
        if (
          typeof read?.stamp === 'string' &&
          Array.isArray(read.records) &&
          read.records.every((r) => r && [r.name, r.scope, r.category, r.group, r.status].every((x) => typeof x === 'string'))
        )
          previous = read;
        sessionStorage.setItem(key, JSON.stringify({ current, previous }));
      } catch {
      }
      result[side] = { current, previous };
    }
    setHistory((old) =>
      Object.fromEntries(
        setupSides.map((side) => {
          const last = old[side],
            next = result[side]!;
          const fallback = last?.current.stamp === next.current.stamp ? last.previous : last?.current;
          return [side, { ...next, previous: next.previous ?? fallback }];
        }),
      ),
    );
  }, [data, a, b, repo]);
  return history;
}

function index(records: SetupReading[]) {
  const map = new Map<string, { record: SetupReading; states: string[] }>();
  for (const record of records) {
    const key = JSON.stringify([record.name, record.category, record.scope, record.group]);
    const entry = map.get(key) ?? { record, states: [] };
    entry.states.push(record.status);
    map.set(key, entry);
  }
  return map;
}
export function stamp(at: string) {
  return new Date(at).toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function HistoryPanel({
  profiles,
  history,
  refresh,
  loading,
}: {
  profiles: SetupProfiles;
  history: Histories;
  refresh: () => void;
  loading: boolean;
}) {
  const [side, setSide] = useState<Side>('a');
  const [group, setGroup] = useState('');
  const [all, setAll] = useState(false);
  const current = history[side]?.current,
    earlier = history[side]?.previous;
  const reads = [earlier, current];
  const before = index(earlier?.records ?? []),
    now = index(current?.records ?? []);
  const rows = [...new Set([...before.keys(), ...now.keys()])].map((key) => {
    const a = before.get(key),
      b = now.get(key);
    return {
      key,
      record: (a ?? b)!.record,
      a: a?.states.sort().join(', ') ?? 'Not observed',
      b: b?.states.sort().join(', ') ?? 'Not observed',
    };
  });
  const changed = rows.filter((r) => r.a !== r.b);
  const visible = (all ? rows : changed).filter((r) => !group || r.record.group === group);
  const bars = [...new Set([...categories.keys(), ...rows.map((r) => r.record.group)])].map((id) => ({
    id,
    counts: reads.map((read) => read?.records.filter((r) => r.group === id).length ?? 0),
  }));
  const max = Math.max(1, ...bars.flatMap((b) => b.counts));
  return (
    <>
      <label>
        Profile
        <select
          className="input"
          value={side}
          onChange={(e) => {
            setSide(e.target.value as Side);
            setGroup('');
          }}
        >
          {setupSides.map((s) => (
            <option key={s} value={s}>
              {setupLabel(profiles[s])}
            </option>
          ))}
        </select>
      </label>
      {!current ? (
        <p>This simulated comparison has no recorded snapshots.</p>
      ) : !earlier ? (
        <>
          <b>First snapshot · {stamp(current.stamp)}</b>
          <p>Refresh setups to compare this read with a new one. This tab keeps the last two inventories per profile and repository.</p>
        </>
      ) : (
        <>
          <div className="timebar">
            <div data-side="a">
              <small>Earlier snapshot</small>
              <b>{stamp(earlier.stamp)}</b>
            </div>
            <ArrowRight size={16} />
            <div data-side="b">
              <small>Latest snapshot</small>
              <b>{stamp(current.stamp)}</b>
            </div>
          </div>
          <b>{changed.length ? plural(changed.length, 'inventory change') : 'No inventory changes detected'}</b>
          <p>
            Compared {plural(rows.length, 'record')} by name, type, scope and read status. History excludes file contents and setting
            values.
          </p>
          <div className="historybars">
            {bars.map(({ id, counts }) => (
              <button key={id} aria-pressed={group === id} onClick={() => setGroup(group === id ? '' : id)}>
                {categories.get(id) ?? id}
                <span>
                  {counts.map((n, i) => (
                    <i key={i} data-side={setupSides[i]} style={{ width: (n / max) * 100 + '%' }} />
                  ))}
                </span>
                <b>{counts.join(' → ')}</b>
              </button>
            ))}
          </div>
          <div className="spread">
            <b>{categories.get(group) ?? (group || 'All categories')}</b>
            <Button onClick={() => setAll(!all)}>{all ? 'Changes only' : 'Show all records'}</Button>
          </div>
          <div className="history-list">
            {visible.map((r) => (
              <div className="spread" key={r.key}>
                <span>
                  {r.record.name}
                  <small>
                    {r.record.category} · {r.record.scope}
                  </small>
                </span>
                <b>
                  {r.a} → {r.b}
                </b>
              </div>
            ))}
            {!visible.length && <small>No {all ? 'records' : 'changes'} in this view.</small>}
          </div>
        </>
      )}
      {current && (
        <Button onClick={refresh} busy={loading} busyLabel="Reading setups…">
          Refresh setups
        </Button>
      )}
    </>
  );
}
