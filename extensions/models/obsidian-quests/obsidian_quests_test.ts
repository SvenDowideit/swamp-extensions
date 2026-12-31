/**
 * Unit tests for the Obsidian quests extension: catalogue parsing, scoring,
 * rendering, the managed-section merge, and the three methods through a fake
 * method context. A temporary fixture vault supplies the notes; no swamp runtime
 * and no real vault are involved.
 *
 * @module
 */

import {
  assert,
  assertEquals,
  assertFalse,
  assertRejects,
  assertStringIncludes,
  assertThrows,
} from "jsr:@std/assert@1";
import { join } from "jsr:@std/path@1.1.6";

import {
  BEGIN_MARKER,
  END_MARKER,
  evaluate,
  extension,
  mergeManagedSection,
  renderLog,
  stripManagedSection,
  type SurveyResult,
} from "./obsidian_quests.ts";
import {
  CATALOGUE,
  DEEDS,
  parseDeedCatalogue,
  totalXp,
} from "./obsidian_quests_deeds.ts";
import type { Note, VaultScan } from "./obsidian_quests_shared.ts";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function note(
  relPath: string,
  body = "",
  frontmatter: Record<string, unknown> = {},
  mtimeMs = Date.now(),
): Note {
  return { relPath, frontmatter, body, text: body, mtimeMs, size: body.length };
}

function scan(notes: Note[], files: string[] = []): VaultScan {
  return {
    root: "/vault",
    files: [...notes.map((n) => n.relPath), ...files],
    notes,
    skipped: 0,
    truncated: false,
    now: Date.now(),
  };
}

const NOW = "2026-01-01T00:00:00.000Z";

/** Score a scan against the built-in catalogue. */
function survey(notes: Note[], files: string[] = []): SurveyResult {
  return evaluate({
    scan: scan(notes, files),
    catalogue: CATALOGUE,
    vaultRootSource: "argument",
    generatedAt: NOW,
  });
}

/** Look up a method by name from the exported extension. */
function method(name: "survey" | "catalogue" | "log" | "clean") {
  const methods = extension.methods as unknown as Array<
    Record<
      string,
      {
        execute: (
          args: Record<string, unknown>,
          ctx: unknown,
        ) => Promise<unknown>;
      } | undefined
    >
  >;
  for (const entry of methods) {
    const found = entry[name];
    if (found) return found.execute;
  }
  throw new Error(`method ${name} not exported`);
}

type Write = { spec: string; name: string; data: Record<string, unknown> };

/** A fake method context that records writes and can simulate the vault model. */
function fakeContext(options: {
  vaultRoot?: string;
  notes?: Map<string, string>;
  writes?: Write[];
  runModelMissing?: boolean;
  readFailsWith?: string;
}) {
  const writes = options.writes ?? [];
  const notes = options.notes ?? new Map<string, string>();
  const calls: Array<{ method: string; arguments?: Record<string, unknown> }> =
    [];
  const context = {
    globalArgs: { vaultRoot: options.vaultRoot },
    logger: { info: () => {}, warning: () => {} },
    writeResource: (spec: string, name: string, data: unknown) => {
      writes.push({ spec, name, data: data as Record<string, unknown> });
      return Promise.resolve({ name });
    },
    readResource: () =>
      Promise.resolve({ content: lastRead } as Record<string, unknown>),
    runModel: options.runModelMissing ? undefined : (request: {
      definition: string;
      method: string;
      arguments?: Record<string, unknown>;
    }) => {
      calls.push({ method: request.method, arguments: request.arguments });
      const file = String(
        request.arguments?.file ?? request.arguments?.name ?? "",
      );
      if (request.method === "read") {
        if (options.readFailsWith) {
          return Promise.resolve({
            ok: false as const,
            error: { message: options.readFailsWith },
          });
        }
        if (!notes.has(file)) {
          return Promise.resolve({
            ok: false as const,
            error: { message: `note not found: ${file}` },
          });
        }
        lastRead = notes.get(file) ?? "";
        return Promise.resolve({
          ok: true as const,
          resources: [{ name: "note" }],
        });
      }
      if (request.method === "create") {
        notes.set(file, String(request.arguments?.content ?? ""));
        return Promise.resolve({
          ok: true as const,
          resources: [{ name: "note" }],
        });
      }
      return Promise.resolve({
        ok: true as const,
        resources: [{ name: "fileInfo" }],
      });
    },
  };
  return { context, writes, notes, calls };
}

