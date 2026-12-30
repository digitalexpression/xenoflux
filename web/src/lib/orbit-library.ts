import { useSyncExternalStore } from 'react';

interface OrbitLibrary {
  bookmarks: string[];
  notes: Record<string, string>;
  pairs: { name: string; href: string }[];
  searches: string[];
  reducedMotion: boolean;
}

const key = 'xenoflux.orbit.v1';
const empty: OrbitLibrary = { bookmarks: [], notes: {}, pairs: [], searches: [], reducedMotion: false };
const reportPath = /^\/(?:reports|sessions)\/[\w%.-]+(?:[?#][^\s]*)?$/;
function read(): OrbitLibrary {
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) ?? 'null') as OrbitLibrary;
    const strings = (list: unknown): list is string[] => Array.isArray(list) && list.every(v => typeof v === 'string');
    if (strings(saved?.bookmarks) && strings(saved.searches) && saved.notes && typeof saved.notes === 'object'
      && Object.values(saved.notes).every(v => typeof v === 'string') && Array.isArray(saved.pairs)
      && saved.pairs.every(p => typeof p?.name === 'string' && reportPath.test(p.href))) return saved;
  } catch { /* Private windows may disable storage. */ }
  return empty;
}

let library = read();
let recent: string[] = [];
function rememberSearch(value: string) {
  const cleaned = value.trim();
  if (cleaned) recent = [cleaned, ...recent.filter(v => v !== cleaned)].slice(0,5);
}
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

// Only user-authored text, opaque references and view preferences belong here.
// Preview text and replay evidence stay in the mounted reader.
function update(patch: Partial<OrbitLibrary>) {
  library = { ...library, ...patch };
  try { sessionStorage.setItem(key, JSON.stringify(library)); } catch { /* Keep working in memory. */ }
  listeners.forEach(listener => listener());
}
function toggleBookmark(id: string) {
  const { bookmarks } = library;
  update({ bookmarks: bookmarks.includes(id) ? bookmarks.filter(k => k !== id) : [...bookmarks, id] });
}
function saveNote(id: string, value: string) {
  const notes = { ...library.notes };
  if (value.trim()) notes[id] = value.trim();
  else delete notes[id];
  update({ notes });
}
function savePair(name: string, href: string) {
  if (!reportPath.test(href)) return;
  const others = library.pairs.filter(p => p.href !== href);
  update({ pairs: name.trim() ? [{ name: name.trim(), href }, ...others] : others });
}
function toggleSearch(query: string) {
  const value = query.trim();
  if (value) update({ searches: library.searches.includes(value) ? library.searches.filter(s => s !== value) : [value, ...library.searches] });
}
export function useOrbitLibrary() {
  const state = useSyncExternalStore(subscribe, () => library, () => empty);
  return { ...state, recent, rememberSearch, saveNote, toggleBookmark, savePair, toggleSearch,
    setReducedMotion: (reducedMotion: boolean) => update({ reducedMotion }) };
}
