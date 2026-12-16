import { useLayoutEffect, useRef } from 'react';
import { BookOpen, ChevronLeft, ChevronRight, CodeXml, Lightbulb, Maximize2, Minimize2, ScanSearch } from 'lucide-react';
import { ComparisonBadge } from './badges';
import { setupLabel } from './setup-inventory';
import { ProfileTag } from './connection-map';
import { ContentEvidence, InventoryEvidence } from './setup-comparison-inventory';
import { setupSides, type SetupProfiles } from './setup-comparison-layout';
import { impact, missingBoth, only, status, type Finding } from './setup-findings';
import { MarkButtons, type Review } from './setup-review';
import { Lineage, SourceDiff } from './setup-source-diff';
import { Button } from './ui/button';

function summary(row: Finding, profiles: SetupProfiles) {
  const owner = only(row);
  const name = (side: 'a' | 'b') => (profiles.a.name === profiles.b.name ? setupLabel(profiles[side]) : profiles[side].name);
  if (missingBoth(row)) return 'Neither profile lists this file.';
  if (row.kind === 'source') return row.title + ' belongs to ' + name(row.side) + '.';
  if (row.kind === 'skill')
    return owner ? 'We saw this skill name only in ' + name(owner) + '.' : 'Both profiles list this skill name.';
  if (row.filter === 'cannot-compare') return 'We couldn’t verify ' + row.title + '.';
  if (row.filter === 'not-applicable') return 'This item doesn’t apply here.';
  if (row.filter === 'same') return row.title + ' matches in the sources we checked.';
  if (owner && row.group === 'settings' && row.title !== row.name && row.scope === 'Profile')
    return 'Only ' + name(owner) + ' sets ' + row.title.toLowerCase() + ' at the profile level.';
  if (owner) return 'Only ' + name(owner) + ' lists ' + row.title + ' here.';
  if (row.group === 'skills') return 'The skill packages differ.';
  if (row.group === 'instructions') return 'The instruction files differ.';
  if (row.group === 'integrations') return 'The integration records differ.';
  return row.title + ' differs between these profiles.';
}

export type InspectorProps = {
  rows: Finding[];
  list: Finding[];
  current?: Finding;
  profiles: SetupProfiles;
  review: Review;
  raw: boolean;
  setRaw: (raw: boolean) => void;
  level: string;
  project: boolean;
  step: (row: Finding) => void;
  widen?: () => void;
  wide?: boolean;
  tour?: boolean;
  close?: () => void;
};
export function Inspector({
  rows,
  list,
  current: row,
  profiles,
  review,
  raw,
  setRaw,
  level,
  project,
  step,
  widen,
  wide,
  tour,
  close,
}: InspectorProps) {
  const content = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (content.current) content.current.scrollTop = 0;
  }, [row, raw]);
  if (!row)
    return (
      <div className="empty">
        <h2>No item selected</h2>Clear the filters or choose a category to see details.
      </div>
    );
  const i = list.indexOf(row),
    prev = list[i - 1],
    next = list[i + 1];
  const guided = level === 'Guided' || tour,
    expert = level === 'Expert';
  const evidence =
    row.kind === 'content' ? (
      <ContentEvidence item={row.item} a={profiles.a.name} b={profiles.b.name} />
    ) : (
      <InventoryEvidence row={row} profiles={profiles} />
    );
  const item = row.kind === 'content' ? row.item : null;
  return (
    <>
      {tour && (
        <div className="progress">
          {list.map((r, j) => (
            <button key={r.id} aria-pressed={i === j} aria-label={'Example ' + (j + 1) + ', ' + r.title} onClick={() => step(r)} />
          ))}
        </div>
      )}
      <div className="spread inspector-tools">
        <div className="tabs" role="group" aria-label="Inspector view">
          <button aria-pressed={!raw} onClick={() => setRaw(false)}>
            <BookOpen size={16} />
            Explain
          </button>
          <button aria-pressed={raw} onClick={() => setRaw(true)}>
            <CodeXml size={16} />
            Sources
          </button>
        </div>
        {widen && (
          <Button size="icon" aria-label="Widen inspector" aria-pressed={wide} onClick={widen}>
            {wide ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
          </Button>
        )}
      </div>
      <div ref={content} className="detailmain" role="region" aria-label="Selected item evidence" tabIndex={0}>
        <div className="spread">
          <h2 className="hint" tabIndex={-1} aria-live="polite">
            {row.name}
          </h2>
          {item && !missingBoth(row) ? <ComparisonBadge label={item.label} exactState={item.exactState} /> : <small>{status(row)}</small>}
        </div>
        <p className="meta">{item ? item.category + ' · ' + item.scope : row.scope}</p>
        <p className="explanation">{summary(row, profiles)}</p>
        {item?.reason && <p>{item.reason}</p>}
        {!raw && (
          <div className="duo lens">
            {setupSides.map((side) => (
              <div key={side} className="setup-compare-evidence-side" data-side={side}>
                <ProfileTag side={side} profiles={profiles} />
                {guided && (
                  <span className="layer-art" aria-hidden="true">
                    <i />
                    <i />
                    <i />
                  </span>
                )}
                <div className={row.filter === 'different' ? 'value side-' + side : 'value muted'}>{row.values[side]}</div>
              </div>
            ))}
          </div>
        )}
        <SourceDiff key={'diff:' + row.id} row={row} rows={rows} profiles={profiles} raw={raw} />
        <section className="impact">
          <b>
            <Lightbulb size={16} />
            What this could change
          </b>
          <p>{impact(row)}</p>
          <div className="hint">
            <ScanSearch size={16} />
            <span>{missingBoth(row) ? 'No file to compare' : item?.exactText ?? (row.kind === 'skill' ? 'Exact names only' : 'Separate source')}</span>
          </div>
        </section>
        <Lineage key={row.id + level} row={row} rows={rows} profiles={profiles} project={project} expert={expert} />
        <MarkButtons review={review} row={row} />
        <div key={'evidence:' + row.id} className="evidence">
          {guided && !raw ? (
            <details>
              <summary>More about this finding</summary>
              {evidence}
            </details>
          ) : (
            evidence
          )}
        </div>
      </div>
      <div className="stepbar spread">
        <small>
          {i + 1} of {list.length} {tour ? 'examples' : 'items'}
        </small>
        <div className="tools">
          <Button size="icon" aria-label="Previous item" disabled={!prev} onClick={() => prev && step(prev)}>
            <ChevronLeft size={16} />
          </Button>
          {tour && !next ? (
            <Button variant="primary" onClick={close}>
              Finish
            </Button>
          ) : (
            <Button aria-label="Next item" disabled={!next} onClick={() => next && step(next)}>
              Next <ChevronRight size={16} />
            </Button>
          )}
        </div>
      </div>
    </>
  );
}