/** Content the fake `read` hands back to `readResource`. */
let lastRead = "";

/** Create a temp vault from a path→content map. */
async function withVault(
  files: Record<string, string>,
  body: (root: string) => Promise<void>,
): Promise<void> {
  const root = await Deno.makeTempDir({ prefix: "obsidian-quests-test-" });
  try {
    for (const [path, content] of Object.entries(files)) {
      const abs = join(root, path);
      await Deno.mkdir(abs.slice(0, abs.lastIndexOf("/")), { recursive: true });
      await Deno.writeTextFile(abs, content);
    }
    await body(root);
  } finally {
    await Deno.remove(root, { recursive: true });
  }
}

// ---------------------------------------------------------------------------
// Catalogue
// ---------------------------------------------------------------------------

Deno.test("the built-in catalogue is well formed", () => {
  const ids = new Set<string>();
  for (const deed of DEEDS) {
    assert(deed.id, "deed without id");
    assert(!ids.has(deed.id), `duplicate deed id ${deed.id}`);
    ids.add(deed.id);
    assert(deed.tier >= 1, `${deed.id}: tier`);
    assert(deed.xp > 0, `${deed.id}: xp`);
    assert(deed.title, `${deed.id}: title`);
    assert(deed.hint, `${deed.id}: hint`);
    assert(deed.teaches.length > 0, `${deed.id}: teaches`);
    assert(deed.threshold && deed.threshold > 0, `${deed.id}: threshold`);
  }
  assert(totalXp(DEEDS) > 0);
});

Deno.test("parseDeedCatalogue reads a flat YAML catalogue", () => {
  const parsed = parseDeedCatalogue(
    [
      "# my deeds",
      "- id: mine",
      "  tier: 2",
      "  xp: 50",
      "  title: My deed",
      "  teaches: [a, b]",
      "  hint: do the thing",
      "  check: frontmatter.key",
      "  key: type",
      "  threshold: 4",
    ].join("\n"),
    "deeds.yaml",
  );
  assertEquals(parsed.deeds.length, 1);
  const deed = parsed.deeds[0];
  assertEquals(deed.id, "mine");
  assertEquals(deed.tier, 2);
  assertEquals(deed.xp, 50);
  assertEquals(deed.teaches, ["a", "b"]);
  assertEquals(deed.key, "type");
  assertEquals(deed.threshold, 4);
  assertEquals(parsed.source, "file");
  assertEquals(parsed.paths.map((path) => path.tier), [2]);
});

Deno.test("parseDeedCatalogue rejects a deed with no check", () => {
  assertThrows(
    () => parseDeedCatalogue("- id: broken\n  title: Broken\n"),
    Error,
    'missing "check"',
  );
});

Deno.test("parseDeedCatalogue rejects an empty file", () => {
  assertThrows(
    () => parseDeedCatalogue("# nothing here\n"),
    Error,
    "contains no deeds",
  );
});

