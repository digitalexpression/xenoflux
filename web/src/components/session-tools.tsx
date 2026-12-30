import { useState } from 'react';
import { Link } from 'react-router';
import { ArrowRight, Bookmark, Check, Command, Search, X } from 'lucide-react';
import type { NativeClientId, SessionRow } from '@/api/types';
import { useOrbitLibrary } from '@/lib/orbit-library';
import { timeOf, vendorOf, vendors } from '@/lib/session-search';
import { SessionSources, type SessionFiltersState } from './session-filters';
import { orbitColors } from './orbit-layout';
import { Button } from './ui/button';

export const toolNames = { projects:'Projects', dates:'Session calendar', filters:'Filters', profiles:'Profiles', saved:'Your library', commands:'Find an action',
  help:'How to read Sessions', reader:'Session preview', note:'Session note', related:'Compare with another session', search:'Search tools', details:'Session details' };
export type Tool = keyof typeof toolNames;

export function ProjectPicker({ rows, choose }: { rows: SessionRow[]; choose: (name:string) => void }) {
  const [query,setQuery] = useState('');
  const projects = new Map<string,number>();
  rows.forEach(row => projects.set(row.project,(projects.get(row.project) ?? 0)+1));
  return <>
    <input className="input" type="search" placeholder="Find a project" aria-label="Find a project" value={query} onChange={e => setQuery(e.target.value)}/>
    <div className="sx-projects">{[...projects].filter(([p]) => p.toLowerCase().includes(query.toLowerCase())).map(([project,n],i) =>
      <button key={project} onClick={() => choose(project)}>
        <svg viewBox="0 0 124 78" aria-hidden="true" style={{ color:orbitColors[i%orbitColors.length] }}>
          <path fill="currentColor" d="M6 57V13Q6 6 13 6H44L57 16H110Q118 16 118 24V57Z" opacity=".8"/>
          <rect x="13" y="21" width="98" height="44" rx="5" fill="#e1eaff"/>
          <path fill="currentColor" d="M2 36Q1 28 9 28H115Q123 28 122 36L118 66Q117 73 110 73H14Q7 73 6 66Z"/>
          {Array.from({ length: 10 }, (_,j) => <path key={j} d={'M8 '+(49+j*2)+'q28 '+(i%2 ? 15 : -15)+' 52 0t56 0'} stroke="#ffffff" opacity=".42" fill="none"/>)}
        </svg><b>{project}</b><small>{n} {n === 1 ? 'session' : 'sessions'}</small>
      </button>)}</div>
    <Button onClick={() => choose('')}>All projects</Button>
  </>;
}

export function ProfilePicker({ filters, close }: { filters: SessionFiltersState; close: () => void }) {
  const groups = new Map<string,{ profile:string; vendor:NativeClientId; count:number }>();
  for (const row of filters.all) {
    const vendor = vendorOf(row), key = vendor+':'+row.profile;
    groups.set(key,{ vendor, profile:row.profile, count:(groups.get(key)?.count ?? 0)+1 });
  }
  const max = Math.max(1,...[...groups.values()].map(g => g.count));
  return <>
    <SessionSources filters={filters}/>
    <div className="grid gap-1">
      {[...groups].map(([key,{vendor,profile,count}]) =>
        <button key={key} className="sx-option" onClick={() => { filters.setVendor(vendor); filters.setProfile(profile); filters.setSurface(''); close(); }}>
          <span>{profile} · {vendors[vendor]}</span>
          <i className={'sx-bar sx-'+vendor} style={{width:32*count/max+'%'}}/>{count}</button>)}
    </div>
    <Link className="btn" to="/sessions/native">Choose a session by profile</Link>
  </>;
}

export function FilterOptions({ filters, close }: { filters: SessionFiltersState; close: () => void }) {
  return <>
    <label className="text-ui">Vendor<select className="input" value={filters.vendor} onChange={e => { filters.setVendor(e.target.value as NativeClientId|''); filters.setSurface(''); }}>
      <option value="">All vendors</option>{Object.entries(vendors).map(([v,name]) => <option value={v} key={v}>{name}</option>)}</select></label>
    <label className="text-ui">Profile<select className="input" value={filters.profile} onChange={e => filters.setProfile(e.target.value)}>
      <option value="">All profiles</option>{filters.view.data?.profiles.map(p => <option key={p}>{p}</option>)}</select></label>
    <label className="text-ui">Codex surface<select className="input" value={filters.surface} onChange={e => { filters.setSurface(e.target.value as typeof filters.surface); if (e.target.value) filters.setVendor('codex'); }}>
      <option value="">All</option><option value="cli">CLI</option><option value="desktop">Desktop</option></select></label>
    <SessionSources filters={filters}/>
    <Button variant="primary" onClick={close}>Show results</Button>
  </>;
}

