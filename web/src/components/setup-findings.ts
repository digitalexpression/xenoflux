import type { ComparisonLabel, SetupComparison, SetupItem, SetupSourceItem, Side } from '@/api/types';

export type Result = ComparisonLabel | 'missing' | 'matches' | 'one-side' | 'other';
export type Finding = {
  id: string;
  group: string;
  name: string;
  title: string;
  scope: string;
  filter: Result;
  values: Record<Side, string>;
} & (
  | { kind: 'content'; item: SetupItem }
  | { kind: 'skill'; sources: Record<Side, SetupSourceItem[]> }
  | { kind: 'source'; item: SetupSourceItem; side: Side }
);
export type FindingGroup = { id: string; label: string; rows: Finding[] };
export const categories = new Map([
  ['settings', 'Settings'],
  ['instructions', 'Instructions'],
  ['skills', 'Skills'],
  ['integrations', 'Integrations'],
  ['memory', 'Memory'],
  ['tools', 'Tools'],
]);
export const labels = {
  all: 'All items',
  different: 'Different',
  same: 'Same',
  'cannot-compare': 'Could not compare',
  'not-applicable': 'Not applicable',
  missing: 'Missing from both',
  matches: 'Name matches',
  'one-side': 'One side observed',
  other: 'Other records',
};
export function plural(n: number, noun: string, multiple = noun + 's') {
  return n + ' ' + (n === 1 ? noun : multiple);
}
export function status(row: Finding) {
  if (row.kind === 'skill') return row.filter === 'matches' ? 'Name match' : 'Seen on one side';
  if (row.kind === 'source') return row.item.status === 'missing' ? 'Missing source' : 'Source record';
  return labels[row.filter];
}
export function only(row: Finding) {
  if (row.kind === 'skill') return !row.sources.b.length ? 'a' : !row.sources.a.length ? 'b' : null;
  if (row.kind === 'source') return row.side;
  // An integration groups several records under one 'changed' state; its evidence keeps the direction.
  const states = row.item.detail.evidence?.map((r) => r.exactState) ?? [row.item.exactState];
  if (!states.length) return null;
  return states.every((s) => s === 'added') ? 'b' : states.every((s) => s === 'removed') ? 'a' : null;
}
export function compactValue(row: Finding, side: Side) {
  const value = row.values[side];
  if (row.kind !== 'content' || (!value.includes('\n') && value.length < 65)) return value;
  const lines = row.item.detail.diff?.filter((l) => l.kind === (side === 'a' ? '-' : '+')).length;
  return lines ? plural(lines, 'changed line') : 'See details';
}
export function sourcesFor(row: Extract<Finding, { kind: 'content' }>, side: Side) {
  return (row.item.detail.evidence ?? [row.item]).flatMap((r) => r.detail.sources.filter((s) => s.side === side || s.side === 'both'));
}
const notRead = new Set(['unreadable', 'unsafe', 'unavailable', 'unsupported', 'denied', 'unknown', 'couldn’t be read', 'not known']);
/** Whether a source status means its contents were read, could not be read, or were not there. */
export function reading(status: string) {
  const key = status.toLowerCase();
  return key === 'missing' ? 'missing' : notRead.has(key) ? 'unread' : 'read';
}
export function observed(row: Finding, side: Side) {
  if (row.kind === 'skill') return row.sources[side].some((s) => reading(s.status) === 'read');
  if (row.kind === 'source') return row.side === side && reading(row.item.status) === 'read';
  return (
    sourcesFor(row, side).some((s) => reading(s.status) === 'read') ||
    (!row.item.detail.evidence &&
      !row.item.detail.sources.length &&
      ['same', 'different'].includes(row.filter) &&
      (!only(row) || only(row) === side))
  );
}

