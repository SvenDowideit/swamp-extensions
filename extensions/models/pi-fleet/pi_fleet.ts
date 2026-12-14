/**
 * `@svendowideit/pi-fleet` — the fleet view: every terminal in every tab of
 * every space on every machine, what it is doing, how it ended, whether it is
 * on the current swamp-ide, and what it costs in cpu, memory and io.
 *
 * This model is a join, not a second implementation. It reads what the owners
 * already wrote and writes one row per terminal:
 *
 *   @svendowideit/herdr-core            `fleet`    where each terminal sits
 *                                      `samples`  cpu/memory/io by pid
 *                                      `pi-sessions` which pi session, version
 *   @svendowideit/swamp-ide-pi-plugin  `usage`    turns, tokens, cost
 *
 * Nothing is sampled or scraped here: a number that no owner produced is null
 * and named in `unknown`, never a measured-looking zero.
 *
 * @module
 */
import { z } from "npm:zod@4";

/** The model type. */
export const EXT_TYPE = "@svendowideit/pi-fleet";
/** The extension version; keep in step with manifest.yaml. */
export const EXT_VERSION = "2026.12.14.1";
/** The report this model ships. */
export const REPORT_NAME = "@svendowideit/pi-fleet-report";

/** Reasons a program vanished because the host went away, not the person. */
export const HOST_ENDED = new Set([
  "host_shutdown",
  "server_stop",
  "holder_lost",
  "signaled",
  "stopped_by_restart",
]);

/** Reasons the person themselves ended it. */
export const PERSON_ENDED = new Set(["exited", "killed"]);

/**
 * What no owner can tell us yet, said plainly instead of zeroed.
 *
 * `%context` is the standing example: pi shows it in its own interface and
 * hands an extension no such number, so a figure here would be invented.
 */
export const UNKNOWNS = [
  "%context: pi does not expose the share of the model's context window in use to an extension, so it is unknown",
  "cpu, memory and io on a machine without /proc (macOS): the kernel keeps no per-process byte counter there",
  "a finished terminal: its process is gone, so cpu, memory and io are unknown, not zero",
  "cpu is the average since the process started (ps pcpu) and io is total bytes over that time, so a burst that ended is invisible",
  "io for other than the terminal's own pid: a shell's children are not sampled, so a command running under it is not in its row",
  "a person's own message count: only assistant turns reach the addin, so turns are counted and their messages are not",
  "tokens and cost for turns older than an addin that emitted usage: reported as zero, never estimated",
  "a session whose terminal carries no pi.version label: it started before the addin wrote one",
];

const GlobalArgsSchema = z.object({
  herdrType: z.string().default("@svendowideit/herdr-core").describe(
    "Behavior type that owns the terminal, sample and pi-session records.",
  ),
  addinType: z.string().default("@svendowideit/swamp-ide-pi-plugin").describe(
    "Behavior type that owns the addin usage record.",
  ),
});

const SnapshotArgsSchema = z.object({});

/**
 * The global arguments: which behaviour types own the records this model joins.
 *
 * Written out rather than inferred from the schema so the exported type does not
 * reference zod's internals, which deno doc reports as a private-type-ref.
 */
export interface GlobalArgs {
  /** Behaviour type that owns the terminal, sample and pi-session records. */
  herdrType: string;
  /** Behaviour type that owns the addin usage record. */
  addinType: string;
}

/** How a terminal left, as far as its own record can say. */
export type Fate =
  | "running"
  | "died unexpectedly"
  | "ended by a person"
  | "finished";

/** One terminal, joined with its pi session, its process sample and its usage. */
export interface FleetRow {
  terminal: string;
  machine: string;
  space: string;
  tab: string;
  agent: string;
  state: string;
  status: string;
  fate: Fate;
  reason: string;
  session: string;
  piVersion: string;
  installedVersion: string;
  versionMatch: "current" | "stale" | "unknown";
  turns: number;
  totalTokens: number;
  costUsd: number;
  pid: number | null;
  cpuPercent: number | null;
  rssBytes: number | null;
  ioBytesPerSecond: number | null;
  hot: string;
}

/** The records the join reads, as their owners wrote them. */
export interface FleetInput {
  terminals: Array<Record<string, unknown>>;
  sessions: Array<Record<string, unknown>>;
  samples: Array<Record<string, unknown>>;
  usage: Record<string, unknown> | null;
}

/**
 * Decide how a terminal left.
 *
 * A host reason is one the machine took, a person reason is one the person
 * took, and a deliberate `pi.state=exited` is a person's too, whatever the
 * terminal says. A live terminal is running whether it holds pi or a shell.
 */
