import { useEffect, useRef, useState } from 'react';
import { Bookmark, CalendarDays, ChevronDown, CircleHelp, Columns2, Command, Folders, Library, List, ListFilter, Orbit, Scan, Search, SlidersHorizontal, Users, X } from 'lucide-react';
import { Link, useNavigate } from 'react-router';
import { apiGet, apiPost } from '@/api/client';
import type { ClientActionResult, SessionRow } from '@/api/types';
import { InspectSessionButton } from '@/components/inspect-session-button';
import { useSessionFilters } from '@/components/session-filters';
import { Loading, LoadError, Page, PageTitle, useInfo } from '@/components/layout';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { SessionOrbit, orbitGroups } from '@/components/session-orbit';
import { Calendar, inDates, Pulse, type Dates } from '@/components/session-pulse';
import { BookmarkButton, CompareButton, Mark, NoteEditor, RelatedSessions, SessionDetails, SessionReader, VendorIcon } from '@/components/session-reader';
import { Commands, FilterOptions, Guide, ProfilePicker, ProjectPicker, SavedLibrary, SearchTools, toolNames, type Tool } from '@/components/session-tools';
import { dayOf, timeOf, vendorOf, vendors } from '@/lib/session-search';
import { useOrbitLibrary } from '@/lib/orbit-library';
import { trayFull, traySide, useTray } from '@/lib/tray';
import '@/styles/sessions.css';

