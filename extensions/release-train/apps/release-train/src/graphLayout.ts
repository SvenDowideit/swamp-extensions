import type { Row } from './rows.ts';
import { BOX_H, BOX_W, GAP_X, PAD, shortName, stateColour, stateKey } from './graphTokens.ts';
import { arrange, lanes, place } from './graphOrder.ts';

export interface DiagramNode {
  key: string;
  label: string;
  detail: string;
  state: string;
  colour: string;
  x: number;
  y: number;
}

export interface DiagramEdge {
  from: string;
  to: string;
  optional: boolean;
  external: boolean;
  via?: { level: number; y: number }[];
}

export interface Diagram {
  nodes: DiagramNode[];
  edges: DiagramEdge[];
  width: number;
  height: number;
}

function collect(
  graph: Row | undefined,
  actionOnly: boolean,
): { rows: Row[]; edges: DiagramEdge[] } {
  const rows: Row[] = [...(graph?.nodes ?? [])];
  for (const ext of graph?.externalNodes ?? []) {
    rows.push({
      ...ext,
      publishState: 'external',
      onDiskVersion: ext.publishedStable,
    });
  }
  const visible = actionOnly
    ? rows.filter((row) => stateKey(row.publishState) !== 'uptodate')
    : rows;
  const names = new Set(visible.map((row) => String(row.name)));
  const edges: DiagramEdge[] = (graph?.edges ?? [])
    .filter((e: Row) =>
      e.from && e.to && names.has(String(e.from)) && names.has(String(e.to)))
    .map((e: Row) => ({
      from: String(e.from),
      to: String(e.to),
      optional: Boolean(e.optional),
      external: Boolean(e.external),
    }));
  return { rows: visible, edges };
}

function depths(rows: Row[], edges: DiagramEdge[]): Map<string, number> {
  const depth = new Map<string, number>();
  for (const row of rows) depth.set(String(row.name), 0);
  for (let pass = 0; pass < rows.length; pass++) {
    let moved = false;
    for (const edge of edges) {
      const target = depth.get(edge.to);
      const source = depth.get(edge.from);
      if (target === undefined || source === undefined) continue;
      if (source < target + 1) {
        depth.set(edge.from, target + 1);
        moved = true;
      }
    }
    if (!moved) break;
  }
  return depth;
}

function detailOf(row: Row): string {
  const bits: string[] = [];
  if (row.onDiskVersion) bits.push(String(row.onDiskVersion));
  if (row.channelAdvice?.channel) bits.push(String(row.channelAdvice.channel));
  if (typeof row.hygiene?.docsScore === 'number') {
    bits.push('docs ' + row.hygiene.docsScore);
  }
  return bits.join(' · ');
}

export function layoutGraph(
  graph: Row | undefined,
  actionOnly = false,
): Diagram {
  const { rows, edges } = collect(graph, actionOnly);
  const depth = depths(rows, edges);
  const layers = new Map<number, Row[]>();
  for (const row of rows) {
    const level = depth.get(String(row.name)) ?? 0;
    const list = layers.get(level) ?? [];
    list.push(row);
    layers.set(level, list);
  }
  arrange(layers, edges);
  const laid = lanes(layers, edges, place(layers, edges));
  const ys = laid.y;
  for (const edge of edges) {
    const via = laid.via.get(edge.from + '>' + edge.to);
    if (via) edge.via = via;
  }
  const nodes: DiagramNode[] = [];
  let widest = 0;
  let lowest = 0;
  for (const [level, list] of layers) {
    widest = Math.max(widest, level + 1);
    list.forEach((row) => {
      nodes.push({
        key: String(row.name),
        label: shortName(row.name),
        detail: detailOf(row),
        state: String(row.publishState ?? ''),
        colour: stateColour(row.publishState),
        x: PAD + level * (BOX_W + GAP_X),
        y: PAD + (ys.get(String(row.name)) ?? 0),
      });
    });
  }
  for (const node of nodes) lowest = Math.max(lowest, node.y);
  return {
    nodes,
    edges,
    width: PAD * 2 + Math.max(widest, 1) * (BOX_W + GAP_X),
    height: lowest + BOX_H + PAD,
  };
}

/** A dependency edge leaves the LEFT side of the extension that needs it and
 *  lands on the RIGHT side of the extension it needs, where the arrow is. */
export function edgePath(from: DiagramNode, to: DiagramNode): string {
  const x1 = from.x;
  const y1 = from.y + BOX_H / 2;
  const x2 = to.x + BOX_W;
  const y2 = to.y + BOX_H / 2;
  const bend = Math.max(24, (x1 - x2) / 2);
  return 'M ' + x1 + ' ' + y1 +
    ' C ' + (x1 - bend) + ' ' + y1 +
    ', ' + (x2 + bend) + ' ' + y2 +
    ', ' + x2 + ' ' + y2;
}


