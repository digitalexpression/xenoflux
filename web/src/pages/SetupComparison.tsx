import { lazy, Suspense, useId, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { ArrowLeftRight, RefreshCw, Users } from 'lucide-react';
import { apiGet } from '@/api/client';
import type { SetupChoice, SetupOptions, SetupComparison as View } from '@/api/types';
import { Loading, LoadError, Page, PageTitle, useInfo } from '@/components/layout';
import { ErrorPanel, SimulatedNote, WarningAlert } from '@/components/notices';
import { SideText } from '@/components/profile';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent } from '@/components/ui/dialog';
import { useResource } from '@/lib/useResource';
import { setupChoiceKey, setupChoices, setupInspectHref, setupLabel, setupParams, setupSelection, type SetupSelection } from '@/components/setup-inventory';
import { SetupComparisonCoverage } from '@/components/setup-comparison-inventory';
import { SetupReadingCoverage, setupSides, type SetupProfiles, type SetupResultFocus } from '@/components/setup-comparison-layout';

// The bundle is named by its contents, so a page left open across an update asks for a file that is gone.
const SetupComparisonWorkspace = lazy(() => import('@/components/setup-workspace').catch(() => ({ default: WorkspaceUnavailable })));

function WorkspaceUnavailable() {
  return <ErrorPanel title="Couldn’t load the comparison" actions={<Button onClick={() => window.location.reload()}>Reload page</Button>}>
    Xenoflux may have been updated or stopped since you opened this page.
  </ErrorPanel>;
}

export function SetupComparison() {
  const [params, setParams] = useSearchParams();
  const [previous, setPrevious] = useState<SetupProfiles>();
  const first = setupSelection(params.get('a') ?? '', params.get('aClient'));
  const second = setupSelection(params.get('b') ?? '', params.get('bClient'));
  const repo = params.get('repo') ?? '';
  const name = params.get('item'), group = params.get('group');
  const focus = name && group ? { name, group, scope: params.get('scope') ?? '' } : undefined;
  if (!first || !second) return <ChooseProfiles first={first} repo={repo} focus={focus} />;
  return <ComparisonView key={JSON.stringify([first, second, repo, focus])} first={first} second={second} repo={repo} focus={focus}
    previous={previous}
    onChange={(x, y, repository) => {
      if ((x.client === y.client) !== (first.client === second.client)) setPrevious({ a: first, b: second });
      setParams(setupParams(x, y, repository));
    }} />;
}

function ChooseProfiles({ first, repo, focus }: { first: SetupSelection | null; repo: string; focus?: SetupResultFocus }) {
  const navigate = useNavigate();
  const options = useResource(() => apiGet<SetupOptions>('/api/setups/options'), 'setup-options', { live: true });
  const available = options.data?.choices.filter(choice => choice.available) ?? [];
  const managed = available.filter(choice => choice.name !== 'Default');
  const initialA = first ?? managed[0] ?? available[0] ?? null;
  const initialB = first ? available.find(choice => choice.name !== first.name || choice.client !== first.client) ?? null
    : managed[1] ?? available.find(choice => choice.name !== initialA?.name || choice.client !== initialA.client) ?? null;
  return (
    <Page current="compare" title="Compare setups">
      <PageTitle breadcrumb={[{ label: 'Comparisons', to: '/comparisons' }, { label: 'Compare setups' }]} title="Compare setups"
        subtitle="Choose two profiles to see how they’re set up. Xenoflux reads files on this Mac without changing them or opening either client." />
      {options.error ? <LoadError error={options.error} onRetry={options.reload} /> : null}
      {options.loading && !options.data ? <Loading label="Reading setup choices…" rows={1} /> : null}
      {options.data?.warnings.map((warning, index) => <p className="text-ui" key={index}>{warning}</p>)}
      {focus ? <p className="hint wrap-anywhere">Start with <span className="font-medium">{focus.name}</span></p> : null}
      {options.data ? <ProfilePairForm choices={options.data.choices} initial={[initialA, initialB]} initialRepo={repo} unavailable={Boolean(options.error)}
        onSubmit={(x, y, repository) => navigate(`/compare/setups?${new URLSearchParams({
          ...setupParams(x, y, repository), ...(focus ? { item: focus.name, group: focus.group, scope: focus.scope } : {}),
        })}`)} submitLabel="Compare setups" /> : null}
      {options.data && available.length < 2 ? <WarningAlert title="You need two readable setups">Choose an existing native setup or <Link to="/profiles?create=1">create a profile</Link>.</WarningAlert> : null}
    </Page>
  );
}

