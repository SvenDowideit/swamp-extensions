/**
 * Meta-factory — the documentation quality gate for swamp extensions.
 *
 * The guiding principle enforced here: **the published manifest plus README
 * must be enough for a user or agent to easily learn how to do everything the
 * published extension does.** This model turns that principle into a
 * deterministic, repeatable score.
 *
 * Methods:
 *   - `check`         — score one extension manifest (0–100) and write the
 *                       full breakdown as a `score` resource.
 *   - `checkAll`      — discover every `manifest.yaml` under a root and score
 *                       each; writes one `score` resource per extension plus a
 *                       `summary` rollup.
 *   - `scaffold`      — write a contract-conformant README skeleton beside a
 *                       manifest (never overwrites unless `force`).
 *   - `lintDefinitions` — check every model/workflow/vault config was created
 *                       by its swamp creation command (generated, unique `id`)
 *                       rather than hand-written or copied; writes a
 *                       `definitions` resource.
 *   - `installSkill`  — install/refresh the bundled `extension-docs` skill into
 *                       the project (`<repo>/.agents/skills`) and/or the user's
 *                       global skill directory.
 *
 * The deterministic checks live in `quality-rubric.ts` (scoring),
 * `readme-lint.ts` and `manifest-lint.ts` (structure), and `introspect.ts`
 * (discovery). This file only orchestrates I/O, subprocesses, and data writes.
 *
 * @module
 */
import { z } from "npm:zod@4";
import { dirname, extname, join, resolve } from "jsr:@std/path@1.1.6";
import {
  type Manifest,
  parseManifest,
  renderReadmeTemplate,
  scoreExtension,
  type ScoreResult,
} from "./quality-rubric.ts";
import { lintManifest } from "./manifest-lint.ts";
import { lintReadme } from "./readme-lint.ts";
import {
  aggregateMetrics,
  analyzeComplexity,
  type CodeMetrics,
  type FileMetric,
  joinFileCoverage,
  parseLcov,
} from "./code-metrics.ts";
import {
  type AuditEntry,
  type AuditEvidence,
  type CreationCommand,
  lintDefinitions,
  parseCreationCommands,
} from "./definitions-lint.ts";
import {
  lintVersionSources,
  type VersionSourceFile,
} from "./version-source-lint.ts";
import { lintConfigLifecycles } from "./config-lifecycle-lint.ts";
import { lintHomePathSources } from "./home-path-lint.ts";
import {
  lintReportRealities,
  type ReportRealityFile,
} from "./report-reality-lint.ts";
import { lintCommandText, lintUserGuidances } from "./user-guidance-lint.ts";

export type { AuditEvidence, CreationCommand };

import { type DefinitionIssueSummary } from "./quality-rubric.ts";
import {
  discoverManifests,
  extractMethodKeysFromSource,
  extractTypeFromSource,
  type ManifestEntry,
  manifestsFromGitList,
  sanitizeInstanceName,
} from "./introspect.ts";

export type { ManifestEntry };

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

const GlobalArgsSchema = z.object({
  root: z.string().default(".").describe(
    "Directory scanned by `checkAll` for manifest.yaml files (relative to the repo root)",
  ),
  testFactoryModel: z.string().default("test-factory").describe(
    "Name of the @svendowideit/test-factory model whose coverage data is read, or whose checkCoverage method is called when no data exists",
  ),
  testFactoryType: z.string().default("@svendowideit/test-factory").describe(
    "Model type used when calling checkCoverage to compute missing coverage",
  ),
  testCoverage: z.boolean().default(true).describe(
    "Attach each extension's test-factory.yaml coverage (documented commands and shipped surface exercised by its tests)",
  ),
  threshold: z.number().int().min(0).max(100).default(75).describe(
    "Minimum score to consider an extension 'well documented'",
  ),
  offline: z.boolean().default(false).describe(
    "Skip the network dependency-trust audit (dependency check gets 50% credit)",
  ),
  skillName: z.string().default("extension-docs").describe(
    "Name of the bundled skill directory installed by `installSkill`",
  ),
  definitionsRoot: z.string().default(".").describe(
    "Repository directory scanned by the creation-command check for hand-written or copied definition configs",
  ),
  auditHours: z.number().int().min(0).default(168).describe(
    "Hours of `swamp audit` history to cross-reference; 0 disables the audit confirmation",
  ),
});

type GlobalArgs = z.infer<typeof GlobalArgsSchema>;

const CheckArgsSchema = z.object({
  manifest: z.string().describe("Path to the extension manifest.yaml to score"),
  offline: z.boolean().optional().describe("Override the global offline flag"),
});

const CheckAllArgsSchema = z.object({
  manifest: z.string().optional().describe(
    "Score only this manifest instead of scanning the whole root",
  ),
  offline: z.boolean().optional().describe("Override the global offline flag"),
  writeSummary: z.boolean().default(true).describe(
    "Also write the `summary` rollup resource",
  ),
  gitOnly: z.boolean().default(false).describe(
    "Score only git-tracked extension manifests, excluding pulled/generated copies",
  ),
});

const ScaffoldArgsSchema = z.object({
  manifest: z.string().describe(
    "Path to the manifest to scaffold a README for",
  ),
  force: z.boolean().default(false).describe(
    "Overwrite an existing README.md instead of refusing",
  ),
});

const InstallSkillArgsSchema = z.object({
  target: z.enum(["project", "global", "both"]).default("both").describe(
    "Where to install the skill directory",
  ),
  force: z.boolean().default(true).describe(
    "Overwrite an existing installed skill",
  ),
});

const LintDefinitionsArgsSchema = z.object({
  scanRoot: z.string().optional().describe(
    "Override the directory scanned for definition configs (default: the global `definitionsRoot`)",
  ),
  auditHours: z.number().int().min(0).optional().describe(
    "Override the hours of `swamp audit` history to cross-reference (default: the global `auditHours`; 0 disables)",
  ),
});

// ---------------------------------------------------------------------------
// Result schemas
// ---------------------------------------------------------------------------

const CheckSchema = z.object({
  id: z.string(),
  label: z.string(),
  earned: z.number(),
  max: z.number(),
  status: z.enum(["pass", "partial", "fail"]),
  note: z.string().optional(),
});

const CoverageSchema = z.object({
  type: z.string().nullable(),
  name: z.string(),
  documented: z.boolean(),
});

const ExampleSchema = z.object({
  source: z.enum(["manifest", "readme"]),
  command: z.string(),
  functional: z.boolean(),
  explained: z.boolean(),
});

/** Code metrics for one function (complexity + coverage + CRAP). */
const FunctionMetricSchema = z.object({
  name: z.string(),
  line: z.number(),
  endLine: z.number(),
  complexity: z.number(),
  loc: z.number(),
  coverage: z.number(),
  uncovered: z.boolean(),
  crap: z.number(),
});

/** Per-file code metrics. */
const FileMetricSchema = z.object({
  file: z.string(),
  functions: z.array(FunctionMetricSchema),
  loc: z.number(),
  totalComplexity: z.number(),
  maxComplexity: z.number(),
  averageComplexity: z.number(),
  coverage: z.number(),
  maxCrap: z.number(),
  averageCrap: z.number(),
});

/**
 * Resource schema for the code metrics block.
 *
 * Deliberately not part of the 0-100 documentation score: it reports where the
 * code sits (complexity, coverage, and the CRAP score that combines them)
 * without gating on any threshold.
 */
const CodeMetricsSchema = z.object({
  files: z.number(),
  loc: z.number(),
  functions: z.number(),
  totalComplexity: z.number(),
  maxComplexity: z.number(),
  averageComplexity: z.number(),
  coverage: z.number(),
  functionCoverage: z.number(),
  maxCrap: z.number(),
  averageCrap: z.number(),
  crapScore: z.number(),
  coverageAvailable: z.boolean(),
  byFile: z.array(FileMetricSchema),
  worstFunctions: z.array(FunctionMetricSchema),
});

/**
 * Test-coverage block, mirroring `@svendowideit/test-factory`'s `coverage`
 * resource.
 *
 * The meta-factory does not compute this itself: it reads (or triggers) the
 * test-factory's own coverage so the two extensions agree on one number. Every
 * field is optional/defaulted so a score written before the test-factory grew
 * coverage still parses.
 */
