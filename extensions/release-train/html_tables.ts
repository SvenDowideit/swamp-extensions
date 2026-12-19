// The two tables on the page, as markup. Both are rendered from the same rows
// the analysis writes to its own data, so the page and the data never differ.
import type { Row } from "./rows.ts";
import { channels } from "./rows.ts";

export function esc(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function row(cells: string[]): string {
  return "<tr>" + cells.join("") + "</tr>";
}

function cell(value: unknown, className?: string): string {
  return "<td" + (className ? ' class="' + className + '"' : "") + ">" +
    esc(value) + "</td>";
}

function table(labels: string[], body: string): string {
  const head = labels.map((label) => "<th>" + label + "</th>").join("");
  return "<table><thead><tr>" + head + "</tr></thead><tbody>" + body +
    "</tbody></table>";
}

export function nodesTable(nodes: Row[]): string {
  if (!nodes || nodes.length === 0) {
    return '<p class="note muted">No extensions analysed yet.</p>';
  }
  const list = [...nodes].sort((a, b) =>
    String(a.name).localeCompare(String(b.name))
  );
  const body = list.map((n) =>
    row([
      cell(n.name),
      cell(n.onDiskVersion ?? "-"),
      cell(channels(n.published).map((c) => c.join(" ")).join(", ") || "-"),
      cell(n.publishState ?? "-"),
      cell(n.channelAdvice?.channel ?? "-"),
      cell(
        [n.hygiene?.docsGrade, n.hygiene?.docsScore]
          .filter((v) => v !== undefined && v !== null).join(" "),
      ),
      cell(n.hygiene?.issues?.length ?? 0),
    ])
  ).join("");
  return table(
    ["Extension", "Disk", "Published", "State", "Advice", "Docs", "Issues"],
    body,
  );
}

export function planTable(plan: Row): string {
  const steps: Row[] = plan?.steps ?? [];
  if (steps.length === 0) {
    return '<p class="note muted">Nothing to publish.</p>';
  }
  const body = steps.map((step) =>
    row([
      cell(step.order),
      cell(step.name),
      cell(step.state),
      cell(step.targetChannel),
      cell(step.channelReason),
      cell(step.command, "mono"),
    ])
  ).join("");
  return table(
    ["#", "Extension", "State", "Channel", "Why", "Command"],
    body,
  );
}
