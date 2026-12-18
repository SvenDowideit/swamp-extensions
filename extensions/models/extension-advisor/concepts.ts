// The concept model: what a user of swamp can choose to use, and which files
// constitute it. Commits are classified into these concepts by the files they
// touch - never by words in their subject, and never by where a directory sits
// in the tree.
//
// DERIVATION RULES (mechanical; see docs/extension-advisor-plan.md section 24)
//
// R1 UNIT  A concept may only exist for a unit swamp itself declares:
//          design/primitives/<x>.md, design/surfaces/<x>.md,
//          design/enablers/<x>.md, or packages/<x>/.
// R2 COVER  Every unit in R1 is claimed by exactly one concept or listed in
//          INTERNAL with a reason. `coverage()` fails and names the orphan.
// R3 ADD   A new concept needs: an unclaimed unit; >=1 manual page that
//          resolves; a user_asks sentence that is not a paraphrase of an
//          existing one; and >=2 commits in the window (or 1 in a brand-new
//          area).
// R4 MERGE Two concepts co-changing in >=80% of their commits are merged.
// R5 SPLIT A concept whose >=3 sub-concepts each appear in >=20% of its
//          commits with disjoint path sets (Jaccard < 0.1) is split.
// R6 KEEP  A concept with no commits for 12 months keeps its claims and is
//          shown as dormant. Nothing is deleted silently.
// R7 NO INVENTED CONCEPTS  A unit with no manual page goes in INTERNAL with a
//          reason: counted, never displayed.
// R8 PRECEDENCE  Longest matching path prefix wins; a claim ending in * beats
//          a bare directory of equal length; a real tie is a test failure.

export type Concept = {
  id: string;
  name: string;
  meaning: string;
  user_asks: string;
  sub: string[];
  paths: string[];
  design: string[];
  manuals: string[];
};

