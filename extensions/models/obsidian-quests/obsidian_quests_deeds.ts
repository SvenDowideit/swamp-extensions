/**
 * Obsidian quests — the deed catalogue.
 *
 * The catalogue is the product: it decides what "using your vault well" means.
 * It lives in TypeScript so it ships with the extension and is covered by tests,
 * and it can be replaced at run time with `--input deedsPath=<file.yaml>` so a
 * person can argue with it without forking.
 *
 * Every deed names one of the primitives in `obsidian_quests_shared.ts`. No deed
 * carries code.
 *
 * @module
 */

import type {
  CheckId,
  Comparator,
  Deed,
  QuestPath,
} from "./obsidian_quests_shared.ts";
import {
  CHECK_IDS,
  COMPARATORS,
  parseSimpleYaml,
} from "./obsidian_quests_shared.ts";

/** The paths (tiers), cheapest and most broadly useful first. */
export const PATHS: QuestPath[] = [
  {
    tier: 1,
    title: "Properties",
    description:
      "Notes carry typed fields instead of hiding their meaning in prose. " +
      "This is the one change that makes every other feature — queries, " +
      "boards, filters — possible.",
  },
  {
    tier: 2,
    title: "Structure",
    description:
      "Stop rewriting the same shape by hand: templates for repeated notes, " +
      "queries that build themselves, embeds that keep one source of truth.",
  },
  {
    tier: 3,
    title: "References",
    description:
      "Point at the paragraph you mean, not the page. Block ids, callouts and " +
      "a canvas turn a pile of notes into something you can navigate.",
  },
  {
    tier: 4,
    title: "Hygiene",
    description:
      "A vault you can find things in. Fewer orphans, consistent tags, and " +
      "properties used instead of inline tag soup.",
  },
  {
    tier: 5,
    title: "Rhythm",
    description:
      "The habits that keep the vault alive: a daily note that actually " +
      "accumulates, and edits that keep happening.",
  },
];

/**
 * The default catalogue.
 *
 * Thresholds are deliberately low. A quest line you finish teaches more than a
 * quest line you abandon, and the last few deeds of a path are the ones that
 * become habit. Raise them with a `deedsPath` override if they feel cheap.
 */
