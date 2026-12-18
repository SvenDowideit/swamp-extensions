// Turn a git log with changed files into a per-concept account of what
// changed, in the concepts' own words.
//
// The claim is the point: a concept card may only say something that the
// changed files support. Nothing here reads a commit subject for meaning -
// subjects are used for the kind (feature/fix) and for nothing else.

import { claimsFor, Concept, CONCEPTS, isInternalPath } from "./concepts.ts";

export type FileChange = { status: string; path: string };

export type LogRecord = {
  sha: string;
  date: string;
  subject: string;
  kind: string;
  files: FileChange[];
};

const RECORD = "\u001e";
const FIELD = "\u001f";

// git log --name-status --format=%x1e%H%x1f%aI%x1f%s
// Each record is the format line followed by one status/path line per file.
export function parseNameStatus(stdout: string): LogRecord[] {
  const out: LogRecord[] = [];
  for (const chunk of stdout.split(RECORD)) {
    const text = chunk.trim();
    if (text.length === 0) continue;
    const lines = text.split("\n");
    const head = lines[0].split(FIELD);
    if (head.length < 3) continue;
    const files: FileChange[] = [];
    for (const line of lines.slice(1)) {
      const cols = line.split("\t");
      if (cols.length < 2) continue;
      files.push({ status: cols[0][0], path: cols[cols.length - 1] });
    }
    out.push({
      sha: head[0],
      date: head[1],
      subject: head[2],
      kind: "other",
      files,
    });
  }
  return out;
}

// A claim path said the way a person would say it: "src/domain/models/
// lifecycle*" is "lifecycle", "src/cli/commands/extension*" is an extension
// command. Used for the "most active parts" line on a concept card.
export function humanise(claim: string): string {
  const clean = claim.replace(/\*$/, "").replace(/\.md$/, "");
  const parts = clean.split("/");
  const leaf = parts[parts.length - 1].replace(/\.ts$/, "");
  const words = leaf.replace(/_/g, " ").trim();
  if (clean.startsWith("design/")) return "design: " + words;
  if (clean.startsWith("src/cli/commands/")) return words + " command";
  if (clean.startsWith("packages/")) return words + " package";
  return words;
}

const NOISE = new Set([
  "test",
  "property",
  "daemon",
  "entry",
  "service",
  "helpers",
  "helper",
  "types",
  "schema",
  "schemas",
  "routes",
  "route",
  "mod",
  "repository",
  "repo",
  "gate",
  "gates",
  "command",
  "index",
  "main",
  "errors",
  "error",
  "src",
  "lib",
  "bin",
  "dist",
  "app",
  "apps",
  "styles",
  "style",
  "css",
  "html",
  "jsx",
  "tsx",
  "page",
  "pages",
  "view",
  "views",
  "component",
  "components",
  "util",
  "utils",
]);

function tokensOf(name: string): string[] {
  return name.replace(/\.[a-z]+$/i, "").split("_")
    .filter((t) => t.length > 0 && !NOISE.has(t));
}

export function conceptWords(concept: Concept): string[] {
  const words = (concept.id + " " + concept.name.toLowerCase()).split(/\s+/);
  return words.filter((w) => w.length > 2).flatMap((w) =>
    w.endsWith("s") ? [w, w.slice(0, -1)] : [w]
  );
}

