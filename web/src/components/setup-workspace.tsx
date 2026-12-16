import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import '@/styles/setup-comparison.css';
import { createPortal } from 'react-dom';
import {
  ArrowDownWideNarrow,
  ArrowLeftRight,
  Bookmark,
  BookOpen,
  ChevronRight,
  CircleCheck,
  CodeXml,
  FileDown,
  History,
  Info,
  LayoutGrid,
  List,
  Play,
  Rows3,
  Search,
  X,
} from 'lucide-react';
import type { SetupChoice, SetupComparison } from '@/api/types';
import { ConnectionMap, mapNodes, ProfileTag, type PairChange } from './connection-map';
import { setupLabel } from './setup-inventory';
import { SetupCategoryGroup, setupSides, type SetupProfiles, type SetupResultFocus } from './setup-comparison-layout';
import {
  categories,
  compactValue,
  findings,
  labels,
  missingBoth,
  only,
  plural,
  rank,
  status,
  type Finding,
  type Result,
} from './setup-findings';
import { Inspector } from './setup-inspector';
import { HistoryPanel, ReviewPanel, stamp, useReview, useSnapshots } from './setup-review';
import { ReportPanel } from './setup-report';
import { Button } from './ui/button';
import { Dialog, DialogContent } from './ui/dialog';
import { Sheet, SheetContent, SheetTitle } from './ui/sheet';

const narrowQuery = '(width <= 950px)';
function subscribe(update: () => void) {
  const media = window.matchMedia(narrowQuery);
  media.addEventListener('change', update);
  return () => media.removeEventListener('change', update);
}
const panels = { history: 'Profile history', review: 'Review workspace', report: 'Export report' };
const levels = { Guided: BookOpen, Detailed: Rows3, Expert: CodeXml };
type Filter = Result | 'all';
type Props = {
  previous?: SetupProfiles;
  profiles: SetupProfiles;
  data: SetupComparison;
  choices: SetupChoice[];
  onPair: PairChange;
  focus?: SetupResultFocus;
  repo: string;
  toolbar: HTMLElement | null;
  refresh: () => void;
  loading: boolean;
  simulated: boolean;
};

function Overview({
  rows,
  mixed,
  searching,
  profiles,
  extra,
}: {
  rows: Finding[];
  mixed: boolean;
  searching: boolean;
  profiles: SetupProfiles;
  extra: number;
}) {
  const count = (f: Result) => rows.filter((r) => r.filter === f).length;
  const differences = rows.filter((r) => r.filter === 'different');
  const changed = differences.filter((r) => !only(r)).length;
  const n = differences.length,
    unknown = count('cannot-compare'),
    missing = count('missing'),
    matches = count('matches');
  const groups = new Set(differences.map((r) => r.group)).size;
  let headline = searching ? 'No differences in these results' : 'No differences found in this read';
  if (!rows.length) headline = searching ? 'No items match your search' : 'No items found in the sources read';
  else if (rows.every(missingBoth)) headline = 'Neither profile lists the file we checked';
  else if (mixed)
    headline = matches
      ? plural(matches, 'skill name') + (matches === 1 ? ' appears' : ' appear') + ' in both profiles'
      : 'No shared skill names observed';
  else if (n) headline = plural(n, 'difference') + (groups === 1 ? ' in ' : ' across ') + plural(groups, 'category', 'categories');
  else if (unknown) headline = plural(unknown, 'item') + ' couldn’t be compared';
  else if (!count('same')) headline = 'No items apply to both profiles';
  return (
    <section aria-label="Comparison overview">
      <h2>{headline}</h2>
      <p>
        {mixed ? (
          count('one-side') + ' on one side · Only skill names are paired. Other sources stay separate.'
        ) : (
          <>
            {changed} changed · {n - changed} on one side · {count('same')} matched{unknown > 0 && ' · ' + unknown + ' unclear'}
            {missing > 0 && ' · ' + missing + ' missing from both'}
            <span className="sr-only">
              {setupSides.map((s) => (
                <span key={s}>
                  {differences.filter((r) => only(r) === s).length} only in {profiles[s].name}
                </span>
              ))}
            </span>
          </>
        )}
      </p>
      {searching && <small>Overview counts reflect your search. The map shows the full comparison.</small>}
      {!searching && extra > 0 && <small>{extra} more matches are not listed or counted in the filters.</small>}
    </section>
  );
}

