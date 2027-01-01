/**
 * Obsidian quests — an extension of `@magistr/obsidian/vault`.
 *
 * Surveys a vault, scores a catalogue of deeds against what the notes actually
 * contain, and writes the result as swamp data. A bundled app renders it; a
 * bundled workflow writes it back into the vault as a quest log note.
 *
 * The design rule: **the vault is the state.** No progress file, no checkboxes,
 * no self-reporting. A deed is done when the notes say it is, so the score
 * cannot drift from reality.
 *
 * Reading: this extension walks the vault itself, in one pass, read-only. The
 * vault model's `digest` is a keyword-signal digest and cannot answer "does this
 * note carry a `type:` property"; composing `list` + `read` through
 * `context.runModel` would cost one round trip and one data record per note.
 * Writing is different: every write goes through the vault model's `create`, so
 * the vault stays the single writer of note files.
 *
 * Methods:
 *   - `survey`     score the catalogue against the vault, write a `quests` resource
 *   - `catalogue`  return the deeds without touching the vault
 *   - `log`        survey, render, and publish a quest log note into the vault
 *
 * @module
 */

// meta-factory-ignore config-lifecycle: this extension owns no configuration.
// Every option is a per-call argument, and the only persisted config
// (`vaultRoot`, `vault`, `backend`) belongs to the `@magistr/obsidian/vault`
// model it attaches to.
import { z } from "npm:zod@4";

import {
  activityFromDelta,
  CHECK_IDS,
  CHECKS,
  COMPARATORS,
  computeStats,
  type Deed,
  DEFAULT_EXCLUDE_DIRS,
  DEFAULT_EXCLUDE_GLOBS,
  diffStats,
  discoverVaultRoot,
  humanHash,
  progress,
  satisfies,
  scanVault,
  type VaultRootSource,
  type VaultScan,
  type VaultStats,
} from "./obsidian_quests_shared.ts";
import {
  CATALOGUE,
  type Catalogue,
  parseDeedCatalogue,
  xpByTier,
} from "./obsidian_quests_deeds.ts";

/** Marker that opens the machine-managed region of the quest log note. */
export const BEGIN_MARKER = "<!-- swamp:quests:begin -->";

/** Marker that closes the machine-managed region of the quest log note. */
export const END_MARKER = "<!-- swamp:quests:end -->";

/** Default note the log is published into, relative to the vault root. */
export const DEFAULT_LOG_FILE = "Quest log.md";

/** Default name of the vault model `log` writes through. */
export const DEFAULT_VAULT_MODEL = "obsidian-vault";

/** Arguments shared by every method that reads the vault. */
const VaultArgsSchema = z.object({
  vaultRoot: z.string().optional().describe(
    "Absolute path to the vault. Overrides the model's `vaultRoot`; when " +
      "neither is set Obsidian's own registry is consulted.",
  ),
  vaultName: z.string().optional().describe(
    "Registered vault to use, by folder name. Only consulted when no path is given.",
  ),
  excludeDirs: z.array(z.string()).optional().describe(
    `Directory names never walked (default: ${
      DEFAULT_EXCLUDE_DIRS.join(", ")
    })`,
  ),
  excludeGlobs: z.array(z.string()).optional().describe(
    `Vault-relative globs never walked (default: ${
      DEFAULT_EXCLUDE_GLOBS.join(", ")
    })`,
  ),
  includeGlobs: z.array(z.string()).optional().describe(
    "When set, only paths matching one of these globs are scanned",
  ),
  maxNotes: z.number().int().positive().optional().describe(
    "Cap on notes parsed (default 20000)",
  ),
  maxFileBytes: z.number().int().positive().optional().describe(
    "Files larger than this are skipped (default 2000000)",
  ),
});

/** Arguments for `survey`. */
const SurveyArgsSchema = VaultArgsSchema.extend({
  deedsPath: z.string().optional().describe(
    "Path to a deeds.yaml catalogue that replaces the built-in one",
  ),
});

/** Arguments for `catalogue`. */
const CatalogueArgsSchema = z.object({
  deedsPath: z.string().optional().describe(
    "Path to a deeds.yaml catalogue that replaces the built-in one",
  ),
});

/** Arguments for `log`. */
const LogArgsSchema = SurveyArgsSchema.extend({
  vaultModel: z.string().optional().describe(
    `Name of the vault model to write through (default ${DEFAULT_VAULT_MODEL})`,
  ),
  file: z.string().optional().describe(
    `Note to publish into, relative to the vault root (default "${DEFAULT_LOG_FILE}")`,
  ),
  allowDotObsidian: z.boolean().optional().describe(
    "Allow writing inside .obsidian (needed only for a note path under it)",
  ),
  dryRun: z.boolean().optional().describe(
    "Render and report what would change without writing to the vault",
  ),
});

/** Arguments for `clean`. */
const CleanArgsSchema = z.object({
  vaultModel: z.string().optional().describe(
    `Name of the vault model to write through (default ${DEFAULT_VAULT_MODEL})`,
  ),
  file: z.string().optional().describe(
    `Note the log was published into (default "${DEFAULT_LOG_FILE}")`,
  ),
  allowDotObsidian: z.boolean().optional(),
  dryRun: z.boolean().optional().describe(
    "Report what would be removed without writing",
  ),
});

/** Context every method receives. */
type MethodContext = {
  globalArgs: {
    vault?: string;
    vaultRoot?: string;
    [key: string]: unknown;
  };
  logger?: {
    info: (message: string, properties?: Record<string, unknown>) => void;
    warning?: (message: string, properties?: Record<string, unknown>) => void;
  };
  writeResource: (
    spec: string,
    name: string,
    data: unknown,
  ) => Promise<{ name: string }>;
  runModel?: (options: {
    definition: string;
    method: string;
    arguments?: Record<string, unknown>;
  }) => Promise<
    | { ok: true; resources: Array<{ name: string }> }
    | { ok: false; error: { message: string } }
  >;
  readResource?: (
    instanceName: string,
    version?: number,
  ) => Promise<Record<string, unknown> | null>;
};

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