export function familyOf(
  filePath: string,
  claim: string,
  words: string[],
): string | null {
  const base = claim.endsWith("*") ? claim.slice(0, -1) : claim;
  const rest = filePath.startsWith(base)
    ? filePath.slice(base.length).replace(/^\//, "")
    : filePath;
  const segs = rest.split("/").filter((s) => s.length > 0);
  if (segs.length > 1) {
    const dir = segs.find((s) => !NOISE.has(s.toLowerCase()));
    if (dir !== undefined) return dir.replace(/_/g, " ");
  }
  const tokens = tokensOf(segs[0] ?? rest);
  const kept = tokens.filter((t) => !words.includes(t));
  const chosen = (kept.length > 0 ? kept : tokens).slice(0, 2);
  return chosen.length > 0 ? chosen.join(" ") : null;
}

export type Group = {
  label: string;
  commits: number;
  features: number;
  fixes: number;
  fresh: boolean;
  from: string;
  to: string;
  months: { month: string; commits: number }[];
};

export type Doc = {
  slug: string;
  title: string;
  desc: string;
  url: string;
};

export type ConceptCard = {
  id: string;
  name: string;
  meaning: string;
  user_asks: string;
  manuals: string[];
  commits: number;
  features: number;
  fixes: number;
  from: string;
  to: string;
  groups: Group[];
  newGroups: string[];
  freshSince: string | null;
  docs: Doc[];
};

export type ConceptReport = {
  window: { from: string | null; to: string | null; commits: number };
  cards: ConceptCard[];
  internal: { commits: number; parts: string[] };
  unclaimed: { commits: number; parts: string[] };
};

function monthOf(date: string): string {
  return date.slice(0, 7);
}

// One commit belongs to the concept that most of its files belong to. A commit
// that only touches internal or unknown paths is counted, never shown.
export function conceptOf(record: LogRecord): string | null {
  const tally = new Map<string, number>();
  for (const file of record.files) {
    const hits = claimsFor(file.path).filter((h) =>
      h.score === claimsFor(file.path)[0]?.score
    );
    if (hits.length !== 1) continue;
    tally.set(hits[0].concept, (tally.get(hits[0].concept) ?? 0) + 1);
  }
  let best: string | null = null;
  let bestCount = 0;
  for (const [id, count] of tally) {
    if (count > bestCount) {
      best = id;
      bestCount = count;
    }
  }
  return best;
}

export function conceptReport(
  records: LogRecord[],
  docsFor?: (slug: string) => Doc | null,
): ConceptReport {
  const concepts = new Map(CONCEPTS.map((c) => [c.id, c]));
  const cards = new Map<
    string,
    ConceptCard & {
      groupsMap: Map<
        string,
        Group & {
          monthsMap: Map<string, number>;
        }
      >;
    }
  >();
  const internal = { commits: 0, parts: new Set<string>() };
  const unclaimed = { commits: 0, parts: new Set<string>() };
  let from: string | null = null;
  let to: string | null = null;

  for (const record of records) {
    const id = conceptOf(record);
    if (from === null || record.date < from) from = record.date;
    if (to === null || record.date > to) to = record.date;

    if (id === null) {
      const isInternal = record.files.some((f) => isInternalPath(f.path));
      const bucket = isInternal ? internal : unclaimed;
      bucket.commits += 1;
      for (const file of record.files) bucket.parts.add(humanise(file.path));
      continue;
    }

    const concept = concepts.get(id) as Concept;
    let card = cards.get(id);
    if (!card) {
      card = {
        id,
        name: concept.name,
        meaning: concept.meaning,
        user_asks: concept.user_asks,
        manuals: concept.manuals,
        commits: 0,
        features: 0,
        fixes: 0,
        from: record.date,
        to: record.date,
        groups: [],
        groupsMap: new Map(),
        newGroups: [],
        freshSince: null,
        docs: [],
      };
      cards.set(id, card);
    }
    card.commits += 1;
    if (record.kind === "feature") card.features += 1;
    if (record.kind === "fix") card.fixes += 1;
    if (record.date < card.from) card.from = record.date;
    if (record.date > card.to) card.to = record.date;

    const seen = new Set<string>();
    for (const file of record.files) {
      const hits = claimsFor(file.path);
      if (hits.length === 0) continue;
      const top = hits.filter((h) => h.score === hits[0].score);
      if (top.length !== 1 || top[0].concept !== id) continue;
      const label = familyOf(file.path, top[0].claim, conceptWords(concept));
      if (label === null || seen.has(label)) continue;
      seen.add(label);
      const group = card.groupsMap.get(label) ?? {
        label,
        commits: 0,
        features: 0,
        fixes: 0,
        fresh: false,
        from: record.date,
        to: record.date,
        months: [],
        monthsMap: new Map<string, number>(),
      };
      group.commits += 1;
      const month = monthOf(record.date);
      group.monthsMap.set(month, (group.monthsMap.get(month) ?? 0) + 1);
      if (record.kind === "feature") group.features += 1;
      if (record.kind === "fix") group.fixes += 1;
      if (file.status === "A") group.fresh = true;
      if (record.date < group.from) group.from = record.date;
      if (record.date > group.to) group.to = record.date;
      card.groupsMap.set(label, group);
    }
  }

  return {
    window: {
      from: from === null ? null : monthOf(from),
      to: to === null ? null : monthOf(to),
      commits: records.length,
    },
    cards: [...cards.values()]
      .map((card) => {
        const concept = concepts.get(card.id) as Concept;
        return ({
          id: card.id,
          name: card.name,
          meaning: card.meaning,
          user_asks: card.user_asks,
          manuals: card.manuals,
          commits: card.commits,
          features: card.features,
          fixes: card.fixes,
          from: monthOf(card.from),
          to: monthOf(card.to),
          groups: [...card.groupsMap.values()]
            .sort((a, b) => b.commits - a.commits)
            .slice(0, 8)
            .map((g) => ({
              label: g.label,
              commits: g.commits,
              features: g.features,
              fixes: g.fixes,
              fresh: g.fresh,
              from: monthOf(g.from),
              to: monthOf(g.to),
              months: [...g.monthsMap.entries()]
                .map(([month, commits]) => ({ month, commits }))
                .sort((a, b) => a.month.localeCompare(b.month)),
            })),
          newGroups: [...card.groupsMap.values()]
            .filter((g) => g.fresh)
            .sort((a, b) => b.commits - a.commits)
            .slice(0, 6)
            .map((g) => g.label),
          freshSince: (() => {
            const fresh = [...card.groupsMap.values()].filter((g) => g.fresh)
              .map((g) => g.from).sort();
            return fresh.length > 0 ? monthOf(fresh[0]) : null;
          })(),
          docs: concept.manuals
            .map((slug) => (docsFor ? docsFor(slug) : null))
            .filter((d): d is Doc => d !== null),
        });
      })
      .sort((a, b) => b.commits - a.commits),
    internal: { commits: internal.commits, parts: [...internal.parts].sort() },
    unclaimed: {
      commits: unclaimed.commits,
      parts: [...unclaimed.parts].sort(),
    },
  };
}
