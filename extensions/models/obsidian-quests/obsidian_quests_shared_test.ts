/**
 * Unit tests for the Obsidian quests shared layer: the YAML subset, the
 * Markdown extractors, the glob matcher, the vault scanner and every check
 * primitive. Pure functions are tested directly; `scanVault` runs against a
 * temporary fixture vault, so no swamp runtime and no real vault are needed.
 *
 * @module
 */

import {
  assert,
  assertEquals,
  assertFalse,
  assertStringIncludes,
  assertThrows,
} from "jsr:@std/assert@1";
import { join } from "jsr:@std/path@1.1.6";

import {
  activityFromDelta,
  CHECKS,
  computeStats,
  type Deed,
  diffStats,
  extractBlockIds,
  extractBlockRefs,
  extractTags,
  extractWikilinks,
  findOrphans,
  frontmatterTags,
  globToRegExp,
  hasEmbed,
  humanHash,
  humanText,
  humanWords,
  isMachineOnly,
  matchesAnyGlob,
  type Note,
  noteTags,
  parseScalar,
  parseSimpleYaml,
  progress,
  satisfies,
  scanVault,
  splitFrontmatter,
  stripCode,
  type VaultScan,
} from "./obsidian_quests_shared.ts";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

/** Build a note with sane defaults. */
function note(
  relPath: string,
  body = "",
  frontmatter: Record<string, unknown> = {},
  mtimeMs = Date.now(),
): Note {
  const text = body;
  return { relPath, frontmatter, body, text, mtimeMs, size: text.length };
}

/** Build a scan from notes plus extra non-Markdown files. */
function scan(notes: Note[], files: string[] = []): VaultScan {
  return {
    root: "/vault",
    files: [...notes.map((n) => n.relPath), ...files],
    notes,
    skipped: 0,
    truncated: false,
    now: Date.now(),
    stats: computeStats(notes, files),
    config: { values: {}, listing: [], present: false },
  };
}

/** A deed with defaults for the fields a check does not care about. */
function deed(overrides: Partial<Deed> & Pick<Deed, "check">): Deed {
  return {
    id: "test",
    tier: 1,
    xp: 100,
    title: "Test",
    teaches: [],
    hint: "",
    ...overrides,
  } as Deed;
}

/** Create a temp vault, write files, run `body`, and clean up. */
async function withVault(
  files: Record<string, string>,
  body: (root: string) => Promise<void>,
): Promise<void> {
  const root = await Deno.makeTempDir({ prefix: "obsidian-quests-test-" });
  try {
    for (const [path, content] of Object.entries(files)) {
      const abs = join(root, path);
      const dir = abs.slice(0, abs.lastIndexOf("/"));
      await Deno.mkdir(dir, { recursive: true });
      await Deno.writeTextFile(abs, content);
    }
    await body(root);
  } finally {
    await Deno.remove(root, { recursive: true });
  }
}

// ---------------------------------------------------------------------------
// YAML subset
// ---------------------------------------------------------------------------

Deno.test("parseScalar handles quotes, arrays, booleans and numbers", () => {
  assertEquals(parseScalar("'quoted'"), "quoted");
  assertEquals(parseScalar('"quoted"'), "quoted");
  assertEquals(parseScalar("[a, b]"), ["a", "b"]);
  assertEquals(parseScalar("[]"), []);
  assertEquals(parseScalar("true"), true);
  assertEquals(parseScalar("false"), false);
  assertEquals(parseScalar("null"), null);
  assertEquals(parseScalar("42"), 42);
  assertEquals(parseScalar("4.5"), 4.5);
  assertEquals(parseScalar("plain text"), "plain text");
});

Deno.test("parseSimpleYaml reads top-level keys, inline arrays and block lists", () => {
  const parsed = parseSimpleYaml(
    [
      "# a comment",
      "type: item",
      "tags: [a, b/c]",
      "count: 3",
      "list:",
      "  - one",
      "  - two",
      "nested:",
      "  deep: ignored",
    ].join("\n"),
  );
  assertEquals(parsed.type, "item");
  assertEquals(parsed.tags, ["a", "b/c"]);
  assertEquals(parsed.count, 3);
  assertEquals(parsed.list, ["one", "two"]);
  // Nested maps are a documented limit, not an accident.
  assertEquals(parsed.nested, null);
});