export function classifyFate(terminal: Record<string, unknown>): Fate {
  const state = String(terminal.liveState ?? terminal.state ?? "");
  const reason = String(terminal.herdrReason ?? terminal.reason ?? "");
  const piState = String(terminal.piState ?? "");
  if (PERSON_ENDED.has(reason) || piState === "exited") {
    return "ended by a person";
  }
  if (HOST_ENDED.has(reason)) return "died unexpectedly";
  if ((state || "live") === "live") return "running";
  return "finished";
}

/** Join the four records into one fleet, with the stats a person asks for. */
export function buildFleet(
  input: FleetInput,
  capturedAt: string,
): { rows: FleetRow[]; fleet: Record<string, unknown> } {
  const number = (value: unknown): number =>
    typeof value === "number" && isFinite(value) ? value : 0;
  const usage = input.usage ?? {};
  const installedVersion = String(usage.addinVersion ?? "");
  const usageBySession = new Map<string, Record<string, unknown>>();
  for (
    const row of Array.isArray(usage.sessions)
      ? usage.sessions as Array<Record<string, unknown>>
      : []
  ) {
    usageBySession.set(String(row.session ?? ""), row);
  }
  const sampleBy = new Map<string, Record<string, unknown>>();
  for (const row of dedupeBy(input.samples, "terminal")) {
    sampleBy.set(String(row.terminal ?? ""), row);
  }
  const sessionBy = new Map<string, Record<string, unknown>>();
  for (const row of dedupeBy(input.sessions, "terminal")) {
    sessionBy.set(String(row.terminal ?? ""), row);
  }
  // Each pi session drives its own herdr-core instance, so several instances
  // hold a `terminal` record for the same address. One row per terminal means
  // merging those, not listing the terminal twice.
  const terminals = dedupeBy(input.terminals, "address");
  const rows: FleetRow[] = terminals.map((terminal) => {
    const address = String(terminal.address ?? "");
    const piRow = sessionBy.get(address) ?? {};
    const sample = sampleBy.get(address) ?? {};
    const sessionId = String(piRow.sessionId ?? "");
    const usageRow = usageBySession.get(sessionId);
    const piVersion = String(piRow.piVersion ?? "");
    const versionMatch = !installedVersion || !piVersion
      ? "unknown"
      : piVersion === installedVersion
      ? "current"
      : "stale";
    const where = String(terminal.where ?? "");
    const slash = where.indexOf(" / ");
    return {
      terminal: address,
      machine: String(terminal.machine ?? ""),
      space: slash >= 0 ? where.slice(0, slash) : where,
      tab: slash >= 0 ? where.slice(slash + 3) : "",
      agent: String(terminal.agent ?? ""),
      state: String(terminal.state ?? ""),
      status: String(terminal.status ?? ""),
      fate: classifyFate({
        liveState: terminal.state,
        herdrReason: terminal.reason,
        piState: piRow.piState,
      }),
      reason: String(terminal.reason ?? ""),
      session: sessionId,
      piVersion,
      installedVersion,
      versionMatch: versionMatch as FleetRow["versionMatch"],
      turns: usageRow ? number(usageRow.turns) : number(terminal.turn),
      totalTokens: number(usageRow?.totalTokens),
      costUsd: number(usageRow?.costUsd),
      pid: typeof sample.pid === "number"
        ? sample.pid as number
        : typeof terminal.pid === "number"
        ? terminal.pid as number
        : null,
      cpuPercent: typeof sample.cpuPercent === "number"
        ? sample.cpuPercent as number
        : null,
      rssBytes: typeof sample.rssBytes === "number"
        ? sample.rssBytes as number
        : null,
      ioBytesPerSecond: typeof sample.ioBytesPerSecond === "number"
        ? sample.ioBytesPerSecond as number
        : null,
      hot: String(sample.hot ?? ""),
    };
  });
  const count = (pick: (row: FleetRow) => boolean): number =>
    rows.filter(pick).length;
  const byMachine: Record<string, number> = {};
  for (const row of rows) {
    const key = row.machine || "local";
    byMachine[key] = (byMachine[key] ?? 0) + 1;
  }
  const fleet = {
    count: rows.length,
    running: count((row) => row.fate === "running"),
    diedUnexpectedly: count((row) => row.fate === "died unexpectedly"),
    endedByPerson: count((row) => row.fate === "ended by a person"),
    finishedOther: count((row) => row.fate === "finished"),
    piSessions: count((row) => row.agent === "pi"),
    piRecorded: count((row) => row.session !== ""),
    shells: count((row) => row.agent !== "pi"),
    hotCount: count((row) => row.hot !== ""),
    versionCurrent: count((row) => row.versionMatch === "current"),
    versionStale: count((row) => row.versionMatch === "stale"),
    versionUnknown: count((row) => row.versionMatch === "unknown"),
    turns: rows.reduce((sum, row) => sum + row.turns, 0),
    totalTokens: rows.reduce((sum, row) => sum + row.totalTokens, 0),
    costUsd: rows.reduce((sum, row) => sum + row.costUsd, 0),
    installedVersion,
    usageCapturedAt: String(usage.capturedAt ?? ""),
    byMachine,
    rows,
    unknown: UNKNOWNS,
    capturedAt,
  };
  return { rows, fleet };
}