export const CONCEPTS: Concept[] = [
  {
    id: "behaviors",
    name: "Behaviors and methods",
    meaning:
      "The unit of automation: a behavior declares typed arguments, exposes methods that do the work, and records what each run wrote.",
    user_asks:
      "How do I describe a piece of work once and run it with arguments?",
    sub: [
      "behavior types and schemas",
      "method runs and arguments",
      "factories and many instances",
      "search and inspection",
    ],
    paths: [
      "src/domain/models",
      "src/domain/definitions",
      "src/domain/inputs",
      "src/domain/runtime",
      "src/cli/commands/model*",
      "src/cli/commands/behavior*",
      "src/cli/commands/type_*",
    ],
    design: [
      "primitives/behaviors.md",
      "enablers/inputs.md",
      "enablers/input-pinning.md",
      "enablers/cross-workspace-behavior-search.md",
    ],
    manuals: [
      "your-first-automation",
      "reuse-a-behavior-with-the-factory-pattern",
    ],
  },
  {
    id: "workflows",
    name: "Workflows, steps and jobs",
    meaning:
      "A workflow orders steps that run in sequence or as parallel lanes, one of which may be a job placed on another machine; runs can suspend, resume and be cancelled.",
    user_asks:
      "How do I chain steps, run them in parallel, and recover a run that stopped?",
    sub: [
      "step ordering and dependencies",
      "fan-out lanes",
      "suspension and resume",
      "retry and cancel",
      "cross-workspace workflow search",
    ],
    paths: ["src/domain/workflows", "src/cli/commands/workflow*"],
    design: [
      "primitives/workflows.md",
      "enablers/cross-workspace-workflow-search.md",
      "enablers/run-tracker.md",
      "enablers/signals.md",
    ],
    manuals: [
      "understanding-workflow-suspension",
      "cancel-a-stuck-run",
      "make-workflows-idempotent",
      "gate-a-workflow-with-manual-approval",
    ],
  },
  {
    id: "data",
    name: "Data, versions and expressions",
    meaning:
      "Every run writes versioned data; later steps read an earlier step's data by expression instead of re-fetching it, and can query across history.",
    user_asks:
      "How do I pass one step's result to the next, and read it back a month later?",
    sub: [
      "resources and versions",
      "expressions and lookups",
      "data query",
      "output summaries",
      "retention",
    ],
    paths: [
      "src/domain/data",
      "src/domain/expressions",
      "src/domain/reports",
      "src/domain/summary",
      "src/domain/retention",
      "src/domain/models/data_*",
      "src/domain/models/output_summary*",
      "src/cli/commands/data_*",
      "src/cli/commands/report*",
      "src/cli/commands/summarise*",
    ],
    design: [
      "primitives/data.md",
      "enablers/expressions.md",
      "enablers/data-query.md",
      "enablers/reports.md",
      "enablers/output-summary-index.md",
    ],
    manuals: ["working-with-data", "cel-expressions"],
  },
  {
    id: "storage",
    name: "Datastores and migration",
    meaning:
      "Where run data is kept: a local directory, S3, GCS or an extension backend, in the v2 format or the v3 commit-log format, with locks that stop two writers clobbering each other.",
    user_asks:
      "Where does my data live, is it safe with two machines, and how do I move to the new format without losing history?",
    sub: [
      "v2 and v3 formats",
      "migration and rehearsal",
      "locks and writer leases",
      "garbage collection",
    ],
    paths: [
      "src/domain/datastore",
      "src/domain/datastore_v3",
      "src/cli/commands/datastore_*",
    ],
    design: ["enablers/datastores.md", "enablers/datastore-litestream.md"],
    manuals: ["create-a-v3-datastore", "migrate-a-v2-datastore-to-v3"],
  },
  {
    id: "lifecycle",
    name: "Lifecycle state, timers and triggers",
    meaning:
      "A behavior can declare states such as draft, review and approved, refuse a method from the wrong one, and be moved along by a person, a timer or a trigger.",
    user_asks:
      "Can swamp refuse a step in the wrong state, and run one on a schedule?",
    sub: [
      "declared states and transitions",
      "guards inside workflows",
      "timers and schedules",
      "triggers fired by state changes",
      "state search",
    ],
    paths: [
      "src/domain/models/lifecycle*",
      "src/domain/models/state_search_gate.ts",
      "src/domain/models/firing_anchor.ts",
      "src/cli/commands/model_lifecycle*",
    ],
    design: [
      "enablers/lifecycles.md",
      "enablers/lifecycle-timers-triggers.md",
      "enablers/lifecycle-state-search.md",
      "enablers/lifecycle-rules-and-events.md",
    ],
    manuals: [
      "your-first-lifecycle",
      "branch-a-workflow-on-lifecycle-state",
      "stop-lifecycle-timers-and-triggers",
      "repair-a-behaviors-lifecycle-state",
    ],
  },
  {
    id: "machines",
    name: "Running work on other machines",
    meaning:
      "A step can run somewhere else: another machine on your tailnet, a serve host, or a fleet of workers, with readiness and health reported back.",
    user_asks: "How do I run this on my other machines instead of here?",
    sub: [
      "remote execution",
      "worker fleet and readiness",
      "remote telemetry",
    ],
    paths: [
      "src/domain/remote",
      "src/domain/worker",
      "src/cli/commands/worker*",
    ],
    design: [
      "enablers/remote-execution.md",
      "enablers/remote-execution-telemetry.md",
      "enablers/remote-execution-telemetry-benchmark.md",
    ],
    manuals: ["remote-execution"],
  },
  {
    id: "serve",
    name: "Serving continuously",
    meaning:
      "swamp serve is swamp running as a service: it holds schedules, webhooks and a host that can serve several workspaces behind one address, with dashboards to watch it.",
    user_asks:
      "How do I leave swamp running so schedules and webhooks fire when I am not at the prompt?",
    sub: [
      "serve and its host",
      "several workspaces on one host",
      "local dashboard",
      "host console",
      "TLS and reachability",
      "federation between serves",
    ],
    paths: [
      "src/domain/serve",
      "src/cli/commands/serve*",
      "src/cli/commands/dashboard*",
      "packages/dashboard",
    ],
    design: [
      "primitives/serve.md",
      "surfaces/serve-via-host.md",
      "surfaces/host-console.md",
      "surfaces/local-dashboard.md",
      "surfaces/dashboard-themes.md",
      "surfaces/serve-workspaces.md",
      "enablers/serve-federation.md",
    ],
    manuals: ["set-up-tls-for-swamp-serve", "see-several-serves-from-one-hub"],
  },
  {
    id: "workspace",
    name: "Workspaces and promotion",
    meaning:
      "A workspace is the container your behaviors, workflows and data live in; it can be created, imported, shared and promoted from your machine to a serve host, keeping its data.",
    user_asks:
      "How do I keep one job's state separate from another's, and move it to a machine that stays on?",
    sub: [
      "creating and importing",
      "the workspace registry",
      "promotion to a host",
      "naming and errors",
    ],
    paths: [
      "src/domain/workspace",
      "src/domain/promotion",
      "src/cli/commands/workspace*",
    ],
    design: ["surfaces/workspace.md", "surfaces/workspace-promotion.md"],
    manuals: ["promote-your-first-workspace", "workspace-commands"],
  },
  {
    id: "access",
    name: "Identity, grants and permissions",
    meaning:
      "Who may do what: signing in, API keys for scripts, collective tokens for CI, and grants that name the people and collectives allowed to use a host or a behavior.",
    user_asks:
      "Who can read my run data, and how do I let a teammate or a CI job in without handing over my login?",
    sub: [
      "sign-in and API keys",
      "collective tokens",
      "grants and roles",
      "the auth gate on a serve",
    ],
    paths: [
      "src/domain/access",
      "src/domain/auth",
      "src/domain/identity",
      "src/cli/commands/access_*",
      "src/cli/commands/auth_*",
      "src/cli/commands/invite*",
      "src/cli/commands/subscription*",
    ],
    design: ["enablers/access-control.md", "surfaces/auth-gate.md"],
    manuals: ["authenticate-with-api-keys", "set-up-two-factor-authentication"],
  },
  {
    id: "vaults",
    name: "Secrets and vaults",
    meaning:
      "Passwords and tokens stay in a vault rather than in a behavior's arguments, and are resolved at run time so they never reach the data store or the logs.",
    user_asks:
      "Where do the passwords live, and how do I stop a secret showing up in logs or stored data?",
    sub: [
      "vault types",
      "secret references in arguments",
      "masking and redaction",
      "doctor checks for vaults",
    ],
    paths: [
      "src/domain/vaults",
      "src/domain/secrets",
      "src/domain/models/sensitive*",
      "src/domain/models/secret_destinations*",
      "src/cli/commands/vault*",
    ],
    design: [
      "primitives/vaults.md",
      "enablers/typed-secrets.md",
      "enablers/doctor-vaults.md",
      "enablers/doctor-secrets.md",
    ],
    manuals: ["storing-secrets"],
  },
  {
    id: "extensions",
    name: "Extensions and publishing",
    meaning:
      "Extensions are how swamp learns new skills: a manifest declaring types and methods, tests, a version, a licence, a quality score, and a publish step that others pull from.",
    user_asks:
      "How do I write, test, score and publish an extension, and how do I judge someone else's before installing it?",
    sub: [
      "manifest and declared types",
      "publish, pull and versions",
      "quality scoring and licences",
      "trusted collectives",
    ],
    paths: [
      "src/domain/extensions",
      "src/cli/commands/extension*",
      "packages/extension-scoring",
    ],
    design: ["primitives/extensions.md"],
    manuals: ["publish-an-extension", "set-up-extension-trust"],
  },
  {
    id: "apps",
    name: "Apps",
    meaning:
      "An app is a sandboxed web page that reads swamp data and is published as an extension, so a view of your runs can be served next to the dashboard and opened by other people.",
    user_asks:
      "Can I build my own page over swamp's data and let my team open it?",
    sub: [
      "app platform and SDK",
      "sandbox and permissions",
      "publishing an app",
    ],
    paths: [
      "src/domain/apps",
      "src/cli/commands/app_*",
      "packages/app-platform",
      "packages/app-sdk",
      "packages/client",
      "packages/testing",
    ],
    design: ["surfaces/apps.md"],
    manuals: [],
  },
  {
    id: "agents",
    name: "Agents and automation",
    meaning:
      "Work can be handed to a coding agent: swamp start opens a task, the agent session records what it did, and swampify offers to turn a repeated chore into a behavior; MCP exposes swamp's data to the agent itself.",
    user_asks:
      "How do I get an agent to do this, and how do I stop re-explaining the same chore every week?",
    sub: [
      "swamp start and tasks",
      "agent sessions and their records",
      "swampify offers",
      "bundled skills",
      "MCP tools",
    ],
    paths: [
      "src/domain/agent_sessions",
      "src/domain/start",
      "src/cli/commands/start*",
      "src/cli/commands/agent_*",
      "skills",
    ],
    design: [
      "surfaces/agent.md",
      "surfaces/agent-interface.md",
      "surfaces/agent-sessions.md",
      "surfaces/swampify.md",
      "surfaces/mcp.md",
      "surfaces/start.md",
    ],
    manuals: [
      "start-a-task-with-swamp-start",
      "write-workflow-guidance-for-agents",
    ],
  },
  {
    id: "intake",
    name: "Work arriving from outside",
    meaning:
      "What comes at you: a webhook from GitHub, Linear, Stripe or Jira that starts a workflow, an issue pulled in as a task, and the inbox of notices swamp leaves for you.",
    user_asks:
      "How do I make an outside event start work, and where do I look for what needs me?",
    sub: [
      "webhook endpoints and secret validation",
      "issue sources and redaction",
      "the inbox",
      "account notices",
    ],
    paths: [
      "src/domain/webhooks",
      "src/domain/issues",
      "src/domain/inbox",
      "src/domain/account_notices",
      "src/cli/commands/webhook*",
      "src/cli/commands/inbox*",
      "src/cli/commands/issue*",
    ],
    design: ["surfaces/inbox.md", "surfaces/account-notices.md"],
    manuals: ["set-up-webhooks", "inbox-commands"],
  },
  {
    id: "audit",
    name: "What happened, and is it healthy",
    meaning:
      "A record of what swamp did: an audit timeline of runs and changes, traces that can be exported to a collector, and doctor checks that say whether the install, datastore, extensions and secrets are in order.",
    user_asks: "Why did that run do that, and is my install broken somewhere?",
    sub: [
      "audit timeline",
      "traces and telemetry",
      "doctor checks",
      "serve phase timings",
    ],
    paths: [
      "src/domain/audit",
      "src/domain/serve_audit",
      "src/domain/telemetry",
      "src/domain/diagnostics",
      "src/cli/commands/doctor*",
      "src/cli/commands/audit_*",
      "src/cli/commands/telemetry*",
    ],
    design: [
      "surfaces/audit.md",
      "surfaces/audit-doctor.md",
      "enablers/serve-audit.md",
      "enablers/serve-phase-telemetry.md",
    ],
    manuals: ["use-the-audit-timeline", "set-up-opentelemetry", "doctor"],
  },
  {
    id: "repo",
    name: "The swamp repo and upgrades",
    meaning:
      "A repo is swamp's own state in a directory: the behaviors and workflows you wrote, the extensions it pulled, and the version of swamp that reads them; upgrading swamp updates that state.",
    user_asks:
      "How do I upgrade swamp itself without breaking what is in here?",
    sub: [
      "repo layout and init",
      "upgrade and migrations",
      "source checkout",
      "extension install state",
    ],
    paths: [
      "src/domain/repo",
      "src/domain/source",
      "src/domain/update",
      "src/cli/commands/repo_*",
      "src/cli/commands/source*",
      "src/cli/commands/update*",
      "src/cli/commands/version*",
    ],
    design: ["surfaces/repo.md"],
    manuals: ["troubleshoot-your-swamp-repo"],
  },
  {
    id: "cli",
    name: "The command surface",
    meaning:
      "The shape of swamp from a terminal: which commands and flags exist, what they print, whether there is a JSON form for scripts, and how failures are worded.",
    user_asks:
      "Is there a flag for this, can I pipe it into something, and what does that error mean?",
    sub: [
      "commands and flags",
      "JSON output and exit codes",
      "help and completions",
      "error wording",
    ],
    paths: ["src/cli", "src/domain/terminology"],
    design: [],
    manuals: ["set-up-shell-completions"],
  },
];

