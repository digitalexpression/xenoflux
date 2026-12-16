import { useState } from 'react';
import { Download, FileCode, ShieldCheck } from 'lucide-react';
import { setupClientLabels, setupLabel } from './setup-inventory';
import { setupSides, type SetupProfiles } from './setup-comparison-layout';
import { categories, labels, missingBoth, observed, only, plural, status, type Finding, type Result } from './setup-findings';
import type { Review } from './setup-review';
import { Button } from './ui/button';

const scopes = ['Current results', 'Shortlist', 'All items'] as const;
type Scope = (typeof scopes)[number];
type Props = {
  profiles: SetupProfiles;
  rows: Finding[];
  current: Finding[];
  review: Review;
  filters: Result[];
  stamp: string;
  limited: boolean;
  simulated: boolean;
  project: boolean;
};

const safeSettings = new Map([
  ['model_reasoning_effort', /^(none|minimal|low|medium|high|xhigh|max)$/],
  ['plan_mode_reasoning_effort', /^(none|minimal|low|medium|high|xhigh|max)$/],
  ['effortLevel', /^(low|medium|high|max)$/],
  ['approval_policy', /^(never|untrusted|on-request|on-failure)$/],
  ['sandbox_mode', /^(workspace-write|read-only|danger-full-access)$/],
  ['web_search', /^(cached|live|disabled)$/],
]);

function reportData(
  { profiles, rows, review, filters, stamp, limited, simulated, project }: Props,
  list: Finding[],
  scope: Scope,
  reveal: boolean,
) {
  const mixed = profiles.a.client !== profiles.b.client;
  const headline = setupSides.map((side) =>
    reveal ? setupLabel(profiles[side]) : 'Profile ' + side.toUpperCase() + ' · ' + setupClientLabels[profiles[side].client],
  );
  const stats = filters.map((key): [string, number] => [labels[key], list.filter((row) => row.filter === key).length]);
  const contents = list.map((row, i) => {
    const mark = review.mark(row),
      owner = only(row);
    const group = categories.get(row.group) ?? 'Other';
    const title = reveal
      ? row.title.length > 256
        ? row.title.slice(0, 253) + '...'
        : row.title
      : group + ' ' + String(i + 1).padStart(2, '0');
    const side = setupSides.map((s) => {
      if (row.kind === 'skill') return row.values[s];
      if (row.kind === 'source') return s === row.side ? row.item.status : 'Not paired';
      if (missingBoth(row)) return 'Missing';
      if (owner && owner !== s) return 'Not present';
      if (row.filter === 'cannot-compare' || row.filter === 'not-applicable') return 'Not verified';
      if (reveal && row.group === 'settings' && safeSettings.get(row.name)?.test(row.values[s])) return row.values[s];
      return observed(row, s) ? 'Present' : 'Not verified';
    });
    const state = missingBoth(row) ? 'missing' : row.kind === 'content' ? row.item.exactState : row.kind === 'skill' ? 'Exact names only' : 'Separate record';
    const scopeName = row.scope.split(' · ')[0] ?? '';
    const evidence = [
      state,
      /^(User|Profile|Project|From a plugin|Administrator|Codex client|System)$/.test(scopeName) ? scopeName : '',
    ]
      .filter(Boolean)
      .join(' · ');
    return { title, side, status: status(row), evidence, note: mark.done ? 'Reviewed' : mark.changed ? 'Changed since review' : 'Open', saved: mark.star };
  });
  const note = [
    simulated ? 'Simulated data.' : '',
    scope + ' (' + list.length + ' of ' + rows.length + ' items).',
    limited ? 'Partial snapshot.' : '',
    project ? 'Includes repository scope.' : 'No repository scope.',
    mixed
      ? 'Only exact skill names are paired. A shared name does not guarantee shared behavior.'
      : 'Local sources only. Effective overrides and session use are unknown.',
  ]
    .filter(Boolean)
    .join(' ');
  return {
    headline,
    stats,
    contents,
    stamp,
    note,
    privacy: reveal ? 'Includes names and selected settings.' : 'Profile and item names and setting values are hidden.',
  };
}
type Report = ReturnType<typeof reportData>;
const plain = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

