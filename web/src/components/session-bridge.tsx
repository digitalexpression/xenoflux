import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Link } from 'react-router';
import { ArrowLeftRight, ArrowUpRight, ChevronLeft, ChevronRight, CircleHelp, Equal, FolderPlus, Orbit } from 'lucide-react';
import type { ReplayEvent, Report, SessionControlsComparison, Side } from '@/api/types';
import { errorEvent } from '@/components/session-insights';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTrigger } from '@/components/ui/dialog';
import { globe, space } from '@/components/orbit-art';
import { useOrbitLibrary } from '@/lib/orbit-library';
import './session-bridge.css';

const modes = ['Overview', 'Differences', 'All evidence'] as const;
const stateNames = { same: 'Same', different: 'Different', unknown: 'Unknown', 'not-comparable': 'Not comparable' };
type Fact = Pick<SessionControlsComparison['rows'][number], 'name' | 'a' | 'b' | 'status'> & { target: string; note?: string };
const sides = ['a', 'b'] as const;

export function comparisonFacts(data: Report): Fact[] {
  const conditions = data.conditions.allRows ?? data.conditions.rows;
  const controls = data.sessionControls?.rows ?? [];
  const task = controls.find(row => row.id === 'condition-task');
  const model = conditions.find(row => row.name === 'Main-session model') ?? conditions.find(row => row.name === 'Model');
  const checks = data.verification.rows ?? [];
  const comparable = !data.verification.none && checks.length > 0 && checks.every(row => row.definitionMatch === 'same'
    && sides.every(side => ['passed', 'failed'].includes(row[side]?.status ?? '')));
  const checkText = (side: Side) => data.verification.none ? 'None selected'
    : checks.map(row => row[side]?.status ?? 'Unknown').join(' · ') || 'Unknown';
  // Retained counts are lower bounds. Only classify exact counts on both sides.
  function count(source: string, name: string, target: string): Fact {
    const row = data.overview?.find(row => row.name === source);
    const a = row?.a ?? '—', b = row?.b ?? '—';
    const value = (text: string) => text.split(' · ')[0]!;
    return { name, a, b, target, status: [a, b].every(text => /^[\d,]+$/.test(value(text)))
      ? value(a) === value(b) ? 'same' : 'different' : 'unknown',
      note: source === 'Tool calls' ? 'Counts only. A retained subset cannot establish the total.' : 'Counts only. Inspect the paths to see which files changed.' };
  }
  const main: Fact[] = [
    { name: 'Prompt', a: 'Prompt A', b: 'Prompt B', target: '#report-prompts',
      status: data.association.basis === 'recorded' || data.association.basis === 'recorded-later-differ'
        ? 'same' : task?.status === 'different' || data.association.title === 'Different tasks recorded' ? 'different' : 'unknown',
      note: 'Opening task only. Later messages and context can differ.' },
    { name: 'Model', a: model?.a ?? data.replayRootContext?.a.model ?? 'Unknown',
      b: model?.b ?? data.replayRootContext?.b.model ?? 'Unknown',
      status: model?.label === 'different' || model?.label === 'same' ? model.label : 'unknown',
      target: '#conditions', note: model?.name === 'Model' ? 'Recorded models across captured actors. Routes may differ.'
        : 'Main-session model. A matching name does not establish the same settings.' },
    count('Tool calls', 'Tool calls', '#report-tools'),
    count('Tracked files changed', 'Tracked files', '#outcome'),
    { name: 'Checks', a: checkText('a'), b: checkText('b'), target: '#assessment',
      status: !comparable
        ? 'unknown' : checks.every(row => row.a!.status === row.b!.status) ? 'same' : 'different',
      note: 'Only pass or fail results for matching check definitions are comparable.' },
  ];
  const observed = (name: string, value: (events: ReplayEvent[]) => string | undefined, target: string): Fact => {
    const read = (side: Side) => {
      const events = data.replay?.[side]?.sessions.flatMap(session => session.events);
      return events?.length ? value(events) : undefined;
    };
    const a = read('a'), b = read('b');
    return { name, a: a || 'Unknown', b: b || 'Unknown', target,
      status: !a || !b ? 'unknown' : a === b ? 'same' : 'different',
      note: 'Retained events only. Gaps can hide other activity.' };
  };
  return [...main,
    observed('Tool labels', events => [...new Set(events.filter(e => e.kind === 'tool-call').map(e => e.label))].sort().join(' · '), '#report-tools'),
    observed('Compactions seen', events => String(events.filter(e => e.kind === 'compaction').length), '#report-context'),
    observed('Errors seen', events => String(events.filter(errorEvent).length), '#report-tools'),
    observed('Delegations seen', events => String(events.filter(e => e.kind === 'delegation' || e.childSessionIds?.length).length), '#report-tools'),
    ...controls.map(row => ({ ...row, name: row.stage ? `${row.name} · ${row.stage}` : row.name, target: '#report-harness' })),
    ...conditions.filter(row => row !== model).map((row): Fact => ({ name: row.name, a: row.a, b: row.b,
      status: row.label === 'different' || row.label === 'same' ? row.label : 'unknown', target: '#conditions' }))];
}