function ProfilePairForm({ choices, initial, initialRepo, onSubmit, submitLabel, unavailable = false }:
  { choices: SetupChoice[]; initial: [SetupSelection | null, SetupSelection | null]; initialRepo: string; onSubmit: (a: SetupSelection, b: SetupSelection, repo: string) => void; submitLabel: string; unavailable?: boolean }) {
  const [a, setA] = useState(initial[0]);
  const [b, setB] = useState(initial[1]);
  const [repo, setRepo] = useState(initialRepo);
  const [error, setError] = useState(false);
  const idA = useId(), idB = useId(), errorId = useId(), repoId = useId();
  const names = setupChoices(choices, [a, b]);
  const aKey = setupChoiceKey(names, a), bKey = setupChoiceKey(names, b);
  const left = names.find(choice => choice.key === aKey), right = names.find(choice => choice.key === bKey);
  const ready = Boolean(left?.available && right?.available && aKey !== bKey && !unavailable);
  return (
    <form className="panel flex flex-col gap-4" onSubmit={event => { event.preventDefault(); if (!ready || !a || !b) { setError(true); return; } onSubmit(a, b, repo.trim()); }}>
      <div className="setup-profile-pair">
        <div className="edge-a">
          <label htmlFor={idA} className="field-label"><SideText side="a">First</SideText> · left side</label>
          <select id={idA} className="input" value={aKey} onChange={event => { setA(names.find(choice => choice.key === event.target.value) ?? null); setError(false); }}><option value="">Choose a setup</option>{names.map(choice => <option key={choice.key} value={choice.key} disabled={!choice.available}>{choice.label}{!choice.available ? ' · unavailable' : ''}</option>)}</select>
        </div>
        <Button size="icon" aria-label="Swap the two profiles" onClick={() => { setA(b); setB(a); }}><ArrowLeftRight size={18} aria-hidden="true" /></Button>
        <div className="edge-b">
          <label htmlFor={idB} className="field-label"><SideText side="b">Second</SideText> · right side</label>
          <select id={idB} className="input" value={bKey} onChange={event => { setB(names.find(choice => choice.key === event.target.value) ?? null); setError(false); }}
            aria-invalid={error || undefined} aria-describedby={error ? errorId : undefined}><option value="">Choose a setup</option>{names.map(choice => <option key={choice.key} value={choice.key} disabled={!choice.available}>{choice.label}{!choice.available ? ' · unavailable' : ''}</option>)}</select>
        </div>
      </div>
      {ready && <p className="text-ui" aria-live="polite">{a?.client === b?.client
        ? 'See which settings, instructions and skills match, which differ, and what couldn’t be checked.'
        : 'These clients work differently. You can compare skill names and read each setup separately. Copying between clients is unavailable.'}</p>}
      {[left, right].filter(choice => choice && !choice.available).map((choice, index) => <p className="text-ui" key={index}>{choice?.label} · {choice?.reason}</p>)}
      <div><label htmlFor={repoId} className="field-label">Repository scope (optional)</label><input id={repoId} className="input font-mono" value={repo} onChange={event => setRepo(event.target.value)} placeholder="/absolute/path/to/repository" /></div>
      {error ? <p id={errorId} role="alert" className="text-ui" style={{ color: 'var(--color-error)' }}>Choose two different, available setups.</p> : null}
      <div><Button type="submit" variant="primary" disabled={!ready}>{submitLabel}</Button></div>
    </form>
  );
}