Deno.test("splitFrontmatter requires the block to open on line one", () => {
  const withFm = splitFrontmatter("---\ntype: item\n---\nBody here\n");
  assert(withFm.hasFrontmatter);
  assertEquals(withFm.frontmatter.type, "item");
  assertEquals(withFm.body, "Body here\n");

  const table = splitFrontmatter(
    "Title\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n",
  );
  assertFalse(table.hasFrontmatter);
  assertEquals(table.frontmatter, {});

  const unclosed = splitFrontmatter("---\ntype: item\nno end marker\n");
  assertFalse(unclosed.hasFrontmatter);
});

Deno.test("splitFrontmatter strips a BOM and normalises CRLF", () => {
  const split = splitFrontmatter("\uFEFF---\r\ntype: idea\r\n---\r\nBody\r\n");
  assert(split.hasFrontmatter);
  assertEquals(split.frontmatter.type, "idea");
  assertEquals(split.body, "Body\n");
});

// ---------------------------------------------------------------------------
// Extractors
// ---------------------------------------------------------------------------

Deno.test("stripCode removes fenced blocks and inline code", () => {
  const stripped = stripCode("a `#inline` b\n```\n#inFence\n```\n#real");
  assertFalse(stripped.includes("#inline"));
  assertFalse(stripped.includes("#inFence"));
  assert(stripped.includes("#real"));
});

Deno.test("extractTags finds nested tags and ignores urls, headings and digits", () => {
  const tags = extractTags(
    "#top\nText #area/topic and https://x.test/#anchor\n#1 not a tag\n#dash-ed\n",
  );
  assertEquals(tags, ["top", "area/topic", "dash-ed"]);
});

Deno.test("frontmatterTags accepts a string, a comma string or a list", () => {
  assertEquals(frontmatterTags({ tags: "a b" }), ["a", "b"]);
  assertEquals(frontmatterTags({ tags: "a, b" }), ["a", "b"]);
  assertEquals(frontmatterTags({ tags: ["#a", "b"] }), ["a", "b"]);
  assertEquals(frontmatterTags({}), []);
});

Deno.test("noteTags merges frontmatter and inline tags", () => {
  const n = note("a.md", "body #inline", { tags: ["front"] });
  assertEquals(noteTags(n).sort(), ["front", "inline"]);
});

Deno.test("extractWikilinks strips aliases and anchors", () => {
  assertEquals(
    extractWikilinks("[[Note|alias]] [[Other#Heading]] [[#^block]] ![[Embed]]"),
    ["Note", "Other", "Embed"],
  );
});

Deno.test("hasEmbed only matches embeds", () => {
  assert(hasEmbed("![[image.png]]"));
  assertFalse(hasEmbed("[[note]]"));
});

Deno.test("block ids and refs are read separately", () => {
  assertEquals(extractBlockIds("some text ^abc\nmore ^def\n"), ["abc", "def"]);
  assertEquals(extractBlockRefs("[[note#^abc]] [[^def]]"), ["abc", "def"]);
});

// ---------------------------------------------------------------------------
// Globs
// ---------------------------------------------------------------------------

Deno.test("globToRegExp matches the shapes the deeds use", () => {
  assert(globToRegExp("**/*.canvas").test("boards/map.canvas"));
  assert(globToRegExp("**/*.canvas").test("map.canvas"));
  assertFalse(globToRegExp("**/*.canvas").test("boards/map.md"));
  assert(globToRegExp("**/templates/*.md").test("templates/daily.md"));
  assertFalse(globToRegExp("**/templates/*.md").test("templates/sub/x.md"));
  assert(
    globToRegExp("**/[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*.md")
      .test("journal/2026-01-04.md"),
  );
  assert(globToRegExp("a?c").test("abc"));
});

Deno.test("globs match case-insensitively, so Templates counts as templates", () => {
  assert(globToRegExp("**/templates/*.md").test("Factory/Templates/daily.md"));
  assert(globToRegExp("**/Templates/*.md").test("factory/templates/daily.md"));
  assert(matchesAnyGlob("Factory/Templates/x.md", ["**/templates/**"]));
});