function htmlDoc(data: Report) {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Xenoflux · Comparison report</title><style>body{margin:4vw auto;max-width:980px;padding:0 4vw;font:15px/1.5 system-ui;color:#172131}header{font-weight:600;display:flex;justify-content:space-between}h1{font-size:clamp(25px,4vw,36px);letter-spacing:-.04em}small,p{color:#495364}section{display:flex;gap:6%;padding:20px;background:#f2f5fa;border-radius:12px;flex-wrap:wrap}strong{font-size:23px;margin-right:6px}article{display:grid;grid-template-columns:1.35fr 1fr 1fr;gap:16px;padding:16px 0;border-bottom:1px solid #d6dae0;break-inside:avoid;overflow-wrap:anywhere}article div small{display:block}article div:nth-child(2){color:#195dcb}article div:last-child{color:#922176}footer{margin-top:24px}@media(max-width:500px){article{grid-template-columns:1fr 1fr}article div:first-child{grid-column:span 2}}</style><header>Xenoflux / Profile comparison <small>${plain(data.stamp)}</small></header><h1>${data.headline.map(plain).join(' &nbsp; / &nbsp; ')}</h1><section>${data.stats.map(([l, n]) => `<div><strong>${n}</strong>${l}</div>`).join('')}</section><p>${plain(data.note)} ${plain(data.privacy)}</p><article><div><b>Finding</b></div>${data.headline.map((t) => `<div><b>${plain(t)}</b></div>`).join('')}</article>${data.contents.map((r) => `<article><div><b>${plain(r.title)}</b><small>${plain(r.status)} · ${r.note}${r.saved ? ' · Shortlisted' : ''}</small><small>${plain(r.evidence)}</small></div>${r.side.map((s, i) => `<div><small>Profile ${i ? 'B' : 'A'}</small>${plain(s)}</div>`).join('')}</article>`).join('')}<footer>${plural(data.contents.length, 'item')} · ${plain(data.stamp)}</footer></html>`;
}
function pdfDoc(data: Report) {
  const pages: string[] = [],
    black = '.08 .12 .19',
    grey = '.29 .34 .41',
    blue = '.09 .32 .76',
    pink = '.58 .13 .48';
  let doc = '',
    y = 0;
  const str = (t: string | number) =>
    String(t)
      .replaceAll('→', 'to')
      .replace(/[–—]/g, '-')
      .replaceAll('·', ' / ')
      .replace(/[’‘]/g, "'")
      .replace(/[\x00-\x1f\x7f]/g, ' ');
  const esc = (t: string | number) => str(t).replace(/[()\\]/g, '\\$&');
  function line(x: number, y: number, t: string | number, size = 10, color = black, bold = false) {
    // Standard PDF fonts cover ASCII. Embed a high-resolution ink mask for other scripts.
    if (/[^\x20-\x7e]/.test(String(t))) {
      const canvas = document.createElement('canvas'),
        ctx = canvas.getContext('2d')!;
      const font = (bold ? '600 ' : '') + size * 3 + 'px system-ui';
      ctx.font = font;
      canvas.width = Math.ceil(ctx.measureText(String(t)).width / 8 + 1) * 8;
      canvas.height = Math.ceil(size * 4.5);
      ctx.font = font;
      ctx.fillText(String(t), 2, size * 3);
      const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let hex = '';
      for (let p = 3; p < pixels.length; ) {
        let byte = 0;
        for (let i = 0; i < 8; i++, p += 4) byte = (byte << 1) | (pixels[p]! > 90 ? 0 : 1);
        hex += byte.toString(16).padStart(2, '0');
      }
      const w = Math.min(canvas.width / 3, x === 36 && y > 170 ? 222 : 518);
      doc += `q ${color} rg ${w} 0 0 ${canvas.height / 3} ${x} ${842 - y + size - canvas.height / 3} cm BI /W ${canvas.width} /H ${canvas.height} /IM true /BPC 1 /F /AHx ID\n${hex}>\nEI Q\n`;
      return;
    }
    doc += `BT /${bold ? 'B' : 'R'} ${size} Tf ${color} rg ${x} ${842 - y} Td (${esc(t)}) Tj ET\n`;
  }
  function wrap(t: string, n: number) {
    let s = str(t),
      ar = [];
    while (s.length > n) {
      let idx = s.lastIndexOf(' ', n);
      if (idx < 0.5 * n) idx = n;
      ar.push(s.slice(0, idx));
      s = s.slice(idx).trimStart();
    }
    ar.push(s);
    return ar;
  }
  function divider(y: number) {
    doc += `.83 .86 .89 RG 0.6 w 36 ${842 - y} m 559 ${842 - y} l S\n`;
  }
  function title() {
    doc = '';
    line(36, 38, 'Xenoflux   /   Comparison report', 13, black, true);
    line(360, 38, data.stamp, 10, grey);
    divider(51);
    y = 78;
    data.headline.forEach((name, i) => {
      for (const t of wrap((i ? 'B    ' : 'A    ') + name, 50)) {
        line(36, y, t, 14, i ? pink : blue, true);
        y += 19;
      }
      y += 5;
    });
    data.stats.forEach(([l, n], i) => {
      const x = 36 + i * (520 / data.stats.length);
      line(x, y + 15, n, 20, black, true);
      line(x, y + 32, l, 10, grey);
    });
    y += 54;
    for (const t of wrap(data.note + ' ' + data.privacy, 94)) {
      line(36, y, t, 9, grey);
      y += 12;
    }
    y += 14;
    divider(y);
    y += 15;
    line(36, y, 'Finding', 10, black, true);
    line(271, y, 'Profile A', 10, blue, true);
    line(416, y, 'Profile B', 10, pink, true);
    y += 9;
    divider(y);
    y += 18;
  }
  function finish() {
    divider(797);
    line(36, 816, plural(data.contents.length, 'item') + '   /   Local snapshot', 9, grey);
    line(500, 816, 'Page ' + (pages.length + 1), 9, grey);
    pages.push(doc);
  }
  title();
  for (const r of data.contents) {
    const cols = [wrap(r.title, 29), ...r.side.map((t) => wrap(t, 17))],
      sub = wrap([r.status, r.note, r.saved ? 'Shortlisted' : '', r.evidence].filter(Boolean).join(' / '), 44),
      height = 12 * Math.max(cols[0]!.length + sub.length, cols[1]!.length, cols[2]!.length) + 16;
    if (y + height > 794) {
      finish();
      title();
    }
    cols.forEach((ls, i) => ls.forEach((t, j) => line([36, 271, 416][i]!, y + j * 12, t, 9.5, [black, blue, pink][i], !i)));
    sub.forEach((t, j) => line(36, y + (cols[0]!.length + j) * 12, t, 8.5, grey));
    y += height;
    divider(y - 16);
  }
  finish();
  const objs = [
    '',
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => 5 + 2 * i + ' 0 R').join(' ')}] >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>',
  ];
  pages.forEach((s) =>
    objs.push(
      `<< /Type /Page /Parent 2 0 R /Resources << /Font << /R 3 0 R /B 4 0 R >> >> /MediaBox [0 0 595 842] /Contents ${objs.length + 1} 0 R >>`,
      `<< /Length ${s.length} >>\nstream\n${s}endstream`,
    ),
  );
  let result = '%PDF-1.4\n',
    offsets: number[] = [];
  for (let i = 1; i < objs.length; i++) {
    offsets.push(result.length);
    result += i + ' 0 obj\n' + objs[i] + '\nendobj\n';
  }
  const end = result.length;
  return (
    result +
    `xref\n0 ${objs.length}\n0000000000 65535 f\r\n` +
    offsets.map((n) => String(n).padStart(10, '0') + ' 00000 n\r\n').join('') +
    `trailer\n<< /Size ${objs.length} /Root 1 0 R >>\nstartxref\n${end}\n%%EOF\n`
  );
}