function ComparisonView({ first, second, repo, focus, previous, onChange }: { previous?: SetupProfiles; first: SetupSelection; second: SetupSelection; repo: string; focus?: SetupResultFocus; onChange: (a: SetupSelection, b: SetupSelection, repo: string) => void }) {
  const info = useInfo();
  const view = useResource(() => apiGet<View>('/api/compare/setups', { ...setupParams(first, second, repo), fresh: '1' }), JSON.stringify([first, second, repo]));
  const options = useResource(() => apiGet<SetupOptions>('/api/setups/options'), 'setup-options', { live: true });
  const [changing, setChanging] = useState(false);
  const [tools, setTools] = useState<HTMLDivElement | null>(null);
  const data = view.data;
  const profiles = { a: first, b: second };
  const actions = <div className="setup-compare-toolbar" role="group" aria-label="Comparison toolbar">
    <div className="contents" ref={setTools} />
    {data?.separate ? <SetupComparisonCoverage inventories={data.separate} profiles={profiles} readAt={data.readAt} repo={repo} />
      : data && !data.blocked ? <SameClientCoverage data={data} profiles={profiles} repo={repo} /> : null}
    <Button onClick={() => setChanging(true)}><Users size={16} aria-hidden="true" /> Change profiles…</Button>
    <Button onClick={view.reload} busy={view.loading} busyLabel="Reading setups…" aria-label={view.loading ? 'Reading setups…' : 'Refresh setups'}>
      <RefreshCw size={16} aria-hidden="true" /> Refresh setups
    </Button>
  </div>;

  return (
    <Page current="compare" title="Compare setups" workspace toolbarActions={actions}>
      <PageTitle breadcrumb={[{ label: 'Comparisons', to: '/comparisons' }, { label: 'Compare setups' }]} title="Compare setups" compact />
      {data?.project ? <p className="hint wrap-anywhere">Repository scope <span className="font-mono">{data.project}</span></p> : null}
      {info?.mode === 'demo' ? <SimulatedNote /> : null}
      {data?.blocked ? <WarningAlert title={data.blocked} live /> : null}
      {view.error ? <>{data ? <p className="hint">Previous read shown. Refresh failed; these observations have not been updated.</p> : null}<LoadError error={view.error} onRetry={view.reload} /></> : null}
      {data?.copyHref ? <div><Link className="btn" to={data.copyHref}>Preview copying selected settings</Link></div> : null}
      {view.loading && !data ? <Loading label="Reading both setups…" /> : null}
      {data && !data.blocked ? <Suspense fallback={<Loading label="Preparing comparison…" />}>
        <SetupComparisonWorkspace previous={previous} data={data} profiles={profiles} focus={focus} toolbar={tools}
          choices={options.error ? [] : options.data?.choices ?? []} repo={repo} onPair={(a, b) => onChange(a, b, repo)}
          refresh={view.reload} loading={view.loading} simulated={info?.mode === 'demo'} />
      </Suspense> : null}
      <Dialog open={changing} onOpenChange={setChanging}>
        {changing ? (
          <DialogContent title="Change profiles">
            {options.error ? <LoadError error={options.error} onRetry={options.reload} /> : null}
            <ProfilePairForm choices={options.data?.choices ?? []} initial={[first, second]} initialRepo={repo} submitLabel="Compare these" unavailable={options.loading || Boolean(options.error)}
              onSubmit={(x, y, repository) => { setChanging(false); onChange(x, y, repository); }} />
            <DialogClose asChild><Button>Cancel</Button></DialogClose>
          </DialogContent>
        ) : null}
      </Dialog>
    </Page>
  );
}

function SameClientCoverage({ data, profiles, repo }: { data: View; profiles: SetupProfiles; repo: string }) {
  return <SetupReadingCoverage partial={Boolean(data.limits)}>
    <p className="hint">{data.readAt} · Current local sources</p>
    {data.limits ? <>
      <p className="text-ui">{data.limits.text}</p>
      <table className="setup-coverage-table text-meta" aria-label="Source coverage">
        <thead><tr><th scope="col">Source</th><th scope="col"><SideText side="a">{profiles.a.name}</SideText></th><th scope="col"><SideText side="b">{profiles.b.name}</SideText></th></tr></thead>
        <tbody>{data.limits.coverage.map(row => <tr key={row.area}><th scope="row">{row.area}</th><td>{row.a}</td><td>{row.b}</td></tr>)}</tbody>
      </table>
    </> : null}
    <div className="flex flex-col gap-2">
      {setupSides.map(side => <Link key={side} to={setupInspectHref(profiles[side], repo)}>Inspect {setupLabel(profiles[side])}</Link>)}
    </div>
  </SetupReadingCoverage>;
}
