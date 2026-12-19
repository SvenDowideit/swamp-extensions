import type { Row } from "./rows.ts";
import type { DiagramEdge } from "./graphLayout.ts";
import { BOX_H, GAP_Y } from "./graphTokens.ts";

/** Position of every node inside its own layer. */
function positions(layers: Row[][]): Map<string, number> {
  const pos = new Map<string, number>();
  for (const list of layers) {
    list.forEach((row, index) => pos.set(String(row.name), index));
  }
  return pos;
}

export function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[middle];
}

function scopeOf(row: Row): string {
  return String(row.name).split("/")[0];
}

function neighboursOf(edges: DiagramEdge[]): Map<string, string[]> {
  const near = new Map<string, string[]>();
  for (const edge of edges) {
    near.set(edge.from, [...(near.get(edge.from) ?? []), edge.to]);
    near.set(edge.to, [...(near.get(edge.to) ?? []), edge.from]);
  }
  return near;
}

function orderKey(
  row: Row,
  near: Map<string, string[]>,
  pos: Map<string, number>,
  current: Map<string, number>,
): number {
  const name = String(row.name);
  const at = (near.get(name) ?? [])
    .map((other) => pos.get(other))
    .filter((value) => value !== undefined) as number[];
  return at.length > 0 ? median(at) : (current.get(name) ?? 0);
}

/** Median order first, then keep each collective's boxes contiguous, so one
 *  scope's shared dependencies read as a block instead of interleaving. */
function cluster(
  list: Row[],
  near: Map<string, string[]>,
  pos: Map<string, number>,
  current: Map<string, number>,
): Row[] {
  const scored = list
    .map((row) => ({ row, at: orderKey(row, near, pos, current) }))
    .sort((a, b) => a.at - b.at);
  const groups = new Map<string, { at: number[]; rows: Row[] }>();
  for (const item of scored) {
    const key = scopeOf(item.row);
    const group = groups.get(key) ?? { at: [], rows: [] };
    group.at.push(item.at);
    group.rows.push(item.row);
    groups.set(key, group);
  }
  return [...groups.entries()]
    .sort((a, b) => median(a[1].at) - median(b[1].at))
    .flatMap(([, group]) => group.rows);
}

/** One order for the connected sets, used in every column, so a set keeps the
 *  same vertical band across the whole picture and its lines stay short. */
function setOrder(
  layers: Map<number, Row[]>,
  levels: number[],
  set: Map<string, number>,
): number[] {
  const bags = new Map<number, number[]>();
  for (const level of levels) {
    (layers.get(level) ?? []).forEach((row, index) => {
      const key = set.get(String(row.name)) ?? -1;
      bags.set(key, [...(bags.get(key) ?? []), index]);
    });
  }
  return [...bags.entries()]
    .sort((a, b) => median(a[1]) - median(b[1]))
    .map(([key]) => key);
}

/** Rebuild every column so the sets appear in that one order, which is what
 *  keeps a set's boxes near their own dependencies instead of drifting. */
function band(
  layers: Map<number, Row[]>,
  levels: number[],
  set: Map<string, number>,
) {
  const order = setOrder(layers, levels, set);
  for (const level of levels) {
    const list = layers.get(level) ?? [];
    const kept = order.flatMap((key) =>
      list.filter((row) => (set.get(String(row.name)) ?? -1) === key)
    );
    if (kept.length === list.length) layers.set(level, kept);
  }
}

function local(
  layers: Map<number, Row[]>,
  levels: number[],
  level: number,
  edges: DiagramEdge[],
): number {
  const at = levels.indexOf(level);
  let total = 0;
  if (at > 0) {
    total += crossingsBetween(
      layers.get(levels[at - 1]) ?? [],
      layers.get(level) ?? [],
      edges,
    );
  }
  if (at >= 0 && at < levels.length - 1) {
    total += crossingsBetween(
      layers.get(level) ?? [],
      layers.get(levels[at + 1]) ?? [],
      edges,
    );
  }
  return total;
}

