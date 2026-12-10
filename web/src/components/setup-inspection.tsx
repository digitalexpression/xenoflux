import { useId, useRef, useState } from 'react';
import { ChevronsDownUp, ChevronsUpDown, ListTree, PanelRight, Search } from 'lucide-react';
import { Link } from 'react-router';
import type { SetupInventory, SetupSourceItem } from '@/api/types';
import { Disclosure, SegmentedControl } from '@/components/controls';
import { SetupCategoryGroup } from '@/components/setup-comparison-layout';
import { SourceDetails } from '@/components/setup-inventory';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';

type EvidenceView = 'details' | 'files';
type SourceRow = { key: string; name: string; category: string; sources: [SetupSourceItem, ...SetupSourceItem[]] };
const scopeColumns = [
  { scope: 'Profile', label: 'Profile' },
  { scope: 'User', label: 'User' },
  { scope: 'Project', label: 'Repository' },
  { scope: 'Other', label: 'Other sources' },
] as const;
type ScopeColumn = typeof scopeColumns[number]['scope'];

const evidenceViews: { value: EvidenceView; label: string }[] = [
  { value: 'details', label: 'Details' }, { value: 'files', label: 'Source preview' },
];

function matches(item: SetupSourceItem, query: string) {
  return `${item.name} ${item.category} ${scopeLabel(item.scope)} ${item.scope} ${item.origin} ${item.status} ${item.sources.map(source => source.where).join(' ')}`.toLowerCase().includes(query);
}

function sourceCount(count: number) {
  return `${count} ${count === 1 ? 'source' : 'sources'}`;
}

function scopeLabel(scope: string) {
  return scope === 'Project' ? 'Repository' : scope;
}

function sourceColumn(scope: string): ScopeColumn {
  if (scope === 'Profile' || scope === 'User' || scope === 'Project') return scope;
  return 'Other';
}

function sourceRows(items: SetupSourceItem[]) {
  const rows = new Map<string, SourceRow>();
  for (const item of items) {
    const key = JSON.stringify([item.category, item.name]);
    const row = rows.get(key);
    if (row) row.sources.push(item);
    else rows.set(key, { key, name: item.name, category: item.category, sources: [item] });
  }
  return [...rows.values()];
}

