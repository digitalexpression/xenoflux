import { useEffect, useId, useMemo, useRef, useState, type Ref } from 'react';
import { apiGet } from '@/api/client';
import type { NativeClientId, SessionRow, SessionsView } from '@/api/types';
import { Search } from 'lucide-react';
import { useResource } from '@/lib/useResource';
import { useOrbitLibrary } from '@/lib/orbit-library';
import { matchSession, searchTerms, vendorOf, vendors } from '@/lib/session-search';
import { Button } from '@/components/ui/button';
type Surface = '' | 'cli' | 'desktop';


type Source = NonNullable<SessionsView['sources']>[number];
// Keep explicitly listed vendor indexes across page navigation only.
let listed = new Map<string, SessionsView>();
const sourceKey = (s: Source) => s.vendor + ':' + s.profile;

export function useSessionFilters() {
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [profile, setProfile] = useState('');
  const [vendor, setVendor] = useState<NativeClientId | ''>('');
  const [surface, setSurface] = useState<Surface>('');
  const [sources, setSources] = useState(listed);
  const [pending, setPending] = useState('');
  const [notice, setNotice] = useState('');
  const [details, setDetails] = useState(new Map<string, SessionRow>());
  const [reading, setReading] = useState('');
  const generation = useRef(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const { notes } = useOrbitLibrary();
  const terms = useMemo(() => searchTerms(query), [query]);
  const plain = terms.filter(t => !t.field).map(t => t.value).join(' ');
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(plain), 230);
    return () => window.clearTimeout(timer);
  }, [plain]);
  useEffect(() => () => { generation.current++; }, []);

  const base = useResource(() => apiGet<SessionsView>('/api/sessions'), 'recent');
  // Other vendors have already been listed explicitly. Never send their
  // profile names into the Codex home resolver.
  const codexOnly = !vendor || vendor === 'codex';
  const indexedProfile = profile && base.data?.profiles.includes(profile) ? profile : '';
  const remote = useResource(() => codexOnly && (debounced || indexedProfile || surface)
    ? apiGet<SessionsView>('/api/sessions', { query: debounced, profile: indexedProfile, client: surface })
    : Promise.resolve(null), JSON.stringify([codexOnly, debounced, indexedProfile, surface]));
  const all = useMemo(() => {
    const merged = new Map<string, SessionRow>();
    for (const list of [base.data, ...sources.values(), remote.data]) {
      for (const row of list?.sessions ?? []) merged.set(row.key, details.get(row.key) ?? row);
    }
    return [...merged.values()].sort((a,b) => (b.timestamp ?? 0) - (a.timestamp ?? 0));
  }, [base.data, sources, remote.data, details]);
  const rows = useMemo(() => {
    const counts = new Map<string, number>();
    for (const { promptGroup: group } of all) if (group) counts.set(group, (counts.get(group) ?? 0) + 1);
    return all.filter(row => (!profile || row.profile === profile) && (!vendor || vendorOf(row) === vendor)
      && (!surface || (vendorOf(row) === 'codex' && row.client === surface))
      && matchSession(row, terms, (counts.get(row.promptGroup ?? '') ?? 0) > 1, notes[row.key]));
  }, [all, vendor, surface, profile, terms, notes]);

  function clearFilters() {
    setQuery(''); setDebounced(''); setProfile(''); setSurface(''); setVendor('');
    searchRef.current?.focus();
  }
  async function list(source: Source) {
    if (pending) return;
    const id = sourceKey(source);
    setPending(id); setNotice('');
    try {
      const result = await apiGet<SessionsView>('/api/sessions', { vendor: source.vendor, profile: source.profile });
      listed = new Map(listed).set(id, result);
      setSources(listed);
      setNotice(result.sessions.length + ' sessions listed for ' + source.profile + '. ' + (result.partial?.text ?? ''));
    } catch (reason) { setNotice((reason as Error).message); }
    finally { setPending(''); }
  }
  function remember(row: SessionRow) {
    setDetails(prior => new Map(prior).set(row.key, row));
  }
  async function readDetails() {
    const owner = ++generation.current;
    const targets = all.filter(row => vendorOf(row) === 'codex' && !row.eventCount && !details.has(row.key)
      && (!profile || row.profile === profile) && (!surface || row.client === surface)).slice(0, 100);
    let failed = 0;
    for (const [i, row] of targets.entries()) {
      if (generation.current !== owner) return;
      setReading('Reading ' + (i + 1) + ' of ' + targets.length);
      try {
        const result = await apiGet<SessionRow>('/api/sessions/preview', { key: row.key });
        if (generation.current === owner && result.key === row.key) remember(result);
      } catch { failed++; }
    }
    if (generation.current === owner) {
      setReading('');
      setNotice((targets.length - failed) + ' more previews loaded. ' + (failed ? failed + ' unavailable.' : ''));
    }
  }
  const data = base.data && { ...base.data, sessions: rows, profiles: [...new Set([...base.data.profiles, ...all.map(row => row.profile)])],
    truncated: (remote.data ?? base.data).truncated || [...sources.values()].some(s => s.truncated) };
  const view = { ...base, data, error: base.error ?? remote.error, reload: remote.error ? remote.reload : base.reload, loading: base.loading || remote.loading };
  return { view, all, query, setQuery, profile, setProfile, vendor, setVendor, surface, setSurface, searchRef, clearFilters,
    filtered: Boolean(query || profile || surface || vendor), pending, notice, list, sources, details, remember, readDetails, reading,
    stop: () => { generation.current++; setReading(''); } };
}
export type SessionFiltersState = ReturnType<typeof useSessionFilters>;