Deno.test("matchesAnyGlob returns false for an empty pattern list", () => {
  assertFalse(matchesAnyGlob("a.md", []));
  assert(matchesAnyGlob("a.md", ["**/*.md"]));
});

// ---------------------------------------------------------------------------
// Scanning
// ---------------------------------------------------------------------------

Deno.test("scanVault walks notes, skips excluded dirs and templates", async () => {
  await withVault({
    "a.md": "---\ntype: item\n---\nbody",
    "sub/b.md": "no frontmatter",
    "templates/t.md": "---\ntype: template\n---\n",
    ".obsidian/app.json": "{}",
    ".trash/old.md": "gone",
    "boards/map.canvas": "{}",
  }, async (root) => {
    const result = await scanVault(root);
    const paths = result.notes.map((n) => n.relPath).sort();
    assertEquals(paths, ["a.md", "sub/b.md"]);
    // The canvas is a file but not a note.
    assert(result.files.includes("boards/map.canvas"));
    // A template is not a note, but it is still a file: the template deed counts
    // it, and note-scoped checks ignore its body.
    assert(result.files.includes("templates/t.md"));
    assert(!paths.includes("templates/t.md"));
    assertEquals(result.notes[0].frontmatter.type, "item");
    assert(result.skipped > 0);
  });
});

Deno.test("scanVault honours includeGlobs", async () => {
  await withVault({ "a.md": "x", "b.md": "y" }, async (root) => {
    const result = await scanVault(root, { includeGlobs: ["a.md"] });
    assertEquals(result.notes.map((n) => n.relPath), ["a.md"]);
  });
});

Deno.test("scanVault skips files above maxFileBytes", async () => {
  await withVault({ "big.md": "x".repeat(500) }, async (root) => {
    const result = await scanVault(root, { maxFileBytes: 100 });
    assertEquals(result.notes.length, 0);
  });
});

// ---------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------

Deno.test("frontmatter.key counts present keys and optional values", () => {
  const s = scan([
    note("a.md", "", { type: "item" }),
    note("b.md", "", { Type: "idea" }),
    note("c.md", "", {}),
  ]);
  assertEquals(
    CHECKS["frontmatter.key"](
      s,
      deed({
        check: "frontmatter.key",
        key: "type",
      }),
    ).count,
    2,
  );
  assertEquals(
    CHECKS["frontmatter.key"](
      s,
      deed({
        check: "frontmatter.key",
        key: "type",
        value: "ITEM",
      }),
    ).count,
    1,
  );
  // A deed without a key is a catalogue bug, and says so.
  assertThrows(() =>
    CHECKS["frontmatter.key"](s, deed({ check: "frontmatter.key" }))
  );
});

Deno.test("frontmatter.key matches a value inside an array property", () => {
  const s = scan([note("a.md", "", { tags: ["x", "y"] })]);
  assertEquals(
    CHECKS["frontmatter.key"](
      s,
      deed({
        check: "frontmatter.key",
        key: "tags",
        value: "y",
      }),
    ).count,
    1,
  );
});

Deno.test("tag.nested counts notes with a hierarchy", () => {
  const s = scan([
    note("a.md", "#food/recipe"),
    note("b.md", "#flat"),
    note("c.md", "", { tags: ["#deep/er"] }),
  ]);
  assertEquals(CHECKS["tag.nested"](s, deed({ check: "tag.nested" })).count, 2);
});

Deno.test("tag.distinct counts unique tags case-insensitively", () => {
  const s = scan([note("a.md", "#One #two"), note("b.md", "#one")]);
  assertEquals(
    CHECKS["tag.distinct"](s, deed({ check: "tag.distinct" })).count,
    2,
  );
});

Deno.test("body.regex matches the body only and reports bad patterns", () => {
  const s = scan([
    note("a.md", "> [!note] hi"),
    note("b.md", "plain"),
  ]);
  assertEquals(
    CHECKS["body.regex"](
      s,
      deed({
        check: "body.regex",
        pattern: "^> \\[!",
      }),
    ).count,
    1,
  );
  assertThrows(() =>
    CHECKS["body.regex"](s, deed({ check: "body.regex", pattern: "([" }))
  );
});

