import { useEffect, useId, useState, type ReactNode } from 'react';
import { ArrowLeftRight, CircleHelp, Columns2, Equal, GitCompareArrows } from 'lucide-react';
import type { ExecutionSelection, NativeClientId, RunProfileOption, RunRequest, Side, TemporarySetup } from '@/api/types';
import { useExecutionCatalog, useExecutionControls } from '@/components/ExecutionFields';
import { SideText } from '@/components/profile';
import { Button } from '@/components/ui/button';

export const runProfileKey = (profile: Pick<RunProfileOption, 'client' | 'name'>) => profile.client ? `${profile.client}:${profile.name}` : profile.name;
const AUTO_LOAD_MODELS = 'xenoflux-run-auto-load-models';

const fields = [
  { id: 'profile', label: 'Profile' },
  { id: 'model', label: 'Model' },
  { id: 'reasoningEffort', label: 'Reasoning effort' },
  { id: 'permissionMode', label: 'Permission mode' },
  { id: 'route', label: 'Auto route' },
] as const;
type Field = typeof fields[number]['id'];
type Setup = { temporary?: TemporarySetup; name: string; client?: NativeClientId; execution: ExecutionSelection };
type Pair = Record<Side, Setup>;
const variations = [
  { id: 'instructions', label: 'Extra instructions' },
  { id: 'workflow', label: 'Workflow guidance' },
  { id: 'outputMode', label: 'Command output' },
] as const;
const selectedVariations = (pair: Pair) => variations.filter(({ id }) => pair.a.temporary?.[id] || pair.b.temporary?.[id]);
const variationChange = (pair: Pair, id: keyof TemporarySetup) =>
  pair.a.temporary?.[id] === pair.b.temporary?.[id] ? 'same' : 'different';

const differences = {
  same: { label: 'Same', Icon: Equal },
  different: { label: 'Different', Icon: GitCompareArrows },
  unknown: { label: 'Unknown', Icon: CircleHelp },
};
type Difference = keyof typeof differences;

const clientOf = (setup: Setup) => setup.client ?? 'codex';
const valueOf = (setup: Setup, field: Field) => field === 'profile' ? setup.name : setup.execution[field];

function changeFor(setups: Pair, field: Field): Difference {
  const left = valueOf(setups.a, field), right = valueOf(setups.b, field);
  const sameClient = clientOf(setups.a) === clientOf(setups.b);
  if (!left || !right) return 'unknown';
  if (field === 'profile') return sameClient && left === right ? 'same' : 'different';
  if (!sameClient && (field !== 'model' || left === right)) return 'unknown';
  if (field === 'model' && (left === 'auto' || right === 'auto') && left === right) return 'unknown';
  return left === right ? 'same' : 'different';
}

function pairedFields(setups: Pair) {
  const auto = setups.a.execution.model === 'auto' || setups.b.execution.model === 'auto';
  return fields.filter(field => field.id !== 'route' || auto);
}

export function runSetupDifferenceCount(setups: Pair) {
  return pairedFields(setups).filter(field => changeFor(setups, field.id) === 'different').length
    + selectedVariations(setups).filter(({ id }) => variationChange(setups, id) === 'different').length;
}

function SetupGrid({ children, label = 'Left and Right setup settings' }: { children: ReactNode; label?: string }) {
  return <div role="table" aria-label={label} className="run-paired-grid">
    <div className="run-paired-row run-paired-heading" role="row">
      <span role="columnheader">Field</span>
      <div role="columnheader" data-side="a"><SideText side="a">Left</SideText></div>
      <div role="columnheader" data-side="b"><SideText side="b">Right</SideText></div>
      <span role="columnheader">Change</span>
    </div>
    {children}
  </div>;
}

function SetupRow({ label, a, b, change }: { label: string; a: ReactNode; b: ReactNode; change?: Difference }) {
  const result = change ? differences[change] : null;
  return <div className="run-paired-row" role="row">
    <div role="rowheader" className="run-paired-label text-ui font-medium">{label}</div>
    <div role="cell" className="run-paired-cell"><span className="run-paired-narrow meta side-a font-semibold" aria-hidden="true">Left</span>{a}</div>
    <div role="cell" className="run-paired-cell"><span className="run-paired-narrow meta side-b font-semibold" aria-hidden="true">Right</span>{b}</div>
    <div role="cell" className="run-paired-result" data-change={change}>
      {result ? <span className="flex items-center gap-1"><result.Icon size={14} aria-hidden="true" /> {result.label}</span> : null}
    </div>
  </div>;
}

