import { useId } from 'react';
import { Link } from 'react-router';
import { Bookmark, ChevronRight, Columns2, FolderOpen, History, Info, LockKeyhole, Play,
  ScanSearch, SlidersHorizontal, SquareTerminal, type LucideIcon } from 'lucide-react';
import { apiGet } from '@/api/client';
import type { Overview, RecentItem } from '@/api/types';
import { Loading, LoadError, Page, PageTitle, useInfo } from '@/components/layout';
import { Button } from '@/components/ui/button';
import { useResource } from '@/lib/useResource';

const recentKinds = {
  task: { label: 'Task', icon: SquareTerminal },
  setup: { label: 'Setup', icon: SlidersHorizontal },
  saved: { label: 'Saved report', icon: Bookmark },
};

export function Landing() {
  const info = useInfo();
  const overview = useResource(() => apiGet<Overview>('/api/overview'), 'overview');
  const data = overview.data;
  const sessionStatus = data?.sessions.text ?? (overview.loading ? 'Reading sessions…' : null);
  const setupStatus = data?.setups.text ?? (overview.loading ? 'Reading profiles…' : null);
  const runStatus = data?.runs.text ?? (overview.loading ? 'Checking profiles…' : null);
  return (
    <Page current="compare" title="Comparisons">
      <PageTitle title="Comparisons" breadcrumb={[{ label: 'Comparisons' }]} />
      {overview.error ? <LoadError error={overview.error} onRetry={overview.reload} /> : null}
      {info?.features.runs ? <section className="panel flex flex-wrap items-center justify-between gap-4" aria-labelledby="compare-task">
        <div className="flex flex-col gap-1 min-w-0">
          <h2 id="compare-task" className="text-heading">Compare two setups on a task</h2>
          <p id="compare-task-detail" className="text-ui">Give both setups the same task and commit, then compare what each one did.</p>
          {runStatus ? <p className="meta">{runStatus}</p> : null}
        </div>
        <Button asChild variant="primary"><Link to="/runs/new" aria-describedby="compare-task-detail"><Play size={16} aria-hidden="true" /> Run a new task</Link></Button>
      </section> : null}
      <div className="landing-groups">
        <section className="panel p-0 landing-group" aria-labelledby="compare-sessions">
          <h2 id="compare-sessions" className="panel-head landing-group-heading"><SquareTerminal size={16} aria-hidden="true" /> Compare recorded sessions</h2>
          <ul className="landing-actions list-none p-0">
            <li><ActionLink to="/compare/sessions" title="Use existing sessions" icon={History}
              description="Compare two recorded sessions. Reads history only." /></li>
          </ul>
          {sessionStatus ? <p className="landing-group-note meta"><Info size={14} aria-hidden="true" /> {sessionStatus}</p> : null}
        </section>
        <section className="panel p-0 landing-group" aria-labelledby="compare-setups">
          <h2 id="compare-setups" className="panel-head landing-group-heading"><SlidersHorizontal size={16} aria-hidden="true" /> Compare setups</h2>
          <ul className="landing-actions list-none p-0">
            <li><ActionLink to="/compare/setups" title="Choose two profiles" icon={Columns2}
              description="Compare current settings, skills and integrations." /></li>
            <li><ActionLink to="/profiles" title="Inspect a setup" icon={ScanSearch}
              description="In Profiles, open Details on a profile and choose Inspect setup." /></li>
          </ul>
          {setupStatus ? <p className="landing-group-note meta"><LockKeyhole size={14} aria-hidden="true" /> {setupStatus}</p> : null}
        </section>
      </div>
      <section className="flex flex-col gap-2" aria-labelledby="recent">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          {data?.recent.length ? <h2 id="recent" className="text-body">Recent comparisons</h2> : <h2 id="recent" className="sr-only">Saved reports</h2>}
          <Button asChild variant="ghost-link"><Link to="/reports/open"><FolderOpen size={16} aria-hidden="true" /> Open saved report</Link></Button>
        </div>
        {overview.loading && !data ? <Loading label="Reading recent work…" rows={2} /> : null}
        {data?.recent.length ? <ul className="panel p-0 list-none landing-recent">
          {data.recent.map((item, index) => <li key={index}><RecentLink item={item} /></li>)}
        </ul> : null}
      </section>
    </Page>
  );
}

function ActionLink({ to, title, icon: Icon, description }: {
  to: string; title: string; icon: LucideIcon; description: string;
}) {
  const id = useId();
  return <Link to={to} className="landing-action" aria-labelledby={`${id}-title`} aria-describedby={`${id}-detail`}>
    <Icon size={16} aria-hidden="true" />
    <span className="landing-action-copy min-w-0 wrap-anywhere">
      <span className="text-ui font-semibold" id={`${id}-title`}>{title}</span>
      <span className="meta" id={`${id}-detail`}>{description}</span>
    </span>
    <ChevronRight size={16} aria-hidden="true" />
  </Link>;
}

function RecentLink({ item }: { item: RecentItem }) {
  const id = useId();
  const { icon: Icon, label } = recentKinds[item.kind];
  return <Link to={item.href} className="landing-recent-link" aria-labelledby={`${id}-title`} aria-describedby={`${id}-detail`}>
    <Icon size={16} aria-hidden="true" />
    <span className="text-ui font-medium wrap-anywhere" id={`${id}-title`}>{item.title}</span>
    <span className="meta landing-recent-meta wrap-anywhere" id={`${id}-detail`}><span className="sr-only">{label} · </span>{item.meta}</span>
    <ChevronRight size={16} aria-hidden="true" />
  </Link>;
}
