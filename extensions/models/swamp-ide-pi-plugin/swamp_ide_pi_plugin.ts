/**
 * `@svendowideit/swamp-ide-pi-plugin` — install and gate the pi addin.
 *
 * The addin is a file in pi's extension directory. This model owns that file:
 * it bundles the source, writes it only where it manages it, refuses to
 * overwrite an unmanaged file, and enables it per pi session with a marker.
 * `@svendowideit/swamp-ide` calls `set` so one command can enable or disable
 * the whole system.
 *
 * @module
 */
import { z } from "npm:zod@4";
import { dirname, join } from "node:path";

/**
 * Where the addin appends its activity events.
 *
 * The addin owns the file; this model only reads it, and the same environment
 * override the addin honours keeps a test or a second install pointed at its
 * own log.
 */
export function eventLogPath(): string {
  try {
    const override = Deno.env.get("SWAMP_AGENT_IDE_EVENT_LOG");
    if (override) return override;
  } catch {
    // An environment this build cannot read means the default location.
  }
  return join(home(), ".local/state/swamp-agent-ide/events.jsonl");
}

/** The marker inside a file this model manages. */
export const MANAGED_MARKER = "Managed by @svendowideit/swamp-ide-pi-plugin";

/**
 * The addin version a source file declares, or "" when it declares none.
 *
 * The addin cannot read the model that installed it, so the two versions can
 * only be kept in step if the installer reads the constant back out of the
 * source it is about to write. Pure, so a drift between the addin and the model
 * fails a test instead of a session.
 */
export function addinVersionOf(source: string): string {
  const match = source.match(/const ADDIN_VERSION = "([^"]+)";/);
  return match ? match[1] : "";
}

/** One pi session's machine-readable activity, folded from the event log. */
export interface SessionUsage {
  session: string;
  terminal: string;
  model: string;
  turns: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  costUsd: number;
  firstTurnAt: string;
  lastTurnAt: string;
}

/**
 * Fold the addin's activity events into one usage row per pi session.
 *
 * `turn_end` is the only place pi hands an extension finished usage, so a row
 * counts assistant turns and the provider's own token and cost numbers. An
 * event without usage is still a turn, and is counted as one with zero tokens
 * rather than a guessed number. Pure, so the arithmetic is testable without a
 * running pi session.
 */
export function summariseUsage(
  events: Array<Record<string, unknown>>,
): SessionUsage[] {
  const rows = new Map<string, SessionUsage>();
  const count = (value: unknown): number =>
    typeof value === "number" && isFinite(value) ? value : 0;
  for (const event of events) {
    if (String(event.kind ?? "") !== "turn") continue;
    const session = String(event.session ?? "");
    if (!session) continue;
    const usage = typeof event.usage === "object" && event.usage !== null
      ? event.usage as Record<string, unknown>
      : {};
    const ts = String(event.ts ?? "");
    const row = rows.get(session) ?? {
      session,
      terminal: "",
      model: "",
      turns: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalTokens: 0,
      costUsd: 0,
      firstTurnAt: "",
      lastTurnAt: "",
    };
    row.turns += 1;
    row.inputTokens += count(usage.input);
    row.outputTokens += count(usage.output);
    row.cacheReadTokens += count(usage.cacheRead);
    row.cacheWriteTokens += count(usage.cacheWrite);
    row.totalTokens += count(usage.totalTokens);
    row.costUsd += count(usage.costUsd);
    row.terminal = String(event.target ?? "") || row.terminal;
    row.model = String(event.model ?? "") || row.model;
    if (ts && (!row.firstTurnAt || ts < row.firstTurnAt)) row.firstTurnAt = ts;
    if (ts && ts > row.lastTurnAt) row.lastTurnAt = ts;
    rows.set(session, row);
  }
  return [...rows.values()].sort((a, b) => a.session.localeCompare(b.session));
}

/** The extension version; the model, the manifest and the addin must agree. */
export const EXT_VERSION = "2026.12.19.1";

const GlobalArgsSchema = z.object({
  piBin: z.string().default("pi").describe("pi executable."),
  scope: z.enum(["project", "global"]).default("project").describe(
    "Install into <projectDir>/.pi/extensions or ~/.pi/agent/extensions.",
  ),
  projectDir: z.string().default("").describe(
    "Project root for project scope; empty uses the current directory.",
  ),
  force: z.boolean().default(false).describe(
    "Overwrite/remove a destination that is not marked as managed.",
  ),
}).strict();

export type GlobalArgs = z.infer<typeof GlobalArgsSchema>;

const InstallArgsSchema = z.object({
  scope: z.enum(["project", "global"]).optional().describe(
    "Override the global scope for this call.",
  ),
  force: z.boolean().optional().describe("Override the global force flag."),
});

const SetArgsSchema = z.object({
  enabled: z.boolean().describe("Enable or disable the addin."),
  sessionId: z.string().default("").describe(
    "pi session id; empty uses PI_SESSION_ID, and empty on disable clears all session markers.",
  ),
  scope: z.enum(["project", "global"]).optional().describe(
    "Override the global scope for this call.",
  ),
});

const StatusArgsSchema = z.object({});

const PluginOutputSchema = z.object({
  action: z.enum([
    "installed",
    "updated",
    "removed",
    "enabled",
    "disabled",
    "unchanged",
  ]),
  scope: z.enum(["project", "global"]),
  path: z.string(),
  markerDir: z.string(),
  managed: z.boolean(),
  installed: z.boolean(),
  piAvailable: z.boolean(),
  piVersion: z.string().default(""),
  addinVersion: z.string().default(""),
  addinExpectedVersion: z.string().default(""),
  sessionId: z.string().default(""),
  sessionEnabled: z.boolean().default(false),
  guardPath: z.string().default(""),
  guardInstalled: z.boolean().default(false),
  addinLoaded: z.boolean().default(false),
  guardLoaded: z.boolean().default(false),
  addinHeartbeatAt: z.string().default(""),
  guardHeartbeatAt: z.string().default(""),
  message: z.string().default(""),
  updatedAt: z.string(),
});

