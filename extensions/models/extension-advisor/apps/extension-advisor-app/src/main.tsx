import { createAppConnector } from "@swamp-club/app-sdk";
import "@swamp-club/app-sdk/theme.css";
import { MORE_STYLE } from "./more_style.ts";
import { features, renderIve, renderRams, renderTufte, titleOf } from "./views.ts";

const root = document.getElementById("root")!;
const OPACITY = [0.1, 0.35, 0.65, 1];
const STYLE = '<style>' +
  'body{margin:0;font:13px/1.45 inherit;background:var(--background);color:var(--foreground)}' +
  '.wrap{padding:16px;display:grid;gap:14px}' +
  '.row{display:flex;gap:10px;flex-wrap:wrap}' +
  '.tile{flex:1 1 150px;border:1px solid var(--border);border-radius:8px;padding:10px;background:var(--card);color:var(--card-foreground)}' +
  '.tile b{display:block;font-size:20px}' +
  '.muted{color:var(--muted-foreground);font-size:11px}' +
  '.band{display:flex;gap:1px;height:6px;margin-top:6px}' +
  '.band span{flex:1;background:var(--primary)}' +
  '.spark{display:flex;gap:1px;align-items:flex-end;height:22px;margin-top:6px}' +
  '.spark span{flex:1;background:var(--primary)}' +
  '.ends{display:flex;justify-content:space-between;font-size:10px;color:var(--muted-foreground)}' +
  'details{border-bottom:1px solid var(--border);padding:8px 0}' +
  'summary{cursor:pointer;display:block}' +
  '.row{display:flex;gap:8px;align-items:baseline}' +
  '.row .c{margin-left:auto;color:var(--muted-foreground)}' +
  '.body{display:grid;gap:6px;padding:8px 0 2px 8px;font-size:12px}' +
  '.kid{padding-left:14px;margin-top:4px}' +
  '.news{margin:5px 0;font-size:12px}' +
  '.points{margin:0 0 8px 16px;padding:0;font-size:12.5px;line-height:1.5}' +
  '.points li{margin:0 0 4px}' +
  '.when{font-size:12.5px;color:var(--muted-foreground);margin:4px 0 8px}' +
  '.pending{border-style:dashed;opacity:.72}' +
  '.pending-t{font-size:12px;font-weight:500}' +
  'code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px;color:var(--primary);background:color-mix(in srgb, var(--primary) 14%, transparent);padding:0 4px;border-radius:3px}' +
  'a{color:var(--swamp-info,#1d4ed8);text-decoration:none}' +
  'a:hover{text-decoration:underline}' +
  '.muted a{color:var(--swamp-info,#1d4ed8)}' +
  '.tabs{display:flex;gap:6px;margin:4px 0}' +
  '.tabs button{font:inherit;padding:2px 8px;border:1px solid var(--border);border-radius:6px;background:transparent;color:inherit;cursor:pointer}' +
  '.tabs button.on{background:var(--primary);color:var(--primary-foreground)}' +
  '.h{margin:4px 0;font-size:12px}' +
  '.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px}' +
  '.card{border:1px solid var(--border);border-radius:8px;padding:8px}' +
  '.card .big{font-size:22px;font-weight:700}' +
  '.heat{border-collapse:collapse;font-size:11px}' +
  '.heat th,.heat td{padding:2px 6px;text-align:right;border-bottom:1px solid var(--border)}' +
  '.heat th:first-child{text-align:left;font-weight:500}' +
  '.cite{font-size:10px;color:var(--muted-foreground);margin:2px 0 6px}' +
  '.cite a{color:var(--swamp-info,#1d4ed8)}' +
  '.dense caption{text-align:left;font-weight:700;font-size:12px;padding:8px 0 2px}' +
  '.dense td.num{text-align:right;width:2.5rem;color:var(--muted-foreground)}' +
  '.pr{font-size:11px;padding:1px 0;border-bottom:1px solid var(--border)}' +
  '.search{width:100%;box-sizing:border-box;padding:4px 6px;font:inherit;background:transparent;color:inherit;border:1px solid var(--border);border-radius:6px}' +
  '.chip{display:inline-block;font-size:9px;padding:0 4px;border-radius:3px;border:1px solid var(--border);text-transform:uppercase}' +
  '.chip.migrate{background:var(--destructive);color:var(--background);border-color:transparent}' +
  '.chip.stable{background:var(--primary);color:var(--primary-foreground);border-color:transparent}' +
  '.tl{margin:6px 0}' +
  '.tlh{font-size:12px;font-weight:600}' +
  '.th{margin:10px 0;border-bottom:1px solid var(--border);padding-bottom:6px}' +
  '.thh{display:flex;gap:8px;align-items:baseline;font-weight:700;font-size:13px}' +
  '.thh .chip{margin-left:auto;font-weight:500}' +
  '.thsum{font-size:12px;margin:3px 0 2px}' +
  '.facts{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:10px}' +
  '.fact{border:1px solid var(--border);border-radius:8px;padding:10px}' +
  '.fact .ft{font-size:13px;font-weight:600;line-height:1.35;margin-bottom:4px}' +
  '.fact .fw{font-size:11px;color:var(--primary);margin-bottom:4px}' +
  '.fact a{color:var(--swamp-info,#1d4ed8);text-decoration:none}' +
  '.fact a:hover{text-decoration:underline}' +
  '.cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px}' +
  '.col{border-left:1px solid var(--border);padding-left:8px}' +
  '.showall{font:inherit;margin:6px 0;padding:3px 10px;border:1px solid var(--border);border-radius:6px;background:transparent;color:inherit;cursor:pointer}' +
  '.fp{margin:8px 0}' +
  '.fp .fph{font-weight:700;font-size:13px;border-bottom:1px solid var(--border)}' +
  '.fp ul{margin:2px 0 0 16px;padding:0;font-size:11px;line-height:1.35}' +
  '.tiny{margin:2px 0 0 14px;padding:0;font-size:10px;line-height:1.3}' +
  '.mult{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:8px}' +
  '.dense{border-collapse:collapse;font-size:11px;width:100%}' +
  '.dense th,.dense td{padding:1px 6px;border-bottom:1px solid var(--border);vertical-align:top}' +
  '.dense th{text-align:left;font-weight:600}' +
  '.dense td:first-child{white-space:nowrap;color:var(--muted-foreground)}' +
  '.tm{display:flex;gap:2px;height:110px}' +
  '.tmc{background:var(--primary);opacity:0.28;color:var(--background);padding:4px;overflow:hidden;border-radius:4px}' +
  '.tmc:nth-child(odd){opacity:0.45}' +
  '.tmn{font-size:18px;font-weight:700}' +
  '.tml{font-size:10px;line-height:1.2}' +
  '.tmp{font-size:10px;opacity:0.8}' +
  '.tag{display:inline-block;border:1px solid var(--border);border-radius:4px;padding:0 4px;margin:0 4px 4px 0;font-size:10px}' +
  '</style>';