export const DEEDS: Deed[] = [
  // --- Path 1: Properties ------------------------------------------------
  {
    id: "properties-type",
    tier: 1,
    xp: 150,
    title: "Give ten notes a type",
    teaches: ["frontmatter", "properties panel", "typed notes"],
    hint:
      'Open a note, Cmd-P → "Add file property", and add `type`. Ten notes ' +
      "is enough to see the pattern; a `type` value is what a Base or a " +
      "Dataview table groups by.",
    check: "frontmatter.key",
    key: "type",
    threshold: 10,
  },
  {
    id: "properties-aliases",
    tier: 1,
    xp: 100,
    title: "Add aliases to five notes",
    teaches: ["aliases", "search by alternate name", "link suggestions"],
    hint:
      "On five notes, add an `aliases` property with the other names you would " +
      "actually search for. Obsidian's quick switcher and `[[` autocomplete " +
      "then find the note by any of them.",
    check: "frontmatter.key",
    key: "aliases",
    threshold: 5,
  },
  {
    id: "properties-nested-tags",
    tier: 1,
    xp: 150,
    title: "Nest five tags under a parent",
    teaches: ["nested tags", "tag hierarchy", "searching by tag branch"],
    hint: "Rename a flat tag like `#recipe` to `#food/recipe`. Searching " +
      "`tag:#food` then finds every nested tag below it, which is how a tag " +
      "list stops growing without bound.",
    check: "tag.nested",
    threshold: 5,
  },

  // --- Path 2: Structure -------------------------------------------------
  {
    id: "structure-template",
    tier: 2,
    xp: 150,
    title: "Make one template",
    teaches: ["templates", "repeated note shape"],
    hint:
      "Put a note in a `templates/` folder with the frontmatter and headings " +
      "you always write, then insert it into a new note. Templates are how a " +
      "schema survives contact with a lazy day.",
    check: "file.glob",
    pattern: "**/templates/*.md",
    threshold: 1,
  },
  {
    id: "structure-query",
    tier: 2,
    xp: 200,
    title: "Write one query that answers a real question",
    teaches: ["Bases", "Dataview", "querying properties"],
    hint:
      "A Base or a Dataview block that lists notes by a property you actually " +
      "care about — warranties expiring, ideas parked, things in the shed. " +
      "It is the reason properties are worth the effort: the same search, " +
      "rebuilt from your own fields.",
    check: "body.regex",
    pattern: "```(base|dataview)",
    threshold: 1,
  },
  {
    id: "structure-embed",
    tier: 2,
    xp: 150,
    title: "Embed a note in five places",
    teaches: ["embeds", "transclusion", "one source of truth"],
    hint: "Write the thing once and reference it with `![[note]]` (or " +
      "`![[note#heading]]`) from five other notes. Embeds are how you stop " +
      "copy-pasting a list that then drifts.",
    check: "link.embed",
    threshold: 5,
  },

  // --- Path 3: References ------------------------------------------------
  {
    id: "refs-block-ref",
    tier: 3,
    xp: 200,
    title: "Link to a block, not a page",
    teaches: ["block ids", "block references"],
    hint:
      "Put the cursor at the end of a paragraph and add `^summary`; then link " +
      "it from elsewhere with `[[note#^summary]]`. The link now points at the " +
      "sentence, and it survives the paragraph moving.",
    check: "link.blockref",
    threshold: 3,
  },
  {
    id: "refs-callout",
    tier: 3,
    xp: 150,
    title: "Turn five asides into callouts",
    teaches: ["callouts", "foldable sections"],
    hint: "Convert `> [!note]` / `> [!warning]` / `> [!todo]` blocks from " +
      'paragraphs that start with "Note:". Callouts collapse, so the aside ' +
      "stops interrupting the note.",
    check: "body.regex",
    pattern: "^> \\[!",
    threshold: 5,
  },
  {
    id: "refs-canvas",
    tier: 3,
    xp: 200,
    title: "Make a canvas of related notes",
    teaches: ["canvas", "spatial thinking"],
    hint:
      "Create a `.canvas`, drag related notes in, and draw the edges you keep " +
      "re-explaining in prose. A canvas is the one Obsidian view that shows " +
      "structure you did not already know.",
    check: "file.glob",
    pattern: "**/*.canvas",
    threshold: 1,
  },

  // --- Path 4: Hygiene ---------------------------------------------------
  {
    id: "hygiene-orphans",
    tier: 4,
    xp: 200,
    title: "Get orphans under one in ten notes",
    teaches: ["orphans", "backlinks", "graph view"],
    hint:
      "Open Graph view with the orphan filter, or run this extension's survey " +
      "and read the evidence list. Link each orphan from a note that should " +
      "have mentioned it, or delete it. An orphan is a note you wrote and then " +
      "lost.",
    check: "link.orphan",
    comparator: "<=",
    // A share, not a count: twenty orphans is nothing in a 5,000-note vault and
    // everything in a 50-note one.
    percent: true,
    threshold: 10,
  },
  {
    id: "hygiene-tags-property",
    tier: 4,
    xp: 150,
    title: "Use the tags property on ten notes",
    teaches: ["tags property", "frontmatter over inline tags"],
    hint:
      "Move inline `#tags` into the note's `tags` property. Properties are " +
      "queryable and show in the properties panel; inline tags only exist in " +
      "the body text.",
    check: "frontmatter.key",
    key: "tags",
    threshold: 10,
  },

  // --- Path 5: Rhythm ------------------------------------------------
  {
    id: "rhythm-daily-note",
    tier: 5,
    xp: 250,
    title: "Keep a dated note for a week",
    teaches: ["daily notes", "periodic notes", "writing habit"],
    hint:
      "Seven notes named `YYYY-MM-DD` in the vault — a daily note, a journal, " +
      "whatever you will actually write in. The point is not the format; it is " +
      "that the vault gets opened on a day you have nothing to file.",
    check: "file.glob",
    // The basename must be the date: a blog post named
    // "2008-02-12-twiki-420-released.md" is not a daily note.
    pattern: "**/[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9].md",
    threshold: 7,
  },
];

/** Total XP available in a catalogue. */
export function totalXp(deeds: Deed[]): number {
  return deeds.reduce((sum, deed) => sum + deed.xp, 0);
}

