import type { SessionRow } from '@/api/types';
import { vendorOf, vendors } from '@/lib/session-search';

export const orbitColors = ['#7faaff', '#70d6b3', '#e6a56d', '#bd9efa', '#ee8dac', '#7dcbe9'];
export const pageSize = 7;

export function orbitVendor(row: SessionRow) {
  return vendors[vendorOf(row)];
}

// Number repeated tasks once, in snapshot order. Filtering should not rename them.
export function orbitGroups(rows: SessionRow[], perspective: string) {
  if (perspective === 'Tasks') {
    const counts = new Map<string, number>();
    const tasks = new Map<string, string>();
    for (const { promptGroup: key } of rows) {
      if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    for (const [key, count] of counts) {
      if (count > 1) tasks.set(key, `Task ${tasks.size + 1}`);
    }
    return (row: SessionRow) => row.promptGroup ? tasks.get(row.promptGroup) ?? 'Single attempts' : 'No indexed prompt';
  }
  return (row: SessionRow) => {
    switch (perspective) {
      case 'Profiles': return `${row.profile} · ${orbitVendor(row)}`;
      case 'Vendors': return orbitVendor(row);
      case 'Models': return row.model || 'Unknown model';
      default: return row.project || 'Unknown project';
    }
  };
}

export function orbitGroup(row: SessionRow, perspective: string, rows: SessionRow[] = [row]) {
  return orbitGroups(rows, perspective)(row);
}

export function groupSessions(rows: SessionRow[], perspective: string) {
  const name = orbitGroups(rows, perspective);
  const groups = new Map<string, SessionRow[]>();
  for (const row of rows) {
    const label = name(row);
    const group = groups.get(label);
    if (group) group.push(row);
    else groups.set(label, [row]);
  }
  return [...groups].sort((a, b) => b[1].length - a[1].length)
    .map(([label, sessions], index) => ({ index, label, sessions }));
}

// Horizontal and vertical anchors are relative to the map. All radii are
// measured at 756 × 375 (desktop) or 355 × 400 (phone) before zooming.
type Placement = [x: number, y: number, radius: number, major: number, minor: number, tilt: number];

function positions(count: number, phone: boolean): Placement[] {
  switch (count) {
    case 1: return phone ? [[.5, .455, 45, 130, 95, -12]] : [[.5, .455, 61, 217, 102, -12]];
    case 2: return phone
      ? [[.5, .21, 33, 103, 54, 10], [.5, .69, 33, 103, 54, -10]]
      : [[.255, .445, 38, 122, 64, -15], [.745, .445, 38, 122, 64, 15]];
    case 3: return phone
      ? [[.5, .247, 34, 113, 67, -13], [.25, .703, 22, 63, 41, 12], [.75, .71, 22, 63, 41, -12]]
      : [[.5, .277, 37, 120, 67, -12], [.204, .674, 30, 94, 52, -15], [.796, .674, 30, 94, 52, 15]];
    case 4: return [.24, .76, .24, .76].map((x, i) => [
      x, i < 2 ? .21 : .7, phone ? 21 : 32, phone ? 62 : 106, phone ? 38 : 52, i % 2 ? 14 : -14,
    ]);
    case 7: return phone
      ? [[.50, .431, 30, 85, 47, -12], [.2, .15, 18, 49, 32, 12], [.78, .14, 18, 51, 29, -17],
        [.17, .71, 16, 43, 29, -16], [.82, .70, 16, 46, 29, 17], [.51, .827, 14, 39, 23, -12], [.51, .076, 11, 30, 18, -7]]
      : [[.5, .432, 38, 122, 60, -14], [.175, .2, 25, 78, 40, 17], [.823, .192, 24, 80, 40, -15],
        [.16, .695, 23, 75, 43, -17], [.835, .67, 24, 80, 42, 19], [.5, .81, 18, 67, 34, -8], [.487, .091, 14, 55, 26, 9]];
    default: return phone
      ? [[.49, .424, 29, 79, 49, -12], [.222, .142, 17, 51, 29, 15], [.78, .14, 18, 53, 30, -19],
        [.208, .721, 17, 47, 30, 18], [.79, .709, 16, 46, 29, -18], [.5, .84, 13, 39, 23, 9]]
      : [[.493, .384, 42, 128, 65, -13], [.19, .224, 25, 81, 44, 17], [.8, .207, 26, 85, 44, -17],
        [count === 5 ? .205 : .164, .695, 23, 75, 43, -17], [count === 5 ? .79 : .835, .666, 24, 80, 42, 19],
        [.51, .791, 18, 67, 34, -8]];
  }
}

export function layoutGroups(
  groups: ReturnType<typeof groupSessions>, width: number, height: number, zoom: number,
) {
  const phone = width < 480;
  const single = groups.length === 1;
  const anchors = positions(groups.length, phone);
  const scale = zoom * (phone ? Math.min(width / 355, height / 400, 1.15) : Math.min(width / 756, height / 375, 1.27));
  const placed: { x: number; y: number }[] = [];
  return groups.map(({ index, label, sessions }, i) => {
    const [px, py, radius, major, minor, angle] = anchors[i]!;
    const cos = Math.cos(angle * Math.PI / 180), sin = Math.sin(angle * Math.PI / 180);
    const size = Math.max(12, Math.round(radius * scale));
    const b = Math.max(size + 12, minor * scale), a = Math.max(b, major * scale);
    const maxX = Math.hypot(a * cos, b * sin);
    const maxY = Math.hypot(a * sin, b * cos);
    const x = Math.max(maxX + 13, Math.min(width - maxX - 13, Math.round(width * px)));
    const y = Math.max(maxY + 13, Math.min(height - maxY - 13, Math.round(height * py)));
    const stamp = single && width >= 600 && sessions.length <= 12;
    const caption = Math.min(height - y - 11, stamp ? size + 17 : maxY + 20);
    const labelWidth = Math.min(single ? width - 32 : width * .31, 2 * Math.min(x, width - x) - 4);
    // Keep distinct targets on small ellipses. Use the shortest chord as a
    // lower bound, then split evenly to avoid one oversized final batch.
    const capacity = Math.max(2, Math.floor(Math.PI / Math.asin(Math.min(1, 12 / b))));
    let slots = Math.min(sessions.length, capacity, phone && !single ? 12 : 24);
    const position = (n: number) => {
      const t = (n / slots + (.875 + index * .19) % 1) * Math.PI * 2;
      const dx = cos * a * Math.cos(t) - sin * b * Math.sin(t);
      const dy = sin * a * Math.cos(t) + cos * b * Math.sin(t);
      return { x: x + dx, y: y + dy, dx: dx / a, dy: dy / b };
    };
    // At higher zoom adjacent ellipses can cross. Rotate the set of dots
    // around its planet before packing more sessions into each target.
    let points;
    outer: for (; slots >= 1; slots--) {
      for (let step = 0; step < 12; step++) {
        const candidate = Array.from({ length: slots }, (_, n) => position(n + step / 12));
        if (candidate.every(dot => placed.every(other =>
          (dot.x - other.x) ** 2 + (dot.y - other.y) ** 2 >= 24 ** 2))) {
          points = candidate;
          break outer;
        }
      }
    }
    points ??= [{ x: x + a, y, dx: 1, dy: 0 }];
    placed.push(...points);
    const dots = points.map((point, n) => ({
      ...point,
      rows: sessions.slice(Math.floor(n * sessions.length / points.length), Math.floor((n + 1) * sessions.length / points.length)),
    }));
    return { label, index, sessions, x, y, angle, a, b, size, dots, caption, labelWidth, stamp };
  });
}
