import { isSessionMessage } from '@/lib/session-message';
import type { Report, Side } from '@/api/types';
import { globe, space } from '@/components/orbit-art';

// The downloadable document is a fresh projection. Never serialize the report,
// the current page or notes. Optional text comes only from the exported JSON.
const conditions = new Map([
  ['Opening task text', 'Compares the opening request. Later messages may differ.'],
  ['Commit', 'Compares the recorded source revisions.'],
  ['Project files at the start', 'Checks the recorded starting files before work began.'],
  ['Native client version', 'Version numbers from different clients can use different schemes.'],
  ['Model', 'Summarizes model observations from recorded turns.'],
  ['Main-session model', 'Looks at the main session, excluding delegated work.'],
  ['Reasoning effort', 'Compares the effort setting recorded for each side.'],
  ['Recorded profile setup', 'Different settings can include model overrides.'],
  ['Files it may change', 'Compares the declared lists of editable files.'],
  ['File wildcard patterns', 'Compares the rules that identify editable files.'],
  ['Client', 'Compares the recorded client applications.'],
]);

function escape(text: string) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

function client(report: Report, side: Side) {
  const { client, nativeClient } = report[side];
  if ((!nativeClient || nativeClient === 'codex') && (client === 'Codex CLI' || client === 'Codex Desktop')) return client;
  switch (nativeClient) {
    case 'codex': return 'Codex';
    case 'claude-code': return 'Claude Code';
    case 'copilot': return 'Copilot';
    default: return 'Client unknown';
  }
}

function association(report: Report) {
  switch (report.association.basis) {
    case 'recorded': return 'The records link both sessions to the same task.';
    case 'recorded-later-differ': return 'The opening task matched. Later messages differed.';
    case 'user-declared': return 'The person comparing these sessions marked them as the same task.';
    default: return 'The records do not establish whether the tasks matched.';
  }
}

function attempt(report: Report, side: Side) {
  switch (report.attempt?.cells.find(cell => cell.side === side)?.state) {
    case 'completed': return 'Completed';
    case 'failed': return 'Failed or stopped';
    case 'not-started': return 'Did not start';
    default: return 'Unknown';
  }
}

function measurement(report: Report, name: string, side: Side) {
  const value = report.overview?.find(row => row.name === name)?.[side];
  if (typeof value !== 'string') return 'Unknown';
  if (name === 'Task and capture time') {
    return /^(?:\d+ h \d+ min|(?:\d+ min )?\d+ s)$/.test(value) ? value : 'Unknown';
  }
  // Tool names can be private. Keep only the count and its coverage qualifier.
  const count = value.split(' · ', 1)[0]!;
  return /^\d+(?:,\d{3})*(?: retained)?$/.test(count) ? count : 'Unknown';
}

function tokens(report: Report, side: Side) {
  const data = report.workflowMeasurements?.[side];
  const count = data?.counters.total;
  return data?.usageStatus === 'validated' && count != null && Number.isSafeInteger(count) && count >= 0
    ? count.toLocaleString('en-GB') : 'Unknown';
}

function measures(report: Report) {
  const rows = [
    ['Task status', attempt(report, 'a'), attempt(report, 'b')],
    ...['Task and capture time', 'Tool calls', 'Tracked files changed'].map(name =>
      [name, measurement(report, name, 'a'), measurement(report, name, 'b')]),
    ['Validated captured tokens', tokens(report, 'a'), tokens(report, 'b')],
  ];
  return `<table><thead><tr><th>Measurement</th><th>A</th><th>B</th></tr></thead><tbody>${
    rows.map(row => `<tr>${row.map((cell, i) => i ? `<td>${escape(cell)}</td>` : `<th scope="row">${escape(cell)}</th>`).join('')}</tr>`).join('')
  }</tbody></table>
  <p>Completion and verification are separate. ${report.verification.none
    ? 'No checks were selected.' : 'See the saved report for the check results and their definitions.'}</p>
  <p>Retained counts may be incomplete. Token counts cover validated captured sessions only. Unknown values do not mean zero.</p>`;
}