Deno.test("link.embed counts embeds", () => {
  const s = scan([note("a.md", "![[x.png]]"), note("b.md", "[[x]]")]);
  assertEquals(CHECKS["link.embed"](s, deed({ check: "link.embed" })).count, 1);
});

Deno.test("link.blockref counts definitions and references", () => {
  const s = scan([
    note("a.md", "text ^abc"),
    note("b.md", "[[a#^abc]]"),
    note("c.md", "nothing"),
  ]);
  assertEquals(
    CHECKS["link.blockref"](s, deed({ check: "link.blockref" })).count,
    2,
  );
});

Deno.test("file.glob counts any file, not only notes", () => {
  const s = scan([note("a.md")], ["boards/map.canvas"]);
  assertEquals(
    CHECKS["file.glob"](
      s,
      deed({
        check: "file.glob",
        pattern: "**/*.canvas",
      }),
    ).count,
    1,
  );
});

Deno.test("note.touchedSince uses modification time", () => {
  const now = Date.now();
  const s = scan([
    note("fresh.md", "", {}, now),
    note("old.md", "", {}, now - 30 * 86_400_000),
  ]);
  assertEquals(
    CHECKS["note.touchedSince"](
      s,
      deed({
        check: "note.touchedSince",
        days: 7,
      }),
    ).count,
    1,
  );
});

Deno.test("an empty property value is not a typed note", () => {
  const s = scan([
    note("typed.md", "", { type: "item" }),
    note("blank.md", "", { type: "" }),
  ]);
  assertEquals(
    CHECKS["frontmatter.key"](
      s,
      deed({ check: "frontmatter.key", key: "type" }),
    )
      .count,
    1,
  );
});

Deno.test("a note linking to itself is still an orphan", () => {
  const s = scan([note("lonely.md", "see [[lonely]] and [[lonely.md]]")]);
  assertEquals(findOrphans(s), ["lonely.md"]);
});

Deno.test("frontmatter links count as links", () => {
  const s = scan([
    note("hub.md", ""),
    note("spoke.md", "", { related: "[[hub]]" }),
  ]);
  assertEquals(findOrphans(s), ["spoke.md"]);
});

Deno.test("a __proto__ frontmatter key cannot retarget the object", () => {
  const split = splitFrontmatter(
    "---\n__proto__: polluted\nconstructor: also\ntype: item\n---\nbody",
  );
  assertEquals(split.frontmatter.type, "item");
  assertEquals(({} as Record<string, unknown>).polluted, undefined);
  assertFalse(Object.hasOwn(split.frontmatter, "__proto__"));
});

Deno.test("the new body primitives read what they claim", () => {
  const s = scan([
    note(
      "t.md",
      "# One\n## Two\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n$E=mc^2$\n\n- [ ] task\n[^1]\n```ts\nconst x = 1;\n```\n",
    ),
    note("plain.md", "just prose"),
  ], ["pic.png", "doc.pdf", "clip.m4a", "notes.txt"]);
  assertEquals(
    CHECKS["body.heading"](s, deed({ check: "body.heading", min: 2 })).count,
    1,
  );
  assertEquals(CHECKS["body.table"](s, deed({ check: "body.table" })).count, 1);
  assertEquals(CHECKS["body.math"](s, deed({ check: "body.math" })).count, 1);
  assertEquals(
    CHECKS["body.checkbox"](s, deed({ check: "body.checkbox" })).count,
    1,
  );
  assertEquals(
    CHECKS["body.footnote"](s, deed({ check: "body.footnote" })).count,
    1,
  );
  assertEquals(CHECKS["body.code"](s, deed({ check: "body.code" })).count, 1);
  assertEquals(
    CHECKS["body.wordcount"](s, deed({ check: "body.wordcount", min: 5 }))
      .count,
    1,
  );
  assertEquals(
    CHECKS["file.extension"](
      s,
      deed({ check: "file.extension", extensions: "png,pdf" }),
    ).count,
    2,
  );
  // Without an extension list the deed is a catalogue bug, and says so.
  assertThrows(() =>
    CHECKS["file.extension"](s, deed({ check: "file.extension" }))
  );
});