Deno.test("the shipped deeds.example.yaml matches the built-in catalogue", async () => {
  const url = new URL("./deeds.example.yaml", import.meta.url);
  const parsed = parseDeedCatalogue(
    await Deno.readTextFile(url),
    "deeds.example.yaml",
  );
  assertEquals(
    parsed.deeds.map((deed) => deed.id).sort(),
    DEEDS.map((deed) => deed.id).sort(),
  );
  for (const expected of DEEDS) {
    const actual = parsed.deeds.find((deed) => deed.id === expected.id)!;
    assertEquals(actual.tier, expected.tier, `${expected.id}: tier`);
    assertEquals(actual.xp, expected.xp, `${expected.id}: xp`);
    assertEquals(actual.check, expected.check, `${expected.id}: check`);
    assertEquals(actual.title, expected.title, `${expected.id}: title`);
    assertEquals(
      actual.threshold ?? 1,
      expected.threshold ?? 1,
      `${expected.id}: threshold`,
    );
    assertEquals(
      actual.comparator ?? ">=",
      expected.comparator ?? ">=",
      `${expected.id}: comparator`,
    );
    assertEquals(
      actual.pattern ?? "",
      expected.pattern ?? "",
      `${expected.id}: pattern`,
    );
    assertEquals(actual.key ?? "", expected.key ?? "", `${expected.id}: key`);
    assertEquals(actual.days, expected.days, `${expected.id}: days`);
    assertEquals(actual.percent, expected.percent, `${expected.id}: percent`);
    assertEquals(actual.teaches, expected.teaches, `${expected.id}: teaches`);
    // Hints shipped in the example are the ones a person edits; they drifted
    // before because nothing compared them.
    assertEquals(actual.hint, expected.hint, `${expected.id}: hint`);
  }
});

// ---------------------------------------------------------------------------
// Scoring
// ---------------------------------------------------------------------------

Deno.test("an empty vault earns nothing", () => {
  const result = survey([]);
  assertEquals(result.totals.tier, 1);
  // A percentage deed cannot be earned by having no notes: there is no evidence
  // either way, so nothing scores.
  assertEquals(result.totals.deedsDone, 0);
  assertEquals(result.totals.xp, 0);
  assertEquals(result.totals.deedsTotal, DEEDS.length);
  assertEquals(result.paths.length, 5);
  const orphans = result.paths
    .flatMap((path) => path.deeds)
    .find((deed) => deed.id === "hygiene-orphans");
  assertFalse(orphans?.done);
});

Deno.test("scoring counts real notes and reports evidence", () => {
  const notes = [
    note("Shed.md", "The shed holds things."),
    note("a.md", "", { type: "item", aliases: ["aa"] }),
    note("b.md", "", { type: "item" }),
    note("c.md", "![[Shed]]"),
    note("d.md", "![[Shed]]"),
  ];
  const result = survey(notes);
  const typeDeed = result.paths
    .flatMap((path) => path.deeds)
    .find((deed) => deed.id === "properties-type")!;
  assertEquals(typeDeed.count, 2);
  assertEquals(typeDeed.done, false);
  assertEquals(typeDeed.evidence, ["a.md", "b.md"]);
  assertEquals(typeDeed.progress, 0.2);
  assertEquals(
    result.totals.xp,
    result.paths.flatMap((path) => path.deeds)
      .filter((deed) => deed.done)
      .reduce((sum, deed) => sum + deed.xp, 0),
  );
});

Deno.test("a done path unlocks the next tier", () => {
  // Satisfy every tier-1 deed: type, aliases, nested tags.
  const notes = Array.from(
    { length: 10 },
    (_, i) =>
      note(`n${i}.md`, "#food/recipe", {
        type: "item",
        aliases: [`alias-${i}`],
      }),
  );
  const result = survey(notes, ["templates/daily.md"]);
  const tier1 = result.paths.find((path) => path.tier === 1)!;
  assertEquals(tier1.deedsDone, 3);
  assertEquals(tier1.xp, 400);
  assertEquals(result.totals.tier, 2);
  assert(result.totals.nextTier === 3);
  // Reaching path 3 needs paths 1 and 2: 400 + 500 XP.
  assertEquals(result.totals.nextTierAt, 900);
});

