import { useEffect, useId, useState } from 'react';
import { AudioLines, CalendarDays, ChevronLeft, ChevronRight, Pause, Play, SkipForward } from 'lucide-react';
import type { NativeClientId, SessionRow } from '@/api/types';
import { dayOf, duration, localDate, vendorOf, vendors } from '@/lib/session-search';
import { Button } from './ui/button';

export type Dates = [string, string];
export const inDates = (row: SessionRow, [from, to]: Dates) => (!from || dayOf(row) >= from) && (!to || !!dayOf(row) && dayOf(row) <= to);
function shift(day: string, count: number) {
  const d = new Date(day + 'T12:00');
  d.setDate(d.getDate() + count);
  return localDate(d);
}
export function shortDate(day: string) {
  return new Date(day + 'T12:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
const colors = ['#7fb4ff', '#f59d76', '#ba9bff'];
const clients = Object.keys(vendors) as NativeClientId[];
const metrics: Record<string, (row: SessionRow) => number | undefined> = {
  Sessions: () => 1, Turns: r => r.turnCount,
  'Run time': r => r.durationBasis === 'Run time' ? r.durationMs : undefined,
  'Recorded span': r => r.durationBasis !== 'Run time' ? r.durationMs : undefined,
  'Index tokens': r => r.tokenBasis === 'Codex index counter' ? r.tokens : undefined,
  'Snapshot tokens': r => (r.tokenBasis?.includes('snapshot') || r.tokenBasis === 'Simulated session counters') ? r.tokens : undefined,
  'Output tokens': r => (r.tokenBasis === 'Recorded response usage' || r.tokenBasis === 'Simulated session counters') ? r.outputTokens : undefined,
};

function curve(values: number[], max: number) {
  const heights = [0,...values,0].map(v => 96 - 86 * v / max);
  return heights.map((y,i) => {
    const x = i * 100 - 50;
    return i ? 'C' + (x-55) + ' ' + heights[i-1] + ' ' + (x-45) + ' ' + y + ' ' + x + ' ' + y : 'M-50 ' + y;
  }).join(' ');
}

interface DateProps { rows: SessionRow[]; dates: Dates; onDates: (dates: Dates) => void }
export function Pulse({ rows, dates, onDates, onCalendar, vendor, onVendor, reducedMotion }: DateProps & {
  onCalendar: () => void; vendor: NativeClientId | ''; onVendor: (id: NativeClientId | '') => void; reducedMotion: boolean;
}) {
  const id = useId();
  const [metric, setMetric] = useState('Sessions');
  const [playing, setPlaying] = useState(false);
  const [drag, setDrag] = useState<number>();
  const [hover, setHover] = useState<number>();
  const days = [...new Set(rows.map(dayOf).filter(Boolean))].sort();
  const start = days[0] ?? localDate(new Date());
  const end = days.at(-1) ?? start;
  const span = Math.round((Date.parse(end) - Date.parse(start)) / 86400000) + 1;
  const width = span <= 8 ? 1 : span <= 56 ? 7 : Math.ceil(span / 8);
  const bins = Array.from({ length: Math.ceil(span / width) }, (_,i) => {
    const from = shift(start, i*width), to = shift(from, width - 1);
    return { from, to: to > end ? end : to };
  });
  const series = clients.map(client => bins.map(({ from, to }) => {
    const values = rows.filter(r => vendorOf(r) === client && inDates(r, [from,to])).map(metrics[metric]!).filter(v => v != null);
    return { count: values.length, value: values.reduce((a,b) => a+b,0) / (metric === 'Sessions' ? 1 : values.length || 1) };
  }));
  const lines = series.map((line,k) => line.map(({value},j) => metric !== 'Sessions' ? value :
    series.slice(0,k+1).reduce((sum,s) => sum + s[j]!.value, 0)));
  const max = Math.max(1, ...lines.flat());
  const at = dates[1] ? days.findLastIndex(d => d <= dates[1]) : days.length-1;
  const total = series.map(line => line.reduce((n, b) => n + b.count, 0));
  const next = days[at+1];
  useEffect(() => {
    if (!playing) return;
    if (!next || reducedMotion) { setPlaying(false); return; }
    const timer = window.setTimeout(() => onDates(['', next]), 850);
    return () => window.clearTimeout(timer);
  }, [playing, next, reducedMotion, onDates]);
  const range = (i: number, j: number): Dates => [bins[Math.min(i,j)]!.from, bins[Math.max(i,j)]!.to];
  const describe = (j: number) => {
    const b = bins[j]!;
    return shortDate(b.from) + (b.to === b.from ? '' : ' – ' + shortDate(b.to)) + ' · ' + clients.map((c,k) => {
      const bucket = series[k]![j]!;
      const number = /time|span/.test(metric) ? duration(bucket.value) : bucket.value.toLocaleString(undefined, { maximumFractionDigits: 1 });
      return vendors[c] + ' ' + (bucket.count ? number : metric === 'Sessions' ? '0' : '—');
    }).join(' · ');
  };
  return <section className="sx-pulse" aria-label="Session activity">
    <div className="sx-line sx-pulse-head">
      <label className="sx-line"><AudioLines size={16}/><select aria-label="Activity metric" value={metric} onChange={e => setMetric(e.target.value)}>
        {Object.keys(metrics).map(name => <option key={name}>{name}</option>)}</select></label>
      <div className="sx-line sx-legend">{clients.map((client,k) => <button key={client} aria-pressed={client === vendor}
        onClick={() => onVendor(client === vendor ? '' : client)}><i style={{ background: colors[k] }}/>{vendors[client]} <b>{total[k]}</b></button>)}</div>
      <button className="sx-icon" aria-label="Open session calendar" onClick={onCalendar}><CalendarDays/></button>
    </div>
    {metric !== 'Sessions' && <p className="sx-caption">{total.some(Boolean) ? 'Average per session with a recorded value. Counts show coverage.' : 'No values recorded in these previews.'}</p>}
    {days.length ? <>
      <div className="sx-waves" onPointerLeave={() => { setDrag(undefined); setHover(undefined); }} onPointerCancel={() => setDrag(undefined)}>
        <svg aria-hidden="true" viewBox={'0 0 ' + bins.length*100 + ' 100'} preserveAspectRatio="none">
          {[2,1,0].map(k => {
            const values = lines[k]!, color = colors[k];
            if (!total[k]) return null;
            const path = curve(values,max);
            return metric === 'Sessions' ? <g key={k}>
              <linearGradient id={id+k} x2="0" y2="1"><stop stopColor={color} stopOpacity=".5"/><stop offset="1" stopColor={color} stopOpacity=".03"/></linearGradient>
              <path d={path+'V100H-50Z'} fill={'url(#'+id+k+')'}/>
              {Array.from({ length: 10 }, (_,i) => <path key={i} d={curve(values.map((v,j) => v - series[k]![j]!.value*(i+1)/11),max)}
                stroke={color} strokeWidth=".65" opacity=".29" fill="none"/>)}
              <path d={path} fill="none" stroke={color} strokeWidth="1.7" vectorEffect="non-scaling-stroke"/>
            </g> : <g key={k}>{values.map((v,j) => series[k]![j]!.count ? <rect key={j} x={j*100+22+k*21} width={14} y={96-86*v/max} rx="3" height={Math.max(1,86*v/max)} fill={color}/> : null)}</g>;
          })}
        </svg>
        {bins.map((b,j) => <button key={b.from} aria-label={describe(j)}
          aria-pressed={drag != null && hover != null ? j >= Math.min(drag,hover) && j <= Math.max(drag,hover)
            : !!(dates[0] || dates[1]) && b.to >= dates[0] && (!dates[1] || b.from <= dates[1])}
          onPointerDown={e => { if (e.pointerType === 'mouse') setDrag(j); }} onPointerEnter={() => setHover(j)}
          onPointerUp={() => { if (drag != null && drag !== j) onDates(range(drag,j)); setDrag(undefined); }}
          onClick={() => { setPlaying(false); onDates(dates[0] === b.from && dates[1] === b.to ? ['',''] : range(j,j)); }}>
          <span>{shortDate(b.from)}</span></button>)}
        {hover != null && bins[hover] && <output>{describe(hover)}</output>}
      </div>
      <div className="sx-line sx-play">
        {!reducedMotion && <button className="sx-icon" disabled={days.length < 2} aria-label={playing ? 'Pause timeline' : 'Play timeline'}
          onClick={() => { if (!playing && !next) onDates(['', start]); setPlaying(!playing); }}>{playing ? <Pause/> : <Play/>}</button>}
        <input aria-label="Through date" type="range" min={0} max={days.length-1} value={Math.max(0,at)} disabled={days.length < 2}
          aria-valuetext={days[at] ?? 'Before first session'} onChange={e => { setPlaying(false); onDates(['', days[+e.target.value]!]); }}/>
        <span>Through {shortDate(dates[1] || end)}</span>
        <button className="sx-icon" aria-label="Show entire timeline" onClick={() => { setPlaying(false); onDates(['','']); }}><SkipForward/></button>
      </div>
    </> : <p className="sx-caption">No dates recorded for these sessions.</p>}
  </section>;
}

export function Calendar({ rows, dates, onDates, select }: DateProps & { select: (key:string) => void }) {
  const today = localDate(new Date());
  const [month, setMonth] = useState((dates[0] || rows.map(dayOf).find(Boolean) || today).slice(0,7));
  const [from,setFrom] = useState(dates[0]);
  const [to,setTo] = useState(dates[1]);
  const first = month + '-01';
  const date = new Date(first + 'T12:00');
  const weekDay = (date.getDay()+6)%7;
  const counts = new Map<string,number>();
  for (const row of rows) counts.set(dayOf(row), (counts.get(dayOf(row)) ?? 0)+1);
  const [day,setDay] = useState('');
  return <>
    <div className="flex flex-wrap gap-2">{[1,7,30,90,0].map(n => <Button key={n} onClick={() => onDates(n ? [shift(today,1-n),today] : ['',''])}>{n === 1 ? 'Today' : n ? 'Last '+n+' days' : 'All dates'}</Button>)}</div>
    <div className="sx-line"><button className="sx-icon" aria-label="Previous month" onClick={() => setMonth(shift(first,-1).slice(0,7))}><ChevronLeft/></button>
      <strong className="mx-auto">{date.toLocaleDateString(undefined,{month:'long',year:'numeric'})}</strong>
      <button className="sx-icon" aria-label="Next month" onClick={() => setMonth(shift(first,32).slice(0,7))}><ChevronRight/></button></div>
    <div className="sx-month">{'MTWTFSS'.split('').map((s,i) => <span key={i}>{s}</span>)}
      {Array.from({ length: 42 }, (_,i) => {
        const d = shift(first,i-weekDay), n = counts.get(d) ?? 0;
        return d.startsWith(month) ? <button key={d} disabled={!n} aria-label={d+' · '+n+' sessions'} aria-pressed={day === d}
          style={{ backgroundColor: n ? 'color-mix(in srgb,var(--color-profile-selection) '+Math.min(45,10+n*4)+'%,transparent)' : undefined }}
          onClick={() => { setDay(d); setFrom(d); setTo(d); }}>{+d.slice(-2)}<small>{n || ''}</small></button> : <span key={d}/>;
      })}</div>
    <div className="flex flex-wrap gap-2 items-end">
      <label className="text-ui">From<input className="input" type="date" value={from} onChange={e => setFrom(e.target.value)}/></label>
      <label className="text-ui">Through<input className="input" type="date" value={to} onChange={e => setTo(e.target.value)}/></label>
      <Button variant="primary" disabled={!!to && from > to} onClick={() => onDates([from,to])}>Apply dates</Button></div>
    {day && rows.filter(r => dayOf(r) === day).map(r => <button key={r.key} className="sx-option" onClick={() => select(r.key)}>
      {new Date(r.timestamp!).toLocaleTimeString()} · {r.profile} · {r.title}</button>)}
  </>;
}
