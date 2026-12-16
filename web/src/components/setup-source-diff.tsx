import { useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, CodeXml, Layers } from 'lucide-react';
import type { DiffLine, Side } from '@/api/types';
import { setupSides, type SetupProfiles } from './setup-comparison-layout';
import { ProfileTag } from './connection-map';
import { plural, sourcesFor, type Finding } from './setup-findings';
import { Dialog, DialogContent } from './ui/dialog';
import { Button } from './ui/button';

type Line = { a?: string; b?: string; changed: boolean; selected?: boolean; note?: string };

function aligned(lines: DiffLine[]) {
  const result: Line[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.kind === ' ' || line.kind === '~') {
      result.push({ note: line.text, changed: line.kind === '~' });
      i++;
      continue;
    }
    const a: string[] = [],
      b: string[] = [];
    while (lines[i]?.kind === '-') a.push(lines[i++]!.text);
    while (lines[i]?.kind === '+') b.push(lines[i++]!.text);
    for (let j = 0; j < Math.max(a.length, b.length); j++) result.push({ a: a[j], b: b[j], changed: true });
  }
  return result;
}

function compareText(a: string[], b: string[]) {
  const table = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--) {
      table[i]![j] = a[i] === b[j] ? 1 + table[i + 1]![j + 1]! : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
    }
  const lines: Line[] = [];
  let i = 0,
    j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      lines.push({ a: a[i++], b: b[j++], changed: false });
      continue;
    }
    const x = i,
      y = j;
    while ((i < a.length || j < b.length) && (i === a.length || j === b.length || a[i] !== b[j])) {
      if (i === a.length || (j < b.length && table[i]![j + 1]! > table[i + 1]![j]!)) j++;
      else i++;
    }
    for (let n = 0; n < Math.max(i - x, j - y); n++) {
      lines.push({ a: x + n < i ? a[x + n] : undefined, b: y + n < j ? b[y + n] : undefined, changed: true });
    }
  }
  return lines;
}

function LinePanel({
  lines,
  profiles,
  label,
  pasted = false,
}: {
  lines: Line[];
  profiles: SetupProfiles;
  label: string;
  pasted?: boolean;
}) {
  const changes = lines.flatMap((l, i) => (l.changed ? [i] : []));
  const selected = lines.findIndex((l) => l.selected);
  const [index, setIndex] = useState(selected < 0 ? 0 : changes.indexOf(selected));
  const [context, setContext] = useState(false);
  const viewport = useRef<HTMLDivElement>(null);
  const pos = Math.min(index, changes.length - 1);
  const hit = changes[pos] ?? Math.max(0, selected);
  const previous = pos < 0 ? changes.findLastIndex((i) => i < selected) : pos - 1;
  const next = pos < 0 ? changes.findIndex((i) => i > selected) : pos + 1;
  const numbers = { a: 0, b: 0 };
  useLayoutEffect(() => {
    const box = viewport.current,
      target = box?.querySelector<HTMLElement>('.target');
    if (box && target) box.scrollTop = target.offsetTop - (box.clientHeight - target.offsetHeight) / 2;
  }, [context, hit]);
  return (
    <section role="group" aria-label={label} className="source-lines">
      <div className="spread">
        <b>{pasted ? 'Text comparison' : 'Source comparison'}</b>
        {changes.length ? (
          <div className="tools">
            <Button size="icon" aria-label="Previous change" disabled={previous < 0} onClick={() => setIndex(previous)}>
              <ChevronUp size={16} />
            </Button>
            <small aria-live="polite">{pos < 0 ? plural(changes.length, 'change') : pos + 1 + ' / ' + changes.length}</small>
            <Button size="icon" aria-label="Next change" disabled={next < 0 || next >= changes.length} onClick={() => setIndex(next)}>
              <ChevronDown size={16} />
            </Button>
          </div>
        ) : (
          <small>{pasted ? 'No differences' : 'No verified changes'}</small>
        )}
      </div>
      <div className="codebox">
        <div className="duo codehead">
          {setupSides.map((side) =>
            pasted ? <b key={side}>Text {side.toUpperCase()}</b> : <ProfileTag profiles={profiles} side={side} key={side} />,
          )}
        </div>
        <div className="synced" tabIndex={0} ref={viewport}>
          {lines.map((l, i) => {
            const cells = setupSides.map((side) => (l[side] == null ? null : ++numbers[side]));
            if (lines.length > 5 && !context && Math.abs(i - hit) > 2) return null;
            return (
              <div key={i} className={'duo coderow' + (l.changed ? ' changed' : '') + (hit === i ? ' target' : '')}>
                {l.note != null ? (
                  <code className="col-span-2 p-2">{l.note}</code>
                ) : (
                  setupSides.map((side, j) => (
                    <div key={side} data-side={side}>
                      <small>{cells[j]}</small>
                      <code>{l[side] ?? '—'}</code>
                    </div>
                  ))
                )}
              </div>
            );
          })}
        </div>
      </div>
      <div className="spread">
        <small>{pasted ? 'Line numbers in your excerpts' : 'Numbered by displayed entry, not by file line.'}</small>
        {lines.length > 5 && <Button onClick={() => setContext(!context)}>{context ? 'Less context' : 'Show all context'}</Button>}
      </div>
    </section>
  );
}