/** A chain of notes where each links the next, so exactly the first is an orphan. */
function chain(count: number): Note[] {
  return Array.from(
    { length: count },
    (_, i) => note(`n${i}.md`, i + 1 < count ? `[[n${i + 1}]]` : ""),
  );
}

Deno.test("a percentage deed is compared exactly, not rounded down", () => {
  // 11 orphans in 100 notes is 11%: over a `<= 10` bound by one percent, and it
  // must not round down into a pass.
  const notes = chain(100);
  for (let i = 90; i < 100; i++) notes[i] = note(`loose-${i}.md`, "");
  notes[0] = note("n0.md", "");
  const result = survey(notes);
  const orphanDeed = result.paths.flatMap((p) => p.deeds).find((d) =>
    d.id === "hygiene-orphans"
  )!;
  assert(orphanDeed.count > 10, `count was ${orphanDeed.count}`);
  assertFalse(orphanDeed.done);
});

Deno.test("the orphan deed is a percentage, not a count", () => {
  // One orphan in twenty notes is 5%, inside the 10% bound.
  const small = survey(chain(20));
  const ok = small.paths.flatMap((p) => p.deeds).find((d) =>
    d.id === "hygiene-orphans"
  )!;
  assertEquals(ok.count, 5);
  assertEquals(ok.threshold, 10);
  assert(ok.done);

  // The same one orphan in two notes is 50%: over the bound, and not done.
  const tiny = survey(chain(2));
  const bad = tiny.paths.flatMap((p) => p.deeds).find((d) =>
    d.id === "hygiene-orphans"
  )!;
  assertEquals(bad.count, 50);
  assertFalse(bad.done);
  assertEquals(bad.progress, 0.2);
});

Deno.test("the daily-note deed is not fooled by dated filenames", () => {
  const blog = survey([
    note("blog/2008-02-12-twiki-420-released.md", ""),
    note("blog/2008-02-13-examining-perl-dtrace.md", ""),
  ]);
  const deed = blog.paths.flatMap((p) => p.deeds).find((d) =>
    d.id === "rhythm-daily-note"
  )!;
  assertEquals(deed.count, 0);
  assertFalse(deed.done);

  const real = survey([
    note("daily/2025-01-02.md", ""),
    note("2025-01-03.md", ""),
  ]);
  const done = real.paths.flatMap((p) => p.deeds).find((d) =>
    d.id === "rhythm-daily-note"
  )!;
  assertEquals(done.count, 2);
});

Deno.test("a file-only deed needs a real file, not a note", () => {
  const withoutCanvas = survey([note("a.md", "")]);
  const withCanvas = survey([note("a.md", "")], ["boards/map.canvas"]);
  const id = "refs-canvas";
  const before = withoutCanvas.paths.flatMap((p) => p.deeds).find((d) =>
    d.id === id
  )!;
  const after = withCanvas.paths.flatMap((p) => p.deeds).find((d) =>
    d.id === id
  )!;
  assertEquals(before.done, false);
  assertEquals(after.done, true);
});

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

Deno.test("renderLog produces a readable checklist", () => {
  const notes = chain(20);
  notes[0] = note("n0.md", "[[n1]]", { type: "item" });
  const result = survey(notes);
  const rendered = renderLog(result);
  assertStringIncludes(rendered, "XP");
  assertStringIncludes(rendered, "### Properties");
  assertStringIncludes(rendered, "- [x] **"); // the orphan deed is done
  assertStringIncludes(rendered, "- [ ] **Give ten notes a type**");
  // An in-progress deed explains itself.
  assertStringIncludes(rendered, "Evidence:");
  // The renderer returns the body; the markers are added by the merge.
  assert(!rendered.includes(BEGIN_MARKER));
});

