import type { ExecutionSelection, ReviewTaskOptions } from '@/api/types';
import { ExecutionFields } from '@/components/ExecutionFields';

export type ReviewerDraft = { key: number; profileKey: string; cwd: string; execution: ExecutionSelection };

export const MAX_REVIEWERS = 4;
export const profileKey = (item: ReviewTaskOptions['profiles'][number]) => item.client ? `${item.client}:${item.name}` : item.name;
export const matchesProfile = (workspace: ReviewTaskOptions['workspaces'][number], profile: ReviewTaskOptions['profiles'][number] | undefined) =>
  (!workspace.profile || workspace.profile === profile?.name) && (!workspace.client || workspace.client === (profile?.client ?? 'codex'));

const workspacesFor = (options: ReviewTaskOptions, key: string) =>
  options.workspaces.filter(item => matchesProfile(item, options.profiles.find(profile => profileKey(profile) === key)));

/** Suggests an unused profile and workspace, so reviewers can run together when the setup allows it. */
export function nextReviewer(options: ReviewTaskOptions, chosen: { profileKey: string; cwd: string }[], key: number): ReviewerDraft {
  const ready = options.profiles.filter(item => item.ready);
  const profile = ready.find(item => !chosen.some(row => row.profileKey === profileKey(item))) ?? ready[0] ?? options.profiles[0];
  const selected = profile ? profileKey(profile) : '';
  const available = workspacesFor(options, selected).filter(item => item.available);
  const workspace = available.find(item => !chosen.some(row => row.cwd === item.path)) ?? available[0];
  return { key, profileKey: selected, cwd: workspace?.path ?? '', execution: {} };
}

export const reviewerRequest = (options: ReviewTaskOptions, draft: Omit<ReviewerDraft, 'key'>) => {
  const selected = options.profiles.find(item => profileKey(item) === draft.profileKey);
  return { profile: selected?.name ?? '', execution: draft.execution, ...(selected?.client ? { client: selected.client } : {}),
    ...(draft.cwd ? { cwd: draft.cwd } : {}) };
};

export function ReviewerFields({ idPrefix, options, value, disabled, onChange }: {
  idPrefix: string; options: ReviewTaskOptions; value: Omit<ReviewerDraft, 'key'>; disabled: boolean;
  onChange: (value: Omit<ReviewerDraft, 'key'>) => void;
}) {
  const selected = options.profiles.find(item => profileKey(item) === value.profileKey);
  return <>
    <div className="review-profile-fields">
      <div><label htmlFor={`${idPrefix}-profile`} className="field-label">Profile</label>
        <select id={`${idPrefix}-profile`} className="input font-mono" value={value.profileKey} disabled={disabled}
          onChange={event => onChange({ profileKey: event.target.value, execution: {},
            cwd: workspacesFor(options, event.target.value).find(item => item.available)?.path ?? '' })}>
          {options.profiles.map(item => <option key={profileKey(item)} value={profileKey(item)}>{item.label ?? item.name}{item.ready ? '' : ` · ${item.readiness}`}</option>)}
        </select></div>
      <div><label htmlFor={`${idPrefix}-cwd`} className="field-label">Workspace</label>
        <select id={`${idPrefix}-cwd`} className="input font-mono" value={value.cwd} disabled={disabled}
          onChange={event => onChange({ ...value, cwd: event.target.value, execution: {} })}>
          <option value="">Profile default workspace</option>
          {workspacesFor(options, value.profileKey).map(item => <option key={`${item.profile ?? ''}:${item.path}`} value={item.path} disabled={!item.available}>{item.path}{item.available ? '' : ' · unavailable'}</option>)}
        </select></div>
    </div>
    <ExecutionFields profile={selected?.name ?? ''} client={selected?.client} workspace={value.cwd} allowPermissionMode={false}
      value={value.execution} disabled={disabled} onChange={execution => onChange({ ...value, execution })} />
  </>;
}
