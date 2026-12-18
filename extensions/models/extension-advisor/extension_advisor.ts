/**
 * Extension advisor - read-only change intelligence over a swamp checkout.
 *
 * Two methods answer the plan's question: what changed in swamp since the
 * version this machine runs, and when did one capability surface first appear.
 * Both are pure git reads; nothing is written outside swamp data.
 *
 * @module
 */
import { z } from "npm:zod@4";

/** What a capability is, what it covers, and where its edges are. */
export const ONTOLOGY: Record<
  string,
  {
    title: string;
    covers: string[];
    limits: string[];
    ask: string[];
    children?: { id: string; title: string; words: string[] }[];
  }
> = {
  "surface.app": {
    title: "App (a dashboard page)",
    covers: [
      "a page the local dashboard serves",
      "data read through the app host",
      "method grants to trigger work",
    ],
    limits: [
      "no filesystem writes and no shell",
      "each capability is approved, not implied",
      "not a static site behind a proxy",
    ],
    ask: [
      "does this page only render data a method already writes?",
      "would a report be enough?",
      "does it need a write, and is that grant justified?",
    ],
  },
  "trigger.webhook": {
    title: "Webhook trigger",
    covers: [
      "an outside event calls a workflow",
      "an extension-defined webhook type",
      "collective trust resolution on load",
    ],
    limits: [
      "the upstream must emit events",
      "needs a serve host to receive them",
      "not a substitute for polling a state endpoint",
    ],
    ask: [
      "does the upstream publish events at all?",
      "is a poll interval actually the contract?",
    ],
    children: [
      {
        id: "webhook.trust",
        title: "Trusting a webhook type",
        words: ["webhook type", "trusted", "collective", "untrusted"],
      },
      {
        id: "webhook.delivery",
        title: "Delivery: retries, holds, failures",
        words: ["delivery", "retry", "retries", "redeliver", "hold", "failed"],
      },
      {
        id: "webhook.payload",
        title: "Payload and filtering",
        words: ["payload", "body", "header", "signature", "filter"],
      },
    ],
  },
  "primitive.data-lookup": {
    title: "Data model and lookups",
    covers: [
      "typed resources with versioned writes",
      "CEL lookups between steps",
      "lifetime and garbage collection per resource",
    ],
    limits: [
      "one lock per behaviour, so fan out inside a method",
      "not a general-purpose database",
    ],
    ask: [
      "is the state you keep really a resource?",
      "are you re-fetching what a previous step wrote?",
    ],
    children: [
      {
        id: "data.resources",
        title: "Typed resources and versioned writes",
        words: ["resource", "versioned", "writeResource", "lifetime"],
      },
      {
        id: "data.cel",
        title: "Lookups between steps",
        words: ["cel", "lookup", "data.latest", "expression"],
      },
    ],
  },
  "primitive.serve": {
    title: "swamp serve",
    covers: [
      "the orchestrator host",
      "schedules and webhooks",
      "workspace routing and the auth gate",
    ],
    limits: ["a long-running host", "unnecessary for one-shot runs"],
    ask: ["is this a schedule on a serve that already exists?"],
    children: [
      {
        id: "serve.schedule",
        title: "Scheduled workflows",
        words: ["schedule", "cron"],
      },
      {
        id: "serve.workspaces",
        title: "Workspaces and routing",
        words: ["workspace", "router", "route"],
      },
      {
        id: "serve.auth",
        title: "Sign-in and access",
        words: ["oauth", "sign-in", "oidc", "auth gate"],
      },
    ],
  },
  "primitive.report": {
    title: "Report",
    covers: [
      "rendered after a method or workflow",
      "markdown or JSON from data",
    ],
    limits: ["read-only", "only runs when a run happens"],
    ask: ["is this interactive enough to want an app instead?"],
  },
  "lifecycle.upgrade-chain": {
    title: "Upgrade chain",
    covers: ["declared attribute migrations", "old definitions keep working"],
    limits: ["only when the model version moves", "attributes only, not data"],
    ask: ["will an existing user's stored config survive this change?"],
  },
};

/** Plain names for a commit's area, from its conventional scope. */
export const AREA: Record<string, string> = {
  workflows: "Workflows",
  serve: "The background host",
  models: "Models",
  extensions: "Extensions",
  search: "Search",
  dashboard: "The dashboard",
  datastore: "Where run data is kept",
  approvals: "Approvals",
  persistence: "Saved runs",
  triggers: "Triggers",
  issue: "Filing issues",
  cli: "The command line",
  evals: "Evaluations",
  auth: "Sign-in",
  agent: "Agents",
  start: "Start page",
  test: "Tests",
};