const DeedResultSchema = z.object({
  id: z.string(),
  tier: z.number(),
  title: z.string(),
  teaches: z.array(z.string()),
  knowledge: z.string(),
  docs: z.string(),
  hint: z.string(),
  check: z.enum(CHECK_IDS),
  done: z.boolean(),
  count: z.number(),
  threshold: z.number(),
  comparator: z.enum(COMPARATORS),
  percent: z.boolean(),
  progress: z.number(),
  xp: z.number(),
  evidence: z.array(z.string()),
  evidenceTotal: z.number(),
  evidenceTruncated: z.boolean(),
});

const PathResultSchema = z.object({
  tier: z.number(),
  title: z.string(),
  description: z.string(),
  knowledge: z.string(),
  docs: z.string(),
  xp: z.number(),
  xpAvailable: z.number(),
  deedsDone: z.number(),
  deedsTotal: z.number(),
  deeds: z.array(DeedResultSchema),
});

const SurveySchema = z.object({
  generatedAt: z.string(),
  vaultRoot: z.string(),
  vaultRootSource: z.enum([
    "argument",
    "registry-open",
    "registry-name",
    "registry-only",
  ]),
  catalogueSource: z.string(),
  deedsPath: z.string().optional(),
  noteCount: z.number(),
  fileCount: z.number(),
  skipped: z.number(),
  /** A cap cut the scan short; the score describes part of the vault. */
  truncated: z.boolean(),
  /** Generated report notes left out of the score (carry the managed marker). */
  excludedReports: z.number(),
  totals: z.object({
    xp: z.number(),
    xpAvailable: z.number(),
    tier: z.number(),
    tierTitle: z.string(),
    tierCount: z.number(),
    nextTier: z.number().nullable(),
    nextTierAt: z.number().nullable(),
    deedsDone: z.number(),
    deedsTotal: z.number(),
  }),
  /**
   * The second, separate score: points that accumulate from vault events
   * (notes, words, links, tags, headings, checkboxes, new property keys) rather
   * than from deeds. It never goes down.
   */
  activity: z.object({
    points: z.number(),
    earnedThisRun: z.number(),
    cumulative: z.boolean(),
    lastSurveyAt: z.string().nullable(),
    breakdown: z.array(z.object({
      reason: z.string(),
      count: z.number(),
      points: z.number(),
    })),
    /**
     * Writing, separated from automation: notes whose human text moved since the
     * previous survey, how many words that was, and how many notes were touched
     * by a machine alone.
     */
    written: z.object({
      notes: z.number(),
      words: z.number(),
    }),
    machineOnlyNotes: z.number(),
    counters: z.object({
      notes: z.number(),
      words: z.number(),
      links: z.number(),
      tags: z.number(),
      headings: z.number(),
      checkboxes: z.number(),
      properties: z.number(),
    }),
  }),
  /** Three things to do next, chosen by cost and novelty. */
  suggestions: z.array(z.object({
    id: z.string(),
    title: z.string(),
    kind: z.enum(["quick", "new", "related", "finish"]),
    cost: z.enum(["quick", "file", "habit"]),
    reason: z.string(),
    xp: z.number(),
    hint: z.string(),
    docs: z.string(),
    tier: z.number(),
    pathTitle: z.string(),
  })),
  paths: z.array(PathResultSchema),
});

/** The ledger carried between runs, so activity points accumulate. */
const ProgressSchema = z.object({
  /** Bumped when the ledger's shape changes, so an old one is a baseline. */
  schemaVersion: z.number(),
  /** The vault these points were earned in; a different one starts again. */
  vaultRoot: z.string(),
  updatedAt: z.string(),
  activityPoints: z.number(),
  lastSurveyAt: z.string().nullable(),
  counters: z.object({
    notes: z.number(),
    words: z.number(),
    links: z.number(),
    tags: z.number(),
    headings: z.number(),
    checkboxes: z.number(),
    properties: z.number(),
  }),
  earnedThisRun: z.number(),
  breakdown: z.array(z.object({
    reason: z.string(),
    count: z.number(),
    points: z.number(),
  })),
  /**
   * Human-text fingerprints, so the next survey can say which notes a person
   * actually edited rather than which files were saved.
   */
  humanHashes: z.record(z.string(), z.number()),
});

const CatalogueSchema = z.object({
  source: z.enum(["builtin", "file"]),
  deedsPath: z.string().optional(),
  xpAvailable: z.number(),
  tierCount: z.number(),
  deeds: z.array(z.object({
    id: z.string(),
    tier: z.number(),
    xp: z.number(),
    title: z.string(),
    teaches: z.array(z.string()),
    knowledge: z.string(),
    docs: z.string(),
    hint: z.string(),
    check: z.enum(CHECK_IDS),
    threshold: z.number(),
    comparator: z.enum(COMPARATORS),
    percent: z.boolean(),
    min: z.number().optional(),
    extensions: z.string().optional(),
    file: z.string().optional(),
    path: z.string().optional(),
    // The parameters are the whole point of reviewing a catalogue: without
    // them a `body.regex` deed shows its name and hides its pattern.
    key: z.string().optional(),
    value: z.string().optional(),
    pattern: z.string().optional(),
    days: z.number().optional(),
  })),
});

const LogSchema = z.object({
  generatedAt: z.string(),
  file: z.string(),
  vaultModel: z.string(),
  /** False when `dryRun` was asked for: what would have been written. */
  changed: z.boolean(),
  dryRun: z.boolean(),
  reason: z.string(),
  xp: z.number(),
  tier: z.number(),
  deedsDone: z.number(),
});

/** Public shape of a survey, used by the app and by tests. */
export type SurveyResult = z.infer<typeof SurveySchema>;
/** Public shape of one scored deed. */
export type DeedResult = z.infer<typeof DeedResultSchema>;