const UsageArgsSchema = z.object({
  limit: z.number().int().nonnegative().default(5000).describe(
    "How many recent activity events to fold; 0 reads the whole log.",
  ),
});

const UsageOutputSchema = z.object({
  addinVersion: z.string().default(""),
  addinExpectedVersion: z.string().default(""),
  eventLog: z.string(),
  eventCount: z.number(),
  sessionCount: z.number(),
  turns: z.number(),
  turnsWithoutUsage: z.number(),
  totals: z.object({
    inputTokens: z.number(),
    outputTokens: z.number(),
    cacheReadTokens: z.number(),
    cacheWriteTokens: z.number(),
    totalTokens: z.number(),
    costUsd: z.number(),
  }),
  sessions: z.array(
    z.object({
      session: z.string(),
      terminal: z.string().default(""),
      model: z.string().default(""),
      turns: z.number(),
      inputTokens: z.number(),
      outputTokens: z.number(),
      cacheReadTokens: z.number(),
      cacheWriteTokens: z.number(),
      totalTokens: z.number(),
      costUsd: z.number(),
      firstTurnAt: z.string().default(""),
      lastTurnAt: z.string().default(""),
    }),
  ),
  unknown: z.array(z.string()),
  capturedAt: z.string(),
  eventLogLines: z.number().default(0),
  windowed: z.boolean().default(false),
});

/**
 * The events a usage read folds: the last `limit`, or all of them.
 *
 * `windowed` says whether `limit` cut the log, so a total that covers part of
 * the history is stated rather than read as the whole history.
 */
export function usageWindow<T>(
  lines: T[],
  limit: number,
): { window: T[]; windowed: boolean } {
  const window = limit > 0 ? lines.slice(-limit) : lines;
  return { window, windowed: window.length < lines.length };
}

/**
 * What this extension cannot report, said plainly instead of guessed.
 *
 * A reader that needs these numbers should be told they are missing, not shown
 * a zero that looks like a measurement.
 */
export const UNKNOWN_USAGE = [
  "context window use (%context): pi keeps it in its own TUI and does not hand it to an extension, so the share of the window used is unknown",
  "user message count: only assistant turns reach the addin, so turns are counted and a person's own messages are not",
  "cpu and memory per session: the addin samples neither; herdr-core reports the terminal's pid, which is the key a sampler would need",
  "turns recorded before an addin that emitted usage: counted as turns with zero tokens, never estimated",
];

/** Fold the addin's activity log into one usage row per pi session. */
async function usageFor(
  args: z.infer<typeof UsageArgsSchema>,
  ctx: MethodContext,
): Promise<{ dataHandles: Array<{ name: string }> }> {
  const g = ctx.globalArgs;
  const scope = await installedScope(g, scopeOf(g));
  const text = (await readText(eventLogPath())) ?? "";
  const lines = text.split(/\r?\n/).filter(Boolean);
  const { window, windowed } = usageWindow(lines, args.limit);
  const events: Array<Record<string, unknown>> = [];
  let turnsWithoutUsage = 0;
  for (const line of window) {
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(line) as Record<string, unknown>;
    } catch {
      // A half-written line is not a session's problem.
      continue;
    }
    events.push(event);
    if (String(event.kind ?? "") !== "turn") continue;
    if (typeof event.usage !== "object" || event.usage === null) {
      turnsWithoutUsage++;
    }
  }
  const sessions = summariseUsage(events);
  const installed = await readText(pathsFor(g, scope).path);
  const totals = sessions.reduce(
    (sum, row) => ({
      inputTokens: sum.inputTokens + row.inputTokens,
      outputTokens: sum.outputTokens + row.outputTokens,
      cacheReadTokens: sum.cacheReadTokens + row.cacheReadTokens,
      cacheWriteTokens: sum.cacheWriteTokens + row.cacheWriteTokens,
      totalTokens: sum.totalTokens + row.totalTokens,
      costUsd: sum.costUsd + row.costUsd,
    }),
    {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalTokens: 0,
      costUsd: 0,
    },
  );
  const data: z.infer<typeof UsageOutputSchema> = {
    addinVersion: installed === null ? "" : addinVersionOf(installed),
    addinExpectedVersion: EXT_VERSION,
    eventLog: eventLogPath(),
    eventCount: events.length,
    sessionCount: sessions.length,
    turns: sessions.reduce((n, row) => n + row.turns, 0),
    turnsWithoutUsage,
    totals,
    sessions,
    unknown: UNKNOWN_USAGE,
    capturedAt: new Date().toISOString(),
    eventLogLines: lines.length,
    windowed,
  };
  return {
    dataHandles: [await ctx.writeResource("usage", "current", data)],
  };
}

/** The part of swamp's method context this extension uses. */
interface MethodContext {
  globalArgs: GlobalArgs;
  logger?: {
    info: (msg: string, props?: Record<string, unknown>) => void;
    warn: (msg: string, props?: Record<string, unknown>) => void;
  };
  writeResource: (
    spec: string,
    name: string,
    data: unknown,
  ) => Promise<{ name: string }>;
  extensionFile?: (relative: string) => string;
}

interface CommandResult {
  code: number;
  stdout: string;
  stderr: string;
}

async function run(
  bin: string,
  args: string[],
  env?: Record<string, string>,
): Promise<CommandResult> {
  try {
    // swamp-quality-ignore deno-command
    const out = await new Deno.Command(bin, {
      args,
      env,
      stdin: "null",
      stdout: "piped",
      stderr: "piped",
    }).output();
    return {
      code: out.code,
      stdout: new TextDecoder().decode(out.stdout),
      stderr: new TextDecoder().decode(out.stderr),
    };
  } catch (error) {
    return {
      code: 127,
      stdout: "",
      stderr: error instanceof Error ? error.message : String(error),
    };
  }
}

