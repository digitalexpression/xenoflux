import { useState } from 'react';
import { ArrowRight, Bookmark, Bot, ChevronLeft, ChevronRight, CloudCog, Download, Ellipsis, Folder, GitCompareArrows, Minus, PencilLine, Plus, Sparkle } from 'lucide-react';
import { useNavigate } from 'react-router';
import type { SessionRow } from '@/api/types';
import { useOrbitLibrary } from '@/lib/orbit-library';
import { duration, searchTerms, suggestPairs, timeOf, vendorOf, vendors } from '@/lib/session-search';
import { setTrayPair, toggleTray, trayFull, traySide, useTray } from '@/lib/tray';
import { InspectSessionButton } from './inspect-session-button';
import { Button } from './ui/button';

export function Mark({ text, query }: { text: string; query: string }) {
  const lower = text.toLowerCase();
  const word = searchTerms(query).find(t => !t.field && lower.includes(t.value))?.value;
  if (!word) return text;
  const i = lower.indexOf(word);
  return <>{text.slice(0,i)}<mark>{text.slice(i,i+word.length)}</mark>{text.slice(i+word.length)}</>;
}

export function VendorIcon({ row }: { row: SessionRow }) {
  const vendor = vendorOf(row);
  const Icon = { codex: CloudCog, copilot: Bot, 'claude-code': Sparkle }[vendor];
  return <span aria-hidden="true" className={'sx-vendor sx-'+vendor}><Icon size={21}/></span>;
}

export function BookmarkButton({ row }: { row: SessionRow }) {
  const { bookmarks, toggleBookmark } = useOrbitLibrary();
  const marked = bookmarks.includes(row.key);
  return <button className="sx-icon" aria-label={'Bookmark ' + row.title} title="Bookmark session" aria-pressed={marked}
    onClick={() => toggleBookmark(row.key)}><Bookmark fill={marked ? 'currentColor' : 'none'}/></button>;
}

export function CompareButton({ row, compact }: { row: SessionRow; compact?: boolean }) {
  const tray = useTray(), side = traySide(tray,row.key);
  const comparisonAction = side === 'a' ? 'Remove from Left' : side === 'b' ? 'Remove from Right' : 'Add to comparison';
  const Icon = side ? Minus : Plus;
  return <Button aria-pressed={!!side} disabled={trayFull(tray) && !side} aria-describedby={trayFull(tray) && !side ? 'tray-full' : undefined}
    aria-label={compact ? comparisonAction : comparisonAction+' · '+row.title+' ('+row.profile+')'} onClick={() => toggleTray(row)}>
    <Icon data-icon="inline-start" aria-hidden="true"/>{comparisonAction}
  </Button>;
}

export function NoteEditor({ row, close }: { row: SessionRow; close: () => void }) {
  const { notes, saveNote } = useOrbitLibrary();
  const [text,setText] = useState(notes[row.key] ?? '');
  return <form className="grid gap-3" onSubmit={e => { e.preventDefault(); saveNote(row.key,text); close(); }}>
    <label className="text-ui wrap-anywhere">{row.title}
      <textarea className="input mt-2" rows={6} maxLength={4000} value={text} onChange={e => setText(e.target.value)}/></label>
    <p className="hint">Only in this tab. Clear the note and save to remove it.</p>
    <Button variant="primary" type="submit">Save note</Button>
  </form>;
}


export function RelatedSessions({ row, all }: { row: SessionRow; all: SessionRow[] }) {
  const navigate = useNavigate();
  const suggestions = suggestPairs(row,all);
  const past = all.filter(t => t.profile === row.profile && vendorOf(t) === vendorOf(row)).reverse();
  function choice(t: SessionRow, reason: string, current = false) {
    return <button key={t.key} disabled={current} className="sx-option" onClick={() => { setTrayPair(row,t); navigate('/compare/sessions'); }}>
      <VendorIcon row={t}/><span><b>{reason} · {t.profile}</b><br/>{t.title}<small>{timeOf(t)} · {t.model || 'Model unknown'}</small></span><GitCompareArrows size={16}/></button>;
  }
  return <>
    <p className="hint">Choose a second session to review this pair. This replaces any current selections. A matching first prompt leaves later instructions and inputs open.</p>
    {suggestions.map(({ candidate,reason }) => choice(candidate,reason))}
    <h3 className="text-body font-semibold">Setup over time · {row.profile}</h3>
    <p className="hint">Compare recorded sessions to investigate changes. Recording dates alone can’t tell you when settings changed.</p>
    {past.map((t,i) => choice(t, t.key === row.key ? 'Selected' : i && t.model && past[i-1]?.model && t.model !== past[i-1]?.model ? 'Model changed' : vendors[vendorOf(t)],t.key === row.key))}
  </>;
}