// ---------------------------------------------------------------------------
// Scoring (pure)
// ---------------------------------------------------------------------------

/** Resolve the vault root from the model's globals and the method arguments. */
async function resolveRoot(
  args: { vaultRoot?: string; vaultName?: string },
  globalArgs: MethodContext["globalArgs"],
): Promise<{
  root: string;
  source: VaultRootSource;
  deedsPath?: string;
}> {
  const resolved = await discoverVaultRoot({
    vaultRoot: args.vaultRoot ?? globalArgs.vaultRoot,
    vaultName: args.vaultName ?? globalArgs.vault,
  });
  return { root: resolved.root, source: resolved.source };
}

/** Load the catalogue, from a file when one is named. */
export async function loadCatalogue(deedsPath?: string): Promise<Catalogue> {
  if (!deedsPath) return CATALOGUE;
  let src: string;
  try {
    src = await Deno.readTextFile(deedsPath);
  } catch (error) {
    throw new Error(
      `Cannot read deedsPath ${deedsPath}: ${
        error instanceof Error ? error.message : error
      }`,
    );
  }
  return parseDeedCatalogue(src, deedsPath);
}

/**
 * Score a catalogue against a scanned vault.
 *
 * Pure: no I/O, no clock beyond the timestamps it is handed. Exported so a test
 * can assert a whole survey without a filesystem.
 */
export function evaluate(input: {
  scan: VaultScan;
  catalogue: Catalogue;
  vaultRootSource: VaultRootSource;
  generatedAt: string;
  /** The ledger from the previous run, when one could be read. */
  previous?: {
    activityPoints: number;
    lastSurveyAt: string | null;
    counters: VaultStats;
  } | null;
}): SurveyResult {
  const { catalogue } = input;
  // A note carrying the managed marker is a generated report, not content. It
  // is excluded here rather than in `log` so `survey` and `log` always agree —
  // otherwise the app's Re-survey would disagree with the published note.
  const reportPaths = new Set(
    input.scan.notes
      .filter((note) => note.text.includes(BEGIN_MARKER))
      .map((note) => note.relPath),
  );
  const notes = input.scan.notes.filter((note) =>
    !reportPaths.has(note.relPath)
  );
  const files = input.scan.files.filter((file) => !reportPaths.has(file));
  const scan: VaultScan = {
    ...input.scan,
    notes,
    files,
    // Recomputed after the exclusion: a report's own links must not count
    // towards the vault's link total.
    stats: computeStats(notes, files),
  };
  const byTier = xpByTier(catalogue.deeds);

  // Evaluate every deed once. A broken deed throws, which is what we want — a
  // silent zero would corrupt the score without anyone noticing.
  const results: DeedResult[] = catalogue.deeds.map((deed) =>
    evaluateDeed(scan, deed)
  );

  const xp = results
    .filter((result) => result.done)
    .reduce((sum, result) => sum + result.xp, 0);
  const xpAvailable = catalogue.deeds.reduce((sum, deed) => sum + deed.xp, 0);

  const tiers = [...new Set(catalogue.deeds.map((deed) => deed.tier))]
    .sort((a, b) => a - b);

  // A tier is reached when every earlier tier's XP is met: 0 XP starts you on
  // path 1, and finishing path 1 puts you on path 2 rather than leaving you
  // one short of it.
  const tierAt = new Map<number, number>();
  let cumulative = 0;
  for (const tier of tiers) {
    tierAt.set(tier, cumulative);
    cumulative += byTier.get(tier) ?? 0;
  }

  let currentTier = tiers[0] ?? 1;
  for (const tier of tiers) {
    if (xp >= (tierAt.get(tier) ?? 0)) currentTier = tier;
  }
  const nextTier = tiers.find((tier) => tier > currentTier) ?? null;

  const paths = tiers.map((tier) => {
    const path = catalogue.paths.find((candidate) => candidate.tier === tier) ??
      {
        tier,
        title: `Path ${tier}`,
        description: "",
        knowledge: "",
        docs: "",
      };
    const deeds = results.filter((result) => result.tier === tier);
    return {
      tier,
      title: path.title,
      description: path.description,
      knowledge: path.knowledge,
      docs: path.docs,
      xp: deeds.filter((deed) => deed.done).reduce(
        (sum, deed) => sum + deed.xp,
        0,
      ),
      xpAvailable: deeds.reduce((sum, deed) => sum + deed.xp, 0),
      deedsDone: deeds.filter((deed) => deed.done).length,
      deedsTotal: deeds.length,
      deeds,
    };
  });

  const currentPath = paths.find((path) => path.tier === currentTier);

  // The activity score is separate from deed XP: it accumulates from vault
  // events, so a week of writing earns points even if no deed flips. Every
  // counter it reads is already human-only, so an hourly diary job earns nothing.
  // The first run establishes a baseline rather than awarding points for a vault
  // that existed before anyone asked, so it earns nothing.
  // What the person wrote, as opposed to what last saved the file.
  const writtenNotes = scan.notes.filter((note) => note.humanChanged === true);
  const writtenWords = writtenNotes.reduce(
    (sum, note) => sum + (note.humanWords ?? 0),
    0,
  );
  const written = { notes: writtenNotes.length, words: writtenWords };

  const delta = input.previous
    ? diffStats(input.previous.counters, scan.stats)
    : diffStats(null, {
      ...scan.stats,
      notes: 0,
      words: 0,
      links: 0,
      tags: 0,
      headings: 0,
      checkboxes: 0,
      properties: 0,
    });
  const earned = activityFromDelta(delta);
  const activity = {
    // Never below the previous total: a lost or repaired ledger must not erase
    // points that were already earned.
    points: Math.max(
      input.previous?.activityPoints ?? 0,
      (input.previous?.activityPoints ?? 0) + earned.points,
    ),
    earnedThisRun: earned.points,
    cumulative: input.previous !== null && input.previous !== undefined,
    lastSurveyAt: input.previous?.lastSurveyAt ?? null,
    breakdown: earned.breakdown,
    written,
    machineOnlyNotes: scan.stats.machineOnly,
    counters: {
      notes: scan.stats.notes,
      words: scan.stats.words,
      links: scan.stats.links,
      tags: scan.stats.tags,
      headings: scan.stats.headings,
      checkboxes: scan.stats.checkboxes,
      properties: scan.stats.properties,
    },
  };

  const partial = {
    generatedAt: input.generatedAt,
    vaultRoot: scan.root,
    vaultRootSource: input.vaultRootSource,
    catalogueSource: catalogue.source,
    deedsPath: catalogue.sourcePath,
    noteCount: scan.notes.length,
    fileCount: scan.files.length,
    skipped: scan.skipped,
    truncated: scan.truncated,
    excludedReports: reportPaths.size,
    totals: {
      xp,
      xpAvailable,
      tier: currentTier,
      tierTitle: currentPath?.title ?? "",
      tierCount: tiers.length,
      nextTier,
      nextTierAt: nextTier === null ? null : (tierAt.get(nextTier) ?? null),
      deedsDone: results.filter((result) => result.done).length,
      deedsTotal: results.length,
    },
    activity,
    paths,
  };
  // Suggestions are computed from the finished result, so they describe exactly
  // the numbers the rest of the payload reports.
  return { ...partial, suggestions: suggestions(partial) };
}