Deno.test("a capped evidence list says it was capped", () => {
  // 30 unlinked notes: the deed's evidence ships 25 and must report the other 5.
  const notes = Array.from({ length: 30 }, (_, i) => note(`loose-${i}.md`, ""));
  const result = survey(notes);
  const orphans = result.paths.flatMap((p) => p.deeds).find((d) =>
    d.id === "hygiene-orphans"
  )!;
  assertEquals(orphans.evidence.length, 25);
  assertEquals(orphans.evidenceTotal, 30);
  assertEquals(orphans.evidenceTruncated, true);
});

Deno.test("renderLog is byte-identical for two runs on the same day", () => {
  // This is what makes `log` idempotent: only the date is rendered, so a second
  // run rewrites the same bytes and the vault does not churn.
  const morning = evaluate({
    scan: scan([note("a.md", "", { type: "item" })]),
    catalogue: CATALOGUE,
    vaultRootSource: "argument",
    generatedAt: "2026-03-04T06:00:00.000Z",
  });
  const evening = evaluate({
    scan: scan([note("a.md", "", { type: "item" })]),
    catalogue: CATALOGUE,
    vaultRootSource: "argument",
    generatedAt: "2026-03-04T23:59:59.000Z",
  });
  assertEquals(renderLog(morning), renderLog(evening));
  assertStringIncludes(renderLog(morning), "on 2026-03-04");
});

Deno.test("mergeManagedSection replaces only the managed region", () => {
  const first = mergeManagedSection("", "one");
  assertStringIncludes(first, BEGIN_MARKER);
  assertStringIncludes(first, "one");

  const withProse = `My own words.\n\n${first}\nMore of my words.\n`;
  const second = mergeManagedSection(withProse, "two");
  assertStringIncludes(second, "My own words.");
  assertStringIncludes(second, "More of my words.");
  assertStringIncludes(second, "two");
  assert(!second.includes("one"));
  // Exactly one managed block survives.
  assertEquals(second.split(BEGIN_MARKER).length - 1, 1);
});

Deno.test("mergeManagedSection appends when a note has no markers", () => {
  const merged = mergeManagedSection("Hand written prose.\n", "managed body");
  assertStringIncludes(merged, "Hand written prose.");
  assertStringIncludes(merged, BEGIN_MARKER);
  assertStringIncludes(merged, END_MARKER);
  assertEquals(merged.split(BEGIN_MARKER).length - 1, 1);
});

// ---------------------------------------------------------------------------
// Methods
// ---------------------------------------------------------------------------

Deno.test("survey writes a quests resource against a real vault", async () => {
  await withVault({
    "a.md": "---\ntype: item\n---\nbody",
    "b.md": "![[a]]",
  }, async (root) => {
    const { context, writes } = fakeContext({ vaultRoot: root });
    await method("survey")({}, context);
    assertEquals(writes.length, 1);
    assertEquals(writes[0].spec, "quests");
    assertEquals(writes[0].name, "survey");
    assertEquals(writes[0].data.noteCount, 2);
    assertEquals(writes[0].data.vaultRoot, root);
  });
});

Deno.test("survey honours a deedsPath override", async () => {
  await withVault({ "a.md": "---\ntype: item\n---\n" }, async (root) => {
    const deedsPath = join(root, "deeds.yaml");
    await Deno.writeTextFile(
      deedsPath,
      [
        "- id: only",
        "  tier: 1",
        "  xp: 10",
        "  title: One note with a type",
        "  teaches: [properties]",
        "  hint: add a type",
        "  check: frontmatter.key",
        "  key: type",
        "  threshold: 1",
      ].join("\n"),
    );
    const { context, writes } = fakeContext({ vaultRoot: root });
    await method("survey")({ deedsPath }, context);
    const data = writes[0].data as SurveyResult;
    assertEquals(data.catalogueSource, "file");
    assertEquals(data.totals.deedsTotal, 1);
    assertEquals(data.totals.deedsDone, 1);
    assertEquals(data.totals.xp, 10);
  });
});