export type InternalUnit = { path: string; reason: string };

// Units that are deliberately not concepts (R7). Everything here is counted in
// the "internal changes" total and never displayed as a capability.
export const INTERNAL: InternalUnit[] = [
  {
    path: "src/domain/events",
    reason:
      "event bus used by triggers and webhooks; no user acts on it directly",
  },
  {
    path: "src/domain/quest",
    reason:
      "single genesis pass; no design doc and no manual page, so no concept",
  },
  {
    path: "src/domain/health",
    reason: "health probes behind serve; surfaced through audit and doctor",
  },
  {
    path: "src/domain/crypto",
    reason:
      "shared encryption helpers used by vaults and datastores; no user surface",
  },
  {
    path: "design/architecture.md",
    reason: "describes the whole system, not one concept",
  },
  {
    path: "design/operations.md",
    reason: "cross-cutting operations notes, not one concept",
  },
  { path: "design/README.md", reason: "index of the design tree" },
  {
    path: "design/surfaces/*.schema.json",
    reason:
      "json schemas for agent session and swampify records; faces of agents",
  },
];

export type Claim = { concept: string; claim: string; score: number };

function scoreOf(claim: string): number {
  return claim.endsWith("*") ? claim.length - 1 + 0.5 : claim.length;
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$" + "&");
}