export function RunSetupPair({ setups, selected, profiles, workspace, workspaceEditing, simulated, onProfileChange, onExecutionChange, onTemporaryChange, onSwap }: {
  setups: Pair; selected: Record<Side, string>; profiles: RunProfileOption[]; workspace: string; workspaceEditing: boolean; simulated?: boolean;
  onProfileChange: (side: Side, key: string) => void; onExecutionChange: (side: Side, value: ExecutionSelection) => void;
  onTemporaryChange: (side: Side, value?: TemporarySetup) => void;
  onSwap: () => void;
}) {
  const aId = useId(), bId = useId(), autoLoadHint = useId();
  const [showTemporary, setShowTemporary] = useState(() => selectedVariations(setups).length > 0);
  const hasTemporary = selectedVariations(setups).length > 0;
  useEffect(() => { if (hasTemporary) setShowTemporary(true); }, [hasTemporary, selected.a, selected.b]);
  const [autoLoadModels, setAutoLoadModels] = useState(() => {
    try { return sessionStorage.getItem(AUTO_LOAD_MODELS) !== 'false'; } catch { return true; }
  });
  const shared = Boolean(selected.a && selected.a === selected.b);
  const repository = workspace.trim();
  const hasWorkspace = repository.startsWith('/');
  const autoLoad = autoLoadModels && !simulated && !workspaceEditing && hasWorkspace;
  const leftName = hasWorkspace ? setups.a.name : '';
  const rightName = hasWorkspace ? setups.b.name : '';
  const left = useExecutionCatalog({ profile: leftName, client: setups.a.client, workspace: repository, autoLoad });
  const right = useExecutionCatalog({ profile: shared ? '' : rightName, client: setups.b.client, workspace: repository, autoLoad });
  const catalogFor = (side: Side) => {
    const catalog = side === 'a' || shared ? left : right;
    if (hasWorkspace || !selected[side]) return catalog;
    return { ...catalog, message: 'Choose a repository to load models.' };
  };
  const a = useExecutionControls({ profile: leftName, client: setups.a.client, value: setups.a.execution, catalog: catalogFor('a'),
    side: 'Left', onChange: value => onExecutionChange('a', value) });
  const b = useExecutionControls({ profile: rightName, client: setups.b.client, value: setups.b.execution, catalog: catalogFor('b'),
    shared, side: 'Right', onChange: value => onExecutionChange('b', value) });
  const profileSelect = (side: Side, id: string) => {
    const profile = profiles.find(option => runProfileKey(option) === selected[side]);
    const detail = [profile?.surface?.toUpperCase(), profile?.rootMode ? `${profile.rootMode} root` : null, profile?.executionLocation, profile?.readiness].filter(Boolean).join(' · ');
    return <div className="min-w-0">
      <label htmlFor={id} className="sr-only">{side === 'a' ? 'First · left side of the report' : 'Second · right side of the report'}</label>
      <select id={id} className="input" value={selected[side]} aria-describedby={detail ? `${id}-details` : undefined} onChange={event => onProfileChange(side, event.target.value)}>
        <option value="">Choose a profile</option>
        {profiles.map(option => <option key={runProfileKey(option)} value={runProfileKey(option)}>{option.label ?? option.name}</option>)}
      </select>
      {profile?.comparisonDefaults ? <Button variant="ghost-link" onClick={() => {
        onProfileChange(side, selected[side]);
        if (profile.comparisonDefaults?.temporary) setShowTemporary(true);
      }}>Restore comparison settings</Button> : null}
      {detail ? profile?.ready ? <p id={`${id}-details`} className="sr-only">{detail}</p>
        : <p id={`${id}-details`} className="meta mt-1 wrap-anywhere">{detail}</p> : null}
    </div>;
  };
  function editVariation(side: Side, key: keyof TemporarySetup) {
    const current = setups[side].temporary;
    const label = side === 'a' ? 'Left' : 'Right';
    const change = (value: string) => {
      const next = { ...current, [key]: value || undefined };
      onTemporaryChange(side, Object.values(next).some(Boolean) ? next : undefined);
    };
    if (key === 'instructions') return <textarea className="input" rows={3} aria-label={`Extra instructions · ${label}`}
      value={current?.instructions ?? ''} onChange={event => change(event.target.value)} />;
    if (key === 'workflow') return <select className="input" aria-label={`Workflow guidance · ${label}`}
      value={current?.workflow ?? ''} onChange={event => change(event.target.value)}>
      <option value="">No preference</option><option value="solo">Work solo</option><option value="delegated">Ask to delegate</option>
    </select>;
    if (clientOf(setups[side]) !== 'codex') return <span className="hint">Unavailable for this client</span>;
    return <select className="input" aria-label={`Command output · ${label}`}
      value={current?.outputMode ?? ''} onChange={event => change(event.target.value)}>
      <option value="">No override</option><option value="conventional">Conventional</option><option value="compact">Compact</option>
    </select>;
  }
  const hasCodex = clientOf(setups.a) === 'codex' || clientOf(setups.b) === 'codex';
  const values: Record<Field, Record<Side, ReactNode>> = {
    profile: { a: profileSelect('a', aId), b: profileSelect('b', bId) },
    model: { a: a.model, b: b.model }, reasoningEffort: { a: a.effort, b: b.effort },
    permissionMode: { a: a.permission, b: b.permission }, route: { a: a.route ?? '—', b: b.route ?? '—' },
  };
  return <section className="panel p-0" aria-labelledby="profiles-heading">
    <div className="panel-head run-paired-panel-head">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 id="profiles-heading" tabIndex={-1} className="run-paired-title"><Columns2 size={16} aria-hidden="true" /> Two setups</h2>
        <p className="meta">Both tasks run in parallel.</p>
      </div>
      <Button variant="ghost-link" aria-label="Swap the two sides" onClick={onSwap}><ArrowLeftRight size={16} aria-hidden="true" /> Swap sides</Button>
    </div>
    <SetupGrid>
      {pairedFields(setups).map(({ id, label }) => <SetupRow key={id} label={label} a={values[id].a} b={values[id].b} change={changeFor(setups, id)} />)}
      <SetupRow label="Model catalogs" a={a.catalogControls} b={b.catalogControls} />
    </SetupGrid>
    {!simulated ? <details className="run-paired-note" open={showTemporary} onToggle={event => setShowTemporary(event.currentTarget.open)}>
      <summary className="text-ui font-medium cursor-pointer">Temporary changes</summary>
      <p className="hint my-2">Instructions and workflow guidance are appended to this task only. Profiles and project files stay unchanged. Check the report for what the agents actually did.</p>
      {hasCodex ? <p className="hint mb-2">Command output requires a project wrapper that reads XFX_OUTPUT_MODE in the Codex shell.</p> : null}
      <SetupGrid label="Temporary changes by side">{variations.filter(({ id }) => id !== 'outputMode' || hasCodex).map(({ id, label }) =>
        <SetupRow key={id} label={label} a={editVariation('a', id)} b={editVariation('b', id)} change={variationChange(setups, id)} />)}</SetupGrid>
    </details> : null}
    {!simulated ? <div className="run-paired-note flex flex-col gap-1">
      <label className="flex items-center gap-2 text-ui w-fit">
        <input type="checkbox" checked={autoLoadModels} aria-describedby={autoLoadHint} onChange={event => {
          const enabled = event.target.checked;
          setAutoLoadModels(enabled);
          if (!enabled) { left.cancelAutomatic(); right.cancelAutomatic(); }
          try { sessionStorage.setItem(AUTO_LOAD_MODELS, String(enabled)); } catch { /* Applies to this form when storage is disabled. */ }
        }} />
        Load models automatically in this tab
      </label>
      <p id={autoLoadHint} className="meta">Discovery starts the selected clients without sending a task. It may use sign-in, write native state, or run startup hooks.</p>
    </div> : null}
  </section>;
}