Deno.test("survey fails clearly when it cannot find a vault", async () => {
  const home = await Deno.makeTempDir({ prefix: "obsidian-quests-home-" });
  const original = Deno.env.get("HOME");
  try {
    Deno.env.set("HOME", home);
    Deno.env.set("XDG_CONFIG_HOME", home);
    const { context } = fakeContext({});
    await assertRejects(
      async () => await method("survey")({}, context),
      Error,
      "No Obsidian vault found",
    );
  } finally {
    if (original === undefined) Deno.env.delete("HOME");
    else Deno.env.set("HOME", original);
    await Deno.remove(home, { recursive: true });
  }
});

Deno.test("catalogue lists deeds without touching a vault", async () => {
  const { context, writes } = fakeContext({});
  await method("catalogue")({}, context);
  assertEquals(writes[0].spec, "deeds");
  const data = writes[0].data as { deeds: unknown[]; xpAvailable: number };
  assertEquals(data.deeds.length, DEEDS.length);
  assertEquals(data.xpAvailable, totalXp(DEEDS));
});

Deno.test("log creates the note, then merges into it", async () => {
  await withVault({ "a.md": "---\ntype: item\n---\n" }, async (root) => {
    const notes = new Map<string, string>();
    const first = fakeContext({ vaultRoot: root, notes });
    await method("log")({}, first.context);
    const created = notes.get("Quest log.md")!;
    assertStringIncludes(created, BEGIN_MARKER);
    assertStringIncludes(created, "Give ten notes a type");
    assert(first.writes.some((write) => write.spec === "log"));

    // A person adds prose outside the managed markers.
    notes.set(
      "Quest log.md",
      `Hand written intro.\n\n${created}\nFooter prose.\n`,
    );
    const second = fakeContext({ vaultRoot: root, notes });
    await method("log")({}, second.context);
    const merged = notes.get("Quest log.md")!;
    assertStringIncludes(merged, "Hand written intro.");
    assertStringIncludes(merged, "Footer prose.");
    assertEquals(merged.split(BEGIN_MARKER).length - 1, 1);
    const log = second.writes.find((write) => write.spec === "log")!;
    // Same day, same score: the block is byte-identical, so nothing changed.
    assertEquals(log.data.changed, false);
    assertEquals(log.data.dryRun, false);
    assertEquals(String(log.data.reason), "merged into existing note");
  });
});

Deno.test("log does not count its own note in the score", async () => {
  // The log note is a rendered report. If it were surveyed, publishing it would
  // move the numbers every run.
  await withVault({
    "a.md": "---\ntype: item\n---\n",
    "Quest log.md": "stale report\n",
  }, async (root) => {
    const { context, writes } = fakeContext({ vaultRoot: root });
    await method("log")({}, context);
    const quests = writes.find((write) => write.spec === "quests")!;
    assertEquals((quests.data as SurveyResult).noteCount, 1);
  });
});

Deno.test("log refuses to overwrite when a read fails for a real reason", async () => {
  await withVault({ "a.md": "x" }, async (root) => {
    const { context, notes } = fakeContext({
      vaultRoot: root,
      readFailsWith: "permission denied",
    });
    await assertRejects(
      async () => await method("log")({}, context),
      Error,
      "vault read failed",
    );
    assertEquals(notes.size, 0);
  });
});

Deno.test("the published log never scores itself, in any method", () => {
  // The headline invariant: a note carrying the marker is a report, so `survey`
  // and `log` must agree. Before this, only `log` excluded it and the app's
  // Re-survey disagreed with the published note.
  const report = note(
    "Quest log.md",
    `${BEGIN_MARKER}\n![[a]] [[a#^summary]] #food/recipe some ^summary\n${END_MARKER}`,
    { type: "item" },
  );
  const plain = note("a.md", "", { type: "item" });
  const withReport = evaluate({
    scan: scan([plain, report]),
    catalogue: CATALOGUE,
    vaultRootSource: "argument",
    generatedAt: NOW,
  });
  const withoutReport = evaluate({
    scan: scan([plain]),
    catalogue: CATALOGUE,
    vaultRootSource: "argument",
    generatedAt: NOW,
  });
  assertEquals(withReport.noteCount, 1);
  assertEquals(withReport.excludedReports, 1);
  assertEquals(withReport.totals.xp, withoutReport.totals.xp);
  assertEquals(
    withReport.paths.flatMap((p) => p.deeds).map((d) => d.count),
    withoutReport.paths.flatMap((p) => p.deeds).map((d) => d.count),
  );
});

