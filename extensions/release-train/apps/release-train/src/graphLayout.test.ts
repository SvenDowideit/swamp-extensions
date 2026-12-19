import { expect, test } from 'bun:test';
import { edgePath, layoutGraph } from './graphLayout.ts';
import { BOX_H, BOX_W, GAP_Y } from './graphTokens.ts';
import { arrange, crossings, lanes, place } from './graphOrder.ts';

const graph = {
  nodes: [
    { name: '@a/leaf', onDiskVersion: '1.0.0', publishState: 'up-to-date' },
    { name: '@a/mid', onDiskVersion: '2.0.0', publishState: 'promote' },
  ],
  edges: [{ from: '@a/mid', to: '@a/leaf', optional: false }],
  externalNodes: [{ name: '@b/ext', publishedStable: '9.9.9' }],
};

test('dependencies sit left of their dependents', () => {
  const { nodes, edges, width, height } = layoutGraph(graph);
  const leaf = nodes.find((n) => n.key === '@a/leaf');
  const mid = nodes.find((n) => n.key === '@a/mid');
  expect(leaf && mid && leaf.x < mid.x).toBe(true);
  expect(nodes.find((n) => n.key === '@b/ext')?.state).toBe('external');
  expect(edges.length).toBe(1);
  expect(width).toBeGreaterThan(0);
  expect(height).toBeGreaterThan(0);
});

test('an empty graph lays out nothing', () => {
  expect(layoutGraph(undefined).nodes.length).toBe(0);
});

test('straightening aligns a pair and never overlaps a layer', () => {
  const pair = new Map([
    [0, [{ name: '@a/leaf' }]],
    [1, [{ name: '@a/mid' }]],
  ]);
  const ys = place(pair, [
    { from: '@a/mid', to: '@a/leaf', optional: false, external: false },
  ]);
  const gap = Math.abs((ys.get('@a/mid') ?? 0) - (ys.get('@a/leaf') ?? 0));
  expect(gap).toBeLessThan(BOX_H + GAP_Y);

  const wide = new Map([[0, [{ name: 'a' }, { name: 'b' }, { name: 'c' }]]]);
  const stacked = place(wide, []);
  const rows = ['a', 'b', 'c'].map((n) => stacked.get(n) ?? 0)
    .sort((x, y) => x - y);
  expect(rows[1] - rows[0]).toBeGreaterThanOrEqual(BOX_H + GAP_Y);
  expect(rows[2] - rows[1]).toBeGreaterThanOrEqual(BOX_H + GAP_Y);
});

test('a full graph stays inside its fullest column', () => {
  const layers = new Map([
    [0, ['a', 'b', 'c', 'd', 'e', 'f'].map((name) => ({ name }))],
    [1, ['g', 'h', 'i', 'j', 'k', 'l'].map((name) => ({ name }))],
  ]);
  const edges = [
    { from: 'g', to: 'a', optional: false, external: false },
    { from: 'h', to: 'a', optional: false, external: false },
    { from: 'i', to: 'b', optional: false, external: false },
  ];
  const ys = [...place(layers, edges).values()];
  const span = Math.max(...ys) - Math.min(...ys);
  expect(span).toBeLessThanOrEqual(2 * 6 * (BOX_H + GAP_Y));
});

test('an edge leaves the dependent and lands on its dependency', () => {
  const { nodes } = layoutGraph(graph);
  const leaf = nodes.find((n) => n.key === '@a/leaf');
  const mid = nodes.find((n) => n.key === '@a/mid');
  if (!leaf || !mid) throw new Error('missing nodes');
  const path = edgePath(mid, leaf);
  expect(path.startsWith('M ' + mid.x + ' ')).toBe(true);
  expect(path.endsWith(' ' + (leaf.x + BOX_W) + ' ' + (leaf.y + BOX_H / 2)))
    .toBe(true);
});

test('ordering removes crossings that sets do not need', () => {
  const layers = new Map([
    [0, [{ name: 'a' }, { name: 'b' }]],
    [1, [{ name: 'x' }, { name: 'y' }]],
  ]);
  const edges = [
    { from: 'x', to: 'b', optional: false, external: false },
    { from: 'y', to: 'a', optional: false, external: false },
  ];
  arrange(layers, edges);
  expect(crossings(layers, edges)).toBe(0);
});

test('a skipping edge gets a lane clear of the boxes', () => {
  const layers = new Map([
    [0, [{ name: 'a' }]],
    [1, [{ name: 'p' }, { name: 'q' }]],
    [2, [{ name: 'z' }]],
  ]);
  const edges = [{ from: 'z', to: 'a', optional: false, external: false }];
  const placed = new Map([['a', 0], ['p', 0], ['q', 46], ['z', 0]]);
  const lane = lanes(layers, edges, placed).via.get('z>a') ?? [];
  expect(lane.length).toBe(1);
  expect(lane[0].level).toBe(1);
  expect(lane[0].y).toBeLessThan(0);
});