// Each group is one tab stop. Directional keys preview adjacent evidence.
function chooseAdjacent(event: KeyboardEvent<HTMLDivElement>) {
  const keys = ['ArrowUp', 'ArrowLeft', 'ArrowDown', 'ArrowRight'];
  if (!keys.includes(event.key)) return;
  event.preventDefault();
  const buttons = Array.from(event.currentTarget.querySelectorAll('button'));
  const index = buttons.indexOf(event.target as HTMLButtonElement);
  const target = buttons[(index + buttons.length + (keys.indexOf(event.key) < 2 ? -1 : 1)) % buttons.length];
  target?.focus();
  target?.click();
}

function Artwork({ side }: { side?: Side }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const context = canvas.current?.getContext('2d');
    if (!context) return;
    const source = side ? globe(side === 'a' ? 0 : 4) : space();
    context.canvas.width = source.width;
    context.canvas.height = source.height;
    context.drawImage(source, 0, 0);
  }, [side]);
  return <canvas aria-hidden="true" ref={canvas} />;
}

export function SessionBridge({ data, search }: { data: Report; search: string }) {
  const gradient = useId();
  const [mode, setMode] = useState<typeof modes[number]>('Overview');
  const [page, setPage] = useState(0);
  const [index, setIndex] = useState(0);
  const facts = useMemo(() => comparisonFacts(data), [data]);
  const subset = mode === 'Overview' ? facts.slice(0, 5) : mode === 'Differences' ? facts.filter(row => row.status === 'different') : facts;
  const rows = subset.slice(page * 5, page * 5 + 5);
  const active = rows[index] ?? rows[0];
  const pages = Math.ceil(subset.length / 5);

  return <section className="session-bridge" aria-label="Orbit comparison">
    <Artwork />
    <header>
      <h2 className="flex items-center gap-2 font-semibold"><Orbit className="size-4" aria-hidden="true" />Orbit comparison</h2>
      <div className="replay-options" role="toolbar" aria-label="Comparison map filters" onKeyDown={chooseAdjacent}>
        {modes.map(name => <Button variant="ghost-link" key={name} tabIndex={name === mode ? 0 : -1} onClick={() => { setMode(name); setIndex(0); setPage(0); }}
          aria-pressed={name === mode}>{name}</Button>)}
      </div>
    </header>
    <div className="bridge-orbits">
      <svg viewBox="0 0 1000 360" preserveAspectRatio="none" aria-hidden="true">
        <defs><linearGradient id={gradient}><stop stopColor="var(--bridge-left)" /><stop offset="1" stopColor="var(--bridge-right)" /></linearGradient></defs>
        {rows.map((row, i) => {
          const y = (i + 0.5) * 360 / rows.length;
          return <path key={i} d={`M170 180 C300 180 280 ${y} 460 ${y} H540 C720 ${y} 700 180 830 180`}
            fill="none" stroke={`url(#${gradient})`} strokeWidth={row === active ? 3 : 1.6} strokeOpacity={row === active ? 1 : 0.44}
            strokeDasharray={row.status === 'unknown' || row.status === 'not-comparable' ? '5 7' : undefined} />;
        })}
      </svg>
      {sides.map(side => <div key={side} className={`bridge-planet bridge-${side}`}>
        <Artwork side={side} />
        <span>{side.toUpperCase()} · {data[side].client.replace(/^Run here · /, '')}</span>
      </div>)}
      <div className="bridge-nodes" role="toolbar" aria-orientation="vertical" aria-label="Map fields" onKeyDown={chooseAdjacent}>
        {rows.map((row, i) => {
          const Icon = row.status === 'same' ? Equal : row.status === 'different' ? ArrowLeftRight : CircleHelp;
          return <Button key={i} title={row.name} tabIndex={row === active ? 0 : -1} aria-label={`${row.name} · ${stateNames[row.status]}`} aria-pressed={row === active}
            onClick={() => setIndex(i)}><Icon aria-hidden="true" /><span>{row.name}</span></Button>;
        })}
        {!active ? <p className="text-ui text-center">No confirmed differences in these fields. Missing values stay unknown.</p> : null}
      </div>
    </div>
    {pages > 1 ? <div className="flex justify-center items-center gap-3 text-ui">
      <Button variant="ghost-link" size="icon" aria-label="Previous map fields" disabled={!page} onClick={() => { setIndex(0); setPage(page - 1); }}><ChevronLeft /></Button>
      <span>{page * 5 + 1}–{page * 5 + rows.length} of {subset.length}</span>
      <Button variant="ghost-link" size="icon" aria-label="Next map fields" disabled={page >= pages - 1} onClick={() => { setIndex(0); setPage(page + 1); }}><ChevronRight /></Button>
    </div> : null}
    {active ? <div className="bridge-reading" aria-live="polite">
      <strong>{active.a}</strong>
      <Link to={{ hash: active.target, search }} preventScrollReset><ArrowUpRight className="size-4" aria-hidden="true" />{stateNames[active.status]} · Inspect</Link>
      <strong>{active.b}</strong>
      <p>{active.name} · {active.note ?? 'Recorded conditions only.'}</p>
    </div> : null}
  </section>;
}