/** XP available in each tier, keyed by tier. */
export function xpByTier(deeds: Deed[]): Map<number, number> {
  const out = new Map<number, number>();
  for (const deed of deeds) {
    out.set(deed.tier, (out.get(deed.tier) ?? 0) + deed.xp);
  }
  return out;
}

/** A catalogue: deeds plus the path descriptions. */
export type Catalogue = {
  deeds: Deed[];
  paths: QuestPath[];
  source: "builtin" | "file";
  sourcePath?: string;
};

/**
 * Parse a `deeds.yaml` override.
 *
 * The file is a YAML sequence of flat mappings — the same shape as {@link DEEDS},
 * with `teaches` written as `[a, b]` and every other field a scalar. Path titles
 * are **not** settable from the file: the built-in titles describe the tier the
 * deed's `tier` number falls in, and a tier with no built-in title is named
 * `Path <n>`.
 *
 * Throws with the offending line's deed id when a required field is missing, so
 * a typo in a hand-edited catalogue is a clear error rather than a silent zero.
 */
export function parseDeedCatalogue(
  src: string,
  sourcePath?: string,
): Catalogue {
  const deeds: Deed[] = [];
  let current: Record<string, unknown> | null = null;
  const lines = src.replace(/\r\n/g, "\n").split("\n").map((line) =>
    line.trimEnd()
  );

  const flush = () => {
    if (!current) return;
    const deed = current as unknown as Deed;
    for (const field of ["id", "title", "check"] as const) {
      if (!deed[field]) {
        throw new Error(
          `deeds file${
            sourcePath ? ` ${sourcePath}` : ""
          }: a deed is missing "${field}"`,
        );
      }
    }
    if (!CHECK_IDS.includes(deed.check as CheckId)) {
      throw new Error(
        `deeds file${sourcePath ? ` ${sourcePath}` : ""}: deed "${deed.id}" ` +
          `names unknown check "${deed.check}". Known checks: ${
            CHECK_IDS.join(", ")
          }`,
      );
    }
    if (
      deed.comparator !== undefined &&
      !COMPARATORS.includes(deed.comparator as Comparator)
    ) {
      throw new Error(
        `deeds file${sourcePath ? ` ${sourcePath}` : ""}: deed "${deed.id}" ` +
          `names unknown comparator "${deed.comparator}". Known: ${
            COMPARATORS.join(" ")
          }`,
      );
    }
    if (deed.threshold !== undefined && !Number.isFinite(deed.threshold)) {
      throw new Error(
        `deeds file${sourcePath ? ` ${sourcePath}` : ""}: deed "${deed.id}" ` +
          `has a non-numeric threshold`,
      );
    }
    if (typeof deed.tier !== "number") deed.tier = 1;
    if (typeof deed.xp !== "number") deed.xp = 100;
    if (!Array.isArray(deed.teaches)) {
      deed.teaches = deed.teaches ? [String(deed.teaches)] : [];
    }
    if (!deed.hint) deed.hint = "";
    deeds.push(deed);
    current = null;
  };

  for (const line of lines) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const item = /^\s*-\s+(.*)$/.exec(line);
    if (item) {
      flush();
      current = parseSimpleYaml(item[1]);
      continue;
    }
    const field = /^\s+([A-Za-z0-9_]+):(?:[ \t]+(.*))?$/.exec(line);
    if (field && current) {
      const [, key, raw] = field;
      const value = (raw ?? "").trim();
      (current as Record<string, unknown>)[key] = value
        ? parseSimpleYaml(`value: ${value}`).value
        : null;
    }
  }
  flush();

  if (!deeds.length) {
    throw new Error(
      `deeds file${sourcePath ? ` ${sourcePath}` : ""} contains no deeds`,
    );
  }
  const tiers = [...new Set(deeds.map((deed) => deed.tier))].sort((a, b) =>
    a - b
  );
  const paths: QuestPath[] = tiers.map((tier) => {
    const known = PATHS.find((path) => path.tier === tier);
    return known ?? {
      tier,
      title: `Path ${tier}`,
      description: "",
    };
  });
  return { deeds, paths, source: "file", sourcePath };
}

/** The built-in catalogue. */
export const CATALOGUE: Catalogue = {
  deeds: DEEDS,
  paths: PATHS,
  source: "builtin",
};
