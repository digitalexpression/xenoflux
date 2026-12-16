import { useId, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  ChevronDown,
  CircleDashed,
  CircleHelp,
  Equal,
  EqualNot,
  FileText,
  Info,
  Layers,
  Link2,
  MousePointerClick,
  X,
} from 'lucide-react';
import type { SetupChoice, SetupComparison, Side } from '@/api/types';
import { setupChoiceKey, setupChoices, setupClientLabels, setupLabel, type SetupSelection } from './setup-inventory';
import { categoryIcons, setupSides, type SetupProfiles } from './setup-comparison-layout';
import {
  categories,
  compactValue,
  labels,
  observed,
  plural,
  rank,
  reading,
  status,
  type Finding,
  type FindingGroup,
  type Result,
} from './setup-findings';
import { Dialog, DialogContent } from './ui/dialog';

export function ProfileTag({ side, profiles }: { side: Side; profiles: SetupProfiles }) {
  return (
    <span className="profile" data-side={side}>
      <span className="avatar setup-compare-mark">
        <Layers size={16} />
      </span>
      {profiles.a.name === profiles.b.name ? setupLabel(profiles[side]) : profiles[side].name}
    </span>
  );
}

function Crystal({ diamond }: { diamond: boolean }) {
  const gradient = useId();
  const shape = 'M12 46 Q7 43 12 40 L66 12 Q72 9 78 12 L132 40 Q137 43 132 46 L78 75 Q72 78 66 75 Z';
  return (
    <svg aria-hidden="true" viewBox="0 0 144 132">
      <defs>
        <linearGradient id={gradient} x2=".95" y2=".6">
          <stop stopColor="var(--shine)" />
          <stop offset=".62" stopColor="var(--tint)" />
          <stop offset="1" stopColor="var(--glass)" />
        </linearGradient>
      </defs>
      {[4, 3, 2, 1, 0].map((k) => (
        <g key={k} transform={`translate(0 ${k * 11})`}>
          <path d={shape} transform="translate(0 3)" fill="currentColor" opacity={k ? 0.26 : 0.9} />
          <path
            d={shape}
            stroke="currentColor"
            strokeOpacity=".65"
            strokeWidth="1.25"
            fill={`url(#${gradient})`}
            fillOpacity={k ? 0.65 : 1}
          />
          <path d="M12 45 L66 74 Q72 77 78 74 L132 45" stroke="white" opacity=".8" fill="none" strokeWidth="1.35" />
        </g>
      ))}
      <g transform="translate(72 43) scale(1 .53) rotate(45)" fill="currentColor">
        {diamond ? (
          <>
            <path fillRule="evenodd" d="M-21 -21H21V21H-21ZM-15 -15V15H15V-15Z" />
            <rect x="-9" y="-9" width="18" height="18" rx="3" />
          </>
        ) : (
          <path d="M-20 19L-5 -19H4L-11 19ZM-3 19L12 -19H21L6 19Z" />
        )}
      </g>
    </svg>
  );
}

type Node = { id: string; label: string; rows: Finding[]; counts: Record<Side, number>; unread: Record<Side, number> };
function caption(rows: Finding[], mixed: boolean) {
  if (!rows.length) return 'No results';
  for (const [filter, label] of mixed
    ? [
        ['matches', 'shared'],
        ['one-side', 'on one side'],
        ['other', 'separate'],
      ]
    : [
        ['different', 'different'],
        ['cannot-compare', 'unclear'],
        ['same', 'same'],
        ['not-applicable', 'N/A'],
        ['missing', 'missing'],
      ]) {
    const n = rows.filter((r) => r.filter === filter).length;
    if (n) return n + ' ' + label;
  }
}

function Wires({ nodes, active }: { nodes: Node[]; active?: string }) {
  const svg = useRef<SVGSVGElement>(null);
  const [lines, setLines] = useState<{ side: Side; id: string; paths: string[]; empty: boolean; width: number }[]>([]);
  useLayoutEffect(() => {
    const field = svg.current!.parentElement!;
    const bases = field.querySelectorAll('.station > svg'),
      buttons = field.querySelectorAll('.node');
    function measure() {
      const fieldBox = field.getBoundingClientRect(),
        width = fieldBox.width,
        mobile = width <= 680;
      setLines(
        setupSides.flatMap((side, i) => {
          const base = bases[i]!.getBoundingClientRect();
          const x = (i ? fieldBox.right - base.right : base.left - fieldBox.left) + base.width * (mobile ? 0.5 : 0.79);
          const y = base.top + base.height * (mobile ? 0.8 : 0.51) - fieldBox.top;
          return nodes.map(({ id, counts }, j) => {
            const box = buttons[j]!.getBoundingClientRect();
            const end = box.left - fieldBox.left + 1,
              cy = box.top - fieldBox.top + box.height / 2;
            const n = mobile ? 1 : Math.max(1, Math.min(counts[side], 6));
            const paths = Array.from({ length: n }, (_, k) => {
              if (mobile) {
                const edge = 21 - (j * 19) / nodes.length;
                return `M${x} ${y} C${x - 12} ${y + 9},${edge} ${y + 2 + j * 2},${edge} ${y + 43} L${edge} ${cy - 9} Q${edge} ${cy},${end} ${cy}`;
              }
              const off = k - (n - 1) / 2,
                to = cy + off * 4,
                from = y + (j - (nodes.length - 1) / 2) * 7 + off * 1.1;
              return `M${x} ${from} C${x + (end - x) * 0.44} ${from},${end - (end - x) * 0.42} ${to},${end} ${to}`;
            });
            return { id, side, paths, width, empty: !counts[side] };
          });
        }),
      );
    }
    const observer = new ResizeObserver(measure);
    [field, ...bases, ...buttons].forEach((e) => observer.observe(e));
    measure();
    return () => observer.disconnect();
  }, [nodes]);
  return (
    <svg className="wires" ref={svg} aria-hidden="true" width="100%" height="100%">
      {lines.map(({ side, id, paths, empty, width }) => (
        <g
          key={side + id}
          data-side={side}
          className={active === id ? 'hot' : active ? 'dim' : ''}
          transform={side === 'b' ? `translate(${width} 0) scale(-1 1)` : undefined}
        >
          {paths.map((d, i) => (
            <path key={i} d={d} className={empty ? 'none' : undefined} />
          ))}
        </g>
      ))}
    </svg>
  );
}