/** Evaluate one deed through the shared check registry. */
function evaluateDeed(scan: VaultScan, deed: Deed): DeedResult {
  const check = CHECKS[deed.check];
  if (!check) {
    throw new Error(
      `deed "${deed.id}" names unknown check "${deed.check}". Known checks: ` +
        Object.keys(CHECKS).sort().join(", "),
    );
  }
  const result = check(scan, deed);
  const threshold = deed.threshold ?? 1;
  // A percent deed compares its count as a share of the vault, so one threshold
  // works on a 50-note vault and a 5,000-note one. Evidence stays the raw list.
  const count = deed.percent
    // Exact, not rounded: 10.4% must fail a `<= 10` bound rather than round
    // down to a pass.
    ? Number(
      ((result.count / Math.max(1, scan.notes.length)) * 100).toFixed(2),
    )
    : result.count;
  // A reduction (`<=`, `<`) or percentage deed needs a non-empty vault: tidying
  // nothing, or being a share of nothing, is not an achievement. Without this an
  // empty vault earns every "keep it under N" deed for free.
  const needsPopulation = deed.percent === true ||
    (deed.comparator ?? ">=") === "<=" || deed.comparator === "<";
  // Ten notes, not one: a two-note vault used to earn nine reduction deeds
  // (1,600 XP) by having almost nothing to reduce.
  const scoreable = !needsPopulation || scan.notes.length >= 10;
  const shownProgress = scoreable ? progress(deed, count) : 0;
  return {
    id: deed.id,
    tier: deed.tier,
    title: deed.title,
    teaches: deed.teaches,
    knowledge: deed.knowledge,
    docs: deed.docs,
    hint: deed.hint,
    check: deed.check,
    done: scoreable && satisfies(deed, count),
    count,
    threshold,
    comparator: deed.comparator ?? ">=",
    percent: deed.percent === true,
    progress: Number(shownProgress.toFixed(3)),
    xp: deed.xp,
    // Evidence is capped so a payload stays readable; say so rather than
    // letting a reader believe 25 is the whole list.
    evidence: result.evidence,
    evidenceTotal: result.total ?? result.count,
    evidenceTruncated: result.evidence.length < result.count,
  };
}

/**
 * Whether a failed vault `read` means the note simply does not exist yet.
 *
 * The vault `read` reports `ok:false` both for an absent note and for a genuine
 * failure, so the two must be told apart: treating any failure as "absent"
 * would let `log` overwrite an existing note from an empty base.
 */
function noteAbsentFromReadError(message: string): boolean {
  // Deliberately narrow. "Method 'read' not found" and "command not found" are
  // failures to read, not proof the note is absent, and treating them as absent
  // would overwrite the note from an empty base.
  return /(?:note|file|path)[^.]*\bnot ?found|no such file|does not exist|os error 2|enoent/i
    .test(message);
}

/** Read a note's Markdown through the vault model's `read` method. */
async function readNoteContent(
  context: MethodContext,
  vaultModel: string,
  file: string,
  allowDotObsidian?: boolean,
): Promise<string> {
  if (!context.runModel) return "";
  const result = await context.runModel({
    definition: vaultModel,
    method: "read",
    arguments: { file, allowDotObsidian },
  });
  if (!result.ok) {
    if (noteAbsentFromReadError(result.error.message)) return "";
    throw new Error(`vault read failed for '${file}': ${result.error.message}`);
  }
  const noteName = (result.resources[0] as { name?: string })?.name;
  if (!noteName) {
    throw new Error(
      `vault read returned no note resource for '${file}'; refusing to write ` +
        `over content that could not be read`,
    );
  }
  if (!context.readResource) {
    throw new Error(
      "context.readResource is unavailable; log cannot confirm the note's " +
        "current content and will not overwrite it blind",
    );
  }
  const note = await context.readResource(noteName);
  const content = note?.content;
  if (typeof content !== "string") {
    throw new Error(
      `vault read returned no content for '${file}'; refusing to write over ` +
        `content that could not be read`,
    );
  }
  return content;
}

// ---------------------------------------------------------------------------
// Suggestions (pure)
// ---------------------------------------------------------------------------

/** How much of a session a deed asks for. */
export type DeedCost = "quick" | "file" | "habit";

/**
 * Classify a deed by what it costs to do.
 *
 * A settings toggle is thirty seconds in Obsidian's Settings; a file you place
 * is a couple of minutes; a writing habit is a week. A quest that only ever
 * suggests the third kind has no first-minute reward, which is why nobody
 * finishes it.
 */