export function SearchTools({ filters, apply }: { filters: SessionFiltersState; apply:(query:string) => void }) {
  const { searches, toggleSearch, recent } = useOrbitLibrary();
  const q = filters.query.trim();
  return <>
    <p className="hint">Combine words and filters. Put phrases in quotes, like profile:"Design team".</p>
    <div className="flex flex-wrap gap-2">{['profile:', 'vendor:', 'model:', 'project:', 'date:', 'turns:>1','coverage:partial', ...['pair','errors','changes','checks','compaction','notes','tools'].map(v => 'has:'+v)]
      .map(t => <Button key={t} onClick={() => apply((q+' '+t).trim())}>{t}</Button>)}</div>
    <p className="hint">Search checks indexed titles and projects, your notes and loaded excerpts. Detailed filters use recorded values only. Read up to 100 more Codex previews from this list to search their excerpts.</p>
    <Button onClick={() => filters.reading ? filters.stop() : void filters.readDetails()}>{filters.reading ? filters.reading+' · Stop' : 'Read more previews'}</Button>
    {filters.notice && <p className="hint" role="status">{filters.notice}</p>}
    <Button disabled={!q} onClick={() => toggleSearch(q)}><Bookmark/>{searches.includes(q) ? 'Remove saved search' : 'Save search in this tab'}</Button>
    {[...new Set([...searches,...recent])].map(s => <button key={s} onClick={() => apply(s)} className="sx-option">
      {searches.includes(s) ? <Bookmark size={16}/> : <Search size={16}/>}<span>{s}</span>{searches.includes(s) ? 'Saved' : 'Recent'}</button>)}
  </>;
}

export function SavedLibrary({ rows, select, apply }: { rows: SessionRow[]; select:(id:string) => void; apply:(s:string) => void }) {
  const { pairs, bookmarks, searches, notes, savePair, toggleSearch, toggleBookmark } = useOrbitLibrary();
  const keys = [...new Set([...bookmarks,...Object.keys(notes)])];
  return <>
    <p className="hint">Saved in this tab. Sessions outside the current list may need to be listed again.</p>
    {!pairs.length && !keys.length && !searches.length && <p>Bookmark a session, save a search or add a note to find it here.</p>}
    {pairs.map(p => <div key={p.href} className="sx-line"><Link className="sx-option grow" to={p.href}>{p.name}</Link>
      <button className="sx-icon" aria-label={'Remove '+p.name} onClick={() => savePair('',p.href)}><X/></button></div>)}
    {searches.map(s => <div key={s} className="sx-line"><button className="sx-option grow" onClick={() => apply(s)}><Search/>{s}</button>
      <button className="sx-icon" aria-label={'Remove '+s} onClick={() => toggleSearch(s)}><X/></button></div>)}
    {keys.map((id,i) => {
      const row = rows.find(r => r.key === id);
      const target = id.startsWith('event:') ? id.slice(6) : id.startsWith('session:') ? '/sessions/'+encodeURIComponent(id.slice(8)) : '';
      return <div key={id} className="sx-line">
        {row ? <button className="sx-option grow" onClick={() => select(id)}><span>{row.title}<small>{row.profile} · {timeOf(row)}</small>{notes[id]}</span></button>
          : /^\/(sessions|reports)\//.test(target) ? <Link className="sx-option grow" to={target}>{notes[id] || 'Saved evidence '+(i+1)}</Link>
          : <p className="hint grow wrap-anywhere">{notes[id] || 'Session outside this list'}</p>}
        {bookmarks.includes(id) && <button className="sx-icon" aria-label="Remove bookmark" onClick={() => toggleBookmark(id)}><X/></button>}
      </div>;
    })}
  </>;
}

export function Commands({ actions }: { actions: Record<string,()=>void> }) {
  const [filter,setFilter] = useState('');
  const matches = Object.keys(actions).filter(name => name.toLowerCase().includes(filter.toLowerCase()));
  return <>
    <label className="sx-line"><Command/><input className="input" placeholder="Type a command" aria-label="Type a command" value={filter}
      onChange={e => setFilter(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && matches[0]) actions[matches[0]]!(); }}/></label>
    {matches.map(name => <button key={name} onClick={actions[name]} className="sx-option">{name}<ArrowRight size={16}/></button>)}
    {!matches.length && <p className="hint">No matching actions.</p>}
  </>;
}

export function Guide() {
  const prefs = useOrbitLibrary();
  return <div className="grid gap-4 text-ui">
    <p><b>Find a session.</b> A planet groups sessions. Choose one to zoom in, then pick a dot to read it. List shows the same results without the map.</p>
    <p><b>Travel through time.</b> Pick a date on the chart or drag across dates. Move the slider to see work up to a day. Missing dates stay out of the chart.</p>
    <p><b>Compare two attempts.</b> Add two sessions in any order, even from the same profile. A link means matching first prompts. Check the report for differences in what came next.</p>
    <p><b>Keyboard</b> · / search · J and K move between sessions · ⌘ or Ctrl K commands · ? guide · Esc close</p>
    <label className="sx-line"><input type="checkbox" checked={prefs.reducedMotion} onChange={e => prefs.setReducedMotion(e.target.checked)}/> Reduce motion in this tab {prefs.reducedMotion && <Check size={16}/>}</label>
  </div>;
}