function matches(file: string, claim: string): boolean {
  if (!claim.includes("*")) {
    return file === claim || file.startsWith(claim + "/");
  }
  const pattern = "^" +
    claim.split("*").map(escapeRegex).join("[^/]*") +
    "$";
  return new RegExp(pattern).test(file);
}

export function claimsFor(file: string): Claim[] {
  const out: Claim[] = [];
  for (const concept of CONCEPTS) {
    const claims = [
      ...concept.paths,
      ...concept.design.map((d) => "design/" + d),
    ];
    for (const claim of claims) {
      if (matches(file, claim)) {
        out.push({ concept: concept.id, claim, score: scoreOf(claim) });
      }
    }
  }
  return out.sort((a, b) => b.score - a.score);
}

// R8: the longest matching claim wins. A real tie means the boundary was never
// decided, so it is reported instead of being resolved by iteration order.
export function conceptForPath(file: string): {
  id: string | null;
  tied: string[];
} {
  const hits = claimsFor(file);
  if (hits.length === 0) return { id: null, tied: [] };
  const top = hits[0].score;
  const winners = hits.filter((h) => h.score === top);
  const ids = [...new Set(winners.map((w) => w.concept))];
  if (ids.length > 1) return { id: null, tied: ids };
  return { id: ids[0], tied: [] };
}