export function deedCost(deed: { check: string }): DeedCost {
  if (
    deed.check === "config.value" || deed.check === "config.file" ||
    deed.check === "core.enabled" || deed.check === "plugin.enabled"
  ) return "quick";
  if (deed.check === "file.glob" || deed.check === "file.extension") {
    return "file";
  }
  return "habit";
}

/** One recommendation, ready to render anywhere. */
export type Suggestion = {
  id: string;
  title: string;
  kind: "quick" | "new" | "related" | "finish";
  cost: DeedCost;
  reason: string;
  xp: number;
  hint: string;
  docs: string;
  tier: number;
  pathTitle: string;
};

/**
 * Three suggestions, in the order a session should meet them:
 * a quick win, something never touched, then the cheapest finish.
 *
 * Rule of three: three choices is a decision, ten is a menu. Each kind is
 * skipped when it has nothing to offer, and the set is topped up by XP.
 */
export function suggestions(
  survey: Pick<SurveyResult, "paths" | "totals">,
  limit = 3,
): Suggestion[] {
  const all = survey.paths.flatMap((path) =>
    path.deeds.map((deed) => ({ deed, path }))
  );
  const done = all.filter((entry) => entry.deed.done);
  const doneTokens = new Set(
    done.flatMap((entry) =>
      entry.deed.teaches.map((token) => token.toLowerCase())
    ),
  );
  const tokenCounts = new Map<string, number>();
  for (const { deed } of all) {
    for (const token of deed.teaches) {
      const key = token.toLowerCase();
      tokenCounts.set(key, (tokenCounts.get(key) ?? 0) + 1);
    }
  }
  const shared = (deed: DeedResult) =>
    deed.teaches.map((token) => token.toLowerCase()).filter((token) =>
      doneTokens.has(token) && (tokenCounts.get(token) ?? 0) <= 4
    );

  const open = all.filter((entry) => !entry.deed.done);
  const picked: Suggestion[] = [];
  const taken = new Set<string>();
  const offer = (
    entry: { deed: DeedResult; path: SurveyResult["paths"][number] },
    kind: Suggestion["kind"],
    reason: string,
  ): boolean => {
    if (taken.has(entry.deed.id) || picked.length >= limit) return false;
    taken.add(entry.deed.id);
    picked.push({
      id: entry.deed.id,
      title: entry.deed.title,
      kind,
      cost: deedCost(entry.deed),
      reason,
      xp: entry.deed.xp,
      hint: entry.deed.hint,
      docs: entry.deed.docs,
      tier: entry.path.tier,
      pathTitle: entry.path.title,
    });
    return true;
  };
  const first = (
    entries: Array<{ deed: DeedResult; path: SurveyResult["paths"][number] }>,
    kind: Suggestion["kind"],
    reason: (deed: DeedResult) => string,
  ) => {
    for (const entry of entries) {
      if (offer(entry, kind, reason(entry.deed))) return;
    }
  };

  // 1. Thirty seconds: a settings toggle you have not flipped.
  first(
    open
      .filter((entry) => deedCost(entry.deed) === "quick")
      .sort((a, b) => b.deed.xp - a.deed.xp || a.deed.tier - b.deed.tier),
    "quick",
    (deed) => `one visit to Settings: ${deed.hint}`,
  );

  // 2. A feature you have never touched.
  first(
    open
      .filter((entry) =>
        shared(entry.deed).length === 0 && deedCost(entry.deed) !== "quick"
      )
      .sort((a, b) => b.deed.xp - a.deed.xp || a.deed.tier - b.deed.tier),
    "new",
    (deed) => `you have not used ${deed.teaches[0] ?? deed.check} yet`,
  );

  // 3. A trick next to something you already finished.
  first(
    open
      .filter((entry) => shared(entry.deed).length > 0)
      .sort((a, b) =>
        shared(b.deed).length - shared(a.deed).length ||
        b.deed.progress - a.deed.progress
      ),
    "related",
    (deed) => `near ${shared(deed)[0]}`,
  );

  // 4. The cheapest finish, then the biggest win.
  first(
    open
      .filter((entry) => entry.deed.progress > 0)
      .sort((a, b) => b.deed.progress - a.deed.progress),
    "finish",
    (deed) =>
      deed.percent
        ? `${Math.round(deed.count * 10) / 10}% of ${deed.threshold}% already`
        : `${deed.count} of ${deed.threshold} already`,
  );
  first(
    [...open].sort((a, b) => b.deed.xp - a.deed.xp),
    "new",
    () => "the biggest win left",
  );
  return picked;
}

// ---------------------------------------------------------------------------
// Rendering (pure)
// ---------------------------------------------------------------------------

