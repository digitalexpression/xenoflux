import { useSyncExternalStore } from 'react';
import type { SessionRow, Side } from '@/api/types';

/**
 * The two sessions picked for a comparison. Picking happens wherever sessions
 * are listed, so the pair lives outside any page and survives navigation and
 * reload within this window. Left is side A.
 */
export interface Tray { left: SessionRow | null; right: SessionRow | null }

const KEY = 'xenoflux.comparison-tray';
const EMPTY: Tray = { left: null, right: null };

function read(): Tray {
  try {
    const stored = JSON.parse(window.sessionStorage.getItem(KEY) ?? 'null') as Partial<Tray> | null;
    return { left: stored?.left?.key ? stored.left : null, right: stored?.right?.key ? stored.right : null };
  } catch { return EMPTY; }
}

let tray: Tray = typeof window === 'undefined' ? EMPTY : read();
const listeners = new Set<() => void>();

// Only retain the identity and labels needed by the tray and picker.
function identity(row: SessionRow | null) {
  if (!row) return null;
  const { key, title, vendor, timestamp, profile, client, clientText, project, recordedAt, turns, history, historyText } = row;
  return { key, title, vendor, timestamp, profile, client, clientText, project, recordedAt, turns, history, historyText };
}

function write(next: Tray) {
  tray = { left: identity(next.left), right: identity(next.right) };
  try {
    if (next.left || next.right) window.sessionStorage.setItem(KEY, JSON.stringify(tray));
    else window.sessionStorage.removeItem(KEY);
  } catch { /* the pair still holds for this page */ }
  listeners.forEach(listener => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useTray(): Tray {
  return useSyncExternalStore(subscribe, () => tray, () => EMPTY);
}

export const traySide = (current: Tray, key: string): Side | null =>
  current.left?.key === key ? 'a' : current.right?.key === key ? 'b' : null;
export const trayFull = (current: Tray) => Boolean(current.left && current.right);

/** Remove a picked session, or put a new one on the first free side. A full tray ignores new sessions. */
export function toggleTray(row: SessionRow) {
  if (tray.left?.key === row.key) write({ ...tray, left: null });
  else if (tray.right?.key === row.key) write({ ...tray, right: null });
  else if (!tray.left) write({ ...tray, left: row });
  else if (!tray.right) write({ ...tray, right: row });
}
export function swapTray() { write({ left: tray.right, right: tray.left }); }
export function clearTray() { write(EMPTY); }
export function setTrayPair(left: SessionRow, right: SessionRow) {
  if (left.key !== right.key) write({ left, right });
}

// Keep the picker available for revisiting recent comparisons in this window.
// A report never changes in place, and the task declaration stays with it.
const recentPairs = new Map<string, [SessionRow, SessionRow]>();
export function rememberPair(ref: string, a: SessionRow, b: SessionRow) {
  recentPairs.set(ref, [identity(a)!, identity(b)!]);
  if (recentPairs.size > 20) recentPairs.delete(recentPairs.keys().next().value!);
}
export function pairForReport(ref: string) { return recentPairs.get(ref); }
