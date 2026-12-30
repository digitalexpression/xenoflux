import type { NativeClientId, SessionRow } from '@/api/types';

export const vendors = { codex: 'Codex', 'claude-code': 'Claude Code', copilot: 'Copilot' } satisfies Record<NativeClientId, string>;
export const vendorOf = (row: SessionRow) => row.vendor ?? 'codex';
export const dayOf = (row: SessionRow) => row.timestamp == null ? '' : localDate(new Date(row.timestamp));
export function localDate(date: Date) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}
export function timeOf(row: SessionRow) {
  return row.timestamp == null ? row.recordedAt : new Date(row.timestamp).toLocaleString(undefined,
    { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
}
export function duration(ms?: number) {
  if (ms == null) return '—';
  if (ms < 60000) return (ms / 1000).toFixed(1) + 's';
  const minutes = Math.floor(ms / 60000);
  return minutes < 60 ? minutes + 'm ' + Math.floor(ms / 1000 % 60) + 's' : Math.floor(minutes / 60) + 'h ' + minutes % 60 + 'm';
}

export function searchTerms(query: string) {
  return (query.match(/(?:[^\s"]+|"[^"]*")+/g) ?? []).map(token => {
    const value = token.replaceAll('"', '').toLowerCase();
    const field = /^(turns|has|profile|vendor|project|model|coverage|date):(.+)$/.exec(value);
    return field ? { field: field[1]!, value: field[2]! } : { field: '', value };
  });
}
export function matchSession(row: SessionRow, terms: ReturnType<typeof searchTerms>, paired: boolean, note?: string) {
  const vendor = vendors[vendorOf(row)];
  return terms.every(({ field, value }) => {
    if (field === 'turns') {
      const n = row.turnCount;
      return n != null && (/^>\d+$/.test(value) ? n > +value.slice(1) : /^<\d+$/.test(value) ? n < +value.slice(1) : n === +value);
    }
    if (field === 'has') {
      const flags: Record<string, unknown> = { errors: row.errorCount, changes: row.changeCount, compaction: row.compactionCount,
        pair: paired, notes: note, checks: row.checkCount, tools: row.toolCount };
      return Object.hasOwn(flags, value) && Boolean(flags[value]);
    }
    const fields: Record<string, string> = { vendor: vendor + ' ' + vendorOf(row), profile: row.profile, project: row.project,
      model: row.model ?? 'unknown', date: dayOf(row), coverage: row.history,
      '': [row.title, row.profile, vendor, row.clientText, row.project, row.model, row.prompt, row.reply, note].join(' ') };
    return fields[field]!.toLowerCase().includes(value);
  });
}

export function suggestPairs(row: SessionRow, rows: SessionRow[]) {
  return rows.flatMap(candidate => {
    if (candidate.key === row.key) return [];
    const samePrompt = row.promptGroup && row.promptGroup === candidate.promptGroup;
    const project = row.project && row.project === candidate.project && !/unknown|not recorded|^—$/i.test(row.project);
    if (!samePrompt && !project) return [];
    const reason = samePrompt ? 'Same prompt' : row.model && candidate.model && row.model !== candidate.model ? 'Different model'
      : vendorOf(row) !== vendorOf(candidate) ? 'Different vendor' : row.profile !== candidate.profile ? 'Different profile' : 'Same project';
    return [{ candidate, reason, score: samePrompt ? 2 : reason === 'Same project' ? 0 : 1 }];
  }).sort((a, b) => b.score - a.score);
}