/** Order each layer by where its neighbours sit, then cluster by scope. */
export function arrange(layers: Map<number, Row[]>, edges: DiagramEdge[]) {
  const levels = [...layers.keys()].sort((a, b) => a - b);
  const near = neighboursOf(edges);
  for (let sweep = 0; sweep < 8; sweep++) {
    const walk = sweep % 2 === 0 ? levels : [...levels].reverse();
    for (const level of walk) {
      const list = layers.get(level) ?? [];
      const pos = positions([...layers.values()]);
      const current = new Map(list.map((row, i) => [String(row.name), i]));
      layers.set(level, cluster(list, near, pos, current));
    }
  }
  // one set order for every column, then keep a set's boxes together
  const set = components(layers, edges);
  band(layers, levels, set);
  // then swap neighbouring boxes while that removes crossings
  for (let pass = 0; pass < 6; pass++) {
    let improved = false;
    for (const level of levels) {
      const list = layers.get(level) ?? [];
      for (let i = 1; i < list.length; i++) {
        const same = (key: string) => set.get(key) ?? -1;
        if (same(String(list[i - 1].name)) !== same(String(list[i].name))) {
          continue;
        }
        const before = local(layers, levels, level, edges);
        [list[i - 1], list[i]] = [list[i], list[i - 1]];
        if (local(layers, levels, level, edges) < before) {
          improved = true;
        } else {
          [list[i - 1], list[i]] = [list[i], list[i - 1]];
        }
      }
    }
    if (!improved) break;
  }
}

/** Relative y of each row, with extra room around boxes carrying many edges
 *  so their lines do not pile up in one narrow band. */
function rowOffsets(
  list: Row[],
  near: Map<string, string[]>,
  set: Map<string, number>,
): number[] {
  const rows: number[] = [];
  let at = 0;
  let previous = -2;
  for (const row of list) {
    const key = set.get(String(row.name)) ?? -1;
    if (key !== previous) {
      if (previous !== -2) at += 22;
      previous = key;
    }
    rows.push(at);
    const degree = (near.get(String(row.name)) ?? []).length;
    at += BOX_H + GAP_Y + Math.min(degree, 9) * 3;
  }
  return rows;
}

/** Slide each layer up or down as a block so its boxes line up with their
 *  neighbours. Whole-layer moves keep the picture compact: the height stays
 *  that of the fullest column, so nothing drifts off into empty space. */
