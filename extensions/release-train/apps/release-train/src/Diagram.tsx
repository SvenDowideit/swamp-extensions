import type { Row } from './rows.ts';
import { BOX_H, BOX_W, GAP_X, PAD } from './graphTokens.ts';
import { edgePath, layoutGraph, type DiagramNode } from './graphLayout.ts';

function edgeD(
  from: DiagramNode,
  to: DiagramNode,
  via?: { level: number; y: number }[],
): string {
  if (!via || via.length === 0) return edgePath(from, to);
  const parts = ['M ' + from.x + ' ' + (from.y + BOX_H / 2)];
  for (const lane of via) {
    const left = PAD + lane.level * (BOX_W + GAP_X);
    parts.push('L ' + (left + BOX_W) + ' ' + lane.y);
    parts.push('L ' + left + ' ' + lane.y);
  }
  parts.push('L ' + (to.x + BOX_W) + ' ' + (to.y + BOX_H / 2));
  return parts.join(' ');
}

function NodeBox({ node }: { node: DiagramNode }) {
  return (
    <g>
      <title>{node.key + ' — ' + node.state}</title>
      <rect
        x={node.x}
        y={node.y}
        width={BOX_W}
        height={BOX_H}
        rx={6}
        fill={node.colour}
        fillOpacity={0.14}
        stroke={node.colour}
      />
      <text
        x={node.x + 10}
        y={node.y + 14}
        className="fill-foreground text-[11px] font-medium"
      >
        {node.label}
      </text>
      <text
        x={node.x + 10}
        y={node.y + 28}
        className="fill-muted-foreground text-[10px]"
      >
        {node.detail}
      </text>
    </g>
  );
}

export function Diagram(
  { graph, actionOnly }: { graph?: Row; actionOnly?: boolean },
) {
  const { nodes, edges, width, height } = layoutGraph(graph, actionOnly ?? false);
  if (nodes.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        No dependency graph yet — run the analysis.
      </p>
    );
  }
  const byKey = new Map(nodes.map((node) => [node.key, node]));
  return (
    <div className="overflow-auto rounded-md border border-border">
      <svg
        width={width}
        height={height}
        role="img"
        aria-label="Extension dependency graph"
      >
        <defs>
          <marker
            id="dep-arrow"
            viewBox="0 0 8 8"
            refX="8"
            refY="4"
            markerWidth="7"
            markerHeight="7"
            orient="auto"
          >
            <path d="M0,0 L8,4 L0,8 z" fill="context-stroke" />
          </marker>
        </defs>
        {edges.map((edge) => {
          const from = byKey.get(edge.from);
          const to = byKey.get(edge.to);
          if (!from || !to) return null;
          const quiet = edge.optional || edge.external;
          return (
            <path
              key={edge.from + '>' + edge.to}
              d={edgeD(from, to, edge.via)}
              strokeLinejoin="round"
              fill="none"
              stroke={quiet
                ? 'var(--swamp-cancelled, #7fa88a)'
                : 'var(--muted-foreground, #7a7a7a)'}
              strokeOpacity={0.65}
              strokeDasharray={edge.optional ? '4 3' : undefined}
              markerEnd="url(#dep-arrow)"
            />
          );
        })}
        {nodes.map((node) => <NodeBox key={node.key} node={node} />)}
      </svg>
    </div>
  );
}