function home(): string {
  try {
    return Deno.env.get("HOME") ?? Deno.env.get("USERPROFILE") ?? "~";
  } catch {
    return "~";
  }
}

function expandHome(path: string): string {
  if (!path.startsWith("~")) return path;
  return path === "~" ? home() : `${home()}${path.slice(1)}`;
}

function scopeOf(
  g: GlobalArgs,
  override?: "project" | "global",
): "project" | "global" {
  return override ?? g.scope;
}

function projectDirOf(g: GlobalArgs): string {
  return g.projectDir ? expandHome(g.projectDir) : Deno.cwd();
}

export function pathsFor(
  g: GlobalArgs,
  scope: "project" | "global",
): { path: string; markerDir: string } {
  if (scope === "global") {
    const base = join(home(), ".pi", "agent");
    return {
      path: join(base, "extensions", "swamp-ide.ts"),
      markerDir: join(base, "swamp-ide"),
    };
  }
  const base = projectDirOf(g);
  return {
    path: join(base, ".pi", "extensions", "swamp-ide.ts"),
    markerDir: join(base, ".pi", "swamp-ide"),
  };
}

/** The guard is always global: it must load even when the project addin does not. */
export function guardPathFor(): string {
  return join(home(), ".pi", "agent", "extensions", "swamp-ide-guard.ts");
}

/** Directories that can hold the node pi's launcher needs, best first. */
export function nodeBinCandidates(homeDir: string): string[] {
  const versions: string[] = [];
  try {
    for (
      const entry of Deno.readDirSync(join(homeDir, ".nvm", "versions", "node"))
    ) {
      versions.push(entry.name);
    }
  } catch {
    // no nvm on this host
  }
  const newestFirst = versions.sort((a, b) =>
    b.localeCompare(a, undefined, { numeric: true })
  );
  return [
    join(homeDir, ".local", "share", "pi-node", "current", "bin"),
    ...newestFirst.map((version) =>
      join(homeDir, ".nvm", "versions", "node", version, "bin")
    ),
    "/usr/local/bin",
    "/usr/bin",
  ];
}

/** The environment that can run pi: its launcher execs a node-shebang binary. */
export function piEnvFor(
  homeDir: string,
  basePath: string,
): Record<string, string> {
  const parts = [...nodeBinCandidates(homeDir), ...basePath.split(":")]
    .filter((entry) => entry !== "");
  return { ...Deno.env.toObject(), PATH: [...new Set(parts)].join(":") };
}

async function piInfo(
  g: GlobalArgs,
): Promise<{ available: boolean; version: string }> {
  // pi may be absent; a directory with the agent install is still usable.
  const homeDir = home();
  const env = piEnvFor(homeDir, Deno.env.get("PATH") ?? "");
  const candidates = [
    join(homeDir, ".pi", "agent", "bin", "pi"),
    join(homeDir, ".local", "bin", "pi"),
    g.piBin,
  ];
  for (const bin of candidates) {
    if (bin.includes("/")) {
      try {
        await Deno.stat(bin);
      } catch {
        continue;
      }
    }
    const result = await run(bin, ["--version"], env);
    if (result.code === 0) {
      return {
        available: true,
        version: result.stdout.trim().split("\n")[0] ?? "",
      };
    }
  }
  try {
    const stat = await Deno.stat(join(homeDir, ".pi", "agent"));
    return { available: stat.isDirectory, version: "" };
  } catch {
    return { available: false, version: "" };
  }
}

async function readText(path: string): Promise<string | null> {
  try {
    return await Deno.readTextFile(path);
  } catch {
    return null;
  }
}

const ADDIN_HEARTBEAT = join(home(), ".local/state/swamp-agent-ide/addin.json");
const GUARD_HEARTBEAT = join(home(), ".local/state/swamp-agent-ide/guard.json");

async function heartbeatInfo(
  path: string,
): Promise<{ loaded: boolean; at: string }> {
  const text = await readText(path);
  if (!text) return { loaded: false, at: "" };
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    return { loaded: true, at: String(parsed.updatedAt ?? "") };
  } catch {
    return { loaded: false, at: "" };
  }
}

const SESSION_POINTER = join(
  home(),
  ".local/state/swamp-agent-ide/pi-session.json",
);

/** The newest live pi session, so the enable workflow needs no extra command. */
export async function discoverPiSession(): Promise<string> {
  try {
    const env = Deno.env.get("PI_SESSION_ID") ?? "";
    if (env) return env;
  } catch {
    // ignore
  }
  const pointer = await readText(SESSION_POINTER);
  if (pointer) {
    try {
      const parsed = JSON.parse(pointer) as Record<string, unknown>;
      const at = Date.parse(String(parsed.updatedAt ?? ""));
      const pointed = String(parsed.session ?? "");
      if (isFinite(at) && Date.now() - at < 5 * 60_000 && pointed) {
        return pointed;
      }
    } catch {
      // fall through to session files
    }
  }

  const candidates: Array<{ id: string; at: number }> = [];
  const walk = async (dir: string): Promise<void> => {
    let entries: AsyncIterable<Deno.DirEntry>;
    try {
      entries = Deno.readDir(dir);
    } catch {
      return;
    }
    for await (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory) {
        await walk(path);
        continue;
      }
      if (!entry.isFile || !entry.name.endsWith(".jsonl")) continue;
      const match = entry.name.match(
        /_([0-9a-f]{8}-[0-9a-f-]{27,})\.jsonl$/i,
      );
      if (!match) continue;
      try {
        const info = await Deno.stat(path);
        const at = info.mtime?.getTime() ?? 0;
        if (at > Date.now() - 5 * 60_000) {
          candidates.push({ id: match[1], at });
        }
      } catch {
        // ignore
      }
    }
  };
  await walk(join(home(), ".pi", "agent", "sessions"));
  candidates.sort((a, b) => b.at - a.at);
  return candidates[0]?.id ?? "";
}