export function mapNodes(groups: FindingGroup[], data: SetupComparison): Node[] {
  const names = new Map([...groups.map((g) => [g.id, g.label] as const), ...categories]);
  return [...new Set([...categories.keys(), ...names.keys()])].map((id) => {
    const rows = groups.find((g) => g.id === id)?.rows ?? [];
    const amount = (side: Side) =>
      data.separate && id === 'skills'
        ? rows.filter((r) => observed(r, side)).length
        : (data.observations?.[side].filter((r) => r.group === id && reading(r.status) === 'read').length ??
          rows.filter((r) => observed(r, side)).length);
    const unread = (side: Side) =>
      data.separate && id === 'skills'
        ? rows.filter((r) => r.kind === 'skill' && r.sources[side].length && !observed(r, side)).length
        : (data.observations?.[side].filter((r) => r.group === id && reading(r.status) === 'unread').length ?? 0);
    return { id, label: names.get(id)!, rows, counts: { a: amount('a'), b: amount('b') }, unread: { a: unread('a'), b: unread('b') } };
  });
}
export type PairChange = (a: SetupSelection, b: SetupSelection) => void;

export function ConnectionMap({
  nodes,
  profiles,
  previous,
  choices,
  onPair,
  data,
  category,
  choose,
  inspect,
  show,
  filters,
  stamp,
}: {
  previous?: SetupProfiles;
  nodes: Node[];
  profiles: SetupProfiles;
  choices: SetupChoice[];
  onPair: PairChange;
  data: SetupComparison;
  category: string;
  choose: (id: string) => void;
  inspect: (row: Finding) => void;
  show: (filter: Result | 'all', category: string) => void;
  filters: Result[];
  stamp: string;
}) {
  const [hover, setHover] = useState('');
  const [help, setHelp] = useState(false);
  const mixed = !!data.separate;
  const branch = nodes.find((g) => g.id === category);
  const rows = nodes.flatMap((g) => g.rows);
  const options = setupChoices(choices, [profiles.a, profiles.b]);
  const keys = { a: setupChoiceKey(options, profiles.a), b: setupChoiceKey(options, profiles.b) };
  const alternative = (across: boolean) => {
    const valid = options.filter((c) => c.available);
    if (previous && (previous.a.client !== previous.b.client) === across && setupSides.every((s) => setupChoiceKey(valid, previous[s])))
      return () => onPair(previous.a, previous.b);
    const left =
      valid.find((a) => a.key === keys.a && valid.some((b) => b.key !== a.key && (a.client !== b.client) === across)) ??
      valid.find((a) => valid.some((b) => b.key !== a.key && (a.client !== b.client) === across));
    const right = left && valid.find((b) => b.key !== left.key && (left.client !== b.client) === across);
    return left && right ? () => onPair(left, right) : undefined;
  };
  return (
    <section className="connection panel" aria-label="Connection map">
      <div className="maphead tools">
        <div className="tools">
          <h2>Connection map</h2>
          <button aria-label="How to read this map" onClick={() => setHelp(true)}>
            <CircleHelp size={16} />
          </button>
        </div>
        <div className="tabs" role="group" aria-label="Comparison mode">
          {[false, true].map((across) => {
            const change = alternative(across);
            return (
              <button
                key={String(across)}
                aria-pressed={across === mixed}
                disabled={mixed !== across && !change}
                onClick={mixed === across ? undefined : change}
              >
                {across ? 'Across vendors' : 'Same vendor'}
              </button>
            );
          })}
        </div>
        <div className="legend tools">
          {filters.map((f) => {
            const Icon = {
              different: EqualNot,
              same: Equal,
              matches: Link2,
              'one-side': EqualNot,
              other: FileText,
              'cannot-compare': CircleHelp,
              'not-applicable': Info,
              missing: CircleDashed,
            }[f];
            const n = rows.filter((r) => r.filter === f).length;
            return (
              <button key={f} onClick={() => show(f, '')}>
                <Icon size={15} />
                {f === 'matches'
                  ? plural(n, 'name match', 'name matches')
                  : f === 'one-side'
                    ? n + ' on one side'
                    : f === 'other'
                      ? plural(n, 'other record')
                      : n + ' ' + labels[f].toLowerCase()}
              </button>
            );
          })}
        </div>
      </div>
      <div className="field">
        <Wires nodes={nodes} active={hover || category} />
        {setupSides.map((side) => {
          const opposite = side === 'a' ? 'b' : 'a';
          return (
            <div key={side} className="station" data-side={side}>
              <Crystal diamond={setupLabel(profiles[side]) > setupLabel(profiles[opposite])} />
              <label className="picker">
                <span>
                  {profiles[side].name}
                  <ChevronDown size={16} />
                </span>
                <small>{setupClientLabels[profiles[side].client]}</small>
                <select
                  aria-label={side === 'a' ? 'Left profile' : 'Right profile'}
                  value={keys[side]}
                  onChange={(e) => {
                    const target = options.find((c) => c.key === e.target.value)!;
                    if (side === 'a') onPair(target, profiles.b);
                    else onPair(profiles.a, target);
                  }}
                >
                  {options.map((c) => (
                    <option key={c.key} value={c.key} disabled={!c.available || c.key === keys[opposite]}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          );
        })}
        <div className="nodes">
          {nodes.map(({ id, label, rows, counts, unread }) => {
            const Icon = categoryIcons[id] ?? FileText;
            const amount = (side: Side) => (
              <span className="amount" data-empty={!counts[side] || undefined} data-side={side}>
                {counts[side] || '—'}
                {unread[side] > 0 && <small>{unread[side]} unread</small>}
              </span>
            );
            const spoken = (side: Side) =>
              `${setupLabel(profiles[side])} ${counts[side]}${unread[side] ? ` and ${unread[side]} unread` : ''}`;
            return (
              <button
                className="node"
                key={id}
                aria-pressed={category === id}
                aria-label={`Explore ${label}, ${spoken('a')}, ${spoken('b')}, ${caption(rows, mixed)}`}
                onMouseEnter={() => setHover(id)}
                onMouseLeave={() => setHover('')}
                onFocus={() => setHover(id)}
                onBlur={() => setHover('')}
                onClick={() => choose(category === id ? '' : id)}
              >
                {amount('a')}
                <span className="nodecenter">
                  <Icon size={18} />
                  <b>{label}</b>
                  <small>{caption(rows, mixed)}</small>
                </span>
                {amount('b')}
              </button>
            );
          })}
        </div>
      </div>
      {branch && (
        <div className="branch">
          <div className="spread">
            <b>
              {branch.label} · {plural(branch.rows.length, 'item')}
            </b>
            <div className="tools">
              <button className="btn btn-primary" onClick={() => show('all', branch.id)}>
                See results <ArrowUpRight size={16} />
              </button>
              <button aria-label="Close category" onClick={() => choose('')}>
                <X size={16} />
              </button>
            </div>
          </div>
          <p className="hint">
            {filters.map((f) => branch.rows.filter((r) => r.filter === f).length + ' ' + labels[f].toLowerCase()).join(' · ')}
          </p>
          <div className="focusitems">
            {branch.rows
              .slice()
              .sort((a, b) => rank(a) - rank(b))
              .slice(0, 3)
              .map((row) => (
                <button key={row.id} onClick={() => inspect(row)}>
                  <b>{row.title}</b>
                  <small>
                    {status(row)} · {compactValue(row, 'a')} / {compactValue(row, 'b')}
                  </small>
                  <ArrowUpRight size={16} />
                </button>
              ))}
          </div>
        </div>
      )}
      <div className="mapfoot spread">
        <span>
          <MousePointerClick size={15} />
          Counts show entries that were read. Choose a category to inspect it.
        </span>
        <button onClick={() => setHelp(true)}>
          <Info size={15} />
          {data.limits || (data.separate && setupSides.some((s) => data.separate![s].status !== 'present'))
            ? 'Partial snapshot'
            : 'Snapshot'}{' '}
          · {stamp}
        </button>
      </div>
      <Dialog open={help} onOpenChange={setHelp}>
        <DialogContent title="How to read the Connection map">
          <p>
            Blue follows the left profile and pink follows the right. Each line connects a profile to a category. The numbers count
            entries read on each side. A dash means none were read. Entries that were found but couldn’t be read are marked unread.
          </p>
          <p>
            {mixed
              ? 'Skills are grouped by exact name. A shared name does not prove the files match. Other sources stay separate.'
              : 'One item can have several sources. The center counts compared items. Select a category to see its breakdown.'}
          </p>
          <p>{data.limits?.text ?? data.separate?.reason ?? 'Only the current local sources are shown.'}</p>
          <p>Open Reading limits for coverage and sources. A setup can’t tell you which settings a session used.</p>
        </DialogContent>
      </Dialog>
    </section>
  );
}