export default function SetupComparisonWorkspace({
  data,
  profiles,
  previous,
  choices,
  onPair,
  focus,
  repo,
  toolbar,
  refresh,
  loading,
  simulated,
}: Props) {
  const groups = useMemo(() => findings(data), [data]);
  const rows = useMemo(() => groups.flatMap((g) => g.rows), [groups]);
  const nodes = useMemo(() => mapNodes(groups, data), [groups, data]);
  const mixed = !!data.separate;
  const filters: Result[] = mixed ? ['matches', 'one-side', 'other'] : ['different', 'same', 'cannot-compare'];
  for (const f of ['not-applicable', 'missing'] as const) if (rows.some((r) => r.filter === f)) filters.push(f);
  const target = focus && rows.filter((r) => r.group === focus.group && r.name === focus.name);
  const initial = target?.find((r) => r.scope === focus?.scope) ?? target?.[0];
  const [explicitFilter, setExplicitFilter] = useState(false);
  const [query, setQuery] = useState(focus?.name ?? '');
  const [category, setCategory] = useState('');
  const [filter, setFilter] = useState<Filter>(
    initial?.filter === 'matches' ? 'matches' : !focus && !mixed && rows.some((r) => r.filter === 'different') ? 'different' : 'all',
  );
  const [refine, setRefine] = useState('any');
  const [selected, setSelected] = useState(initial?.id);
  const [grid, setGrid] = useState(false);
  const [order, setOrder] = useState('Impact first');
  const [level, setLevel] = useState('Detailed');
  const [raw, setRaw] = useState(false);
  const [wide, setWide] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [tour, setTour] = useState<string>();
  const [panel, setPanel] = useState<keyof typeof panels>();
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const narrow = useSyncExternalStore(subscribe, () => window.matchMedia(narrowQuery).matches);
  const review = useReview(rows, profiles, repo, simulated);
  const history = useSnapshots(data, profiles, repo);
  const results = useRef<HTMLDivElement>(null),
    root = useRef<HTMLDivElement>(null),
    detail = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null),
    trigger = useRef<HTMLButtonElement>(null);
  const selectionId = useId();
  const snapshot = data.capturedAt ? stamp(data.capturedAt) : data.readAt;
  const limited = Boolean(data.limits || (data.separate && setupSides.some((s) => data.separate![s].status !== 'present')));
  const needle = query.trim().toLowerCase();
  const compare = (a: Finding, b: Finding) =>
    order === 'Name A–Z'
      ? a.title.localeCompare(b.title)
      : (order === 'Unreviewed first' ? Number(!!review.mark(a).done) - Number(!!review.mark(b).done) : 0) || rank(a) - rank(b);
  const searched = groups.flatMap((g) =>
    g.rows.filter((r) => !needle || [r.name, r.title, r.scope, g.label].join(' ').toLowerCase().includes(needle)),
  );
  const pool = searched.filter((r) => !category || category === r.group);
  const subset = pool.filter((r) => filter === 'all' || r.filter === filter);
  const narrowed = (r: Finding, key: string) => key === 'any' || (key === 'changed' ? !only(r) : only(r) === key);
  const ranked = subset.filter((r) => narrowed(r, refine)).sort(compare);
  const grouped = mixed || filter === 'all' || grid || Object.keys(open).length > 0;
  // Keep an empty category between vendors so its reading limits stay visible.
  const keepEmpty = (id: string) => mixed && filter === 'all' && !needle && (!category || category === id);
  const position = (g: { rows: Finding[] }) => (g.rows.length ? ranked.indexOf(g.rows[0]!) : ranked.length);
  const visible = groups
    .map((g) => ({ ...g, rows: ranked.filter((r) => r.group === g.id) }))
    .filter((g) => g.rows.length || keepEmpty(g.id))
    .sort((a, b) => position(a) - position(b));
  const list = grouped && (filter === 'all' || grid) ? visible.flatMap((g) => g.rows) : ranked;
  const current = list.find((r) => r.id === selected) ?? list[0];
  const examples = rows.filter((r) => (mixed ? r.kind === 'skill' : r.filter === 'different')).sort((a, b) => rank(a) - rank(b));
  const highlights = new Map<string, Finding>();
  for (const row of examples) if (!highlights.has(row.group)) highlights.set(row.group, row);
  const tourRows = [...new Set([...highlights.values(), ...examples])].slice(0, 6);
  const example = tourRows.find((r) => r.id === tour);
  const isOpen = (group: string) =>
    open[group] ?? (grid || !!needle || !!category || filter !== 'all' || group === 'skills' || current?.group === group);
  const allOpen = visible.every((g) => isOpen(g.id));
  const reset = () => {
    setOpen({});
    setSelected(undefined);
    setRefine('any');
    if (results.current) results.current.scrollTop = 0;
  };
  function choose(id: string) {
    reset();
    setQuery('');
    setFilter('all');
    setCategory(id);
  }
  function show(f: Filter, id: string, row?: Finding) {
    choose(id);
    setFilter(f);
    setExplicitFilter(true);
    setPanel(undefined);
    if (row) {
      setSelected(row.id);
      setOpen({ [row.group]: true });
      if (narrow) setSheet(true);
    }
    requestAnimationFrame(() => {
      if (!narrow || !row) {
        detail.current?.focus({ preventScroll: true });
        detail.current?.scrollIntoView({ block: 'start' });
      }
      if (row) reveal();
    });
  }
  function reveal() {
    results.current?.querySelector('[aria-current=true]')?.scrollIntoView({ block: 'nearest' });
  }
  function step(row: Finding) {
    if (grouped) setOpen((o) => ({ ...o, [row.group]: true }));
    setSelected(row.id);
    requestAnimationFrame(reveal);
  }
  function pick(row: Finding, button: HTMLButtonElement) {
    setSelected(row.id);
    if (narrow) {
      trigger.current = button;
      setSheet(true);
    }
  }
  function clear() {
    choose('');
    search.current?.focus();
  }
  useEffect(() => {
    if (!narrow) setSheet(false);
  }, [narrow]);
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        (e.target instanceof Element && e.target.closest('input,textarea,select,[role=dialog]'))
      )
        return;
      if (e.key === '/' && !panel && !tour && !sheet) {
        e.preventDefault();
        search.current?.focus();
      }
    }
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [panel, tour, sheet]);
  const props = { rows, list, current, profiles, review, raw, setRaw, level, project: !!repo, step };
  const starCount = rows.filter((r) => review.mark(r).star).length;
  function result(row: Finding) {
    const { star, done } = review.mark(row);
    const name = [status(row), row.name, row.title !== row.name ? row.title : '', row.scope].filter(Boolean).join(' ');
    return (
      <li key={row.id}>
        <button
          className={grid ? 'tile' : 'columns record'}
          data-result={row.filter}
          aria-label={name}
          title={name}
          aria-current={row === current || undefined}
          aria-haspopup={narrow ? 'dialog' : undefined}
          onClick={(e) => pick(row, e.currentTarget)}
        >
          <span className="setup-compare-result-name">
            <strong className={row.title !== row.name && level !== 'Expert' ? 'sr-only' : ''}>{row.name}</strong>
            {row.title !== row.name && level !== 'Expert' && <b>{row.title}</b>}
            <small>
              {row.scope && (
                <>
                  <span>{row.scope}</span> ·{' '}
                </>
              )}
              {status(row)} {star && <Bookmark size={13} aria-label="Shortlisted" />}{' '}
              {done && <CircleCheck size={13} aria-label="Reviewed" />}
            </small>
          </span>
          {!grid &&
            setupSides.map((side) => (
              <span key={side} className="readingval" data-side={side}>
                {compactValue(row, side)}
              </span>
            ))}
          {!grid && <ChevronRight size={15} />}
          {row.kind === 'content' && row.item.reason && <small className="col-span-full">{row.item.reason}</small>}
        </button>
      </li>
    );
  }
  const filtersShown: Filter[] = ['all', ...filters];
  return (
    <div ref={root} className="comparison comparison-root" role="region" aria-label="Setup comparison">
      {toolbar &&
        createPortal(
          <>
            <Button onClick={() => setPanel('history')}>
              <History size={15} />
              History
            </Button>
            <Button disabled={!review.ready} onClick={() => setPanel('review')}>
              <Bookmark size={15} />
              Review{starCount ? ' ' + starCount : ''}
            </Button>
            <Button disabled={!review.ready} onClick={() => setPanel('report')}>
              <FileDown size={15} />
              Export
            </Button>
          </>,
          toolbar,
        )}
      <div className="briefing spread">
        <Overview
          rows={searched}
          mixed={mixed}
          searching={!!needle}
          profiles={profiles}
          extra={data.groups.reduce((n, g) => n + Math.max(0, g.counts.same - g.items.filter((i) => i.label === 'same').length), 0)}
        />
        <div className="tools">
          <Button aria-label="Swap the two profiles" onClick={() => onPair(profiles.b, profiles.a)}>
            <ArrowLeftRight size={16} />
            Swap sides
          </Button>
          <Button
            variant="primary"
            disabled={!tourRows.length}
            onClick={() => {
              setTour(tourRows[0]?.id);
            }}
          >
            <Play size={16} />
            Walk me through it
          </Button>
        </div>
      </div>
      <ConnectionMap
        previous={previous}
        nodes={nodes}
        profiles={profiles}
        data={data}
        choices={choices}
        onPair={onPair}
        category={category}
        choose={choose}
        inspect={(r) => show('all', category, r)}
        show={show}
        filters={filters}
        stamp={snapshot}
      />
      <div className="findings" tabIndex={-1} ref={detail}>
        <div className="spread heading">
          <h2>{categories.get(category) ?? (category || 'Comparison details')}</h2>
          <div className="tools">
            <div className="tabs" role="group" aria-label="Reading level">
              {Object.entries(levels).map(([name, Icon]) => (
                <button
                  key={name}
                  aria-pressed={level === name}
                  onClick={() => {
                    setLevel(name);
                    setRaw(name === 'Expert');
                    if (narrow && current) setSheet(true);
                  }}
                >
                  <Icon size={16} />
                  {name}
                </button>
              ))}
            </div>
            <label className="tools sort">
              <ArrowDownWideNarrow size={16} />
              <select
                aria-label="Sort items"
                value={order}
                onChange={(e) => {
                  setOrder(e.target.value);
                  if (current) setSelected(current.id);
                }}
              >
                {['Impact first', 'Unreviewed first', 'Name A–Z'].map((o) => (
                  <option key={o}>{o}</option>
                ))}
              </select>
            </label>
            <button onClick={() => root.current?.scrollIntoView({ block: 'start' })}>Back to map ↑</button>
          </div>
        </div>
        <div className="spread controls">
          <div className="tabs filters" role="group" aria-label="Filter results">
            {filtersShown.map((f) => {
              const n = f === 'all' ? pool.length : pool.filter((r) => r.filter === f).length;
              return (
                <button
                  key={f}
                  aria-label={labels[f]}
                  aria-description={plural(n, 'item') + (needle ? ' matching search' : '')}
                  aria-pressed={filter === f}
                  onClick={() => {
                    reset();
                    setFilter(f);
                    setExplicitFilter(true);
                  }}
                >
                  {labels[f]} <b>{n}</b>
                </button>
              );
            })}
          </div>
          <div className="tools views">
            <div className="search">
              <Search size={16} />
              <input
                ref={search}
                type="search"
                aria-label="Find an item"
                placeholder="Search name or key"
                value={query}
                onChange={(e) => {
                  reset();
                  setQuery(e.target.value);
                  if (!explicitFilter && filter === 'different' && e.target.value) setFilter('all');
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') clear();
                }}
              />
              {query ? (
                <button aria-label="Clear filters" onClick={clear}>
                  <X size={15} />
                </button>
              ) : (
                <kbd>/</kbd>
              )}
            </div>
            <div className="tabs" role="group" aria-label="View">
              <button aria-pressed={!grid} onClick={() => setGrid(false)}>
                <List size={16} />
                List
              </button>
              <button aria-pressed={grid} onClick={() => setGrid(true)}>
                <LayoutGrid size={16} />
                Grid
              </button>
            </div>
          </div>
        </div>
        <div className="spread subtools">
          <div className="tools refine">
            {(filter === 'different' || filter === 'one-side') &&
              Object.entries({
                any: filter === 'different' ? 'All differences' : 'All one-sided names',
                ...(mixed ? {} : { changed: 'Changed' }),
                a: (profiles.a.name === profiles.b.name ? setupLabel(profiles.a) : profiles.a.name) + ' only',
                b: (profiles.b.name === profiles.a.name ? setupLabel(profiles.b) : profiles.b.name) + ' only',
              }).map(([k, label]) => (
                <button
                  key={k}
                  aria-pressed={refine === k}
                  onClick={() => {
                    reset();
                    setRefine(k);
                  }}
                >
                  {label} {subset.filter((r) => narrowed(r, k)).length}
                </button>
              ))}
            {category && (
              <button onClick={clear}>
                All categories <X size={14} />
              </button>
            )}
          </div>
          <div className="tools">
            <span role="status">{plural(list.length, 'item')}</span>
            {!!visible.length && (
              <button onClick={() => setOpen(Object.fromEntries(visible.map((g) => [g.id, !allOpen])))}>
                {allOpen ? 'Collapse all' : 'Expand all'}
              </button>
            )}
          </div>
        </div>
        <div className="workbench" data-wide={wide || undefined}>
          <div className="records panel" ref={results} role="region" aria-label="Comparison results" tabIndex={0}>
            {!grid && (
              <div className="columns colhead setup-compare-profiles">
                <small>Item</small>
                {setupSides.map((s) => (
                  <ProfileTag key={s} side={s} profiles={profiles} />
                ))}
              </div>
            )}
            {!grouped ? (
              <ul>{list.map(result)}</ul>
            ) : (
              visible.map((g) => (
                <SetupCategoryGroup
                  key={g.id}
                  category={g.id}
                  label={g.label}
                  open={isOpen(g.id)}
                  description={plural(g.rows.length, 'item')}
                  onToggle={() => setOpen({ ...open, [g.id]: !isOpen(g.id) })}
                >
                  {g.rows.length ? (
                    <ul className={grid ? 'tiles' : ''}>{g.rows.map(result)}</ul>
                  ) : (
                    <p className="setup-compare-notice hint">No items were observed in this category.</p>
                  )}
                  {data.separate && (
                    <details className="setup-compare-group-coverage" open={!g.rows.length || undefined}>
                      <summary>Category reading limits</summary>
                      {setupSides.map((side) => (
                        <p key={side} className="hint">
                          {setupLabel(profiles[side])} ·{' '}
                          {data.separate![side].groups.find((c) => c.id === g.id)?.coverage ?? 'Coverage unknown'}
                        </p>
                      ))}
                    </details>
                  )}
                </SetupCategoryGroup>
              ))
            )}
            {!visible.length && (
              <div className="empty">Nothing matches this view. {!query && <Button onClick={clear}>Clear filters</Button>}</div>
            )}
          </div>
          {narrow ? (
            <>
              {current && (
                <div className="setup-compare-mobile-action">
                  <span className="hint truncate" id={selectionId}>
                    {current.title}
                  </span>
                  <Button aria-haspopup="dialog" aria-describedby={selectionId} onClick={(e) => pick(current, e.currentTarget)}>
                    View details
                  </Button>
                </div>
              )}
              <Sheet open={sheet && !!current} onOpenChange={setSheet}>
                <SheetContent
                  side="bottom"
                  className="comparison setup-compare-sheet"
                  aria-describedby={undefined}
                  onOpenAutoFocus={(e) => {
                    e.preventDefault();
                    document.querySelector<HTMLElement>('.setup-compare-sheet .detailmain h2')?.focus();
                  }}
                  onCloseAutoFocus={(e) => {
                    e.preventDefault();
                    (trigger.current?.isConnected ? trigger.current : detail.current)?.focus();
                    trigger.current = null;
                  }}
                >
                  <SheetTitle className="setup-compare-inspector-header">Inspector</SheetTitle>
                  <Inspector {...props} />
                </SheetContent>
              </Sheet>
            </>
          ) : (
            <aside aria-label="Inspector" className="panel inspector">
              <Inspector {...props} wide={wide} widen={() => setWide(!wide)} />
            </aside>
          )}
        </div>
      </div>
      <p className="foot">
        <Info size={16} />
        {mixed
          ? 'Names alone don’t establish equivalent behavior. Copying between vendors is unavailable.'
          : 'A match covers only what was read. Profiles can share user files. These results don’t tell us which settings a session used.'}
      </p>
      <Dialog
        open={!!example}
        onOpenChange={(open) => {
          if (!open) setTour(undefined);
        }}
      >
        {example && <Tour {...props} current={example} list={tourRows} step={(r) => setTour(r.id)} close={() => setTour(undefined)} />}
      </Dialog>
      <Dialog
        open={!!panel}
        onOpenChange={(open) => {
          if (!open) setPanel(undefined);
        }}
      >
        {panel && (
          <DialogContent title={panels[panel]} className="comparison comparison-dialog">
            {panel === 'history' ? (
              <HistoryPanel profiles={profiles} history={history} refresh={refresh} loading={loading} />
            ) : panel === 'review' ? (
              <ReviewPanel
                rows={rows.slice().sort(compare)}
                review={review}
                profiles={profiles}
                go={(r) => show('all', '', r)}
                report={() => setPanel('report')}
              />
            ) : (
              <ReportPanel
                profiles={profiles}
                filters={filters}
                current={list}
                rows={rows}
                review={review}
                stamp={snapshot}
                simulated={simulated}
                limited={limited}
                project={!!repo}
              />
            )}
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}

function Tour(props: React.ComponentProps<typeof Inspector>) {
  const [raw, setRaw] = useState(false);
  return (
    <DialogContent
      title="Walk me through it"
      className="comparison comparison-dialog tour"
      onKeyDown={(e) => {
        // React also delivers keys from dialogs opened inside this one.
        if (!(e.target instanceof Element) || e.target.closest('[role=dialog]') !== e.currentTarget) return;
        if (e.target.closest('textarea,input,select')) return;
        const delta = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
        const row = props.list[props.list.indexOf(props.current!) + delta];
        if (delta && row) {
          e.preventDefault();
          props.step(row);
        }
      }}
    >
      <Inspector {...props} raw={raw} setRaw={setRaw} tour />
    </DialogContent>
  );
}