function managed(text: string | null): boolean {
  return Boolean(text && text.includes(MANAGED_MARKER));
}

/**
 * Why installing at `scope` would leave pi with two `swamp_ide` tools, or "".
 *
 * pi loads every extension file in the project's `.pi/extensions` and in
 * `~/.pi/agent/extensions`, so a managed addin at both scopes collides on the
 * tool name and pi refuses to start. A global install retires the project
 * copy; a project install has no safe action to take, so it refuses and names
 * the command that resolves it. Pure, so the rule is tested without a home.
 */
export function scopeConflict(
  scope: "project" | "global",
  path: string,
  otherPath: string,
  otherText: string | null,
): string {
  if (scope === "global") return "";
  if (path === otherPath) return "";
  if (!managed(otherText)) return "";
  return `${otherPath} is a managed global install; pi would load two ` +
    `swamp_ide tools and refuse to start. Reinstall with ` +
    `--input scope=global to update it and retire this project copy, or run ` +
    `uninstall with --input scope=global before installing into the project.`;
}

/**
 * The scope whose managed addin pi actually loads, preferring `scope`.
 *
 * `status` and `usage` describe what is installed, not what was asked for: a
 * person who installed globally must not be told the addin is missing just
 * because the default scope is the project.
 */
async function installedScope(
  g: GlobalArgs,
  scope: "project" | "global",
): Promise<"project" | "global"> {
  const other = scope === "global" ? "project" : "global";
  if (managed(await readText(pathsFor(g, scope).path))) return scope;
  if (managed(await readText(pathsFor(g, other).path))) return other;
  return scope;
}

async function install(
  ctx: MethodContext,
  scope: "project" | "global",
  force: boolean,
): Promise<
  {
    path: string;
    markerDir: string;
    action: "installed" | "updated";
    piAvailable: boolean;
    piVersion: string;
    addinVersion: string;
    guardPath: string;
    guardInstalled: boolean;
  }
> {
  const g = ctx.globalArgs;
  const pi = await piInfo(g);
  if (!pi.available) {
    throw new Error(
      "pi is not available; install pi first or use --input scope=global after installing it",
    );
  }
  if (!ctx.extensionFile) {
    throw new Error(
      "this swamp build does not expose extension files; cannot read the bundled pi plugin",
    );
  }
  const source = await Deno.readTextFile(ctx.extensionFile("pi/swamp-ide.ts"));
  // The addin carries its own ADDIN_VERSION so a running session can label
  // which build it loaded. Refuse to install a bundle whose addin drifted from
  // this model, because the mismatch would only surface as a wrong pi.version.
  const bundledAddinVersion = addinVersionOf(source);
  if (bundledAddinVersion !== EXT_VERSION) {
    throw new Error(
      `the bundled addin is ${bundledAddinVersion || "unversioned"} but this ` +
        `model is ${EXT_VERSION}; bump pi/swamp-ide.ts ADDIN_VERSION and ` +
        `EXT_VERSION together`,
    );
  }
  const { path, markerDir } = pathsFor(g, scope);
  const otherPath = pathsFor(g, scope === "global" ? "project" : "global").path;
  const conflict = scopeConflict(
    scope,
    path,
    otherPath,
    await readText(otherPath),
  );
  if (conflict) throw new Error(conflict);
  const current = await readText(path);
  if (current !== null && !managed(current) && !force) {
    throw new Error(
      `${path} exists and is not managed by ${MANAGED_MARKER}; ` +
        "pass --input force=true to replace it",
    );
  }
  await Deno.mkdir(dirname(path), { recursive: true });
  await Deno.writeTextFile(path, source);

  const policyPath = join(dirname(path), "swamp-ide-policy.ts");
  const policySource = await Deno.readTextFile(
    ctx.extensionFile("pi/swamp-ide-policy.ts"),
  );
  const policyCurrent = await readText(policyPath);
  if (policyCurrent !== null && !managed(policyCurrent) && !force) {
    throw new Error(
      `${policyPath} exists and is not managed by ${MANAGED_MARKER}; ` +
        "pass --input force=true to replace it",
    );
  }
  await Deno.writeTextFile(policyPath, policySource);

  const lockPath = join(dirname(path), "swamp-ide-lock.ts");
  const lockSource = await Deno.readTextFile(
    ctx.extensionFile("pi/swamp-ide-lock.ts"),
  );
  const lockCurrent = await readText(lockPath);
  if (lockCurrent !== null && !managed(lockCurrent) && !force) {
    throw new Error(
      `${lockPath} exists and is not managed by ${MANAGED_MARKER}; ` +
        "pass --input force=true to replace it",
    );
  }
  await Deno.writeTextFile(lockPath, lockSource);

  // The image system is two more modules beside the addin. pi loads every file
  // in the extensions directory, so these must carry the managed marker and be
  // written (and later removed) with the addin, or an uninstall leaves a file
  // pi reports as 'does not export a valid factory function'.
  for (const name of ["swamp-ide-image.ts", "swamp-ide-image-call.ts"]) {
    const modulePath = join(dirname(path), name);
    const moduleSource = await Deno.readTextFile(
      ctx.extensionFile("pi/" + name),
    );
    const moduleCurrent = await readText(modulePath);
    if (moduleCurrent !== null && !managed(moduleCurrent) && !force) {
      throw new Error(
        modulePath + " exists and is not managed by " + MANAGED_MARKER +
          "; pass --input force=true to replace it",
      );
    }
    await Deno.writeTextFile(modulePath, moduleSource);
  }

  const guardPath = guardPathFor();
  const guardSource = await Deno.readTextFile(
    ctx.extensionFile("pi/swamp-ide-guard.ts"),
  );
  const guardCurrent = await readText(guardPath);
  if (guardCurrent !== null && !managed(guardCurrent) && !force) {
    throw new Error(
      `${guardPath} exists and is not managed by ${MANAGED_MARKER}; ` +
        "pass --input force=true to replace it",
    );
  }
  await Deno.mkdir(dirname(guardPath), { recursive: true });
  await Deno.writeTextFile(guardPath, guardSource);

  // A global install replaces the legacy project-local copy so pi cannot load
  // two swamp_ide tools. The project session markers stay: the global addin
  // and the guard both read them.
  if (scope === "global") {
    const projectPath = pathsFor(g, "project").path;
    const projectText = await readText(projectPath);
    if (projectText !== null && managed(projectText)) {
      await Deno.remove(projectPath).catch(() => {});
      await Deno.remove(
        join(dirname(projectPath), "swamp-ide-policy.ts"),
      ).catch(() => {});
      await Deno.remove(
        join(dirname(projectPath), "swamp-ide-lock.ts"),
      ).catch(() => {});
      for (const name of ["swamp-ide-image.ts", "swamp-ide-image-call.ts"]) {
        await Deno.remove(join(dirname(projectPath), name)).catch(() => {});
      }
    }
  }

  return {
    path,
    markerDir,
    action: current === null ? "installed" : "updated",
    piAvailable: true,
    piVersion: pi.version,
    addinVersion: bundledAddinVersion,
    guardPath,
    guardInstalled: true,
  };
}

