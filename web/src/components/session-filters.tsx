import { useEffect, useId, useRef, useState, type Ref } from 'react';
import { apiGet } from '@/api/client';
import type { SessionsView } from '@/api/types';
import { Disclosure, SegmentedControl } from '@/components/controls';
import { InfoNotice } from '@/components/notices';
import { useResource } from '@/lib/useResource';

type Surface = '' | 'cli' | 'desktop';

export function useSessionFilters() {
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [profile, setProfile] = useState('');
  const [surface, setSurface] = useState<Surface>('');
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(query), 250);
    return () => window.clearTimeout(timer);
  }, [query]);
  const view = useResource(() => apiGet<SessionsView>('/api/sessions', { query: debounced, profile, client: surface }),
    JSON.stringify([debounced, profile, surface]));

  function clearFilters() {
    setQuery('');
    setDebounced('');
    setProfile('');
    setSurface('');
    searchRef.current?.focus();
  }

  return { view, query, setQuery, profile, setProfile, surface, setSurface, searchRef, clearFilters, filtered: Boolean(debounced || profile || surface) };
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
  const profileId = useId();
  const { view, query, setQuery, profile, setProfile, surface, setSurface, searchRef } = filters;
  return <>
    {view.data?.partial ? <InfoNotice title="Partly listed">
      <p>{view.data.partial.text}</p>
      <Disclosure label="How to allow access" expandedLabel="Hide how to allow access"><p>{view.data.partial.help}</p></Disclosure>
    </InfoNotice> : null}
    <div className="flex flex-wrap items-end gap-4">
      <SessionSearch query={query} onChange={setQuery} searchRef={searchRef} className="min-w-0 flex-[1_1_14rem]" />
      <div className="min-w-0 flex-[0_1_11.25rem]">
        <label htmlFor={profileId} className="field-label">Profile</label>
        <select id={profileId} className="input" value={profile} onChange={event => setProfile(event.target.value)}>
          <option value="">All profiles</option>
          {view.data?.profiles.map(name => <option key={name} value={name}>{name}</option>)}
        </select>
      </div>
      <div>
        <span className="field-label">Codex surface</span>
        <SegmentedControl label="Codex surface" value={surface} onChange={setSurface}
          options={[{ value: '', label: 'All' }, { value: 'cli', label: 'CLI' }, { value: 'desktop', label: 'Desktop' }]} />
      </div>
    </div>
  </>;
}