Deno.test("link primitives count links, outlinks and broken links", () => {
  const s = scan([
    note("a.md", "[[b]] [[c]] [[missing]]"),
    note("b.md", "[[a]]"),
    note("c.md", ""),
  ]);
  assertEquals(CHECKS["link.count"](s, deed({ check: "link.count" })).count, 4);
  assertEquals(
    CHECKS["note.outlinks"](s, deed({ check: "note.outlinks", min: 2 })).count,
    1,
  );
  const broken = CHECKS["link.unresolved"](
    s,
    deed({ check: "link.unresolved" }),
  );
  assertEquals(broken.count, 1);
  assertEquals(broken.evidence, ["a.md → [[missing]]"]);
});

Deno.test("frontmatter.keys counts the distinct vocabulary", () => {
  const s = scan([
    note("a.md", "", { type: "item", status: "new" }),
    note("b.md", "", { Type: "idea", tags: [] }),
  ]);
  assertEquals(
    CHECKS["frontmatter.keys"](s, deed({ check: "frontmatter.keys" })).count,
    3,
  );
});

Deno.test("activity points weight the delta and never go negative", () => {
  const empty = {
    notes: 0,
    humanNotes: 0,
    machineOnly: 0,
    words: 0,
    links: 0,
    tags: 0,
    headings: 0,
    checkboxes: 0,
    properties: 0,
    embeds: 0,
    files: 0,
    media: 0,
    unresolvedLinks: 0,
  };
  const delta = diffStats(empty, {
    ...empty,
    notes: 2,
    words: 250,
    links: 4,
    tags: 3,
    headings: 1,
    checkboxes: 2,
    properties: 1,
    files: 0,
    media: 0,
    unresolvedLinks: 0,
  });
  assertEquals(delta.notes, 2);
  assertEquals(delta.words, 250);
  const earned = activityFromDelta(delta);
  // 2*10 + 2 (250 words / 100) + 4*3 + 3*1 + 1 + 2 + 1*5
  assertEquals(earned.points, 20 + 2 + 12 + 3 + 1 + 2 + 5);
  assert(earned.breakdown.length > 0);
  // Deleting earns nothing.
  assertEquals(diffStats({ ...empty, notes: 5 }, empty).notes, 0);
});

Deno.test("findOrphans resolves links by path and by basename", () => {
  const s = scan([
    note("hub.md", "[[Shed]] [[items/drill]]"),
    note("Shed.md", ""),
    note("items/drill.md", ""),
    note("lost.md", ""),
  ]);
  // hub.md links outward but nothing links back, so it is an orphan too.
  assertEquals(findOrphans(s), ["hub.md", "lost.md"]);
});

Deno.test("link.orphan reports the orphans as evidence", () => {
  const s = scan([note("a.md", "[[b]]"), note("b.md", ""), note("c.md", "")]);
  const result = CHECKS["link.orphan"](s, deed({ check: "link.orphan" }));
  assertEquals(result.count, 2);
  assertEquals(result.evidence, ["a.md", "c.md"]);
});

// ---------------------------------------------------------------------------
// Thresholds
// ---------------------------------------------------------------------------

Deno.test("satisfies honours every comparator", () => {
  assertEquals(
    satisfies({ ...deed({ check: "note.count" }), threshold: 3 }, 3),
    true,
  );
  assertEquals(
    satisfies({ ...deed({ check: "note.count" }), threshold: 3 }, 2),
    false,
  );
  assertEquals(
    satisfies({
      ...deed({ check: "note.count" }),
      comparator: "<=",
      threshold: 3,
    }, 2),
    true,
  );
  assertEquals(
    satisfies({
      ...deed({ check: "note.count" }),
      comparator: "==",
      threshold: 3,
    }, 3),
    true,
  );
  // A deed with no threshold needs one occurrence.
  assertEquals(satisfies(deed({ check: "note.count" }), 1), true);
  assertEquals(satisfies(deed({ check: "note.count" }), 0), false);
});

Deno.test("progress is monotonic and capped", () => {
  assertEquals(
    progress({ ...deed({ check: "note.count" }), threshold: 10 }, 5),
    0.5,
  );
  assertEquals(
    progress({ ...deed({ check: "note.count" }), threshold: 10 }, 50),
    1,
  );
  assertEquals(
    progress({
      ...deed({ check: "note.count" }),
      comparator: "<=",
      threshold: 10,
    }, 20),
    0.5,
  );
});