async function uninstall(
  ctx: MethodContext,
  scope: "project" | "global",
  force: boolean,
): Promise<
  {
    path: string;
    markerDir: string;
    action: "removed" | "unchanged";
    piAvailable: boolean;
    piVersion: string;
    guardPath: string;
    guardInstalled: boolean;
  }
> {
  const g = ctx.globalArgs;
  const pi = await piInfo(g);
  const { path, markerDir } = pathsFor(g, scope);
  const current = await readText(path);
  const guardPath = guardPathFor();
  const guardCurrent = await readText(guardPath);
  if (current === null && guardCurrent === null) {
    return {
      path,
      markerDir,
      action: "unchanged",
      piAvailable: pi.available,
      piVersion: pi.version,
      guardPath,
      guardInstalled: false,
    };
  }
  if (current !== null && !managed(current) && !force) {
    throw new Error(
      `${path} is not managed by ${MANAGED_MARKER}; ` +
        "pass --input force=true to remove it",
    );
  }
  if (guardCurrent !== null && !managed(guardCurrent) && !force) {
    throw new Error(
      `${guardPath} is not managed by ${MANAGED_MARKER}; ` +
        "pass --input force=true to remove it",
    );
  }
  const policyPath = join(dirname(path), "swamp-ide-policy.ts");
  const policyCurrent = await readText(policyPath);
  if (policyCurrent !== null && !managed(policyCurrent) && !force) {
    throw new Error(
      `${policyPath} is not managed by ${MANAGED_MARKER}; ` +
        "pass --input force=true to remove it",
    );
  }
  const lockPath = join(dirname(path), "swamp-ide-lock.ts");
  const lockCurrent = await readText(lockPath);
  if (lockCurrent !== null && !managed(lockCurrent) && !force) {
    throw new Error(
      `${lockPath} is not managed by ${MANAGED_MARKER}; ` +
        "pass --input force=true to remove it",
    );
  }
  if (current !== null) await Deno.remove(path);
  if (policyCurrent !== null) await Deno.remove(policyPath);
  if (lockCurrent !== null) await Deno.remove(lockPath);
  for (const name of ["swamp-ide-image.ts", "swamp-ide-image-call.ts"]) {
    const modulePath = join(dirname(path), name);
    const moduleCurrent = await readText(modulePath);
    if (moduleCurrent !== null) await Deno.remove(modulePath);
  }
  if (scope === "global" && guardCurrent !== null) {
    await Deno.remove(guardPath);
  }
  // Disable every session marker for this scope.
  try {
    for await (const entry of Deno.readDir(markerDir)) {
      if (entry.isFile && entry.name.endsWith(".enabled")) {
        await Deno.remove(join(markerDir, entry.name));
      }
    }
  } catch {
    // no marker directory
  }
  return {
    path,
    markerDir,
    action: "removed",
    piAvailable: pi.available,
    piVersion: pi.version,
    guardPath,
    guardInstalled: scope === "global" ? false : guardCurrent !== null,
  };
}

async function enabledSessions(markerDir: string): Promise<string[]> {
  const sessions: string[] = [];
  try {
    for await (const entry of Deno.readDir(markerDir)) {
      if (entry.isFile && entry.name.endsWith(".enabled")) {
        sessions.push(entry.name.slice(0, -".enabled".length));
      }
    }
  } catch {
    // no marker directory
  }
  return sessions.sort();
}

/** Health fields shared by every plugin output. */
async function healthFields(): Promise<{
  guardPath: string;
  guardInstalled: boolean;
  addinLoaded: boolean;
  guardLoaded: boolean;
  addinHeartbeatAt: string;
  guardHeartbeatAt: string;
}> {
  const guardPath = guardPathFor();
  const addin = await heartbeatInfo(ADDIN_HEARTBEAT);
  const guard = await heartbeatInfo(GUARD_HEARTBEAT);
  return {
    guardPath,
    guardInstalled: (await readText(guardPath)) !== null,
    addinLoaded: addin.loaded,
    guardLoaded: guard.loaded,
    addinHeartbeatAt: addin.at,
    guardHeartbeatAt: guard.at,
  };
}

