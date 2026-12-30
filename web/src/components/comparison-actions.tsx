import { useId, useState } from 'react';
import { Link } from 'react-router';
import { GitBranch, SlidersHorizontal } from 'lucide-react';
import { apiGet, apiPost } from '@/api/client';
import type { RunProfileOption, Side } from '@/api/types';
import { Button } from '@/components/ui/button';
import { useResource } from '@/lib/useResource';

type Choice = { refId: string; side: Side };
type Preview = {
  action: 'inspect' | 'branch' | 'export';
  repository: string;
  workspace: string | null;
  baseCommit: string;
  branch?: string;
  files: string[];
  patch: string;
  unavailable?: string;
  previewToken?: string;
  exportPath?: string;
};
type Receipt = { branch?: string; commit?: string; patchPath?: string };
type Candidate = {
  side: Side;
  source: string | null;
  targets: { name: string }[];
  temporary: RunProfileOption['comparisonDefaults'] | null;
  limitations: string[];
};

export function ComparisonActions({ refId, code, setup }: { refId: string; code?: Side; setup?: Side }) {
  const [open, setOpen] = useState<'code' | 'setup' | null>(null);
  const [busy, setBusy] = useState(false);
  const id = useId();
  return <div className="flex flex-col gap-3 min-w-0">
    <div className="flex flex-wrap gap-2">
      {code ? <Button disabled={busy} aria-expanded={open === 'code'} aria-controls={id} onClick={() => setOpen(open === 'code' ? null : 'code')}>
        <GitBranch size={16} aria-hidden="true" /> Adopt code from {code.toUpperCase()}
      </Button> : null}
      {setup ? <Button disabled={busy} aria-expanded={open === 'setup'} aria-controls={id} onClick={() => setOpen(open === 'setup' ? null : 'setup')}>
        <SlidersHorizontal size={16} aria-hidden="true" /> Keep setup {setup.toUpperCase()}
      </Button> : null}
    </div>
    <div id={id} hidden={!open}>
      {open === 'code' && code ? <AdoptCode refId={refId} side={code} busy={busy} setBusy={setBusy} /> : null}
      {open === 'setup' && setup ? <KeepSetup refId={refId} side={setup} /> : null}
    </div>
  </div>;
}

