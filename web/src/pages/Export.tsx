import { useEffect, useId, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { ApiError, apiGet, apiPost } from '@/api/client';
import type { ExportPlan, ExportResult, Report } from '@/api/types';
import { StatusBadge } from '@/components/badges';
import { Loading, LoadError, Page, PageTitle, useInfo } from '@/components/layout';
import { ErrorPanel, InfoNotice, SimulatedNote, WarningAlert } from '@/components/notices';
import { Button } from '@/components/ui/button';
import { downloadOfflineReport } from '@/lib/offline-report';
import { useResource } from '@/lib/useResource';
import { CopyButton } from '@/components/copy-button';

export function Export() {
  const { ref = '' } = useParams();
  const [searchParams] = useSearchParams();
  const prepareReview = searchParams.get('review') === '1';
  return <ExportView key={JSON.stringify([ref, prepareReview])} reportRef={ref} prepareReview={prepareReview} />;
}

function ExportView({ reportRef: ref, prepareReview }: { reportRef: string; prepareReview: boolean }) {
  const info = useInfo();
  const plan = useResource(() => apiGet<ExportPlan>(`/api/reports/${encodeURIComponent(ref)}/export`), ref);
  const [includeContent, setIncludeContent] = useState(false);
  const [includeReplayContent, setIncludeReplayContent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ExportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [offline, setOffline] = useState<'idle' | 'working' | 'started' | 'failed'>('idle');
  const contentId = useId();
  const saved = useRef<HTMLDivElement>(null);
  const data = plan.data;
  const comparison = info?.mode === 'engine' && data && !data.href?.startsWith('/sessions/');
  useEffect(() => { if (result) saved.current?.focus(); }, [result]);

  async function save() {
    setBusy(true); setError(null);
    try { setResult(await apiPost<ExportResult>(`/api/reports/${encodeURIComponent(ref)}/export`, { includeContent, includeReplayContent, prepareReview })); }
    catch (reason) { setError(reason instanceof ApiError ? reason.message : String(reason)); }
    finally { setBusy(false); }
  }

  async function downloadSummary(excerpts = false) {
    if (!result || !comparison || offline === 'working') return;
    setOffline('working');
    try {
      // Read the just-exported JSON, so the HTML has the same disclosure
      // boundary even when the original sessions have since changed.
      const frozen = result.recentId
        ? await apiPost<{ ref:string }>('/api/reports/recent/' + encodeURIComponent(result.recentId) + '/open') : null;
      const reportRef = frozen?.ref ?? result.reviewPacketRef;
      if (!reportRef) throw new Error('Saved evidence unavailable');
      const report = await apiGet<Report>(`/api/reports/${encodeURIComponent(reportRef)}`);
      if (!saved.current) return;
      downloadOfflineReport(report, excerpts && includeReplayContent && !!data?.replayAvailable);
      setOffline('started');
    } catch {
      setOffline('failed');
    }
  }

  return (
    <Page current={data?.href?.startsWith('/sessions/') ? 'sessions' : 'compare'} title="Export this report">
      {plan.error ? <LoadError error={plan.error} onRetry={plan.reload} /> : null}
      {plan.loading && !data ? <Loading label="Preparing the export…" rows={2} /> : null}
      {data ? (
        <>
          <PageTitle breadcrumb={[{ label: data.title, to: data.href ?? `/reports/${encodeURIComponent(ref)}` }, { label: 'Export' }]} title="Export this report"
            subtitle={prepareReview ? 'Creates a portable review packet bound to the exported evidence. It saves a Markdown report and JSON sidecar for an external reviewer, without starting an AI review.'
              : 'Saves two files together in one folder: a Markdown report you can read in any text editor, and the JSON file Xenoflux uses to reopen it later, even after the original sessions are gone.'} />
          {info?.mode === 'demo' ? <SimulatedNote>Exporting is simulated; no files are written.</SimulatedNote> : null}
          <div className="export-workspace">
            <div className="export-evidence panel">
              <section className="export-section flex flex-col gap-2" aria-labelledby="included">
                <h2 id="included" className="text-body font-semibold">Included</h2>
                <ul className="text-ui list-disc pl-5">{data.included.map(item => <li key={item}>{item}</li>)}</ul>
              </section>
              <section className="export-section flex flex-col gap-2" aria-labelledby="never">
                <h2 id="never" className="text-body font-semibold">Never included</h2>
                <ul className="text-ui list-disc pl-5">{data.neverIncluded.map(item => <li key={item}>{item}</li>)}</ul>
              </section>
              {prepareReview ? <InfoNotice title="Choose what the reviewer can inspect">
                <p>Event references and evidence metadata remain in the packet. Recorded message and tool content is off by default. Include it only if the reviewer needs those details, then inspect the saved files before sharing.</p>
              </InfoNotice> : null}
              {data.reviewedEvidence ? <InfoNotice title="Existing reviews are bound to their evidence">
                <p>Keep the evidence already reviewed. If this content choice changes it, Xenoflux will refuse the export; prepare a separate packet from the original unreviewed comparison for a different disclosure.</p>
              </InfoNotice> : null}
              <p className="hint">{data.privacy}</p>
            </div>
            <aside className="export-save panel flex flex-col gap-4" aria-labelledby="save-to">
              <h2 id="save-to" className="text-body font-semibold">Save to</h2>
              <p className="font-mono text-ui wrap-anywhere">{result?.folder ?? data.folder}</p>
              <ul className="text-ui list-none p-0 flex flex-col gap-2">{(result?.files ?? data.files).map(file => <li key={file} className="wrap-anywhere">
                <span className="hint block">{file.endsWith('.md') ? 'Markdown report' : 'Xenoflux report file'}</span>
                <code className="font-mono">{file}</code>
              </li>)}</ul>
              <p className="hint">Keep both files together. Use the JSON file to reopen the report in Xenoflux.</p>
              {!result && (data.contentFiles.length > 0 || data.replayAvailable) ? (
                <section className="export-inclusion" aria-labelledby="optional-content">
                  <h3 id="optional-content" className="text-body font-semibold">Optional content</h3>
                  {data.contentFiles.length ? <>
                    <label className="flex gap-3 items-start text-ui">
                      <input type="checkbox" checked={includeContent} onChange={event => setIncludeContent(event.target.checked)} aria-describedby={contentId} disabled={busy} />
                      <span><span className="font-medium">Include setup file text</span><br /><span id={contentId} className="muted">Adds changed instructions and skills to both files.</span></span>
                    </label>
                    {includeContent ? <WarningAlert title={`Adds text from ${data.contentFiles.length} ${data.contentFiles.length === 1 ? 'file' : 'files'}`}>
                      <p className="font-mono wrap-anywhere">{data.contentFiles.join(' · ')}</p>
                      <p>Secret values stay hidden. Read the files and remove anything private before sharing them.</p>
                    </WarningAlert> : null}
                  </> : null}
                  {data.replayAvailable ? <>
                    <label className="flex gap-3 items-start text-ui">
                      <input type="checkbox" checked={includeReplayContent} onChange={event => setIncludeReplayContent(event.target.checked)} disabled={busy} aria-describedby={`${contentId}-replay`} />
                      <span><span className="font-medium">Include recorded messages and tool content</span><br /><span id={`${contentId}-replay`} className="muted">Adds captured messages, tool inputs and results, checks, and task-end patches.</span></span>
                    </label>
                    {includeReplayContent ? <WarningAlert title="Review replay content before sharing">
                      <p>Recorded messages, prompts, tool arguments, check commands, output and file paths may contain private information. Captured content limits and omissions remain visible. Read both exported files before sharing them.</p>
                    </WarningAlert> : <p className="hint">Event references, timestamps, relationships, and omission states are always included.</p>}
                  </> : null}
                </section>
              ) : null}
              {error ? <ErrorPanel title="Not saved">{error}</ErrorPanel> : null}
              {result ? (
                <div ref={saved} tabIndex={-1} className="export-saved flex flex-col gap-3" role="status" aria-label="Report saved">
                  <StatusBadge status="success">Saved</StatusBadge>
                  <p className="text-ui" style={{ color: 'var(--color-text)' }}>Both files are in the folder above. Setup file text: {result.contentIncluded}. Replay content: {result.replayContentIncluded ?? 'not included'}.</p>
                  {result.warning ? <WarningAlert title="Recent could not be updated"><p>{result.warning}</p></WarningAlert> : null}
                  {result.reviewPacketFingerprint ? <p className="hint">Review packet fingerprint: <span className="font-mono">{result.reviewPacketFingerprint}</span>. The packet matches this exported content choice.</p> : null}
                  <div className="flex flex-wrap gap-2"><CopyButton text={result.folder} label="Copy folder location" />
                    {result.reviewPacketRef ? <Link className="btn btn-primary" to={`/reports/${encodeURIComponent(result.reviewPacketRef)}/reviews`}>Return to this review packet</Link> : <Link className="btn" to={data.href ?? `/reports/${encodeURIComponent(ref)}`}>Back to the report</Link>}</div>
                  {comparison && (result.recentId || result.reviewPacketRef) && <>
                    <p className="hint">Explore the comparison offline in a separate HTML download. It shows clients, condition matches and run facts. The default download omits profile names, messages, file paths and tool content.</p>
                    <Button busy={offline === 'working'} busyLabel="Preparing summary…" onClick={() => void downloadSummary()}>
                      Download interactive HTML
                    </Button>
                    {includeReplayContent && data.replayAvailable && <>
                      <p className="hint">Optional excerpts can contain private text and code. Check the file before sharing it.</p>
                      <Button disabled={offline === 'working'} onClick={() => void downloadSummary(true)}>Download HTML with message excerpts</Button>
                    </>}
                    {offline === 'started' && <p className="hint">Download requested for Xenoflux-session-comparison.html.</p>}
                    {offline === 'failed' && <p role="alert" className="hint">Couldn’t create the HTML summary. Both saved files are still available. Try the download again.</p>}
                  </>}
                </div>
              ) : <Button variant="primary" busy={busy} busyLabel="Saving…" onClick={() => void save()}>{prepareReview ? 'Prepare review packet' : 'Export'}</Button>}
            </aside>
          </div>
        </>
      ) : null}
    </Page>
  );
}