function artwork(canvas: HTMLCanvasElement, width: number, height: number) {
  // Downsample the static artwork to keep the portable file small.
  const copy = document.createElement('canvas');
  copy.width = width;
  copy.height = height;
  copy.getContext('2d')?.drawImage(canvas, 0, 0, width, height);
  return escape(copy.toDataURL('image/png'));
}

function messageExcerpts(report: Report) {
  return (['a','b'] as const).map(side => {
    const roots = report.replay?.[side]?.sessions.filter(s => s.parentId === null);
    const messages = roots?.length === 1 ? roots[0]!.events.filter(e => e.kind === 'message') : [];
    const excerpt = (role: 'user' | 'assistant') => {
      const match = messages.filter(e => isSessionMessage(e,role));
      const event = role === 'user' ? match[0] : match.at(-1);
      const text = event?.bodyStatus === 'included' ? event.body?.trim() : undefined;
      return text ? escape(text.slice(0,1200)) + (text.length > 1200 ? '…' : '') : 'No excerpt available.';
    };
    return `<details><summary>${side.toUpperCase()} · ${client(report,side)} · Saved excerpts</summary>
      <p>First recorded user message</p><pre>${excerpt('user')}</pre>
      <p>Last recorded reply</p><pre>${excerpt('assistant')}</pre></details>`;
  }).join('');
}