function esc(v: unknown): string {
  const one = (t: string) =>
    t.replace(
      /[&<>"]/g,
      (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!,
    );
  return String(v ?? "").split("`")
    .map((part, i) => (i % 2 === 1 ? "<code>" + one(part) + "</code>" : one(part)))
    .join("");
}

let watching = false;

/** Follow the dashboard's theme: its .dark class and its computed variables. */
function adoptParentTheme(): void {
  try {
    const p = (window as any).parent;
    const root = p.document.documentElement;
    const cs = p.getComputedStyle(root);
    const names = [
      "background",
      "foreground",
      "card",
      "card-foreground",
      "border",
      "muted-foreground",
      "primary",
    ];
    for (const n of names) {
      const v = String(cs.getPropertyValue("--" + n) || "").trim();
      if (v) document.documentElement.style.setProperty("--" + n, v);
    }
    const bgVar = String(cs.getPropertyValue("--background") || "").trim();
    const bg = bgVar || p.getComputedStyle(p.document.body).backgroundColor;
    if (bg && bg !== "rgba(0, 0, 0, 0)") {
      document.documentElement.style.setProperty("--background", bg);
    }
    const dark = root.classList.contains("dark") ||
      String(cs.colorScheme || "").indexOf("dark") >= 0 ||
      String(cs.getPropertyValue("--foreground") || "").trim() === "";
    document.documentElement.classList.toggle("dark", dark);
    document.documentElement.style.colorScheme = dark ? "dark" : "light";
    if (!watching) {
      watching = true;
      new MutationObserver(adoptParentTheme).observe(root, {
        attributes: true,
        attributeFilter: ["class", "style"],
      });
    }
  } catch {
    // cross-origin parent: keep the SDK defaults
  }
}

function applyTheme(t: any): void {
  if (!t || !t.mode) return;
  const root = document.documentElement;
  root.dataset.theme = t.mode;
  root.classList.toggle("dark", t.mode === "dark");
  for (const [name, value] of Object.entries(t.tokens ?? {})) {
    root.style.setProperty("--swamp-" + name, String(value));
  }
}

function luminance(color: string): number {
  const parts = color.replace(/[^0-9,]/g, "").split(",");
  const r = Number(parts[0] || 255);
  const g = Number(parts[1] || 255);
  const b = Number(parts[2] || 255);
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

function syncColors(): void {
  try {
    const p = (window as any).parent;
    const root = p.document.documentElement;
    const rootCs = p.getComputedStyle(root);
    const bodyCs = p.getComputedStyle(p.document.body);
    const bg = rootCs.backgroundColor !== "rgba(0, 0, 0, 0)"
      ? rootCs.backgroundColor
      : bodyCs.backgroundColor;
    if (bg) document.body.style.background = bg;
    document.body.style.color = rootCs.color || bodyCs.color;
    const dark = root.classList.contains("dark") ||
      root.dataset.theme === "dark" ||
      luminance(bg || bodyCs.backgroundColor) < 0.5;
    document.documentElement.classList.toggle("dark", dark);
    document.documentElement.style.colorScheme = dark ? "dark" : "light";
  } catch {
    // cross-origin parent: the bridge theme is the only channel
  }
}

function watchParent(): void {
  try {
    const p = (window as any).parent;
    const root = p.document.documentElement;
    syncColors();
    new MutationObserver(syncColors).observe(root, {
      attributes: true,
      attributeFilter: ["data-theme", "class", "style"],
    });
  } catch {
    // cross-origin parent: only the bridge theme channel can inform us
  }
}

function pick(reply: unknown): Record<string, any> | null {
  const results = (reply as any)?.data?.results;
  if (!Array.isArray(results) || results.length === 0) return null;
  const newest = [...results].sort(
    (a: any, b: any) =>
      String(b?.content?.generatedAt ?? "").localeCompare(
        String(a?.content?.generatedAt ?? ""),
      ),
  );
  return newest[0]?.content ?? null;
}

function days(from: string | null, to: string | null): number {
  if (!from || !to) return 0;
  return Math.max(1, (Date.parse(to) - Date.parse(from)) / 86400000 + 1);
}

function band(timeline: any[], from: string | null, to: string | null): string {
  if (!from || !to) return "";
  const start = Date.parse(from + "T00:00:00Z");
  const weeks = Math.max(1, Math.ceil((Date.parse(to + "T00:00:00Z") - start) / 604800000));
  const levels = new Array(weeks).fill(0);
  for (const b of timeline ?? []) {
    const i = Math.floor((Date.parse(b.date + "T00:00:00Z") - start) / 604800000);
    if (i < 0 || i >= weeks) continue;
    const lvl = b.feature >= 3 || (b.feature >= 1 && b.added > 2000)
      ? 3 : b.feature >= 1 ? 2 : b.commits > 0 ? 1 : 0;
    if (lvl > levels[i]) levels[i] = lvl;
  }
  return '<div class="band">' +
    levels.map((l: number) => '<span style="opacity:' + OPACITY[l] + '"></span>').join("") +
    '</div><div class="ends"><span>' + esc(from) + '</span><span>' + esc(to) + '</span></div>';
}

const MEANING: Record<string, string> = {
  "surface.app":
    "A page inside the swamp dashboard, showing data swamp already has. It cannot write files or run commands on its own.",
  "trigger.webhook":
    "Something outside swamp tells swamp to run a workflow right then, instead of swamp checking on a timer.",
  "trigger.schedule":
    "Swamp runs a workflow on a timetable you set, so you do not need cron or a timer on the machine.",
  "primitive.vault":
    "Passwords and keys are kept in a vault and read when needed, instead of sitting in files or environment variables.",
  "primitive.data-lookup":
    "A step can save what it found, and a later step can read it, without fetching it again.",
  "primitive.report":
    "A summary written from a run's data, shown when the run finishes.",
  "primitive.serve":
    "One background program that runs timetables and receives webhooks, so you do not manage your own server.",
  "surface.local-dashboard":
    "The dashboard on this machine: pages, runs, data and apps in one window.",
  "surface.audit":
    "A log of what your coding agent actually ran, next to what swamp ran.",
  "enabler.worker-placement":
    "A workflow step can run on a different machine you have connected, instead of reaching over SSH.",
  "enabler.datastore":
    "Where run data is stored, so a team can share it instead of keeping it on one laptop.",
  "surface.agent-sessions":
    "Your past agent conversations, recorded so swamp can turn the repeated ones into automation.",
  "lifecycle.upgrade-chain":
    "Old settings keep working after an upgrade, instead of needing to be recreated.",
  "lifecycle.preflight-check":
    "Checks that stop a run before it does half a job.",
};

function short(t: string, max = 62): string {
  let s = String(t).replace(/\s+/g, " ").trim();
  const cut = s.search(/[:;]|\s[-—]\s/);
  if (cut > 12) s = s.slice(0, cut);
  if (s.length > max) {
    s = s.slice(0, max - 1).replace(/[,;: ]+$/, "") + "…";
  }
  return s;
}

function areaAgg(d: any) {
  const map = new Map<string, any>();
  for (const g of d.digest ?? []) {
    const a = map.get(g.area) ?? { area: g.area, total: 0, months: {}, example: "", items: [] };
    a.total += g.commits;
    a.months[g.month] = (a.months[g.month] ?? 0) + g.commits;
    if (!a.example && g.sample?.length) a.example = g.sample[0];
    a.items = (a.items ?? []).concat(g.sample ?? []);
    map.set(g.area, a);
  }
  return [...map.values()].sort((x, y) => y.total - x.total);
}

function viewHeadlines(agg: any[]): string {
  const line = (a: any) => '<div class="h"><b>' + esc(a.area) + '</b> · ' +
    a.total + ' new · <span class="muted">' + esc(short(a.example, 52)) +
    '</span></div>';
  return agg.slice(0, 5).map(line).join("") +
    (agg.length > 5
      ? '<details><summary class="muted">' + (agg.length - 5) +
        ' more areas</summary>' + agg.slice(5).map(line).join("") + '</details>'
      : "");
}

function lead(t: string): string {
  const s = String(t).replace(/\s+/g, " ").trim();
  const cut = s.search(/[,;:]|\s[-—]\s/);
  return cut > 12 ? s.slice(0, cut) : s.slice(0, 40);
}

function viewScannable(agg: any[]): string {
  return agg.map((a) =>
    '<div class="fp"><div class="fph">' + esc(a.area) +
    ' <span class="muted">' + a.total + '</span></div><ul>' +
    (a.items ?? []).map((t: string) => '<li><b>' + esc(lead(t)) + '</b> ' +
      esc(String(t).slice(lead(t).length).replace(/^[\s,;:—-]+/, "")) +
      '</li>').join("") + '</ul></div>',
  ).join("");
}

function viewFrontPage(agg: any[]): string {
  return agg.map((a) =>
    '<div class="fp"><div class="fph">' + esc(a.area) +
    ' <span class="muted">' + a.total + ' new</span></div><ul>' +
    (a.items ?? []).map((t: string) => '<li>' + esc(t) + '</li>').join("") +
    '</ul></div>',
  ).join("");
}

function viewDense(d: any): string {
  const rows: { m: string; a: string; t: string }[] = [];
  for (const g of d.digest ?? []) {
    for (const t of g.sample ?? []) rows.push({ m: g.month, a: g.area, t });
  }
  rows.sort((x, y) => y.m.localeCompare(x.m) || x.a.localeCompare(y.a));
  return '<table class="dense"><thead><tr><th>month</th><th>area</th>' +
    '<th>what is new</th></tr></thead><tbody>' +
    rows.map((r) => '<tr><td>' + esc(r.m) + '</td><td>' + esc(r.a) +
      '</td><td>' + esc(r.t) + '</td></tr>').join("") + '</tbody></table>';
}

function viewCards(agg: any[], months: string[]): string {
  return '<div class="cards">' + agg.map((a) =>
    '<div class="card"><div class="muted">' + esc(a.area) + '</div>' +
    '<div class="big">' + a.total + '</div>' +
    spark(months.map((m) => a.months[m] ?? 0)) +
    '<div class="muted">' + esc(short(a.example, 44)) + '</div></div>',
  ).join("") + '</div>';
}

function viewHeat(agg: any[], months: string[]): string {
  let max = 1;
  for (const a of agg) for (const m of months) max = Math.max(max, a.months[m] ?? 0);
  const head = '<tr><th scope="col"></th>' +
    months.map((m) => '<th scope="col">' + esc(m.slice(5)) + '</th>').join("") +
    '</tr>';
  const body = agg.map((a) => '<tr><th scope="row">' + esc(a.area) + '</th>' +
    months.map((m) => {
      const v = a.months[m] ?? 0;
      const o = v ? 0.3 + 0.7 * (v / max) : 0.06;
      return '<td style="opacity:' + o.toFixed(2) + '">' + (v || "") + '</td>';
    }).join("") + '</tr>').join("");
  return '<table class="heat"><caption>new features by area and month</caption>' +
    head + body + '</table>';
}

function viewTables(agg: any[]): string {
  return agg.map((a) =>
    '<table class="dense"><caption>' + esc(a.area) + ' - ' + a.total +
    ' new features</caption><thead><tr><th scope="col">#</th>' +
    '<th scope="col">what changed</th></tr></thead><tbody>' +
    (a.items ?? []).map((t: string, i: number) => '<tr><td class="num">' +
      (i + 1) + '</td><td>' + esc(t) + '</td></tr>').join("") +
    '</tbody></table>',
  ).join("");
}

function viewProgressive(agg: any[]): string {
  const rows: string[] = [];
  for (const a of agg) {
    for (const t of a.items ?? []) {
      rows.push('<div class="pr" data-text="' +
        esc((a.area + " " + t).toLowerCase()) + '"><span class="muted">' +
        esc(a.area) + '</span> ' + esc(t) + '</div>');
    }
  }
  const head = '<input class="search" placeholder="filter all ' + rows.length +
    ' changes" />';
  const more = rows.slice(12).join("");
  return head + '<div class="prlist">' + rows.slice(0, 12).join("") + '</div>' +
    (more
      ? '<div class="prlist more" style="display:none">' + more + '</div>' +
        '<button class="showall">show all ' + rows.length + ' changes</button>'
      : "");
}

function cap(s: string): string {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

function viewFacts(d: any): string {
  const areas = d.docAreas ?? [];
  const cards = areas.map((a: any) =>
    '<div class="fact"><div class="ft">' + esc(a.title) + '</div>' +
    '<div class="fw">' + esc(a.desc) + '</div>' +
    '<div class="muted">' + a.commits + ' changes · ' + esc(a.from) +
    ' to ' + esc(a.to) + ' · <a href="' + a.url +
    '" target="_blank" rel="noreferrer">docs</a></div></div>',
  ).join("");
  return '<div class="facts">' + cards + '</div>' +
    '<div class="muted" style="margin-top:8px">' + areas.length +
    ' documented areas changed in this period. ' + (d.undocumented ?? 0) +
    ' changes are internal or undocumented and are not listed.</div>';
}

function viewOldFacts(d: any): string {
  const cards: string[] = [];
  for (const t of d.themes ?? []) {
    for (const f of t.facts ?? []) {
      const d = (t.docs ?? [])[0];
      cards.push('<div class="fact"><div class="ft">' +
        esc(d ? d.title : cap(f.text)) + '</div>' +
        '<div class="fw">' + esc(d ? d.desc : (f.why ?? "")) + '</div>' +
        '<div class="muted">' + t.commits + ' changes · ' + esc(t.from) +
        ' to ' + esc(t.to) +
        (d ? ' · <a href="' + d.url +
            '" target="_blank" rel="noreferrer">docs</a>' : ' · ' +
            '<a href="' + (f.link || "#") +
            '" target="_blank" rel="noreferrer">commit</a>') +
        '</div></div>');
    }
  }
  return '<div class="facts">' + cards.join("") + '</div>';
}

function viewThemes(d: any): string {
  const themes = d.themes ?? [];
  if (!themes.length) return '<div class="muted">No repeated theme found.</div>';
  return themes.map((t: any) =>
    '<div class="th"><div class="thh">' +
    esc(t.key.charAt(0).toUpperCase() + t.key.slice(1)) +
    '<span class="chip ' + (/ready/.test(t.act) ? "migrate" : "") + '">' +
    esc(t.preview ? "preview" : t.act) + '</span></div>' +
    '<div class="thsum">' + esc(t.summary) + '</div>' +
    '<div class="muted">' + esc(t.impact) + ' · ' + t.commits + ' changes · ' +
    esc(t.from) + ' to ' + esc(t.to) +
    ((t.docs ?? []).length
      ? ' · <a href="' + t.docs[0].url +
        '" target="_blank" rel="noreferrer">docs: ' + esc(t.docs[0].title) +
        '</a>'
      : '') + '</div></div>',
  ).join("");
}

function viewAct(d: any): string {
  const rows: any[] = [];
  for (const g of d.digest ?? []) {
    for (const t of g.sample ?? []) {
      const tag = tagOf(t);
      if (tag === "migrate" || tag === "stable") {
        rows.push({ area: g.area, t, tag, month: g.month });
      }
    }
  }
  rows.sort((a, b) => b.month.localeCompare(a.month));
  return '<div class="muted">' + rows.length +
    ' changes during this period need a decision: migrate, rename, or now stable.</div>' +
    rows.map((r) => '<div class="pr"><span class="chip ' + r.tag + '">' +
      r.tag + '</span> <span class="muted">' + esc(r.area) + ' ' + esc(r.month) +
      '</span> ' + esc(plain(r.t)) + '</div>').join("");
}

function viewTimeline(agg: any[], months: string[]): string {
  return agg.map((a) => {
    const ms = months.filter((m) => (a.months[m] ?? 0) > 0);
    const max = Math.max(1, ...months.map((m) => a.months[m] ?? 0));
    return '<div class="tl"><div class="tlh">' + esc(a.area) + ' <span class="muted">' +
      a.total + ' in ' + ms.length + ' months, ' + esc(ms[0] ?? "") + ' to ' +
      esc(ms[ms.length - 1] ?? "") + '</span></div><div class="band">' +
      months.map((m) => {
        const v = a.months[m] ?? 0;
        const o = v ? 0.3 + 0.7 * (v / max) : 0.06;
        return '<span style="opacity:' + o.toFixed(2) + '" title="' +
          esc(m + ": " + v) + '"></span>';
      }).join("") + '</div></div>';
  }).join("");
}

function audienceOfArea(area: string): string {
  if (/background host|dashboard|run data|sign-in/i.test(area)) return "operators";
  if (/extensions/i.test(area)) return "extension authors";
  if (/search|command line|filing issues|evaluations/i.test(area)) {
    return "command line";
  }
  return "workflow authors";
}

function viewAudience(agg: any[]): string {
  const cols: Record<string, any[]> = {
    "command line": [],
    "workflow authors": [],
    "extension authors": [],
    operators: [],
  };
  for (const a of agg) {
    const who = audienceOfArea(a.area);
    for (const t of a.items ?? []) cols[who].push({ area: a.area, t });
  }
  return '<div class="cols">' + Object.entries(cols).map(([who, items]) =>
    '<div class="col"><div class="tlh">' + esc(who) + ' <span class="muted">' +
    items.length + '</span></div>' +
    items.slice(0, 10).map((r: any) => '<div class="pr">' + esc(plain(r.t)) +
      ' <span class="muted">' + esc(r.area) + '</span></div>').join("") +
    (items.length > 10 ? '<div class="muted">+ ' + (items.length - 10) +
      ' more in this column</div>' : "") + '</div>',
  ).join("") + '</div>';
}

function viewMultiples(agg: any[], months: string[]): string {
  return '<div class="mult">' + agg.map((a) =>
    '<div class="card"><div class="muted">' + esc(a.area) + ' · ' + a.total +
    '</div>' + spark(months.map((m) => a.months[m] ?? 0)) +
    '<ul class="tiny">' + (a.items ?? []).slice(0, 6).map((t: string) =>
      '<li>' + esc(t) + '</li>').join("") + '</ul>' +
    ((a.items ?? []).length > 6
      ? '<details><summary class="muted">' + (a.items.length - 6) +
        ' more</summary><ul class="tiny">' +
        a.items.slice(6).map((t: string) => '<li>' + esc(t) + '</li>').join("") +
        '</ul></details>'
      : "") + '</div>',
  ).join("") + '</div>';
}

function viewTreemap(agg: any[]): string {
  const total = agg.reduce((n, a) => n + a.total, 0) || 1;
  return '<div class="tm">' + agg.map((a) =>
    '<div class="tmc" style="flex:' + a.total + ' 1 0" title="' +
    esc(a.area) + ': ' + a.total + ' new features">' +
    '<div class="tmn">' + a.total + '</div><div class="tml">' +
    esc(a.area) + '</div><div class="tmp">' +
    Math.round((a.total / total) * 100) + '%</div></div>',
  ).join("") + '</div>';
}

function plain(s: string): string {
  return String(s)
    .replace(/\bserve host\b/gi, "background runner")
    .replace(/\bswamp serve\b/gi, "the background runner")
    .replace(/\bdatastore\b/gi, "storage")
    .replace(/\bprincipal\b/gi, "user")
    .replace(/\bMCP\b/g, "agent tools")
    .replace(/\blifecycle\b/gi, "model state")
    .replace(/\bbehavior\b/gi, "model");
}

function tagOf(t: string): string {
  const s = String(t).toLowerCase();
  if (/migrat|rename|renam|remove[sd]?\b|deprecat|break/.test(s)) return "migrate";
  if (/generally available|now stable/.test(s)) return "stable";
  if (/add|new |introduc|support/.test(s)) return "new";
  return "change";
}

function audienceOf(scope: string): string {
  if (/^(cli|issue|search|evals?)$/.test(scope)) return "command line";
  if (/^(extensions|skills?|agent)$/.test(scope)) return "extension authors";
  if (/^(serve|dashboard|datastore|auth|persistence|start)$/.test(scope)) {
    return "operators";
  }
  return "workflow authors";
}

function spark(values: number[]): string {
  const max = Math.max(1, ...values);
  if (values.length === 0) return "";
  return '<div class="spark">' + values.map(
    (v: number) => '<span style="height:' + Math.round((v / max) * 100) +
      '%;opacity:' + (v > 0 ? 0.9 : 0.12) + '"></span>',
  ).join("") + '</div>';
}

function mood(a: any): string {
  if (a.daysSince <= 3) return "changed in the last few days";
  if (a.daysSince <= 14) return "changed " + a.daysSince + " days ago";
  if (a.saturated) return "changes most weeks";
  if (a.stability === "settled") return "quiet for " + a.daysSince + " days";
  return "last change " + a.daysSince + " days ago";
}

function atom(a: Record<string, any>, from: string | null, to: string | null): string {
  const list = (xs: string[]) => (xs ?? []).map(esc).join("; ");
  const m = MEANING[a.id] ?? "";
  const tags = (a.recent ?? []).map(
    (l: string) => '<span class="tag">' + esc(l) + '</span>',
  ).join("");
  const kids = (a.children ?? []).slice(0, 4).map((k: any) =>
    '<div class="kid"><span class="muted">' + esc(k.title) + ' · ' +
      k.features + ' new features · ' + k.fixes + ' fixes</span>' + band(k.timeline, from, to) +
    '</div>',
  ).join("");
  return '<details><summary title="' + esc(m) + '">' +
    '<span class="row"><span class="t">' + esc(a.title) + '</span>' +
    '<span class="muted">' + mood(a) + '</span>' +
    '<span class="c">' + a.features + ' new features · ' + a.fixes +
    ' fixes</span></span>' +
    band(a.timeline, from, to) + kids +
    '</summary>' +
    '<div class="body">' +
    (!a.covers?.length && m ? '<div>' + esc(m) + '</div>' : '') +
    (a.covers?.length ? '<div><b>What it is:</b> ' + list(a.covers) + '</div>' : '') +
    (a.limits?.length ? '<div><b>Where it stops:</b> ' + list(a.limits) + '</div>' : '') +
    (a.ask?.length ? '<div><b>Ask yourself:</b> ' + list(a.ask) + '</div>' : '') +
    '<div class="muted">' + a.commits + ' commits · ' + a.added +
    ' lines added · ' + a.removed + ' removed · first ' + esc(a.first?.date?.slice(0, 10)) +
    ', last ' + esc(a.last?.date?.slice(0, 10)) + '</div>' +
    '<div>' + tags + '</div></div></details>';
}

function hookCard(w: any, from: string | null): string {
  const first = w?.firstSeen;
  const last = w?.lastChange;
  const verdict = first?.date && from
    ? (first.date.slice(0, 10) < from
      ? "It predates every extension in this window, so not using it is a knowledge gap, not timing."
      : "It landed inside this window; check an extension's own date before calling its absence a gap.")
    : "";
  return '<div class="tile" style="flex:1 1 100%">' +
    '<span class="muted">Webhook trigger - its whole life</span>' +
    '<div style="margin:4px 0">First commit ' + esc(first?.date?.slice(0, 10)) +
    ': ' + esc(first?.subject) + '</div>' +
    '<div class="muted">' + (w?.count ?? 0) + ' commits mention it; last change ' +
    esc(last?.date?.slice(0, 10)) + ' - ' + esc(last?.subject) + '</div>' +
    '<div class="muted">' + esc(verdict) + '</div></div>';
}

function conceptRow(g: any): string {
  return '<tr><td>' + esc(g.label) +
    (g.fresh ? ' <span class="chip">new</span>' : '') +
    '</td><td class="num">' + g.commits + '</td><td class="num">' +
    g.features + '</td><td class="num">' + g.fixes + '</td><td>' +
    esc(g.from) + (g.from === g.to ? '' : ' - ' + esc(g.to)) +
    '</td></tr>';
}

function conceptFact(c: any): string {
  const doc = (c.docs ?? [])[0];
  const when = c.freshSince
    ? 'new since ' + esc(c.freshSince)
    : 'changing since ' + esc(c.from);
  const news = (c.newGroups ?? []).length
    ? '<div class="news"><b>What appeared:</b> ' +
      c.newGroups.map(esc).join(', ') + '</div>'
    : '';
  const link = doc
    ? '<div class="muted"><a href="' + esc(doc.url) +
      '" target="_blank" rel="noreferrer">' + esc(doc.title) + '</a> - ' +
      esc(doc.desc) + '</div>'
    : '<div class="muted">no manual page yet</div>';
  return '<div class="fact"><div class="ft">' + esc(c.name) + '</div>' +
    '<div class="fw">' + when + ' - ' + c.commits + ' changes</div>' +
    '<div class="news">' + esc(c.meaning) + '</div>' + news + link + '</div>';
}

function conceptCard(c: any): string {
  const head = '<tr><th>grouping</th><th>changes</th><th>new</th>' +
    '<th>fixes</th><th>span</th></tr>';
  const docs = (c.manuals ?? []).length
    ? 'docs: ' + c.manuals.map(esc).join(' | ')
    : 'no manual page yet';
  return '<div class="th"><div class="thh">' + esc(c.name) +
    '<span class="muted">' + c.commits + ' changes, ' + c.features +
    ' new / ' + c.fixes + ' fixes</span></div>' +
    '<div class="thsum">' + esc(c.meaning) + '</div>' +
    '<table class="dense"><caption>What moved inside it</caption>' +
    '<thead>' + head + '</thead><tbody>' +
    (c.groups ?? []).map(conceptRow).join('') +
    '</tbody></table><div class="muted">' + docs + '</div></div>';
}

function render(d: Record<string, any>, hook: any): string {
  const from = d.window?.from ?? null;
  const to = d.window?.to ?? null;
  const span = days(from, to);
  const byKind = d.totals?.byKind ?? {};
  const total = d.totals?.commits ?? 0;
  const churn = (d.timeline ?? []).reduce(
    (n: number, b: any) => n + (b.added || 0) + (b.removed || 0),
    0,
  );
  const tile = (label: string, big: string, note: string, values: number[]) =>
    '<div class="tile"><span class="muted">' + label + '</span><b>' + big +
    '</b><span class="muted">' + note + '</span>' + spark(values) + '</div>';
  const feat = (d.timeline ?? []).map((b: any) => b.feature || 0);
  const fix = (d.timeline ?? []).map((b: any) => b.fix || 0);
  const lines = (d.timeline ?? []).map((b: any) => (b.added || 0) + (b.removed || 0));
  const agg = areaAgg(d);
  const months = [...new Set((d.digest ?? []).map((g: any) => g.month))].sort();
  const cite = (text: string, href: string) =>
    '<div class="cite">' + text + ' <a href="' + href +
    '" target="_blank" rel="noreferrer">source</a></div>';
  const views: any[] = [
    ["a", "Facts", cite(
      "One statement per thing worth knowing, packed into a grid; the count and dates give the timeline.",
      "https://www.nngroup.com/articles/how-users-read-on-the-web/",
    ) + viewFacts(d)],
    ["b", "Themes", cite(
      "Grouped by the phrase that repeats across changes, so fifteen variants of one migration read as one line.",
      "https://www.nngroup.com/articles/progressive-disclosure/",
    ) + viewThemes(d)],
    ["c", "Act on it", cite(
      "Only the changes that need a decision, newest first - what is shown first signals what matters (Nielsen).",
      "https://www.nngroup.com/articles/progressive-disclosure/",
    ) + viewAct(d)],
    ["d", "Timeline", cite(
      "Tufte: the same scale repeated per area, so overlap and quiet periods are visible.",
      "https://en.wikipedia.org/wiki/Small_multiple",
    ) + viewTimeline(agg, months)],
    ["e", "By audience", cite(
      "Same content, organised by who it affects - a different axis, not a different styling.",
      "https://www.nngroup.com/articles/how-users-read-on-the-web/",
    ) + viewAudience(agg)],
    ["f", "Matrix", cite(
      "GOV.UK: compare rows and columns; numbers right-aligned, caption and headers required.",
      "https://design-system.service.gov.uk/components/table/",
    ) + viewHeat(agg, months)],
  ];
  const newsHtml = agg.length === 0 ? "" :
    '<div class="tabs">' + views.map((v, i) => '<button data-view="' + v[0] +
      '"' + (i === 0 ? ' class="on"' : "") + '>' + v[1] + '</button>').join("") +
    '</div>' + views.map((v) => '<div class="view" id="v-' + v[0] + '">' +
      v[2] + '</div>').join("");
  return STYLE + '<div class="wrap">' +
    '<div class="muted">Analysing ' + esc(d.repoDir) + ' · ' + esc(from) +
    ' to ' + esc(to) + ' · ' + total + ' commits · ' +
    (d.atoms ?? []).length + ' things you can use</div>' +
    '<div class="row">' +
    tile('New features', String(byKind.feature ?? 0), 'added in this period', feat) +
    tile('Fixes', String(byKind.fix ?? 0), 'in this period', fix) +
    tile('Lines changed', churn.toLocaleString(), 'about ' +
      Math.round(churn / Math.max(1, span)).toLocaleString() + ' a day', lines) +
    tile('Days covered', span + ' days', esc(from) + ' to ' + esc(to), []) +
    '</div>' + newsHtml + '<div class="muted">Open a row for what each thing is and where it stops.</div><div>' +
    (d.atoms ?? []).map((a: any) => atom(a, from, to)).join("") +
    '</div>' + (hook ? hookCard(hook, from) : '') + '</div>';
}

function featureCard(f: any, summary: any): string {
  const s = summary ? summary(f.id) : null;
  const doc = (f.docs ?? [])[0];
  const months = (f.months ?? []).map((m: any) => m.month);
  const span = months.length > 1 && months[0] !== months[months.length - 1]
    ? 'appeared ' + months[0] + ', last changed ' +
      months[months.length - 1]
    : 'appeared ' + (months[0] ?? '');
  if (!s) {
    return '<div class="fact pending"><div class="ft pending-t">' +
      esc(f.label) + '</div><div class="fw">' + esc(span + ' - ' +
        f.concept) + '</div></div>';
  }
  return '<div class="fact"><div class="ft">' + esc(s.title) + '</div>' +
    (s.when ? '<div class="fw when">' + esc(s.when) + '</div>' : '') +
    '<ul class="points">' +
    (s.points ?? []).map((p: string) => '<li>' + esc(p) + '</li>').join('') +
    '</ul>' +
    '<div class="muted">' + esc(span + ' - ' + f.concept) + '</div>' +
    (doc
      ? '<div class="muted"><a href="' + esc(doc.url) +
        '" target="_blank" rel="noreferrer">' + esc(doc.title) + '</a></div>'
      : '') +
    '</div>';
}

function renderConcepts(d: any, sums: any, prompt: any, source: any): string {
  const w = d.window ?? {};
  const cards: any[] = d.cards ?? [];
  const byId = new Map<string, any>(
    (sums?.items ?? []).map((i: any) => [i.id, i]),
  );
  const summary = (id: string) => byId.get(id) ?? null;
  const feats = features(cards);
  const fromPrompt = (prompt?.items ?? [])
    .map((i: any) => ({
      id: i.id,
      label: i.label,
      concept: i.concept,
      fresh: i.fresh,
      commits: i.commits,
      commands: i.commands ?? [],
      months: i.last && i.last !== i.first
        ? [{ month: i.first, commits: 1 }, { month: i.last, commits: 1 }]
        : [{ month: i.first, commits: 1 }],
      docs: i.docUrl ? [{ title: i.docTitle, url: i.docUrl }] : [],
    }));
  const shown = fromPrompt.filter((f: any) => byId.has(f.id));
  const fresh = cards.filter((c) => (c.newGroups ?? []).length > 0);
  const ordered = [...cards].sort((a, b) =>
    String(b.freshSince ?? b.to).localeCompare(String(a.freshSince ?? a.to))
  );
  const pulled = source && source.generatedAt
    ? new Date(source.generatedAt)
    : null;
  const pulledText = pulled
    ? pulled.toLocaleString(undefined, {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    })
    : 'never';
  const head = source && source.head ? String(source.head).slice(0, 8) : '';
  const note = 'Analysing ' + esc(w.from) + ' to ' + esc(w.to) + ' - ' +
    (w.commits ?? 0) + ' commits, ' + fromPrompt.length +
    ' capabilities, ' + shown.length + ' with a written note - pulled ' +
    esc(pulledText) + (head ? ' (head ' + esc(head) + ')' : '');
  const remaining = Math.max(0, fromPrompt.length - shown.length);
  const blockedCount = (sums?.unwritable ?? []).length;
  const PER_RUN = 11;
  const MINUTES_PER_RUN = 6;
  const etaMinutes = remaining > 0
    ? Math.round((remaining / PER_RUN) * MINUTES_PER_RUN)
    : 0;
  const eta = new Date(Date.now() + etaMinutes * 60000)
    .toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  const status = remaining === 0
    ? 'every capability has a note'
    : remaining + ' notes to be written, should be complete by ' + eta +
      (blockedCount > 0 ? ' (' + blockedCount + ' cannot be described)' : '');
  const views: any[] = [
    ['a', 'What is new', '<div class="facts">' +
      fromPrompt.map((f) => featureCard(f, summary)).join('') + '</div>'],
    ['c', 'Newest first', fromPrompt.slice()
      .sort((a, b) =>
        String(b.months[0]?.month ?? '').localeCompare(
          String(a.months[0]?.month ?? ''),
        )
      )
      .map((f) => featureCard(f, summary)).join('')],
    ['d', 'Tufte', renderTufte(
      esc,
      fromPrompt,
      String(w.from ?? ''),
      String(w.to ?? ''),
      summary,
    )],
    ['e', 'Ive', renderIve(esc, shown, summary)],
    ['f', 'Rams', renderRams(esc, shown, summary)],
  ];
  const tabs = '<div class="tabs">' + views.map((v, i) =>
    '<button data-view="' + v[0] + '"' + (i === 0 ? ' class="on"' : '') +
    '>' + v[1] + '</button>').join('') + '</div>';
  return STYLE + MORE_STYLE + '<div class="wrap"><div class="muted">' + note +
    '</div><div class="muted">' + esc(status) + '</div>' +
    tabs + views.map((v) => '<div class="view" id="v-' + v[0] + '">' +
      v[2] + '</div>').join('') + '</div>';
}

function wire(): void {
  const show = (k: string) => {
    document.querySelectorAll(".view").forEach((el: any) => {
      el.style.display = el.id === "v-" + k ? "" : "none";
    });
    document.querySelectorAll(".tabs button").forEach((b: any) => {
      b.classList.toggle("on", b.dataset.view === k);
    });
  };
  document.querySelectorAll(".tabs button").forEach((b: any) => {
    b.addEventListener("click", () => show(b.dataset.view));
  });
  const input = document.querySelector(".search") as any;
  const more = document.querySelector(".more") as any;
  const btn = document.querySelector(".showall") as any;
  if (input) {
    input.addEventListener("input", () => {
      const q = String(input.value || "").toLowerCase().trim();
      if (more) more.style.display = q || more.dataset.shown ? "" : "none";
      document.querySelectorAll(".pr").forEach((el: any) => {
        el.style.display = !q || el.dataset.text.includes(q) ? "" : "none";
      });
    });
  }
  if (btn) {
    btn.addEventListener("click", () => {
      if (more) {
        more.style.display = "";
        more.dataset.shown = "1";
      }
      btn.remove();
    });
  }
  show("a");
}

function say(html: string): void {
  root.innerHTML = STYLE + '<div class="wrap">' + html + '</div>';
}

async function main(): Promise<void> {
  say('<div><b>Reading the change report</b></div><div class="muted">Asking the dashboard for the latest changes resource…</div>');
  try {
    const connect = createAppConnector();
    const { client, session } = await connect({ onTheme: applyTheme });
    applyTheme((session as any)?.theme);
    say('<div><b>Reading the change report</b></div><div class="muted">Connected. Fetching the resource…</div>');
    const conceptReply = await (client as any).request("data.query", {
      predicate: 'name == "conceptHistory"',
    });
    const concepts = pick(conceptReply);
    if (concepts) {
      let sums: any = null;
      let prompt: any = null;
      let source: any = null;
      try {
        sums = pick(await (client as any).request("data.query", {
          predicate: 'name == "summaries"',
        }));
        prompt = pick(await (client as any).request("data.query", {
          predicate: 'name == "summaryPrompt"',
        }));
        source = pick(await (client as any).request("data.query", {
          predicate: 'name == "source"',
        }));
      } catch {
        sums = null;
      }
      root.innerHTML = renderConcepts(concepts, sums, prompt, source);
      wire();
      return;
    }
    const reply = await (client as any).request("data.query", {
      predicate: 'name == "changes"',
    });
    const content = pick(reply);
    if (!content) {
      say('<div><b>No change report yet</b></div><div class="muted">The dashboard replied, but no changes resource was found. Run the advisor changes method, then reload.</div>');
      return;
    }
    let hook: any = null;
    try {
      hook = pick(await (client as any).request("data.query", {
        predicate: 'name == "webhook"',
      }));
    } catch {
      hook = null;
    }
    root.innerHTML = render(content, hook);
    wire();
  } catch (e) {
    say('<div><b>Could not load the report</b></div><div class="muted">' +
      esc(e instanceof Error ? e.message : e) + '</div>');
  }
}

void main();

