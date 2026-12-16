import { useId, type ReactNode } from 'react';
import { Asterisk, BookOpen, Brain, ChevronDown, ChevronRight, FileText, Layers, Plug, SlidersHorizontal, Terminal, TriangleAlert, Wrench } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { ProfileClient, Side } from '@/api/types';
import { setupClientLabels, type SetupSelection } from '@/components/setup-inventory';


export const setupSides = ['a', 'b'] satisfies Side[];
export type SetupProfiles = Record<Side, SetupSelection>;

export const categoryIcons: Record<string, LucideIcon> = {
  skills: Layers, settings: SlidersHorizontal, instructions: BookOpen, integrations: Plug, tools: Wrench, memory: Brain,
};
const clientIcons: Record<ProfileClient, LucideIcon> = { codex: Terminal, 'claude-code': Asterisk, copilot: Terminal };

export function SetupCategoryGroup({ category, label, description, open, onToggle, children }: {
  category: string; label: string; description: ReactNode; open: boolean; onToggle: () => void; children: ReactNode;
}) {
  const bodyId = useId();
  const Icon = categoryIcons[category] ?? FileText;
  return <section className="setup-compare-group" aria-label={label}>
    <h3><button className="setup-compare-category" type="button" aria-expanded={open} aria-controls={bodyId} onClick={onToggle}>
      <span className="flex items-center gap-2 font-semibold"><ChevronRight className="setup-compare-chevron" size={14} aria-hidden="true" /><Icon className="setup-compare-category-icon" size={16} aria-hidden="true" />{label}</span>
      <span className="hint text-right">{description}</span>
    </button></h3>
    <div id={bodyId} hidden={!open}>{open ? children : null}</div>
  </section>;
}

export function ProfileIdentity({ profile, side }: { profile: SetupSelection; side: Side }) {
  const Icon = clientIcons[profile.client];
  return <span className="setup-compare-identity flex items-center gap-2 min-w-0" data-side={side}>
    <span className="setup-compare-mark" data-side={side}><Icon size={15} aria-hidden="true" /></span>
    <span className="min-w-0 wrap-anywhere"><strong className="block text-ui font-semibold">{profile.name}</strong>
      <span className="block hint">{side === 'a' ? 'Left' : 'Right'} · {setupClientLabels[profile.client]}</span></span>
  </span>;
}

export function SetupReadingCoverage({ partial, children }: { partial?: boolean; children: ReactNode }) {
  return <details className="setup-compare-coverage"
    onBlur={event => {
      if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
    }}
    onKeyDown={event => {
      if (event.key === 'Escape' && event.currentTarget.open) {
        event.stopPropagation();
        event.currentTarget.open = false;
        event.currentTarget.querySelector('summary')?.focus();
      }
    }}>
    <summary className="btn">
      {partial ? <TriangleAlert className="setup-coverage-warning" size={16} aria-hidden="true" /> : null}
      Reading limits <ChevronDown size={14} aria-hidden="true" />
    </summary>
    <div className="setup-compare-coverage-body panel flex flex-col gap-3" role="region" aria-label="Reading limits" tabIndex={0}>{children}</div>
  </details>;
}

export type SetupResultFocus = { name: string; group: string; scope: string };
