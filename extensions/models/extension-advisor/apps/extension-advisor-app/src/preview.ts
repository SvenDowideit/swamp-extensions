// Render a static snapshot with the SAME view code the app uses, so a person
// can look at the result without the dashboard. Reads the two resources through
// the swamp CLI, then writes preview.html next to this file.

import { features, renderIve, renderRams, renderTufte } from "./views.ts";
import { MORE_STYLE } from "./more_style.ts";

const ESC: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
};

function esc(v: unknown): string {
  return String(v ?? "").replace(/[&<>"]/g, (c) => ESC[c]);
}

function query(predicate: string): any {
  const out = new Deno.Command("swamp", {
    args: ["data", "query", predicate, "--select", "content"],
    stdout: "piped",
    stderr: "piped",
  }).outputSync();
  if (!out.success) {
    throw new Error("query failed: " + new TextDecoder().decode(out.stderr));
  }
  return JSON.parse(new TextDecoder().decode(out.stdout));
}

const BASE = '<style>' +
  'body{margin:0;font:13px/1.45 system-ui,sans-serif;background:#0f1115;color:#e7e9ee}' +
  '.wrap{padding:24px;display:grid;gap:16px;max-width:1100px}' +
  '.facts{display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:14px}' +
  '.fact{border:1px solid #2a2f39;border-radius:10px;padding:14px}' +
  '.fact .ft{font-size:14px;font-weight:600;line-height:1.35;margin-bottom:6px}' +
  '.fact .fw{font-size:11px;color:#9aa3b2;margin-bottom:8px}' +
  '.fact .when{font-size:12.5px;color:var(--muted-foreground);margin:2px 0 8px}' +
  '.points{margin:0 0 8px 16px;padding:0;font-size:12.5px;line-height:1.5}' +
  '.points li{margin:0 0 4px}' +
  '.when{font-size:12.5px;color:#9aa3b2;margin:2px 0 8px}' +
  'code{font-family:ui-monospace,monospace;font-size:11.5px;color:#8fb7ff;background:rgba(120,160,255,.12);padding:0 4px;border-radius:3px}' +
  '.news{font-size:13px;line-height:1.5;margin:6px 0}' +
  '.muted{font-size:11px;color:#9aa3b2}' +
  '</style>';

const concept = query('modelName == "advisor6m" && name == "conceptHistory"');
const sums = query('modelName == "advisor6m" && name == "summaries"');
const byId = new Map<string, any>((sums?.items ?? []).map((i: any) => [i.id, i]));
const summary = (id: string) => byId.get(id) ?? null;
const cards = concept.cards ?? [];
const feats = features(cards);
const shown = feats.filter((f) => byId.has(f.id));

function card(f: any): string {
  const s = summary(f.id);
  const doc = (f.docs ?? [])[0];
  return '<div class="fact"><div class="ft">' +
    esc(s ? s.what : f.label) + '</div>' +
    '<div class="fw">' + esc((f.fresh ? 'new ' : 'changed ') +
      (f.months[0]?.month ?? '') + ' - ' + f.concept + ' - ' + f.commits +
      ' changes') + '</div>' +
    (s && s.why !== 'OMIT' ? '<div class="news">' + esc(s.why) + '</div>' : '') +
    (doc ? '<div class="muted">' + esc(doc.title) + '</div>' : '') +
    '</div>';
}

const html = BASE + MORE_STYLE + '<div class="wrap">' +
  '<div class="muted">' + esc(concept.window?.from) + ' to ' +
  esc(concept.window?.to) + ' - ' + feats.length + ' capabilities, ' +
  shown.length + ' with a written summary</div>' +
  '<h2 style="margin:0">What is new</h2>' +
  '<div class="facts">' + shown.map(card).join('') + '</div>' +
  '<h2 style="margin:16px 0 0">Tufte</h2>' +
  renderTufte(esc, cards, String(concept.window?.from ?? ''),
    String(concept.window?.to ?? ''), summary) +
  '<h2 style="margin:16px 0 0">Ive</h2>' + renderIve(esc, cards, summary) +
  '<h2 style="margin:16px 0 0">Rams</h2>' + renderRams(esc, cards, summary) +
  '</div>';

const out = new URL('./preview.html', import.meta.url).pathname;
Deno.writeTextFileSync(out, html);
console.log('wrote ' + out);
console.log(shown.map((f) => 'WHAT: ' + (summary(f.id)?.what ?? f.label))
  .join('\n'));