/** Render a survey as the managed body of the quest log note. */
export function renderLog(survey: SurveyResult): string {
  const lines: string[] = [];
  const { totals } = survey;
  lines.push(
    `**${totals.xp} / ${totals.xpAvailable} XP** — path ${totals.tier} of ${totals.tierCount}: ${totals.tierTitle}`,
  );
  if (totals.nextTier !== null && totals.nextTierAt !== null) {
    lines.push("");
    lines.push(
      `Next path at ${totals.nextTierAt} XP — ${
        totals.nextTierAt - totals.xp
      } to go.`,
    );
  }
  lines.push("");
  lines.push(
    `${totals.deedsDone} of ${totals.deedsTotal} deeds · ${survey.noteCount} notes surveyed`,
  );
  // Separate the person from the automation, out loud.
  const wroteToday = survey.activity.written;
  lines.push("");
  lines.push(
    wroteToday.notes > 0
      ? `You edited **${wroteToday.notes}** note${
        wroteToday.notes === 1 ? "" : "s"
      } since the last survey.`
      : `You have not edited a note since the last survey. ${survey.activity.machineOnlyNotes} notes changed because an extension rewrote them.`,
  );
  lines.push("");
  if (survey.suggestions.length) {
    lines.push("");
    lines.push("**Your turn** — three things, quickest first:");
    lines.push("");
    for (const suggestion of survey.suggestions) {
      const cost = suggestion.cost === "quick"
        ? "30 seconds"
        : suggestion.cost === "file"
        ? "a file"
        : "a habit";
      lines.push(
        `- [ ] [${suggestion.title}](${suggestion.docs}) — ${suggestion.kind}, ${cost}, +${suggestion.xp} XP`,
      );
      lines.push(`      ${suggestion.hint}`);
    }
  }

  lines.push(
    `**Activity ${survey.activity.points} points**` +
      (survey.activity.earnedThisRun > 0
        ? ` (+${survey.activity.earnedThisRun} since the last survey)`
        : "") +
      ` · ${
        survey.activity.counters.words.toLocaleString("en-AU")
      } words, ${survey.activity.counters.links} links`,
  );
  for (const path of survey.paths) {
    lines.push("");
    lines.push(
      `### ${path.title} — ${path.xp}/${path.xpAvailable} XP (${path.deedsDone}/${path.deedsTotal})`,
    );
    if (path.description) {
      lines.push("");
      lines.push(`> ${path.description}`);
    }
    lines.push("");
    for (const deed of path.deeds) {
      const mark = deed.done ? "x" : " ";
      const unit = deed.percent ? "%" : "";
      const detail = deed.done
        ? `${deed.xp} XP`
        : `${deed.count}${unit}/${deed.threshold}${unit} · ${deed.xp} XP`;
      lines.push(`- [${mark}] **${deed.title}** — ${detail}`);
      if (!deed.done && deed.knowledge) lines.push(`      ${deed.knowledge}`);
      if (!deed.done && deed.hint) lines.push(`      ${deed.hint}`);
      if (!deed.done && deed.docs) {
        lines.push(`      [How it works](${deed.docs})`);
      }
      if (!deed.done && deed.evidence.length) {
        const shown = deed.evidence.slice(0, 5);
        const more = Math.max(0, deed.evidenceTotal - shown.length);
        lines.push(
          `      Evidence: ${shown.join(", ")}${
            more > 0 ? ` and ${more} more` : ""
          }`,
        );
      }
    }
  }
  lines.push("");
  lines.push(
    // The date, not the timestamp: a second run on the same day must produce
    // byte-identical output, or "idempotent" is a lie and the note churns on
    // every run. The exact run time is on the `quests` resource.
    `_Generated by \`@svendowideit/obsidian-quests\` on ${
      survey.generatedAt.slice(0, 10)
    }. ` +
      `Everything between the managed markers is rewritten on each run; ` +
      `anything outside them is left alone._`,
  );
  return lines.join("\n");
}

/**
 * Merge a managed body into an existing note.
 *
 * Content between {@link BEGIN_MARKER} and {@link END_MARKER} is replaced.
 * Without markers the managed body is appended under a heading, so a hand-written
 * note is never destroyed.
 */
export function mergeManagedSection(
  existing: string,
  managed: string,
  begin = BEGIN_MARKER,
  end = END_MARKER,
): string {
  const block = `${begin}\n${managed}\n${end}`;
  const start = existing.indexOf(begin);
  const finish = existing.indexOf(end);
  if (start !== -1 && finish > start) {
    return existing.slice(0, start) + block +
      existing.slice(finish + end.length);
  }
  if (start !== -1) {
    // The block opens but never closes — a truncated write, or a person deleted
    // the end marker. Replace from the opening marker to the end of the file
    // rather than appending a second block on every run.
    return `${existing.slice(0, start)}${block}\n`;
  }
  const trimmed = existing.replace(/\s+$/, "");
  return trimmed ? `${trimmed}\n\n${block}\n` : `${block}\n`;
}

/**
 * Remove the managed block (markers included), leaving everything else.
 *
 * Returns the input unchanged when there is no complete block, so a caller can
 * tell "nothing to do" from "removed".
 */
export function stripManagedSection(
  existing: string,
  begin = BEGIN_MARKER,
  end = END_MARKER,
): string {
  const start = existing.indexOf(begin);
  if (start === -1) return existing;
  const finish = existing.indexOf(end, start);
  if (finish === -1) return existing.slice(0, start).replace(/\s+$/, "\n");
  const rest = (existing.slice(0, start) + existing.slice(finish + end.length))
    .replace(/\n{3,}/g, "\n\n")
    .replace(/\s+$/, "");
  return rest ? `${rest}\n` : "";
}

// ---------------------------------------------------------------------------
// Methods
// ---------------------------------------------------------------------------

/** Instance name of the ledger resource, so every run reads the same one. */
export const LEDGER_NAME = "ledger";

/** Bump when the ledger shape changes; an older ledger becomes a baseline. */
export const LEDGER_SCHEMA_VERSION = 3;

/** Read the previous ledger, if this model has one. */
async function readLedger(
  context: MethodContext,
  vaultRoot: string,
): Promise<z.infer<typeof ProgressSchema> | null> {
  if (!context.readResource) return null;
  let record: Record<string, unknown> | null = null;
  try {
    record = await context.readResource(LEDGER_NAME);
  } catch (error) {
    context.logger?.warning?.(
      "Could not read the activity ledger ({error}); this run starts a new baseline",
      { error: error instanceof Error ? error.message : String(error) },
    );
    return null;
  }
  if (record === null || record === undefined) return null;
  const parsed = ProgressSchema.safeParse(record);
  if (!parsed.success) {
    // An older or hand-edited ledger is not a reason to fail a survey, but it
    // must be visible: the score starts again from here.
    context.logger?.warning?.(
      "The activity ledger does not match this version; starting a new baseline",
      {},
    );
    return null;
  }
  if (parsed.data.vaultRoot !== vaultRoot) {
    context.logger?.warning?.(
      "The activity ledger belongs to a different vault ({was}); starting a new baseline",
      { was: parsed.data.vaultRoot },
    );
    return null;
  }
  return parsed.data;
}