function cellValue(item: SetupSourceItem) {
  if (item.status === 'present' && item.category === 'config' && item.valueStatus === 'present' &&
    item.value !== null && item.value.length <= 40 && !/^[\[{]|[\r\n]/u.test(item.value)) return item.value || 'Empty value';
  return item.status === 'present' && item.valueStatus === 'omitted' ? 'Value omitted'
    : item.status.charAt(0).toUpperCase() + item.status.slice(1);
}

function sourceOption(item: SetupSourceItem, sources: SetupSourceItem[]) {
  const sharedOrigin = sources.some(other => other !== item && other.scope === item.scope && other.origin === item.origin);
  return [scopeLabel(item.scope), sharedOrigin ? item.sources[0]?.where ?? item.origin : item.origin, item.status].join(' · ');
}

export function SetupInventoryBrowser({ inventory, repository, compareHref }: {
  inventory: SetupInventory; repository: boolean; compareHref: (item: SetupSourceItem, group: string) => string;
}) {
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string>();
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});
  const [view, setView] = useState<EvidenceView>('details');
  const searchInput = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLDivElement>(null);

  const needle = query.trim().toLowerCase();
  const columns = scopeColumns.filter(column => column.scope !== 'Other' ||
    inventory.groups.some(group => group.items.some(item => sourceColumn(item.scope) === 'Other')));
  const groups = inventory.groups.map(group => {
    const rows = sourceRows(group.items).filter(row => !needle || row.sources.some(item => matches(item, needle)));
    return { ...group, rows, items: rows.flatMap(row => row.sources) };
  }).filter(group => !needle || group.rows.length);
  function defaultSource(row: SourceRow) {
    const candidates = needle ? row.sources.filter(item => matches(item, needle)) : row.sources;
    return candidates.find(item => item.status !== 'missing') ?? candidates[0] ?? row.sources[0];
  }
  const missingOnly = (row: SourceRow) => row.sources.every(item => item.status === 'missing');
  const defaultGroup = groups.find(group => group.rows.some(row => needle || !missingOnly(row)));
  const visibleGroups = groups.map(group => ({ ...group, open: openGroups[group.id] ?? (Boolean(needle) || group.id === defaultGroup?.id) }));
  const currentGroup = groups.find(group => group.items.some(item => item.id === selected)) ?? defaultGroup;
  const currentRow = currentGroup?.rows.find(row => row.sources.some(item => item.id === selected)) ??
    currentGroup?.rows.find(row => needle || !missingOnly(row));
  const current = currentRow && (currentRow.sources.find(item => item.id === selected) ?? defaultSource(currentRow));
  const currentScopes = new Set(currentRow?.sources.map(item => item.scope)).size;
  const currentView = current?.files.length ? view : 'details';
  const total = groups.reduce((count, group) => count + group.items.length, 0);
  const anyOpen = visibleGroups.some(group => group.open);
  const foldLabel = anyOpen ? 'Collapse all groups' : 'Expand all groups';

  function search(value: string) {
    setQuery(value);
    setSelected(undefined);
    setOpenGroups({});
    if (results.current) results.current.scrollTop = 0;
  }

  return <section className="setup-compare-workspace setup-inspection-workspace" aria-label="Setup source inventory">
    <div className="setup-compare-list setup-inspection-list" data-other-sources={columns.length === scopeColumns.length || undefined}>
      <div className="setup-compare-inspector-header"><h2 className="flex items-center gap-2"><ListTree size={16} aria-hidden="true" /> Sources</h2>
        <span className="hint setup-compare-count ml-auto" role="status">{sourceCount(total)}</span>
      </div>
      <div className="setup-compare-search">
        <label className="setup-compare-search-input"><Search size={16} aria-hidden="true" />
          <input ref={searchInput} className="input" type="search" aria-label="Find a source" placeholder="Find a source…" value={query} onChange={event => search(event.target.value)} />
        </label>
        <Button size="icon" aria-label={foldLabel} title={foldLabel} disabled={!groups.length}
          onClick={() => setOpenGroups(Object.fromEntries(groups.map(group => [group.id, !anyOpen])))}>
          {anyOpen ? <ChevronsDownUp size={16} aria-hidden="true" /> : <ChevronsUpDown size={16} aria-hidden="true" />}
        </Button>
      </div>
      <div className="setup-inspection-columns setup-inspection-column-head hint" aria-hidden="true">
        <span>Item</span>{columns.map(column => <span key={column.scope}>{column.label}</span>)}
      </div>
      <div ref={results} className="setup-compare-results" role="region" aria-label="Setup sources" tabIndex={0}>
        {visibleGroups.map(group => {
          const missing = needle ? [] : group.rows.filter(missingOnly);
          const shown = needle ? group.rows : group.rows.filter(row => !missingOnly(row));
          const missingCount = missing.reduce((count, row) => count + row.sources.length, 0);
          function rows(items: SourceRow[]) {
            return <ul className="list-none p-0">{items.map(row => <ScopeRow key={row.key} row={row} columns={columns}
              repository={repository} selected={row === currentRow} onSelect={() => setSelected(row === currentRow ? current?.id : defaultSource(row).id)} />)}</ul>;
          }
          return <SetupCategoryGroup key={group.id} category={group.id} label={group.label} open={group.open}
            description={group.items.length ? `${sourceCount(group.items.length)}${missingCount ? ` · ${missingCount} missing` : ''}` : 'No sources observed'}
            onToggle={() => setOpenGroups(value => ({ ...value, [group.id]: !group.open }))}>
            {shown.length ? rows(shown) : null}
            {missingCount ? <Disclosure className="setup-inspection-missing" label={`Show ${missingCount} missing sources`} expandedLabel={`Hide ${missingCount} missing sources`}>{rows(missing)}</Disclosure> : null}
            <p className="setup-compare-notice hint wrap-anywhere">{group.coverage || 'Coverage is unknown.'}</p>
          </SetupCategoryGroup>;
        })}
        {!groups.length ? <div className="flex flex-wrap items-center gap-2 p-3">
          <p className="text-ui">{needle ? 'No sources match this search.' : 'No source inventory was returned. See Reading limits for coverage.'}</p>
          {needle ? <Button variant="ghost-link" onClick={() => { search(''); searchInput.current?.focus(); }}>Clear search</Button> : null}
        </div> : null}
      </div>
    </div>
    <aside className="setup-compare-inspector" aria-label="Inspector">
      <div className="setup-compare-inspector-header"><PanelRight size={16} aria-hidden="true" /> Inspector</div>
      <div className="setup-compare-inspector-summary">
        {current && currentGroup ? <p className="setup-inspection-category hint">{currentGroup.label}</p> : null}
        <h2 className="text-body font-semibold wrap-anywhere" aria-live="polite" title={current?.name}>{current?.name ?? 'No source selected'}</h2>
        {current ? <p className="hint wrap-anywhere">{[current.status, scopeLabel(current.scope), current.origin].filter(Boolean).join(' · ')}</p> : null}
      </div>
      {current && currentRow && (currentRow.sources.length > 1 || current.files.length > 0) ? <div className="setup-inspection-evidence-tabs">
        {currentRow.sources.length > 1 ? <label className="setup-inspection-source-choice hint">
          <span>Source</span>
          <select className="input" value={current.id} onChange={event => setSelected(event.target.value)}>
            {['Observed', 'Missing'].map(label => {
              const sources = currentRow.sources.filter(item => (item.status === 'missing') === (label === 'Missing'));
              return sources.length ? <optgroup key={label} label={label}>{sources.map(item => <option key={item.id} value={item.id}>
                {sourceOption(item, currentRow.sources)}
              </option>)}</optgroup> : null;
            })}
          </select>
        </label> : null}
        {current.files.length ? <SegmentedControl label="Inspector view" options={evidenceViews} value={currentView} onChange={setView} /> : null}
      </div> : null}
      <div key={`${current?.id}:${currentView}`} className="setup-compare-evidence" role="region" aria-label="Selected source evidence" tabIndex={0}>
        {current ? <>
          {currentScopes > 1 && currentView === 'details' ? <p className="hint">{currentScopes} scopes · Effective precedence unknown</p> : null}
          <SourceDetails item={current} view={currentView} />
          {currentView === 'details' && currentGroup?.coverage ? <p className="hint wrap-anywhere">{currentGroup.coverage}</p> : null}
          {currentGroup ? <div><Link className="btn btn-sm" to={compareHref(current, currentGroup.id)}>Compare this item…</Link></div> : null}
        </> : <p className="hint">{needle ? 'Clear the search or try another term.' : 'Choose a source to see its evidence.'}</p>}
      </div>
    </aside>
  </section>;
}