function saveMetadata(row: SessionRow) {
  const { vendor, client, timestamp, model, history, durationMs, durationBasis, turnCount, toolCount, tokens, tokenBasis, eventCount } = row;
  const blob = new Blob([JSON.stringify({ vendor, client, timestamp, model, history, durationMs, durationBasis, turnCount, toolCount, tokens, tokenBasis, eventCount },null,2)], { type:'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'session-metadata.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href),1000);
}
export function SessionReader({ row, rows, all, select, query, open, loading, error }: {
  row: SessionRow; rows: SessionRow[]; all: SessionRow[]; select: (key:string) => void; query: string;
  open: (tool: 'note'|'related'|'details') => void; loading: boolean; error: string;
}) {
  const i = rows.indexOf(row), vendor = vendorOf(row);
  const { notes } = useOrbitLibrary();
  const suggestion = suggestPairs(row,all)[0];
  const missing = loading ? 'Reading this session…' : vendor !== 'codex' ? 'Inspect to read the recorded messages.' : 'No excerpt available.';
  return <section className="sx-reader" aria-label="Selected session">
    <div className="sx-line sx-step">
      <span className="mr-auto" aria-live="polite">Session {i+1} of {rows.length}</span>
      <button className="sx-icon" aria-label="Previous session" disabled={!i} onClick={() => select(rows[i-1]!.key)}><ChevronLeft/></button>
      <button className="sx-icon" aria-label="Next session" disabled={i === rows.length-1} onClick={() => select(rows[i+1]!.key)}><ChevronRight/></button>
    </div>
    <div className="sx-line">
      <VendorIcon row={row}/><div className="mr-auto min-w-0"><strong>{vendors[vendor]}</strong>
        <p className="sx-caption">{row.profile} · S{all.indexOf(row)+1}</p></div>
      <BookmarkButton row={row}/>
      <button className="sx-icon" title="Session note" aria-label="Session note" aria-pressed={!!notes[row.key]} onClick={() => open('note')}><PencilLine/></button>
      <button className="sx-icon" title="Session details" aria-label="Session details" onClick={() => open('details')}><Ellipsis/></button>
    </div>
    <button className="sx-reader-title" onClick={() => open('details')}><Mark text={row.title} query={query}/></button>
    <p className="sx-line sx-caption"><Folder size={14}/>{row.project} · {timeOf(row)}</p>
    {row.eventKinds?.length ? <button className="sx-line sx-strip" onClick={() => open('details')} aria-label="Recorded event breakdown">
      {row.eventKinds.map((kind,j) => <i key={j} data-kind={kind} title={kind}/>)}<span>{row.eventCount} events</span><ChevronRight size={13}/>
    </button> : null}
    <div className="sx-line sx-caption sx-coverage"><span data-state={row.history}>{row.historyText}</span><span>{row.outcome}</span></div>
    {error && <p className="hint" role="status">{error}</p>}
    <div className="sx-excerpt"><b>What you asked</b><p><Mark text={row.prompt || missing} query={query}/></p></div>
    <div className="sx-excerpt"><b>Last recorded reply</b><p><Mark text={row.reply || missing} query={query}/></p></div>
    <button className="sx-line sx-suggest" onClick={() => open('related')}><GitCompareArrows size={16}/>
      <span>{suggestion ? [suggestion.reason, vendors[vendorOf(suggestion.candidate)], suggestion.candidate.profile].join(' · ') : 'Find a comparison'}</span><ArrowRight size={15}/></button>
    <dl className="sx-stats"><div><dt>{row.durationBasis === 'Run time' ? 'Run time' : 'Recorded span'}</dt><dd>{duration(row.durationMs)}</dd></div>
      <div><dt>Turns</dt><dd>{row.turnCount ?? '—'}</dd></div><div><dt>Tool calls</dt><dd>{row.toolCount ?? '—'}</dd></div></dl>
    <div className="sx-line sx-actions"><InspectSessionButton selection={{key:row.key}} label="Inspect" ariaLabel="Inspect selected session"/>
      <CompareButton row={row} compact/><button className="sx-icon ml-auto" title="Download metadata only" aria-label="Download metadata only" onClick={() => saveMetadata(row)}><Download/></button></div>
  </section>;
}

export function SessionDetails({ row }: { row: SessionRow }) {
  const { notes } = useOrbitLibrary();
  const kinds = row.eventKinds ?? [];
  return <>
    <strong className="wrap-anywhere">{row.title}</strong>
    <p className="hint">{vendors[vendorOf(row)]} · {row.profile} · {row.clientText} · {timeOf(row)}</p>
    <p className="text-ui">{row.model || 'Model unknown'} · {row.tokens?.toLocaleString() ?? '—'} tokens · {row.tokenBasis || 'Usage unavailable'}</p>
    {kinds.length > 0 && <p className="hint">First {kinds.length} of {row.eventCount} recorded events · {[...new Set(kinds)].map(k => kinds.filter(event => event === k).length+' '+k).join(' · ')}</p>}
    {[['What you asked',row.prompt],['Last recorded reply',row.reply],['Your note',notes[row.key]]].map(([label,v]) => v && <section key={label} className="text-ui wrap-anywhere"><b>{label}</b><p>{v}</p></section>)}
    <p className="hint">Excerpts may be shortened. A dash means the preview has no recorded value. Inspect to check the full available evidence.</p>
    <InspectSessionButton selection={{key:row.key}}/>
  </>;
}
