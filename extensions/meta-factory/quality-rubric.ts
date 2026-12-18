/**
 * Deterministic documentation scorer and contract for swamp extensions.
 *
 * `@svendowideit/meta-factory` exists to enforce one guiding principle:
 * **the published manifest plus README must be enough for a user or agent to
 * easily learn how to do everything the published extension does.**
 *
 * This module implements that principle as a machine-readable contract on the
 * manifest/README pair, then scores a manifest + README against it. It is a
 * superset of the Swamp Club published rubric (README, license, symbols, fast
 * types, description, platforms, repository, dependencies) with explicit
 * documentation sections (what-it-does, install, config, examples, details).
 *
 * Every check is pure: manifests are parsed from YAML text and the README from
 * markdown text, so the scorer runs offline with no network and is fully unit
 * testable. The one optional network check (`deps-audited`) is only attempted
 * when `offline: false`, and degrades to a `partial` status otherwise.
 *
 * @module
 */

import { parse as parseYaml } from "jsr:@std/yaml@1.3.0";

// ---------------------------------------------------------------------------
// Canonical section model
// ---------------------------------------------------------------------------

/** A required README section the contract looks for. */
export interface SectionSpec {
  /** Stable id used in scores, reports, and templates. */
  id: string;
  /** Canonical `## Heading` text. */
  heading: string;
  /** Points earned when the section is present and substantive. */
  points: number;
  /** Human-readable description of what belongs in the section. */
  description: string;
  /** Lowercased heading aliases accepted in place of the canonical heading. */
  aliases?: string[];
}

/**
 * The canonical, visible README sections — the "how to do everything" spine.
 *
 * Order here is the order they should appear in a README. `examples` is the
 * only section that may legitimately be absent (an extension with no
 * configurable options has nothing to exemplify).
 */
export const SECTIONS: SectionSpec[] = [
  {
    id: "what",
    heading: "What it does",
    points: 1,
    description:
      "One short paragraph: the problem solved, who it is for, and the side effects.",
    aliases: ["what it does", "what this does", "overview", "about", "purpose"],
  },
  {
    id: "install",
    heading: "Install",
    points: 1,
    description: "The exact `swamp extension pull …` command.",
    aliases: ["install", "installation", "installing"],
  },
  {
    id: "config",
    heading: "Configuration",
    points: 1,
    description:
      "A table of every global argument — name, type, default, and meaning.",
    aliases: [
      "configuration",
      "config",
      "global arguments",
      "configuration options",
    ],
  },
  {
    id: "setup",
    heading: "Setup",
    points: 1,
    description:
      "The setup method and the config lifecycle: what config was detected or reused, how to change it, that partial config is persisted, and how capabilities enable progressively. Optional for extensions with no configurable options.",
    aliases: [
      "setup",
      "configure the model",
      "config lifecycle",
      "getting configured",
    ],
  },
  {
    id: "examples",
    heading: "Examples",
    points: 1,
    description:
      "Fenced commands showing the options in use. Optional for extensions with no configurable options.",
    aliases: ["examples", "usage", "quick start", "quickstart", "example"],
  },
  {
    id: "upgrade",
    heading: "Upgrade",
    points: 1,
    description:
      "The single upgrade workflow: what it automates, what it prompts for, and how to run it.",
    aliases: [
      "upgrade",
      "upgrading",
      "updates",
      "updating",
      "how to upgrade",
    ],
  },
  {
    id: "details",
    heading: "Details",
    points: 1,
    description:
      "Models, methods, resources, and any extension-specific caveats.",
    aliases: ["details", "model type", "api", "reference", "models", "methods"],
  },
];

/** A required element the manifest `description:` must contain. */
export interface ManualElement {
  /** Stable id used in reports. */
  id: string;
  /** What the element must tell the reader. */
  label: string;
  /** Regex that detects the element in the description text. */
  pattern: RegExp;
  /** Canonical position in the manual (lower is earlier). */
  order: number;
  /** Regex that detects the element's section heading line. */
  heading: RegExp;
  /** Short name of the canonical heading, for messages. */
  headingName: string;
}

/**
 * The canonical order of the manual's sections, most important first.
 *
 * A reader wants, in order: a short pitch for why they should be interested,
 * how to get it (ideally one step), how to configure its options, and what it
 * installs on the host. There is deliberately **no methods section** here:
 * swamp-club generates a formatted method reference from the manifest at
 * publish time, so listing methods in the description is redundant noise.
 */
export const MANUAL_ORDER: string[] = [
  "decide",
  "install",
  "dependencies",
  "run",
  "configure",
  "setup",
  "upgrade",
  "installs",
];

/**
 * The mandatory elements of the manifest `description:`.
 *
 * The description is the *user-facing manual*: the published manifest alone
 * must be enough to decide whether to be interested, get the extension (in one
 * step), configure its options, run it, and know what it installs. The method
 * reference is **not** written here — swamp-club generates a formatted version
 * from the manifest at publish time (the README carries it for extenders).
 */
export const MANUAL_ELEMENTS: ManualElement[] = [
  {
    id: "decide",
    order: 0,
    headingName: "WHAT IT DOES",
    label:
      "a short pitch — the problem it solves and why it is the better option",
    pattern:
      /(does|solves?|helps?|lets? you|enables?|makes?|automates?|replaces?|better|instead of)/i,
    heading: /^\s*(what it does|overview|why|what it is|the problem)\s*:?\s*$/i,
  },
  {
    id: "install",
    order: 1,
    headingName: "INSTALL",
    label: "how to get it (`swamp extension pull …`)",
    pattern: /swamp extension (pull|install)/i,
    heading: /^\s*(install|installation|install it|getting started)\s*:?\s*$/i,
  },
  {
    id: "dependencies",
    order: 2,
    headingName: "DEPENDENCIES",
    label: "its dependencies (or that it has none)",
    pattern:
      /dependenc|self-contained|no other extension|requires? [@a-z0-9_-]+\/[a-z0-9_-]+/i,
    heading: /^\s*(dependencies|requirements|prerequisites|depends)\s*:?\s*$/i,
  },
  {
    id: "run",
    order: 3,
    headingName: "RUN",
    label: "how to run it (a `swamp …` command)",
    pattern:
      /swamp\s+(behavior (run|create)|workflow run|model method run|model @|model create|vault (create|put|get|read-secret|list-keys)|report (run|get)|data (get|query)|datastore setup)/i,
    heading:
      /^\s*(run|usage|getting started|quick start|use it|how to run)\s*:?\s*$/i,
  },
  {
    id: "configure",
    order: 4,
    headingName: "CONFIGURE",
    label: "how to configure its optional parts",
    pattern: /configur|global[- ]arg|optional|--input/i,
    heading:
      /^\s*(configure|configuration|options|settings|global arguments)\s*:?\s*$/i,
  },
  {
    id: "setup",
    order: 5,
    headingName: "SETUP",
    label:
      "how to run the setup method — it detects/reuses config, persists partial values, and enables capabilities progressively",
    pattern:
      /\bsetup\b[\s\S]{0,240}?\b(detect\w*|discover\w*|reus\w*|re-?use|persist\w*|saved?|existing|pre-?existing|progress\w*|enable[sd]?|approv\w*|apply|reads?\b)/i,
    heading: /^\s*(setup|config lifecycle|configuration lifecycle)\s*:?\s*$/i,
  },
  {
    id: "upgrade",
    order: 6,
    headingName: "UPGRADE",
    label:
      "how to upgrade an existing install — one workflow that automates it",
    pattern:
      /\bupgrad\w*\b[\s\S]{0,240}?\b(workflow|automat\w*|rebuild\w*|re-?run|prompt\w*|suspend\w*|resume\w*|idempotent|in[ -]place)\b|\b(workflow|automat\w*|rebuild\w*|re-?run|prompt\w*|suspend\w*|resume\w*)\b[\s\S]{0,120}?\bupgrad\w*\b/i,
    heading: /^\s*(upgrad(e|ing)|updates?|updating|how to upgrade)\s*:?\s*$/i,
  },
  {
    id: "installs",
    order: 7,
    headingName: "WHAT IT INSTALLS",
    label:
      "what it installs on the host — services, triggers, webhooks (or none)",
    pattern:
      /trigger|schedule|cron|webhook|systemd|service|daemon|installs? no|nothing/i,
    heading:
      /^\s*(what it installs|installs|side effects|what gets installed)\s*:?\s*$/i,
  },
];

/**
 * Headings that introduce a hand-written method list in the manifest
 * `description:`. These are rejected: swamp-club generates a formatted method
 * reference at publish time, so a `METHODS` section in the manifest duplicates
 * it poorly.
 */
export const METHODS_HEADING =
  /^\s*(methods?|method reference|reference|api|models and methods|commands|what it ships|what'?s inside)\s*:?\s*$/i;

/** Points budget per check family; also the denominator of the score. */
export const WEIGHTS = {
  /** Manifest `name:` and a substantive description. */
  manifest: 4,
  /** `WHAT IT DOES` is a short pitch, not a method dump. */
  pitch: 5,
  /** Manifest description covers every manual element. */
  manual: 7,
  /** Manual sections appear in priority order (installs last). */
  order: 4,
  /** The manifest omits a hand-written methods section. */
  noMethods: 4,
  /** Getting the extension is a single step (a multi-step install loses 10%). */
  install: 10,
  /** Manifest description is well-spaced and readable. */
  format: 4,
  /** Manifest/README carry functional, runnable examples. */
  examples: 3,
  /** Each example command says why/when to run it. */
  explain: 3,
  /** README required-section contract (one point per canonical section). */
  sections: 7,
  /** The README documents the setup method and the config-lifecycle story. */
  setup: 5,
  /** Minimum README substance (length + code blocks + table). */
  substance: 2,
  /** Packaging of README/LICENSE via `additionalFiles:`. */
  packaging: 3,
  /** Manifest metadata: platforms, repository, license. */
  metadata: 3,
  /** Manifest declares at least one shipped artifact. */
  artifacts: 3,
  /** The README documents a single upgrade workflow. */
  upgrade: 3,
  /** One workflow installs and upgrades — never a separate install/upgrade pair. */
  singleEntrypoint: 5,
  /** The README actually explains every declared model and method. */
  coverage: 3,
  /** User-facing commands are copy-paste ready, with no placeholders. */
  userGuidance: 5,
  /** Definition configs were generated by swamp creation commands, not copied. */
  creation: 3,
  /** The extension version is read from manifest.yaml, not the model's own. */
  versionSource: 2,
  /** Config is persisted, read back, and reused (never re-asked). */
  configLifecycle: 5,
  /** Source JSDoc coverage via `deno doc --json`. */
  symbols: 3,
  /**
   * `deno doc --lint` fast-type cleanliness. Reported, not scored: a zero
   * weight means a diagnostic cannot move the total, so `checkFastTypes`
   * prints what it found instead of failing a gate nobody can close.
   */
  fasttypes: 0,
  homePaths: 2,
  /** Dependency trust audit (partial when offline). */
  deps: 2,
} as const;

/** Sum of all weights — the maximum possible score. */
export const MAX_SCORE: number = Object.values(WEIGHTS).reduce<number>(
  (a, b) => a + b,
  0,
);

// ---------------------------------------------------------------------------
// Scoring types
// ---------------------------------------------------------------------------

/** Result of a single named check. */
export interface CheckResult {
  /** Stable check id. */
  id: string;
  /** What the check verifies. */
  label: string;
  /** Points earned. */
  earned: number;
  /** Points available. */
  max: number;
  /** `pass`, `partial`, or `fail`. */
  status: "pass" | "partial" | "fail";
  /** Actionable explanation when not a clean pass. */
  note?: string;
}

/** A per-method documentation coverage row. */
export interface MethodCoverage {
  /** Model type the method belongs to, or `null` for a manual declaration. */
  type: string | null;
  /** Method name. */
  name: string;
  /** Whether the README names it. */
  documented: boolean;
}

/** A discovered model + method pair. */
export interface Artifact {
  /** Declared model type (from `swamp model type describe`). */
  type?: string;
  /** Filename declared in the manifest. */
  file: string;
}

/** Full result of scoring one extension. */
export interface ScoreResult {
  /** Extension name from the manifest. */
  name: string;
  /** Manifest path scored. */
  manifest: string;
  /** Weighted score, 0–100. */
  score: number;
  /** Letter grade derived from `score`. */
  grade: string;
  /** Points earned, out of `MAX_SCORE`. */
  earned: number;
  /** Maximum points (`MAX_SCORE`). */
  earnedMax: number;
  /** Every check, in report order. */
  checks: CheckResult[];
  /** Per-method documentation coverage. */
  coverage: MethodCoverage[];
  /** Runnable example commands found in the manifest and README. */
  examples: FoundExample[];
  /** Manifest keys that were absent. */
  missing: string[];
  /** Actionable follow-ups derived from failing checks. */
  nextActions: string[];
  /** Definition-config issues (creation-command rule), for the report. */
  definitionIssues: DefinitionIssueSummary[];
  /** Config-lifecycle issues (persist/read-back/reuse rule), for the report. */
  configLifecycleIssues: ConfigLifecycleIssueSummary[];
  /** User-guidance issues (copy-paste placeholders), for the report. */
  userGuidanceIssues: UserGuidanceIssueSummary[];
  /** Home-path issues, for the report. */
  homePathIssues: HomePathIssueSummary[];
}

/** Parsed manifest shape (loosely typed — manifests are user input). */
export interface Manifest {
  name?: string;
  version?: string;
  description?: string;
  repository?: string;
  homepage?: string;
  license?: string;
  additionalFiles?: string[];
  binaries?: string[];
  models?: string[];
  vaults?: string[];
  datastores?: string[];
  reports?: string[];
  workflows?: string[];
  skills?: string[];
  platforms?: unknown;
  paths?: { base?: string };
}

// ---------------------------------------------------------------------------
// Parsing helpers
// ---------------------------------------------------------------------------

/** Parse manifest YAML text into a typed `Manifest`. */
export function parseManifest(text: string): Manifest {
  const raw = parseYaml(text);
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("manifest.yaml did not parse to an object");
  }
  return raw as Manifest;
}