export function SessionSources({ filters }: { filters: SessionFiltersState }) {
  const extra = filters.view.data?.sources?.filter(source => source.vendor !== 'codex') ?? [];
  if (!extra.length) return null;
  return <section className="flex flex-col gap-2">
    <h3 className="text-ui font-semibold">Include recent sessions</h3>
    <p className="hint">List a profile’s local history in this window. This may start its history reader. No task is run or resumed.</p>
    {extra.map(source => {
      const id = sourceKey(source);
      return <div key={id} className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-ui wrap-anywhere">{vendors[source.vendor]} · {source.profile}</span>
        <Button busy={filters.pending === id} disabled={Boolean(filters.pending)} onClick={() => void filters.list(source)}
          aria-label={'List sessions for ' + vendors[source.vendor] + ' · ' + source.profile}>{filters.sources.has(id) ? 'Refresh' : 'List sessions'}</Button>
      </div>;
    })}
    {filters.notice && <p role="status" className="hint">{filters.notice}</p>}
  </section>;
}
export function SessionSearch({ query, onChange, scope, className, searchRef }: {
  query: string; onChange: (value: string) => void; scope?: string; className?: string; searchRef?: Ref<HTMLInputElement>;
}) {
  const id = useId();
  const label = 'Search title or project';
  return <div className={className}>
    <label htmlFor={id} className="field-label">{label}</label>
    <input id={id} ref={searchRef} type="search" className="input" value={query} aria-label={scope ? `${label} in ${scope}` : undefined}
      onChange={event => onChange(event.target.value)} />
  </div>;
}

export function SessionFilters({ filters }: { filters: ReturnType<typeof useSessionFilters> }) {
  const { view, query, setQuery, profile, setProfile, surface, setSurface, searchRef } = filters;
  return <div className="sx-picker-tools">
    <div className="sx-search">
      <Search size={16}/>
      <input ref={searchRef} type="search" value={query} aria-label="Search title or project"
        placeholder="Find a session or profile" onChange={event => setQuery(event.target.value)} />
    </div>
    <details className="text-ui">
      <summary>Profiles, vendors and filters{profile && ' · '+profile}{surface && ' · '+surface}</summary>
      <div className="grid gap-3 py-3">
        <label>Profile
          <select className="input" value={profile} onChange={event => setProfile(event.target.value)}>
            <option value="">All profiles</option>
            {view.data?.profiles.map(name => <option key={name}>{name}</option>)}
          </select>
        </label>
        <label>Codex surface
          <select className="input" value={surface} onChange={event => setSurface(event.target.value as Surface)}>
            <option value="">All</option><option value="cli">CLI</option><option value="desktop">Desktop</option>
          </select>
        </label>
        <SessionSources filters={filters}/>
      </div>
    </details>
    {view.data?.partial && <details className="hint"><summary>Some history is unavailable</summary>
      <p>{view.data.partial.text}</p><p>{view.data.partial.help}</p>
    </details>}
  </div>;
}