/** Build a plugin status record. */
async function statusFor(
  ctx: MethodContext,
  scope: "project" | "global",
): Promise<z.infer<typeof PluginOutputSchema>> {
  const g = ctx.globalArgs;
  const requested = scope;
  scope = await installedScope(g, requested);
  const pi = await piInfo(g);
  const { path, markerDir } = pathsFor(g, scope);
  const current = await readText(path);
  const sessions = await enabledSessions(markerDir);
  const addin = await heartbeatInfo(ADDIN_HEARTBEAT);
  const guard = await heartbeatInfo(GUARD_HEARTBEAT);
  const guardPath = guardPathFor();
  const otherScope = scope === "global" ? "project" : "global";
  const otherPath = pathsFor(g, otherScope).path;
  const otherManaged = otherPath !== path && managed(await readText(otherPath));
  return {
    action: "unchanged",
    scope,
    path,
    markerDir,
    managed: managed(current),
    installed: current !== null,
    piAvailable: pi.available,
    piVersion: pi.version,
    addinVersion: current === null ? "" : addinVersionOf(current),
    addinExpectedVersion: EXT_VERSION,
    sessionId: sessions[0] ?? "",
    sessionEnabled: sessions.length > 0,
    guardPath,
    guardInstalled: (await readText(guardPath)) !== null,
    addinLoaded: addin.loaded,
    guardLoaded: guard.loaded,
    addinHeartbeatAt: addin.at,
    guardHeartbeatAt: guard.at,
    message: [
      requested !== scope ? `addin is installed at ${scope} scope` : "",
      sessions.length
        ? `enabled for ${sessions.join(", ")}`
        : "no session marker",
      otherManaged
        ? `${otherPath} is also a managed ${otherScope} install, and pi will ` +
          `refuse to start until one scope is uninstalled`
        : "",
    ].filter(Boolean).join("; "),
    updatedAt: new Date().toISOString(),
  };
}

async function set(
  args: z.infer<typeof SetArgsSchema>,
  ctx: MethodContext,
): Promise<{ dataHandles: Array<{ name: string }> }> {
  const g = ctx.globalArgs;
  const scope = scopeOf(g, args.scope);
  const pi = await piInfo(g);
  if (!pi.available) {
    throw new Error("pi is not available; cannot enable the addin");
  }
  // Disabling names the scope pi loads, so a global install's markers are not
  // reported as "disabled" while they are still there. Enabling keeps the
  // requested scope: install refuses a project copy next to a global one.
  const effective = args.enabled ? scope : await installedScope(g, scope);
  const { path, markerDir } = pathsFor(g, effective);
  const current = await readText(path);
  if (!args.enabled) {
    const sessionId = args.sessionId || "";
    if (sessionId) {
      await Deno.remove(join(markerDir, `${sessionId}.enabled`)).catch(
        () => {},
      );
    } else {
      try {
        for await (const entry of Deno.readDir(markerDir)) {
          if (entry.isFile && entry.name.endsWith(".enabled")) {
            await Deno.remove(join(markerDir, entry.name));
          }
        }
      } catch {
        // no marker directory
      }
    }
    const data: z.infer<typeof PluginOutputSchema> = {
      action: "disabled",
      scope: effective,
      path,
      markerDir,
      managed: managed(current),
      installed: current !== null,
      piAvailable: true,
      piVersion: pi.version,
      sessionId,
      sessionEnabled: false,
      ...await healthFields(),
      addinVersion: current === null ? "" : addinVersionOf(current),
      addinExpectedVersion: EXT_VERSION,
      message: `${
        sessionId ? `disabled ${sessionId}` : "disabled all sessions"
      } at ${effective} scope`,
      updatedAt: new Date().toISOString(),
    };
    return {
      dataHandles: [await ctx.writeResource("plugin", "swamp-ide", data)],
    };
  }

  const installed = await install(ctx, scope, g.force);
  const sessionId = args.sessionId || await discoverPiSession();
  if (!sessionId) {
    throw new Error(
      "enabled=true could not discover a live pi session; pass " +
        "--input sessionId=<pi session id>.",
    );
  }
  await Deno.mkdir(markerDir, { recursive: true });
  if (sessionId) {
    await Deno.writeTextFile(
      join(markerDir, `${sessionId}.enabled`),
      "enabled\n",
    );
  }
  const data: z.infer<typeof PluginOutputSchema> = {
    action: "enabled",
    scope,
    path: installed.path,
    markerDir: installed.markerDir,
    managed: true,
    installed: true,
    piAvailable: installed.piAvailable,
    piVersion: installed.piVersion,
    sessionId,
    sessionEnabled: Boolean(sessionId),
    ...await healthFields(),
    addinVersion: installed.addinVersion,
    addinExpectedVersion: EXT_VERSION,
    message: sessionId
      ? `enabled for ${sessionId}`
      : "plugin installed; run /reload in the pi session",
    updatedAt: new Date().toISOString(),
  };
  return {
    dataHandles: [await ctx.writeResource("plugin", "swamp-ide", data)],
  };
}

