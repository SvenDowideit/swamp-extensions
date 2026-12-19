// The release-train page, as one self-contained HTML document. The analysis
// writes it to disk and the dashboard app serves the same string, so the two
// can never drift apart.
import type { Row } from "./rows.ts";
import { graphSvg } from "./html_svg.ts";
import { esc, nodesTable, planTable } from "./html_tables.ts";

const CSS = [
  ":root{--background:var(--swamp-bg,#fff);--foreground:var(--swamp-text-1,#1b1b1b);--border:var(--swamp-border,#dcdfe6);--muted-foreground:var(--swamp-text-3,#646979);color-scheme:light}",
  "@media (prefers-color-scheme:dark){:root:not([data-theme]){--background:#14161a;--foreground:#e8eaef;--border:#33363d;--muted-foreground:#9aa0ad;color-scheme:dark}}",
  ":root[data-theme=dark]{color-scheme:dark}",
  "body{margin:0;font:14px/1.45 system-ui,sans-serif}",
  "main{padding:16px;display:flex;flex-direction:column;gap:16px}",
  "h1{margin:0;font-size:18px}",
  "h2{margin:0;font-size:15px}",
  ".note{margin:0;font-size:12px}",
  ".muted{color:var(--muted-foreground,#6b6b6b)}",
  "body{color:var(--foreground,#1b1b1b);background:var(--background,#fff)}",
  ".tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(110px,1fr));gap:8px}",
  ".tile{border:1px solid var(--border,#d8d8d8);border-radius:8px;padding:8px}",
  ".tile b{display:block;font-size:20px}",
  ".tile span{font-size:11px}",
  ".scroll{overflow:auto;border:1px solid var(--border,#d8d8d8);border-radius:8px}",
  "svg text{font:11px system-ui,sans-serif;fill:var(--foreground,#1b1b1b)}",
  "svg .n2{font-size:10px;fill:var(--muted-foreground,#6b6b6b)}",
  "table{width:100%;border-collapse:collapse;font-size:13px}",
  "th{text-align:left;font-weight:500;padding:4px 8px 4px 0}",
  "td{border-top:1px solid var(--border,#e6e6e6);padding:4px 8px 4px 0;vertical-align:top}",
  "td.mono{font-family:ui-monospace,monospace;font-size:12px}",
].join("\n");

const NOTE = '<p class="note muted">Left to right is publish order: a ' +
  "box sits to the right of everything it depends on, so publishing left to " +
  "right is always safe. Arrows point at what must ship first.</p>";

// In the dashboard the frame hands over its theme. The serve CSP allows no
// inline script, so this ships as a file beside the page; on disk nothing
// frames it and the guard leaves the page's own colours alone.
export const THEME_FILE = "app-theme.js";

export const THEME_JS = [
  "if (window.parent === window) {",
  "  // opened straight from disk: there is no host to take a theme from",
  "} else {",
  '  const sdk = await import("/app-platform/1/sdk.js");',
  "  const apply = (theme) => {",
  "    const root = document.documentElement;",
  "    root.dataset.theme = theme.mode;",
  '    root.classList.toggle("dark", theme.mode === "dark");',
  "    for (const [name, value] of Object.entries(theme.tokens)) {",
  '      root.style.setProperty("--swamp-" + name, value);',
  "    }",
  "  };",
  "  try {",
  "    const { session } = await sdk.connectApp({ onTheme: apply });",
  "    apply(session.theme);",
  "  } catch {",
  "    // a host too old to send a theme: keep the page's own colours",
  "  }",
  "}",
]
  .join("\n");

const THEME_TAG = '<script type="module" src="' + THEME_FILE + '"></script>';

export interface PageData {
  nodes: Row[];
  graph: Row;
  plan: Row;
  summary: Row;
}

const TILES: [string, string][] = [
  ["Extensions", "count"],
  ["Up to date", "upToDateCount"],
  ["Needs publish", "needsPublishCount"],
  ["Blocked", "blockedCount"],
  ["External", "externalCount"],
  ["Hygiene", "hygieneFailureCount"],
];

function tileHtml(summary: Row): string {
  return TILES.map(([label, key]) => {
    const value = summary[key];
    const shown = value === undefined || value === null ? "-" : value;
    return '<div class="tile"><span class="muted">' + label +
      "</span><b>" + esc(shown) + "</b></div>";
  }).join("");
}

export function renderPage(data: PageData): string {
  const summary = (data.summary ?? {}) as Row;
  const when = summary.generatedAt
    ? "Analyzed " + String(summary.generatedAt)
    : "Not analyzed yet";
  const svg = graphSvg(data.graph);
  const diagram = svg === ""
    ? '<p class="note muted">No dependency graph yet. Run the analysis.</p>'
    : '<div class="scroll">' + svg + "</div>";
  const parts: string[] = [];
  parts.push("<!doctype html>");
  parts.push('<html lang="en"><head><meta charset="utf-8">');
  parts.push(
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
  );
  parts.push("<title>Release train</title>");
  parts.push("<style>" + CSS + "</style></head><body><main>");
  parts.push(
    "<header><h1>Release train</h1>" +
      '<p class="note muted">' + esc(when) + "</p></header>",
  );
  parts.push('<section class="tiles">' + tileHtml(summary) + "</section>");
  parts.push("<section><h2>Dependency graph</h2>");
  parts.push(NOTE);
  parts.push(diagram);
  parts.push("</section>");
  parts.push(
    "<section><h2>Extensions</h2>" + nodesTable(data.nodes) + "</section>",
  );
  parts.push(
    "<section><h2>Publish plan</h2>" + planTable(data.plan) + "</section>",
  );
  parts.push(THEME_TAG);
  parts.push("</main></body></html>");
  return parts.join("\n");
}