const maxLines = 500,
  maxCharacters = 30000;
function Scratchpad({ profiles }: { profiles: SetupProfiles }) {
  const [inputs, setInputs] = useState({ a: '', b: '' });
  const [lines, setLines] = useState<Line[]>();
  const [error, setError] = useState(false);
  function compare() {
    const split = (s: string) => (s ? s.split('\n') : []);
    const a = split(inputs.a),
      b = split(inputs.b);
    if (Math.max(a.length, b.length) > maxLines || Math.max(inputs.a.length, inputs.b.length) > maxCharacters) {
      setError(true);
      return;
    }
    setLines(compareText(a, b));
  }
  return (
    <DialogContent title="Compare text" className="comparison comparison-dialog">
      <p>Paste two excerpts to see the exact changes. Closing this window clears them. They stay out of history and exports.</p>
      <div className="duo">
        {setupSides.map((side) => (
          <label key={side}>
            Text {side.toUpperCase()}
            <textarea
              className="input font-mono"
              rows={7}
              value={inputs[side]}
              spellCheck={false}
              onChange={(e) => {
                setInputs({ ...inputs, [side]: e.target.value });
                setLines(undefined);
                setError(false);
              }}
            />
          </label>
        ))}
      </div>
      <small>Up to 500 lines and 30,000 characters per side.</small>
      {error && <p role="alert">Use 500 lines and 30,000 characters or fewer on each side. Nothing was compared.</p>}
      <div className="tools">
        <Button variant="primary" onClick={compare}>
          Compare text
        </Button>
        <Button
          onClick={() => {
            setInputs({ a: 'model = small\neffort = medium\nsearch = off', b: 'model = small\neffort = high\nsearch = on' });
            setLines(undefined);
            setError(false);
          }}
        >
          Try example
        </Button>
      </div>
      {lines && <LinePanel pasted profiles={profiles} lines={lines} label="Pasted text differences" />}
    </DialogContent>
  );
}

export function SourceDiff({ row, rows, profiles, raw }: { row: Finding; rows: Finding[]; profiles: SetupProfiles; raw: boolean }) {
  const [open, setOpen] = useState(false);
  const diff = row.kind === 'content' && row.item.detail.diff;
  if (!raw && !diff) return null;
  const lines = diff
    ? aligned(diff)
    : rows
        .filter((r) => r.group === row.group && r.scope === row.scope)
        .map((r) => ({
          a: r.name + ' = ' + r.values.a,
          b: r.name + ' = ' + r.values.b,
          selected: r === row,
          changed: r.filter === 'different',
        }));
  return (
    <>
      <LinePanel label={'Differences in ' + row.name} profiles={profiles} lines={lines} />
      {diff && <p className="hint">Only recorded changes are available here. The original file can contain more lines.</p>}
      {raw && (
        <>
          <Button onClick={() => setOpen(true)}>
            <CodeXml size={16} />
            Compare pasted text
          </Button>
          <Dialog open={open} onOpenChange={setOpen}>
            {open && <Scratchpad profiles={profiles} />}
          </Dialog>
        </>
      )}
    </>
  );
}

export function Lineage({
  row,
  rows,
  profiles,
  project,
  expert,
}: {
  row: Finding;
  rows: Finding[];
  profiles: SetupProfiles;
  project: boolean;
  expert: boolean;
}) {
  const [expanded, setExpanded] = useState(expert);
  const related =
    row.kind === 'content'
      ? rows.filter(
          (r) => r.group === row.group && r.name === row.name && r.kind === 'content' && r.item.category === row.item.category,
        )
      : [row];
  function scopes(r: Finding, side: Side) {
    if (r.kind === 'content') return sourcesFor(r, side).map((s) => s.scope);
    if (r.kind === 'source') return r.side === side ? [r.scope] : [];
    return r.sources[side].map((s) => s.scope);
  }
  const names = new Set(['User', 'Profile', ...related.flatMap((r) => setupSides.flatMap((s) => scopes(r, s))), 'Project', 'Session']);
  function describe(scope: string, side: Side) {
    if (scope === 'Session') return 'Not measured';
    const matches = related.filter((r) => scopes(r, side).includes(scope));
    if (!matches.length) return scope === 'Project' && !project ? 'Not included' : 'Not observed';
    return row.kind === 'content' && !row.item.detail.evidence
      ? matches.map((r) => r.values[side]).join(' · ')
      : plural(scopes(row, side).filter((s) => s === scope).length, 'record');
  }
  return (
    <details className="layers" open={expanded} onToggle={(e) => setExpanded(e.currentTarget.open)}>
      <summary>
        <Layers size={16} />
        Where can this come from?
      </summary>
      {expanded && (
        <>
          <div className="lineage">
            <small>Source</small>
            {setupSides.map((side) => (
              <b key={side} data-side={side}>
                {profiles[side].name}
              </b>
            ))}
          </div>
          {[...names].map((scope) => (
            <div className="lineage" key={scope}>
              <span>{scope}</span>
              {setupSides.map((side) => (
                <span key={side}>{describe(scope, side)}</span>
              ))}
            </div>
          ))}
          <small>
            These are observed sources. A project rule or session choice may override a setting. The order here does not establish which
            one wins.
          </small>
        </>
      )}
    </details>
  );
}
