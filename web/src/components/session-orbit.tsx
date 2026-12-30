import { Fragment, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import {
  ArrowLeft, Boxes, ChevronDown, ChevronLeft, ChevronRight, Cpu, Folders, Info, Maximize2,
  Minimize2, Minus, Network, Orbit, Plus, Star, Users, Waypoints,
} from 'lucide-react';
import type { SessionRow } from '@/api/types';
import { timeOf } from '@/lib/session-search';
import { Dialog, DialogContent } from './ui/dialog';
import { globe, space } from './orbit-art';
import { groupSessions, layoutGroups, orbitColors, orbitVendor, pageSize } from './orbit-layout';
import '@/styles/session-orbit.css';

export { orbitGroup, orbitGroups } from './orbit-layout';

interface OrbitProps {
  rows: SessionRow[];
  visible: SessionRow[];
  selected: string;
  onSelect: (key: string) => void;
  bookmarks: readonly string[];
  left?: string;
  right?: string;
  group: string;
  onGroup: (group: string) => void;
  perspective: string;
  onPerspective: (value: string) => void;
  reducedMotion: boolean;
}

const perspectives = { Projects: Folders, Profiles: Users, Vendors: Boxes, Models: Cpu, Tasks: Network };
type Point = { x: number; y: number };
type Planet = ReturnType<typeof layoutGroups>[number];

function Texture({ index }: { index?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const context = ref.current?.getContext('2d');
    if (!context) return;
    const source = index === undefined ? space() : globe(index);
    context.clearRect(0, 0, source.width, source.height);
    context.drawImage(source, 0, 0);
  }, [index]);
  return index === undefined
    ? <canvas ref={ref} aria-hidden="true" className="orbit-dust" width="1800" height="960" />
    : <canvas ref={ref} aria-hidden="true" width="224" height="224" />;
}

function arc(start: Point, end: Point) {
  const x = (start.x + end.x) / 2;
  const y = Math.max(4, (start.y + end.y) / 2 - 55);
  return `M${start.x} ${start.y} Q${x} ${y} ${end.x} ${end.y}`;
}

function Trails({ planets, active, links, left, right }: {
  planets: Planet[]; active: Set<string>; links: boolean; left?: string; right?: string;
}) {
  const id = useId();
  const paths = new Set<string>();
  const first = new Map<string, Point>();
  let a: Point | undefined, b: Point | undefined;
  for (const planet of planets) {
    for (const dot of planet.dots) {
      for (const row of dot.rows) {
        if (row.key === left) a = dot;
        if (row.key === right) b = dot;
        if (!links || !row.promptGroup || !active.has(row.key)) continue;
        // Connect each subsequent occurrence back to its first visible match.
        const match = first.get(row.promptGroup);
        if (!match) first.set(row.promptGroup, dot);
        else if (match !== dot) paths.add(arc(match, dot));
      }
    }
  }

  return (
    <svg className="orbit-trails" aria-hidden="true" fill="none">
      {planets.map(({ index, label, x, y, angle, a, b }) => (
        <g key={label} transform={`translate(${x} ${y}) rotate(${angle})`} stroke={orbitColors[index % orbitColors.length]}>
          {[.68, .78, .85, 1, 1.11, 1.19].map((factor, n) =>
            <ellipse key={n} rx={a * factor} ry={b * factor} opacity={[.1, .15, .23, .62, .18, .1][n]}
              strokeWidth={n === 3 ? 1 : .75} strokeDasharray={n === 4 ? '1 4' : undefined} />)}
          <ellipse rx={a} ry={b} pathLength={100} strokeWidth={1.6} strokeDasharray="11 40 4 45"
            opacity={.8} className="orbit-comet" />
        </g>
      ))}
      <path d={[...paths].join(' ')} stroke="#b9ccff" strokeWidth="1.35" opacity=".72" strokeDasharray="3 4" />
      {a && b && a !== b && <>
        <defs>
          <linearGradient id={id} gradientUnits="userSpaceOnUse" x1={a.x} y1={a.y} x2={b.x} y2={b.y}>
            <stop stopColor="#88afff" /><stop offset="1" stopColor="#ff98cc" />
          </linearGradient>
        </defs>
        <path d={arc(a, b)} stroke={`url(#${id})`} strokeWidth="2.8" />
      </>}
    </svg>
  );
}