/** A commit subject with its type, scope, issue numbers and trailers removed. */
export function titleOf(subject: string): string {
  return subject
    .replace(/^[a-z]+(\([^)]*\))?:\s*/i, "")
    .replace(/\s*\((?:swamp-club)?#\d+(?:,\s*#?\d+)*\)\s*/gi, " ")
    .replace(/\s*\(#\d+\)\s*/g, " ")
    .replace(/\s+/g, " ")
    .replace(/[\s.]+$/, "")
    .trim();
}

/** Why a change would matter to someone using swamp. */
export function whyOf(text: string): string {
  const t = text.toLowerCase();
  if (/generally available|no experimental flag|now stable/.test(t)) {
    return "now stable, so you can depend on it";
  }
  if (/break|migrat|deprecat|remove[sd]?\b/.test(t)) {
    return "changes how an existing setup behaves";
  }
  if (/renam/.test(t)) return "renamed, so old names may stop working";
  if (/add|new |support|introduc/.test(t)) return "something new you can use";
  return "behaviour changed";
}

/** The pull request a commit belongs to, from the trailing (#1234). */
export function refOf(subject: string): string | null {
  const issue = subject.match(/swamp-club#(\d+)/);
  if (issue) return "issue:" + issue[1];
  const pr = subject.match(/\(#(\d+)\)\s*$/);
  return pr ? "pr:" + pr[1] : null;
}

/** Atom keywords: a commit that mentions one of these is evidence for it. */
export const ATOM_KEYWORDS: Record<string, string[]> = {
  "surface.app": ["app.yaml", "app build", "app approve", "swamp app"],
  "trigger.webhook": ["webhook"],
  "trigger.schedule": ["schedule", "cron"],
  "primitive.vault": ["vault"],
  "primitive.data-lookup": ["lookup", "data query"],
  "primitive.report": ["report"],
  "surface.local-dashboard": ["dashboard"],
  "primitive.serve": ["serve"],
  "enabler.worker-placement": ["worker", "placement"],
  "surface.audit": ["audit"],
  "skill.bundled": ["skill"],
  "enabler.datastore": ["datastore"],
  "surface.agent-sessions": ["agent session", "swampify"],
  "lifecycle.upgrade-chain": ["upgrade"],
  "lifecycle.preflight-check": ["preflight"],
};

/** Classify a commit subject into one of five kinds. */
export function classifyKind(subject: string, body = ""): string {
  const head = subject.toLowerCase();
  const text = (subject + " " + body).toLowerCase();
  const prefix = head.match(/^([a-z]+)[(:!]/);
  if (prefix) {
    const p = prefix[1];
    if (p === "feat" || p === "feature" || p === "add") return "feature";
    if (p === "fix" || p === "bugfix") return "fix";
    if (p === "refactor" || p === "perf" || p === "chore") return "refactor";
    if (p === "docs" || p === "doc") return "docs";
    if (p === "test" || p === "tests") return "test";
  }
  if (/\b(fix|fixed|repair|regression|bug)\b/.test(text)) return "fix";
  if (/\b(add|added|new|introduce|implement|support)\b/.test(text)) {
    return "feature";
  }
  if (/\b(rename|move|refactor|split|extract|tidy)\b/.test(text)) {
    return "refactor";
  }
  if (/\b(doc|docs|readme|comment)\b/.test(text)) return "docs";
  return "other";
}

/** Which capability atoms a commit subject and body mention. */
export function atomsOf(subject: string, body = ""): string[] {
  const text = (subject + " " + body).toLowerCase();
  return Object.entries(ATOM_KEYWORDS)
    .filter(([, words]) => words.some((w) => text.includes(w)))
    .map(([atom]) => atom);
}

/** One parsed commit. */
export interface Commit {
  sha: string;
  date: string;
  subject: string;
  scope: string;
  kind: string;
  atoms: string[];
  files: number;
  added: number;
  removed: number;
}

/** Churn from a git --shortstat line (0 when the commit is a merge or empty). */
export function statsOf(text: string): {
  files: number;
  added: number;
  removed: number;
} {
  const m = text.match(
    /(\d+) files? changed(?:, (\d+) insertions?\(\+\))?(?:, (\d+) deletions?\(-\))?/,
  );
  if (!m) return { files: 0, added: 0, removed: 0 };
  return {
    files: Number(m[1]),
    added: Number(m[2] || 0),
    removed: Number(m[3] || 0),
  };
}

const FIELD = "\u001f";
const RECORD = "\u001e";

/** Run a command and return stdout, failing loudly with stderr. */
export async function run(argv: string[], cwd?: string): Promise<string> {
  // swamp-quality-ignore deno-command: read-only git against the mirror this extension cloned; argv array, no shell, no caller text concatenated into a command.
  const cmd = new Deno.Command(argv[0], {
    args: argv.slice(1),
    cwd,
    stdout: "piped",
    stderr: "piped",
  });
  const out = await cmd.output();
  const stderr = new TextDecoder().decode(out.stderr).trim();
  if (!out.success) {
    throw new Error(
      argv[0] + " " + (argv[1] ?? "") + " failed (" + out.code + "): " + stderr,
    );
  }
  return new TextDecoder().decode(out.stdout);
}

/** Run git read-only and return stdout, failing loudly with stderr. */
export async function git(repoDir: string, args: string[]): Promise<string> {
  // swamp-quality-ignore deno-command: `git log --name-status` on the extension's own shallow clone; fixed argv, no shell, the branch is a separate argument.
  const cmd = new Deno.Command("git", {
    args: ["-C", repoDir, ...args],
    stdout: "piped",
    stderr: "piped",
  });
  const out = await cmd.output();
  const stderr = new TextDecoder().decode(out.stderr).trim();
  if (!out.success) {
    throw new Error(
      "git " + args[0] + " failed (" + out.code + "): " + stderr,
    );
  }
  return new TextDecoder().decode(out.stdout);
}

/** Parse git log output written with the field/record separators above. */
export function parseLog(stdout: string): Commit[] {
  return stdout
    .split(RECORD)
    .filter((chunk) => chunk.trim().length > 0)
    .map((chunk) => chunk.replace(/^\n/, ""))
    .filter((chunk) => chunk.length > 0)
    .map((chunk) => {
      const parts = chunk.split(FIELD);
      const [sha, date, subject] = parts;
      const rest = parts.slice(3).join(FIELD);
      const stats = statsOf(rest);
      const body = rest.replace(/\d+ files? changed[^\n]*/g, " ");
      const head = (subject || "").trim();
      const scope = (head.match(/^[a-z]+\(([^)]+)\)/) ?? [])[1] ?? "general";
      return {
        sha: (sha || "").trim(),
        date: (date || "").trim(),
        subject: head,
        scope,
        kind: classifyKind(subject || "", body),
        atoms: atomsOf(subject || "", body),
        ...stats,
      };
    })
    .filter((c) => c.sha.length === 40 && c.date.length >= 10);
}

/** One day of work, for a sparkline. */
export interface Bucket {
  date: string;
  commits: number;
  feature: number;
  fix: number;
  added: number;
  removed: number;
}

/** Bucket commits by calendar day, oldest first, gaps omitted. */
export function timelineOf(commits: Commit[]): Bucket[] {
  const days = new Map<string, Bucket>();
  for (const c of commits) {
    const date = c.date.slice(0, 10);
    const b = days.get(date) ?? {
      date,
      commits: 0,
      feature: 0,
      fix: 0,
      added: 0,
      removed: 0,
    };
    b.commits += 1;
    if (c.kind === "feature") b.feature += 1;
    if (c.kind === "fix") b.fix += 1;
    b.added += c.added;
    b.removed += c.removed;
    days.set(date, b);
  }
  return [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/** The first and last calendar day covered by a commit list. */
export function earliest(commits: Commit[]): string | null {
  const days = commits.map((c) => c.date.slice(0, 10)).sort();
  return days[0] ?? null;
}

/** The most recent calendar day in a commit list, or null when it is empty. */
export function latest(commits: Commit[]): string | null {
  const days = commits.map((c) => c.date.slice(0, 10)).sort();
  return days.length ? days[days.length - 1] : null;
}

/** Expand a leading tilde to the current user's home directory. */
export function expandHome(p: string): string {
  return p.startsWith("~") ? (Deno.env.get("HOME") || "") + p.slice(1) : p;
}

/** Whether a path exists, without throwing on a permissions error. */
export async function exists(p: string): Promise<boolean> {
  try {
    await Deno.stat(p);
    return true;
  } catch {
    return false;
  }
}

/** The git log format string used by both methods. */
export const LOG_FORMAT = ["log", "--date=iso-strict"];

/** The `--format` argument that makes git log emit parseable records. */
export function formatArg(): string {
  return "--format=" + RECORD + ["%H", "%aI", "%s", "%b"].join(FIELD);
}

/** One entry of the swamp manual index, keyed by its exact slug. */
export type SiteDoc = {
  slug: string;
  title: string;
  desc: string;
  url: string;
};

/** The manual index, parsed once. Slugs resolve exactly; nothing is fuzzy. */
export async function fetchSiteDocs(): Promise<SiteDoc[]> {
  const out: SiteDoc[] = [];
  try {
    const res = await fetch("https://swamp-club.com/docs", {
      headers: { "user-agent": "swamp-extension-advisor/1.0" },
    });
    if (!res.ok) return out;
    const html = await res.text();
    const seen = new Set<string>();
    for (
      const m of html.matchAll(
        /<a[^>]+href="(\/manual\/[^"#]+)"[^>]*>([\s\S]*?)<\/a>/gi,
      )
    ) {
      const path = m[1];
      if (seen.has(path)) continue;
      seen.add(path);
      const slug = path.split("/").pop() ?? "";
      const words = slug.replace(/-/g, " ");
      const raw = m[2].replace(/<[^>]+>/g, " ")
        .replace(/&[a-z]+;/gi, " ").replace(/\s+/g, " ").trim()
        .replace(/\s*(How-to Guides|Tutorials|Explanation)\s*→?\s*$/i, "");
      const desc = raw.toLowerCase().startsWith(words)
        ? raw.slice(words.length).trim()
        : raw;
      out.push({
        slug,
        title: words.replace(/^./, (c) => c.toUpperCase()),
        desc,
        url: "https://swamp-club.com" + path,
      });
    }
  } catch {
    // no network: cards carry no docs rather than invented ones
  }
  return out;
}

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

const CommitSchema = z.object({
  sha: z.string(),
  date: z.string(),
  subject: z.string(),
  scope: z.string(),
  kind: z.string(),
  atoms: z.array(z.string()),
  files: z.number(),
  added: z.number(),
  removed: z.number(),
});

const ScopeSchema = z.object({
  name: z.string(),
  commits: z.number(),
  features: z.number(),
  fixes: z.number(),
  timeline: z.array(z.lazy(() => BucketSchema)),
});

const BucketSchema = z.object({
  date: z.string(),
  commits: z.number(),
  feature: z.number(),
  fix: z.number(),
  added: z.number(),
  removed: z.number(),
});

const WeeklySchema = z.object({
  generatedAt: z.string(),
  url: z.string(),
  title: z.string(),
  headings: z.array(z.object({
    level: z.number(),
    text: z.string(),
    snippet: z.string(),
  })),
  links: z.array(z.object({ href: z.string(), text: z.string() })),
});

const SourceSchema = z.object({
  generatedAt: z.string(),
  path: z.string(),
  remoteUrl: z.string(),
  head: z.string(),
  headDate: z.string(),
  fetched: z.boolean(),
});

const ChangesSchema = z.object({
  generatedAt: z.string(),
  repoDir: z.string(),
  branch: z.string(),
  window: z.object({
    mode: z.string(),
    since: z.string().nullable(),
    releases: z.number().nullable(),
    from: z.string().nullable(),
    to: z.string().nullable(),
  }),
  timeline: z.array(BucketSchema),
  changes: z.array(z.object({
    ref: z.string().nullable(),
    area: z.string(),
    title: z.string(),
    why: z.string(),
    commits: z.number(),
    features: z.number(),
    from: z.string().nullable(),
    to: z.string().nullable(),
  })),
  stats: z.object({
    changes: z.number(),
    avgCommits: z.number(),
    multi: z.number(),
    maxCommits: z.number(),
  }),
  digest: z.array(z.object({
    area: z.string(),
    month: z.string(),
    commits: z.number(),
    sample: z.array(z.string()),
    why: z.string(),
  })),
  themes: z.array(z.object({
    key: z.string(),
    area: z.string(),
    commits: z.number(),
    from: z.string(),
    to: z.string(),
    act: z.string(),
    impact: z.string(),
    summary: z.string(),
    preview: z.boolean(),
    facts: z.array(z.object({
      text: z.string(),
      link: z.string(),
      why: z.string(),
    })),
    docs: z.array(z.object({
      title: z.string(),
      desc: z.string(),
      url: z.string(),
    })),
    titles: z.array(z.string()),
  })),
  docAreas: z.array(z.object({
    title: z.string(),
    desc: z.string(),
    url: z.string(),
    commits: z.number(),
    from: z.string(),
    to: z.string(),
  })),
  undocumented: z.number(),
  head: CommitSchema.nullable(),
  totals: z.object({
    commits: z.number(),
    byKind: z.record(z.string(), z.number()),
  }),
  atoms: z.array(z.object({
    id: z.string(),
    title: z.string(),
    covers: z.array(z.string()),
    limits: z.array(z.string()),
    ask: z.array(z.string()),
    commits: z.number(),
    features: z.number(),
    fixes: z.number(),
    added: z.number(),
    removed: z.number(),
    minor: z.number(),
    minorShare: z.number(),
    daysSince: z.number(),
    stability: z.string(),
    saturated: z.boolean(),
    children: z.array(z.object({
      id: z.string(),
      title: z.string(),
      commits: z.number(),
      features: z.number(),
      fixes: z.number(),
      timeline: z.array(BucketSchema),
    })),
    scopes: z.array(ScopeSchema),
    recent: z.array(z.string()),
    latestFeature: CommitSchema.nullable(),
    first: CommitSchema,
    last: CommitSchema,
    timeline: z.array(BucketSchema),
  })),
  commits: z.array(CommitSchema),
});

const WebhookSchema = z.object({
  generatedAt: z.string(),
  repoDir: z.string(),
  match: z.string(),
  count: z.number(),
  firstSeen: CommitSchema.nullable(),
  lastChange: CommitSchema.nullable(),
  stages: z.array(CommitSchema),
});

const GlobalArgsSchema = z.object({
  mirrorDir: z.string().default("~/.swamp/extension-advisor/swamp-mirror")
    .describe("The advisor's own shallow clone of the swamp repository"),
  remoteUrl: z.string().default("https://github.com/swamp-club/swamp")
    .describe("Repository ensureSource clones"),
  branch: z.string().default("HEAD")
    .describe("Ref to read"),
});

import {
  conceptOf,
  conceptReport,
  conceptWords,
  familyOf,
  parseNameStatus,
} from "./concept_history.ts";
import { collectEvidence, promptFor } from "./summary_prompt.ts";
import { conceptForPath } from "./concepts.ts";
import {
  parseSummaries,
  type Rejected,
  type Summary,
} from "./summary_ingest.ts";

/** One note that failed the rules, with how many times it has failed. */
type UnwritableNote = { id: string; reason: string; attempts: number };

/** One inference lane's result, as a batched model reply arrives. */
type LaneResult = { ok?: boolean; response?: string };

/** One manual page, and how much of the window's work points at it. */
type ManualArea = {
  title: string;
  desc: string;
  url: string;
  commits: number;
  from: string;
  to: string;
};

/** One command file as it first appeared, and how long it kept changing. */
type CommandAtom = {
  path: string;
  first: string;
  last: string;
  commits: number;
  concept: string;
};

/** Command stems that arrived together, merged into one capability. */
type CommandCluster = {
  key: string;
  stems: string[];
  paths: string[];
  first: string;
  last: string;
  commits: number;
  concept: string;
};

/** The slice of the run context these methods use. */
type RunContext = {
  globalArgs: { mirrorDir: string; remoteUrl: string; branch: string };
  writeResource: (
    kind: string,
    name: string,
    data: unknown,
  ) => Promise<unknown>;
  logger: { info: (m: string, p: unknown) => void };
};
import { claimsFor } from "./concepts.ts";

const ConceptHistorySchema = z.object({
  generatedAt: z.string(),
  window: z.object({
    from: z.string().nullable(),
    to: z.string().nullable(),
    commits: z.number(),
  }),
  cards: z.array(z.object({
    id: z.string(),
    name: z.string(),
    meaning: z.string(),
    user_asks: z.string(),
    manuals: z.array(z.string()),
    commits: z.number(),
    features: z.number(),
    fixes: z.number(),
    from: z.string(),
    to: z.string(),
    groups: z.array(z.object({
      label: z.string(),
      commits: z.number(),
      features: z.number(),
      fixes: z.number(),
      fresh: z.boolean(),
      from: z.string(),
      to: z.string(),
      months: z.array(z.object({
        month: z.string(),
        commits: z.number(),
      })),
    })),
    newGroups: z.array(z.string()),
    freshSince: z.string().nullable(),
    docs: z.array(z.object({
      slug: z.string(),
      title: z.string(),
      desc: z.string(),
      url: z.string(),
    })),
  })),
  internal: z.object({ commits: z.number(), parts: z.array(z.string()) }),
  unclaimed: z.object({ commits: z.number(), parts: z.array(z.string()) }),
});

const SummaryPromptSchema = z.object({
  generatedAt: z.string(),
  count: z.number(),
  prompt: z.string(),
  prompts: z.array(z.string()),
  promptsBlob: z.string(),
  prompt1: z.string(),
  prompt2: z.string(),
  prompt3: z.string(),
  items: z.array(z.object({
    id: z.string(),
    label: z.string(),
    concept: z.string(),
    commits: z.number(),
    first: z.string(),
    last: z.string(),
    fresh: z.boolean(),
    commands: z.array(z.string()),
    docTitle: z.string(),
    docUrl: z.string(),
  })),
});

const SummariesSchema = z.object({
  generatedAt: z.string(),
  count: z.number(),
  rejected: z.number(),
  debug: z.object({
    results: z.number(),
    replies: z.number(),
    chars: z.array(z.number()),
  }).optional(),
  unwritable: z.array(z.object({
    id: z.string(),
    reason: z.string(),
    attempts: z.number(),
  })),
  items: z.array(z.object({
    id: z.string(),
    title: z.string(),
    when: z.string(),
    points: z.array(z.string()),
  })),
});

export const model = {
  type: "@svendowideit/extension-advisor",
  version: "2026.12.18.1",
  globalArguments: GlobalArgsSchema,

  upgrades: [
    {
      toVersion: "2026.12.18.1",
      description:
        "Concept-based change reporting. Commits are now grouped by the " +
        "swamp concept their changed files belong to (17 concepts derived " +
        "from design/primitives, design/surfaces, design/enablers, " +
        "src/domain and packages), with per-grouping activity and dates. " +
        "Adds summarise and ingest, which turn that evidence into a title, " +
        "a situation and two or three lines per capability using a local " +
        "model, plus the conceptHistory and summaryPrompt resources and " +
        "summaries.unwritable. ensureSource now owns a managed mirror; the " +
        "repoDir global is gone.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
  ],
  resources: {
    changes: {
      description:
        "Commits in a swamp checkout, grouped by kind and capability",
      schema: ChangesSchema,
      lifetime: "30d",
      garbageCollection: 20,
    },
    webhook: {
      description: "The webhook trigger's own history: first appearance onward",
      schema: WebhookSchema,
      lifetime: "30d",
      garbageCollection: 20,
    },
    weekly: {
      description: "One Last Week in Swamp issue's section structure",
      schema: WeeklySchema,
      lifetime: "30d",
      garbageCollection: 10,
    },
    source: {
      description: "The managed swamp checkout the advisor maintains itself",
      schema: SourceSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
    conceptHistory: {
      description: "Commits grouped by the swamp concept their files belong to",
      schema: ConceptHistorySchema,
      lifetime: "30d",
      garbageCollection: 10,
    },
    summaryPrompt: {
      description:
        "Evidence and the prompt asking a model what a user can now do",
      schema: SummaryPromptSchema,
      lifetime: "30d",
      garbageCollection: 10,
    },
    summaries: {
      description: "What a user can now do per capability, and why it matters",
      schema: SummariesSchema,
      lifetime: "30d",
      garbageCollection: 10,
    },
  },
  methods: {
    ingest: {
      description:
        "Parse a model answer into what/why per capability, dropping any " +
        "sentence that names code, runs long, or has no evidence behind it.",
      arguments: z.object({
        text: z.string().optional(),
        text2: z.string().optional(),
        text3: z.string().optional(),
        results: z.array(z.any()).nullish()
          .describe("Fan-out results; each ok entry carries a response"),
        previous: z.array(z.object({
          id: z.string(),
          title: z.string(),
          when: z.string(),
          points: z.array(z.string()),
        })).optional().describe("Entries already written, kept and extended"),
        unwritablePrevious: z.array(z.object({
          id: z.string(),
          reason: z.string(),
          attempts: z.number(),
        })).nullish().describe("Ids rejected before, with attempt counts"),
      }),
      execute: async (
        args: {
          text?: string;
          text2?: string;
          text3?: string;
          previous?: Summary[];
          results?: LaneResult[];
          unwritablePrevious?: UnwritableNote[];
        },
        context: RunContext,
      ) => {
        const replies: string[] = [];
        for (const t of [args.text, args.text2, args.text3]) {
          if (typeof t === "string" && t.length > 0) replies.push(t);
        }
        for (const r of args.results ?? []) {
          if (r && r.ok && typeof r.response === "string" && r.response) {
            replies.push(r.response);
          }
        }
        const parsed: { items: Summary[]; rejected: Rejected[] } = {
          items: [],
          rejected: [],
        };
        for (const reply of replies) {
          const one = parseSummaries(reply);
          parsed.items.push(...one.items);
          parsed.rejected.push(...one.rejected);
        }
        if (parsed.items.length === 0 && parsed.rejected.length === 0) {
          parsed.items = parseSummaries(args.text ?? "").items;
        }
        const byId = new Map<string, Summary>();
        for (const old of args.previous ?? []) byId.set(old.id, old);
        for (const item of parsed.items) byId.set(item.id, item);
        const items = [...byId.values()];
        const blocked = new Map<string, UnwritableNote>();
        for (const old of args.unwritablePrevious ?? []) {
          blocked.set(old.id, { ...old });
        }
        for (const bad of parsed.rejected) {
          const prior = blocked.get(bad.id);
          blocked.set(bad.id, {
            id: bad.id,
            reason: bad.reason,
            attempts: (prior ? prior.attempts : 0) + 1,
          });
        }
        for (const good of items) blocked.delete(good.id);
        const unwritable = [...blocked.values()];
        context.logger.info("ingest", {
          new: parsed.items.length,
          total: items.length,
          rejected: parsed.rejected.length,
        });
        const handle = await context.writeResource("summaries", "summaries", {
          generatedAt: new Date().toISOString(),
          count: items.length,
          rejected: parsed.rejected.length,
          unwritable,
          debug: {
            results: (args.results ?? []).length,
            replies: replies.length,
            chars: replies.map((r) => r.length),
          },
          items,
        });
        return { dataHandles: [handle] };
      },
    },
    summarise: {
      description:
        "Gather the evidence for every capability, then build the prompt that " +
        "asks a model what a user can now do with it and why it matters.",
      arguments: z.object({
        since: z.string().optional().describe("Date or ref to read from"),
        releases: z.number().int().positive().default(4000)
          .describe("Commits to keep when since is empty"),
        maxItems: z.number().int().positive().default(120)
          .describe("Cap on how many capabilities go into one prompt"),
        offset: z.number().int().min(0).default(0)
          .describe("Skip this many items, so batches cover the whole list"),
        batches: z.number().int().positive().default(3)
          .describe("How many prompts to build, for parallel model lanes"),
        fromEnd: z.boolean().default(false)
          .describe("Take the oldest unwritten items instead of the newest"),
        skip: z.array(z.any()).optional()
          .describe("Entries already written; their ids are left out"),
        blocked: z.array(z.any()).nullish()
          .describe("Ids already rejected twice; not worth another attempt"),
      }),
      execute: async (
        args: {
          since?: string;
          releases: number;
          maxItems: number;
          offset: number;
          batches: number;
          fromEnd: boolean;
          skip?: Summary[];
          blocked?: UnwritableNote[];
        },
        context: RunContext,
      ) => {
        const dir = expandHome(context.globalArgs.mirrorDir);
        if (!(await exists(dir + "/.git"))) {
          throw new Error("No source: run ensureSource first (" + dir + ")");
        }
        const branch = context.globalArgs.branch || "HEAD";
        const format = "--format=" + RECORD +
          ["%H", "%aI", "%s"].join(FIELD);
        const argv = ["log", "--name-status", "--date=iso-strict", format];
        if (args.since) argv.push("--since=" + args.since);
        else argv.push("-n", String(args.releases));
        argv.push(branch);
        const records = parseNameStatus(await git(dir, argv));
        for (const record of records) {
          record.kind = classifyKind(record.subject);
        }
        const index = await fetchSiteDocs();
        const bySlug = new Map(index.map((d) => [d.slug, d]));
        const report = conceptReport(
          records,
          (slug) => bySlug.get(slug) ?? null,
        );
        const items = await collectEvidence(records, report, {
          claimsFor,
          familyOf,
          conceptWords,
          conceptOf,
          read: async (path: string) => {
            try {
              return await Deno.readTextFile(dir + "/" + path);
            } catch {
              return null;
            }
          },
        });
        const added = new Map<string, CommandAtom>();
        for (const record of records) {
          const month = record.date.slice(0, 7);
          for (const file of record.files) {
            if (!file.path.startsWith("src/cli/commands/")) continue;
            if (file.path.endsWith("_test.ts")) continue;
            const stem = file.path.slice("src/cli/commands/".length)
              .replace(/\.ts$/, "");
            if (stem.includes("/")) continue;
            const hit = added.get(stem);
            if (!hit) {
              if (file.status !== "A") continue;
              added.set(stem, {
                path: file.path,
                first: month,
                last: month,
                commits: 1,
                concept: conceptForPath(file.path).id ?? "",
              });
            } else {
              hit.commits += 1;
              if (month < hit.first) hit.first = month;
              if (month > hit.last) hit.last = month;
            }
          }
        }
        const clusters = new Map<string, CommandCluster>();
        for (const [stem, v] of added) {
          const toks = stem.split("_");
          const key = toks.length > 2 ? toks.slice(0, 2).join("_") : stem;
          const hit = clusters.get(key);
          if (!hit) {
            clusters.set(key, {
              key,
              stems: [stem],
              paths: [v.path],
              first: v.first,
              last: v.last,
              commits: v.commits,
              concept: v.concept,
            });
          } else {
            hit.stems.push(stem);
            hit.paths.push(v.path);
            if (v.first < hit.first) hit.first = v.first;
            if (v.last > hit.last) hit.last = v.last;
            hit.commits += v.commits;
          }
        }
        const flagsOf = async (path: string): Promise<string[]> => {
          try {
            const text = await Deno.readTextFile(dir + "/" + path);
            const found = [...text.matchAll(/"(--[a-zA-Z0-9-]+)"/g)]
              .map((m) => m[1]);
            return [...new Set(found)].slice(0, 14);
          } catch {
            return [];
          }
        };
        const docItems = [];
        for (const record of records) {
          const month = record.date.slice(0, 7);
          for (const file of record.files) {
            if (file.status !== "A") continue;
            if (!file.path.startsWith("design/")) continue;
            if (!file.path.endsWith(".md")) continue;
            const slug = file.path.slice("design/".length).replace(/\.md$/, "");
            const cid = conceptForPath(file.path).id ?? "";
            const card = report.cards.find((x) => x.id === cid);
            let docHeader: string[] = [];
            try {
              const text = await Deno.readTextFile(dir + "/" + file.path);
              docHeader = text.split("\n").map((l) => l.trim())
                .filter((l) =>
                  l.length > 0 && l !== "---" && !l.startsWith("#")
                )
                .slice(0, 12).map((l) => l.slice(0, 110));
            } catch {
              docHeader = [];
            }
            docItems.push({
              id: "doc-" + slug.replace(/[^a-z0-9]+/gi, "-"),
              label: slug.replace(/[/_-]+/g, " "),
              concept: card ? card.name : cid,
              meaning: card ? card.meaning : "",
              fresh: true,
              first: month,
              last: month,
              commits: 1,
              files: [file.path],
              symbols: [],
              commands: [],
              flags: [],
              header: docHeader,
              doc: card && card.docs && card.docs[0] ? card.docs[0] : null,
            });
          }
        }
        const cmdItems = [];
        for (const c of clusters.values()) {
          const card = report.cards.find((x) => x.id === c.concept);
          let header: string[] = [];
          try {
            const text = await Deno.readTextFile(dir + "/" + c.paths[0]);
            header = text.split("\n").map((l) => l.trim())
              .filter((l) => l.length > 0 && !l.startsWith("import "))
              .slice(0, 12).map((l) => l.slice(0, 100));
          } catch {
            header = [];
          }
          cmdItems.push({
            id: "cmd-" + c.key.replace(/_/g, "-"),
            label: c.key.replace(/_/g, " "),
            concept: card ? card.name : c.concept,
            meaning: card ? card.meaning : "",
            fresh: true,
            first: c.first,
            last: c.last,
            commits: c.commits,
            files: c.paths,
            symbols: [],
            commands: c.stems,
            flags: await flagsOf(c.paths[0]),
            header,
            doc: card && card.docs && card.docs[0] ? card.docs[0] : null,
          });
        }
        const all = [
          ...cmdItems.sort((a, b) => b.first.localeCompare(a.first)),
          ...docItems.sort((a, b) => b.first.localeCompare(a.first)),
          ...items.sort((a, b) => b.last.localeCompare(a.last)),
        ];
        const done = new Set(
          (args.skip ?? []).map((entry) => entry && entry.id).filter(
            Boolean,
          ),
        );
        for (const entry of args.blocked ?? []) {
          if (entry && entry.id) done.add(entry.id);
        }
        const pending = all.filter((item) => !done.has(item.id));
        // an empty backlog is not an error: the prompt is written with count 0
        // and the workflow's guard skips the model call
        const span = args.maxItems * args.batches;
        const start = args.fromEnd
          ? Math.max(0, pending.length - span)
          : args.offset;
        const chosen = pending.slice(start, start + args.maxItems);
        const prompts: string[] = [];
        for (let lane = 0; lane < args.batches; lane += 1) {
          const from = start + lane * args.maxItems;
          const part = pending.slice(from, from + args.maxItems);
          if (part.length === 0) break;
          prompts.push(promptFor(part));
        }
        const prompt = prompts[0] ?? "";
        context.logger.info("summarise", {
          items: items.length,
          promptChars: prompt.length,
        });
        const handle = await context.writeResource(
          "summaryPrompt",
          "summaryPrompt",
          {
            generatedAt: new Date().toISOString(),
            count: chosen.length,
            prompt,
            prompts,
            promptsBlob: prompts.join("\n===LANE===\n"),
            prompt1: prompts[0] ?? "",
            prompt2: prompts[1] ?? "",
            prompt3: prompts[2] ?? "",
            items: all.map((i) => ({
              id: i.id,
              label: i.label,
              concept: i.concept,
              commits: i.commits,
              first: i.first,
              last: i.last ?? i.first,
              fresh: i.fresh,
              commands: i.commands ?? [],
              docTitle: i.doc ? i.doc.title : "",
              docUrl: i.doc ? i.doc.url : "",
            })),
          },
        );
        return { dataHandles: [handle] };
      },
    },
    conceptHistory: {
      description:
        "Group every commit by the concept its changed files belong to, and " +
        "say what changed in each concept and which parts of it moved.",
      arguments: z.object({
        since: z.string().optional()
          .describe("Date or ref to read from; empty keeps the last releases"),
        releases: z.number().int().positive().default(4000)
          .describe("Commits to keep when since is empty"),
      }),
      execute: async (
        args: { since?: string; releases: number },
        context: {
          globalArgs: { mirrorDir: string; branch: string };
          writeResource: (
            kind: string,
            name: string,
            data: unknown,
          ) => Promise<unknown>;
          logger: { info: (m: string, p: unknown) => void };
        },
      ) => {
        const dir = expandHome(context.globalArgs.mirrorDir);
        if (!(await exists(dir + "/.git"))) {
          throw new Error("No source: run ensureSource first (" + dir + ")");
        }
        const branch = context.globalArgs.branch || "HEAD";
        const format = "--format=" + RECORD +
          ["%H", "%aI", "%s"].join(FIELD);
        const argv = ["log", "--name-status", "--date=iso-strict", format];
        if (args.since) argv.push("--since=" + args.since);
        else argv.push("-n", String(args.releases));
        argv.push(branch);
        const records = parseNameStatus(await git(dir, argv));
        for (const record of records) {
          record.kind = classifyKind(record.subject);
        }
        const index = await fetchSiteDocs();
        const bySlug = new Map(index.map((d) => [d.slug, d]));
        const report = conceptReport(
          records,
          (slug) => bySlug.get(slug) ?? null,
        );
        context.logger.info("conceptHistory", {
          commits: records.length,
          concepts: report.cards.length,
          internal: report.internal.commits,
          unclaimed: report.unclaimed.commits,
        });
        const handle = await context.writeResource(
          "conceptHistory",
          "conceptHistory",
          {
            generatedAt: new Date().toISOString(),
            ...report,
          },
        );
        return { dataHandles: [handle] };
      },
    },
    changes: {
      description:
        "Read every commit since a date or ref (or the last N commits) and " +
        "group them by kind and by capability atom.",
      arguments: z.object({
        since: z.string().optional()
          .describe("Date or ref to read from; empty keeps the last releases"),
        releases: z.number().int().positive().default(40)
          .describe("Commits to keep when since is empty"),
        includeCommits: z.boolean().default(false)
          .describe(
            "Also store the full commit list (large; the app does not need it)",
          ),
      }),
      execute: async (
        args: { since?: string; releases: number; includeCommits: boolean },
        context: {
          globalArgs: { mirrorDir: string; branch: string };
          writeResource: (
            kind: string,
            name: string,
            data: unknown,
          ) => Promise<unknown>;
          logger: { info: (m: string, p: unknown) => void };
        },
      ) => {
        const dir = expandHome(context.globalArgs.mirrorDir);
        if (!(await exists(dir + "/.git"))) {
          throw new Error("No source: run ensureSource first (" + dir + ")");
        }
        const branch = context.globalArgs.branch || "HEAD";
        const argv = ["log", "--date=iso-strict", "--shortstat", formatArg()];
        if (args.since) argv.push("--since=" + args.since);
        else argv.push("-n", String(args.releases));
        argv.push(branch);
        const commits = parseLog(await git(dir, argv));
        const byKind: Record<string, number> = {};
        for (const c of commits) {
          byKind[c.kind] = (byKind[c.kind] || 0) + 1;
        }
        const groups = new Map<string, {
          commits: number;
          features: number;
          fixes: number;
          added: number;
          removed: number;
          first: Commit;
          last: Commit;
          list: Commit[];
        }>();
        for (const c of commits) {
          for (const atom of c.atoms) {
            const g = groups.get(atom) ?? {
              commits: 0,
              features: 0,
              fixes: 0,
              added: 0,
              removed: 0,
              first: c,
              last: c,
              list: [],
            };
            g.commits += 1;
            if (c.kind === "feature") g.features += 1;
            if (c.kind === "fix") g.fixes += 1;
            g.added += c.added;
            g.removed += c.removed;
            if (c.date < g.first.date) g.first = c;
            if (c.date > g.last.date) g.last = c;
            g.list.push(c);
            groups.set(atom, g);
          }
        }
        const timeline = timelineOf(commits);
        const byRef = new Map<string, Commit[]>();
        for (const c of commits) {
          const ref = refOf(c.subject);
          if (!ref) continue;
          const list = byRef.get(ref) ?? [];
          list.push(c);
          byRef.set(ref, list);
        }
        const changeOf = (list: Commit[], ref: string | null) => {
          const dates = list.map((c) => c.date.slice(0, 10)).sort();
          const scopes = new Map<string, number>();
          for (const c of list) {
            scopes.set(c.scope, (scopes.get(c.scope) ?? 0) + 1);
          }
          const top = [...scopes.entries()].sort((a, b) => b[1] - a[1])[0];
          const titled =
            [...list].sort((a, b) => b.subject.length - a.subject.length)[0];
          return {
            ref,
            area: AREA[top?.[0] ?? ""] ?? "Swamp",
            title: titleOf(titled.subject),
            why: whyOf(titled.subject),
            commits: list.length,
            features: list.filter((c) => c.kind === "feature").length,
            from: dates[0] ?? null,
            to: dates[dates.length - 1] ?? null,
          };
        };
        const singles = commits
          .filter((c) => c.kind === "feature" && refOf(c.subject) === null)
          .map((c) => changeOf([c], null));
        const all = [
          ...[...byRef.entries()].map(([ref, list]) => changeOf(list, ref)),
          ...singles,
        ].filter((g) => g.features > 0 && g.title.length > 20);
        const changes = [...all]
          .sort((a, b) => (b.to ?? "").localeCompare(a.to ?? ""))
          .slice(0, 16);
        const stats = {
          changes: changes.length,
          avgCommits: changes.length
            ? Math.round(
              (changes.reduce((n, g) => n + g.commits, 0) / changes.length) *
                10,
            ) / 10
            : 0,
          multi: changes.filter((g) => g.commits > 1).length,
          maxCommits: changes.reduce((n, g) => Math.max(n, g.commits), 0),
        };
        const byMonthArea = new Map<string, Commit[]>();
        for (const c of commits) {
          if (c.kind !== "feature") continue;
          const area = AREA[c.scope] ?? "Swamp";
          const key = area + "|" + c.date.slice(0, 7);
          const list = byMonthArea.get(key) ?? [];
          list.push(c);
          byMonthArea.set(key, list);
        }
        const digest = [...byMonthArea.entries()]
          .map(([key, list]) => {
            const [area, month] = key.split("|");
            const titles = list.map((c) => titleOf(c.subject))
              .filter((t) => t.length > 20);
            return {
              area,
              month,
              commits: list.length,
              sample: titles,
              why: whyOf(list.map((c) => c.subject).join(" ")),
            };
          })
          .sort((a, b) =>
            b.month.localeCompare(a.month) || b.commits - a.commits
          );
        const digestStats = {
          groups: digest.length,
          avgCommits: digest.length
            ? Math.round(
              (digest.reduce((n, g) => n + g.commits, 0) / digest.length) * 10,
            ) / 10
            : 0,
          maxCommits: digest.reduce((n, g) => Math.max(n, g.commits), 0),
        };
        const STOP = new Set([
          "the",
          "and",
          "for",
          "that",
          "this",
          "with",
          "without",
          "from",
          "its",
          "into",
          "than",
          "then",
          "when",
          "what",
          "every",
          "each",
          "all",
          "any",
          "only",
          "more",
          "less",
          "under",
          "over",
          "now",
          "new",
          "not",
          "are",
          "was",
          "were",
          "has",
          "have",
          "its",
          "their",
          "they",
          "you",
          "your",
          "can",
          "may",
          "will",
          "who",
          "instead",
          "flag",
          "flags",
          "optional",
          "longer",
          "add",
          "adds",
          "work",
          "works",
          "get",
          "list",
          "through",
          "onto",
          "per",
          "on",
          "to",
          "in",
          "of",
          "or",
          "by",
          "at",
          "as",
          "an",
        ]);
        const tokens = (t: string) =>
          String(t).toLowerCase().replace(/'s\b/g, "")
            .replace(/[^a-z0-9.+#_ ]/g, " ")
            .split(/\s+/).filter((w) => w.length >= 2 && !STOP.has(w));
        const titled: { area: string; month: string; t: string }[] = [];
        for (const g of digest) {
          for (const t of g.sample ?? []) {
            titled.push({ area: g.area, month: g.month, t });
          }
        }
        const phraseCount = new Map<string, number>();
        for (const { t } of titled) {
          const w = tokens(t);
          for (let i = 0; i < w.length - 1; i++) {
            const bi = w[i] + " " + w[i + 1];
            phraseCount.set(bi, (phraseCount.get(bi) ?? 0) + 1);
            if (i < w.length - 2) {
              const tri = bi + " " + w[i + 2];
              phraseCount.set(tri, (phraseCount.get(tri) ?? 0) + 1);
            }
          }
        }
        const used = new Set<string>();
        const clean = (s: string) =>
          titleOf(s)
            .replace(/with SWAMP_EXPERIMENTAL_[A-Z_]+=\d+,\s*/gi, "")
            .replace(/^with SWAMP_EXPERIMENTAL_[A-Z_]+,\s*/i, "")
            .replace(/\s+/g, " ").trim();
        const IMPACT: Record<string, string> = {
          "Where run data is kept": "how runs store and migrate their data",
          "The background host": "how swamp runs in the background",
          "Models": "how models and their state behave",
          "Extensions": "how extensions are built and published",
          "Workflows": "how workflows execute",
          "The dashboard": "what you see in the dashboard",
          "Start page": "how you start work",
          "Search": "how you find things",
          "Sign-in": "who can reach a serve",
        };
        const docFiles = (await git(dir, ["ls-files", "design"]))
          .split("\n").filter((f) => f.endsWith(".md"));
        const docs: { path: string; title: string; text: string }[] = [];
        for (const p of docFiles) {
          try {
            const body = await Deno.readTextFile(dir + "/" + p);
            const title = (body.match(/^#\s+(.+)$/m)?.[1] ?? p).trim();
            docs.push({
              path: p,
              title,
              text: body.toLowerCase().slice(0, 40000),
            });
          } catch {
            // unreadable docs are skipped, never guessed at
          }
        }
        const siteDocs: { title: string; desc: string; url: string }[] = [];
        try {
          const res = await fetch("https://swamp-club.com/docs", {
            headers: { "user-agent": "swamp-extension-advisor/1.0" },
          });
          if (res.ok) {
            const html = await res.text();
            const seen = new Set<string>();
            for (
              const m of html.matchAll(
                /<a[^>]+href="(\/manual\/[^"#]+)"[^>]*>([\s\S]*?)<\/a>/gi,
              )
            ) {
              const path = m[1];
              if (seen.has(path)) continue;
              seen.add(path);
              const slug = path.split("/").pop() ?? "";
              const title = slug.replace(/-/g, " ").replace(
                /^./,
                (c) => c.toUpperCase(),
              );
              const raw = m[2].replace(/<[^>]+>/g, " ")
                .replace(/&[a-z]+;/gi, " ").replace(/\s+/g, " ").trim()
                .replace(
                  /\s*(How-to Guides|Tutorials|Explanation)\s*→?\s*$/i,
                  "",
                );
              const desc = raw.toLowerCase().startsWith(
                  slug.replace(/-/g, " "),
                )
                ? raw.slice(slug.replace(/-/g, " ").length).trim()
                : raw;
              siteDocs.push({
                title,
                desc,
                url: "https://swamp-club.com" + path,
              });
            }
          }
        } catch {
          // no docs index: cards fall back to commit text
        }
        const themes = [...phraseCount.entries()]
          .filter(([, n]) => n >= 3)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 60)
          .map(([phrase]) => {
            const hits = titled.filter((x) =>
              !used.has(x.t) && tokens(x.t).join(" ").includes(phrase)
            );
            for (const h of hits) used.add(h.t);
            return { phrase, hits };
          })
          .filter((t) => t.hits.length >= 2)
          .map(({ phrase, hits }) => {
            const months = [...new Set(hits.map((h) => h.month))].sort();
            const areas = new Map<string, number>();
            for (const h of hits) {
              areas.set(h.area, (areas.get(h.area) ?? 0) + 1);
            }
            const migrates = hits.some((h) =>
              /migrat|rename|remove|deprecat|break/i.test(h.t)
            );
            const stable = hits.some((h) =>
              /generally available|now stable/i.test(h.t)
            );
            const SURFACE =
              /(swamp [a-z]|--[a-z]|app\b|webhook|report\b|skill\b|manifest|extension|dashboard|start page|windows|service|mcp|api\b)/i;
            const INTERNAL =
              /(lock|reconcil|port\b|process\b|dormant|internal|test\b|validat|refus|retry|log\b|index|cursor|nonce|reaper|supervis|freeze|workspace list)/i;
            const why = (t: string) => {
              if (/swamp [a-z-]+|--[a-z-]+/.test(t)) {
                return "a new command or flag you can use";
              }
              if (
                /app\b|webhook|report\b|skill\b|manifest|extension/i.test(t)
              ) {
                return "changes what you can build or publish";
              }
              if (/serve|service|windows|systemd|daemon/i.test(t)) {
                return "changes how you run swamp";
              }
              if (/migrat|v3|storage|format/i.test(t)) {
                return "changes existing data or setup";
              }
              return "changes behaviour";
            };
            const facts = hits
              .map((h) => ({ t: clean(h.t), raw: h.t }))
              .filter((h) => h.t.length >= 25 && h.t.length <= 120)
              .map((h) => {
                let s = 0;
                if (SURFACE.test(h.t)) s += 3;
                if (INTERNAL.test(h.t)) s -= 4;
                if (/generally available|now stable/i.test(h.t)) s += 2;
                if (/SWAMP_EXPERIMENTAL|preview/i.test(h.t)) s -= 2;
                if (h.t.length <= 75) s += 1;
                return { ...h, s };
              })
              .filter((h) => h.s >= 3)
              .sort((a, b) => b.s - a.s)
              .slice(0, 1)
              .map((h) => {
                const pr = h.raw.match(/\(#(\d+)\)/);
                const issue = h.raw.match(/swamp-club#(\d+)/);
                const link = pr
                  ? "https://github.com/swamp-club/swamp/pull/" + pr[1]
                  : issue
                  ? "https://github.com/swamp-club/swamp/issues/" + issue[1]
                  : "";
                return { text: h.t, link, why: why(h.t) };
              });
            const docLinks = (() => {
              const words = phrase.split(" ").filter((x) => x.length > 2);
              const _score = (text: string) => {
                let s = text.includes(phrase) ? 10 : 0;
                for (const w of words) if (text.includes(w)) s += 1;
                return s;
              };
              const best = siteDocs.map((d) => {
                const hay = (d.title + " " + d.desc).toLowerCase();
                const longWords = words.filter((w) => w.length >= 5);
                const phraseHit = hay.includes(phrase);
                const longHits = longWords.filter((w) =>
                  hay.includes(w)
                ).length;
                const ok = phraseHit ||
                  (longWords.length > 0 && longHits >= 2) ||
                  (longWords.length === 1 && longHits === 1);
                return { ...d, s: ok ? (phraseHit ? 10 : longHits) : 0 };
              }).filter((x) => x.s >= 2).sort((a, b) => b.s - a.s)[0];
              return best
                ? [{ title: best.title, desc: best.desc, url: best.url }]
                : [];
            })();
            const titles = hits.map((h) => clean(h.t));
            const best = [...titles].sort((a, b) => a.length - b.length)[0] ??
              "";
            const preview = hits.some((h) =>
              /SWAMP_EXPERIMENTAL|preview|experimental/i.test(h.t)
            );
            return {
              key: phrase,
              area: [...areas.entries()].sort((a, b) => b[1] - a[1])[0][0],
              commits: hits.length,
              from: months[0],
              to: months[months.length - 1],
              act: migrates
                ? (stable
                  ? "ready now - plan the move"
                  : "not ready yet - watch")
                : "nothing to do",
              impact: IMPACT[
                [...areas.entries()].sort((a, b) => b[1] - a[1])[0][0]
              ] ??
                "general behaviour",
              summary: (docLinks[0]?.desc || best).slice(0, 220),
              preview,
              facts,
              docs: docLinks,
              titles,
            };
          });
        const areaMap = new Map<string, ManualArea>();
        for (const t of themes) {
          const d = (t.docs ?? [])[0];
          if (!d) continue;
          const a = areaMap.get(d.url) ?? {
            title: d.title,
            desc: d.desc,
            url: d.url,
            commits: 0,
            from: t.from,
            to: t.to,
          };
          a.commits += t.commits;
          if (t.from < a.from) a.from = t.from;
          if (t.to > a.to) a.to = t.to;
          areaMap.set(d.url, a);
        }
        const docAreas = [...areaMap.values()]
          .filter((a) => a.commits >= 2)
          .sort((a, b) => b.commits - a.commits);
        const undocumented = themes
          .filter((t) => !(t.docs ?? []).length)
          .reduce((n, t) => n + t.commits, 0);
        const result = {
          generatedAt: new Date().toISOString(),
          repoDir: dir,
          branch,
          window: {
            mode: args.since ? "since" : "releases",
            since: args.since ?? null,
            releases: args.since ? null : args.releases,
            from: earliest(commits),
            to: latest(commits),
          },
          timeline,
          changes,
          stats,
          digest,
          digestStats,
          themes,
          docAreas,
          undocumented,
          head: commits[0] ?? null,
          totals: { commits: commits.length, byKind },
          atoms: [...groups.entries()]
            .sort((a, b) => b[1].commits - a[1].commits)
            .map(([id, g]) => {
              const o = ONTOLOGY[id];
              const minor = g.list.filter((c) =>
                c.added + c.removed < 10
              ).length;
              const lastDay = g.last.date.slice(0, 10);
              const daysSince = Math.max(
                0,
                Math.round(
                  (Date.parse(new Date().toISOString().slice(0, 10)) -
                    Date.parse(lastDay)) / 86400000,
                ),
              );
              const minorShare = g.commits ? minor / g.commits : 0;
              const stability = daysSince > 14 && minorShare >= 0.5
                ? "settled"
                : daysSince <= 7 && g.commits >= 50
                ? "churning"
                : "active";
              return {
                id,
                title: o?.title ?? id,
                covers: o?.covers ?? [],
                limits: o?.limits ?? [],
                ask: o?.ask ?? [],
                commits: g.commits,
                features: g.features,
                fixes: g.fixes,
                added: g.added,
                removed: g.removed,
                minor,
                minorShare,
                daysSince,
                stability,
                first: g.first,
                last: g.last,
                timeline: timelineOf(g.list),
                recent: g.list.slice(0, 6).map(
                  (c) =>
                    c.date.slice(0, 10) + " " + c.kind.charAt(0).toUpperCase() +
                    " " + c.subject.slice(0, 90),
                ),
                latestFeature: g.list.find((c) => c.kind === "feature") ?? null,
                saturated: (() => {
                  const t = timelineOf(g.list);
                  const fw = t.filter((b) => b.feature > 0).length;
                  return t.length > 0 && fw / t.length >= 0.6;
                })(),
                children: (() => {
                  const kids = ONTOLOGY[id]?.children ?? [];
                  return kids
                    .map((k) => {
                      const list = g.list.filter((c) => {
                        const text = (c.subject + " " + c.scope).toLowerCase();
                        return k.words.some((w) => text.includes(w));
                      });
                      return {
                        id: k.id,
                        title: k.title,
                        commits: list.length,
                        features: list.filter((c) =>
                          c.kind === "feature"
                        ).length,
                        fixes: list.filter((c) => c.kind === "fix").length,
                        timeline: timelineOf(list),
                      };
                    })
                    .filter((k) => k.commits >= 8)
                    .sort((a, b) => b.commits - a.commits);
                })(),
                scopes: (() => {
                  const by = new Map<string, Commit[]>();
                  for (const c of g.list) {
                    const list = by.get(c.scope) ?? [];
                    list.push(c);
                    by.set(c.scope, list);
                  }
                  return [...by.entries()]
                    .map(([name, list]) => ({
                      name,
                      commits: list.length,
                      features: list.filter((c) => c.kind === "feature").length,
                      fixes: list.filter((c) => c.kind === "fix").length,
                      timeline: timelineOf(list),
                    }))
                    .sort((a, b) => b.commits - a.commits);
                })(),
              };
            }),
          commits: args.includeCommits ? commits : [],
        };
        const handle = await context.writeResource(
          "changes",
          "changes",
          result,
        );
        context.logger.info("Advisor: {n} commits, {a} atoms", {
          n: commits.length,
          a: result.atoms.length,
        });
        return { dataHandles: [handle] };
      },
    },
    ensureSource: {
      description:
        "Clone or refresh the advisor's own shallow swamp checkout, so no " +
        "run depends on a path that happens to exist on this machine.",
      arguments: z.object({}),
      execute: async (
        _args: Record<string, never>,
        context: {
          globalArgs: { mirrorDir: string; remoteUrl: string };
          writeResource: (k: string, n: string, d: unknown) => Promise<unknown>;
          logger: { info: (m: string, p: unknown) => void };
        },
      ) => {
        const dir = expandHome(context.globalArgs.mirrorDir);
        const remote = context.globalArgs.remoteUrl;
        let fetched = false;
        if (!(await exists(dir + "/.git"))) {
          await Deno.mkdir(dir.replace(/\/[^/]+$/, ""), { recursive: true });
          await run([
            "git",
            "clone",
            "--depth",
            "4000",
            "--branch",
            "main",
            remote,
            dir,
          ]);
        } else {
          await run([
            "git",
            "-C",
            dir,
            "fetch",
            "--depth",
            "4000",
            "origin",
            "main",
          ]);
          await run(["git", "-C", dir, "reset", "--hard", "origin/main"]);
          fetched = true;
        }
        const head = (await git(dir, ["rev-parse", "HEAD"])).trim();
        const headDate = (await git(dir, ["log", "-1", "--format=%aI"])).trim();
        const handle = await context.writeResource("source", "source", {
          generatedAt: new Date().toISOString(),
          path: dir,
          remoteUrl: remote,
          head,
          headDate,
          fetched,
        });
        context.logger.info("Source {p} at {d}", { p: dir, d: headDate });
        return { dataHandles: [handle] };
      },
    },
    weekly: {
      description:
        "Ingest one Last Week in Swamp issue: its title and its section " +
        "headings with a short snippet, so its grouping can shape the " +
        "ontology instead of being guessed at.",
      arguments: z.object({
        url: z.string()
          .default("https://lastweekinswamp.club/issues/2026-12-07.html")
          .describe("Issue URL to read"),
      }),
      execute: async (
        args: { url: string },
        context: {
          writeResource: (
            kind: string,
            name: string,
            data: unknown,
          ) => Promise<unknown>;
          logger: { info: (m: string, p: unknown) => void };
        },
      ) => {
        const res = await fetch(args.url, {
          headers: { "user-agent": "swamp-extension-advisor/1.0" },
        });
        if (!res.ok) {
          throw new Error("fetch " + res.status + " for " + args.url);
        }
        const html = await res.text();
        const strip = (s: string) =>
          s.replace(/<[^>]+>/g, " ").replace(/&[a-z]+;/gi, " ").replace(
            /\s+/g,
            " ",
          ).trim();
        const title = strip(
          html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "",
        );
        const parts = [...html.matchAll(/<h([1-3])[^>]*>([\s\S]*?)<\/h\1>/gi)];
        const headings = parts.map((m, i) => {
          const start = (m.index ?? 0) + m[0].length;
          const end = i + 1 < parts.length
            ? (parts[i + 1].index ?? html.length)
            : html.length;
          return {
            level: Number(m[1]),
            text: strip(m[2]),
            snippet: strip(html.slice(start, end)).slice(0, 180),
          };
        });
        const links = [
          ...html.matchAll(/<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi),
        ]
          .map((m) => ({
            href: m[1],
            text: m[2].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(),
          }))
          .filter((l) => l.text.length > 0 && l.href.charAt(0) !== "#")
          .slice(0, 60);
        const handle = await context.writeResource("weekly", "weekly", {
          generatedAt: new Date().toISOString(),
          url: args.url,
          title,
          headings,
          links,
        });
        context.logger.info("Weekly: {n} headings", { n: headings.length });
        return { dataHandles: [handle] };
      },
    },
    webhookHistory: {
      description:
        "Walk one capability's whole history - by default the webhook " +
        "trigger - oldest first, so its first appearance and every later " +
        "change are visible in order.",
      arguments: z.object({
        grep: z.string().default("webhook")
          .describe("Case-insensitive term that identifies the capability"),
      }),
      execute: async (
        args: { grep: string },
        context: {
          globalArgs: { mirrorDir: string; branch: string };
          writeResource: (
            kind: string,
            name: string,
            data: unknown,
          ) => Promise<unknown>;
          logger: { info: (m: string, p: unknown) => void };
        },
      ) => {
        const dir = expandHome(context.globalArgs.mirrorDir);
        const branch = context.globalArgs.branch || "HEAD";
        const argv = [
          "log",
          "--date=iso-strict",
          "--shortstat",
          "--reverse",
          "-i",
          "--grep=" + args.grep,
          formatArg(),
          branch,
        ];
        const commits = parseLog(await git(dir, argv));
        const result = {
          generatedAt: new Date().toISOString(),
          repoDir: dir,
          match: args.grep,
          count: commits.length,
          firstSeen: commits[0] ?? null,
          lastChange: commits.length ? commits[commits.length - 1] : null,
          stages: commits,
        };
        const handle = await context.writeResource(
          "webhook",
          "webhook",
          result,
        );
        context.logger.info("Advisor: {n} webhook commits", {
          n: commits.length,
        });
        return { dataHandles: [handle] };
      },
    },
  },
};