function AdoptCode({ refId, side, busy, setBusy }: Choice & { busy: boolean; setBusy: (value: boolean) => void }) {
  const id = useId();
  const [branch, setBranch] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [result, setResult] = useState<Receipt | null>(null);
  const [error, setError] = useState('');
  const inspect = useResource(() => apiPost<Preview>('/api/adoption/preview', { ref: refId, side, action: 'inspect' }), refId);
  async function request(action: 'export' | 'branch' | 'apply' | 'reveal') {
    if (busy) return;
    setError(''); setBusy(true);
    try {
      if (action === 'reveal') await apiPost('/api/adoption/reveal', { ref: refId, side });
      else if (action === 'apply') {
        setResult(await apiPost<Receipt>('/api/adoption/apply', { previewToken: preview?.previewToken }));
        setPreview(null);
      } else {
        setPreview(await apiPost<Preview>('/api/adoption/preview', { ref: refId, side, action,
          ...(action === 'branch' ? { branch: branch.trim() } : {}) }));
      }
    } catch (reason) {
      setError((reason as Error).message);
      setPreview(null);
    } finally { setBusy(false); }
  }
  if (inspect.error) return <p role="alert" className="text-ui wrap-anywhere">{inspect.error.message}</p>;
  const data = preview ?? inspect.data;
  if (!data) return <p className="hint" role="status">Checking the retained files…</p>;
  return <section aria-labelledby={id} className="flex flex-col gap-3 min-w-0">
    <h3 id={id} className="text-body font-semibold">Implementation {side.toUpperCase()} · {data.baseCommit.slice(0, 10)}</h3>
    <p className="text-ui wrap-anywhere">{data.repository}</p>
    {result ? <div role="status" className="text-ui wrap-anywhere">
      {result.patchPath ? <>Patch saved to <code>{result.patchPath}</code></>
        : <>Created <code>{result.branch}</code> at <code>{result.commit}</code>. Your checkout stayed on its original revision.</>}
      <div className="mt-2"><Button onClick={() => { setResult(null); setBranch(''); }}>Review another action</Button></div>
    </div> : <>
      {!preview && data.workspace ? <div className="flex flex-wrap gap-2 items-center">
        <Button onClick={() => void request('reveal')} disabled={busy}>Show workspace in Finder</Button>
        <span className="hint wrap-anywhere">{data.workspace}</span>
      </div> : null}
      {data.unavailable ? <p className="text-ui">{data.unavailable}</p> : <>
      <p className="text-ui">Only the agent’s changes are included. Your working files and staged changes stay untouched.</p>
      {preview ? <p className="text-ui font-medium wrap-anywhere" role="status">
        {preview.action === 'branch' ? <>New local branch <code>{preview.branch}</code> with one commit by Xenoflux on <code>{preview.baseCommit}</code></>
          : <>Save patch to <code>{preview.exportPath}</code></>}
      </p> : null}
      <details className="text-ui" key={preview?.previewToken ?? 'inspect'} open={Boolean(preview)}>
        <summary className="cursor-pointer">{preview ? 'Verified patch' : 'Changes since setup'} · {data.files.length} {data.files.length === 1 ? 'file' : 'files'}</summary>
        <pre className="font-mono text-ui overflow-auto max-h-96 mt-2" tabIndex={0}>{data.patch}</pre>
      </details>
      {preview ? <div className="flex flex-wrap gap-2">
        <Button variant="primary" busy={busy} busyLabel="Applying…" onClick={() => void request('apply')}>
          {preview.action === 'branch' ? 'Create branch' : 'Export patch'}</Button>
        <Button disabled={busy} onClick={() => setPreview(null)}>Cancel</Button>
      </div> : <div className="flex flex-wrap gap-3 items-end">
        <label className="min-w-0 max-w-full"><span className="field-label">New branch name</span>
          <input className="input font-mono" value={branch} disabled={busy} onChange={event => setBranch(event.target.value)} />
        </label>
        <Button disabled={busy || !branch.trim()} onClick={() => void request('branch')}>Preview branch</Button>
        <Button disabled={busy} onClick={() => void request('export')}>Preview patch export</Button>
      </div>}
      </>}
      {error ? <p role="alert" className="text-ui wrap-anywhere">{error}</p> : null}
    </>}
  </section>;
}

function KeepSetup({ refId, side }: Choice) {
  const id = useId();
  const [target, setTarget] = useState('');
  const [name, setName] = useState('');
  const { data, error } = useResource(() => apiGet<Candidate>('/api/keep-setup', { ref: refId }), refId);
  if (error) return <p role="alert" className="text-ui wrap-anywhere">{error.message}</p>;
  if (!data) return <p role="status" className="hint">Checking the selected setup…</p>;
  if (side !== data.side) return <p role="alert">Your setup choice changed. Reload the report to continue.</p>;
  const query = new URLSearchParams({ keepSetup: refId, side });
  return <section className="flex flex-col gap-3 min-w-0" aria-labelledby={id}>
    <h3 id={id} className="text-body font-semibold">Setup {side.toUpperCase()}{data.source ? ' · ' + data.source : ''}</h3>
    {data.targets.length ? <div className="flex flex-wrap gap-2 items-end">
      <label className="min-w-0 max-w-full"><span className="field-label">Copy selected settings into</span>
        <select className="input" value={target} onChange={event => setTarget(event.target.value)}>
          <option value="">Choose a profile</option>
          {data.targets.map(({ name }) => <option key={name}>{name}</option>)}
        </select>
      </label>
      {target ? <Link className="btn" to={`/profiles/${encodeURIComponent(target)}/copy?${query}`}>Preview selected copy</Link> : null}
    </div> : <p className="hint">No other managed profile for this client is available for copying.</p>}
    {data.temporary ? <div className="flex flex-wrap gap-2 items-end">
      <label className="min-w-0 max-w-full"><span className="field-label">Save temporary settings as a new profile</span>
        <input className="input" value={name} onChange={event => setName(event.target.value)} placeholder="New profile name" />
      </label>
      {name.trim() ? <Link className="btn" to={`/profiles/new?${query}&name=${encodeURIComponent(name.trim())}`}>Preview new profile</Link> : null}
    </div> : null}
    {data.limitations.map(note => <p key={note} className="hint">{note}</p>)}
  </section>;
}