export function place(
  layers: Map<number, Row[]>,
  edges: DiagramEdge[],
): Map<string, number> {
  const levels = [...layers.keys()].sort((a, b) => a - b);
  const near = neighboursOf(edges);
  const set = components(layers, edges);
  const rows = new Map<number, number[]>();
  const offset = new Map<number, number>();
  const y = new Map<string, number>();
  for (const level of levels) {
    const list = layers.get(level) ?? [];
    const rowY = rowOffsets(list, near, set);
    rows.set(level, rowY);
    offset.set(level, -median(rowY));
    list.forEach((row, i) =>
      y.set(String(row.name), rowY[i] + (offset.get(level) ?? 0))
    );
  }
  for (let sweep = 0; sweep < 10; sweep++) {
    const walk = sweep % 2 === 0 ? levels : [...levels].reverse();
    for (const level of walk) {
      const list = layers.get(level) ?? [];
      const rowY = rows.get(level) ?? [];
      const want: number[] = [];
      list.forEach((row, i) => {
        const at = (near.get(String(row.name)) ?? [])
          .map((other) => y.get(other))
          .filter((value) => value !== undefined) as number[];
        want.push(
          at.length > 0 ? median(at) - rowY[i] : (offset.get(level) ?? 0),
        );
      });
      offset.set(level, median(want));
      list.forEach((row, i) =>
        y.set(String(row.name), rowY[i] + (offset.get(level) ?? 0))
      );
    }
  }
  // move whole blocks (runs of one set) so each sits where its neighbours are,
  // which keeps a set's boxes beside the things they depend on
  const blocksOf = (level: number) => {
    const list = layers.get(level) ?? [];
    const blocks: { end: number; rows: Row[]; start: number }[] = [];
    let previous = -2;
    for (const row of list) {
      const key = set.get(String(row.name)) ?? -1;
      const at = y.get(String(row.name)) ?? 0;
      const last = blocks[blocks.length - 1];
      if (!last || key !== previous) {
        blocks.push({ end: at + BOX_H, rows: [row], start: at });
        previous = key;
      } else {
        last.rows.push(row);
        last.end = Math.max(last.end, at + BOX_H);
      }
    }
    return blocks;
  };
  for (let pass = 0; pass < 8; pass++) {
    const walk = pass % 2 === 0 ? levels : [...levels].reverse();
    for (const level of walk) {
      let cursor = -Infinity;
      for (const block of blocksOf(level)) {
        const wants = block.rows.map((row) => {
          const at = (near.get(String(row.name)) ?? [])
            .map((other) => y.get(other))
            .filter((value) => value !== undefined) as number[];
          const own = y.get(String(row.name)) ?? 0;
          return at.length > 0 ? median(at) - (own - block.start) : block.start;
        });
        const want = median(wants);
        const start = Math.max(want, cursor);
        const shift = start - block.start;
        if (shift !== 0) {
          for (const row of block.rows) {
            y.set(String(row.name), (y.get(String(row.name)) ?? 0) + shift);
          }
        }
        cursor = block.end + shift + 22;
      }
    }
  }
  const top = Math.min(...[...y.values()]);
  for (const [name, value] of y) y.set(name, value - top);
  return y;
}

/** Crossings between two neighbouring layers, from their row positions. */
export function crossingsBetween(
  upper: Row[],
  lower: Row[],
  edges: DiagramEdge[],
): number {
  const up = new Map(upper.map((row, i) => [String(row.name), i]));
  const low = new Map(lower.map((row, i) => [String(row.name), i]));
  const pairs: { a: number; b: number }[] = [];
  for (const edge of edges) {
    if (up.has(edge.from) && low.has(edge.to)) {
      pairs.push({ a: up.get(edge.from) ?? 0, b: low.get(edge.to) ?? 0 });
    } else if (up.has(edge.to) && low.has(edge.from)) {
      pairs.push({ a: up.get(edge.to) ?? 0, b: low.get(edge.from) ?? 0 });
    }
  }
  let count = 0;
  for (let i = 0; i < pairs.length; i++) {
    for (let j = i + 1; j < pairs.length; j++) {
      if ((pairs[i].a - pairs[j].a) * (pairs[i].b - pairs[j].b) < 0) count++;
    }
  }
  return count;
}

export function crossings(
  layers: Map<number, Row[]>,
  edges: DiagramEdge[],
): number {
  const levels = [...layers.keys()].sort((a, b) => a - b);
  let total = 0;
  for (let i = 1; i < levels.length; i++) {
    total += crossingsBetween(
      layers.get(levels[i - 1]) ?? [],
      layers.get(levels[i]) ?? [],
      edges,
    );
  }
  return total;
}

/** Connected sets of extensions: the groups that belong together. */
function components(
  layers: Map<number, Row[]>,
  edges: DiagramEdge[],
): Map<string, number> {
  const parent = new Map<string, string>();
  for (const list of layers.values()) {
    for (const row of list) parent.set(String(row.name), String(row.name));
  }
  const root = (name: string): string => {
    let at = parent.get(name) ?? name;
    while (at !== (parent.get(at) ?? at)) at = parent.get(at) ?? at;
    return at;
  };
  for (const edge of edges) {
    const a = root(edge.from);
    const b = root(edge.to);
    if (a !== b) parent.set(a, b);
  }
  const ids = new Map<string, number>();
  const out = new Map<string, number>();
  for (const name of parent.keys()) {
    const key = root(name);
    if (!ids.has(key)) ids.set(key, ids.size);
    out.set(name, ids.get(key) ?? 0);
  }
  return out;
}