export function RecordedTools({ data, onOpen }: { data: Report; onOpen: (side: Side, event: ReplayEvent) => void }) {
  const events = (side: Side) => data.replay?.[side]?.sessions.flatMap(session => session.events) ?? [];
  const labels = (side: Side) => {
    const rows = new Map<string, ReplayEvent[]>();
    for (const event of events(side)) {
      const label = event.kind === 'tool-call' ? 'Tool · ' + event.label : errorEvent(event) ? 'Error'
        : event.kind === 'delegation' || event.childSessionIds?.length ? 'Delegation' : null;
      if (!label) continue;
      if (!rows.has(label)) rows.set(label, []);
      rows.get(label)!.push(event);
    }
    return rows;
  };
  const observations = useMemo(() => ({ a: labels('a'), b: labels('b') }), [data]);
  const keys = [...new Set([...observations.a.keys(), ...observations.b.keys()])].sort();
  return <section id="report-tools" className="flex flex-col gap-2">
    <h3 className="text-heading">Tools, errors and delegations</h3>
    <p className="hint">These counts use replay events. Capture gaps can hide activity. Select a count to inspect the first matching event.</p>
    {keys.length ? <div className="report-pairs text-ui">
      <div className="report-pair-heading"><span>Event</span>{sides.map(side =>
        <SideLabel key={side} side={side} data={data} />)}</div>
      {keys.map(label => <div key={label} className="report-pair-row">
        <span className="report-pair-label">{label}</span>
        {sides.map(side => {
          const records = observations[side].get(label);
          return <div key={side} className={`report-pair-value report-pair-${side}`}>
            <span className="report-mobile-label"><SideLabel side={side} data={data} /></span>
            {records?.[0] ? <Button variant="ghost-link" aria-label={`Open first ${label} for ${side.toUpperCase()} · ${records.length} recorded`}
              onClick={() => onOpen(side, records[0]!)}>{records.length} recorded</Button> : 'Not seen'}
          </div>;
        })}
      </div>)}
    </div> : <p className="text-ui">No matching events available.</p>}
  </section>;
}

function SideLabel({ side, data }: { side: Side; data: Report }) {
  return <span className={side === 'a' ? 'side-a' : 'side-b'}>{side.toUpperCase()} · {data[side].profile}</span>;
}

export function SaveComparison({ href }: { href: string }) {
  const library = useOrbitLibrary();
  const [open, setOpen] = useState(false);
  const saved = library.pairs.find(pair => pair.href === href);
  const [name, setName] = useState(saved?.name ?? '');
  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger asChild><Button title="Save to collection" aria-label="Save to collection" size="icon"><FolderPlus className={saved ? 'text-profile-selection' : undefined} /></Button></DialogTrigger>
    <DialogContent title="Save to collection" description="This saves a local link. Export the report to keep its evidence after the app closes.">
      <form className="flex flex-col gap-3" onSubmit={event => {
        event.preventDefault();
        if (!name.trim()) return;
        library.savePair(name.trim(), href);
        setOpen(false);
      }}>
        <label className="flex flex-col gap-1 text-ui">Collection name
          <input required className="input" maxLength={80} value={name} onChange={event => setName(event.target.value)} />
        </label>
        <Button type="submit" variant="primary" disabled={!name.trim()}>Save comparison</Button>
      </form>
    </DialogContent>
  </Dialog>;
}