export function RunSetupDifferences({ request, profiles }: { request: RunRequest; profiles: Record<Side, string> }) {
  const [hideMatches, setHideMatches] = useState(false);
  const setup = (side: Side): Setup => ({ name: request[side], temporary: request.temporary?.[side], client: request.clients?.[side], execution: request.execution?.[side] ?? { reasoningEffort: request.advanced?.reasoningEffort } });
  const setups = { a: setup('a'), b: setup('b') };
  const shown = pairedFields(setups).filter(field => !hideMatches || changeFor(setups, field.id) !== 'same');
  function cell(side: Side, id: Field) {
    const current = setups[side];
    const fallback = id === 'route' ? (current.execution.model === 'auto' ? 'Default route' : '—')
      : id === 'permissionMode' && clientOf(current) === 'codex' ? 'Default permissions' : 'Profile default';
    return <span className="text-ui wrap-anywhere">{id === 'profile' ? profiles[side] : valueOf(current, id) ?? fallback}</span>;
  }
  return <section className="panel p-0" aria-labelledby="run-setup-differences">
    <div className="panel-head run-paired-panel-head">
      <h2 id="run-setup-differences" className="run-paired-title"><GitCompareArrows size={16} aria-hidden="true" /> Setup differences</h2>
      <label className="flex items-center gap-2 text-ui"><input type="checkbox" checked={hideMatches} onChange={event => setHideMatches(event.target.checked)} /> Hide matches</label>
    </div>
    <SetupGrid>{shown.map(({ id, label }) => <SetupRow key={id} label={label} a={cell('a', id)} b={cell('b', id)} change={changeFor(setups, id)} />)}
      {selectedVariations(setups).map(({ id, label }) => {
        const change = variationChange(setups, id);
        const value = (side: Side) => {
          const field = setups[side].temporary?.[id];
          return field ? id === 'instructions' ? 'Appended to task' : field : 'No override';
        };
        return hideMatches && change === 'same' ? null : <SetupRow key={id} label={label} a={value('a')} b={value('b')} change={change} />;
      })}
    </SetupGrid>
    {!shown.length && !selectedVariations(setups).some(({ id }) => variationChange(setups, id) === 'different') ? <p className="hint px-3 py-2">The listed settings match.</p> : null}
    <p className="meta run-paired-note">Requested settings. Profile defaults and client-specific controls may be unresolved until launch.</p>
  </section>;
}
