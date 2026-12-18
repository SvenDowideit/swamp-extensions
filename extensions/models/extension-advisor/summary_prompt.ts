// Evidence and prompt for one honest, vivid sentence per capability.
// Evidence is narrow on purpose: the files that changed, the symbols they
// export now, and the manual page. Never commit messages.

import type {
  ConceptCard,
  ConceptReport,
  LogRecord,
} from "./concept_history.ts";

/** One claim candidate for a changed path, as `claimsFor` returns it. */
type ClaimHit = { claim: string; concept: string; score: number };

export type Evidence = {
  id: string;
  label: string;
  concept: string;
  meaning: string;
  fresh: boolean;
  first: string;
  last: string;
  commits: number;
  files: string[];
  symbols: string[];
  commands?: string[];
  flags?: string[];
  header?: string[];
  doc: { title: string; desc: string; url: string } | null;
};

export const SYSTEM_RULE = [
  "Write one entry per item for someone who uses swamp to automate their own",
  "work and does not read its source. Three fields.",
  "TITLE: 3 to 7 words naming the capability, nouns not sentences. No vague",
  "verbs (manage, support, improve). The title labels it; the detail explains it,",
  "so do not reuse the title words in the detail.",
  "WHEN: at most 14 words. The situation you would reach for this in. One",
  "concrete moment. Printed directly under the title.",
  "DETAIL: an array of 2 or 3 lines of 8 to 25 words each. Each line is one",
  "fact and stands alone:",
  "  line 1: what it does, or what is new about it",
  "  line 2: the exact syntax the reader types, or the definition key they write",
  "  line 3: what becomes possible that was not before",
  "Commands and keys always go in backticks, in full: `swamp serve member token",
  'list`, never "token list" or "revoke". Every line is one grammatical',
  "sentence; do not chain commands with semicolons or drop the subject.",
  "Leave a line out if the evidence does not support it. Never write a line that",
  "says the evidence is missing. Never repeat another line or the title.",
  "No file, module, commit or diff talk. No marketing adjectives. No ellipses.",
  "Exception: words that are part of the capability name itself are fine —",
  "a commit-log datastore, the repository schema. Ban code talk, not names.",
  "Example:",
  "TITLE: Recover an interrupted run",
  "WHEN: the nightly run died when the host rebooted and three steps had passed.",
  'DETAIL: ["Restores a run from its last checkpoint and keeps the output of',
  'every step that had already finished.", "swamp workflow recover prints the',
  'run id and the step it resumes from; swamp workflow resume continues it.",',
  '"You redo only the step that failed instead of the whole workflow."]',
  "Reply with JSON only:",
  '[{"id": "...", "title": "...", "when": "...", "detail": ["...", "..."]}]',
].join("\n");

export function itemBlock(e: Evidence): string {
  const lines: string[] = [];
  lines.push("ITEM " + e.id);
  lines.push("capability: " + e.label);
  lines.push("part of: " + e.concept + " - " + e.meaning);
  lines.push(
    (e.fresh ? "new this period" : "existing, changed this period") +
      "; " + e.commits + " changes since " + e.first,
  );
  if (e.doc) lines.push("manual: " + e.doc.title + " - " + e.doc.desc);
  if (e.symbols.length > 0) {
    lines.push("now offers: " + e.symbols.slice(0, 10).join(", "));
  }
  if (e.commands && e.commands.length > 0) {
    lines.push("commands it adds: " + e.commands.join(", "));
  }
  if (e.flags && e.flags.length > 0) {
    lines.push("flags it accepts: " + e.flags.join(" "));
  }
  if (e.header && e.header.length > 0) {
    lines.push("what the code says it does:");
    for (const line of e.header) lines.push("  " + line);
  }
  if (e.files.length > 0) {
    lines.push("touched: " + e.files.slice(0, 8).join(", "));
  }
  return lines.join("\n");
}

// Group changed files by (concept, grouping). Dependencies are passed in to
// avoid an import cycle.
export async function collectEvidence(
  records: LogRecord[],
  report: ConceptReport,
  deps: {
    claimsFor: (p: string) => ClaimHit[];
    familyOf: (p: string, claim: string, words: string[]) => string | null;
    conceptWords: (c: ConceptCard) => string[];
    conceptOf: (r: LogRecord) => string | null;
    read: (path: string) => Promise<string | null>;
  },
): Promise<Evidence[]> {
  const filesByGroup = new Map<string, Set<string>>();
  for (const record of records) {
    const cid = deps.conceptOf(record);
    if (cid === null) continue;
    const concept = report.cards.find((c) => c.id === cid);
    if (!concept) continue;
    for (const file of record.files) {
      const hits = deps.claimsFor(file.path);
      if (hits.length === 0) continue;
      const top = hits.filter((h) => h.score === hits[0].score);
      if (top.length !== 1 || top[0].concept !== cid) continue;
      if (top[0].claim.startsWith("design/")) continue;
      const words = deps.conceptWords(concept);
      const label = deps.familyOf(file.path, top[0].claim, words);
      if (label === null) continue;
      const key = cid + "|" + label;
      const set = filesByGroup.get(key) ?? new Set<string>();
      set.add(file.path);
      filesByGroup.set(key, set);
    }
  }

  const symbolsFor = async (files: string[]): Promise<string[]> => {
    const out: string[] = [];
    for (const path of files.slice(0, 6)) {
      if (!path.endsWith(".ts")) continue;
      const text = await deps.read(path);
      if (text === null) continue;
      const re =
        /export (?:async )?(?:function|const|type|class|interface) ([A-Za-z0-9_]+)/g;
      for (const m of text.matchAll(re)) {
        if (!out.includes(m[1]) && out.length < 12) out.push(m[1]);
      }
    }
    return out;
  };

  const items: Evidence[] = [];
  for (const card of report.cards) {
    for (const group of card.groups) {
      const files = [...(filesByGroup.get(card.id + "|" + group.label) ?? [])];
      items.push({
        id: card.id + "-" + group.label.replace(/[^a-z0-9]+/gi, "-"),
        label: group.label,
        concept: card.name,
        meaning: card.meaning,
        fresh: group.fresh,
        first: group.from,
        last: group.to,
        commits: group.commits,
        files,
        symbols: await symbolsFor(files),
        doc: (card.docs ?? [])[0] ?? null,
      });
    }
  }
  return items;
}

export function promptFor(items: Evidence[]): string {
  return SYSTEM_RULE + "\n\n" + items.map(itemBlock).join("\n\n");
}