function metadata(row: SessionRow) {
  return [orbitVendor(row), row.profile, row.model, timeOf(row), row.historyText].filter(Boolean).join(' · ');
}

function moveDot(event: KeyboardEvent<HTMLDivElement>) {
  const keys = ['ArrowUp', 'ArrowLeft', 'ArrowDown', 'ArrowRight'];
  const direction = keys.indexOf(event.key);
  if (direction === -1 || !(event.target instanceof HTMLButtonElement)) return;
  const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('.orbit-dot:enabled'));
  const index = buttons.indexOf(event.target);
  if (index < 0) return;
  event.preventDefault();
  buttons[(index + buttons.length + (direction < 2 ? -1 : 1)) % buttons.length]?.focus();
}

function MapKey({ close }: { close: () => void }) {
  return (
    <Dialog open onOpenChange={close}>
      <DialogContent title="Orbit map key" description="Choose a planet to focus on its group. Choose a dot to read a session.">
        <dl className="orbit-key">
          <dt>Planets</dt><dd>The number counts matching sessions. Change the grouping above the map.</dd>
          <dt>Dots</dt><dd>Larger dots have more recorded turns. Choose a numbered dot to see its sessions.</dd>
          <dt>Keyboard</dt><dd>Tab to a planet or its dots. Use the arrow keys to move around that orbit and Enter to choose.</dd>
          <dt>White ring</dt><dd>The session you’re reading. A star marks a bookmark.</dd>
          <dt>Dashed ring</dt><dd>Some history is missing or its coverage is unknown.</dd>
          <dt>Faded</dt><dd>Outside your current filters. Locations stay put as you filter.</dd>
          <dt>Dashed line</dt><dd>Sessions with the same indexed opening prompt. Tasks group these matches.</dd>
          <dt>A and B</dt><dd>The sessions picked for comparison. A solid line joins them when both dots are on the map.</dd>
        </dl>
      </DialogContent>
    </Dialog>
  );
}