/** The part of swamp's method context this model uses. */
interface MethodContext {
  globalArgs: GlobalArgs;
  logger?: {
    info: (msg: string, props?: Record<string, unknown>) => void;
  };
  writeResource: (
    spec: string,
    name: string,
    data: unknown,
  ) => Promise<{ name: string }>;
  queryData?: (
    predicate: string,
    select?: string,
  ) => Promise<Array<Record<string, unknown>>>;
}

/** The newest record of one spec written by any instance of a type. */
export function newestRecord(
  records: Array<Record<string, unknown>>,
  key = "capturedAt",
): Record<string, unknown> | null {
  let newest: Record<string, unknown> | null = null;
  let newestAt = "";
  for (const record of records) {
    const attributes =
      typeof record.attributes === "object" && record.attributes
        ? record.attributes as Record<string, unknown>
        : record;
    const at = String(attributes[key] ?? "");
    if (newest === null || at > newestAt) {
      newest = attributes;
      newestAt = at;
    }
  }
  return newest;
}

/** Rows out of a record that holds a list under `key`. */
export function rowsOf(
  record: Record<string, unknown> | null,
  key: string,
): Array<Record<string, unknown>> {
  if (!record) return [];
  const value = record[key];
  return Array.isArray(value) ? value as Array<Record<string, unknown>> : [];
}

/** One record per key, merging what only one of them knows. */
export function dedupeBy(
  rows: Array<Record<string, unknown>>,
  key: string,
): Array<Record<string, unknown>> {
  const by = new Map<string, Record<string, unknown>>();
  for (const row of rows) {
    const value = String(row[key] ?? "");
    if (!value) continue;
    const existing = by.get(value);
    if (!existing) {
      by.set(value, { ...row });
      continue;
    }
    for (const [field, entry] of Object.entries(row)) {
      const current = existing[field];
      const empty = current === undefined || current === null ||
        current === "" || current === 0;
      if (empty && entry !== undefined && entry !== null && entry !== "") {
        existing[field] = entry;
      }
    }
  }
  return [...by.values()];
}

/** Data records as the rows their owners wrote. */
export function rowsFrom(
  records: Array<Record<string, unknown>>,
): Array<Record<string, unknown>> {
  return records.map((record) => {
    if (typeof record.attributes === "object" && record.attributes) {
      return record.attributes as Record<string, unknown>;
    }
    // `swamp data query` exposes the stored JSON as `content`; the in-process
    // record calls it `attributes`. Accept both rather than join nothing.
    if (typeof record.content === "object" && record.content) {
      return record.content as Record<string, unknown>;
    }
    return record;
  });
}

/** A safe resource name for a terminal address. */
function safeName(value: string): string {
  const name = value.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  return (name || "session").slice(0, 64);
}

async function snapshot(
  _args: z.infer<typeof SnapshotArgsSchema>,
  ctx: MethodContext,
): Promise<{ dataHandles: Array<{ name: string }> }> {
  const g = ctx.globalArgs;
  if (!ctx.queryData) {
    throw new Error(
      "this swamp build cannot query data across behaviors, so the fleet " +
        "cannot be read",
    );
  }
  // Read the per-terminal records, not the fleet/samples roll-ups: a roll-up
  // is whatever the last run saw, and one `terminals --input agent=pi` would
  // silently shrink the fleet to the filtered handful.
  const [terminalRecords, sampleRecords, sessionRecords, usageRecords] =
    await Promise.all([
      ctx.queryData(`modelType == "${g.herdrType}" && specName == "terminal"`),
      ctx.queryData(
        `modelType == "${g.herdrType}" && specName == "terminal-sample"`,
      ),
      ctx.queryData(
        `modelType == "${g.herdrType}" && specName == "pi-session"`,
      ),
      ctx.queryData(`modelType == "${g.addinType}" && specName == "usage"`),
    ]);
  const usage = newestRecord(usageRecords);
  const { rows, fleet } = buildFleet(
    {
      terminals: rowsFrom(terminalRecords),
      sessions: rowsFrom(sessionRecords),
      samples: rowsFrom(sampleRecords),
      usage,
    },
    new Date().toISOString(),
  );
  const handles: Array<{ name: string }> = [];
  for (const row of rows) {
    handles.push(
      await ctx.writeResource("session", safeName(row.terminal), row),
    );
  }
  handles.push(await ctx.writeResource("fleet", "current", fleet));
  ctx.logger?.info(
    "fleet: {count} terminals, {running} running, {died} died, {hot} hot",
    {
      count: fleet.count,
      running: fleet.running,
      died: fleet.diedUnexpectedly,
      hot: fleet.hotCount,
    },
  );
  return { dataHandles: handles };
}