function download(data: Report, format: 'html' | 'pdf', reveal: boolean) {
  const pdf = format === 'pdf',
    a = document.createElement('a');
  a.href = URL.createObjectURL(
    new Blob([pdf ? pdfDoc(data) : htmlDoc(data)], { type: pdf ? 'application/pdf' : 'text/html;charset=utf-8' }),
  );
  a.download = 'Xenoflux-comparison-' + (reveal ? 'named' : 'private') + '.' + format;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  return a.download;
}

export function ReportPanel(props: Props) {
  const { rows, current, review } = props;
  const shortlist = rows.filter((row) => review.mark(row).star);
  const options = { 'Current results': current, Shortlist: shortlist, 'All items': rows };
  const [scope, setScope] = useState<Scope>(shortlist.length ? 'Shortlist' : current.length ? 'Current results' : 'All items');
  const [reveal, setReveal] = useState(false);
  const [file, setFile] = useState('');
  const report = reportData(props, options[scope], scope, reveal);
  return (
    <>
      <b>Include in the report</b>
      <div className="tabs">
        {scopes.map((s) => (
          <button
            key={s}
            disabled={!options[s].length}
            aria-pressed={scope === s}
            onClick={() => {
              setScope(s);
              setFile('');
            }}
          >
            {s} {options[s].length}
          </button>
        ))}
      </div>
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          checked={reveal}
          onChange={(e) => {
            setReveal(e.target.checked);
            setFile('');
          }}
        />
        Include profile names, item names and selected setting values
      </label>
      <section className="reportpreview">
        <small>Report preview · {report.stamp}</small>
        <h3>{report.headline.join(' / ')}</h3>
        <div className="spread">
          {report.stats.map(([label, n]) => (
            <div key={label}>
              <b>{n}</b>
              <small>{label}</small>
            </div>
          ))}
        </div>
        {report.contents.slice(0, 3).map((r, i) => (
          <div className="spread" key={i}>
            <b>{r.title}</b>
            <small>
              {r.status} · {r.side.join(' / ')}
            </small>
          </div>
        ))}
        <small>{report.note}</small>
      </section>
      <p>
        <ShieldCheck size={16} /> Generated on this device. File text, pasted text and source paths are excluded.{' '}
        {reveal &&
          'Check names for private information before sharing. Only recognized permission, effort and web search choices are included.'}
      </p>
      <div className="tools">
        {(['pdf', 'html'] as const).map((f) => (
          <Button
            variant={f === 'pdf' ? 'primary' : 'secondary'}
            key={f}
            disabled={!review.ready || !report.contents.length}
            onClick={() => setFile(download(report, f, reveal))}
          >
            {f === 'pdf' ? <Download size={16} /> : <FileCode size={16} />}Download {f.toUpperCase()}
          </Button>
        ))}
      </div>
      <small role="status">{file && 'Prepared ' + file}</small>
    </>
  );
}