export function SessionOrbit({
  rows, visible, selected, onSelect, bookmarks, left, right, group, onGroup, perspective, onPerspective, reducedMotion,
}: OrbitProps) {
  const [zoom, setZoom] = useState(100);
  const [expanded, setExpanded] = useState(false);
  const [links, setLinks] = useState(true);
  const [legend, setLegend] = useState(false);
  const [browse, setBrowse] = useState<SessionRow[]>([]);
  const [peek, setPeek] = useState<string>();
  const [paging, setPaging] = useState<{ selected: string; perspective: string; page: number }>();
  const surface = useRef<HTMLDivElement>(null);
  const [{ width, height }, setSize] = useState({ width: 756, height: 375 });
  useLayoutEffect(() => {
    const node = surface.current!;
    const size = () => {
      if (node.clientWidth && node.clientHeight) setSize({ width: node.clientWidth, height: node.clientHeight });
    };
    size();
    const observer = new ResizeObserver(size);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const groups = useMemo(() => groupSessions(rows, perspective), [rows, perspective]);
  const active = useMemo(() => new Set(visible.map(row => row.key)), [visible]);
  const saved = new Set(bookmarks);
  const numbers = useMemo(() => new Map(rows.map((row, i) => [row.key, i + 1])), [rows]);
  const pages = Math.ceil(groups.length / pageSize);
  const located = groups.findIndex(g => g.sessions.some(row => row.key === selected));
  const page = paging?.selected === selected && paging.perspective === perspective
    ? Math.max(0, Math.min(pages - 1, paging.page)) : Math.floor(Math.max(0, located) / pageSize);
  const planets = useMemo(() => layoutGroups(
    group ? groups.filter(item => item.label === group) : groups.slice(page * pageSize, (page + 1) * pageSize),
    width, height, zoom / 100,
  ), [groups, group, page, width, height, zoom]);

  const Icon = perspectives[perspective as keyof typeof perspectives] ?? Folders;
  const focus = (label: string) => {
    setPeek(undefined);
    setZoom(100);
    onGroup(label);
  };
  const pageBy = (step: number) => {
    setPeek(undefined);
    setPaging({ selected, perspective, page: page + step });
  };
  const pageButtons = !group && pages > 1 && (
    <div className="orbit-pager">
      <button type="button" aria-label="Previous groups" disabled={!page} onClick={() => pageBy(-1)}><ChevronLeft /></button>
      <span aria-live="polite">{page + 1} / {pages}</span>
      <button type="button" aria-label="Next groups" disabled={page === pages - 1} onClick={() => pageBy(1)}><ChevronRight /></button>
    </div>
  );

  return (
    <section className="session-orbit" aria-label="Orbit" data-expanded={expanded} data-reduced={reducedMotion}>
      <div className="orbit-head">
        <h3><Orbit aria-hidden="true" />Orbit</h3>
        {group ? (
          <button type="button" className="orbit-fit" onClick={() => focus('')}><ArrowLeft />Fit all</button>
        ) : (
          <label className="orbit-perspective">
            <Icon aria-hidden="true" />
            <select aria-label="Orbit perspective" value={perspective} onChange={event => {
              setZoom(100);
              setPaging(undefined);
              setPeek(undefined);
              onPerspective(event.target.value);
            }}>
              {Object.keys(perspectives).map(name => <option key={name}>{name}</option>)}
            </select>
            <ChevronDown aria-hidden="true" />
          </label>
        )}
        <div className="orbit-tools">
          <button type="button" aria-label="Show identical prompt connections" title="Show identical prompt connections"
            aria-pressed={links} onClick={() => setLinks(!links)}><Waypoints /></button>
          <button type="button" aria-label="Map key" title="Map key" onClick={() => setLegend(true)}><Info /></button>
          <button type="button" aria-label={expanded ? 'Restore Orbit' : 'Expand Orbit'} title={expanded ? 'Restore Orbit' : 'Expand Orbit'}
            aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? <Minimize2 /> : <Maximize2 />}</button>
        </div>
      </div>
      <div ref={surface} className="orbit-map" role="group" aria-label={`Sessions grouped by ${perspective}`}
        onKeyDown={event => { if (event.key === 'Escape') setPeek(undefined); }}>
        <Texture />
        <Trails planets={planets} active={active} links={links} left={left} right={right} />
        {planets.map(({ label, index, sessions, dots, size, x, y, caption, labelWidth, stamp }) => {
          const count = sessions.filter(row => active.has(row.key)).length;
          const tabKey = sessions.find(row => row.key === selected && active.has(row.key))?.key
            ?? sessions.find(row => active.has(row.key))?.key;
          const variant = index % orbitColors.length;
          const name = `${group ? 'Fit all' : 'Focus on ' + label} · ${count} ${count === 1 ? 'session' : 'sessions'}`;
          return (
            <div key={label} role="group" aria-label={label} onKeyDown={moveDot}>
              <button type="button" aria-label={name} title={name} disabled={!group && !count}
                onClick={() => focus(group ? '' : label)} className="orbit-planet" data-current={sessions.some(row => row.key === selected)}
                style={{ left: x, top: y, width: 2 * size, height: 2 * size, '--tone': orbitColors[variant] } as CSSProperties}>
                <Texture index={variant} />
                <span style={{ top: size + caption, maxWidth: labelWidth }}><em>{label}</em><b>{count}</b></span>
              </button>
              {dots.map(dot => {
                const live = dot.rows.filter(row => active.has(row.key));
                const row = live[0] ?? dot.rows[0]!;
                const packed = live.length > 1;
                const current = dot.rows.some(item => item.key === selected);
                const side = (dot.rows.some(item => item.key === left) ? 'A' : '') + (dot.rows.some(item => item.key === right) ? 'B' : '');
                const starred = dot.rows.some(item => saved.has(item.key));
                const partial = live.some(item => item.history !== 'complete');
                const id = `S${numbers.get(row.key)}`;
                const title = packed ? `Browse ${live.length} sessions in ${label}` : `${id} · ${row.title}`;
                const details = packed ? 'Choose a session to read' : metadata(row);
                const diameter = (7 + Math.min(5, Math.sqrt(row.turnCount ?? 0))) * (width < 635 ? .87 : 1);
                const time = !stamp || row.timestamp === undefined ? '' : new Date(row.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
                return (
                  <Fragment key={dot.rows[0]!.key}>
                    <button type="button" className="orbit-dot" disabled={!live.length} aria-pressed={current}
                      tabIndex={live.some(item => item.key === tabKey) ? 0 : -1}
                      aria-description="Use the arrow keys to move between sessions."
                      aria-label={[`${title} · ${details}`, side, starred && 'Bookmarked'].filter(Boolean).join(' · ')}
                      data-side={side} data-packed={packed} data-partial={partial} data-dense={dots.length > 9}
                      style={{ left: dot.x, top: dot.y, '--tone': orbitColors[variant], '--diameter': `${diameter}px` } as CSSProperties}
                      onClick={() => {
                        setPeek(undefined);
                        if (packed) setBrowse(live);
                        else onSelect(row.key);
                      }}
                      onMouseEnter={() => setPeek(row.key)} onMouseLeave={() => setPeek(undefined)}
                      onFocus={event => { if (event.target.matches(':focus-visible')) setPeek(row.key); }}
                      onBlur={() => setPeek(undefined)}>
                      <span>{packed && live.length}</span>
                      {side ? <b>{side}</b> : starred && <Star aria-hidden="true" size={12} fill="currentColor" />}
                      {stamp && !packed && <small style={{
                        left: `calc(50% + ${dot.dx * 53}px)`, top: `calc(50% + ${dot.dy * 31}px)`,
                      }}>{id}{time ? ' · ' + time : ''}</small>}
                    </button>
                    {peek === row.key && live.length > 0 && (
                      <div className="orbit-peek" aria-hidden="true" style={{
                        left: Math.max(0, Math.min(width - 272, dot.x - 136)),
                        ...(dot.y > height / 2 ? { bottom: height - dot.y + 21 } : { top: dot.y + 21 }),
                      }}><strong>{title}</strong><span>{details}</span></div>
                    )}
                  </Fragment>
                );
              })}
            </div>
          );
        })}
      </div>
      <div className="orbit-foot">
        <span>{group ? 'Select a dot to inspect a session.' : 'Planet = group · Dot = session'}</span>
        {pageButtons}
        <div className="orbit-zoom">
          <button type="button" aria-label="Zoom out" disabled={zoom <= 80} onClick={() => setZoom(Math.max(80, zoom - 10))}><Minus /></button>
          <button type="button" aria-label="Fit all and reset zoom" title="Fit all" onClick={() => focus('')}>{zoom}%</button>
          <button type="button" aria-label="Zoom in" disabled={zoom >= 115} onClick={() => setZoom(Math.min(115, zoom + 10))}><Plus /></button>
        </div>
      </div>
      {legend && <MapKey close={() => setLegend(false)} />}
      {browse.length > 0 && (
        <Dialog open onOpenChange={() => setBrowse([])}>
          <DialogContent title={`${browse.length} sessions`} description="Choose a session to read.">
            <div className="orbit-browse">
              {browse.map(row => (
                <button key={row.key} type="button" aria-current={row.key === selected}
                  onClick={() => { setBrowse([]); onSelect(row.key); }}>
                  <strong>S{numbers.get(row.key)} · {row.title}</strong>
                  <span>{metadata(row)}</span>
                </button>
              ))}
            </div>
          </DialogContent>
        </Dialog>
      )}
    </section>
  );
}