/** The pi plugin installer/gate. */
export const model = {
  type: "@svendowideit/swamp-ide-pi-plugin",
  version: "2026.12.19.1",
  globalArguments: GlobalArgsSchema,
  upgrades: [
    {
      toVersion: "2026.11.23.2",
      description:
        "Uses swamp serve for method calls, adds system=swamp, the shell-out histogram, per-program span names, a global fail-closed guard, addin/guard heartbeats, and a human-lease capability policy for protected paths and mutating methods.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.11.24.3",
      description:
        "Every swamp_ide result now starts with a deterministic Authorization line generated from a structured authorization record (read-only, existing lease, approved dialog, blocked/denied/timeout/unavailable); the same fields are recorded in activity events and OTLP spans, and the addin prompt requires the line to be quoted verbatim.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.11.24.4",
      description:
        "Rejects sh -c/bash -c shell wrappers before approval, requires a non-empty reason and goal for every mutation, removes the approval timeout, and selects the latest matching lease feature so an expired feature cannot shadow a fresh one.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.11.24.5",
      description:
        "Fixes pi failing to load the extension with 'Extension does not export a valid factory function: swamp-ide-policy.ts': the policy library now exports an inert default factory so pi's auto-discovery accepts the file that the addin and guard import.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.11.25.1",
      description:
        "Adds an abortable, bounded, stale-safe approval lock with token-checked heartbeat/release and five tests; serializes manual grant/approve/revoke; adds a CAS window claim and visible approval queue; and lets a dir: lease cover protected descendants so Grant directory works for protected single-file requests.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.11.25.2",
      description:
        "Fixes pi failing to load the extension with 'Extension does not export a valid factory function: swamp-ide-lock.ts': the extracted lock library now exports an inert default factory, like the policy library, so pi's auto-discovery accepts every file it installs beside the addin.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.11.26.1",
      description:
        "Every activity event now records how the call reached swamp: `via` is ws for the serve socket, cli for a spawned swamp process, or the route it took instead, with a `reason` when a cli fallback happened (including the previously silent data.get fallback). `/swamp-ide log [n]` prints one line per event and a ws-versus-cli summary.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.11.27.1",
      description:
        "Routes every text file mutation through this space's editor: herdr-core file-write/file-edit/file-edit-lines become one editFile call on vim-controller, which creates or reuses the Edit tab, loads the path into the buffer, applies the edits with expectedLines/expectedHash preconditions and saves. Binary content, binary file types and remote machines stay on herdr-core, and each fallback records its reason.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.11.28.1",
      description:
        "Each pi session now drives its own model instances, named <behaviour>-pi-<terminal>-<session> (e.g. herdr-core-pi-t2g-01a20665) and created against the running serve on first use. Swamp's lock is per instance, so a session no longer queues behind a scheduled run or another session for the shared herdr-core lock - which is what made even a read-only ps wait 60 s. The instance name is recorded in every activity event; if creation is refused the call falls back to the shared instance and says so.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.11.29.1",
      description:
        "Activity events now carry what the call attempted (attempt), the behaviour type, the Herdr space/tab/terminal it came from, and on a lock timeout the contended instance plus the pid swamp names as the holder. The panel's one-line row shows the attempt and the expanded row shows attempt, where and locked-by, so a blocked call says which behaviour, which instance and which window asked.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.11.29.2",
      description:
        "A pi session now records itself on the terminals it runs in, so a restart puts it back where it was: session_start labels its herdr-core terminal pi.session=<id> and pi.state=running through the herdr-core label method, and a deliberate quit writes pi.state=exited with the reason. herdr-core's pi-resume then brings back the sessions a host restart killed, in their own space and tab, and leaves the ones a person quit or killed alone.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.11.29.3",
      description:
        "The addin now labels its terminal pi.version=<ADDIN_VERSION> on session start, next to pi.session and pi.state, so which addin a running session loaded is answerable, and the installer refuses to write a bundled addin whose ADDIN_VERSION differs from the model's EXT_VERSION. A new usage method folds the addin's per-turn activity events - pi's own input/output/cache tokens and cost, emitted on turn_end - into one row per session, reports the installed addin version, and names what pi still does not expose (%context, a person's own message count, cpu and memory).",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.02.1",
      description:
        "Leases are now specific to user, host and space: file:, protected:, exec:, run:, vim:, swamp: and system: scopes all carry user@host:space, a lease without all three is refused, and the selector for an existing lease can only ever match within the same session, host, user and space. The approval dialog shows the target host, user and space; the result line names the machine and flags a write that lands in another space than the window is showing; an edit proposed for a remote host is announced as one. vim-controller's open tab is now named after the space's editor tab explicitly.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.02.2",
      description:
        "A project-scope install now refuses while a managed global addin " +
        "exists, instead of writing a second copy that pi loads alongside the " +
        "first and then rejects for a duplicate swamp_ide tool. The error " +
        "names both ways out: reinstall with scope=global to update the global " +
        "copy and retire the project one, or uninstall with scope=global " +
        "first. status and usage now report the scope pi actually loads, so a " +
        "global install is not reported as missing when the default scope is " +
        "the project, and status names a contradictory copy in the other " +
        "scope. The README's examples use the current 'swamp behavior run " +
        "@<type> <method> <name>' command form. usage also states whether its " +
        "limit cut the log (windowed, eventLogLines) and accepts limit=0, as " +
        "the README already promised.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.13.1",
      description:
        "A remote-machine call is now identified by its host and the pi " +
        "session's own space, never by a placeholder space. Until now a " +
        "machine= call produced a scope such as exec:sven@xeon:-:hash, which " +
        "the specificity rule must refuse, so every approval of a remote " +
        "mutation was written to the lease and then rejected as if it had " +
        "never been granted ('you approved, but no matching lease was " +
        "written'). The same placeholder made the approval dialog report the " +
        "space as unknown. A session with no Herdr space is named " +
        "no-herdr-space instead of a dash, and the receipt text the dialog " +
        "shows now lives in the tested policy module.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.13.2",
      description:
        "Names what arrived when a write call has no path: the keys " +
        "received and the byte size, so an incomplete call is diagnosable " +
        "instead of looking like a missing argument.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.13.3",
      description:
        "Reports pi's real version. The plugin ran bare `pi` from PATH, so on a " +
        "host where the installer linked pi into ~/.local/bin and a non-login " +
        "shell does not have that directory, piVersion was blank while pi " +
        "worked - and piAvailable was inferred from a directory rather than " +
        "from running pi. It now tries <agent>/bin/pi, then ~/.local/bin/pi, " +
        "then piBin, and runs whichever exists with node on PATH, because " +
        "pi's launcher execs a node-shebang binary.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.14.1",
      description:
        "The lease is now pruned and size-capped on every read and write. " +
        "Every approval appended a feature and a scope that nothing ever " +
        "removed, so lease.json grew with the number of approvals ever made " +
        "and reached 1048501 bytes - past the 1 MiB Herdr allows a text file - " +
        "whereupon every approve, revoke and auto grant failed with 'Text file " +
        "exceeds 1 MiB' and the file could never shrink, because shrinking " +
        "needs a write. Expired grants are dropped, live and until-revoked " +
        "grants are kept, and a lease that is still large has its " +
        "soonest-expiring grants trimmed so it always fits. The approval " +
        "dialog's error log is capped the same way.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.16.1",
      description:
        "Adds system=image to swamp_ide, so a vision model can look at " +
        "pictures. method=show reads input.paths (files) or input.ids (the " +
        "image store) and returns the image as a block, which is the only " +
        "thing that puts pixels in front of the model on its next turn and " +
        "also draws them in the pane. A note beside each image states its " +
        "original size and asks for regions as fractions of width and " +
        "height, so a resize by the harness cannot move the model's " +
        "coordinates. method=capabilities reports whether this model accepts " +
        "image input at all, and show refuses with that reason instead of " +
        "sending a block a text-only provider would drop. The call reads a " +
        "file and writes nothing, so it needs no lease; the two bundled " +
        "modules swamp-ide-image.ts and swamp-ide-image-call.ts install " +
        "beside the addin.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.16.2",
      description: "Adds system=image describe and generate. describe asks a " +
        "vision-capable chat model to put a picture into words and returns " +
        "that text, so a text-only session can still learn what an image " +
        "shows; it refuses with a reason when no reachable model accepts " +
        "images, and accepts provider and model to name one explicitly. " +
        "generate asks an image model to make a picture from a prompt, with " +
        "optional reference entries, and returns it as blocks beside a note " +
        "saying to keep it with the image extension's open method. Neither " +
        "writes into the store itself: the store stays the extension's.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.16.3",
      description:
        "Fixes pi refusing to start with 'Extension does not export a valid " +
        "factory function: swamp-ide-image.ts' (and the same for " +
        "swamp-ide-image-call.ts). pi auto-discovers every file in its " +
        "extensions directory as an extension, so a library module that only " +
        "exports named helpers stops the whole session loading. Both modules " +
        "now export an inert factory that registers nothing, the same fix " +
        "swamp-ide-policy.ts already carries, and a test asserts every module " +
        "the installer writes declares one. The activity log rotates at " +
        "256 KiB instead of 900 KB, so the Herdr panel's whole-file read " +
        "stays small; the comment that claimed 2 MB is corrected.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.19.1",
      description:
        "Both activity-log writers now rotate at 256 KiB instead of 900 KB: " +
        "the addin's appendJsonl and the guard's own copy, which the first " +
        "fix missed. The Herdr panel reads those files whole (readTextFile " +
        "takes no offset), so a 900 KB file was copied and split on every " +
        "refresh; at 256 KiB that work is bounded, and the stale comment " +
        "claiming 2 MB now matches the code.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
  ],

  resources: {
    plugin: {
      description: "The installed pi addin and its session gate",
      schema: PluginOutputSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
    usage: {
      description:
        "Per-session pi turns, tokens and cost folded from the addin's events, " +
        "with the numbers pi still does not expose named as unknown",
      schema: UsageOutputSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
  },

  methods: {
    install: {
      description:
        "Install the bundled pi addin into the project or global pi extension directory.",
      arguments: InstallArgsSchema,
      execute: async (
        args: z.infer<typeof InstallArgsSchema>,
        ctx: MethodContext,
      ) => {
        const g = ctx.globalArgs;
        const scope = scopeOf(g, args.scope);
        const result = await install(ctx, scope, args.force ?? g.force);
        const data: z.infer<typeof PluginOutputSchema> = {
          action: result.action,
          scope,
          path: result.path,
          markerDir: result.markerDir,
          managed: true,
          installed: true,
          piAvailable: result.piAvailable,
          piVersion: result.piVersion,
          addinVersion: result.addinVersion,
          addinExpectedVersion: EXT_VERSION,
          sessionId: "",
          sessionEnabled: false,
          ...await healthFields(),
          message: "run /reload in pi to load it",
          updatedAt: new Date().toISOString(),
        };
        return {
          dataHandles: [await ctx.writeResource("plugin", "swamp-ide", data)],
        };
      },
    },
    uninstall: {
      description:
        "Remove the managed pi addin and every session marker for the scope.",
      arguments: InstallArgsSchema,
      execute: async (
        args: z.infer<typeof InstallArgsSchema>,
        ctx: MethodContext,
      ) => {
        const g = ctx.globalArgs;
        const scope = scopeOf(g, args.scope);
        const result = await uninstall(ctx, scope, args.force ?? g.force);
        const data: z.infer<typeof PluginOutputSchema> = {
          action: result.action === "removed" ? "removed" : "unchanged",
          scope,
          path: result.path,
          markerDir: result.markerDir,
          managed: false,
          installed: false,
          piAvailable: result.piAvailable,
          piVersion: result.piVersion,
          sessionId: "",
          sessionEnabled: false,
          ...await healthFields(),
          addinVersion: "",
          addinExpectedVersion: EXT_VERSION,
          message: "run /reload in pi to unload it",
          updatedAt: new Date().toISOString(),
        };
        return {
          dataHandles: [await ctx.writeResource("plugin", "swamp-ide", data)],
        };
      },
    },
    set: {
      description:
        "Enable or disable the pi addin; enable installs the managed file and writes the session marker, disable removes the marker or all markers.",
      arguments: SetArgsSchema,
      execute: (args: z.infer<typeof SetArgsSchema>, ctx: MethodContext) =>
        set(args, ctx),
    },
    usage: {
      description:
        "Read the addin's activity events and report each pi session's turns, " +
        "tokens and cost, the installed addin version, and what stays unknown.",
      arguments: UsageArgsSchema,
      execute: (args: z.infer<typeof UsageArgsSchema>, ctx: MethodContext) =>
        usageFor(args, ctx),
    },
    status: {
      description:
        "Report whether pi is available, whether the managed addin is installed, and which sessions are enabled.",
      arguments: StatusArgsSchema,
      execute: async (
        _args: z.infer<typeof StatusArgsSchema>,
        ctx: MethodContext,
      ) => {
        const g = ctx.globalArgs;
        const scope = g.scope;
        const data = await statusFor(ctx, scope);
        return {
          dataHandles: [await ctx.writeResource("plugin", "swamp-ide", data)],
        };
      },
    },
  },
};