export function BrowseSessions() {
  const info = useInfo(), navigate = useNavigate();
  const tray = useTray(), library = useOrbitLibrary();
  const filters = useSessionFilters();
  const { view, all, query, setQuery, searchRef } = filters;
  const [message,setMessage] = useState('');
  const [tool,setTool] = useState<Tool>();
  const [list,setList] = useState(false);
  const [focus,setFocus] = useState(false);
  const [perspective,setPerspective] = useState('Projects');
  const [group,setGroup] = useState('');
  const [starred,setStarred] = useState(false);
  const [dates,setDates] = useState<Dates>(['','']);
  const [chosen,setChosen] = useState('');
  const [limit,setLimit] = useState(60);
  const [sort,setSort] = useState('Newest');
  const [failed,setFailed] = useState('');
  const grid = useRef<HTMLDivElement>(null);
  const close = () => setTool(undefined);
  const [motion] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)'));
  const [systemReduced,setSystemReduced] = useState(motion.matches);
  useEffect(() => {
    const changed = () => setSystemReduced(motion.matches);
    motion.addEventListener('change',changed);
    return () => motion.removeEventListener('change',changed);
  },[motion]);
  const reduced = library.reducedMotion || systemReduced;
  const label = orbitGroups(all,perspective);
  const period = (view.data?.sessions ?? []).filter(r => (!group || group === label(r)) && (!starred || library.bookmarks.includes(r.key)));
  const rows = period.filter(row => inDates(row,dates));
  if (sort === 'Oldest') rows.reverse();
  if (sort === 'Longest') rows.sort((a,b) => (b.durationMs ?? -1) - (a.durationMs ?? -1));
  if (sort === 'Most turns') rows.sort((a,b) => (b.turnCount ?? -1) - (a.turnCount ?? -1));
  const selected = rows.find(row => row.key === chosen) ?? rows[0];
  const index = selected ? rows.indexOf(selected) : -1;
  const filtered = !!(filters.filtered || dates[0] || dates[1] || group || starred);
  const previewKey = selected && !selected.eventCount && !filters.details.has(selected.key) && vendorOf(selected) === 'codex' ? selected.key : '';

  useEffect(() => {
    if (!previewKey || filters.reading) return;
    let active = true;
    const timer = window.setTimeout(async () => {
      try {
        const row = await apiGet<SessionRow>('/api/sessions/preview', { key:previewKey });
        if (active && row.key === previewKey) filters.remember(row);
      } catch { if (active) setFailed(previewKey); }
    },160);
    return () => { active = false; window.clearTimeout(timer); };
  },[previewKey,!!filters.reading]);

  function clear() {
    setGroup(''); setStarred(false); setDates(['','']); filters.clearFilters();
  }
  function select(key: string) {
    setChosen(key);
    if ((grid.current?.clientWidth ?? 0) < 910 || grid.current?.querySelector('.session-orbit[data-expanded="true"]')) setTool('reader');
  }
  function reveal(key: string) {
    clear(); close(); select(key);
  }
  function apply(value: string) {
    close(); setQuery(value);
    window.requestAnimationFrame(() => searchRef.current?.focus());
  }
  useEffect(() => {
    function keyboard(e: KeyboardEvent) {
      if (e.defaultPrevented || document.querySelector('[role=dialog]')) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setTool('commands'); return; }
      if (e.target instanceof HTMLElement && e.target.closest('input,select,textarea,[contenteditable=true]')) return;
      if (e.altKey || e.metaKey || e.ctrlKey) return;
      if (e.key === '/') { e.preventDefault(); searchRef.current?.focus(); }
      if (e.key === '?') setTool('help');
      if (e.key === 'Escape') setFocus(false);
      if (e.key === 'j' || e.key === 'k') {
        const next = rows[index + (e.key === 'j' ? 1 : -1)];
        if (next) select(next.key);
      }
    }
    window.addEventListener('keydown',keyboard);
    return () => window.removeEventListener('keydown',keyboard);
  });

  async function resume(row: SessionRow) {
    try {
      const result = await apiPost<ClientActionResult>('/api/profiles/'+encodeURIComponent(row.profile)+'/clients',
        { action:row.client === 'desktop' ? 'focus-desktop' : 'resume', session:row.key });
      setMessage(result.message);
    } catch (reason) { setMessage((reason as Error).message); }
  }
  const reader = selected && <SessionReader row={selected} all={all} rows={rows} select={select} open={setTool} query={query}
    loading={!!previewKey && failed !== previewKey} error={failed && failed === previewKey ? 'Preview unavailable. Inspect to check the session.' : ''}/>;
  const profileCount = new Set(all.map(r => vendorOf(r)+':'+r.profile)).size;
  const tools = <div className="sx-line sx-tools">
    <button className="sx-icon" title="Commands" aria-label="Commands" onClick={() => setTool('commands')}><Command/>K</button>
    <button className="sx-icon" title="Your library" aria-label="Your library" onClick={() => setTool('saved')}><Library/></button>
    <button className="sx-icon" title="Focus mode" aria-label="Focus mode" aria-pressed={focus} onClick={() => setFocus(!focus)}><Scan/></button>
    <button className="sx-icon" title="How to read Sessions" aria-label="How to read Sessions" onClick={() => setTool('help')}><CircleHelp/></button>
  </div>;
  const history = <section className="sx-history">
    <div className="sx-line"><h2 className="mr-auto font-semibold">Session history</h2>
      <select aria-label="Sort sessions" value={sort} onChange={e => setSort(e.target.value)} className="input w-auto">
        {['Newest','Oldest','Longest','Most turns'].map(option => <option key={option}>{option}</option>)}</select></div>
    {view.data?.truncated && <p className="hint">More sessions are available. Narrow your search to find older work.</p>}
    {rows.length ? <ul aria-label="Sessions">{rows.slice(0,limit).map((row,i) => {
      const day = dayOf(row), prev = rows[i-1];
      const showDay = (sort === 'Newest' || sort === 'Oldest') && (!prev || dayOf(prev) !== day);
      return <li key={row.key}>
        {showDay && <h3>{day ? new Date(row.timestamp!).toLocaleDateString(undefined,{ weekday:'long', month:'long',day:'numeric',year:'numeric' }) : 'Date unknown'}</h3>}
        <div className="sx-history-row" data-current={selected?.key === row.key} data-side={traySide(tray,row.key) ?? undefined}>
          <button className="sx-record" onClick={() => select(row.key)} aria-pressed={selected?.key === row.key}>
            <VendorIcon row={row}/><span><strong><Mark text={row.title} query={query}/></strong>
            <small>{row.profile} · {vendorOf(row)==='codex' ? row.clientText : vendors[vendorOf(row)]} · S{all.indexOf(row)+1}</small>
            <small>{row.project} · {timeOf(row)}{row.turns && ' · '+row.turns} · {row.historyText}</small></span></button>
          <div className="sx-line sx-actions"><BookmarkButton row={row}/>
            <InspectSessionButton selection={{key:row.key}} label="Inspect" ariaLabel={'Inspect '+row.title}/>
            <CompareButton row={row}/>
            {row.startedHere ? <Link className="btn" to={row.startedHere.reportHref}>Open its report</Link>
              : info?.features.clientControls && vendorOf(row) === 'codex' ? <Button onClick={() => void resume(row)}>{row.client === 'desktop' ? 'Show in Codex Desktop' : 'Resume in Codex…'}</Button> : null}
          </div>
        </div>
      </li>;
    })}</ul> : <div className="panel grid gap-3 justify-items-start">
      {filtered ? <><p>No sessions match your search and filters.</p><Button onClick={clear}>Clear filters</Button></> :
        <><h3>No sessions found yet</h3><Button onClick={() => setTool('profiles')}>Browse profiles</Button>
          {info?.features.runs && <Link className="btn" to="/runs/new">Run a new task</Link>}</>}
    </div>}
    {rows.length > limit && <Button onClick={() => setLimit(limit+60)}>Show more sessions ({rows.length-limit} remaining)</Button>}
    <Link className="text-ui" to="/sessions/native">Choose a session by profile</Link>
    <p className="hint">Resume reopens a session in its own profile and client. Browsing and comparing never resume or start a task.</p>
  </section>;
  return <Page current="sessions" title="Sessions" toolbarActions={tools}>
    <div className="sx-workspace" data-focus={focus}>
      <PageTitle title={<>Sessions <span className="sx-count" aria-hidden="true">{rows.length}</span></>}
        actions={<><button className="sx-line sx-profiles" aria-label="Browse profiles" title="Browse profiles" onClick={() => setTool('profiles')}><Users size={16}/>{profileCount} <span>profiles</span></button>
          <Link className="btn btn-primary" to="/compare/sessions"><Columns2 size={16}/> Compare{trayFull(tray) ? ' (2)' : tray.left || tray.right ? ' (1)' : ''}</Link></>}/>
      {info?.mode === 'demo' && <p className="hint" data-simulated="true">Demo data · Synthetic sessions only</p>}
      {message && <div role="status" className="notice">{message}</div>}
      <div className="sx-toolbar">
        <div className="sx-search"><Search size={16}/><input ref={searchRef} type="search" value={query} aria-label="Search title or project"
          onBlur={() => library.rememberSearch(query)} onKeyDown={e => { if (e.key === 'Enter') { library.rememberSearch(query); e.currentTarget.blur(); } }}
          placeholder="Search sessions, excerpts or projects…" onChange={e => setQuery(e.target.value)}/>
          <button className="sx-icon" aria-label="Search tools" onClick={() => setTool('search')}><ListFilter/></button></div>
        <Button onClick={() => setTool('projects')}><Folders/>Projects<ChevronDown/></Button>
        <Button onClick={() => setTool('dates')}><CalendarDays/>Dates<ChevronDown/></Button>
        <Button onClick={() => setTool('filters')}><SlidersHorizontal/>Filters<ChevronDown/></Button>
        <Button size="icon" aria-label="Only bookmarks" aria-pressed={starred} onClick={() => setStarred(!starred)}><Bookmark/></Button>
        <div className="sx-switch">{[false,true].map(value => <button key={String(value)} aria-pressed={list === value} onClick={() => setList(value)}>
          {value ? <><List/> List</> : <><Orbit/> Orbit</>}</button>)}</div>
      </div>
      <span className="sr-only" role="status">{rows.length} sessions</span>
      {(filtered || filters.reading || trayFull(tray)) && <div className="sx-line sx-filters">
        {filters.reading && <Button onClick={filters.stop}>{filters.reading} · Stop</Button>}
        {[group,filters.vendor && vendors[filters.vendor],filters.profile,filters.surface,starred && 'Bookmarks', dates.filter(Boolean).join(' – ')].filter(Boolean).map((tag,i) => <span key={i}>{tag}</span>)}
        {filtered && <button className="sx-line" onClick={clear}>Clear all <X size={14}/></button>}
        {trayFull(tray) && <span id="tray-full">Two sessions are in the comparison. Remove one to add another.</span>}
      </div>}
      {view.data?.partial && <details className="hint"><summary>Some history is unavailable</summary>{view.data.partial.text} {view.data.partial.help}</details>}
      {view.error && <LoadError error={view.error} onRetry={view.reload}/>}
      {view.loading && !view.data && <Loading label="Reading sessions…"/>}
      {view.data && <div ref={grid} className="sx-grid" data-empty={!selected}>
        <div className="sx-column">
          {!list && all.length > 0 && <div className="sx-sky">
            <SessionOrbit rows={all} visible={rows} selected={selected?.key ?? ''} onSelect={select} bookmarks={library.bookmarks}
              left={tray.left?.key} right={tray.right?.key} group={group} onGroup={setGroup} perspective={perspective}
              onPerspective={value => { setGroup(''); setPerspective(value); }} reducedMotion={reduced}/>
            <Pulse rows={period} dates={dates} onDates={setDates} onCalendar={() => setTool('dates')} vendor={filters.vendor} onVendor={v => { filters.setVendor(v); filters.setSurface(''); }} reducedMotion={reduced}/>
          </div>}
          {selected && <button className="sx-option sx-mini" onClick={() => setTool('reader')}><VendorIcon row={selected}/><span>{selected.title}<small>{selected.profile} · {timeOf(selected)}</small></span></button>}
          {history}
        </div>
        {selected && <aside className="sx-dock">{reader}</aside>}
      </div>}
    </div>
    <Dialog open={!!tool} onOpenChange={v => { if (!v) close(); }}>
      {tool && <DialogContent title={toolNames[tool]} className="sx-dialog" onOpenAutoFocus={e => {
        const input = (e.currentTarget as HTMLElement).querySelector('input[type=search],textarea,input[aria-label="Type a command"]');
        if (input instanceof HTMLElement) { e.preventDefault(); input.focus(); }
      }}>
        {tool === 'reader' && reader}
        {tool === 'details' && selected && <SessionDetails row={selected}/>}
        {tool === 'note' && selected && <NoteEditor key={selected.key} row={selected} close={close}/>}
        {tool === 'related' && selected && <RelatedSessions row={selected} all={all}/>}
        {tool === 'help' && <Guide/>}
        {tool === 'saved' && <SavedLibrary rows={all} select={reveal} apply={apply}/>}
        {tool === 'profiles' && <ProfilePicker filters={filters} close={close}/>}
        {tool === 'search' && <SearchTools filters={filters} apply={apply}/>}
        {tool === 'filters' && <FilterOptions filters={filters} close={close}/>}
        {tool === 'dates' && <Calendar rows={period} dates={dates} onDates={dates => { setDates(dates); close(); }} select={reveal}/>}
        {tool === 'projects' && <ProjectPicker rows={all} choose={project => { setPerspective('Projects'); setGroup(project); close(); }}/>}
        {tool === 'commands' && <Commands actions={{
          'Search sessions': () => apply(query), 'Choose two sessions': () => navigate('/compare/sessions'),
          ...(selected ? { 'Open selected session details': () => setTool('details') } : {}),
          ...Object.fromEntries(['Projects','Profiles','Vendors','Models','Tasks'].map(field => ['Orbit by '+field, () => {
            setPerspective(field); setGroup(''); setList(false); close();
          }])),
          'Projects': () => setTool('projects'), 'Calendar': () => setTool('dates'), 'Profiles and vendors': () => setTool('profiles'),
          'Your library': () => setTool('saved'), 'Filters': () => setTool('filters'), 'Guide and motion': () => setTool('help'),
          'Toggle focus mode': () => { setFocus(!focus); close(); }, 'Switch Orbit and list': () => { setList(!list); close(); },
          'Clear filters': () => { clear(); close(); },
        }}/>}
      </DialogContent>}
    </Dialog>
  </Page>;
}
