import { useId, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { apiGet, apiPost } from '@/api/client';
import type { ProfilesView, SessionInspection, Side } from '@/api/types';
import { Disclosure } from '@/components/controls';
import { LoadError, Loading, Page, PageTitle } from '@/components/layout';
import { ErrorPanel, InfoNotice } from '@/components/notices';
import { SideText } from '@/components/profile';
import { SessionSearch } from '@/components/session-filters';
import { Button } from '@/components/ui/button';
import { useResource } from '@/lib/useResource';
import { InspectSessionButton } from '@/components/inspect-session-button';

type Client = 'codex' | 'claude-code' | 'copilot';
type Profile = { name: string; client: Client };
type Selection = { client: Client; token: string };
type SessionList = {
  client: Client; profileId: string; rootMode: 'implicit' | 'explicit'; surface?: string; executionLocation: string;
  sessions: { token: string | null; id?: string; sessionId?: string; title: string | null; cwd?: string; workspace?: string; modifiedAt: number | string; surface?: string }[];
};

const labels = { codex: 'Codex', 'claude-code': 'Claude Code', copilot: 'Copilot CLI' };
const key = ({ name, client }: Profile) => `${client}:${name}`;

export function NativeSessions({ inspect = false }: { inspect?: boolean }) {
  const [params] = useSearchParams();
  const compareWith = inspect ? params.get('compareWith') ?? undefined : undefined;
  const base = useResource(() => compareWith ? apiGet<SessionInspection>(`/api/sessions/inspect/${encodeURIComponent(compareWith)}`) : Promise.resolve(null), compareWith ?? 'no-inspection');
  const profiles = useResource(() => apiGet<ProfilesView>('/api/profiles'), 'native-session-profiles');
  const navigate = useNavigate();
  const [selection, setSelection] = useState<{ a?: Selection; b?: Selection }>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const options: Profile[] = (['codex', 'claude-code', 'copilot'] as const).flatMap(client => {
    const names = new Set(profiles.data?.copySources?.[client]);
    for (const profile of profiles.data?.profiles ?? []) if ((profile.client ?? 'codex') === client) names.add(profile.name);
    return [...names].map(name => ({ name, client }));
  });

  async function compare() {
    if (!selection.a || !selection.b || busy) return;
    setBusy(true); setError('');
    try {
      const result = await apiPost<{ ref: string }>('/api/compare/sessions/import', { left: selection.a, right: selection.b });
      navigate(`/reports/${encodeURIComponent(result.ref)}`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally { setBusy(false); }
  }

  return <Page current={inspect ? 'sessions' : 'compare'} title={inspect ? 'Choose a session' : 'Choose native sessions'}>
    <PageTitle breadcrumb={inspect ? [{ label: 'Sessions', to: '/sessions' }, { label: 'Choose by profile' }] : [{ label: 'Comparisons', to: '/comparisons' }, { label: 'Use existing sessions', to: '/compare/sessions' }, { label: 'Choose by profile' }]}
      title={inspect ? 'Choose a session' : 'Choose native sessions'} subtitle="List recent sessions from the profile you select. History inspection does not resume a session or submit a model task." />
    {compareWith && base.data ? <InfoNotice title="Left session is retained">
      <p>{base.data.profile} · {base.data.title} · {base.data.mode}</p>
      <p>Choose the right session below. The left evidence stays exactly as inspected; matching titles do not establish the same task.</p>
    </InfoNotice> : null}
    {base.error ? <LoadError error={base.error} onRetry={base.reload} /> : null}
    {compareWith && base.loading && !base.data ? <Loading label="Reading retained left session…" /> : null}
    <Disclosure label="History available by client" expandedLabel="Hide history available by client">
      <ul className="list-disc pl-5 flex flex-col gap-1 text-ui">
        <li>Codex lists bounded native history.</li>
        <li>Claude Code and Copilot retain public conversation text with partial evidence. Tools, usage and original settings may be unavailable.</li>
        <li>Copilot lists sessions through its native CLI using the existing sign-in. A managed profile uses its first saved project or its private workspace.</li>
      </ul>
    </Disclosure>
    {profiles.error ? <LoadError error={profiles.error} onRetry={profiles.reload} /> : null}
    {profiles.loading && !profiles.data ? <Loading label="Reading profiles…" /> : null}
    {profiles.data && !options.length ? <p>No native profiles are available. <Link to="/profiles">Open Profiles</Link></p> : null}
    {options.length ? <div className="grid gap-4" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(350px, 100%), 1fr))' }}>
      {(inspect ? ['a'] as const : ['a', 'b'] as const).map(side => <SessionSide key={side} side={side} options={options} busy={busy} inspect={inspect}
        compareWith={compareWith} comparisonUnavailable={Boolean(compareWith && !base.data)}
        initialProfileKey={params.get('profile') ? `${params.get('client') ?? 'codex'}:${params.get('profile')}` : ''}
        selection={selection[side]} onChange={value => { setError(''); setSelection(current => ({ ...current, [side]: value })); }} />)}
    </div> : null}
    {error ? <ErrorPanel title="Couldn’t compare sessions">{error}</ErrorPanel> : null}
    {!inspect ? <div className="flex items-center gap-4 flex-wrap">
      <Button variant="primary" disabled={!selection.a || !selection.b} busy={busy} busyLabel="Reading selected sessions…" onClick={() => void compare()}>Compare selected sessions</Button>
      <p className="hint" role="status">{[selection.a, selection.b].filter(Boolean).length} of 2 chosen</p>
    </div> : null}
  </Page>;
}

function SessionSide({ side, options, selection, busy, onChange, inspect, initialProfileKey, compareWith, comparisonUnavailable }: {
  side: Side; options: Profile[]; selection?: Selection; busy: boolean; onChange: (value?: Selection) => void; inspect: boolean; initialProfileKey: string;
  compareWith?: string; comparisonUnavailable: boolean;
}) {
  const id = useId();
  const [profileKey, setProfileKey] = useState(initialProfileKey);
  const [list, setList] = useState<SessionList>();
  const [search, setSearch] = useState('');
  const [reading, setReading] = useState(false);
  const [error, setError] = useState('');
  const generation = useRef(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const profile = options.find(item => key(item) === profileKey);
  const label = side === 'a' ? 'Left' : 'Right';
  const query = search.trim().toLowerCase();
  const rows = list?.sessions.filter(row => `${row.title || 'Untitled session'} ${row.cwd ?? row.workspace ?? ''}`.toLowerCase().includes(query)) ?? [];
  const selected = list?.sessions.find(row => row.token && row.token === selection?.token);
  const RowText = inspect ? 'div' : 'label';

  async function load() {
    if (!profile || reading) return;
    const owner = ++generation.current;
    setReading(true); setError(''); setList(undefined); setSearch(''); onChange();
    try {
      const result = await apiGet<SessionList>(`/api/sessions/${profile.client}`, { profile: profile.name, limit: '30' });
      if (generation.current === owner) setList(result);
    } catch (reason) {
      if (generation.current === owner) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (generation.current === owner) setReading(false);
    }
  }

  return <section className="panel min-w-0 flex flex-col gap-3" aria-labelledby={`${id}-title`}>
    <h2 id={`${id}-title`} className="text-heading">{inspect ? 'Recorded sessions' : <SideText side={side}>{label} session</SideText>}</h2>
    <div>
      <label className="field-label" htmlFor={id}>{inspect ? 'Profile' : `${label} profile`}</label>
      <select id={id} className="input" value={profileKey} disabled={busy} onChange={event => {
        generation.current++;
        setProfileKey(event.target.value); setList(undefined); setSearch(''); setError(''); setReading(false); onChange();
      }}>
        <option value="">Choose a profile</option>
        {options.map(item => <option key={key(item)} value={key(item)}>{item.name} · {labels[item.client]} · {item.name === 'Default' ? 'stock root' : 'managed root'}</option>)}
      </select>
    </div>
    <div className="flex flex-wrap items-center gap-2">
      <Button disabled={!profile || busy} busy={reading} busyLabel="Listing…" onClick={() => void load()}>List recent sessions</Button>
      {!profile ? <span className="hint">Choose a profile to list its sessions.</span> : null}
    </div>
    {error ? <ErrorPanel title="Couldn’t list sessions">{error}</ErrorPanel> : null}
    {list ? <fieldset className="flex flex-col gap-3 min-w-0">
      <legend className="field-label">{profile?.name} · {labels[list.client]} · {list.surface ? list.surface.toUpperCase() + ' · ' : ''}{list.rootMode === 'implicit' ? 'stock root' : 'managed root'} · {list.executionLocation ?? 'local'}</legend>
      {list.sessions.length ? <>
        <SessionSearch query={search} onChange={setSearch} searchRef={searchRef} scope={inspect ? undefined : `the ${label.toLowerCase()} list`} />
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <p className="hint" role="status">{query ? `${rows.length} of ${list.sessions.length} recent sessions match`
            : `${list.sessions.length} recent ${list.sessions.length === 1 ? 'session' : 'sessions'}`}</p>
          {selected ? <Button variant="ghost-link" disabled={busy} aria-label={`Clear selection on the ${label.toLowerCase()}`}
            onClick={() => { onChange(); searchRef.current?.focus(); }}>Clear selection</Button> : null}
        </div>
        {selected && !rows.includes(selected) ? <p className="hint wrap-anywhere">
          {selected.title || 'Untitled session'} stays selected outside the search results.
        </p> : null}
        {!rows.length ? <div className="flex flex-col items-start gap-2">
          <p>No sessions match your search.</p>
          <Button onClick={() => { setSearch(''); searchRef.current?.focus(); }}>Clear search</Button>
        </div> : null}
      </> : <div className="flex flex-col gap-1">
        <p className="text-ui">No recent sessions found for {profile?.name}.</p>
        <p className="hint">{list.client === 'codex' ? <>Try another profile or <Link to="/sessions">search the Sessions library</Link>.</>
          : <>Try another profile or <Link to="/reports/open">open Saved reports</Link> to import a stored conversation.</>}</p>
      </div>}
      {rows.map((row, index) => <div key={row.token ?? row.id ?? row.sessionId ?? index} className="flex flex-wrap items-start gap-2 py-2 border-b border-border">
        <RowText className="flex items-start gap-2 min-w-0">
        {!inspect ? <input type="radio" name={id} disabled={busy || !row.token} checked={!!row.token && selection?.token === row.token}
          onChange={() => { if (row.token) onChange({ client: list.client, token: row.token }); }} /> : null}
        <span className="min-w-0 wrap-anywhere">
          <span className="text-ui font-medium block">{row.title || 'Untitled session'}</span>
          <span className="hint block">{row.cwd ?? row.workspace ?? 'Folder unknown'}</span>
          <span className="hint block">{row.surface ? row.surface.toUpperCase() + ' · ' : ''}{new Date(row.modifiedAt).toLocaleString()}{row.token ? '' : ' · Unavailable for import'}</span>
        </span>
        </RowText>
        {inspect && row.token ? <InspectSessionButton selection={{ client: list.client, token: row.token }} compareWith={compareWith} disabled={comparisonUnavailable}
          label={`${compareWith ? 'Compare with' : 'Inspect'} ${row.title || 'Untitled session'}`} /> : null}
      </div>)}
    </fieldset> : null}
  </section>;
}