/** Write the ledger, so the next run can add to it. */
async function persistLedger(
  context: MethodContext,
  survey: SurveyResult,
  humanHashes: Record<string, number>,
): Promise<{ name: string }> {
  return await context.writeResource("progress", LEDGER_NAME, {
    schemaVersion: LEDGER_SCHEMA_VERSION,
    vaultRoot: survey.vaultRoot,
    updatedAt: survey.generatedAt,
    activityPoints: survey.activity.points,
    lastSurveyAt: survey.generatedAt,
    counters: survey.activity.counters,
    earnedThisRun: survey.activity.earnedThisRun,
    breakdown: survey.activity.breakdown,
    humanHashes,
  });
}

/** Every note's human-text fingerprint, for the ledger. */
export function humanHashMap(scan: VaultScan): Record<string, number> {
  const hashes: Record<string, number> = {};
  for (const note of scan.notes) hashes[note.relPath] = humanHash(note);
  return hashes;
}

/** Run a scan for the given arguments and model globals. */
async function surveyFor(
  args: z.infer<typeof SurveyArgsSchema>,
  context: MethodContext,
  extraExcludeGlobs: string[] = [],
): Promise<{
  survey: SurveyResult;
  catalogue: Catalogue;
  hashes: Record<string, number>;
}> {
  const catalogue = await loadCatalogue(args.deedsPath);
  const resolved = await resolveRoot(args, context.globalArgs);
  const ledger = await readLedger(context, resolved.root);
  const scan = await scanVault(resolved.root, {
    previousHashes: ledger?.humanHashes,
    maxNotes: args.maxNotes,
    maxFileBytes: args.maxFileBytes,
    excludeDirs: args.excludeDirs,
    excludeGlobs: [
      ...(args.excludeGlobs ?? DEFAULT_EXCLUDE_GLOBS),
      ...extraExcludeGlobs,
    ],
    includeGlobs: args.includeGlobs,
  });
  const survey = evaluate({
    scan,
    catalogue,
    vaultRootSource: resolved.source,
    generatedAt: new Date().toISOString(),
    previous: ledger
      ? {
        activityPoints: ledger.activityPoints,
        lastSurveyAt: ledger.lastSurveyAt,
        counters: ledger.counters as VaultStats,
      }
      : null,
  });
  return { survey, catalogue, hashes: humanHashMap(scan) };
}

async function executeSurvey(
  rawArgs: Record<string, unknown>,
  context: MethodContext,
) {
  const args = SurveyArgsSchema.parse(rawArgs ?? {});
  const { survey, hashes } = await surveyFor(args, context);
  const handle = await context.writeResource("quests", "survey", survey);
  const ledgerHandle = await persistLedger(context, survey, hashes);
  if (survey.truncated) {
    context.logger?.warning?.(
      "Scan was cut short: {notes} notes and {files} files were the most read; " +
        "the score describes part of the vault",
      { notes: survey.noteCount, files: survey.fileCount },
    );
  }
  if (survey.skipped > 0) {
    context.logger?.warning?.(
      "{skipped} paths were skipped (excluded, symlinked, oversized or unreadable)",
      { skipped: survey.skipped },
    );
  }
  context.logger?.info(
    "Surveyed {notes} notes: {xp}/{available} XP, path {tier} ({title}), {done}/{total} deeds",
    {
      notes: survey.noteCount,
      xp: survey.totals.xp,
      available: survey.totals.xpAvailable,
      tier: survey.totals.tier,
      title: survey.totals.tierTitle,
      done: survey.totals.deedsDone,
      total: survey.totals.deedsTotal,
    },
  );
  context.logger?.info("Activity {earned} points this run, {total} total", {
    earned: survey.activity.earnedThisRun,
    total: survey.activity.points,
  });
  return { dataHandles: [handle, ledgerHandle] };
}

async function executeCatalogue(
  rawArgs: Record<string, unknown>,
  _context: MethodContext,
) {
  const args = CatalogueArgsSchema.parse(rawArgs ?? {});
  const catalogue = await loadCatalogue(args.deedsPath);
  const xpAvailable = catalogue.deeds.reduce((sum, deed) => sum + deed.xp, 0);
  const tierCount = new Set(catalogue.deeds.map((deed) => deed.tier)).size;
  const handle = await _context.writeResource("deeds", "catalogue", {
    source: catalogue.source,
    deedsPath: catalogue.sourcePath,
    xpAvailable,
    tierCount,
    deeds: catalogue.deeds.map((deed) => ({
      id: deed.id,
      tier: deed.tier,
      xp: deed.xp,
      title: deed.title,
      teaches: deed.teaches,
      knowledge: deed.knowledge,
      docs: deed.docs,
      hint: deed.hint,
      check: deed.check,
      threshold: deed.threshold ?? 1,
      comparator: deed.comparator ?? ">=",
      percent: deed.percent === true,
      min: deed.min,
      extensions: deed.extensions,
      file: deed.file,
      path: deed.path,
      key: deed.key,
      value: deed.value,
      pattern: deed.pattern,
      days: deed.days,
    })),
  });
  return { dataHandles: [handle] };
}