export function isInternalPath(file: string): boolean {
  return INTERNAL.some((unit) => matches(file, unit.path));
}

export type CoverageRow = {
  unit: string;
  concept: string | null;
  internal: boolean;
  tied: string[];
};

export type Coverage = {
  rows: CoverageRow[];
  unclaimed: string[];
  ties: CoverageRow[];
  perConcept: Record<string, number>;
};

// R2: every unit swamp declares must be claimed by exactly one concept, or be
// declared internal with a reason. Anything else is an orphan and is returned
// so that a new area of swamp fails loudly instead of disappearing.
export function coverageReport(units: string[]): Coverage {
  const internal = INTERNAL.map((u) => u.path);
  const isInternal = (unit: string) =>
    internal.some((claim) => matches(unit, claim));
  const rows: CoverageRow[] = [];
  const unclaimed: string[] = [];
  const ties: CoverageRow[] = [];
  const perConcept: Record<string, number> = {};
  for (const unit of [...units].sort()) {
    if (isInternal(unit)) {
      rows.push({ unit, concept: null, internal: true, tied: [] });
      continue;
    }
    const { id, tied } = conceptForPath(unit);
    const row = { unit, concept: id, internal: false, tied };
    rows.push(row);
    if (tied.length > 1) ties.push(row);
    else if (id === null) unclaimed.push(unit);
    else perConcept[id] = (perConcept[id] ?? 0) + 1;
  }
  return { rows, unclaimed, ties, perConcept };
}
