import { ArrowLeftRight, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { ApiError, apiGet, apiPost } from '@/api/client';
import type { AssociationView, SessionRow } from '@/api/types';
import { TagPill } from '@/components/badges';
import { Disclosure } from '@/components/controls';
import { Loading, LoadError, Page, PageTitle, useInfo } from '@/components/layout';
import { ErrorPanel, InfoNotice, SimulatedNote } from '@/components/notices';
import { SideText } from '@/components/profile';
import { Mark, VendorIcon } from '@/components/session-reader';
import { suggestPairs, timeOf, vendorOf, vendors } from '@/lib/session-search';
import '@/styles/sessions.css';
import { SessionFilters, useSessionFilters } from '@/components/session-filters';
import { cn } from '@/lib/cn';
import { Button } from '@/components/ui/button';
import { clearTray, rememberPair, setTrayPair, swapTray, toggleTray, trayFull, traySide, useTray } from '@/lib/tray';

export function ChooseSessions() {
  const info = useInfo();
  const location = useLocation();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  // The pair lives in the comparison tray, so sessions picked in the library arrive here; left is side A.
  const tray = useTray();
  const { left, right } = tray;
  const [declared, setDeclared] = useState(false);
  const [taskName, setTaskName] = useState('');
  const [variables, setVariables] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const taskId = useId();
  const filters = useSessionFilters();
  const { view, filtered } = filters;

  // Browse carries the selected row because it may be outside this list's latest 100.
  const preset = params.get('left');
  const presetRow = (location.state as { leftSession?: SessionRow } | null)?.leftSession;
  const appliedPreset = useRef<string | null>(null);
  useEffect(() => {
    const navigationPreset = `${location.key}|${preset}`;
    if (!preset || appliedPreset.current === navigationPreset || !view.data) return;
    const row = presetRow?.key === preset ? presetRow : view.data.sessions.find(s => s.key === preset);
    if (row) {
      appliedPreset.current = navigationPreset;
      if (!left && right?.key !== row.key) toggleTray(row);
    }
  }, [preset, presetRow, location.key, view.data]);

  const full = trayFull(tray);
  const pairKey = left && right ? `${left.key}|${right.key}` : '';
  const [association, setAssociation] = useState<{ key: string; data: AssociationView | null; error: Error | null; loading: boolean }>({ key: '', data: null, error: null, loading: false });
  const currentAssociation = association.key === pairKey ? association : null;
  useEffect(() => {
    if (!pairKey || !left || !right) { setAssociation({ key: '', data: null, error: null, loading: false }); return; }
    let current = true;
    setAssociation({ key: pairKey, data: null, error: null, loading: true });
    apiGet<AssociationView>('/api/compare/sessions/association', { left: left.key, right: right.key }).then(
      data => { if (current) setAssociation({ key: pairKey, data, error: null, loading: false }); },
      (reason: unknown) => { if (current) setAssociation({ key: pairKey, data: null, error: reason instanceof Error ? reason : new Error(String(reason)), loading: false }); },
    );
    return () => { current = false; };
  }, [pairKey, left?.key, right?.key]);
  useEffect(() => {
    const suggested = currentAssociation?.data?.suggestedVariables ?? [];
    setVariables(Object.fromEntries(suggested.map(name => [name, false])));
  }, [currentAssociation?.data]);

  // A statement about one pair never carries over to another pair or order.
  const choiceKey = `${left?.key ?? ''}|${right?.key ?? ''}`;
  // Reset while rendering the new pair, so a statement made right after a swap is never cleared late.
  const [choicesFor, setChoicesFor] = useState(choiceKey);
  if (choicesFor !== choiceKey) {
    setChoicesFor(choiceKey);
    setDeclared(false);
    setTaskName('');
    setVariables({});
    setError(null);
  }

  async function compare() {
    if (!left || !right) return;
    if (declared && !taskName.trim()) { setError('Name the task, or untick “I say these are the same task”.'); return; }
    setBusy(true); setError(null);
    try {
      const result = await apiPost<{ ref: string }>('/api/compare/sessions', {
        left: left.key, right: right.key, title: left.title, ...(declared ? { sameTask: taskName.trim() } : {}),
        variables: Object.entries(variables).filter(([, on]) => on).map(([name]) => name),
      });
      rememberPair(result.ref, left, right);
      navigate(`/reports/${encodeURIComponent(result.ref)}`);
      clearTray();
    } catch (reason) { setError(reason instanceof ApiError ? reason.message : String(reason)); setBusy(false); }
  }

  const rows = view.data?.sessions ?? [];
  const first = left ?? right;
  const anchor = filters.all.find(r => r.key === first?.key) ?? first;
  const suggestions = full ? [] : anchor ? suggestPairs(anchor,rows).slice(0,5).map(({ candidate,reason }) =>
    ({ a:left ? anchor : candidate, b:left ? candidate : anchor, reason })) : matchingPairs(rows);
  const selectedHidden = [left, right].some(row => row && !rows.some(result => result.key === row.key));

  return (
    <Page current="compare" title="Choose two sessions">
      <PageTitle breadcrumb={[{ label: 'Comparisons', to: '/comparisons' }, { label: 'Compare a task' }, { label: 'Use existing sessions' }]} title="Choose two sessions"
        actions={<Link className="btn btn-link" to="/compare/sessions/native">Choose recent sessions by profile</Link>} />
      {info?.mode === 'demo' ? <SimulatedNote /> : null}
      {view.error ? <LoadError error={view.error} onRetry={view.reload} /> : null}
      <div className="sx-builder" data-full={full}>
      <section className="panel p-0 overflow-hidden" aria-labelledby="session-list">
        <SessionFilters filters={filters} />
        <div className="panel-head flex flex-wrap justify-between gap-2" style={{ borderRadius: 0 }}>
          <h2 id="session-list" className="text-ui font-semibold">{view.data ? `${rows.length} ${rows.length === 1 ? 'session' : 'sessions'}${view.data.truncated ? ' (more are available; narrow the search)' : ''}` : 'Sessions'}</h2>
          <span id="limit-reason" className="text-ui" role="status">{full
            ? 'Two sessions are in the comparison. Remove one to add another.' : `${[left, right].filter(Boolean).length} of 2 chosen`}</span>
        </div>
        {view.loading && !view.data ? <div className="p-4"><Loading label="Reading sessions…" /></div> : null}
        {view.data && rows.length === 0 ? (
          filtered ? (
            <div className="p-4 flex flex-col gap-2 items-start"><p>No sessions match your search and filters.</p><Button onClick={filters.clearFilters}>Clear filters</Button></div>
          ) : (
            <div className="p-4 flex flex-col gap-2 items-start">
              <h3 className="text-body font-semibold">No sessions found yet</h3>
              <p className="muted">Work in Codex CLI or Desktop as usual with two profiles, then come back.{info?.features.runs ? ' Or run the same task in both here.' : ''}</p>
              {info?.features.runs ? <Link className="btn" to="/runs/new">Run a new task</Link> : null}
            </div>
          )
        ) : null}
        <ul className="list-none p-0">
          {rows.map(row => {
            const side = traySide(tray, row.key);
            const disabled = busy || (full && !side);
            return (
              <li key={row.key}>
                <label className="row-select flex-wrap" data-selected={Boolean(side)} data-disabled={disabled}>
                  <input type="checkbox" className="mt-1" checked={Boolean(side)} disabled={disabled} onChange={() => toggleTray(row)}
                    aria-label={`${row.title}, ${row.profile}, ${row.clientText}, ${row.project}, ${row.recordedAt}, ${row.historyText}${side ? `, ${side === 'a' ? 'left' : 'right'} side` : ''}`}
                    aria-describedby={full && !side ? 'limit-reason' : undefined} />
                  <VendorIcon row={row}/>
                  <span className="flex flex-col gap-1 flex-[1_1_12.5rem] min-w-0">
                    <span className="font-medium wrap-anywhere"><Mark text={row.title} query={filters.query}/></span>
                    <span className="hint">
                      {side ? <SideText side={side}>{row.profile}</SideText> : <span className="font-medium" style={{ color: 'var(--color-text)' }}>{row.profile}</span>}
                      {` · ${row.clientText} · S${filters.all.indexOf(row)+1} · ${timeOf(row)}`}
                      <br/>{row.project} · {row.historyText}{row.turns && ' · '+row.turns}
                    </span>
                  </span>
                  {side && <SideText side={side}>{side === 'a' ? 'Left' : 'Right'}</SideText>}
                </label>
              </li>
            );
          })}
        </ul>
      </section>

      <section className="panel flex flex-col gap-4" aria-labelledby="your-comparison">
        <h2 id="your-comparison" className="text-body font-semibold">Your comparison</h2>
        <div>
          {(['a', 'b'] as const).map(side => {
            const row = side === 'a' ? left : right;
            const label = side === 'a' ? 'Left' : 'Right';
            return (
              <div key={side} className="sx-line sx-pair">
                <span className={'chip chip-'+side+' side-'+side}>{side.toUpperCase()}</span>
                {row ? <>
                  <span className="text-ui wrap-anywhere grow"><b>{row.title}</b><br/>
                    <SideText side={side}>{row.profile}</SideText> · {vendors[vendorOf(row)]}
                    <span className="meta block">{row.project} · {timeOf(row)}</span></span>
                  <Button size="icon" variant="ghost-link" disabled={busy}
                    onClick={() => { toggleTray(row); filters.searchRef.current?.focus(); }}
                    aria-label={`Remove from ${label} · ${row.title} (${row.profile})`}><X/></Button>
                </> : <span className="text-ui">Choose a session for {label}</span>}
              </div>
            );
          })}
        </div>
        {selectedHidden ? <p className="hint">Selections outside the current results stay in the comparison.</p> : null}

        {full ? (
          <div className="flex flex-col gap-3">
            <h3 className="text-body font-semibold">Same task?</h3>
            {currentAssociation?.loading ? <p className="hint" role="status">Checking what was recorded…</p> : null}
            {currentAssociation?.error ? <ErrorPanel title="Couldn’t check the task records">{currentAssociation.error.message}</ErrorPanel> : null}
            {currentAssociation?.data ? <AssociationBox view={currentAssociation.data} /> : null}
            <label className="flex gap-3 items-start text-ui">
              <input type="checkbox" checked={declared} onChange={event => setDeclared(event.target.checked)} />
              <span>I say these are the same task</span>
            </label>
            {declared ? (
              <div className="pl-8 flex flex-col gap-1">
                <label htmlFor={taskId} className="field-label">Task name</label>
                <input id={taskId} className="input max-w-[480px]" value={taskName} onChange={event => setTaskName(event.target.value)} />
                <p className="hint">Saved as your statement, not as proof the inputs matched.</p>
              </div>
            ) : null}
            {Object.keys(variables).length ? (
              <Disclosure label="Optional: mark what you meant to vary" expandedLabel="Hide what you meant to vary">
                <fieldset className="flex flex-col gap-2">
                  <legend className="text-ui font-medium">What did you mean to vary?</legend>
                  <p className="hint">Suggested from what was recorded differently. Marked in the report; findings are still shown.</p>
                  <div className="flex flex-wrap gap-2">
                    {Object.entries(variables).map(([name, on]) => (
                      <label key={name} className={cn('btn', on && 'badge-selected')} style={on ? { background: 'var(--color-selected)', color: 'var(--color-on-selected)', borderColor: 'var(--color-action-border)' } : undefined}>
                        <input type="checkbox" checked={on} onChange={() => setVariables(value => ({ ...value, [name]: !on }))} />{name}
                      </label>
                    ))}
                  </div>
                </fieldset>
              </Disclosure>
            ) : null}
          </div>
        ) : <p className="hint">Tick two sessions in the list. They can be from different profiles or clients, or the same profile.</p>}
        {error ? <ErrorPanel title="Not compared yet">{error}</ErrorPanel> : null}
        <div className="flex flex-wrap items-center gap-3">
          <Button size="icon" variant="ghost-link" title="Swap sides" aria-label="Swap sides" disabled={!full || busy} onClick={swapTray}><ArrowLeftRight/></Button>
          <Button className="ml-auto" variant="primary" disabled={!full} busy={busy} busyLabel="Comparing sessions…" onClick={() => void compare()}
            aria-describedby={!full ? 'compare-reason' : undefined}>Compare sessions</Button>
          <span id="compare-reason" className={full ? "hint w-full" : "sr-only"}>{full ? 'Reads recorded history only. Nothing is started or resumed.' : 'Choose two sessions first.'}</span>
        </div>
        {full && <Button variant="ghost-link" disabled={busy} onClick={clearTray}>Clear pair</Button>}
        {!!suggestions.length && <>
          <h3 className="font-semibold">{first ? 'Related sessions' : 'Matching prompts'}</h3>
          {suggestions.map(({ a,b,reason }) => <button key={a.key+'|'+b.key} className="sx-option"
            onClick={() => setTrayPair(a,b)}>
            <VendorIcon row={left ? b : a}/><span>{vendors[vendorOf(a)]} · {a.profile} → {vendors[vendorOf(b)]} · {b.profile}
              <small>{reason} · {left ? b.title : a.title}<br/>{timeOf(a)} → {timeOf(b)}</small></span>
          </button>)}
        </>}
      </section>
      </div>
    </Page>
  );
}

function AssociationBox({ view }: { view: AssociationView }) {
  const style = view.basis === 'recorded' ? { background: 'var(--color-surface-raised)', border: '1px solid var(--color-divider)' }
    : view.basis === 'unknown' ? { border: '1px dashed var(--color-control-border)' } : undefined;
  if (view.basis === 'recorded-later-differ') return <InfoNotice title={view.title}>{view.text}</InfoNotice>;
  return (
    <div className="rounded-control px-3 py-2.5 flex flex-col gap-1" style={style}>
      <span className="flex flex-wrap items-center gap-2"><TagPill>{view.basis === 'recorded' ? 'Recorded' : 'Unknown'}</TagPill><strong className="font-semibold">{view.title}</strong></span>
      <span className="text-ui">{view.text}</span>
    </div>
  );
}

function matchingPairs(rows: SessionRow[]) {
  const groups = new Map<string,SessionRow>();
  const pairs = [];
  for (const row of rows) {
    if (!row.promptGroup) continue;
    const a = groups.get(row.promptGroup);
    if (a) pairs.push({ a, b:row, reason:'Same recorded prompt' });
    else groups.set(row.promptGroup,row);
    if (pairs.length === 5) break;
  }
  return pairs;
}