Deno.test("log refuses a target that is not a Markdown note", async () => {
  await withVault({ "a.md": "x" }, async (root) => {
    const { context, notes } = fakeContext({ vaultRoot: root });
    await assertRejects(
      async () => await method("log")({ file: "workspace.json" }, context),
      Error,
      "must be a Markdown note",
    );
    assertEquals(notes.size, 0);
  });
});

Deno.test("log refuses to write when the read returns no note resource", async () => {
  await withVault({ "a.md": "x" }, async (root) => {
    const { context, notes } = fakeContext({ vaultRoot: root });
    // A read that reports success but no resource is not proof of an absent note.
    (context as unknown as { runModel: unknown }).runModel = (request: {
      method: string;
    }) =>
      Promise.resolve(
        request.method === "read"
          ? { ok: true as const, resources: [] }
          : { ok: true as const, resources: [{ name: "note" }] },
      );
    await assertRejects(
      async () => await method("log")({}, context),
      Error,
      "no note resource",
    );
    assertEquals(notes.size, 0);
  });
});

Deno.test("a lost end marker is replaced, not appended to forever", () => {
  const truncated = `Prose.\n\n${BEGIN_MARKER}\nhalf a block\n`;
  const once = mergeManagedSection(truncated, "fresh body");
  const twice = mergeManagedSection(once, "fresh body");
  assertEquals(once, twice, "a missing end marker must not grow the note");
  assertEquals(once.split(BEGIN_MARKER).length - 1, 1);
  assert(!once.includes("half a block"));
});

Deno.test("clean removes the managed block and keeps the prose", () => {
  const note_ =
    `My words.\n\n${BEGIN_MARKER}\nmanaged\n${END_MARKER}\n\nMore words.\n`;
  const cleaned = stripManagedSection(note_);
  assertStringIncludes(cleaned, "My words.");
  assertStringIncludes(cleaned, "More words.");
  assert(!cleaned.includes(BEGIN_MARKER));
  // Nothing to do is reported as nothing, not as a removal.
  assertEquals(stripManagedSection("just prose\n"), "just prose\n");
});

Deno.test("clean does not write on a dry run", async () => {
  await withVault({ "a.md": "x" }, async (root) => {
    const notes = new Map<string, string>([
      ["Quest log.md", `Prose.\n${BEGIN_MARKER}\nx\n${END_MARKER}\n`],
    ]);
    const { context } = fakeContext({ vaultRoot: root, notes });
    await method("clean")({ dryRun: true }, context);
    assertStringIncludes(notes.get("Quest log.md")!, BEGIN_MARKER);
    await method("clean")({}, context);
    assert(!notes.get("Quest log.md")!.includes(BEGIN_MARKER));
    assertStringIncludes(notes.get("Quest log.md")!, "Prose.");
  });
});

Deno.test("log requires a runModel context", async () => {
  await withVault({ "a.md": "x" }, async (root) => {
    const { context } = fakeContext({ vaultRoot: root, runModelMissing: true });
    await assertRejects(
      async () => await method("log")({}, context),
      Error,
      "runModel is unavailable",
    );
  });
});

Deno.test("the extension attaches to the vault type with three resources", () => {
  assertEquals(extension.type, "@magistr/obsidian/vault");
  assertEquals(Object.keys(extension.resources).sort(), [
    "deeds",
    "log",
    "quests",
  ]);
  assertEquals(extension.methods.length, 4);
});
