import { FileText } from 'lucide-react';
import { Link } from 'react-router';
import type { SetupComparison, SetupSourceItem, SetupItem } from '@/api/types';
import { Disclosure } from '@/components/controls';
import { InventoryCoverage, SourceDetails, setupInspectHref, setupLabel } from '@/components/setup-inventory';
import { ProfileIdentity, SetupReadingCoverage, setupSides as sides, type SetupProfiles } from '@/components/setup-comparison-layout';

import type { Finding } from './setup-findings';
import { ComparisonBadge } from './badges';
import { DiffBlock } from './diff';
import { cn } from '@/lib/cn';

type Inventories = NonNullable<SetupComparison['separate']>;
export function SetupComparisonCoverage({
  inventories,
  profiles,
  readAt,
  repo,
}: {
  inventories: Inventories;
  profiles: SetupProfiles;
  readAt: string;
  repo: string;
}) {
  const partial = sides.some((side) => inventories[side].status !== 'present');
  return (
    <SetupReadingCoverage partial={partial}>
      <p className="text-ui">{inventories.reason}</p>
      <p className="hint">{readAt} · Current local sources</p>
      <p className="hint">“Not observed” means this read returned no evidence of the skill name for that profile.</p>
      {sides.map((side) => (
        <section key={side} className="flex flex-col gap-2 min-w-0" aria-label={`${setupLabel(profiles[side])} coverage`}>
          <ProfileIdentity profile={profiles[side]} side={side} />
          <InventoryCoverage inventory={inventories[side]} />
          <Link to={setupInspectHref(profiles[side], repo)}>Inspect {setupLabel(profiles[side])}</Link>
        </section>
      ))}
    </SetupReadingCoverage>
  );
}

export function InventoryEvidence({ row, profiles }: { row: Exclude<Finding, { kind: 'content' }>; profiles: SetupProfiles }) {
  return (
    <section className="setup-compare-inspector-side" aria-label="Source locations">
      <h3 className="text-ui font-semibold">Source locations</h3>
      {row.kind === 'skill' ? (
        sides.map((side) => (
          <div key={side} className="flex flex-col gap-2">
            <h4 className="hint font-semibold">{setupLabel(profiles[side])}</h4>
            {row.sources[side].length ? (
              row.sources[side].map((item) => <InspectorSource key={item.id} item={item} />)
            ) : (
              <p className="hint">Not observed</p>
            )}
          </div>
        ))
      ) : (
        <div className="flex flex-col gap-2">
          <h4 className="hint font-semibold">{setupLabel(profiles[row.side])}</h4>
          <InspectorSource item={row.item} />
        </div>
      )}
    </section>
  );
}

function InspectorSource({ item }: { item: SetupSourceItem }) {
  return (
    <div className="flex flex-col gap-1 min-w-0">
      {item.sources.map((source, index) => (
        <div key={index} className="flex items-start gap-2 min-w-0">
          <FileText size={14} className="mt-0.5 shrink-0 muted" aria-hidden="true" />
          <div className="min-w-0">
            <p className="hint font-mono wrap-anywhere">{source.where}</p>
            <p className="hint">
              {source.scope} · {source.status}
            </p>
          </div>
        </div>
      ))}
      <Disclosure label={`Inspect ${item.name} source`} expandedLabel={`Hide ${item.name} source`}>
        <SourceDetails item={item} />
      </Disclosure>
    </div>
  );
}

export function ContentEvidence({ item, a, b }: { item: SetupItem; a: string; b: string }) {
  return (
    <>
      <p className="hint wrap-anywhere">{item.detail.note}</p>
      {item.actions.packageHref || item.actions.copy ? (
        <div className="flex flex-wrap gap-2">
          {item.actions.packageHref ? (
            <Link className="btn" to={item.actions.packageHref}>
              Open package files
            </Link>
          ) : null}
          {item.actions.copy ? (
            <Link className="btn" to={item.actions.copy.href}>
              {item.actions.copy.label}
            </Link>
          ) : null}
        </div>
      ) : null}
      {item.detail.evidence ? (
        <Disclosure label="Inspect source evidence" expandedLabel="Hide source evidence">
          <div className="flex flex-col gap-4">
            {item.detail.evidence.map((record) => (
              <section
                key={record.id}
                className="flex flex-col gap-2 border-t pt-3"
                style={{ borderColor: 'var(--color-divider)' }}
                aria-label={`${record.name} · ${record.scope}`}
              >
                <h3 className="text-ui font-semibold">
                  {record.name} · {record.scope}
                </h3>
                <div className="flex flex-wrap items-center gap-2">
                  <ComparisonBadge label={record.label} exactState={record.exactState} />
                  <span className="text-ui">{record.exactText}</span>
                </div>
                {record.reason ? <p className="text-ui">{record.reason}</p> : null}
                {record.detail.values?.map((box) => (
                  <p
                    key={box.side}
                    className={cn(
                      'text-ui whitespace-pre-wrap wrap-anywhere',
                      record.label === 'different' ? (box.side === 'a' ? 'side-a' : 'side-b') : 'muted',
                    )}
                  >
                    <span className="font-semibold">{box.label}</span>: <span className="font-mono">{box.value}</span>
                  </p>
                ))}
                {record.detail.diff ? (
                  <DiffBlock lines={record.detail.diff} a={a} b={b} label={`Differences in ${record.name}`} />
                ) : null}
                <dl>
                  <SetupSources sources={record.detail.sources} a={a} b={b} />
                  {record.detail.facts
                    .filter((fact) => fact.label.startsWith('Cache aliases'))
                    .map((fact) => (
                      <div key={fact.label} className="text-ui wrap-anywhere">
                        <dt className="font-medium">{fact.label}</dt>
                        <dd className="muted">{fact.value}</dd>
                      </div>
                    ))}
                </dl>
              </section>
            ))}
          </div>
        </Disclosure>
      ) : null}
      {item.detail.sources.length || item.detail.facts.length ? (
        <Disclosure label="Where it’s set and what we know" expandedLabel="Hide where it’s set">
          <dl className="flex flex-col gap-2 text-ui">
            <SetupSources sources={item.detail.sources} a={a} b={b} />
            {item.detail.facts.map((fact) => (
              <div key={fact.label}>
                <dt className="font-medium">{fact.label}</dt>
                <dd className="muted">{fact.value}</dd>
              </div>
            ))}
          </dl>
        </Disclosure>
      ) : null}
      {item.actions.guidance?.length ? (
        <Disclosure label="How to set this up in Codex" expandedLabel="Hide setup steps">
          <ol className="list-decimal pl-5 text-ui flex flex-col gap-1">
            {item.actions.guidance.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
        </Disclosure>
      ) : null}
    </>
  );
}

function SetupSources({ sources, a, b }: { sources: SetupItem['detail']['sources']; a: string; b: string }) {
  return (
    <>
      {sources.map((source, index) => (
        <div key={`${source.side}|${source.where}|${index}`} className="text-ui wrap-anywhere">
          <dt className="font-medium">
            {source.side === 'a' ? a : source.side === 'b' ? b : `${a} and ${b}`} · {source.scope}
          </dt>
          <dd className="muted">
            <span className="font-mono">{source.where}</span> · {source.status}
          </dd>
        </div>
      ))}
    </>
  );
}