const settings = new Map([
  [
    'approval_policy',
    [
      'Permission requests',
      'You may be asked to approve a command at a different point. The rules in the running session still apply.',
    ],
  ],
  ['sandbox_mode', ['File access rules', 'A task that writes a file may need permission or a different folder.']],
  ['model', ['Model', 'The assistant may start with a different model. A session can choose another one.']],
  [
    'model_reasoning_effort',
    ['Reasoning effort', 'How hard the profile asks the model to think before answering. This can affect how long you wait.'],
  ],
  ['plan_mode_reasoning_effort', ['Planning effort', 'This can change how much thought goes into a plan before work begins.']],
  ['web_search', ['Web search', 'An answer may use saved web results or look up newer information.']],
  ['effortLevel', ['Effort level', 'This can change how much effort the assistant spends on a task.']],
  ['model_provider', ['Model provider', 'Which service the profile asks to run the model.']],
  ['notify', ['Notifications', 'You may see different alerts when work finishes.']],
  ['cli_auth_credentials_store', ['Sign-in storage', 'Where the command-line app should save your sign-in details.']],
  ['config.toml', ['Codex settings file', 'Several defaults may change together. Look at the individual settings to see which ones.']],
]);
const impacts = new Map([
  ['settings', 'This can change the defaults the assistant starts with. A project can supply its own choices.'],
  ['instructions', 'Two assistants given the same task may follow different instructions, like which checks to run.'],
  ['skills', 'A request to use this skill may follow different steps or use different supporting files.'],
  ['integrations', 'A task that needs this connection may need extra setup. A cached copy doesn’t prove the connection works.'],
  ['memory', 'This can affect which preferences the assistant remembers between conversations.'],
  ['tools', 'The assistant may have different ways to complete a task.'],
]);
function absent(item: SetupItem) {
  return item.label === 'same' && item.detail.sources.length > 0 && item.detail.sources.every((s) => s.status === 'missing');
}
export function missingBoth(row: Finding) {
  return row.filter === 'missing';
}
export function impact(row: Finding) {
  if (missingBoth(row)) return 'Neither check supplies a rule here. Another source may still do so.';
  if (row.filter === 'cannot-compare') return 'Check the source before acting. The unread parts could change the result.';
  if (row.filter === 'not-applicable') return 'This item falls outside the comparison.';
  if (row.filter === 'same') return 'These sources agree. Project rules or session choices can still lead to different behavior.';
  if (row.kind === 'skill')
    return row.filter === 'matches'
      ? 'Check the instructions on both sides before switching profiles. The files and behavior may differ.'
      : 'A request that uses this skill by name may need a different helper on the other side.';
  if (row.kind === 'source') return 'Each client has its own settings and files. Read this source separately.';
  return (
    (row.group === 'settings' && settings.get(row.name)?.[1]) || impacts.get(row.group) || 'Check the source for how this item is used.'
  );
}
const priorities = [...Array.from(settings.keys()).slice(0, 7), 'AGENTS.md', 'CLAUDE.md', 'copilot-instructions.md'];
export function rank(row: Finding) {
  const key = priorities.indexOf(row.name);
  const priority = key >= 0 ? key : 10 + [...impacts.keys()].indexOf(row.group);
  return priority + (['different', 'matches'].includes(row.filter) ? 0 : ['cannot-compare', 'one-side'].includes(row.filter) ? 30 : 60);
}

function value(item: SetupItem, side: Side) {
  if (item.detail.sources.some((s) => s.side === side && s.status === 'missing')) return 'Missing';
  if (item.category === 'setting' && item.exactState === (side === 'a' ? 'added' : 'removed')) return 'Not set here';
  const box = item.detail.values?.find((v) => v.side === side);
  if (box) return box.value;
  if (item.exactState === (side === 'a' ? 'added' : 'removed')) return 'Not present';
  const lines = item.detail.diff?.filter((line) => line.kind === (side === 'a' ? '-' : '+')).length;
  if (lines) return plural(lines, 'changed line');
  return item.detail.sources.find((r) => r.side === side || r.side === 'both')?.status ?? 'Not known';
}

function skillRows(a: SetupSourceItem[], b: SetupSourceItem[]): Finding[] {
  const names = new Map<string, Record<Side, SetupSourceItem[]>>();
  for (const side of ['a', 'b'] as const) {
    for (const item of side === 'a' ? a : b) {
      if (item.status === 'missing') continue;
      const sources = names.get(item.name) ?? { a: [], b: [] };
      sources[side].push(item);
      names.set(item.name, sources);
    }
  }
  return [...names]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, sources]) => {
      const count = (side: Side) => (sources[side].length ? plural(sources[side].length, 'source') : 'Not observed');
      return {
        kind: 'skill',
        id: JSON.stringify(['skill', name]),
        group: 'skills',
        name,
        title: name,
        scope: '',
        sources,
        filter: sources.a.length && sources.b.length ? 'matches' : 'one-side',
        values: { a: count('a'), b: count('b') },
      };
    });
}

export function findings(data: SetupComparison): FindingGroup[] {
  const separate = data.separate;
  if (!separate)
    return data.groups.map(({ id, label, items }) => ({
      id,
      label,
      rows: items.map((item) => ({
        kind: 'content',
        id: item.id,
        name: item.name,
        group: id,
        scope: item.scope,
        filter: absent(item) ? 'missing' : item.label,
        item,
        title: id === 'settings' ? (settings.get(item.name)?.[0] ?? item.name) : item.name,
        values: { a: value(item, 'a'), b: value(item, 'b') },
      })),
    }));
  const groups = new Map([...separate.a.groups, ...separate.b.groups].map((g) => [g.id, g.label]));
  return [...groups].map(([id, label]) => {
    const items = (side: Side) => separate[side].groups.find((g) => g.id === id)?.items ?? [];
    const rows =
      id === 'skills'
        ? skillRows(items('a'), items('b'))
        : (['a', 'b'] as const).flatMap((side) =>
            items(side).map(
              (item): Finding => ({
                kind: 'source',
                group: id,
                side,
                item,
                id: JSON.stringify([id, side, item.id]),
                name: item.name,
                title: item.name,
                scope: item.scope,
                filter: 'other',
                values: { a: side === 'a' ? item.status : 'Not paired', b: side === 'b' ? item.status : 'Not paired' },
              }),
            ),
          );
    return { id, label, rows };
  });
}