function ScopeRow({ row, columns, repository, selected, onSelect }: {
  row: SourceRow; columns: ReadonlyArray<typeof scopeColumns[number]>; repository: boolean;
  selected: boolean; onSelect: () => void;
}) {
  const description = useId();
  const scopes = new Set(row.sources.map(item => item.scope)).size;
  const observed = row.sources.filter(item => item.status !== 'missing').length;
  const missing = row.sources.length - observed;
  const cells = columns.map(({ scope, label }) => {
    const sources = row.sources.filter(item => sourceColumn(item.scope) === scope);
    const found = sources.filter(item => item.status !== 'missing');
    const missing = sources.length - found.length;
    const [first] = found;
    const caption = first && found.length === 1 && scope === 'Other' ? scopeLabel(first.scope) : label;
    const empty = scope === 'Project' && !repository ? 'Outside read' : 'Not observed';
    const absence = missing === 1 ? 'Missing' : missing > 1 ? `${missing} missing` : empty;
    const summary = found.length > 1 ? sourceCount(found.length) : first ? cellValue(first) : absence;
    const extra = first && missing ? `${missing} missing` : '';
    const evidence = found.map(item => `${scopeLabel(item.scope)} · ${item.origin} · ${cellValue(item)}`).join('; ');
    return { scope, label, caption, summary, extra, evidence: evidence ? [evidence, extra].filter(Boolean).join('; ') : absence, quiet: !first };
  });
  return <li className="setup-compare-result" data-selected={selected || undefined}>
    <button type="button" aria-label={`Inspect ${row.name} source`} aria-describedby={description}
      aria-current={selected || undefined} className="setup-inspection-columns setup-compare-result-button text-left" onClick={onSelect}>
      <span className="setup-inspection-item">
        <span className="text-ui font-semibold wrap-anywhere">{row.name}</span>
        <span className="hint wrap-anywhere">{row.category}{row.sources.length > 1 ? ` · ${scopes} ${scopes === 1 ? 'scope' : 'scopes'} · ${sourceCount(observed)}${missing ? ` · ${missing} missing` : ''}` : ''}</span>
      </span>
      <span id={description} className="sr-only">{cells.map(cell => `${cell.label}: ${cell.evidence}`).join('. ')}</span>
      {cells.map(({ scope, label, caption, summary, extra, quiet }) =>
        <span key={scope} aria-hidden="true" className={cn('setup-inspection-cell wrap-anywhere', quiet && 'hint')}>
          <span className={cn('setup-inspection-cell-label hint', caption !== label && 'setup-inspection-cell-label-visible')}>{caption}</span>
          <span>{summary}</span>
          {extra ? <span className="hint">{extra}</span> : null}
        </span>)}
    </button>
  </li>;
}