async function executeLog(
  rawArgs: Record<string, unknown>,
  context: MethodContext,
) {
  const args = LogArgsSchema.parse(rawArgs ?? {});
  const file = args.file ?? DEFAULT_LOG_FILE;
  if (!/\.(md|markdown)$/i.test(file)) {
    throw new Error(
      `refusing to publish into '${file}': the log target must be a Markdown ` +
        `note, because it is merged into the file's contents`,
    );
  }
  const vaultModel = args.vaultModel ?? DEFAULT_VAULT_MODEL;
  // The log note is a rendered report, not content: counting it would move the
  // score every time it was published.
  const { survey, hashes } = await surveyFor(args, context, [file]);
  // Neither resource is written before the vault write: a dry run must not
  // consume the activity delta, and a failed write must not bank a score for a
  // note that was never published.

  const managed = renderLog(survey);
  const runModel = context.runModel;
  if (!runModel) {
    throw new Error(
      "context.runModel is unavailable; log needs it to write through the vault model",
    );
  }

  const existing = await readNoteContent(
    context,
    vaultModel,
    file,
    args.allowDotObsidian,
  );
  const exists = existing !== "";
  const merged = mergeManagedSection(existing, managed);
  const changed = merged !== existing;
  if (args.dryRun) {
    const dryHandle = await context.writeResource("log", "log", {
      generatedAt: survey.generatedAt,
      file,
      vaultModel,
      changed,
      dryRun: true,
      reason: exists ? "would merge into existing note" : "would create note",
      xp: survey.totals.xp,
      tier: survey.totals.tier,
      deedsDone: survey.totals.deedsDone,
    });
    context.logger?.info("Dry run: {file} {change}", {
      file,
      change: changed ? "would change" : "would be unchanged",
    });
    // A dry run reports the score it would publish, but persists nothing.
    return { dataHandles: [dryHandle] };
  }
  const write = await runModel({
    definition: vaultModel,
    method: "create",
    arguments: {
      name: file,
      content: merged,
      overwrite: true,
      allowDotObsidian: args.allowDotObsidian,
    },
  });
  if (!write.ok) {
    throw new Error(`vault write failed: ${write.error.message}`);
  }

  const questsHandle2 = await context.writeResource("quests", "survey", survey);
  const ledgerHandle2 = await persistLedger(context, survey, hashes);
  const logHandle = await context.writeResource("log", "log", {
    generatedAt: survey.generatedAt,
    file,
    vaultModel,
    changed,
    dryRun: false,
    reason: exists ? "merged into existing note" : "created note",
    xp: survey.totals.xp,
    tier: survey.totals.tier,
    deedsDone: survey.totals.deedsDone,
  });
  context.logger?.info("Published quest log to {file} ({reason})", {
    file,
    reason: exists ? "merged" : "created",
  });
  return { dataHandles: [questsHandle2, ledgerHandle2, logHandle] };
}

/**
 * Remove the managed block from the log note.
 *
 * Without this, a person who tries the extension and dislikes it has to hand
 * edit the note that the extension claims to own.
 */
async function executeClean(
  rawArgs: Record<string, unknown>,
  context: MethodContext,
) {
  const args = CleanArgsSchema.parse(rawArgs ?? {});
  const file = args.file ?? DEFAULT_LOG_FILE;
  const vaultModel = args.vaultModel ?? DEFAULT_VAULT_MODEL;
  const runModel = context.runModel;
  if (!runModel) {
    throw new Error(
      "context.runModel is unavailable; clean needs it to write through the vault model",
    );
  }
  const existing = await readNoteContent(
    context,
    vaultModel,
    file,
    args.allowDotObsidian,
  );
  if (existing === "") {
    const handle = await context.writeResource("log", "log", {
      generatedAt: new Date().toISOString(),
      file,
      vaultModel,
      changed: false,
      dryRun: args.dryRun === true,
      reason: "no note to clean",
      xp: 0,
      tier: 0,
      deedsDone: 0,
    });
    return { dataHandles: [handle] };
  }
  const without = stripManagedSection(existing);
  if (without === existing) {
    const handle = await context.writeResource("log", "log", {
      generatedAt: new Date().toISOString(),
      file,
      vaultModel,
      changed: false,
      dryRun: args.dryRun === true,
      reason: "no managed block found",
      xp: 0,
      tier: 0,
      deedsDone: 0,
    });
    return { dataHandles: [handle] };
  }
  if (args.dryRun !== true) {
    const write = await runModel({
      definition: vaultModel,
      method: "create",
      arguments: {
        name: file,
        content: without,
        overwrite: true,
        allowDotObsidian: args.allowDotObsidian,
      },
    });
    if (!write.ok) {
      throw new Error(`vault write failed: ${write.error.message}`);
    }
  }
  const handle = await context.writeResource("log", "log", {
    generatedAt: new Date().toISOString(),
    file,
    vaultModel,
    changed: args.dryRun !== true,
    dryRun: args.dryRun === true,
    reason: args.dryRun === true
      ? "would remove the managed block"
      : "removed the managed block",
    xp: 0,
    tier: 0,
    deedsDone: 0,
  });
  context.logger?.info("Removed the managed block from {file}", { file });
  return { dataHandles: [handle] };
}

/** The extension: four methods and three resources on the vault model. */
export const extension = {
  type: "@magistr/obsidian/vault",
  resources: {
    quests: {
      description:
        "Scored catalogue: every deed with its count, evidence and XP, totalled by path",
      schema: SurveySchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
    deeds: {
      description: "The deed catalogue in force, without touching a vault",
      schema: CatalogueSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
    progress: {
      description:
        "The activity ledger carried between runs: accumulated points and the " +
        "counters the next run diffs against",
      schema: ProgressSchema,
      lifetime: "infinite",
      garbageCollection: 5,
    },
    log: {
      description: "Result of publishing the quest log note into the vault",
      schema: LogSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
  },
  methods: [
    {
      survey: {
        description:
          "Score the deed catalogue against the vault and write a `quests` " +
          "resource. Read-only: never writes the vault.",
        arguments: SurveyArgsSchema,
        execute: executeSurvey,
      },
    },
    {
      catalogue: {
        description:
          "List the deeds in force — their check, threshold and XP — without " +
          "reading the vault. Useful for reviewing or tuning a deeds file.",
        arguments: CatalogueArgsSchema,
        execute: executeCatalogue,
      },
    },
    {
      log: {
        description:
          "Survey, render the quest log, and publish it into the vault through " +
          "the vault model, merging between the managed markers.",
        arguments: LogArgsSchema,
        execute: executeLog,
      },
    },
    {
      clean: {
        description:
          "Remove the managed block from the log note, leaving the prose around " +
          "it untouched — the way out after trying the extension.",
        arguments: CleanArgsSchema,
        execute: executeClean,
      },
    },
  ],
};
