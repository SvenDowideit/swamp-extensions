// The diagram as SVG markup. graphLayout.ts decides the geometry; this file
// only turns it into text, so the page needs no JavaScript to draw itself.
import type { Row } from "./rows.ts";
import { BOX_H, BOX_W, GAP_X, PAD } from "./graphTokens.ts";
import { type DiagramNode, edgePath, layoutGraph } from "./graphLayout.ts";

interface Lane {
  level: number;
  y: number;
}

function num(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function path(
  from: DiagramNode,
  to: DiagramNode,
  via?: Lane[],
): string {
  const sx = num(from.x);
  const sy = num(from.y + BOX_H / 2);
  if (!via || via.length === 0) return edgePath(from, to);
  const parts = ["M " + sx + " " + sy];
  for (const lane of via) {
    const left = PAD + lane.level * (BOX_W + GAP_X);
    parts.push("L " + num(left + BOX_W) + " " + num(lane.y));
    parts.push("L " + num(left) + " " + num(lane.y));
  }
  parts.push(
    "L " + num(to.x + BOX_W) + " " + num(to.y + BOX_H / 2),
  );
  return parts.join(" ");
}

function esc(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function box(node: DiagramNode): string {
  return "<g><title>" + esc(node.key + " \u2014 " + node.state) + "</title>" +
    '<rect x="' + num(node.x) + '" y="' + num(node.y) +
    '" width="' + BOX_W + '" height="' + BOX_H + '" rx="6" fill="' +
    node.colour + '" fill-opacity="0.14" stroke="' + node.colour +
    '"/>' +
    '<text x="' + num(node.x + 10) + '" y="' + num(node.y + 14) +
    '" class="n1">' + esc(node.label) + "</text>" +
    '<text x="' + num(node.x + 10) + '" y="' + num(node.y + 28) +
    '" class="n2">' + esc(node.detail) + "</text></g>";
}

export function graphSvg(graph?: Row): string {
  const laid = layoutGraph(graph);
  if (laid.nodes.length === 0) return "";
  const byKey = new Map(laid.nodes.map((node) => [node.key, node]));
  const out: string[] = [];
  out.push(
    '<svg width="' + laid.width + '" height="' + laid.height +
      '" viewBox="0 0 ' + laid.width + " " + laid.height +
      '" role="img" aria-label="Extension dependency graph">' +
      '<defs><marker id="a" viewBox="0 0 8 8" refX="8" refY="4" ' +
      'markerWidth="7" markerHeight="7" orient="auto">' +
      '<path d="M0,0 L8,4 L0,8 z" fill="context-stroke"/></marker></defs>',
  );
  for (const edge of laid.edges) {
    const from = byKey.get(edge.from);
    const to = byKey.get(edge.to);
    if (!from || !to) continue;
    const quiet = edge.optional || edge.external;
    out.push(
      '<path d="' + path(from, to, edge.via) +
        '" fill="none" stroke="' +
        (quiet
          ? "var(--swamp-cancelled, #7fa88a)"
          : "var(--muted-foreground, #7a7a7a)") +
        '" stroke-opacity="0.65" stroke-linejoin="round"' +
        (edge.optional ? ' stroke-dasharray="4 3"' : "") +
        ' marker-end="url(#a)"/>',
    );
  }
  for (const node of laid.nodes) out.push(box(node));
  out.push("</svg>");
  return out.join("");
}