export function offlineReport(report: Report, includeExcerpts = false) {
  const rows = (report.conditions.allRows ?? report.conditions.rows).filter(row => conditions.has(row.name));
  const different = rows.filter(row => row.label === 'different').length;
  const same = rows.filter(row => row.label === 'same').length;
  const facts = rows.map(row => {
    const status = row.label === 'different' ? 'Different' : row.label === 'same' ? 'Same'
      : row.label === 'not-applicable' ? 'Not applicable' : 'Cannot compare';
    return `<details class="${row.label === 'different' ? 'changed' : 'other'}">
      <summary><span>${escape(row.name)}</span><b>${status}</b></summary>
      <p>${escape(conditions.get(row.name)!)}</p></details>`;
  }).join('');
  const planet = (side: Side) => `<div class="planet">
    <img alt="" src="${artwork(globe(side === 'a' ? 0 : 4), 192, 192)}">
    <strong>${side.toUpperCase()} · ${client(report, side)}</strong></div>`;

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Xenoflux · Session comparison</title><style>${styles}</style></head>
<body><main>
<header>Xenoflux <span>Offline summary</span></header>
<h1>Session comparison</h1>
<section class="sky" aria-label="Compared sessions">
  <img class="stars" alt="" src="${artwork(space(), 1200, 480)}">
  ${planet('a')}<div class="bridge"><strong>${different}</strong>${different === 1 ? 'difference' : 'differences'}</div>${planet('b')}
</section>
<p>${association(report)} One pair cannot tell us why a result changed.</p>
<fieldset>
<legend>Explore the comparison</legend>
<input id="all" type="radio" name="view" checked><label for="all">Conditions</label>
<input id="diff" type="radio" name="view"><label for="diff">Differences</label>
<input id="metrics" type="radio" name="view"><label for="metrics">Run facts</label>
<div class="facts">
<p class="totals">${same} same · ${different} different · ${rows.length - same - different} unresolved or not applicable</p>
${!different ? '<p class="empty">No differences among the listed conditions. Some comparisons may be unavailable.</p>' : ''}
${facts || '<p>No condition details were available.</p>'}</div>
<div class="measures">${measures(report)}</div>
</fieldset>
${includeExcerpts ? messageExcerpts(report) : ''}
<footer>${includeExcerpts ? 'This offline view contains private message excerpts. Earlier instructions may be missing.' : 'This offline view omits names, paths, prompts, replies and tool content.'} Keep the saved Markdown and JSON files together for the full evidence and coverage limits.</footer>
</main></body></html>`;
}

export function downloadOfflineReport(report: Report, includeExcerpts = false) {
  const file = new Blob([offlineReport(report,includeExcerpts)], { type: 'text/html;charset=utf-8' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(file);
  link.download = 'Xenoflux-session-comparison.html';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

const styles = `
* { box-sizing:border-box }
body { margin:0; font:15px/1.5 system-ui,sans-serif; color:#f1f5ff; background:#0b0e15; color-scheme:dark }
main { width:min(820px,93%); margin:30px auto }
header,summary { display:flex; align-items:center; justify-content:space-between; gap:8px }
header { font-size:17px; font-weight:650 }
header span,footer { font-size:13px; font-weight:400; color:#b0bbd2 }
h1 { margin:24px 0 16px; font-size:clamp(24px,5vw,36px); letter-spacing:-.03em }
.sky { display:grid; grid-template-columns:1fr auto 1fr; position:relative; isolation:isolate; overflow:hidden;
  align-items:center; padding:36px 0 28px; border:1px solid #29334c; border-radius:20px; text-align:center;
  background:radial-gradient(ellipse at 18% 44%,#20376688,transparent 58%),radial-gradient(ellipse at 86% 60%,#551e4588,transparent 63%),#070d1d }
.stars,.sky:before { position:absolute; width:100%; height:100%; inset:0; z-index:-1; opacity:.68 }
.sky:before { content:""; top:calc(50% - 17px); height:1px; background:linear-gradient(90deg,transparent 12%,#8abaff,#ffabd3,transparent 88%) }
.planet { color:#8ebeff; display:grid; justify-items:center; gap:18px; font-size:clamp(11px,3vw,16px) }
.planet:last-child { color:#ffaaca }
.planet img { width:clamp(65px,18vw,126px); border-radius:50%; box-shadow:0 0 12px -2px,0 0 48px -10px }
.bridge { background:#0d1629; border:1px solid #414a68; padding:8px 14px; border-radius:15px; font-size:12px; margin-bottom:34px }
.bridge strong { display:block; font-size:24px; line-height:1.15 }
p { color:#c2cce0; margin:18px 0 }
pre { white-space:pre-wrap; overflow-wrap:anywhere; font:inherit; margin:0 12px 16px }
fieldset { border:0; padding:0; margin:30px 0; min-width:0 }
legend { font-size:19px; font-weight:600; padding:0; margin-bottom:12px }
input { position:absolute; width:1px; height:1px; opacity:0 }
label { display:inline-block; padding:8px clamp(6px,2vw,15px); border-radius:9px; color:#bdc9dc; cursor:pointer; font-size:clamp(12px,3vw,14px) }
input:checked + label { background:#2b3448; color:white }
input:focus-visible + label { outline:2px solid #9dbdfd; outline-offset:3px }
.measures,.empty,#diff:checked ~ .facts .other,#metrics:checked ~ .facts { display:none }
#diff:checked ~ .facts .empty,#metrics:checked ~ .measures { display:block }
details,th,td { border-bottom:1px solid #2b3341 }
summary { justify-content:flex-start; padding:14px 0; cursor:pointer }
summary:before { content:"›"; color:#b2c2d8; font-size:20px; line-height:1 }
details[open] summary:before { transform:rotate(90deg) }
summary b { font-size:13px; color:#bbc8dd; margin-left:auto; text-align:right }
.changed b { color:#ffb987 }
details p { margin:0 14px 14px; font-size:14px }
table { width:100%; margin-top:14px; border-collapse:collapse; font-variant-numeric:tabular-nums }
th,td { width:28%; text-align:right; padding:12px 3px; font-size:clamp(12px,3vw,15px); overflow-wrap:anywhere }
th:first-child { width:44%; text-align:left }
thead th:nth-child(2) { color:#8ebeff } thead th:last-child { color:#ffaaca }
footer { margin-top:30px }
`;