const TestCoverageSchema = z.object({
  /** Number of documented acceptance tests in `test-factory.yaml`. */
  testCount: z.number().default(0),
  /** Distinct `swamp …` commands the tests run, as written. */
  testCommands: z.array(z.string()).default([]),
  /** Distinct `swamp …` commands the manifest description shows, as written. */
  documentedCommands: z.array(z.string()).default([]),
  /** Documented commands a test also runs, as written. */
  documentedCovered: z.array(z.string()).default([]),
  /** Documented commands no test runs, as written. */
  uncoveredCommands: z.array(z.string()).default([]),
  /** Shipped-surface axis: methods/workflows exercised vs declared. */
  surface: z.object({
    types: z.number().default(0),
    methods: z.array(z.string()).default([]),
    methodsCovered: z.array(z.string()).default([]),
    workflows: z.array(z.string()).default([]),
    workflowsCovered: z.array(z.string()).default([]),
  }).default({
    types: 0,
    methods: [],
    methodsCovered: [],
    workflows: [],
    workflowsCovered: [],
  }),
});

/** Resource schema for one extension's documentation score card. */
const ScoreSchema = z.object({
  name: z.string(),
  manifest: z.string(),
  score: z.number(),
  grade: z.string(),
  earned: z.number(),
  earnedMax: z.number(),
  wellDocumented: z.boolean(),
  checks: z.array(CheckSchema),
  coverage: z.array(CoverageSchema),
  examples: z.array(ExampleSchema),
  missing: z.array(z.string()),
  nextActions: z.array(z.string()),
  manifestLint: z.array(z.object({
    severity: z.enum(["error", "warning"]),
    rule: z.string(),
    message: z.string(),
  })),
  readmeLint: z.array(z.object({
    severity: z.enum(["error", "warning"]),
    rule: z.string(),
    message: z.string(),
  })),
  definitionIssues: z.array(z.object({
    severity: z.enum(["error", "warning"]),
    rule: z.string(),
    message: z.string(),
    path: z.string().optional(),
  })).default([]),
  configLifecycleIssues: z.array(z.object({
    severity: z.enum(["error", "warning"]),
    rule: z.string(),
    message: z.string(),
    line: z.number().optional(),
    path: z.string().optional(),
  })).default([]),
  /** User-guidance issues (copy-paste placeholders) — scored. */
  userGuidanceIssues: z.array(z.object({
    severity: z.enum(["error", "warning"]),
    rule: z.string(),
    message: z.string(),
    placeholder: z.string().optional(),
    command: z.string().optional(),
    line: z.number().optional(),
    path: z.string().optional(),
  })).default([]),
  /** Report-reality issues (verified state, fail-fast, ETAs) — reported only. */
  reportReality: z.array(z.object({
    severity: z.enum(["error", "warning"]),
    rule: z.string(),
    message: z.string(),
    line: z.number().optional(),
    path: z.string().optional(),
  })).default([]),
  /** Code metrics (complexity, coverage, CRAP) — reported, never scored. */
  codeMetrics: CodeMetricsSchema,
  /** Acceptance-test coverage from the test-factory, or null when none. */
  testCoverage: TestCoverageSchema.nullable().default(null),
  checkedAt: z.string(),
});

/** Resource schema for the checkAll rollup summary. */
const SummarySchema = z.object({
  root: z.string(),
  threshold: z.number(),
  count: z.number(),
  averageScore: z.number(),
  passCount: z.number(),
  failCount: z.number(),
  belowThreshold: z.array(z.object({
    name: z.string(),
    manifest: z.string(),
    score: z.number(),
    topIssues: z.array(z.string()),
  })),
  scores: z.array(z.object({
    name: z.string(),
    manifest: z.string(),
    score: z.number(),
    grade: z.string(),
    /** Code metrics for this extension (complexity/coverage/CRAP). */
    codeMetrics: CodeMetricsSchema,
    /** Acceptance-test coverage from the test-factory, or null when none. */
    testCoverage: TestCoverageSchema.nullable().default(null),
  })),
  checkedAt: z.string(),
});

/** Resource schema for the standalone definition-config lint. */
const DefinitionsSchema = z.object({
  root: z.string(),
  scanned: z.number(),
  errorCount: z.number(),
  warningCount: z.number(),
  auditAvailable: z.boolean().default(false),
  auditHours: z.number().default(0),
  confirmedCount: z.number().default(0),
  definitions: z.array(z.object({
    path: z.string(),
    kind: z.string(),
    name: z.string().optional(),
    id: z.string().optional(),
    expectedCommand: z.string().optional(),
    ok: z.boolean(),
    createConfirmed: z.boolean().optional(),
  })),
  issues: z.array(z.object({
    path: z.string(),
    severity: z.enum(["error", "warning"]),
    rule: z.string(),
    message: z.string(),
  })),
  checkedAt: z.string(),
});

// ---------------------------------------------------------------------------
// Subprocess helpers
// ---------------------------------------------------------------------------

/** Default wall-clock budget for any spawned subprocess. */
export const CMD_TIMEOUT_MS = 120_000;