Deno.test("machine-written regions are not the person writing", () => {
  const diary = [
    "# 2027-01-01",
    "",
    "<!-- swamp:diary:begin -->",
    "**Morning** — a long line the diary extension wrote, with numbers 1 2 3.",
    "<!-- swamp:diary:end -->",
    "",
    "I actually typed this sentence.",
  ].join("\n");
  const note: Note = {
    relPath: "daily/2027-01-01.md",
    frontmatter: {},
    body: diary,
    text: diary,
    mtimeMs: Date.now(),
    size: diary.length,
  };
  const authored = humanText(note);
  assertFalse(authored.includes("the diary extension wrote"));
  assertStringIncludes(authored, "I actually typed this sentence.");
  // "# 2027-01-01" is two tokens, then the typed sentence is five more.
  assertEquals(humanWords(note), 7);
});

Deno.test("a diary page written only by the machine has no human words", () => {
  const machine =
    "<!-- swamp:diary:begin -->\nActivity: 42km\n<!-- swamp:diary:end -->";
  const note: Note = {
    relPath: "daily/2027-01-02.md",
    frontmatter: {},
    body: machine,
    text: machine,
    mtimeMs: Date.now(),
    size: machine.length,
  };
  assertEquals(humanWords(note), 0);
  assert(isMachineOnly(note));
});

Deno.test("the fingerprint ignores re-wrapping but not a changed word", () => {
  const base: Note = {
    relPath: "a.md",
    frontmatter: {},
    body: "one two three",
    text: "",
    mtimeMs: 0,
    size: 0,
  };
  const rewrapped: Note = { ...base, body: "one two\nthree" };
  const edited: Note = { ...base, body: "one two four" };
  assertEquals(humanHash(base), humanHash(rewrapped));
  assert(humanHash(base) !== humanHash(edited));
});

Deno.test("a scan marks only the notes whose human text moved", async () => {
  await withVault({
    "mine.md": "I wrote this",
    "machine.md": "<!-- swamp:diary:begin -->\n42km\n<!-- swamp:diary:end -->",
  }, async (root) => {
    const first = await scanVault(root);
    const hashes: Record<string, number> = {};
    for (const note of first.notes) hashes[note.relPath] = humanHash(note);

    await Deno.writeTextFile(
      `${root}/machine.md`,
      "<!-- swamp:diary:begin -->\n43km, an hour later\n<!-- swamp:diary:end -->",
    );
    await Deno.writeTextFile(`${root}/mine.md`, "I wrote this and more");

    const second = await scanVault(root, { previousHashes: hashes });
    const changed = second.notes.filter((note) => note.humanChanged).map((n) =>
      n.relPath
    );
    assertEquals(changed, ["mine.md"]);
    // The machine-owned note still counts as machine-only after its rewrite.
    assertEquals(
      CHECKS["note.machineOnly"](second, deed({ check: "note.machineOnly" }))
        .count,
      1,
    );
  });
});

Deno.test("a template remnant outside a managed region is not authorship", () => {
  // What the diary actually leaves: a short constant line beside its block.
  const daily = [
    "<!-- swamp:diary:begin -->",
    "Brisbane: 28°C",
    "## Health",
    "- Sleep: 7h",
    "<!-- swamp:diary:end -->",
    "# [[2027-01-01]]",
  ].join("\n");
  const note: Note = {
    relPath: "daily/2027-01-01.md",
    frontmatter: {},
    body: daily,
    text: daily,
    mtimeMs: 0,
    size: daily.length,
  };
  // "# [[2027-01-01]]" is 14 characters: below the trivial threshold.
  assertEquals(humanWords(note), 0);
  assert(isMachineOnly(note));

  // A real sentence beside the block does count.
  const withProse: Note = {
    ...note,
    body: `${daily}\nI actually wrote this sentence about the ride.`,
    text: `${daily}\nI actually wrote this sentence about the ride.`,
  };
  assert(humanWords(withProse) > 5);
  assertFalse(isMachineOnly(withProse));
});