/** All artifact filenames declared by a manifest, across every content type. */
export function declaredArtifactFiles(m: Manifest): string[] {
  const lists = [
    m.models,
    m.vaults,
    m.datastores,
    m.reports,
    m.workflows,
    m.skills,
  ];
  const out: string[] = [];
  for (const list of lists) {
    if (Array.isArray(list)) {
      for (const item of list) {
        if (typeof item === "string") out.push(item);
      }
    }
  }
  return out;
}

/** Count fenced code blocks in markdown (` ``` ` or `~~~`). */
export function countCodeBlocks(md: string): number {
  const fences = md.match(/^(```|~~~)/gm);
  return fences ? Math.floor(fences.length / 2) : 0;
}

/** Lowercased text of every `## ` heading in the README. */
export function readmeHeadings(md: string): string[] {
  const out: string[] = [];
  for (const line of md.split("\n")) {
    const m = line.match(/^#{1,6}\s+(.*?)\s*$/);
    if (m) out.push(m[1].toLowerCase().trim());
  }
  return out;
}

/**
 * Return the body of the README section matching `spec`, or `null`.
 *
 * A section runs from its heading to the next heading of equal or higher
 * level. Matching is by canonical heading or any alias.
 */
export function sectionBody(md: string, spec: SectionSpec): string | null {
  const names = new Set([spec.heading.toLowerCase(), ...(spec.aliases ?? [])]);
  const lines = md.split("\n");

  // Track fenced code blocks so `# comment` lines inside a fence are never
  // mistaken for markdown headings.
  const inFence: boolean[] = [];
  let fence = false;
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) {
      inFence.push(true);
      fence = !fence;
      continue;
    }
    inFence.push(fence);
  }

  let start = -1;
  let level = 0;
  for (let i = 0; i < lines.length; i++) {
    if (inFence[i]) continue;
    const m = lines[i].match(/^(#{1,6})\s+(.*?)\s*$/);
    if (!m) continue;
    if (names.has(m[2].toLowerCase().trim())) {
      start = i + 1;
      level = m[1].length;
      break;
    }
  }
  if (start < 0) return null;
  const body: string[] = [];
  for (let i = start; i < lines.length; i++) {
    if (!inFence[i]) {
      const m = lines[i].match(/^(#{1,6})\s+/);
      if (m && m[1].length <= level) break;
    }
    body.push(lines[i]);
  }
  return body.join("\n").trim();
}

/** Whether a section body is present and substantive. */
export function sectionPresent(md: string, spec: SectionSpec): boolean {
  const body = sectionBody(md, spec);
  if (body === null) return false;
  // A heading with no body is not a documented section.
  return body.replace(/[\s\-|:]/g, "").length >= 10;
}

/**
 * Whether the README exposes a configurable surface: a `## Configuration`
 * section that actually lists at least one option — a table data row, or an
 * explicit `--input` / global-argument mention.
 *
 * The `## Setup` and `## Examples` sections are required only when this is
 * true; an extension with nothing to configure has nothing to set up or
 * exemplify, so both are credited automatically.
 */
export function configurableSurface(md: string): boolean {
  const spec = SECTIONS.find((s) => s.id === "config")!;
  const body = sectionBody(md, spec);
  if (body === null) return false;

  const lines = body.split("\n");
  let seenSeparator = false;
  for (const line of lines) {
    if (/^\s*\|[\s:|-]+\|\s*$/.test(line)) {
      seenSeparator = true;
      continue;
    }
    if (seenSeparator && /^\s*\|/.test(line)) {
      const cells = line.trim().replace(/^\||\|$/g, "").split("|")
        .map((c) => c.trim());
      if (cells.length >= 2) return true;
    }
  }
  return /--input\s+\w|global[- ]arg|`\w+Arg`/i.test(body);
}

// ---------------------------------------------------------------------------
// Individual checks
// ---------------------------------------------------------------------------

function clamp(n: number, max: number): number {
  return Math.max(0, Math.min(max, n));
}

function status(earned: number, max: number): CheckResult["status"] {
  if (earned >= max) return "pass";
  if (earned <= 0) return "fail";
  return "partial";
}

/** Manifest quality: name present/sane and description substantive. */
export function checkManifest(m: Manifest): CheckResult {
  const notes: string[] = [];
  const name = m.name ?? "";
  const nameOk = /^@[a-z0-9_-]+\/[a-z0-9_-]+$/.test(name);
  // Points are evenly split: 2 for the name, 2 for a non-placeholder
  // description. The *completeness* of the description is scored separately by
  // `checkManual`.
  const half = WEIGHTS.manifest / 2;
  const earned = nameOk ? half : 0;
  if (!nameOk) notes.push("`name:` should be `@collective/name` (lowercase)");

  const desc = (m.description ?? "").trim();
  const placeholders = /^(todo|tbd|n\/?a|none|-+|\.*)$/i;
  if (desc.length > 0 && !placeholders.test(desc)) {
    return {
      id: "manifest",
      label: "Manifest name and description",
      earned: half * 2,
      max: WEIGHTS.manifest,
      status: "pass",
    };
  }
  notes.push("`description:` is empty or a placeholder");

  return {
    id: "manifest",
    label: "Manifest name and description",
    earned,
    max: WEIGHTS.manifest,
    status: status(earned, WEIGHTS.manifest),
    note: notes.join("; "),
  };
}

/**
 * Score the manifest `description:` as a complete user manual.
 *
 * The published manifest alone must let a user decide whether to pull the
 * extension, install it and its dependencies, run it, understand what it
 * installs (services, triggers, webhooks), and configure its optional parts.
 * Each {@link MANUAL_ELEMENTS} entry that appears earns an equal share.
 *
 * The `setup` element is required only when the extension ships a `setup`
 * method (`hasSetupMethod`); an extension that manages no configuration has
 * nothing to document there.
 */
export function checkManual(m: Manifest, hasSetupMethod = true): CheckResult {
  const desc = (m.description ?? "").trim();
  const max = WEIGHTS.manual;
  const required = hasSetupMethod
    ? MANUAL_ELEMENTS
    : MANUAL_ELEMENTS.filter((el) => el.id !== "setup");
  if (desc.length === 0) {
    return {
      id: "manual",
      label: "Manifest description is a complete user manual",
      earned: 0,
      max,
      status: "fail",
      note:
        "`description:` is empty — add the decide/install/run/configure manual",
    };
  }
  const missing = required.filter((el) => !el.pattern.test(desc));
  const per = max / required.length;
  const earned = Math.round((required.length - missing.length) * per);
  const tooShort = desc.length < 300;
  return {
    id: "manual",
    label: "Manifest description is a complete user manual",
    earned: clamp(earned, max),
    max,
    status: missing.length === 0 && !tooShort ? "pass" : status(earned, max),
    note: [
      missing.length > 0
        ? `description does not cover: ${
          missing.map((el) => `${el.id} (${el.label})`).join("; ")
        }`
        : undefined,
      tooShort && missing.length === 0
        ? `description is only ${desc.length} chars — expand it into a full manual`
        : undefined,
    ].filter(Boolean).join("; ") || undefined,
  };
}

/**
 * A heading line in the manifest manual is a short canonical label on its own
 * line (e.g. `WHAT IT DOES`, `INSTALL`, `WHAT IT INSTALLS`). The length guard
 * keeps wrapped prose lines that merely begin with a keyword (e.g. "configure
 * ACME …") from being mistaken for headings.
 */
export function isHeadingLine(line: string, el: ManualElement): boolean {
  const trimmed = line.trim();
  if (trimmed.length === 0 || trimmed.length > 45) return false;
  return el.heading.test(line);
}

/** Index of the first heading line for `el` in `lines`, or -1. */
function headingIndex(lines: string[], el: ManualElement): number {
  return lines.findIndex((l) => isHeadingLine(l, el));
}

/**
 * Return the body lines of a manual section (its heading's content up to the
 * next heading), or `null` when the section is absent.
 */
export function manualSection(
  lines: string[],
  el: ManualElement,
): string[] | null {
  const start = headingIndex(lines, el);
  if (start < 0) return null;
  const body: string[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    if (MANUAL_ELEMENTS.some((other) => isHeadingLine(lines[i], other))) break;
    body.push(lines[i]);
  }
  return body;
}

/**
 * Score the `WHAT IT DOES` section as a short, complete pitch.
 *
 * It must be prose that lets a user decide this extension is a better option
 * than a similar one and solves their problem — **not** a long list of methods.
 * The method list belongs in the trailing `METHODS` reference section.
 *
 * - the section exists (2),
 * - it is a short pitch: 20–140 words (2),
 * - it is not a method dump: fewer than three `name   description` list rows (2).
 */
export function checkPitch(rawManifest: string): CheckResult {
  const max = WEIGHTS.pitch;
  const { lines } = manifestDescription(rawManifest);
  const decide = MANUAL_ELEMENTS.find((el) => el.id === "decide")!;
  const body = manualSection(lines, decide);

  if (body === null) {
    return {
      id: "pitch",
      label: "`WHAT IT DOES` is a short pitch",
      earned: 0,
      max,
      status: "fail",
      note: "no `WHAT IT DOES` section — start with a short pitch",
    };
  }

  const text = body.join("\n").trim();
  const words = text.split(/\s+/).filter(Boolean).length;
  // A method list has many rows of `<identifier>   <description>`.
  const listRows =
    body.filter((l) => /^\s{2,}[a-z][A-Za-z0-9_-]*\s{2,}\S/.test(l)).length;

  let earned = 2; // section present
  const notes: string[] = [];

  if (words >= 20 && words <= 140) earned += 2;
  else if (words === 0) notes.push("`WHAT IT DOES` is empty");
  else if (words > 140) {
    notes.push(
      `the pitch is ${words} words — keep it under ~140 and move detail to METHODS`,
    );
  } else {
    notes.push(
      `the pitch is only ${words} words — say enough to decide it solves your problem`,
    );
  }

  if (listRows >= 3) {
    notes.push(
      `the pitch lists ${listRows} methods — move the method list to the trailing \`METHODS\` section`,
    );
  } else {
    earned += 2;
  }

  return {
    id: "pitch",
    label: "`WHAT IT DOES` is a short pitch",
    earned: clamp(earned, max),
    max,
    status: notes.length === 0 ? "pass" : status(earned, max),
    note: notes.join("; ") || `${words}-word pitch, no method dump`,
  };
}

/**
 * Extract the raw description block from a manifest's YAML source.
 *
 * Returns the lines under `description:` (excluding the `description:` key) for
 * both literal (`|`/`>`) and inline forms. Used by the order/install/format/
 * example checks, all of which need the source layout rather than the parsed
 * string.
 */
export function manifestDescription(rawManifest: string): {
  lines: string[];
  literal: boolean;
} {
  const lines = rawManifest.split("\n");
  const idx = lines.findIndex((l) => /^description:\s*[|>]/.test(l));
  if (idx >= 0) {
    let end = lines.length;
    for (let i = idx + 1; i < lines.length; i++) {
      if (/^\S/.test(lines[i])) {
        end = i;
        break;
      }
    }
    const block = lines.slice(idx + 1, end);
    while (block.length > 0 && block[block.length - 1].trim() === "") {
      block.pop();
    }
    return { lines: block, literal: true };
  }
  const inline = lines.find((l) => /^description:\s+\S/.test(l));
  if (inline) {
    return {
      lines: [inline.replace(/^description:\s*/, "")],
      literal: false,
    };
  }
  return { lines: [], literal: false };
}

/**
 * Score the canonical order of the manual's sections.
 *
 * The important information comes first: why to be interested (`decide`), how
 * to get it (`install`), its dependencies, how to run it, how to configure it,
 * and **`WHAT IT INSTALLS` last**. Each element present must appear after every
 * earlier element in {@link MANUAL_ORDER}; a section out of order (or the
 * installs section before the end) forfeits its share.
 */
export function checkOrder(rawManifest: string): CheckResult {
  const max = WEIGHTS.order;
  const { lines } = manifestDescription(rawManifest);
  if (lines.length === 0) {
    return {
      id: "order",
      label: "Manual sections are in priority order (installs last)",
      earned: 0,
      max,
      status: "fail",
      note: "no manifest description found",
    };
  }
  const present = MANUAL_ELEMENTS.filter((el) =>
    lines.some((l) => isHeadingLine(l, el))
  );
  if (present.length === 0) {
    return {
      id: "order",
      label: "Manual sections are in priority order (installs last)",
      earned: 0,
      max,
      status: "fail",
      note:
        "the manual has no section headings — add WHY / INSTALL / DEPENDENCIES / RUN / CONFIGURE / WHAT IT INSTALLS",
    };
  }

  // Find the line index of each present heading.
  const positions = new Map<string, number>();
  for (const el of present) {
    const i = headingIndex(lines, el);
    if (i >= 0) positions.set(el.id, i);
  }

  // Count pairwise inversions relative to the canonical order.
  const ordered = present
    .filter((el) => positions.has(el.id))
    .sort((a, b) => positions.get(a.id)! - positions.get(b.id)!);
  let inversions = 0;
  for (let i = 1; i < ordered.length; i++) {
    if (ordered[i].order < ordered[i - 1].order) inversions++;
  }

  const per = max / MANUAL_ORDER.length;
  const earned = Math.max(0, Math.floor(max - inversions * per));

  // Explicitly flag the key rule: installs must be last.
  const installsPos = positions.get("installs");
  const lastPos = ordered.length > 0
    ? positions.get(ordered[ordered.length - 1].id)
    : -1;
  const installsNotLast = installsPos !== undefined && installsPos !== lastPos;

  const notes: string[] = [];
  if (inversions > 0) {
    notes.push(
      `${inversions} section(s) out of order — expected ${
        MANUAL_ORDER.join(" → ")
      }`,
    );
  }
  if (installsNotLast) {
    notes.push("put `WHAT IT INSTALLS` last");
  }

  return {
    id: "order",
    label: "Manual sections are in priority order (installs last)",
    earned: clamp(earned, max),
    max,
    status: inversions === 0 ? "pass" : status(earned, max),
    note: notes.join("; ") || "sections in canonical order",
  };
}

/**
 * Score whether the manifest omits a hand-written methods section.
 *
 * swamp-club generates a formatted method reference from the manifest at
 * publish time, so a `METHODS` / `API` / `WHAT IT SHIPS` section in the
 * description duplicates it poorly. The README is the right place for a method
 * list (for extenders). A manifest methods section scores zero.
 */
export function checkNoMethodsSection(rawManifest: string): CheckResult {
  const max = WEIGHTS.noMethods;
  const { lines } = manifestDescription(rawManifest);
  const idx = lines.findIndex((l) => {
    const t = l.trim();
    return t.length <= 45 && METHODS_HEADING.test(l);
  });
  if (idx < 0) {
    return {
      id: "no-methods",
      label: "Manifest omits a hand-written methods section",
      earned: max,
      max,
      status: "pass",
      note: "no methods section (swamp-club generates it at publish)",
    };
  }
  return {
    id: "no-methods",
    label: "Manifest omits a hand-written methods section",
    earned: 0,
    max,
    status: "fail",
    note:
      "remove the methods section from the manifest `description:` — swamp-club generates a formatted method reference at publish time (keep a method list in the README for extenders)",
  };
}

/**
 * Score whether getting the extension is a single step.
 *
 * A single `swamp extension pull` is one step and earns full marks. If the
 * manual describes a multi-step install (additional `swamp …` commands the user
 * must run to get it working, e.g. a separate source-add or model-create
 * prerequisite), the check scores zero — a 10% penalty.
 */
export function checkInstallStep(rawManifest: string): CheckResult {
  const max = WEIGHTS.install;
  const { lines } = manifestDescription(rawManifest);
  const text = lines.join("\n");

  const pulls = text.match(/swamp extension (?:pull|install)\s+\S+/gi) ?? [];

  // Commands in the INSTALL section only (between INSTALL and the next heading).
  const installEl = MANUAL_ELEMENTS.find((el) => el.id === "install")!;
  const installHeadingIdx = headingIndex(lines, installEl);
  let installCommands: string[] = [];
  if (installHeadingIdx >= 0) {
    const rest = lines.slice(installHeadingIdx + 1);
    const nextHeading = rest.findIndex((l) =>
      MANUAL_ELEMENTS.some((el) => isHeadingLine(l, el))
    );
    const section = (nextHeading >= 0 ? rest.slice(0, nextHeading) : rest)
      .join("\n");
    installCommands = (section.match(/swamp\s+[a-z-]+[^\n]*/gi) ?? [])
      .map((c) => c.trim());
  }

  if (pulls.length === 0) {
    return {
      id: "install",
      label: "Getting it is a single step",
      earned: 0,
      max,
      status: "fail",
      note: "no `swamp extension pull` command found in the manual",
    };
  }

  // A single-step install has exactly one pull and no extra setup commands.
  const extraSetup = installCommands.filter(
    (c) => !/^swamp extension (pull|install)\b/i.test(c),
  );
  const multiStep = pulls.length > 1 || extraSetup.length > 0;

  if (multiStep) {
    return {
      id: "install",
      label: "Getting it is a single step",
      earned: 0,
      max,
      status: "fail",
      note: `the install takes more than one step (${
        [
          pulls.length > 1 ? `${pulls.length} pull commands` : "",
          extraSetup.length > 0
            ? `extra setup: ${extraSetup.slice(0, 3).join(", ")}`
            : "",
        ].filter(Boolean).join("; ")
      }) — make it a single \`swamp extension pull\``,
    };
  }

  return {
    id: "install",
    label: "Getting it is a single step",
    earned: max,
    max,
    status: "pass",
    note: "one `swamp extension pull` gets it",
  };
}

// ---------------------------------------------------------------------------
// Manifest formatting (spacing / readability)
// ---------------------------------------------------------------------------

/**
 * Detect the well-spaced, human-readable manifest style used by
 * `extensions/models/web-cache/manifest.yaml`:
 *
 * - the `description:` is a literal block (`|` or `>`) rather than a single
 *   long line,
 * - blank lines separate the manual's sections,
 * - embedded command examples are indented,
 * - top-level keys are separated by blank lines,
 * - no line is absurdly long.
 */
export function checkFormat(rawManifest: string): CheckResult {
  const max = WEIGHTS.format;
  const notes: string[] = [];
  let earned = 0;
  const lines = rawManifest.split("\n");

  // Locate the description block.
  const descIdx = lines.findIndex((l) => /^description:\s*[|>]/.test(l));
  const descInline = lines.findIndex((l) =>
    /^description:\s+\S/.test(l) && !/^description:\s*[|>]/.test(l)
  );
  if (descIdx >= 0) {
    earned += 2;
  } else if (descInline >= 0) {
    notes.push(
      "`description:` is a single inline line — use a literal block (`description: >` or `|`) so it is readable",
    );
  } else {
    notes.push("no `description:` block found");
  }

  // Blank-line-separated paragraphs inside the description block.
  if (descIdx >= 0) {
    const block = manifestDescription(rawManifest).lines;
    const nonBlank = block.filter((l) => l.trim().length > 0);
    const blankRuns = block.filter((l) => l.trim().length === 0).length;
    if (nonBlank.length > 0 && blankRuns >= 1) {
      earned += 2;
    } else {
      notes.push(
        "the description is one unbroken block — separate its sections with blank lines",
      );
    }
    // Indented example lines (commands inside the manual).
    const indented = nonBlank.filter((l) => /^\s{4,}\S/.test(l)).length;
    if (indented >= 2) earned += 1;
    else {
      notes.push(
        "indent embedded commands in the description (4+ spaces) so they stand out",
      );
    }
  }

  // Top-level keys separated by blank lines. The leading header block
  // (`manifestVersion` / `name` / `version` / `description`) is conventionally
  // packed together, so it is exempt.
  const topLevel = lines
    .map((l, i) => (/^[a-zA-Z]/.test(l) ? i : -1))
    .filter((i) => i >= 0);
  let headerEnd = -1;
  if (topLevel[0] === 0) {
    headerEnd = 0;
    for (let k = 1; k < topLevel.length; k++) {
      if (topLevel[k] === topLevel[k - 1] + 1) headerEnd = topLevel[k];
      else break;
    }
  }
  const adjacent = topLevel.filter((i, k) => {
    if (k === 0 || i - topLevel[k - 1] !== 1) return false;
    // Skip adjacency inside the exempt leading header block.
    return !(i <= headerEnd);
  }).length;
  if (topLevel.length >= 2 && adjacent === 0) earned += 1;
  else if (adjacent > 0) {
    notes.push(
      `${adjacent} top-level key(s) are not separated by a blank line`,
    );
  }

  // No excessively long lines (wrapped for reading). This is advisory: the
  // eight format points are already allocated above (3 + 2 + 2 + 1).
  const longLines = lines.filter((l) => l.length > 100).length;
  if (longLines > 0) {
    notes.push(`${longLines} line(s) exceed 100 chars — wrap them`);
  }

  return {
    id: "format",
    label: "Manifest description is well-spaced and readable",
    earned: clamp(earned, max),
    max,
    status: status(earned, max),
    note: notes.join("; ") || undefined,
  };
}

// ---------------------------------------------------------------------------
// Functional examples
// ---------------------------------------------------------------------------

/** A runnable example command found in the manifest or README. */
export interface FoundExample {
  /** Where it was found. */
  source: "manifest" | "readme";
  /** The command line. */
  command: string;
  /** Whether it looks functional (invokes a real swamp subcommand). */
  functional: boolean;
  /** Whether a comment or sentence nearby says why/when to run it. */
  explained: boolean;
}

/**
 * Lines that begin a swamp invocation.
 *
 * `behavior` is the current spelling and `model` the legacy one; both are run
 * every day, so a user manual is not complete unless it can show either.
 */
const SWAMP_INVOCATION =
  /^\s*(?:\$#?\s*)?swamp\s+(behavior|model|workflow|extension|vault|report|data|serve|auth)\b/;

/** Placeholder markers that mean an example is not actually runnable. */
const PLACEHOLDER =
  /(<\s*(?:type|name|model|extension|path|value|your|arg|input|type\/name)\b[^>]*>|\bmy-extension\b|\bexample\.com\b|<name>|…|\.\.\.)/i;

/** The trivial one-line install command, which needs no explanation. */
const SELF_EVIDENT = /^swamp extension (pull|install)\b/i;

/** A markdown/YAML fence line. */
function isFenceLine(line: string): boolean {
  return /^\s*(```|~~~)/.test(line);
}

/** Whether a line is any canonical manual heading. */
function isAnyHeading(line: string): boolean {
  return MANUAL_ELEMENTS.some((el) => isHeadingLine(line, el));
}

/**
 * Mark every physical line that belongs to a command: the invocation line plus
 * any backslash- or bracket-continued lines. Used so a multi-line command (e.g.
 * a `swamp model create` with a spanning `plugins` array) is treated as one
 * unit when finding its explanation.
 */
function commandLineMask(lines: string[]): boolean[] {
  const mask = new Array<boolean>(lines.length).fill(false);
  let continued = false;
  let bracketDepth = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const startsCommand = SWAMP_INVOCATION.test(line);
    if (startsCommand || continued || bracketDepth > 0) {
      mask[i] = true;
      // Track continuation for the next line.
      const opens = (line.match(/[[{]/g) ?? []).length;
      const closes = (line.match(/[\]}]/g) ?? []).length;
      bracketDepth += opens - closes;
      continued = /\\\s*$/.test(line) || bracketDepth > 0;
      if (!/\\\s*$/.test(line) && bracketDepth <= 0) continued = false;
      bracketDepth = Math.max(0, bracketDepth);
    } else {
      continued = false;
      bracketDepth = 0;
    }
  }
  return mask;
}

/**
 * Whether the line(s) preceding an example command explain why/when to run it.
 *
 * Skips blank lines and code fences. A comment (`# …` with real text) or a
 * prose sentence counts; a heading does not. A trailing `# …` on the command
 * line also counts.
 */
function precedingExplains(lines: string[], idx: number): boolean {
  if ((lines[idx] ?? "").includes(" #")) return true;
  const mask = commandLineMask(lines);

  for (let i = idx - 1; i >= 0; i--) {
    const raw = lines[i];
    const t = raw.trim();
    // Skip blank lines and fences: a prose sentence above the block, or a
    // comment immediately above the command, both explain it.
    if (t === "" || isFenceLine(raw)) continue;
    if (mask[i]) continue; // continuation of this or an earlier command
    if (t.startsWith("#")) {
      // Gather the full run of consecutive comment lines (a wrapped comment
      // counts as one explanation, even if its last line is short).
      const parts: string[] = [t];
      for (let j = i - 1; j >= 0; j--) {
        const prev = lines[j].trim();
        if (!prev.startsWith("#")) break;
        parts.unshift(prev);
      }
      return parts.join(" ").replace(/#/g, "").trim().length >= 10;
    }
    if (isAnyHeading(raw)) return false;
    // Substantive prose (not a bare heading or label) explains.
    return t.length >= 20;
  }
  return false;
}

/**
 * Extract example commands with their explanation status.
 *
 * Returns one entry per `swamp …` invocation, with `explained` set when a
 * comment or sentence nearby tells the reader why/when to run it.
 */
export function extractExplainedExamples(
  text: string,
): Array<{ command: string; explained: boolean }> {
  const lines = text.split("\n");
  const out: Array<{ command: string; explained: boolean }> = [];
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (!SWAMP_INVOCATION.test(raw)) continue;
    out.push({
      command: raw.replace(/\\\s*$/, "").trimEnd().trim(),
      explained: precedingExplains(lines, i),
    });
  }
  return out;
}

/** Extract candidate swamp command lines from a block of text. */
export function extractExamples(text: string): string[] {
  return extractExplainedExamples(text).map((e) => e.command);
}

/**
 * Score functional examples.
 *
 * An extension must show at least two runnable `swamp …` invocations, drawn
 * from the manifest description and/or README, that are not placeholder
 * templates. Each distinct real subcommand contributes; placeholders and
 * generic `<name>`/`example.com` templates are rejected with a note.
 */
export function checkExamples(
  rawManifest: string,
  readme: string,
): { check: CheckResult; examples: FoundExample[] } {
  const max = WEIGHTS.examples;
  const manifestDesc = manifestDescription(rawManifest).lines.join("\n");

  const found: FoundExample[] = [];
  for (const { command, explained } of extractExplainedExamples(manifestDesc)) {
    found.push({
      source: "manifest",
      command,
      functional: !PLACEHOLDER.test(command),
      explained,
    });
  }
  for (const { command, explained } of extractExplainedExamples(readme)) {
    found.push({
      source: "readme",
      command,
      functional: !PLACEHOLDER.test(command),
      explained,
    });
  }

  const functional = found.filter((f) => f.functional);
  // Distinct by invoked subcommand+method, so repetition doesn't inflate.
  const distinct = new Set(
    functional.map((f) => f.command.replace(/\s+--input.*$/, "").trim()),
  );

  let earned = 0;
  const notes: string[] = [];
  if (distinct.size >= 3) earned = max;
  else if (distinct.size === 2) earned = Math.round(max * 0.7);
  else if (distinct.size === 1) earned = Math.round(max * 0.4);
  else notes.push("no runnable `swamp …` example found");

  const withPlaceholders = found.filter((f) => !f.functional);
  if (withPlaceholders.length > 0 && distinct.size < 3) {
    notes.push(
      `${withPlaceholders.length} example(s) still contain placeholders (e.g. \`<name>\`, \`example.com\`)`,
    );
  }
  if (distinct.size > 0 && distinct.size < 3) {
    notes.push(
      `only ${distinct.size} distinct runnable example(s) — show at least 3`,
    );
  }

  return {
    check: {
      id: "examples",
      label: "Manifest/README carry functional examples",
      earned: clamp(earned, max),
      max,
      status: status(earned, max),
      note: notes.join("; ") || `${distinct.size} distinct runnable example(s)`,
    },
    examples: found,
  };
}

/**
 * Score whether each example command is explained.
 *
 * A user reading the manifest or README must understand **why and when** to
 * run a command, not just what it is. Every functional example needs an
 * adjacent comment or sentence saying what it achieves; the one-line
 * `swamp extension pull` install is self-evident and exempt. The score is the
 * explained fraction of the non-trivial examples.
 */
export function checkExplain(examples: FoundExample[]): CheckResult {
  const max = WEIGHTS.explain;
  const needExplain = examples.filter(
    (e) => e.functional && !SELF_EVIDENT.test(e.command),
  );
  if (needExplain.length === 0) {
    return {
      id: "explain",
      label: "Example commands say why/when to run them",
      earned: max,
      max,
      status: "pass",
      note: "only the self-evident install command is shown",
    };
  }
  const explained = needExplain.filter((e) => e.explained);
  const frac = explained.length / needExplain.length;
  const earned = Math.round(max * frac);
  const unexplained = needExplain.filter((e) => !e.explained);
  return {
    id: "explain",
    label: "Example commands say why/when to run them",
    earned: clamp(earned, max),
    max,
    status: frac === 1 ? "pass" : status(earned, max),
    note: unexplained.length > 0
      ? `${unexplained.length} example(s) have no explanation — add a comment or sentence saying why/when to run them (e.g. \`${
        unexplained[0].command.slice(0, 60)
      }\`)`
      : "every example command is explained",
  };
}

/** README required-section contract. */
export function checkSections(
  md: string,
  _manifest?: Manifest,
  hasSetupMethod = false,
): CheckResult {
  const notes: string[] = [];
  let earned = 0;
  for (const spec of SECTIONS) {
    const present = sectionPresent(md, spec);
    if (present) {
      earned += spec.points;
      continue;
    }
    if (spec.id === "examples") {
      // No configuration options => nothing to exemplify. Forgiving.
      if (!configurableSurface(md)) {
        earned += spec.points;
        continue;
      }
    }
    if (spec.id === "setup") {
      // Only an extension that ships a `setup` method must document it.
      if (!hasSetupMethod) {
        earned += spec.points;
        continue;
      }
    }
    notes.push(`missing \`## ${spec.heading}\` section`);
  }
  const max = WEIGHTS.sections;
  return {
    id: "sections",
    label: "Canonical README sections",
    earned: clamp(earned, max),
    max,
    status: status(earned, max),
    note: notes.join("; ") || undefined,
  };
}

/**
 * A runnable single-upgrade-workflow command in the `## Upgrade` section.
 *
 * Canonical shape: `swamp workflow run <name>` where the workflow name carries
 * `upgrade`, e.g. `swamp workflow run caddy-upgrade`.
 */
const UPGRADE_WORKFLOW = /swamp\s+workflow\s+run\s+[`'"]?([^\s`'"]+)/i;

/** A no-host-artifacts exemption: upgrade is just `swamp extension update`. */
const UPGRADE_UPDATE_PATH = /swamp\s+extension\s+update/i;

/** The extension installs nothing on the host, so there is nothing to rebuild. */
const NO_HOST_ARTIFACTS =
  /(installs? nothing|nothing on the host|no (services|daemons|systemd|host artifacts?|triggers|webhooks)|no host)/i;

/** The section describes what the workflow does automatically. */
const UPGRADE_AUTOMATION =
  /automat|rebuild|re-?run|reconcile|idempotent|in[ -]place|one command|migrat|everything/i;

/** The section describes how user information is collected or confirmed. */
const UPGRADE_PROMPT =
  /prompt|suspend|resume|approve|approval|signal|manual_approval|wait_for_signal|ask|vault|environmentfile/i;

/**
 * The upgrade command makes the user pass an internal name (a "memory game").
 *
 * Matching `--input model=…` / `--input name=…` etc. is the symptom: the user
 * must already know a model, instance, or target identifier to upgrade.
 */
const UPGRADE_IDENTITY_INPUT =
  /--input\s+["']?(model|modelname|model_name|instance|instancename|instance_name|name|id|target)\b/i;

/**
 * The section explains that the workflow finds its own targets — the fix for the
 * memory game. Without this, an identity input is a hard requirement on the
 * user.
 */
const UPGRADE_DISCOVERS =
  /discover\w*|find(s|ing)?\s+(every|all|the|its|your)|every\s+(caddy|model|instance)|all\s+(caddy|models|instances|its|the)|auto-?detect\w*|without\s+(naming|knowing|a name|the name)|no\s+model\s+name|never\s+have\s+to\s+know|scan(s|ning)?\s+(the|for|every)|list(s|ing)?\s+(them|the|all|every)|asks?\s+(which|you|for)/i;

/**
 * Score whether the README documents a single, well-explained upgrade workflow.
 *
 * Every extension should ship **one** upgrade entry point — ideally a workflow
 * that migrates the model definition, rebuilds/reinstalls anything on the host,
 * reconciles configuration, and restarts, prompting the user only for
 * information it cannot infer. This check rewards that shape and allows the
 * legitimate exemption for an extension that installs nothing on the host.
 *
 * - no `## Upgrade` section → 0;
 * - section with a recognizable entry point AND an explanation of what is
 *   automatic or how the user is prompted → full;
 * - entry point present but unexplained → three quarters;
 * - section present but no recognizable single entry point → two fifths.
 */
export function checkUpgrade(md: string): CheckResult {
  const max = WEIGHTS.upgrade;
  const spec = SECTIONS.find((s) => s.id === "upgrade")!;
  const body = sectionBody(md, spec);
  if (body === null || body.replace(/[\s\-|:]/g, "").length < 10) {
    return {
      id: "upgrade",
      label: "README documents a single upgrade workflow",
      earned: 0,
      max,
      status: "fail",
      note:
        "add an `## Upgrade` section naming one `swamp workflow run <name>-upgrade` command that upgrades an existing install",
    };
  }

  const wf = body.match(UPGRADE_WORKFLOW);
  const hasWorkflow = wf !== null && /upgrad/i.test(wf[1]);
  const hasUpdatePath = UPGRADE_UPDATE_PATH.test(body) &&
    NO_HOST_ARTIFACTS.test(body);

  if (!hasWorkflow && !hasUpdatePath) {
    return {
      id: "upgrade",
      label: "README documents a single upgrade workflow",
      earned: Math.round(max * 0.4),
      max,
      status: "partial",
      note:
        "`## Upgrade` names no single entry point — document one `swamp workflow run <name>-upgrade` command (or state that the extension installs nothing on the host, so `swamp extension update` is the whole upgrade)",
    };
  }

  // No memory game: an upgrade must not require the user to know an internal
  // name. An identity `--input model=…` is fine only if the section also says
  // the workflow discovers its own targets (and lists/asks when ambiguous).
  if (
    hasWorkflow && UPGRADE_IDENTITY_INPUT.test(body) &&
    !UPGRADE_DISCOVERS.test(body)
  ) {
    return {
      id: "upgrade",
      label: "README documents a single upgrade workflow",
      earned: Math.round(max * 0.4),
      max,
      status: "partial",
      note:
        "the upgrade command makes the user pass an internal name (`--input model=…`) and the section never says how targets are found — make the workflow discover them and list/ask when there is more than one, so the user does not have to know a name",
    };
  }

  const explained = UPGRADE_AUTOMATION.test(body) ||
    UPGRADE_PROMPT.test(body);
  if (!explained) {
    return {
      id: "upgrade",
      label: "README documents a single upgrade workflow",
      earned: Math.round(max * 0.75),
      max,
      status: "partial",
      note:
        "`## Upgrade` names the entry point but does not say what it does automatically or how it prompts for user input — explain both",
    };
  }

  return {
    id: "upgrade",
    label: "README documents a single upgrade workflow",
    earned: max,
    max,
    status: "pass",
    note: hasWorkflow
      ? `single upgrade workflow documented: ${wf![1]}`
      : "no host artifacts — `swamp extension update` is the whole upgrade",
  };
}

// ---------------------------------------------------------------------------
// One install-or-upgrade workflow
// ---------------------------------------------------------------------------

/** A workflow file whose stem marks it as the install/upgrade lifecycle. */
const LIFECYCLE_WORKFLOW = /(?:^|[-_/])(install|upgrade)\.ya?ml$/i;

/**
 * Text that says the one workflow covers a machine that has nothing yet *and* a
 * machine that already has an older version. That is the whole point of a
 * single entry point: the user runs the same command either way.
 */
const INSTALL_OR_UPGRADE = [
  // "installs or upgrades", "upgrades and installs"
  /\binstall\w*\b[^.\n]{0,100}\b(or|and|\/)\b[^.\n]{0,60}\bupgrad\w*/i,
  /\bupgrad\w*\b[^.\n]{0,100}\b(or|and|\/)\b[^.\n]{0,60}\binstall\w*/i,
  // "installs when it is missing", "upgrades when present"
  /\binstall\w*\b[^.\n]{0,80}\b(when|if)\b[^.\n]{0,40}\b(missing|absent|not (yet )?(present|installed|there)|no (existing |prior )?(install|version))/i,
  /\b(when|if)\b[^.\n]{0,40}\b(missing|absent|not (yet )?(present|installed|there)|no (existing |prior )?(install|version))\b[^.\n]{0,80}\binstall\w*/i,
  // "a fresh install", "a first run on a new host", "freshly installed"
  /\b(fresh|first|new)\s+(install|machine|host|box|run)\b/i,
];

/** Whether `text` says the single workflow also handles a fresh install. */
export function describesInstallOrUpgrade(text: string): boolean {
  return INSTALL_OR_UPGRADE.some((re) => re.test(text));
}

/**
 * Score whether the extension ships **one** workflow that both installs and
 * upgrades, instead of an `<name>-install` next to an `<name>-upgrade`.
 *
 * Two entry points for one job is a documentation trap as much as a code one:
 * the reader has to know which command suits their machine, a fresh host runs a
 * different command from an existing one, and the two drift (the install path
 * gets the new step, the upgrade path does not). One idempotent workflow that
 * detects whether the target is there — install when it is not, upgrade when it
 * is, verify either way — is the contract.
 *
 * - exactly one install/upgrade workflow whose docs say it does both → full;
 * - exactly one, but nothing says it handles a fresh install → half;
 * - both an `-install` and an `-upgrade` workflow declared → 0;
 * - neither (no lifecycle workflow: it installs nothing on the host, or the
 *   lifecycle is per-model methods) → credited.
 */
export function checkSingleEntrypoint(
  manifest: Manifest,
  rawManifest: string,
  readme: string,
): CheckResult {
  const max = WEIGHTS.singleEntrypoint;
  const id = "single-entrypoint";
  const label = "One workflow installs and upgrades";
  const declared = (manifest.workflows ?? []).map((w) => String(w));
  const lifecycle = declared.filter((w) => LIFECYCLE_WORKFLOW.test(w));
  const installs = lifecycle.filter((w) => /install\.ya?ml$/i.test(w));
  const upgrades = lifecycle.filter((w) => /upgrade\.ya?ml$/i.test(w));

  if (installs.length > 0 && upgrades.length > 0) {
    const keep = upgrades.map((w) => w.replace(/\.ya?ml$/i, "")).join(", ");
    const drop = installs.join(", ");
    return {
      id,
      label,
      earned: 0,
      max,
      status: "fail",
      note:
        `\`${drop}\` and \`${keep}\` split one job in two, so a fresh machine ` +
        `and an existing one run different commands and drift apart. Fold the ` +
        `install into \`${keep}\`: resolve the target first, install when it ` +
        `is absent, upgrade when it is present, verify either way — then ` +
        `delete \`${drop}\` and document the one command as both the install ` +
        `and the upgrade entry point`,
    };
  }

  if (lifecycle.length === 0) {
    return {
      id,
      label,
      earned: max,
      max,
      status: "pass",
      note:
        "no install/upgrade workflow declared — nothing to split (per-model " +
        "methods, or the extension installs nothing on the host)",
    };
  }

  const entry = lifecycle[0];
  const { lines } = manifestDescription(rawManifest);
  const upgradeDoc = SECTIONS.find((s) => s.id === "upgrade")!;
  const readmeUpgrade = sectionBody(readme, upgradeDoc) ?? "";
  const manualBody = (elId: string): string => {
    const el = MANUAL_ELEMENTS.find((e) => e.id === elId);
    const body = el ? manualSection(lines, el) : null;
    return body ? body.join("\n") : "";
  };
  const documented = `${manualBody("run")}\n${manualBody("upgrade")}\n` +
    readmeUpgrade;

  // The same exemption the upgrade check honours: an extension that installs
  // nothing on the host has no fresh-install half to describe.
  if (NO_HOST_ARTIFACTS.test(`${readmeUpgrade}\n${manualBody("installs")}`)) {
    return {
      id,
      label,
      earned: max,
      max,
      status: "pass",
      note:
        `one lifecycle workflow (\`${entry}\`), and the extension installs ` +
        `nothing on the host, so there is no fresh install to reconcile`,
    };
  }

  if (!describesInstallOrUpgrade(documented)) {
    return {
      id,
      label,
      earned: Math.round(max * 0.5),
      max,
      status: "partial",
      note:
        `\`${entry}\` is the only lifecycle workflow, but nothing says it also ` +
        `handles a machine with nothing installed. State it in \`## Upgrade\` ` +
        `and the manual's \`RUN\`: the same command installs when the target ` +
        `is absent and upgrades when it is present, so the reader never has ` +
        `to work out which command suits their host`,
    };
  }

  return {
    id,
    label,
    earned: max,
    max,
    status: "pass",
    note:
      `one lifecycle workflow (\`${entry}\`) documented as install-or-upgrade`,
  };
}

/** A runnable setup invocation, e.g. `swamp model method run x setup`. */
const SETUP_INVOCATION =
  /swamp\s+(?:model|workflow|behavior)\b[^\n]*\bsetup\b|\bsetup\b[^\n]*swamp\s+/i;

/** The section says config is persisted — even when incomplete. */
const SETUP_PERSIST =
  /persist|saved?|stor(?:e|ed|es|ing)|durable|swamp\s+model\s+edit|writ(?:e|es|ten|ing)/i;

/** The section says existing or shared config is detected and reused. */
const SETUP_DETECT =
  /detect|discover|existing|already|read[- ]?back|re-?reads?|pre-?existing|previously|found|reus|another (?:extension|model)|other (?:extension|model)|shared|readModelData|data\.latest/i;

/** The section says capabilities enable progressively as config arrives. */
const SETUP_PROGRESSIVE =
  /progress\w*|as soon as|automatically|enable[sd]?|unlock|once (?:you|enough|configured|set)|enough (?:config|information|values)/i;

/** The section says the user approves before the change is applied. */
const SETUP_APPROVE =
  /approv\w*|confirm\w*|on approval|appl(?:y|ies|ied)|proceed/i;

/**
 * The section says information is verified reality, not intended state: outcomes
 * are tested before being reported, a blocking failure is stated and stops the
 * run, and long-lived changes report their time-to-ready.
 */
const SETUP_REALITY =
  /verif\w*|probe|actual state|real state|test(?:s|ed)?\s+(?:the|that|the actual)|stop(?:s|ped)?\b|fail(?:s|ed|ure)\b|block(?:ed|ing)\b|refus(?:e|es)|abort|time[- ]to[- ]ready|\bttl\b|propagat|how long|\bminutes?\b|\bseconds?\b|\beta\b/i;

/**
 * Score whether the README documents the setup method and the config lifecycle.
 *
 * An extension with a configurable surface must ship a `## Setup` section that
 * tells the reader how to run the `setup` method and that configuration is
 * treated as precious and cumulative: existing/shared config is detected and
 * reused rather than re-asked, partial config is persisted, and each capability
 * enables progressively (on approval) as soon as its config is present. It must
 * also say that reported information is **verified reality, not intended
 * state** — outcomes are tested before being reported, a blocking failure is
 * stated and stops the run, and long-lived changes (DNS/TTL) report their
 * time-to-ready. An extension with nothing to configure is credited
 * automatically.
 *
 * - no configurable surface → full (nothing to set up);
 * - `## Setup` present → 40%, plus up to 60% for the concepts above.
 */
export function checkSetup(md: string, hasSetupMethod = true): CheckResult {
  const max = WEIGHTS.setup;
  const id = "setup";
  const label = "README documents setup, the config lifecycle, and reality";

  if (!hasSetupMethod || !configurableSurface(md)) {
    return {
      id,
      label,
      earned: max,
      max,
      status: "pass",
      note: hasSetupMethod
        ? "no configurable surface — nothing to set up"
        : "no `setup` method — nothing to document",
    };
  }

  const spec = SECTIONS.find((s) => s.id === "setup")!;
  const body = sectionBody(md, spec);
  if (body === null || body.replace(/[\s\-|:]/g, "").length < 10) {
    return {
      id,
      label,
      earned: 0,
      max,
      status: "fail",
      note:
        "add a `## Setup` section: run the `setup` method to see detected/reused config, persist partial config so capabilities enable progressively, and verify the real state (stop on a blocking failure, report time-to-ready)",
    };
  }

  const signals = [
    SETUP_INVOCATION.test(body),
    SETUP_PERSIST.test(body),
    SETUP_DETECT.test(body),
    SETUP_PROGRESSIVE.test(body) || SETUP_APPROVE.test(body),
    SETUP_REALITY.test(body),
  ];
  const count = signals.filter(Boolean).length;
  const earned = Math.round(max * (0.4 + 0.6 * (count / signals.length)));

  const missing: string[] = [];
  if (!signals[0]) missing.push("a runnable `setup` command");
  if (!signals[1]) missing.push("that config is persisted (even partial)");
  if (!signals[2]) {
    missing.push("that existing/shared config is detected and reused");
  }
  if (!signals[3]) {
    missing.push("that capabilities enable progressively, on approval");
  }
  if (!signals[4]) {
    missing.push(
      "that outcomes are verified (real, not intended state) and that a blocking failure stops the run",
    );
  }

  return {
    id,
    label,
    earned: clamp(earned, max),
    max,
    status: count === signals.length ? "pass" : status(earned, max),
    note: missing.length
      ? `## Setup should say: ${missing.join("; ")}`
      : "setup and the config lifecycle are documented",
  };
}

/** README substance: length >= 1200 chars, >= 2 code blocks, >= 1 table. */
export function checkSubstance(md: string): CheckResult {
  let earned = 0;
  const notes: string[] = [];
  if (md.length >= 1200) earned += 2;
  else {notes.push(
      `README is ${md.length} chars — 1200+ gives room to be useful`,
    );}

  const blocks = countCodeBlocks(md);
  if (blocks >= 2) earned += 1;
  else notes.push(`README has ${blocks} fenced code block(s) — at least 2`);

  const hasTable = /^\|.+\|\s*$/m.test(md) && /^\|[\s:|-]+\|\s*$/m.test(md);
  if (hasTable) earned += 1;
  else notes.push("README has no markdown table — use one for configuration");

  const max = WEIGHTS.substance;
  return {
    id: "substance",
    label: "README substance",
    earned: clamp(earned, max),
    max,
    status: status(earned, max),
    note: notes.join("; ") || undefined,
  };
}

/** Packaging: README and a license file listed in `additionalFiles:`. */
export function checkPackaging(m: Manifest): CheckResult {
  const files = (m.additionalFiles ?? []).map((f) => f.toLowerCase());
  const hasReadme = files.some((f) => /(^|\/)readme\.md$/.test(f));
  const hasLicense = files.some((f) =>
    /(^|\/)(license|copying|licence)\b/.test(f)
  );
  let earned = 0;
  const notes: string[] = [];
  if (hasReadme) earned += 3;
  else notes.push("add `README.md` to `additionalFiles:`");
  if (hasLicense) earned += 3;
  else notes.push("add a `LICENSE` file to `additionalFiles:`");
  const max = WEIGHTS.packaging;
  return {
    id: "packaging",
    label: "README and LICENSE packaged",
    earned: clamp(earned, max),
    max,
    status: status(earned, max),
    note: notes.join("; ") || undefined,
  };
}

/** Manifest metadata: platforms (empty counts as universal), repository, license. */
export function checkMetadata(m: Manifest): CheckResult {
  let earned = 0;
  const notes: string[] = [];
  const platforms = m.platforms;
  if (Array.isArray(platforms)) {
    if (platforms.length === 0) {
      earned += 2;
    } else if (platforms.length >= 2) {
      earned += 2;
    } else {
      earned += 1;
      notes.push(
        "`platforms:` has one entry — list 2+ or leave empty (universal)",
      );
    }
  } else if (platforms === undefined) {
    earned += 2;
  } else {
    notes.push("`platforms:` must be a list");
  }

  const repo = m.repository ?? "";
  if (
    /^https:\/\/(github\.com|gitlab\.com|codeberg\.org|bitbucket\.org)\//.test(
      repo,
    )
  ) {
    earned += 1;
  } else {
    notes.push(
      "`repository:` should be a public HTTPS URL on github.com/gitlab.com/codeberg.org/bitbucket.org",
    );
  }

  if ((m.license ?? "").trim().length > 0) earned += 1;
  else notes.push("set `license:` in the manifest");

  const max = WEIGHTS.metadata;
  return {
    id: "metadata",
    label: "Platforms, repository, license",
    earned: clamp(earned, max),
    max,
    status: status(earned, max),
    note: notes.join("; ") || undefined,
  };
}

/** At least one artifact (model/vault/datastore/report/workflow/skill) declared. */
export function checkArtifacts(m: Manifest): CheckResult {
  const files = declaredArtifactFiles(m);
  const max = WEIGHTS.artifacts;
  if (files.length > 0) {
    return {
      id: "artifacts",
      label: "Declares shipped artifacts",
      earned: max,
      max,
      status: "pass",
      note: `${files.length} artifact(s) declared`,
    };
  }
  return {
    id: "artifacts",
    label: "Declares shipped artifacts",
    earned: 0,
    max,
    status: "fail",
    note: "no models/vaults/datastores/reports/workflows/skills declared",
  };
}

// ---------------------------------------------------------------------------
// Coverage (README explains every model + method)
// ---------------------------------------------------------------------------

/** Strip markdown noise so bare identifiers can be searched in prose. */
function normalize(md: string): string {
  return md.toLowerCase();
}

/**
 * Score README coverage of each artifact's type and documented methods.
 *
 * `readmeHas` lets callers inject a pre-normalized README (lowercased).
 * Every documented model type contributes a small bonus, and each method adds
 * a per-method weight; the aggregate is scaled to `WEIGHTS.coverage` so the
 * check rewards both complete documentation and wide surfaces.
 */
export function checkCoverage(
  md: string,
  types: string[],
  methodsByType: Record<string, string[]>,
): { check: CheckResult; coverage: MethodCoverage[] } {
  const text = normalize(md);

  // Collect the set of method names that may be shared across types.
  const methodUniverse = new Set<string>();
  for (const methods of Object.values(methodsByType)) {
    for (const name of methods) methodUniverse.add(name);
  }

  const anyMethodDocumented = (name: string): boolean =>
    text.includes(name.toLowerCase());

  const coverage: MethodCoverage[] = [];
  for (const type of types) {
    const methods = methodsByType[type] ?? [];
    for (const name of methods) {
      coverage.push({ type, name, documented: anyMethodDocumented(name) });
    }
  }

  const typeBonus = types.filter((t) => text.includes(t.toLowerCase())).length;
  const documentedCount = coverage.filter((c) => c.documented).length;
  const totalMethods = coverage.length;
  const methodFraction = totalMethods > 0 ? documentedCount / totalMethods : 1;

  // Type naming: up to 30% of budget. Methods: up to 70%.
  const max = WEIGHTS.coverage;
  const earned = Math.round(
    max * (0.3 * (types.length ? typeBonus / types.length : 1) +
      0.7 * methodFraction),
  );

  const missing = coverage.filter((c) => !c.documented).map((c) =>
    `${c.type}.${c.name}`
  );
  const note = missing.length
    ? `README does not name: ${missing.slice(0, 8).join(", ")}${
      missing.length > 8 ? ` (+${missing.length - 8} more)` : ""
    }`
    : "every declared method is named in the README";

  return {
    check: {
      id: "coverage",
      label: "README documents every model and method",
      earned: clamp(earned, max),
      max,
      status: status(earned, max),
      note,
    },
    coverage,
  };
}

/** JSDoc symbol coverage from `deno doc --json` parsed output. */
export function checkSymbols(
  docJson: unknown,
): CheckResult {
  const max = WEIGHTS.symbols;
  const nodes = extractDocNodes(docJson);
  if (nodes.length === 0) {
    return {
      id: "symbols",
      label: "Source symbols documented (JSDoc)",
      earned: 0,
      max,
      status: "fail",
      note: "no exported symbols found (is the entrypoint correct?)",
    };
  }
  const documented = nodes.filter((n) =>
    (n.jsDoc?.doc ?? "").trim().length > 0
  );
  const frac = documented.length / nodes.length;
  const earned = Math.round(max * frac);
  return {
    id: "symbols",
    label: "Source symbols documented (JSDoc)",
    earned: clamp(earned, max),
    max,
    status: frac >= 0.8 ? "pass" : status(earned, max),
    note: `${
      Math.round(frac * 100)
    }% of ${nodes.length} exported symbols have JSDoc (target 80%)`,
  };
}

interface DocDeclaration {
  jsDoc?: { doc?: string };
}

interface DocSymbol {
  declarations?: DocDeclaration[];
}

interface DocFileNode {
  symbols?: DocSymbol[];
}

/**
 * Flatten `deno doc --json` output into one row per exported declaration.
 *
 * Shape: `{ nodes: { "<file>": { symbols: [{ declarations: [{ jsDoc }] }] } } }`.
 * Each declaration is counted once (matching the published rubric, where
 * function overloads count separately).
 */
function extractDocNodes(docJson: unknown): DocDeclaration[] {
  if (!docJson || typeof docJson !== "object") return [];
  const nodes = (docJson as { nodes?: Record<string, DocFileNode> }).nodes;
  if (!nodes) return [];
  const out: DocDeclaration[] = [];
  for (const file of Object.values(nodes)) {
    for (const symbol of file.symbols ?? []) {
      for (const decl of symbol.declarations ?? []) out.push(decl);
    }
  }
  return out;
}

/**
 * Slow-type diagnostic codes emitted by `deno doc --lint`.
 *
 * The canonical list from the Swamp Club quality rubric. Only these codes count
 * against the fast-types check — `missing-jsdoc` is scored separately by the
 * symbols check, so counting it here would double-penalise the same problem.
 */
export const SLOW_TYPE_CODES: ReadonlySet<string> = new Set([
  "missing-return-type",
  "missing-explicit-type",
  "private-type-ref",
  "unsupported-ambient-module",
  "unsupported-complex-reference",
  "unsupported-default-export-expr",
  "unsupported-destructuring",
  "unsupported-global-module",
  "unsupported-require",
  "unsupported-ts-export-assignment",
  "unsupported-ts-instantiation-expression",
  "unsupported-ts-namespace-export",
  "unsupported-using-stmt",
]);

/**
 * Extract the distinct slow-type diagnostic codes present in `deno doc --lint`
 * output. Unknown/other diagnostics (e.g. `missing-jsdoc`) are ignored.
 */
export function slowTypeCodes(diagnostics: string): string[] {
  // Strip ANSI SGR sequences: `deno` colorizes diagnostics, and the escape
  // codes would otherwise sit between `]` and `:` and hide the code.
  // deno-lint-ignore no-control-regex
  const plain = diagnostics.replace(/\u001b\[[0-9;]*m/g, "");
  const found = new Set<string>();
  for (const match of plain.matchAll(/error\[([a-z0-9-]+)\]:/g)) {
    if (SLOW_TYPE_CODES.has(match[1])) found.add(match[1]);
  }
  return [...found].sort();
}

/**
 * Fast-type check: `deno doc --lint` must report no slow-type diagnostics.
 *
 * `deno doc --lint` writes diagnostics to stderr and signals failure through its
 * exit code, so callers pass the captured diagnostics (empty when the command
 * succeeded). Only {@link SLOW_TYPE_CODES} are counted.
 */
export function checkFastTypes(lintDiagnostics: string): CheckResult {
  const max = WEIGHTS.fasttypes;
  const codes = slowTypeCodes(lintDiagnostics);
  if (codes.length === 0) {
    return {
      id: "fasttypes",
      label: "No slow types (deno doc --lint)",
      earned: max,
      max,
      status: "pass",
      note: "no slow-type diagnostics",
    };
  }
  if (max === 0) {
    // Reported, not scored: with no weight there is no total to lose, so a
    // permanent ❌ would be a gate nobody can close.
    return {
      id: "fasttypes",
      label: "No slow types (deno doc --lint)",
      earned: 0,
      max: 0,
      status: "pass",
      note: `${codes.length} slow-type code(s) reported (not scored): ${
        codes.join(", ")
      }`,
    };
  }
  return {
    id: "fasttypes",
    label: "No slow types (deno doc --lint)",
    earned: 0,
    max,
    status: "fail",
    note: `${codes.length} slow-type code(s): ${codes.join(", ")}`,
  };
}

/** Dependency trust: full pass, or partial when the audit could not run. */
export function checkDeps(
  audited: boolean,
  passed: boolean,
  detail?: string,
): CheckResult {
  const max = WEIGHTS.deps;
  if (!audited) {
    return {
      id: "deps",
      label: "Dependency trust",
      earned: Math.round(max * 0.5),
      max,
      status: "partial",
      note: detail ??
        "offline: dependency audit skipped (50% credit) — run with `swamp extension quality` for the full audit",
    };
  }
  if (passed) {
    return {
      id: "deps",
      label: "Dependency trust",
      earned: max,
      max,
      status: "pass",
      note: detail,
    };
  }
  return {
    id: "deps",
    label: "Dependency trust",
    earned: 0,
    max,
    status: "fail",
    note: detail ?? "dependency audit reported problems",
  };
}

/**
 * Definition-config structure issues contributed by `definitions-lint.ts`.
 *
 * Kept structural (not the linter's own type) so the rubric stays free of a
 * filesystem dependency and callers can pass plain JSON.
 */
export interface DefinitionIssueSummary {
  /** `error` breaks the creation-command rule; `warning` is advisory. */
  severity: "error" | "warning";
  /** Stable rule id (`id-missing`, `id-duplicate`, …). */
  rule: string;
  /** Human-readable description of the problem. */
  message: string;
  /** Repo-relative path of the offending definition. */
  path?: string;
}

/**
 * A version-source problem contributed by `version-source-lint.ts`.
 *
 * Kept structural (not the linter's own type) so the rubric stays free of a
 * dependency on that module and callers can pass plain JSON.
 */
export interface VersionSourceIssueSummary {
  /** `error` is the only severity the lint currently emits. */
  severity: "error" | "warning";
  /** Stable rule id (`model-version-used`, `instance-version-used`). */
  rule: string;
  /** Human-readable description, including the fix. */
  message: string;
  /** 1-based line number in the source file. */
  line?: number;
  /** Path of the offending source file. */
  path?: string;
}

/**
 * Score whether the extension reads its version from the right place.
 *
 * Fails when any model source resolves the extension version from the model
 * instance — `model.version` (the model-type / schema version) or
 * `context.definition.version` (the instance's own version) — instead of the
 * bundled `manifest.yaml`. A legitimate type-version use is exempted with a
 * `// meta-factory-ignore version-source: <reason>` comment, so the check does
 * not force the model and manifest versions into lock-step: they may differ
 * freely, and an extension that never reports its version passes untouched.
 */
export function checkVersionSource(
  issues: VersionSourceIssueSummary[],
): CheckResult {
  const max = WEIGHTS.versionSource;
  if (issues.length === 0) {
    return {
      id: "version-source",
      label: "Extension version read from manifest.yaml",
      earned: max,
      max,
      status: "pass",
      note:
        "no model uses its own or an instance's version as the extension version",
    };
  }
  const detail = issues
    .slice(0, 3)
    .map((i) => `${i.path ? `${i.path}:` : ""}line ${i.line ?? "?"} ${i.rule}`)
    .join("; ");
  return {
    id: "version-source",
    label: "Extension version read from manifest.yaml",
    earned: 0,
    max,
    status: "fail",
    note: `${issues.length} source reference(s) to a model/instance version: ` +
      `${detail} — read the extension version from the bundled manifest.yaml ` +
      `(anchor on a shipped asset with \`ctx.extensionFile()\` and walk up to ` +
      `\`manifest.yaml\`), or add ` +
      `\`// meta-factory-ignore version-source: <reason>\` for a legitimate use`,
  };
}

/**
 * A user-guidance problem contributed by `user-guidance-lint.ts`.
 *
 * Kept structural (not the linter's own type) so the rubric stays free of a
 * dependency on that module and callers can pass plain JSON.
 */
export interface UserGuidanceIssueSummary {
  /** The placeholder makes the instruction uncopyable; always an error. */
  severity: "error" | "warning";
  /** Stable rule id (`substitution-placeholder`). */
  rule: string;
  /** Human-readable description, including the fix. */
  message: string;
  /** The placeholder the user was expected to replace. */
  placeholder?: string;
  /** The command instruction containing the placeholder. */
  command?: string;
  /** 1-based line number in the source file. */
  line?: number;
  /** Path of the offending source file. */
  path?: string;
}

/**
 * Score whether every user-facing command is copy-and-paste ready.
 *
 * When an extension tells the user to run a command, it must substitute any
 * value it already knows. An angle-bracket placeholder such as
 * ``systemctl --user status <serve-unit>`` forces the user to work out and type
 * the value, so it fails the check. Each occurrence is reported with its line
 * and command so the fix is obvious.
 */
export function checkUserGuidance(
  issues: UserGuidanceIssueSummary[],
): CheckResult {
  const max = WEIGHTS.userGuidance;
  if (issues.length === 0) {
    return {
      id: "user-guidance",
      label: "User-facing commands are copy-paste ready",
      earned: max,
      max,
      status: "pass",
      note:
        "no command needs a substitution, and every documented command can " +
        "be copied and pasted as shown",
    };
  }
  const errors = issues.filter((i) => i.severity === "error");
  const warnings = issues.filter((i) => i.severity === "warning");
  const detail = errors.slice(0, 3).map((i) =>
    `${i.path ? `${i.path}:${i.line ?? "?"} ` : ""}${i.rule}` +
    (i.command
      ? ` (${
        i.command.length > 60 ? `${i.command.slice(0, 57)}...` : i.command
      })`
      : "")
  ).join("; ");
  const warnNote = warnings.length > 0
    ? ` Also ${warnings.length} command line(s) past the pasteable width — ` +
      `break them BETWEEN arguments with a trailing backslash, or pass the ` +
      `value from a file.`
    : "";
  return {
    id: "user-guidance",
    label: "User-facing commands are copy-paste ready",
    earned: errors.length === 0 ? max : 0,
    max,
    status: errors.length === 0 ? "pass" : "fail",
    note: `${errors.length} unpasteable command issue(s) ` +
      `(${
        [...new Set(errors.map((i) => i.rule))].join(", ")
      }): ${detail} — a ` +
      `command that cannot be pasted is as broken as a wrong one: print the ` +
      `real value instead of a placeholder, use the CLI's own argument order ` +
      `(\`swamp behavior run <name> <method>\`), and break lines BETWEEN ` +
      `arguments.${warnNote}`,
  };
}

/**
 * A home-path problem contributed by `home-path-lint.ts`.
 */
export interface HomePathIssueSummary {
  /** `error` is the only severity the lint currently emits. */
  severity: "error" | "warning";
  /** Stable rule id (`home-derived-swamp-path`). */
  rule: string;
  /** Human-readable description, including the fix. */
  message: string;
  /** 1-based line number in the source file. */
  line?: number;
  /** Path of the offending source file. */
  path?: string;
}

/**
 * Score whether the extension honours SWAMP_HOME for swamp data paths.
 *
 * Fails when model source reads HOME/USERPROFILE directly to build a .swamp
 * path without guarding on SWAMP_HOME. Zero-weight: purely informational until
 * the migration is complete.
 */
export function checkHomePaths(
  issues: HomePathIssueSummary[],
): CheckResult {
  const max = WEIGHTS.homePaths;
  if (issues.length === 0) {
    return {
      id: "home-paths",
      label: "Swamp data paths honour SWAMP_HOME",
      earned: max,
      max,
      status: "pass",
      note: "no model derives a .swamp path directly from HOME/USERPROFILE",
    };
  }
  const detail = issues
    .slice(0, 3)
    .map((i) => `${i.path ? `${i.path}:` : ""}line ${i.line ?? "?"} ${i.rule}`)
    .join("; ");
  return {
    id: "home-paths",
    label: "Swamp data paths honour SWAMP_HOME",
    earned: 0,
    max,
    status: issues.some((i) => i.severity === "error") ? "fail" : "pass",
    note: `${issues.length} home-path issue(s): ${detail}`,
  };
}

/**
 * A config-lifecycle problem contributed by `config-lifecycle-lint.ts`.
 *
 * Kept structural (not the linter's own type) so the rubric stays free of a
 * dependency on that module and callers can pass plain JSON.
 */
export interface ConfigLifecycleIssueSummary {
  /** `error` breaks the rule; `warning` is advisory. */
  severity: "error" | "warning";
  /** Stable rule id (`setup-method-missing`, `config-not-persisted`, …). */
  rule: string;
  /** Human-readable description, including the fix. */
  message: string;
  /** 1-based line number in the source file. */
  line?: number;
  /** Path of the offending source file. */
  path?: string;
}

/**
 * Score whether an extension treats configuration as precious and cumulative.
 *
 * An extension with configurable global arguments must ship a `setup` method
 * that persists partial config to a durable resource and reads existing config
 * back **before** asking the user again. Only structural errors cost points:
 * a missing `setup` method, config that is never persisted, or config that is
 * never read back. Attempting cross-extension reuse (`readModelData` /
 * `data.latest`) is rewarded as an advisory warning, not a requirement, because
 * not every extension has a peer to learn from. An extension with no
 * configurable surface is credited automatically (no issues).
 */
export function checkConfigLifecycle(
  issues: ConfigLifecycleIssueSummary[],
): CheckResult {
  const max = WEIGHTS.configLifecycle;
  const errors = issues.filter((i) => i.severity === "error");
  const warnings = issues.filter((i) => i.severity === "warning");

  if (errors.length === 0) {
    return {
      id: "config-lifecycle",
      label: "Config is persisted, read back, and reused",
      earned: max,
      max,
      status: "pass",
      note: warnings.length === 0
        ? "config lifecycle is honoured (persist, read back, reuse)"
        : `${warnings.length} advisory warning(s): ${
          warnings
            .slice(0, 3)
            .map((i) => `${i.path ? `${i.path}: ` : ""}${i.rule}`)
            .join("; ")
        }`,
    };
  }

  const detail = errors
    .slice(0, 3)
    .map((i) => `${i.path ? `${i.path}:` : ""}line ${i.line ?? "?"} ${i.rule}`)
    .join("; ");
  return {
    id: "config-lifecycle",
    label: "Config is persisted, read back, and reused",
    earned: 0,
    max,
    status: "fail",
    note: `${errors.length} config-lifecycle error(s): ${detail} — a ` +
      `configurable extension must ship a \`setup\` method that persists ` +
      `partial config to a durable resource and reads existing config back ` +
      `before asking again, or add ` +
      `\`// meta-factory-ignore config-lifecycle: <reason>\``,
  };
}

/**
 * Score whether the extension's definition configs were generated by the
 * matching swamp creation command.
 *
 * Only **structural** problems fail this check, because they are provable from
 * the file alone: a missing `id:` (hand-written), a non-UUID `id:`
 * (fabricated), or a reused `id:` (copied). Advisory warnings — the best-effort
 * `create-unconfirmed` audit signal, or a missing optional `name`/`typeVersion`
 * — are reported for the operator but cost no points, so a legitimate
 * definition is never penalised by an absent or incomplete audit timeline. Any
 * error costs the whole check.
 */
export function checkDefinitions(
  issues: DefinitionIssueSummary[],
): CheckResult {
  const max = WEIGHTS.creation;
  const errors = issues.filter((i) => i.severity === "error");
  const warnings = issues.filter((i) => i.severity === "warning");

  if (errors.length === 0) {
    return {
      id: "creation",
      label: "Definitions created by swamp creation commands",
      earned: max,
      max,
      status: "pass",
      note: warnings.length === 0
        ? "every definition carries a generated, unique id"
        : `${warnings.length} advisory warning(s), no structural problems: ${
          warnings
            .slice(0, 3)
            .map((i) => `${i.path ? `${i.path}: ` : ""}${i.rule}`)
            .join("; ")
        }`,
    };
  }

  const detail = errors
    .slice(0, 3)
    .map((i) => `${i.path ? `${i.path}: ` : ""}${i.rule}`)
    .join("; ");
  return {
    id: "creation",
    label: "Definitions created by swamp creation commands",
    earned: 0,
    max,
    status: "fail",
    note: `${errors.length} error(s): ${detail} — ` +
      `regenerate hand-written or copied definitions with the matching ` +
      `\`swamp model create\` / \`swamp workflow create\` / \`swamp vault create\``,
  };
}

// ---------------------------------------------------------------------------
// Aggregate
// ---------------------------------------------------------------------------

/** Convert a 0–100 score into the rubric letter grade. */
export function gradeFor(score: number): string {
  if (score >= 90) return "A";
  if (score >= 75) return "B";
  if (score >= 60) return "C";
  if (score >= 40) return "D";
  return "F";
}

/** Inputs to {@link scoreExtension}. */
export interface ScoreInput {
  manifest: Manifest;
  manifestPath?: string;
  /** Raw manifest YAML source (for spacing/readability checks). */
  manifestSource?: string;
  readme: string;
  /** Model type strings declared by this extension. */
  types?: string[];
  /** Method names per type, e.g. `{ "@me/tool": ["run", "sync"] }`. */
  methodsByType?: Record<string, string[]>;
  /** Parsed `deno doc --json` output for the entrypoints. */
  docJson?: unknown;
  /** Raw `deno doc --lint` output (empty string means clean). */
  lintStdout?: string;
  /** Definition-config issues from `definitions-lint.ts`. */
  definitionIssues?: DefinitionIssueSummary[];
  /** Version-source issues from `version-source-lint.ts`. */
  versionSourceIssues?: VersionSourceIssueSummary[];
  /** Config-lifecycle issues from `config-lifecycle-lint.ts`. */
  configLifecycleIssues?: ConfigLifecycleIssueSummary[];
  /** User-guidance issues from `user-guidance-lint.ts`. */
  userGuidanceIssues?: UserGuidanceIssueSummary[];
  /** Home-path issues from `home-path-lint.ts`. */
  homePathIssues?: HomePathIssueSummary[];
  /** Whether the dependency audit actually ran. */
  depsAudited?: boolean;
  /** Whether the dependency audit passed. */
  depsPassed?: boolean;
  /** Human-readable dependency audit detail. */
  depsDetail?: string;
}

/** Assemble all checks into a single weighted {@link ScoreResult}. */
export function scoreExtension(input: ScoreInput): ScoreResult {
  const {
    manifest,
    readme,
    types = [],
    methodsByType = {},
    docJson,
    lintStdout = "",
  } = input;

  const coverage = checkCoverage(readme, types, methodsByType);
  // Raw YAML is required for the spacing check; fall back to re-serializing
  // the parsed manifest when a caller does not supply the source.
  const manifestSource = input.manifestSource ?? "";
  const examples = checkExamples(manifestSource, readme);
  // The config-lifecycle contract applies to extensions that manage config via
  // a `setup` method; an extension without one has nothing to document or score.
  const hasSetupMethod = Object.values(methodsByType).some((names) =>
    names.includes("setup")
  );

  const checks: CheckResult[] = [
    checkManifest(manifest),
    checkPitch(manifestSource),
    checkManual(manifest, hasSetupMethod),
    checkOrder(manifestSource),
    checkNoMethodsSection(manifestSource),
    checkInstallStep(manifestSource),
    checkFormat(manifestSource),
    examples.check,
    checkExplain(examples.examples),
    checkSections(readme, manifest, hasSetupMethod),
    checkSetup(readme, hasSetupMethod),
    checkSubstance(readme),
    checkUpgrade(readme),
    checkSingleEntrypoint(manifest, manifestSource, readme),
    checkPackaging(manifest),
    checkMetadata(manifest),
    checkArtifacts(manifest),
    coverage.check,
    checkDefinitions(input.definitionIssues ?? []),
    checkVersionSource(input.versionSourceIssues ?? []),
    checkConfigLifecycle(input.configLifecycleIssues ?? []),
    checkUserGuidance(input.userGuidanceIssues ?? []),
    checkHomePaths(input.homePathIssues ?? []),
    checkSymbols(docJson),
    checkFastTypes(lintStdout),
    checkDeps(
      input.depsAudited ?? false,
      input.depsPassed ?? false,
      input.depsDetail,
    ),
  ];

  const earned = checks.reduce((sum, c) => sum + c.earned, 0);
  const score = Math.round((earned / MAX_SCORE) * 100);

  const nextActions = checks
    .filter((c) => c.status !== "pass" && c.note)
    .map((c) => `${c.id}: ${c.note}`);

  const missing: string[] = [];
  if (!manifest.name) missing.push("name");
  if (!manifest.description) missing.push("description");
  if (!manifest.repository) missing.push("repository");
  if (!manifest.license) missing.push("license");
  if (!manifest.additionalFiles?.length) missing.push("additionalFiles");

  return {
    name: manifest.name ?? "(unnamed)",
    manifest: input.manifestPath ?? "manifest.yaml",
    score,
    grade: gradeFor(score),
    earned,
    earnedMax: MAX_SCORE,
    checks,
    coverage: coverage.coverage,
    examples: examples.examples,
    missing,
    nextActions,
    definitionIssues: input.definitionIssues ?? [],
    configLifecycleIssues: input.configLifecycleIssues ?? [],
    userGuidanceIssues: input.userGuidanceIssues ?? [],
    homePathIssues: input.homePathIssues ?? [],
  };
}

// ---------------------------------------------------------------------------
// README contract scaffolding
// ---------------------------------------------------------------------------

/** Render a conformant README skeleton for a manifest. */
export function renderReadmeTemplate(m: Manifest): string {
  const name = m.name ?? "@collective/my-extension";
  return `# ${name}

## What it does

One short paragraph: the problem this solves, who it is for, and the side
effects (files written, services started, APIs called). A reader should be able
to decide in 30 seconds whether this extension is relevant.

## Install

\`\`\`sh
swamp extension pull ${name}
\`\`\`

## Configuration

Set these global arguments when creating a model:

| Argument | Type | Default | Description |
| -------- | ---- | ------- | ----------- |
| \`exampleArg\` | string | \`"default"\` | What it controls. |

## Setup

Configuration is precious and cumulative. Run the \`setup\` method with no
arguments to see every detected value — including config this extension or
another has already saved — and how to change it. Pass values as \`--input\` to
have them validated and persisted, even when they are incomplete; the model
enables each capability automatically as soon as its config is present.

\`\`\`sh
# Show detected/persisted config and how to change it.
swamp model method run my-model setup

# Persist a (partial) value and let the next capability switch on.
swamp model method run my-model setup --input exampleArg=value
\`\`\`

## Examples

\`\`\`sh
# Create the model with a non-default option.
swamp model create ${name} my-model --global-arg exampleArg=value

# Run the primary method.
swamp model method run my-model run

# Run offline (no network access).
swamp model method run my-model run --input offline=true
\`\`\`

## Upgrade

Upgrade an existing install with the single ${name}-upgrade workflow: it
migrates the model definition, rebuilds or reconciles anything on the host,
restarts the service, and reports any user input it still needs.

\`\`\`sh
# Upgrade an existing model in place. Re-running it is safe (idempotent).
swamp workflow run ${name}-upgrade --input model=my-model
\`\`\`

## Details

Describe the models this extension ships and what each method does. Include
resources produced, prerequisites (services, credentials, network), and any
caveats. When methods take arguments, give each a row below.

| Method | Arguments | Produces |
| ------ | --------- | -------- |
| \`run\` | none | a \`result\` resource |

## License

MIT — see LICENSE.
`;
}
