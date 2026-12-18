// The same information, three ways of showing it. Every view answers one
// question: what conceptual parts of swamp changed, newest first, and what
// appeared inside them.

export type Feature = {
  id: string;
  label: string;
  concept: string;
  meaning: string;
  docs: any[];
  commits: number;
  fresh: boolean;
  months: { month: string; commits: number }[];
};

// The reader cares about the capability first and the concept second, so every
// view renders these, with the newest activity at the top.
export function features(cards: any[]): Feature[] {
  const out: Feature[] = [];
  for (const c of cards) {
    for (const g of c.groups ?? []) {
      out.push({
        id: c.id + '-' + String(g.label).replace(/[^a-z0-9]+/gi, '-'),
        label: g.label,
        concept: c.name,
        meaning: c.meaning,
        docs: c.docs ?? [],
        commits: g.commits,
        fresh: g.fresh,
        months: g.months ?? [],
      });
    }
  }
  const last = (f: Feature) =>
    f.months.length > 0 ? f.months[f.months.length - 1].month : '';
  return out.sort((a, b) =>
    last(b).localeCompare(last(a)) || b.commits - a.commits
  );
}

export function titleOf(label: string): string {
  return label.replace(/^./, (c) => c.toUpperCase());
}

export function clip(text: string, n: number): string {
  if (text.length <= n) return text;
  return text.slice(0, n).replace(/[\s,;:]+$/, '') + '...';
}

function monthsBetween(a: string, b: string): string[] {
  const out: string[] = [];
  let y = Number(a.slice(0, 4));
  let m = Number(a.slice(5, 7));
  const by = Number(b.slice(0, 4));
  const bm = Number(b.slice(5, 7));
  while (y < by || (y === by && m <= bm)) {
    out.push(y + '-' + String(m).padStart(2, '0'));
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return out;
}

// Activity, not span: one mark per month that actually had commits, height by
// count. A concept touched in June and again in December leaves a gap.
export function rug(
  months: string[],
  activity: { month: string; commits: number }[],
): string {
  const counts = new Map(activity.map((a) => [a.month, a.commits]));
  const max = Math.max(1, ...activity.map((a) => a.commits));
  return months.map((m) => {
    const n = counts.get(m) ?? 0;
    if (n === 0) return '<span class="ru"></span>';
    const h = 3 + Math.round((n / max) * 9);
    return '<span class="rk"><i style="height:' + h + 'px"></i></span>';
  }).join('');
}

export function tufRow(
  esc: (v: unknown) => string,
  f: any,
  months: string[],
  summary?: SummaryFn,
): string {
  const s = summary ? summary(f.id) : null;
  const hits = months
    .map((m: string, i: number) =>
      (f.months ?? []).some((x: any) => x.month === m) ? i : -1
    )
    .filter((i: number) => i >= 0);
  const a = hits.length > 0 ? hits[0] : 0;
  const b = hits.length > 0 ? hits[hits.length - 1] : 0;
  const n = Math.max(1, months.length);
  const left = ((a / n) * 100).toFixed(1);
  const width = (((b - a + 1) / n) * 100).toFixed(1);
  return '<div class="tu"><span class="tun">' + esc(titleOf(f.label)) +
    '<em>' + esc(f.concept) + '</em></span>' +
    '<span class="tuspan"><i style="margin-left:' + left +
    '%;width:' + width + '%"></i>' +
      (s && s.when !== 'OMIT'
        ? '<em>' + esc(s.title) + ' &mdash; ' + esc(s.detail) +
          ' ' + esc(s.when) + '</em>'
        : '<em>' + esc(s ? s.title + ' — ' + s.detail : '') + '</em>') +
    '</span></div>';
}

export function tufScale(esc: (v: unknown) => string, months: string[]): string {
  const first = months[0] ?? '';
  const last = months[months.length - 1] ?? '';
  return '<div class="tumm"><span>concept</span>' +
    '<span class="tuscale"><em>' + esc(first) + '</em><em>' + esc(last) +
    '</em></span><span>n</span></div>';
}

export function renderRams(
  esc: (v: unknown) => string,
  items: any[],
  summary?: SummaryFn,
): string {
  return '<div class="rams">' + items.map((f) => {
    const s = summary ? summary(f.id) : null;
    if (!s || s.why === 'OMIT') return '';
    if (!s || s.when === 'OMIT' && !s.detail) return '';
    const doc = (f.docs ?? [])[0];
    const first = f.months.length > 0 ? f.months[0].month : '';
    const key = (f.fresh ? 'new ' : 'changed ') + first +
      '<br>' + esc(f.concept);
    return '<div class="ramrow"><div class="ramk">' + key + '</div>' +
      '<div><p class="ramh">' + esc(s.title) + '</p>' +
      '<p class="ramn">' + esc(s.when) + '</p>' +
      '<ul class="points">' +
      (s.points ?? []).map((p: string) => '<li>' + esc(p) + '</li>').join('') +
      '</ul>' +
      '<p class="ramn">' + esc(titleOf(f.label)) +
      (doc ? ' &middot; <a href="' + esc(doc.url) +
        '" target="_blank" rel="noreferrer">' + esc(doc.title) + '</a>' : '') +
      '</p></div></div>';
  }).join('') + '</div>';
}

export function renderIve(
  esc: (v: unknown) => string,
  items: any[],
  summary?: SummaryFn,
): string {
  const out = items.map((f) => {
    const s = summary ? summary(f.id) : null;
    if (!s || (s.when === 'OMIT' && !s.detail)) return '';
    const doc = (f.docs ?? [])[0];
    return '<div class="ive"><div class="ivelab">' + esc(f.concept) +
      ' &middot; ' + esc(f.months[0]?.month ?? '') + '</div>' +
      '<h2>' + esc(s.title) + '</h2>' +
      (s.when ? '<p class="when">' + esc(s.when) + '</p>' : '') +
      '<ul class="points">' +
      (s.points ?? []).map((p: string) => '<li>' + esc(p) + '</li>').join('') +
      '</ul>' +
      (doc
        ? '<p class="ivelink"><a href="' + esc(doc.url) +
          '" target="_blank" rel="noreferrer">' + esc(doc.title) +
          '</a></p>'
        : '') +
      '</div>';
  });
  return '<div class="ivegrid">' + out.join('') + '</div>';
}

export type SummaryFn = (id: string) => { what: string; why: string } | null;

export function renderTufte(
  esc: (v: unknown) => string,
  items: any[],
  from: string,
  to: string,
  summary?: SummaryFn,
): string {
  const months = monthsBetween(from, to);
  return tufScale(esc, months) +
    items.map((f) => tufRow(esc, f, months, summary)).join('');
}