/** Strip ANSI SGR sequences so subprocess output is safe to pattern-match. */
export function stripAnsi(text: string): string {
  // deno-lint-ignore no-control-regex
  return text.replace(/\u001b\[[0-9;]*m/g, "");
}

/** Captured result of a spawned subprocess. */
export interface CmdResult {
  /** Decoded standard output. */
  stdout: string;
  /** Decoded standard error (or the failure/timeout description). */
  stderr: string;
  /** Process exit code; `124` on timeout, `127` when the binary could not run. */
  code: number;
}

/**
 * Run a subprocess to completion, bounded by a timeout.
 *
 * `AbortSignal.timeout` ensures a hung `swamp` or `deno` invocation cannot hold
 * the model lock forever. A timeout is reported as exit code `124`; a spawn
 * failure (binary missing) as `127`.
 */
export async function run(
  bin: string,
  args: string[],
  cwd?: string,
  timeoutMs: number = CMD_TIMEOUT_MS,
): Promise<CmdResult> {
  try {
    // swamp-quality-ignore deno-command: the swamp CLI and the bundled deno binary are this extension's transports, the argv is typed (never a shell string), and the result is parsed rather than trusted to have succeeded.
    const proc = new Deno.Command(bin, {
      args,
      cwd,
      stdout: "piped",
      stderr: "piped",
      signal: AbortSignal.timeout(timeoutMs),
    });
    const out = await proc.output();
    // `deno`/`swamp` colorize their output when attached to a pipe; strip the
    // ANSI escapes so downstream parsers see plain text.
    return {
      stdout: stripAnsi(new TextDecoder().decode(out.stdout)),
      stderr: stripAnsi(new TextDecoder().decode(out.stderr)),
      code: out.code,
    };
  } catch (err) {
    const name = err instanceof Error ? err.name : "";
    if (name === "TimeoutError" || name === "AbortError") {
      return {
        stdout: "",
        stderr: `timed out after ${timeoutMs}ms`,
        code: 124,
      };
    }
    return {
      stdout: "",
      stderr: err instanceof Error ? err.message : String(err),
      code: 127,
    };
  }
}

/** A subprocess runner, injectable so tests can stub external commands. */
export type RunFn = (
  bin: string,
  args: string[],
  cwd?: string,
) => Promise<CmdResult>;

/** One data record returned by {@link ModelContext.readModelData}. */
export interface ModelDataRecord {
  /** Parsed JSON payload of the data item. */
  attributes: Record<string, unknown>;
}

/** The slice of swamp's execute context the coverage read/call uses. */
export interface ModelContext {
  /** Read another model's latest data by name. */
  readModelData?: (
    modelName: string,
    specName?: string,
  ) => Promise<ModelDataRecord[]>;
  /** Call another model's method. */
  runModel?: (opts: {
    definition?: string;
    modelType?: string;
    name?: string;
    method: string;
    arguments?: Record<string, unknown>;
  }) => Promise<
    { ok: true; resources?: unknown[] } | {
      ok: false;
      error: { message: string };
    }
  >;
}

/**
 * Resolve the bundled deno binary path via `swamp doctor extensions --json`.
 *
 * Falls back to the documented install location when the probe fails.
 */
export async function resolveDenoPath(runFn: RunFn = run): Promise<string> {
  const res = await runFn("swamp", ["doctor", "extensions", "--json"]);
  if (res.code === 0) {
    try {
      const parsed = JSON.parse(res.stdout) as { denoPath?: string };
      if (parsed.denoPath) return parsed.denoPath;
    } catch {
      // fall through
    }
  }
  const swampHome = Deno.env.get("SWAMP_HOME");
  if (swampHome) return join(swampHome, "deno", "deno");
  const home = Deno.env.get("HOME") ?? Deno.env.get("USERPROFILE") ?? "";
  return join(home, ".swamp", "deno", "deno");
}

/**
 * Gather definition-creation evidence from the `swamp audit` timeline.
 *
 * `swamp audit --hours <n> --json` returns the commands that ran in the window,
 * each tagged with a `source` and a `summary`. The factory only consumes that
 * public output — it never inspects where or how the timeline is stored, so the
 * storage format can change freely.
 *
 * Failure is non-fatal: a missing timeline (no audit hook, empty log, or a
 * non-zero exit) yields `available: false`, and no `create-unconfirmed` warning
 * is raised, because the absence of a log is not evidence that a command did
 * not run. `noise` is disabled (`--all`) so every create command is visible.
 */
export async function runAuditTimeline(
  runFn: RunFn,
  hours: number,
  cwd?: string,
): Promise<AuditEvidence> {
  const res = await runFn(
    "swamp",
    ["audit", "--hours", String(hours), "--all", "--json"],
    cwd,
  );
  if (res.code === 124) {
    return {
      available: false,
      hours,
      commands: [],
      detail: "`swamp audit` timed out",
    };
  }
  if (!res.stdout.trim()) {
    return {
      available: false,
      hours,
      commands: [],
      detail: "no `swamp audit` timeline available",
    };
  }
  try {
    const parsed = JSON.parse(res.stdout) as {
      entries?: AuditEntry[];
      message?: string;
    };
    const entries = Array.isArray(parsed.entries) ? parsed.entries : [];
    if (entries.length === 0) {
      return {
        available: false,
        hours,
        commands: [],
        detail: parsed.message ?? "audit timeline is empty",
      };
    }
    // The judgeable window is the overlap of "the last `hours`" with "what the
    // timeline actually covers". The audit returns only its retained entries, so
    // asking for more hours than are retained must not widen the window past the
    // oldest entry — a definition created before the timeline starts is
    // unverifiable, not suspicious, and widening would produce false positives.
    const requestedStart = Date.now() - hours * 3600_000;
    const entryTimes = entries
      .map((e) => Date.parse(e.timestamp ?? ""))
      .filter((t) => Number.isFinite(t));
    const earliestEntry = entryTimes.length > 0
      ? Math.min(...entryTimes)
      : requestedStart;
    return {
      available: true,
      hours,
      windowStartMs: Math.max(requestedStart, earliestEntry),
      commands: parseCreationCommands(entries),
      detail: `${entries.length} audit entries`,
    };
  } catch {
    return {
      available: false,
      hours,
      commands: [],
      detail: "unparseable `swamp audit` output",
    };
  }
}

/**
 * List the git-tracked extension manifests under `root`.
 *
 * Uses `git ls-files`, so only files committed to the repository are returned
 * — an extension that was pulled or generated into the working tree (for
 * example under `.swamp/`) is deliberately excluded. Returns `null` when the
 * directory is not a git repository or `git` is unavailable, so callers can
 * fall back to a filesystem walk rather than reporting zero extensions.
 *
 * @param root Absolute directory to list, relative to the git top level.
 */
export async function discoverGitManifests(
  runFn: RunFn,
  root: string,
): Promise<ManifestEntry[] | null> {
  const res = await runFn(
    "git",
    ["ls-files", "--", "*manifest.yaml"],
    root,
  );
  if (res.code !== 0) return null;
  const listed = res.stdout.split("\n").filter((l) => l.trim().length > 0);
  return manifestsFromGitList(root, listed);
}

/**
 * Discover extension manifests for `checkAll`.
 *
 * With `gitOnly`, only git-tracked manifests are scored (pulled/generated
 * copies are excluded); when git is unavailable the filesystem walk is used so
 * the run still produces a result rather than silently scoring nothing.
 */
async function discoverEntries(
  gitOnly: boolean,
  runFn: RunFn,
  root: string,
): Promise<ManifestEntry[]> {
  if (gitOnly) {
    const tracked = await discoverGitManifests(runFn, root);
    if (tracked !== null) return tracked;
  }
  return await discoverManifests(root);
}

/**
 * Compute code metrics (complexity, coverage, CRAP) for an extension.
 *
 * Complexity is parsed from the declared TypeScript entrypoints with
 * `code-metrics.ts`. Coverage is obtained by running the extension's colocated
 * `*_test.ts` files under `deno test --coverage`, then reading the lcov report
 * Deno writes. Coverage is best-effort: when an extension has no colocated
 * tests, or the tests fail, complexity is still reported and coverage is marked
 * unavailable, so a metrics report never fails a run.
 *
 * @param deps Resolved subprocess deps (deno path, injected runner).
 * @param manifest Parsed manifest.
 * @param manifestDir Absolute extension directory.
 */
async function collectCodeMetrics(
  deps: ScoreDeps,
  manifest: Manifest,
  manifestDir: string,
): Promise<CodeMetrics> {
  const runCmd = deps.run ?? run;
  const entrypoints: string[] = [];
  for (
    const file of [
      ...(manifest.models ?? []),
      ...(manifest.vaults ?? []),
      ...(manifest.reports ?? []),
      ...(manifest.datastores ?? []),
    ]
  ) {
    if (extname(file) === ".ts") entrypoints.push(join(manifestDir, file));
  }
  if (entrypoints.length === 0) {
    return aggregateMetrics([]);
  }

  // --- Complexity: parse every .ts file reachable from the entrypoints. -----
  const sources = new Map<string, string>();
  async function walk(dir: string): Promise<void> {
    let entries: Deno.DirEntry[];
    try {
      entries = [];
      for await (const e of Deno.readDir(dir)) entries.push(e);
    } catch {
      return;
    }
    for (const e of entries) {
      const full = join(dir, e.name);
      if (e.isDirectory) {
        if (e.name === "node_modules" || e.name.startsWith(".")) continue;
        await walk(full);
      } else if (e.isFile && e.name.endsWith(".ts")) {
        try {
          sources.set(full, await Deno.readTextFile(full));
        } catch {
          // unreadable — skip
        }
      }
    }
  }
  await walk(manifestDir);

  // --- Coverage: run colocated tests if any exist. -------------------------
  const testFiles = [...sources.keys()].filter((f) => /_test\.ts$/.test(f));
  let lcov = "";
  let coverageAvailable = false;
  if (testFiles.length > 0) {
    const coverageDir = await Deno.makeTempDir({ prefix: "meta-factory-cov-" });
    try {
      await runCmd(
        deps.denoPath,
        [
          "test",
          `--coverage=${coverageDir}`,
          "--allow-read",
          "--allow-write",
          "--allow-env",
          "--allow-run",
          "--allow-net",
          "--allow-ffi",
          ...testFiles,
        ],
        manifestDir,
      );
      // `deno coverage --lcov` prints an lcov report to stdout.
      const report = await runCmd(
        deps.denoPath,
        ["coverage", coverageDir, "--lcov"],
        manifestDir,
      );
      if (report.stdout.trim()) {
        lcov = report.stdout;
        coverageAvailable = true;
      }
    } finally {
      await Deno.remove(coverageDir, { recursive: true }).catch(() => {});
    }
  }

  const coverageByFile = coverageAvailable ? parseLcov(lcov) : new Map();

  // --- Join complexity + coverage per file. --------------------------------
  const byFile: FileMetric[] = [];
  for (const [file, source] of sources) {
    // Metrics describe production code; the colocated `*_test.ts` files are
    // instrumentation for coverage, not measured. Counting them would inflate
    // the function total and mark every test callback "uncovered".
    if (/_test\.ts$/.test(file)) continue;
    const functions = analyzeComplexity(source, file);
    if (functions.length === 0) continue;
    const relative = relativeTo(manifestDir, file);
    const cov = coverageByFile.get(file) ?? coverageByFile.get(resolve(file));
    const joined = joinFileCoverage(functions, cov);
    const complexities = joined.map((f) => f.complexity);
    const totalComplexity = complexities.reduce((s, c) => s + c, 0);
    const withCov = joined.filter((f) => !f.uncovered);
    const covMean = withCov.length > 0
      ? withCov.reduce((s, f) => s + f.coverage, 0) / withCov.length
      : 0;
    const craps = joined.map((f) => f.crap);
    byFile.push({
      file: relative,
      functions: joined,
      loc: source.split("\n").length,
      totalComplexity,
      maxComplexity: complexities.reduce((m, c) => Math.max(m, c), 0),
      averageComplexity: joined.length > 0
        ? totalComplexity / joined.length
        : 0,
      coverage: covMean,
      maxCrap: craps.reduce((m, c) => Math.max(m, c), 0),
      averageCrap: craps.length > 0
        ? craps.reduce((s, c) => s + c, 0) / craps.length
        : 0,
    });
  }

  const aggregated = aggregateMetrics(byFile);
  return { ...aggregated, coverageAvailable };
}

// ---------------------------------------------------------------------------
// Core scoring
// ---------------------------------------------------------------------------

/**
 * Test-factory coverage for one extension, as written to a `coverage`
 * resource.
 *
 * Declared explicitly (rather than as `z.infer<typeof TestCoverageSchema>`) so
 * the public type does not leak the schema or zod's internal output type — which
 * `deno doc --lint` reports as a slow `private-type-ref`.
 */
export interface TestCoverage {
  testCount: number;
  testCommands: string[];
  documentedCommands: string[];
  documentedCovered: string[];
  uncoveredCommands: string[];
  surface: {
    types: number;
    methods: string[];
    methodsCovered: string[];
    workflows: string[];
    workflowsCovered: string[];
  };
}

/** Subprocess dependencies resolved once per `check`/`checkAll` run. */
interface ScoreDeps {
  denoPath: string;
  offline: boolean;
  /** Root scanned once for definition-config issues (creation-command rule). */
  definitionsRoot: string;
  /** Hours of `swamp audit` history to cross-reference (0 disables the audit). */
  auditHours: number;
  /** Cached repo definition scan, shared across every manifest scored. */
  definitionsCache?: DefinitionScanCache;
  /** Injectable subprocess runner (defaults to the real {@link run}). */
  run?: RunFn;
  /** Attach test-factory coverage to each score. */
  testCoverage: boolean;
  /** The test-factory model name to read/run coverage from. */
  testFactoryModel: string;
  /** The test-factory model type used when calling `checkCoverage`. */
  testFactoryType: string;
  /** Cached per-extension coverage, shared across a `checkAll`. */
  coverageCache?: Map<string, Promise<TestCoverage | null>>;
}

/** Lazily-computed repo-wide definition scan, shared across a `checkAll`. */
interface DefinitionScanCache {
  promise: Promise<Awaited<ReturnType<typeof lintDefinitions>>>;
}

/**
 * Build (once) or reuse the repo-wide definition scan for a set of deps.
 *
 * The scan is identical for every manifest an extension `checkAll` scores, so
 * caching it on `deps` avoids rescanning the whole repo N times. The `swamp
 * audit` timeline is fetched once here and shared with the scan.
 */
function definitionsScan(deps: ScoreDeps): DefinitionScanCache {
  if (!deps.definitionsCache) {
    deps.definitionsCache = {
      promise: (async () => {
        const audit = deps.auditHours > 0
          ? await runAuditTimeline(
            deps.run ?? run,
            deps.auditHours,
            deps.definitionsRoot,
          )
          : { available: false, hours: 0, commands: [] };
        return await lintDefinitions(deps.definitionsRoot, { audit });
      })(),
    };
  }
  return deps.definitionsCache;
}

/**
 * Definition-config issues for the files owned by one extension.
 *
 * Only issues whose path sits under the manifest's directory are attributed to
 * the extension, so scoring one extension never reports another's problems.
 */
async function definitionIssuesFor(
  deps: ScoreDeps,
  manifestDir: string,
): Promise<DefinitionIssueSummary[]> {
  const scan = await definitionsScan(deps).promise;
  const prefix = relativeTo(deps.definitionsRoot, resolve(manifestDir));
  const under = prefix.length > 0 ? `${prefix}/` : "";
  return scan.issues
    .filter((i) => i.path === prefix || i.path.startsWith(under))
    .map(({ severity, rule, message, path }) => ({
      severity,
      rule,
      message,
      path,
    }));
}

/**
 * Version-source issues for the model sources declared by one extension.
 *
 * Reads every declared `.ts` artifact (models, reports, vaults, datastores) and
 * flags runtime references to the model's own `version` or the instance's
 * `context.definition.version`, which are not the extension version in
 * `manifest.yaml`.
 */
async function versionSourceIssuesFor(
  manifest: Manifest,
  manifestDir: string,
): Promise<VersionSourceFile[]> {
  const declared = [
    ...(manifest.models ?? []),
    ...(manifest.reports ?? []),
    ...(manifest.vaults ?? []),
    ...(manifest.datastores ?? []),
  ];
  const files: VersionSourceFile[] = [];
  for (const file of declared) {
    if (extname(file) !== ".ts") continue;
    try {
      files.push({
        path: file,
        source: await Deno.readTextFile(join(manifestDir, file)),
      });
    } catch {
      // Unreadable declaration — the artifacts check reports it separately.
    }
  }
  return files;
}

/**
 * Workflow sources declared by one extension, for the report-reality lint.
 *
 * Setup/upgrade workflows that continue past a blocking failure (an
 * `allowFailure: true` step a later step depends on) are the case this catches.
 */
async function workflowSourcesFor(
  manifest: Manifest,
  manifestDir: string,
): Promise<ReportRealityFile[]> {
  const files: ReportRealityFile[] = [];
  for (const file of manifest.workflows ?? []) {
    if (!/\.ya?ml$/i.test(file)) continue;
    try {
      files.push({
        path: file,
        source: await Deno.readTextFile(join(manifestDir, file)),
      });
    } catch {
      // Unreadable declaration — the artifacts check reports it separately.
    }
  }
  return files;
}

/** Pick the coverage-relevant fields from a test-factory `coverage` resource. */
function toTestCoverage(attrs: Record<string, unknown>): TestCoverage {
  return TestCoverageSchema.parse({
    testCount: attrs.testCount,
    testCommands: attrs.testCommands,
    documentedCommands: attrs.documentedCommands,
    documentedCovered: attrs.documentedCovered,
    uncoveredCommands: attrs.uncoveredCommands,
    surface: attrs.surface,
  });
}

/** The extension version declared in a manifest, or `""` when unreadable. */
async function manifestVersion(manifestPath: string): Promise<string> {
  try {
    return parseManifest(await Deno.readTextFile(manifestPath)).version ?? "";
  } catch {
    return "";
  }
}

/**
 * Pick a fresh coverage record from a set of `coverage` resources.
 *
 * A record matches when its `manifest` path equals `key` and, when both the
 * expected `version` and the record's `version` are known, they are equal. A
 * version mismatch means the resource is stale (the extension changed since the
 * coverage was computed) and is skipped. Unknown on either side is accepted, so
 * a versionless manifest cannot defeat reuse. Pure — unit-testable.
 */
export function pickCoverage(
  records: Array<{ attributes?: Record<string, unknown> }>,
  key: string,
  version: string,
): TestCoverage | null {
  for (const rec of records) {
    const attrs = rec.attributes ?? {};
    if (resolve(String(attrs.manifest ?? "")) !== key) continue;
    const recorded = String(attrs.version ?? "");
    if (version && recorded && recorded !== version) continue;
    return toTestCoverage(attrs);
  }
  return null;
}

/**
 * Find a readable, fresh `coverage` resource for a manifest.
 *
 * Thin wrapper over {@link pickCoverage} that reads the test-factory's
 * `coverage` data through swamp's context API.
 */
async function findCoverage(
  ctx: ModelContext,
  model: string,
  key: string,
  version: string,
): Promise<TestCoverage | null> {
  const records = await ctx.readModelData?.(model, "coverage");
  return pickCoverage(records ?? [], key, version);
}

/**
 * Resolve an extension's test-factory coverage.
 *
 * Precedence: reuse a *fresh* test-factory `coverage` resource for this manifest
 * — same path and same extension version, so a previous `test`/`testAll`/
 * `checkCoverage` run is honoured — and otherwise call the test-factory's
 * `checkCoverage` method to compute (and store) it. Both go through swamp's
 * context API — never a `swamp` subprocess. Every failure path yields `null` so
 * scoring a manifest never fails because coverage could not be obtained.
 *
 * Results are cached per manifest path across a `checkAll` so N extensions do
 * not re-run the same work.
 */
function testCoverageFor(
  deps: ScoreDeps,
  context: ExecContext,
  manifestPath: string,
  version: string,
): Promise<TestCoverage | null> {
  if (!deps.testCoverage) return Promise.resolve(null);
  const key = resolve(manifestPath);
  deps.coverageCache ??= new Map();
  let cached = deps.coverageCache.get(key);
  if (!cached) {
    cached = (async () => {
      const ctx = context as unknown as ModelContext;
      // Reading an existing coverage resource is expected to fail harmlessly
      // when none exists, so it is not warned; a failure to *compute* it is,
      // because that is the difference between "no tests shipped" and "the
      // coverage lookup is broken".
      try {
        const existing = await findCoverage(
          ctx,
          deps.testFactoryModel,
          key,
          version,
        );
        if (existing) return existing;
      } catch {
        // No readable coverage — fall through to computing it.
      }
      if (!ctx.runModel) {
        context.logger?.warn(
          "No coverage for {manifest}: the model context exposes no runModel, " +
            "so test-factory `checkCoverage` cannot be called",
          { manifest: key },
        );
        return null;
      }
      try {
        const run = await ctx.runModel({
          modelType: deps.testFactoryType,
          name: deps.testFactoryModel,
          method: "checkCoverage",
          arguments: { manifest: relativeTo(context.repoDir, key) },
        });
        if (run.ok) {
          const computed = await findCoverage(
            ctx,
            deps.testFactoryModel,
            key,
            version,
          );
          if (!computed) {
            context.logger?.warn(
              "{model}.checkCoverage ran for {manifest} but wrote no matching " +
                "coverage resource",
              { model: deps.testFactoryModel, manifest: key },
            );
          }
          return computed;
        }
        context.logger?.warn(
          "{model}.checkCoverage failed for {manifest}: {error}",
          {
            model: deps.testFactoryModel,
            manifest: key,
            error: run.error.message,
          },
        );
      } catch (err) {
        context.logger?.warn(
          "Could not obtain coverage for {manifest}: {error}",
          {
            manifest: key,
            error: err instanceof Error ? err.message : String(err),
          },
        );
      }
      return null;
    })();
    deps.coverageCache.set(key, cached);
  }
  return cached;
}

/** Resolve a manifest path to an absolute path. */
function absManifest(path: string, cwd: string): string {
  return resolve(cwd, path);
}

/**
 * Canonical resource instance name for a manifest.
 *
 * Every method keys `score` resources the same way — the manifest path relative
 * to the repo root — so `check` and `checkAll` address the same extension rather
 * than leaving two divergent records.
 */
function scoreInstanceName(repoDir: string, manifestPath: string): string {
  return sanitizeInstanceName(
    relativeTo(repoDir, resolve(manifestPath)),
  );
}

/**
 * Build the `score` resource body from an internal score result.
 *
 * The internal result carries a `lint` scratch field used while assembling the
 * resource; it is deliberately not part of `ScoreSchema`, so it must be dropped
 * here — the same data is written under `manifestLint`/`readmeLint`. Keeping
 * this in one place guarantees the written object matches the schema exactly.
 */
function scoreResource(
  result: ScoreResult & {
    lint: { manifest: unknown; readme: unknown; reportReality: unknown };
    codeMetrics: CodeMetrics;
  },
  wellDocumented: boolean,
  testCoverage: TestCoverage | null = null,
): Record<string, unknown> {
  const { lint, codeMetrics, ...rest } = result;
  return {
    ...rest,
    wellDocumented,
    manifestLint: lint.manifest,
    readmeLint: lint.readme,
    reportReality: lint.reportReality,
    codeMetrics,
    testCoverage,
    checkedAt: new Date().toISOString(),
  };
}

/**
 * Read declared model files, extracting each model `type` and its method names.
 *
 * Returns the union of declared artifact-type strings plus per-type methods,
 * used by the README coverage check.
 */
async function collectArtifacts(
  manifest: Manifest,
  manifestDir: string,
): Promise<{ types: string[]; methodsByType: Record<string, string[]> }> {
  const types: string[] = [];
  const methodsByType: Record<string, string[]> = {};
  const sourceFiles = [
    ...(manifest.models ?? []),
    ...(manifest.vaults ?? []),
    ...(manifest.reports ?? []),
  ];
  for (const file of sourceFiles) {
    if (extname(file) !== ".ts") continue;
    let source = "";
    try {
      source = await Deno.readTextFile(join(manifestDir, file));
    } catch {
      continue;
    }
    const type = extractTypeFromSource(source);
    if (!type) continue;
    if (!types.includes(type)) types.push(type);
    const methods = extractMethodKeysFromSource(source);
    methodsByType[type] = methods.length > 0
      ? methods
      : methodsByType[type] ?? [];
  }
  return { types, methodsByType };
}

/** Run `deno doc` for the declared source entrypoints. */
async function runDenoDoc(
  deps: ScoreDeps,
  manifest: Manifest,
  manifestDir: string,
): Promise<{ docJson: unknown; lintStdout: string }> {
  const runCmd = deps.run ?? run;
  const entrypoints: string[] = [];
  for (
    const file of [
      ...(manifest.models ?? []),
      ...(manifest.vaults ?? []),
      ...(manifest.reports ?? []),
      ...(manifest.datastores ?? []),
    ]
  ) {
    if (extname(file) === ".ts") entrypoints.push(join(manifestDir, file));
  }
  if (entrypoints.length === 0) return { docJson: undefined, lintStdout: "" };

  const json = await runCmd(deps.denoPath, ["doc", "--json", ...entrypoints]);
  let docJson: unknown;
  if (json.code === 0 && json.stdout.trim()) {
    try {
      docJson = JSON.parse(json.stdout);
    } catch {
      docJson = undefined;
    }
  }
  const lint = await runCmd(deps.denoPath, ["doc", "--lint", ...entrypoints]);
  // `deno doc --lint` writes diagnostics to stderr and signals failure through
  // its exit code; stdout is empty. Report the diagnostics only when the command
  // actually failed, so a clean run (which still prints "Checked N files" to
  // stderr) is not mistaken for a violation.
  const diagnostics = lint.code === 0
    ? ""
    : [lint.stderr, lint.stdout].filter((s) => s.trim().length > 0).join("\n");
  return { docJson, lintStdout: diagnostics };
}

/** Outcome of the optional `swamp extension quality` dependency-trust audit. */
interface AuditResult {
  /** True when a report was obtained (even if it reported a failure). */
  audited: boolean;
  /** True only when the audit ran and reported no blocking issues. */
  passed: boolean;
  /** Human-readable explanation of the outcome. */
  detail: string;
}

/**
 * Optionally run `swamp extension quality` for the dependency-trust signal.
 *
 * A report that runs and reports blocking issues is `audited: true, passed:
 * false` (a real fail). A report that could not be obtained at all — offline,
 * spawn failure, timeout, empty/unparseable stdout, or a response missing the
 * `dependencyTrust` field — is `audited: false`, which the scorer treats as a
 * skipped audit (partial credit) rather than a pass.
 */
async function runQualityAudit(
  deps: ScoreDeps,
  manifestPath: string,
): Promise<AuditResult> {
  if (deps.offline) {
    return { audited: false, passed: false, detail: "offline mode" };
  }
  const runCmd = deps.run ?? run;
  const res = await runCmd("swamp", [
    "extension",
    "quality",
    manifestPath,
    "--json",
  ], dirname(manifestPath));
  if (res.code === 124) {
    return {
      audited: false,
      passed: false,
      detail: "`swamp extension quality` timed out",
    };
  }
  // A non-zero exit WITH stdout still carries a report: parse it and let the
  // dependencyTrust verdict decide pass/fail. A non-zero exit with no output is
  // an unavailable audit, not a failure.
  if (res.code !== 0 && !res.stdout.trim()) {
    return {
      audited: false,
      passed: false,
      detail: "`swamp extension quality` did not return a report",
    };
  }
  if (!res.stdout.trim()) {
    return {
      audited: false,
      passed: false,
      detail: "`swamp extension quality` returned empty output",
    };
  }
  try {
    const parsed = JSON.parse(res.stdout) as {
      dependencyTrust?: { passed?: boolean; errors?: unknown[] };
      factors?: Array<{ id: string; status: string }>;
    };
    const dt = parsed.dependencyTrust;
    if (!dt) {
      return {
        audited: false,
        passed: false,
        detail: "no dependencyTrust field in the quality report",
      };
    }
    const errors = Array.isArray(dt.errors) ? dt.errors.length : 0;
    return {
      audited: true,
      passed: dt.passed === true,
      detail: dt.passed
        ? "dependency audit passed"
        : `dependency audit failed (${errors} blocking issue(s))`,
    };
  } catch {
    return {
      audited: false,
      passed: false,
      detail: "unparseable quality output",
    };
  }
}

/** Score a single manifest, performing all discovery and subprocess work. */
async function scoreManifest(
  manifestPath: string,
  deps: ScoreDeps,
): Promise<
  ScoreResult & {
    lint: { manifest: unknown; readme: unknown; reportReality: unknown };
    codeMetrics: CodeMetrics;
  }
> {
  const path = manifestPath;
  const manifestDir = dirname(path);
  const text = await Deno.readTextFile(path);
  const manifest = parseManifest(text);

  let readme = "";
  let hasReadme = true;
  try {
    readme = await Deno.readTextFile(join(manifestDir, "README.md"));
  } catch {
    hasReadme = false;
  }

  const { types, methodsByType } = await collectArtifacts(
    manifest,
    manifestDir,
  );
  const hasSetupMethod = Object.values(methodsByType).some((names) =>
    names.includes("setup")
  );
  const { docJson, lintStdout } = await runDenoDoc(deps, manifest, manifestDir);
  const audit = await runQualityAudit(deps, path);
  const definitionIssues = await definitionIssuesFor(deps, manifestDir);
  const sourceFiles = await versionSourceIssuesFor(manifest, manifestDir);
  const versionSourceIssues = lintVersionSources(sourceFiles);
  const configLifecycleIssues = lintConfigLifecycles(sourceFiles);
  const homePathIssues = lintHomePathSources(sourceFiles);
  const realityFiles: ReportRealityFile[] = [
    ...sourceFiles.map((f) => ({ path: f.path, source: f.source })),
    ...(await workflowSourcesFor(manifest, manifestDir)),
  ];
  const reportRealityIssues = lintReportRealities(realityFiles);
  const userGuidanceIssues = [
    ...lintUserGuidances(realityFiles),
    // The manifest description and the README are what a reader copies
    // commands from, so they get the command-hygiene rules too: an unrunnable
    // or unpasteable example teaches a command that does not work.
    ...lintCommandText(text, path),
    ...(readme ? lintCommandText(readme, "README.md") : []),
  ];
  const codeMetrics = await collectCodeMetrics(deps, manifest, manifestDir);

  const result = scoreExtension({
    manifest,
    manifestPath: path,
    manifestSource: text,
    readme,
    types,
    methodsByType,
    docJson,
    lintStdout,
    definitionIssues,
    versionSourceIssues,
    configLifecycleIssues,
    userGuidanceIssues,
    homePathIssues,
    depsAudited: audit.audited,
    depsPassed: audit.passed,
    depsDetail: audit.detail,
  });

  const manifestLint = lintManifest(manifest, {
    hasReadme,
    source: text,
    hasSetupMethod,
    fileExists: (rel) => {
      // Declared artifacts resolve relative to the manifest directory.
      // Skills are directories resolved under `.agents/skills/<name>`
      // (manifest-relative for `paths.base: manifest`, which is the layout this
      // extension uses).
      const candidates = [
        join(manifestDir, rel),
        join(manifestDir, ".agents", "skills", rel),
      ];
      return candidates.some((p) => {
        try {
          Deno.statSync(p);
          return true;
        } catch {
          return false;
        }
      });
    },
  });
  const readmeLint = lintReadme(readme, manifest, hasSetupMethod);

  return {
    ...result,
    lint: {
      manifest: manifestLint.issues,
      readme: readmeLint.issues,
      reportReality: reportRealityIssues,
    },
    codeMetrics,
  };
}

// ---------------------------------------------------------------------------
// Model definition
// ---------------------------------------------------------------------------

type ExecContext = {
  globalArgs: GlobalArgs;
  repoDir: string;
  logger?: {
    info: (msg: string, props?: Record<string, unknown>) => void;
    warn: (msg: string, props?: Record<string, unknown>) => void;
  };
  writeResource: (
    specName: string,
    name: string,
    data: Record<string, unknown>,
  ) => Promise<{ name: string }>;
  readModelData?: ModelContext["readModelData"];
  runModel?: ModelContext["runModel"];
};

/** Model definition for the extension documentation meta-factory. */
export const model = {
  type: "@svendowideit/meta-factory",
  version: "2026.12.18.1",
  globalArguments: GlobalArgsSchema,
  upgrades: [
    {
      toVersion: "2026.09.23.1",
      description:
        'Add the definition-config lint and the audit cross-reference. Two global arguments are added with defaults: `definitionsRoot` (".") — the directory `lintDefinitions` scans — and `auditHours` (168) — how much `swamp audit` history the creation-command check consults; 0 disables it. A second report (scoreboard) and workflow are added. Existing instances are seeded with both defaults.',
      upgradeAttributes: (old: Record<string, unknown>) => ({
        ...old,
        definitionsRoot: old.definitionsRoot ?? ".",
        auditHours: old.auditHours ?? 168,
      }),
    },
    {
      toVersion: "2026.09.25.1",
      description:
        "Add code metrics (complexity, coverage, CRAP) to every score and the summary rollup. These are reported in the score card, the rollup, and the scoreboard table; they do NOT affect the 0-100 documentation score. No schema or argument change — only new fields on the written resources.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.10.02.1",
      description:
        "Attach test-factory acceptance-test coverage to every score and the " +
        "rollup: how many of a manifest's documented `swamp …` commands, and " +
        "how many of the shipped methods and workflows, the candidate's " +
        "`test-factory.yaml` exercises. Coverage is read from an existing " +
        "@svendowideit/test-factory `coverage` resource, or computed by calling " +
        "its `checkCoverage` method when none exists; it is reported in the " +
        "score card, the checkAll rollup, and the scoreboard, and never affects " +
        "the documentation score. Three new global arguments are added with " +
        'defaults: `testCoverage` (true), `testFactoryModel` ("test-factory"), ' +
        'and `testFactoryType` ("@svendowideit/test-factory").',
      upgradeAttributes: (old: Record<string, unknown>) => ({
        ...old,
        testCoverage: old.testCoverage ?? true,
        testFactoryModel: old.testFactoryModel ?? "test-factory",
        testFactoryType: old.testFactoryType ?? "@svendowideit/test-factory",
      }),
    },
    {
      toVersion: "2026.10.10.1",
      description:
        "Adds the upgrade-workflow requirement: every extension must document a " +
        "single upgrade workflow in a new `## Upgrade` README section (a `swamp " +
        "workflow run <name>-upgrade` command, or a statement that it installs " +
        "nothing on the host so `swamp extension update` is the whole upgrade) " +
        "and an `UPGRADE` section in the manifest manual. The rubric gains an " +
        "`upgrade` check (5 points); README now requires the `## Upgrade` " +
        "section, the manifest manual now requires `UPGRADE`, and the weights " +
        "of format/examples/explain/packaging/symbols/creation were trimmed to " +
        "keep the maximum at 100. Schema is additive — no global arguments " +
        "change, existing models upgrade with no action beyond re-running a " +
        "score.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.10.10.2",
      description:
        "Adds a `version-source` check (3→2 points after this release's " +
        "rebalance): a method that needs the extension version must read it " +
        "from the bundled manifest.yaml, not from the model's own schema " +
        "`version` (the model-type / schema version) or the model instance's " +
        "`version` — a legitimate type-version use is exempted " +
        "with `// meta-factory-ignore version-source: <reason>`. Also adds the " +
        "config-lifecycle contract: a new `setup` README section and `SETUP` " +
        "manifest element (5 points, `setup` check) required only when an " +
        "extension ships a `setup` method, plus a `config-lifecycle` check " +
        "(5 points) fed by the new `config-lifecycle-lint.ts` — a " +
        "`setup`-shipping extension must persist partial config, read " +
        "existing/shared config back before asking, and reuse another model's " +
        "saved config, exemptible with " +
        "`// meta-factory-ignore config-lifecycle: <reason>`. Weights were " +
        "rebalanced (manual 8→7, order 5→4, noMethods 5→4, examples/explain " +
        "4→3, sections 6→7, coverage 5→4, creation 4→3, versionSource 3→2, " +
        "symbols 4→3, fasttypes 3→2, deps 3→2) to fund setup+config-lifecycle " +
        "and keep the maximum at 100. It further adds a report-reality contract " +
        "(`report-reality-lint.ts`, reported as `reportReality` on the score " +
        "resource): reported information must be verified actual state, not " +
        "intended state — a setup/upgrade `catch` that logs but does not fail is " +
        "`failure-swallowed`, an `allowFailure: true` step a later step depends " +
        "on with `condition: completed/always` is `prerequisite-allow-failure`, " +
        "and success claims without verification / long-lived changes without a " +
        "time-to-ready are warned (`claim-without-verification`, `eta-missing`); " +
        "the `## Setup` README section must document the verified-reality " +
        "behaviour. These are reported, not scored, to avoid false positives on " +
        "legitimate optional-failure handling. Schema is additive — no global " +
        "arguments change.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.10.23.1",
      description:
        "Honour SWAMP_HOME when resolving the bundled Deno path fallback " +
        "(previously always HOME/.swamp/deno/deno).",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.11.08.1",
      description:
        "Add the scored `user-guidance` check (5 points): every user-facing " +
        "command must be copy-and-paste ready, so model source or workflow " +
        "YAML that tells the user to substitute an angle-bracket placeholder " +
        "(e.g. `systemctl --user status <serve-unit>`) now fails. The new " +
        "`user-guidance-lint.ts` reports each occurrence as " +
        "`substitution-placeholder` on the score resource, exemptible with " +
        "`// meta-factory-ignore user-guidance: <reason>`. Weights were " +
        "rebalanced (substance 3→2, packaging/metadata/artifacts/coverage " +
        "4→3) to fund it and keep the maximum at 100. Schema is additive — no " +
        "global arguments change.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.11.09.1",
      description:
        "Requires one lifecycle workflow instead of a separate install and " +
        "upgrade: a new `single-entrypoint` check (5 points) fails an " +
        "extension that declares both `<name>-install` and `<name>-upgrade`, " +
        "and requires the single surviving workflow to be documented as " +
        "installing when the target is absent and upgrading when it is " +
        "present (`describesInstallOrUpgrade`, or the no-host-artifacts " +
        "exemption). `install` goes 13 → 10 and `upgrade` 5 → 3 so the " +
        "maximum stays 100. Additive: no global arguments or resource shapes " +
        "change, existing models upgrade with no action beyond re-scoring.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.11.27.1",
      description:
        "The guidance gate now also judges the commands a reader copies out " +
        "of the manifest description and the README. New documentation rules " +
        "in `user-guidance-lint.ts` (`lintCommandText`): `invalid-argv`, " +
        "`broken-continuation` and `split-quote` are errors, and " +
        "`unpasteable-line` (a command past 72 characters, which a wrapping " +
        "terminal turns into a broken command) is a warning. They are reported " +
        "through the existing `user-guidance` check, so no weight changes and " +
        "the maximum stays 100. Additive: no global arguments or resource " +
        "shapes change.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.15.1",
      description:
        "Accepts the canonical `swamp behavior run` spelling wherever the rubric read only the legacy `swamp model … method run`: the manifest `run` element, the README `## Setup` invocation signal, and the config-lifecycle scan. Slow-type diagnostics are now reported instead of failing a check that carries no weight, so the card can no longer show a permanent ❌ worth nothing. Tests for each. No global arguments or resource shapes change.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.18.1",
      description:
        "Counts the canonical `swamp behavior run …` spelling as a documented example. The example extractor matched only `swamp model|workflow|extension|vault|report|data|serve|auth`, so a manifest whose RUN section used the current spelling scored as if it showed no runnable command at all — an extension with three real examples was marked two of three, and its manifest could never reach a full examples score. Both spellings are extracted now, and a unit test covers each. No global arguments or resource shapes change.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
  ],
  resources: {
    score: {
      description: "Documentation score for a single extension manifest",
      schema: ScoreSchema,
      lifetime: "infinite",
      garbageCollection: 20,
    },
    summary: {
      description: "Rollup across every extension scored by checkAll",
      schema: SummarySchema,
      lifetime: "30d",
      garbageCollection: 10,
    },
    definitions: {
      description:
        "Creation-command lint for model/workflow/vault definition configs",
      schema: DefinitionsSchema,
      lifetime: "30d",
      garbageCollection: 10,
    },
  },
  methods: {
    check: {
      description:
        "Score one extension manifest (0–100) and write the breakdown",
      arguments: CheckArgsSchema,
      execute: async (
        args: z.infer<typeof CheckArgsSchema> & { _run?: RunFn },
        context: ExecContext,
      ): Promise<{ dataHandles: [{ name: string }] }> => {
        const deps: ScoreDeps = {
          denoPath: await resolveDenoPath(args._run),
          offline: args.offline ?? context.globalArgs.offline,
          definitionsRoot: resolve(
            context.repoDir,
            context.globalArgs.definitionsRoot ?? ".",
          ),
          auditHours: context.globalArgs.auditHours ?? 0,
          run: args._run,
          testCoverage: context.globalArgs.testCoverage,
          testFactoryModel: context.globalArgs.testFactoryModel,
          testFactoryType: context.globalArgs.testFactoryType,
        };
        const path = absManifest(args.manifest, context.repoDir);
        context.logger?.info("Scoring {path}", { path });
        const result = await scoreManifest(path, deps);
        const wellDocumented = result.score >= context.globalArgs.threshold;
        const coverage = await testCoverageFor(
          deps,
          context,
          path,
          await manifestVersion(path),
        );

        const handle = await context.writeResource(
          "score",
          scoreInstanceName(context.repoDir, path),
          scoreResource(result, wellDocumented, coverage),
        );
        context.logger?.info("Score {score}/100 ({grade}) for {name}", {
          score: result.score,
          grade: result.grade,
          name: result.name,
        });
        return { dataHandles: [handle] };
      },
    },

    checkAll: {
      description:
        "Discover and score every extension manifest under the root; write a summary rollup",
      arguments: CheckAllArgsSchema,
      execute: async (
        args: z.infer<typeof CheckAllArgsSchema> & { _run?: RunFn },
        context: ExecContext,
      ): Promise<{ dataHandles: Array<{ name: string }> }> => {
        const deps: ScoreDeps = {
          denoPath: await resolveDenoPath(args._run),
          offline: args.offline ?? context.globalArgs.offline,
          definitionsRoot: resolve(
            context.repoDir,
            context.globalArgs.definitionsRoot ?? ".",
          ),
          auditHours: context.globalArgs.auditHours ?? 0,
          run: args._run,
          testCoverage: context.globalArgs.testCoverage,
          testFactoryModel: context.globalArgs.testFactoryModel,
          testFactoryType: context.globalArgs.testFactoryType,
        };
        const root = resolve(context.repoDir, context.globalArgs.root);
        const entries: ManifestEntry[] = args.manifest
          ? [{
            path: absManifest(args.manifest, context.repoDir),
            dir: dirname(absManifest(args.manifest, context.repoDir)),
            relative: args.manifest,
          }]
          : await discoverEntries(
            args.gitOnly,
            args._run ?? run,
            root,
          );

        if (entries.length === 0) {
          throw new Error(
            args.gitOnly
              ? `No git-tracked manifest.yaml found under ${root}`
              : `No manifest.yaml found under ${root}`,
          );
        }

        const handles: Array<{ name: string }> = [];
        const scores: Array<{
          name: string;
          manifest: string;
          score: number;
          grade: string;
          topIssues: string[];
          codeMetrics: CodeMetrics;
          testCoverage: TestCoverage | null;
        }> = [];

        for (const entry of entries) {
          const result = await scoreManifest(entry.path, deps);
          const wellDocumented = result.score >= context.globalArgs.threshold;
          const coverage = await testCoverageFor(
            deps,
            context,
            entry.path,
            await manifestVersion(entry.path),
          );
          const handle = await context.writeResource(
            "score",
            scoreInstanceName(context.repoDir, entry.path),
            scoreResource(result, wellDocumented, coverage),
          );
          handles.push(handle);
          scores.push({
            name: result.name,
            manifest: result.manifest,
            score: result.score,
            grade: result.grade,
            topIssues: result.nextActions.slice(0, 3),
            codeMetrics: result.codeMetrics,
            testCoverage: coverage,
          });
          context.logger?.info("{name}: {score}/100 ({grade})", {
            name: result.name,
            score: result.score,
            grade: result.grade,
          });
        }

        if (args.writeSummary) {
          const average = Math.round(
            scores.reduce((s, x) => s + x.score, 0) / scores.length,
          );
          const below = scores.filter(
            (s) => s.score < context.globalArgs.threshold,
          );
          const summaryHandle = await context.writeResource(
            "summary",
            "rollup",
            {
              root,
              threshold: context.globalArgs.threshold,
              count: scores.length,
              averageScore: average,
              passCount: scores.length - below.length,
              failCount: below.length,
              belowThreshold: below.map((s) => ({
                name: s.name,
                manifest: s.manifest,
                score: s.score,
                topIssues: s.topIssues,
              })),
              scores: scores.map((s) => ({
                name: s.name,
                manifest: s.manifest,
                score: s.score,
                grade: s.grade,
                codeMetrics: s.codeMetrics,
                testCoverage: s.testCoverage,
              })),
              checkedAt: new Date().toISOString(),
            },
          );
          handles.push(summaryHandle);
          context.logger?.info(
            "Scored {count} extension(s): average {avg}/100, {fail} below threshold {t}",
            {
              count: scores.length,
              avg: average,
              fail: below.length,
              t: context.globalArgs.threshold,
            },
          );
        }

        return { dataHandles: handles };
      },
    },

    scaffold: {
      description:
        "Write a contract-conformant README skeleton next to a manifest",
      arguments: ScaffoldArgsSchema,
      execute: async (
        args: z.infer<typeof ScaffoldArgsSchema>,
        context: ExecContext,
      ): Promise<{ dataHandles: [] }> => {
        const path = absManifest(args.manifest, context.repoDir);
        const manifest = parseManifest(await Deno.readTextFile(path));
        const target = join(dirname(path), "README.md");
        const exists = await Deno.stat(target).then(() => true).catch(() =>
          false
        );
        if (exists && !args.force) {
          throw new Error(
            `${target} already exists — pass force=true to overwrite`,
          );
        }
        await Deno.writeTextFile(target, renderReadmeTemplate(manifest));
        context.logger?.info("Wrote README scaffold to {target}", { target });
        // Scaffolding writes no `score` resource: the README is unwritten, so
        // any score would be a misleading placeholder. Run `check` once the
        // README has real content.
        return { dataHandles: [] };
      },
    },

    lintDefinitions: {
      description:
        "Check model/workflow/vault definition configs were created by swamp creation commands, not hand-written or copied",
      arguments: LintDefinitionsArgsSchema,
      execute: async (
        args: z.infer<typeof LintDefinitionsArgsSchema> & { _run?: RunFn },
        context: ExecContext,
      ): Promise<{ dataHandles: [{ name: string }] }> => {
        const root = resolve(
          context.repoDir,
          args.scanRoot ?? context.globalArgs.definitionsRoot ?? ".",
        );
        const audit = await runAuditTimeline(
          args._run ?? run,
          args.auditHours ?? context.globalArgs.auditHours ?? 0,
          root,
        );
        const scan = await lintDefinitions(root, { audit });
        const errorCount =
          scan.issues.filter((i) => i.severity === "error").length;
        const warningCount =
          scan.issues.filter((i) => i.severity === "warning").length;
        const handle = await context.writeResource("definitions", "repo", {
          root,
          scanned: scan.scanned,
          errorCount,
          warningCount,
          auditAvailable: audit.available,
          auditHours: audit.hours,
          confirmedCount: scan.definitions.filter((d) =>
            d.createConfirmed === true
          )
            .length,
          definitions: scan.definitions.map((d) => ({
            path: d.path,
            kind: d.kind,
            name: d.name,
            id: d.id,
            expectedCommand: d.expectedCommand,
            ok: d.ok,
            createConfirmed: d.createConfirmed,
          })),
          issues: scan.issues,
          checkedAt: new Date().toISOString(),
        });
        context.logger?.info(
          "Scanned {scanned} definition config(s): {errors} error(s), {warnings} warning(s), {confirmed} confirmed by audit",
          {
            scanned: scan.scanned,
            errors: errorCount,
            warnings: warningCount,
            confirmed:
              scan.definitions.filter((d) => d.createConfirmed === true).length,
          },
        );
        return { dataHandles: [handle] };
      },
    },

    installSkill: {
      description:
        "Install or refresh the bundled skill into project and/or global skill directories",
      arguments: InstallSkillArgsSchema,
      execute: async (
        args: z.infer<typeof InstallSkillArgsSchema>,
        context: ExecContext,
      ): Promise<{ dataHandles: [] }> => {
        const skillName = context.globalArgs.skillName;
        const home = Deno.env.get("HOME") ?? "";
        const targets: string[] = [];
        if (args.target === "project" || args.target === "both") {
          targets.push(join(context.repoDir, ".agents", "skills", skillName));
        }
        if (args.target === "global" || args.target === "both") {
          targets.push(join(home, ".agents", "skills", skillName));
        }

        // Bundled skill files are readable via the extension's own directory.
        const sourceDir = await resolveBundledSkillDir(
          context.repoDir,
          skillName,
        );
        for (const target of targets) {
          await copyDir(sourceDir, target, args.force);
          context.logger?.info("Installed skill to {target}", { target });
        }
        // Installing a skill is not a documentation score — no `summary` is
        // written, so it cannot be confused with a real checkAll rollup.
        return { dataHandles: [] };
      },
    },
  },
  reports: ["@svendowideit/meta-factory-report"],
};

// ---------------------------------------------------------------------------
// Filesystem helpers
// ---------------------------------------------------------------------------

function relativeTo(root: string, path: string): string {
  const r = resolve(root);
  const p = resolve(path);
  return p.startsWith(r) ? p.slice(r.length + 1) : p;
}

/** Recursively copy a directory, creating parents as needed. */
async function copyDir(
  src: string,
  dest: string,
  force: boolean,
): Promise<void> {
  await Deno.mkdir(dest, { recursive: true });
  for await (const entry of Deno.readDir(src)) {
    const s = join(src, entry.name);
    const d = join(dest, entry.name);
    if (entry.isDirectory) {
      await copyDir(s, d, force);
    } else if (entry.isFile) {
      if (!force) {
        const exists = await Deno.stat(d).then(() => true).catch(() => false);
        if (exists) continue;
      }
      await Deno.copyFile(s, d);
    }
  }
}

/**
 * Locate the bundled skill directory.
 *
 * Skills live under `<extension dir>/.agents/skills/<name>/`. For a pulled
 * extension swamp installs them automatically, so this method only needs the
 * source layout; the search walks the repo's `extensions/` tree for a matching
 * manifest and checks the manifest-relative skill path.
 */
async function resolveBundledSkillDir(
  repoDir: string,
  skillName: string,
): Promise<string> {
  const extensionsRoot = join(repoDir, "extensions");
  for (const entry of await discoverManifests(extensionsRoot)) {
    const candidate = join(entry.dir, ".agents", "skills", skillName);
    const ok = await Deno.stat(join(candidate, "SKILL.md"))
      .then(() => true)
      .catch(() => false);
    if (ok) return candidate;
  }
  throw new Error(
    `Bundled skill "${skillName}" not found under ${extensionsRoot}. ` +
      `Expected <extension dir>/.agents/skills/${skillName}/SKILL.md.`,
  );
}