export interface Lane {
  level: number;
  y: number;
}

/** A long edge may not cross a box: widen the box-free gap of every column it
 *  skips and route it through those lanes. */
export function lanes(
  layers: Map<number, Row[]>,
  edges: DiagramEdge[],
  placed: Map<string, number>,
): { y: Map<string, number>; via: Map<string, Lane[]> } {
  const levelOf = new Map<string, number>();
  for (const [level, list] of layers) {
    for (const row of list) levelOf.set(String(row.name), level);
  }
  const extra = new Map<string, number>();
  const gaps = new Map<string, number>();
  const long: { key: string; levels: number[] }[] = [];
  for (const edge of edges) {
    const a = levelOf.get(edge.from);
    const b = levelOf.get(edge.to);
    if (a === undefined || b === undefined) continue;
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    if (hi - lo < 2) continue;
    const key = edge.from + ">" + edge.to;
    const skip: number[] = [];
    for (let level = lo + 1; level < hi; level++) skip.push(level);
    long.push({ key, levels: skip });
    const want = ((placed.get(edge.from) ?? 0) + (placed.get(edge.to) ?? 0)) /
      2;
    for (const level of skip) {
      const list = layers.get(level) ?? [];
      let gap = 0;
      while (
        gap < list.length && (placed.get(String(list[gap].name)) ?? 0) < want
      ) {
        gap++;
      }
      const at = level + ":" + gap;
      extra.set(at, (extra.get(at) ?? 0) + 10);
      gaps.set(key + "@" + level, gap);
    }
  }
  const inGap = new Map<string, string[]>();
  for (const item of long) {
    for (const level of item.levels) {
      const at = level + ":" + (gaps.get(item.key + "@" + level) ?? 0);
      inGap.set(at, [...(inGap.get(at) ?? []), item.key]);
    }
  }
  for (const [at, keys] of inGap) extra.set(at, 7 * (keys.length + 1));
  const y = new Map(placed);
  const levels = [...layers.keys()].sort((a, b) => a - b);
  if (extra.size > 0) {
    for (const level of levels) {
      const list = layers.get(level) ?? [];
      let shift = 0;
      list.forEach((row, index) => {
        if (index > 0) shift += extra.get(level + ":" + index) ?? 0;
        if (shift > 0) {
          y.set(String(row.name), (y.get(String(row.name)) ?? 0) + shift);
        }
      });
    }
  }
  const via = new Map<string, Lane[]>();
  for (const item of long) {
    const points: Lane[] = [];
    for (const level of item.levels) {
      const gap = gaps.get(item.key + "@" + level) ?? 0;
      const keys = inGap.get(level + ":" + gap) ?? [];
      const rank = Math.max(0, keys.indexOf(item.key));
      const spread = rank - (keys.length - 1) / 2;
      points.push({ level, y: gapY(layers, y, level, gap) + spread * 7 });
    }
    // travel is right to left, so the waypoints go in from the right
    via.set(item.key, points.reverse());
  }
  return { y, via };
}

/** Middle of the box-free band at `gap` in one column. */
function gapY(
  layers: Map<number, Row[]>,
  y: Map<string, number>,
  level: number,
  gap: number,
): number {
  const list = layers.get(level) ?? [];
  if (list.length === 0) return 0;
  const half = (BOX_H + GAP_Y) / 2;
  if (gap <= 0) return (y.get(String(list[0].name)) ?? 0) - half;
  if (gap >= list.length) {
    const last = list[list.length - 1];
    return (y.get(String(last.name)) ?? 0) + BOX_H + half;
  }
  const above = y.get(String(list[gap - 1].name)) ?? 0;
  const below = y.get(String(list[gap].name)) ?? 0;
  return (above + BOX_H + below) / 2;
}