/** One terminal's row, as the fleet report renders it. */
const SessionRowSchema = z.object({
  terminal: z.string(),
  machine: z.string().default(""),
  space: z.string().default(""),
  tab: z.string().default(""),
  agent: z.string().default(""),
  state: z.string().default(""),
  status: z.string().default(""),
  fate: z.enum([
    "running",
    "died unexpectedly",
    "ended by a person",
    "finished",
  ]),
  reason: z.string().default(""),
  session: z.string().default(""),
  piVersion: z.string().default(""),
  installedVersion: z.string().default(""),
  versionMatch: z.enum(["current", "stale", "unknown"]),
  turns: z.number().default(0),
  totalTokens: z.number().default(0),
  costUsd: z.number().default(0),
  pid: z.number().nullable().default(null),
  cpuPercent: z.number().nullable().default(null),
  rssBytes: z.number().nullable().default(null),
  ioBytesPerSecond: z.number().nullable().default(null),
  hot: z.string().default(""),
});

const FleetSchema = z.object({
  count: z.number(),
  running: z.number(),
  diedUnexpectedly: z.number(),
  endedByPerson: z.number(),
  finishedOther: z.number(),
  piSessions: z.number(),
  piRecorded: z.number(),
  shells: z.number(),
  hotCount: z.number(),
  versionCurrent: z.number(),
  versionStale: z.number(),
  versionUnknown: z.number(),
  turns: z.number(),
  totalTokens: z.number(),
  costUsd: z.number(),
  installedVersion: z.string().default(""),
  usageCapturedAt: z.string().default(""),
  byMachine: z.record(z.string(), z.number()),
  rows: z.array(SessionRowSchema),
  unknown: z.array(z.string()),
  capturedAt: z.string(),
});

/** The fleet: every terminal, how it ended and what it costs to run. */
export const model = {
  type: "@svendowideit/pi-fleet",
  version: "2026.12.14.1",
  globalArguments: GlobalArgsSchema,
  upgrades: [
    {
      toVersion: "2026.11.29.1",
      description:
        "First release: joins herdr-core's pi-sessions record with the pi addin's per-session usage into one view of the pi sessions, naming what pi does not expose.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.11.29.2",
      description:
        "Widens the view from pi sessions to every terminal in every tab of every space on every machine, and joins herdr-core's samples record so each row carries a real, pid-keyed cpu, rss and io (average since the process started) plus the hot flag and the thresholds it crossed. %context stays a named unknown because pi hands an extension no such number.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.14.1",
      description:
        "Adds the one command that upgrades a report: pi-fleet-upgrade refreshes the four records this model joins (herdr-core's terminals, samples and pi-sessions, and the addin's usage) in order on one instance, then snapshots them, so a report is never built from yesterday's records. Documents upgrading in the manifest and README, moves the terminal fates into CONFIGURE rather than the pitch, and publishes GlobalArgs as an interface because inferring it from a private schema made the exported type a private-type-ref under deno doc --lint.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
  ],
  reports: [REPORT_NAME],

  resources: {
    session: {
      description:
        "One terminal's row in the fleet, joined with its session and sample.",
      schema: SessionRowSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
    fleet: {
      description:
        "The whole terminal fleet, its stats and what stays unknown.",
      schema: FleetSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
  },

  methods: {
    snapshot: {
      description:
        "Join herdr-core's terminal fleet, process samples and pi sessions with " +
        "the pi addin's usage into one row per terminal: what is running, what " +
        "died, the swamp-ide version match, turns/tokens/cost, and cpu, memory " +
        "and io. Read-only.",
      arguments: SnapshotArgsSchema,
      execute: (args: z.infer<typeof SnapshotArgsSchema>, ctx: MethodContext) =>
        snapshot(args, ctx),
    },
  },
};
