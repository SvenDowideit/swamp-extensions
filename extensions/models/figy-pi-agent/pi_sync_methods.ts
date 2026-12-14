/**
 * The methods of `@figy/pi-agent`: read every host, union, plan, sync.
 *
 * Every cross-host read and write goes through `@svendowideit/herdr-core`'s
 * `file-read` and `file-write`, which are the only sanctioned way this
 * repository touches a file on another machine. The local host is read and
 * written directly, because a subprocess round-trip to itself proves nothing.
 *
 * @module
 */
import { z } from "npm:zod@4";
import {
  authProviders,
  configView,
  diffConfig,
  endpointsOf,
  hashText,
  isUpToDate,
  mergeConfigs,
  type MethodContext,
  type ModelsConfig,
  parseModelsJson,
  safeName,
  type Source,
} from "./pi_sync.ts";
import { applyDesired, extraModels, parseDesired } from "./pi_desired.ts";

// meta-factory-ignore config-lifecycle: there is no local configuration of this
// extension's own to set up. The values it manages live in each host's
// models.json, and every run reads them back from the hosts (survey) before it
// writes (sync), so a `setup` method would have nothing of its own to persist.

const GlobalArgsSchema = z.object({
  herdrModel: z.string().default("").describe(
    "Behaviour instance of @svendowideit/herdr-core; empty means the newest one.",
  ),
  piModel: z.string().default("").describe(
    "Behaviour instance of @svendowideit/pi-agent; empty means the newest one.",
  ),
  agentDir: z.string().default("").describe(
    "pi agent directory; empty means ~/.pi/agent.",
  ),
  remoteRepo: z.string().default("").describe(
    "Swamp repository directory on the other hosts; empty refuses to install remotely.",
  ),
  channel: z.string().default("beta").describe(
    "Release channel used when pulling pi-agent on another host.",
  ),
  swampBin: z.string().default("").describe(
    "swamp executable name or path on the other hosts; empty resolves it through their login shell.",
  ),
});

const HostArgsSchema = z.object({
  machines: z.array(z.string()).default([]).describe(
    "Hosts to include, by herdr-core machine name. The local host is always included.",
  ),
  allMachines: z.boolean().default(false).describe(
    "Include every machine herdr-core reports as known.",
  ),
});

const PlanArgsSchema = HostArgsSchema;

const SyncArgsSchema = PlanArgsSchema.extend({
  desired: z.string().default("").describe(
    "JSON declaration to enforce before comparing; empty means the plain union.",
  ),
  dryRun: z.boolean().default(false).describe(
    "Report what would be written and write nothing.",
  ),
  verify: z.boolean().default(true).describe(
    "After writing, call every configured provider once through pi and report which answered.",
  ),
  install: z.boolean().default(true).describe(
    "Install pi through pi-agent on a host that has swamp but no pi.",
  ),
  repos: z.record(z.string(), z.string()).default({}).describe(
    "Per-machine swamp repository directory, for hosts whose repo is not remoteRepo.",
  ),
  themes: z.boolean().default(true).describe(
    "Also copy the selected theme file and its settings.json key.",
  ),
});

const InstallArgsSchema = z.object({
  update: z.boolean().default(false).describe(
    "Move an installed pi to the newest release instead of installing.",
  ),
  force: z.boolean().default(false).describe(
    "Reinstall even when the reported version already satisfies.",
  ),
  theme: z.boolean().default(true).describe(
    "Install and select the bundled theme after installing pi.",
  ),
});

const ConfigureArgsSchema = z.object({
  desired: z.string().describe(
    "JSON of the settings to enforce: providers (name to fields) and placements (model to provider).",
  ),
  dryRun: z.boolean().default(false).describe(
    "Report what would change and write nothing.",
  ),
});

const ConfigureSchema = z.object({
  machine: z.string(),
  written: z.boolean(),
  moved: z.number(),
  providers: z.number(),
  moves: z.array(z.string()),
  capturedAt: z.string(),
});

type GlobalArgs = z.infer<typeof GlobalArgsSchema>;

/** The local host's name in every record this model writes. */
export const LOCAL = "local";

/** One host as this model sees it. */
export interface HostState {
  machine: string;
  reachable: boolean;
  modelsPresent: boolean;
  piInstalled: boolean;
  piVersion: string;
  kind: HostKind;
  modelsText: string | null;
  config: ModelsConfig | null;
  theme: string;
  selectedModel: string;
  authProviders: string[];
  hash: string;
  capturedAt: string;
  error: string;
}

const text = (value: unknown): string => typeof value === "string" ? value : "";

/** The agent directory for a host, honouring the global override. */
export function agentDir(g: { agentDir?: string }, home = ""): string {
  if (g.agentDir) return g.agentDir;
  const base = home || Deno.env.get("HOME") || "~";
  return `${base}/.pi/agent`;
}

/** The three files this model cares about, in one place. */
export function agentFiles(dir: string): {
  models: string;
  settings: string;
  auth: string;
  themes: string;
  version: string;
} {
  return {
    models: `${dir}/models.json`,
    settings: `${dir}/settings.json`,
    auth: `${dir}/auth.json`,
    themes: `${dir}/themes`,
    version: `${dir}/install/current-version`,
  };
}

async function readLocal(path: string): Promise<string | null> {
  try {
    return await Deno.readTextFile(path);
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) return null;
    throw error;
  }
}

async function localMtime(path: string): Promise<number> {
  try {
    const info = await Deno.stat(path);
    return info.mtime?.getTime() ?? 0;
  } catch {
    return 0;
  }
}

/**
 * Pull one file's text out of whatever herdr-core's file-read recorded.
 *
 * herdr-core writes `file-result` records whose shape has changed across
 * versions - a `files` array, a `content` string, a `path`-keyed object - so
 * this accepts all three rather than silently reading nothing.
 */
export function extractFile(
  rows: Array<{ content?: unknown; version?: number }>,
  path: string,
  machine = "",
): { text: string; capturedAt: string } | null {
  const ordered = [...rows].sort((a, b) => (b.version ?? 0) - (a.version ?? 0));
  // Every host keeps its models at the same path, so a match on path alone
  // reads whichever host wrote last. Match the machine too.
  const sameMachine = (value: unknown): boolean =>
    !machine || text(value) === machine;
  for (const row of ordered) {
    const content = row.content;
    if (typeof content === "string") {
      if (!machine && content.length > 0) {
        return { text: content, capturedAt: "" };
      }
      continue;
    }
    if (typeof content !== "object" || content === null) continue;
    const record = content as Record<string, unknown>;
    const capturedAt = text(record.capturedAt);
    const files = record.files;
    if (Array.isArray(files)) {
      for (const file of files) {
        if (typeof file !== "object" || file === null) continue;
        const entry = file as Record<string, unknown>;
        if (!sameMachine(entry.machine)) continue;
        const entryPath = text(entry.path);
        if (!entryPath.endsWith(path)) continue;
        const body = text(entry.content ?? entry.text);
        if (body) return { text: body, capturedAt };
      }
      continue;
    }
    if (!sameMachine(record.machine)) continue;
    const body = text(record.text ?? record.content);
    const recordPath = text(record.path);
    if (body && recordPath.endsWith(path)) {
      return { text: body, capturedAt };
    }
  }
  return null;
}

/** The types this model drives; the instance names are resolved at run time. */
export const HERDR_TYPE = "@svendowideit/herdr-core";
export const PI_TYPE = "@svendowideit/pi-agent";

/** Resolved instance per run, so a fleet read logs it once, not once per file. */
const resolved = new WeakMap<MethodContext, Map<string, string>>();

/**
 * The instance name to call for a type.
 *
 * A herdr-core instance is named after the pi session that drives it
 * (`herdr-core-pi-t1x-...`), so a fixed default name is wrong on every machine
 * but the one it was written on. An explicit global argument always wins;
 * otherwise the newest instance of the type is used, and when there is none the
 * error says so instead of calling `undefined`.
 */
export async function modelName(
  ctx: MethodContext,
  modelType: string,
  preferred: string,
): Promise<string> {
  if (preferred) return preferred;
  const cache = resolved.get(ctx) ?? new Map<string, string>();
  resolved.set(ctx, cache);
  const cached = cache.get(modelType);
  if (cached) return cached;
  const rows = ctx.queryData
    ? await ctx.queryData(`modelType == "${modelType}"`)
    : [];
  const newest = new Map<string, number>();
  for (const row of rows) {
    const record = row as Record<string, unknown>;
    const name = text(record.modelName);
    if (!name) continue;
    const version = typeof record.version === "number" ? record.version : 0;
    newest.set(name, Math.max(newest.get(name) ?? 0, version));
  }
  const ranked = [...newest.entries()].sort((a, b) => b[1] - a[1]);
  if (ranked.length === 0) {
    throw new Error(
      `no ${modelType} instance exists in this repo; pull that extension and ` +
        `create one, or pass the instance name as a global argument`,
    );
  }
  const name = ranked[0][0];
  cache.set(modelType, name);
  ctx.logger?.info(
    `talking to ${name}, the ${modelType} instance with the newest data` +
      (ranked.length > 1 ? ` (newest of ${ranked.length})` : "") +
      "; set this model's global argument to pin a different one",
  );
  return name;
}

/**
 * Whether a file-read error means the file is not there, not the host.
 *
 * A machine with no pi has no ~/.pi/agent at all, so every read fails. That is
 * a fact about pi, not about reachability, and reporting it as unreachable is
 * how a working fleet looks broken.
 */
export function isAbsentError(message: string): boolean {
  return /no such file|no file|not found|not_found|does not exist|cannot find|enoent|cannot open/i
    .test(message);
}

/**
 * The four states a host can be in, which the report must not conflate.
 *
 * models: pi is there and has models.json.
 * pi-no-models: pi is there and has no custom models yet.
 * no-pi: the host answered but pi is not installed on it.
 * unreachable: the host did not answer at all.
 */
export type HostKind = "models" | "pi-no-models" | "no-pi" | "unreachable";

/** Decide the kind from the three facts that are actually observable. */
export function classifyHost(input: {
  reachable: boolean;
  modelsPresent: boolean;
  piInstalled: boolean;
}): HostKind {
  if (!input.reachable) return "unreachable";
  if (input.modelsPresent) return "models";
  return input.piInstalled ? "pi-no-models" : "no-pi";
}

/** One file's text from one host, with a failure reported rather than thrown. */
export interface RemoteFile {
  text: string | null;
  capturedAt: string;
  error: string;
}

/**
 * Read one file on one machine.
 *
 * One path per call on purpose: herdr-core's `file-read` loops its paths and
 * throws on the first failure, so asking for models.json, settings.json and
 * auth.json together reads nothing at all on a host without pi.
 */
export async function readRemoteFile(
  ctx: MethodContext,
  machine: string,
  path: string,
): Promise<RemoteFile> {
  try {
    await callHerdr(ctx, "file-read", { paths: [path], machine });
  } catch (error) {
    return {
      text: null,
      capturedAt: "",
      error: error instanceof Error ? error.message : String(error),
    };
  }
  const found = extractFile(
    await herdrData(ctx, "file-result"),
    path,
    machine,
  );
  return {
    text: found?.text ?? null,
    capturedAt: found?.capturedAt ?? "",
    error: found
      ? ""
      : `read ${path} on ${machine} but no file-result matched it`,
  };
}

/** The first line of a version command's output, trimmed. */
export function versionLine(stdout: string): string {
  const first = stdout.trim().split("\n")[0] ?? "";
  return first.trim();
}

/**
 * Ask pi itself for its version.
 *
 * The managed installer records install/current-version, but a pi installed any
 * other way has no marker, and an empty version is worse than asking: the
 * launcher sits at a known path and answers in milliseconds.
 */
async function launcherVersion(
  ctx: MethodContext,
  machine: string,
  dir: string,
): Promise<string> {
  try {
    await callHerdr(ctx, "exec", {
      argv: [dir + "/bin/pi", "--version"],
      machine,
    });
    const result = extractExec(await herdrData(ctx, "exec-result"), machine);
    if (!result || result.code !== 0) return "";
    return versionLine(result.stdout);
  } catch {
    return "";
  }
}

async function callHerdr(
  ctx: MethodContext,
  method: string,
  args: Record<string, unknown>,
): Promise<void> {
  if (!ctx.runModel) {
    throw new Error(
      "context.runModel is unavailable, so no other host can be reached; " +
        "run this on a swamp build that exposes it, or use the local host only",
    );
  }
  const name = await modelName(ctx, HERDR_TYPE, ctx.globalArgs.herdrModel);
  const result = await ctx.runModel({
    modelType: HERDR_TYPE,
    name,
    method,
    arguments: args,
  });
  if (!result.ok) {
    throw new Error(
      `herdr-core ${method} on "${name}" failed: ${result.error.message}`,
    );
  }
}

async function herdrData(
  ctx: MethodContext,
  specName: string,
): Promise<Array<{ content?: unknown; version?: number }>> {
  if (!ctx.readModelData) return [];
  try {
    const name = await modelName(ctx, HERDR_TYPE, ctx.globalArgs.herdrModel);
    return await ctx.readModelData(name, specName);
  } catch {
    return [];
  }
}

/** Every machine herdr-core knows, from its own `machines` record. */
export function machinesFrom(
  rows: Array<{ content?: unknown }>,
): string[] {
  const names = new Set<string>();
  const ordered = [...rows].sort((a, b) =>
    ((b as { version?: number }).version ?? 0) -
    ((a as { version?: number }).version ?? 0)
  );
  for (const row of ordered) {
    const content = row.content;
    if (typeof content !== "object" || content === null) continue;
    const record = content as Record<string, unknown>;
    const machines = Array.isArray(record.machines)
      ? record.machines
      : Array.isArray(record.rows)
      ? record.rows
      : [];
    for (const machine of machines) {
      const name = typeof machine === "string"
        ? machine
        : text((machine as Record<string, unknown>)?.name);
      if (name && name !== LOCAL) names.add(name);
    }
    if (names.size) break;
  }
  return [...names].sort();
}

async function selectedMachines(
  ctx: MethodContext,
  args: z.infer<typeof HostArgsSchema>,
): Promise<string[]> {
  const machines = new Set(args.machines);
  if (args.allMachines) {
    if (!ctx.runModel) {
      throw new Error(
        "allMachines needs context.runModel to ask herdr-core which machines " +
          "exist; pass machines=[...] instead",
      );
    }
    await callHerdr(ctx, "machines", {});
    const known = machinesFrom(await herdrData(ctx, "machines"));
    if (known.length === 0) {
      throw new Error(
        "herdr-core reported no machines; pass machines=[...] explicitly",
      );
    }
    for (const machine of known) machines.add(machine);
  }
  return [LOCAL, ...[...machines].filter((name) => name !== LOCAL).sort()];
}

async function readHost(
  ctx: MethodContext,
  machine: string,
): Promise<HostState> {
  const g = ctx.globalArgs;
  const dir = agentDir(g);
  const files = agentFiles(dir);
  const state: HostState = {
    machine,
    reachable: true,
    modelsPresent: false,
    piInstalled: false,
    piVersion: "",
    kind: "no-pi",
    modelsText: null,
    config: null,
    theme: "",
    selectedModel: "",
    authProviders: [],
    hash: "",
    capturedAt: new Date().toISOString(),
    error: "",
  };

  try {
    let modelsText: string | null;
    let settingsText: string | null;
    let authText: string | null;
    let versionText: string | null = null;
    if (machine === LOCAL) {
      modelsText = await readLocal(files.models);
      settingsText = await readLocal(files.settings);
      authText = await readLocal(files.auth);
      versionText = await readLocal(files.version);
      state.capturedAt = new Date(await localMtime(files.models) || Date.now())
        .toISOString();
    } else {
      const models = await readRemoteFile(ctx, machine, files.models);
      if (models.capturedAt) state.capturedAt = models.capturedAt;
      modelsText = models.text;
      settingsText = null;
      authText = null;
      if (modelsText === null) {
        // The host answered or it did not. A missing models.json only means
        // the host is unreachable when the error is not a missing-file one.
        if (!isAbsentError(models.error)) {
          state.reachable = false;
          state.error = models.error;
          state.kind = classifyHost({
            reachable: false,
            modelsPresent: false,
            piInstalled: false,
          });
          return state;
        }
        // Reachable. Now tell "pi installed, no custom models" apart from "no
        // pi here": the managed installer records install/current-version and
        // pi writes settings.json on first run.
        const version = await readRemoteFile(ctx, machine, files.version);
        const settings = await readRemoteFile(ctx, machine, files.settings);
        state.modelsPresent = false;
        state.piVersion = version.text?.trim() ?? "";
        if (!state.piVersion) {
          state.piVersion = await launcherVersion(ctx, machine, dir);
        }
        state.piInstalled = Boolean(state.piVersion) || settings.text !== null;
        state.kind = classifyHost({
          reachable: true,
          modelsPresent: false,
          piInstalled: state.piInstalled,
        });
        state.error = state.piInstalled
          ? ""
          : `no ${files.models} and no ${files.version} on ${machine}`;
        return state;
      }
      const settings = await readRemoteFile(ctx, machine, files.settings);
      settingsText = settings.text;
      // auth.json is deliberately not read on another host: herdr-core's
      // file-read stores the file text as swamp data, which would put
      // credentials in the datastore.
      // No version read here: a models.json already proves pi is installed, and
      // every remote read is a nested runModel with its own lock. The marker is
      // read only where it decides something.
    }

    state.piVersion = versionText?.trim() ?? "";
    if (!state.piVersion && machine !== LOCAL) {
      // A pi installed outside @svendowideit/pi-agent leaves no marker file, so
      // ask the launcher rather than report no version at all.
      state.piVersion = await launcherVersion(ctx, machine, dir);
    }
    state.piInstalled = versionText !== null || settingsText !== null ||
      Boolean(state.piVersion);
    if (modelsText === null) {
      state.modelsPresent = false;
      state.kind = classifyHost({
        reachable: true,
        modelsPresent: false,
        piInstalled: state.piInstalled,
      });
      return state;
    }
    state.kind = classifyHost({
      reachable: true,
      modelsPresent: true,
      piInstalled: true,
    });
    state.modelsPresent = true;
    state.modelsText = modelsText;
    state.config = parseModelsJson(modelsText);
    state.hash = await hashText(modelsText);
    if (settingsText) {
      try {
        const settings = JSON.parse(settingsText) as Record<string, unknown>;
        state.theme = text(settings.theme);
        state.selectedModel = text(settings.model ?? settings.defaultModel);
      } catch {
        // A settings.json that does not parse is not this model's to repair.
      }
    }
    state.authProviders = authProviders(authText);
  } catch (error) {
    state.reachable = false;
    state.kind = classifyHost({
      reachable: false,
      modelsPresent: false,
      piInstalled: false,
    });
    state.error = error instanceof Error ? error.message : String(error);
  }
  return state;
}

/** Pretty JSON exactly as pi writes it, so a rewrite is a readable diff. */
export function renderConfig(config: ModelsConfig): string {
  return `${JSON.stringify(config, null, 2)}\n`;
}

async function writeHost(
  ctx: MethodContext,
  machine: string,
  path: string,
  content: string,
): Promise<void> {
  if (machine === LOCAL) {
    await Deno.mkdir(path.slice(0, path.lastIndexOf("/")), { recursive: true });
    await Deno.writeTextFile(path, content);
    return;
  }
  await callHerdr(ctx, "file-write", { path, content, machine });
}

async function surveyHosts(
  ctx: MethodContext,
  machines: string[],
): Promise<HostState[]> {
  const hosts: HostState[] = [];
  for (const machine of machines) hosts.push(await readHost(ctx, machine));
  return hosts;
}

function sourcesOf(hosts: HostState[]): Source[] {
  const sources: Source[] = [];
  for (const host of hosts) {
    if (!host.config) continue;
    const stamp = Date.parse(host.capturedAt);
    sources.push({
      machine: host.machine,
      mtimeMs: Number.isFinite(stamp) ? stamp : 0,
      config: host.config,
    });
  }
  return sources;
}

function hostRow(host: HostState): Record<string, unknown> {
  const view = host.config ? configView(host.config) : null;
  const endpoints = host.config ? endpointsOf(host.config) : [];
  return {
    machine: host.machine,
    reachable: host.reachable,
    kind: host.kind,
    piInstalled: host.piInstalled,
    piVersion: host.piVersion,
    modelsPresent: host.modelsPresent,
    providers: view?.providers.join(", ") ?? "",
    providerCount: view?.providers.length ?? 0,
    endpoints,
    modelCount: view?.models ?? 0,
    overrides: view?.overrides ?? 0,
    theme: host.theme,
    selectedModel: host.selectedModel,
    authProviders: host.authProviders.join(", "),
    hash: host.hash,
    capturedAt: host.capturedAt,
    error: host.error,
  };
}

const HostSchema = z.object({
  machine: z.string(),
  reachable: z.boolean(),
  kind: z.enum(["models", "pi-no-models", "no-pi", "unreachable"]),
  piInstalled: z.boolean(),
  piVersion: z.string().default(""),
  modelsPresent: z.boolean(),
  providers: z.string().default(""),
  providerCount: z.number().default(0),
  endpoints: z.array(z.object({
    provider: z.string(),
    baseUrl: z.string().default(""),
    api: z.string().default(""),
    models: z.number().default(0),
  })).default([]),
  modelCount: z.number().default(0),
  overrides: z.number().default(0),
  theme: z.string().default(""),
  selectedModel: z.string().default(""),
  authProviders: z.string().default(""),
  hash: z.string().default(""),
  capturedAt: z.string().default(""),
  error: z.string().default(""),
});

const ConfigSchema = z.object({
  providers: z.array(z.string()),
  modelCount: z.number(),
  overrides: z.number(),
  sources: z.array(z.string()),
  conflicts: z.array(z.object({
    provider: z.string(),
    model: z.string(),
    winner: z.string(),
    losers: z.array(z.string()),
  })),
  mergedAt: z.string(),
});

const ActionSchema = z.object({
  machine: z.string(),
  action: z.string(),
  missingProviders: z.array(z.string()),
  missingModels: z.array(z.string()),
  changedProviders: z.array(z.string()).default([]),
  changedModels: z.array(z.string()).default([]),
  extraProviders: z.array(z.string()),
  upToDate: z.boolean(),
  backup: z.string().default(""),
  detail: z.string().default(""),
});

const PlanSchema = z.object({
  rows: z.array(ActionSchema),
  changed: z.number(),
  themeSource: z.string().default(""),
  capturedAt: z.string(),
});

const SyncSchema = PlanSchema.extend({
  written: z.number(),
  unchanged: z.number(),
  failed: z.number(),
  wouldWrite: z.number().default(0),
  installed: z.number().default(0),
  providersPassed: z.number().default(0),
  providersFailed: z.number().default(0),
  providers: z.array(z.object({
    provider: z.string(),
    model: z.string(),
    ok: z.boolean(),
    ms: z.number().default(0),
    timedOut: z.boolean().default(false),
    error: z.string().default(""),
  })).default([]),
});

const InstallSchema = z.object({
  machine: z.string(),
  installed: z.boolean(),
  version: z.string().default(""),
  updated: z.boolean(),
  themeInstalled: z.boolean(),
  selectedTheme: z.string().default(""),
  detail: z.string().default(""),
  capturedAt: z.string(),
});

/** Read every host, write one row each plus the union. */
async function survey(
  args: z.infer<typeof HostArgsSchema>,
  ctx: MethodContext,
): Promise<{ dataHandles: Array<{ name: string }> }> {
  const machines = await selectedMachines(ctx, args);
  const hosts = await surveyHosts(ctx, machines);
  const handles: Array<{ name: string }> = [];
  for (const host of hosts) {
    handles.push(
      await ctx.writeResource("host", safeName(host.machine), hostRow(host)),
    );
  }
  const { merged, conflicts } = mergeConfigs(sourcesOf(hosts));
  const view = configView(merged);
  handles.push(
    await ctx.writeResource("config", "current", {
      providers: view.providers,
      modelCount: view.models,
      overrides: view.overrides,
      sources: hosts.filter((host) => host.config).map((host) => host.machine),
      conflicts,
      mergedAt: new Date().toISOString(),
    }),
  );
  ctx.logger?.info(
    `pi config: ${view.providers.length} providers, ${view.models} models ` +
      `across ${hosts.length} host(s), ${conflicts.length} conflict(s)`,
  );
  return { dataHandles: handles };
}

/** Whether a host still needs the theme, so a repeat sync writes nothing. */
export function needsTheme(have: string, want: string): boolean {
  return want !== "" && have !== want;
}

/** One command to run on another host. */
export interface RemoteCommand {
  argv: string[];
  cwd: string;
}

/**
 * How pi gets installed on a host that has swamp but no pi.
 *
 * It is two commands because the workflow lives inside the extension: pull it
 * into that host's repository, then run its own install workflow. Nothing here
 * reimplements the installer - this model only asks that host's swamp to run
 * `@svendowideit/pi-agent`.
 */
export function remoteInstallCommands(input: {
  repo: string;
  channel: string;
  swampBin: string;
}): RemoteCommand[] {
  return [
    {
      argv: [
        input.swampBin,
        "extension",
        "pull",
        "@svendowideit/pi-agent",
        "--channel",
        input.channel,
        "-y",
      ],
      cwd: input.repo,
    },
    {
      argv: [
        input.swampBin,
        "workflow",
        "run",
        "@svendowideit/pi-agent-install",
      ],
      cwd: input.repo,
    },
  ];
}

/** The last few lines of a stream, for an error that stays readable. */
export function tail(value: string, lines = 6): string {
  return value.trim().split("\n").slice(-lines).join(" | ");
}

/** The newest exec-result for one machine. */
export function extractExec(
  rows: Array<{ content?: unknown; version?: number }>,
  machine: string,
): { code: number | null; stdout: string; stderr: string } | null {
  const ordered = [...rows].sort((a, b) => (b.version ?? 0) - (a.version ?? 0));
  for (const row of ordered) {
    const content = row.content;
    if (typeof content !== "object" || content === null) continue;
    const record = content as Record<string, unknown>;
    if (text(record.machine) !== machine) continue;
    return {
      code: typeof record.code === "number" ? record.code : null,
      stdout: text(record.stdout),
      stderr: text(record.stderr),
    };
  }
  return null;
}

/** The last non-empty line of a command's stdout, or "". */
export function lastLine(stdout: string): string {
  const lines = stdout.trim().split("\n").map((line) => line.trim())
    .filter(Boolean);
  return lines[lines.length - 1] ?? "";
}

/**
 * The shell lookups tried on a host, in order.
 *
 * A login shell reads ~/.profile, which is where ~/.local/bin usually lands on
 * a Debian host. A host whose PATH is only set in ~/.bashrc needs the
 * interactive shell instead, so both are tried. The exec environment itself is
 * never trusted: it carries neither.
 */
export function swampLookups(): string[][] {
  return [
    ["/bin/sh", "-lc", "command -v swamp"],
    ["/bin/sh", "-c", "exec \"$SHELL\" -lic 'command -v swamp'"],
  ];
}

/**
 * The swamp executable on a host, resolved the way a person's shell would.
 *
 * herdr-core's exec runs argv without a login shell, so a bare `swamp` fails on
 * any host where swamp lives in ~/.local/bin - which is why pi-config reported
 * a machine that has swamp as having none. Ask the shells instead of guessing a
 * path, and fail with the argument that fixes it when there is no swamp.
 */
async function resolveSwampBin(
  ctx: MethodContext,
  machine: string,
): Promise<string> {
  const g = ctx.globalArgs;
  if (g.swampBin) return g.swampBin;
  for (const argv of swampLookups()) {
    await callHerdr(ctx, "exec", { argv, machine });
    const result = extractExec(await herdrData(ctx, "exec-result"), machine);
    const found = lastLine(result?.stdout ?? "");
    if (found) {
      ctx.logger?.info(
        `swamp on ${machine}: ${found} (from its login shell, not the exec PATH)`,
      );
      return found;
    }
  }
  throw new Error(
    `no swamp found on ${machine} through its login or interactive shell; set ` +
      `the swampBin global argument to its full path if it lives elsewhere`,
  );
}

/** Install pi on another host by asking that host's swamp to do it. */
async function remoteInstall(
  ctx: MethodContext,
  machine: string,
  repo: string,
): Promise<void> {
  const g = ctx.globalArgs;
  if (!repo) {
    throw new Error(
      `cannot install pi on ${machine}: set remoteRepo, or repos={"${machine}":"<dir>"}` +
        `, to that host's swamp repository - or install pi there yourself`,
    );
  }
  const swampBin = await resolveSwampBin(ctx, machine);
  for (
    const command of remoteInstallCommands({
      repo,
      channel: g.channel ?? "beta",
      swampBin,
    })
  ) {
    await callHerdr(ctx, "exec", {
      argv: command.argv,
      cwd: command.cwd,
      machine,
    });
    const result = extractExec(await herdrData(ctx, "exec-result"), machine);
    if (!result) {
      throw new Error(
        `ran ${
          command.argv.join(" ")
        } on ${machine} but no exec-result came back`,
      );
    }
    if (result.code !== 0) {
      throw new Error(
        `${command.argv.join(" ")} on ${machine} exited ${result.code}: ` +
          tail(result.stderr || result.stdout),
      );
    }
  }
}

/** One row, as a sentence a person can act on. */
export function describeRow(row: {
  machine: string;
  action: string;
  missingProviders?: string[];
  missingModels?: string[];
  changedProviders?: string[];
  changedModels?: string[];
  backup?: string;
  detail?: string;
}): string {
  const missingProviders = row.missingProviders ?? [];
  const missingModels = row.missingModels ?? [];
  const changedProviders = row.changedProviders ?? [];
  const changedModels = row.changedModels ?? [];
  const parts = [`${row.machine}: ${row.action}`];
  if (missingProviders.length) {
    parts.push(
      `adds ${missingProviders.length} provider(s): ` +
        missingProviders.join(", "),
    );
  }
  if (missingModels.length) {
    parts.push(`adds ${missingModels.length} model(s)`);
  }
  if (changedProviders.length) {
    parts.push(
      `rewrites ${changedProviders.length} provider(s): ` +
        changedProviders.join(", "),
    );
  }
  if (changedModels.length) {
    parts.push(
      `rewrites ${changedModels.length} model(s): ${someNames(changedModels)}`,
    );
  }
  if (row.backup) parts.push(`backup ${row.backup}`);
  if (row.detail) parts.push(row.detail);
  return parts.join(" \u00b7 ");
}

/** A few names, then a count, so a long diff stays one readable line. */
export function someNames(values: string[], keep = 5): string {
  const shown = values.slice(0, keep);
  const rest = values.length - shown.length;
  return shown.join(", ") + (rest > 0 ? `, +${rest} more` : "");
}

/** What would change, and nothing else. */
async function plan(
  args: z.infer<typeof PlanArgsSchema>,
  ctx: MethodContext,
): Promise<{ dataHandles: Array<{ name: string }> }> {
  const machines = await selectedMachines(ctx, args);
  const hosts = await surveyHosts(ctx, machines);
  const { merged } = mergeConfigs(sourcesOf(hosts));
  const rows = hosts.map((host) => {
    if (!host.config) {
      return {
        machine: host.machine,
        action: host.kind === "unreachable"
          ? "unreachable"
          : host.kind === "no-pi"
          ? "no pi installed there"
          : "pi installed, no models.json yet",
        missingProviders: [],
        missingModels: [],
        changedProviders: [],
        changedModels: [],
        extraProviders: [],
        upToDate: false,
        backup: "",
        detail: host.error,
      };
    }
    const diff = diffConfig(host.config, merged);
    const upToDate = isUpToDate(host.config, merged);
    return {
      machine: host.machine,
      action: upToDate ? "unchanged" : "would write",
      missingProviders: diff.missingProviders,
      missingModels: diff.missingModels.map(
        (row) => `${row.provider}/${row.model}`,
      ),
      changedProviders: diff.changedProviders,
      changedModels: diff.changedModels.map(
        (row) => `${row.provider}/${row.model}`,
      ),
      extraProviders: diff.extraProviders,
      upToDate,
      backup: "",
      detail: host.error,
    };
  });
  const themeSource = hosts.find((host) => host.theme)?.machine ?? "";
  const data = {
    rows,
    changed: rows.filter((row) => !row.upToDate).length,
    themeSource,
    capturedAt: new Date().toISOString(),
  };
  ctx.logger?.info(
    `pi config plan: ${data.changed} host(s) would change; theme from ` +
      `${themeSource || "nobody"}`,
  );
  for (const row of rows) {
    ctx.logger?.info(describeRow(row));
  }
  return { dataHandles: [await ctx.writeResource("plan", "current", data)] };
}

/** Write the union where it differs, with a backup first. */
async function sync(
  args: z.infer<typeof SyncArgsSchema>,
  ctx: MethodContext,
): Promise<{ dataHandles: Array<{ name: string }> }> {
  const machines = await selectedMachines(ctx, args);
  const hosts = await surveyHosts(ctx, machines);
  const union = mergeConfigs(sourcesOf(hosts)).merged;
  // A declared placement is enforced after the union, otherwise a host that
  // still lists the model under its old provider would put it back.
  const merged = args.desired
    ? applyDesired(union, parseDesired(args.desired)).config
    : union;
  const dir = agentDir(ctx.globalArgs);
  const files = agentFiles(dir);
  const themeSource = hosts.find((host) => host.theme);
  const rendered = renderConfig(merged);
  const rows: Array<z.infer<typeof ActionSchema>> = [];
  let written = 0;
  let unchanged = 0;
  let failed = 0;
  let wouldWrite = 0;
  let installed = 0;

  for (const host of hosts) {
    // A host with no models.json is missing the whole union, not nothing.
    const diff = diffConfig(host.config ?? { providers: {} }, merged);
    const row = {
      machine: host.machine,
      action: "",
      missingProviders: diff.missingProviders,
      missingModels: diff.missingModels.map(
        (item) => `${item.provider}/${item.model}`,
      ),
      changedProviders: diff.changedProviders,
      changedModels: diff.changedModels.map(
        (item) => `${item.provider}/${item.model}`,
      ),
      extraProviders: [],
      // A host that still carries a moved model under its old provider is
      // stale, even though the union lists that model somewhere else.
      upToDate: isUpToDate(host.config ?? { providers: {} }, merged) &&
        extraModels(host.config ?? { providers: {} }, merged).length === 0,
      backup: "",
      detail: host.error,
    };
    if (!host.reachable) {
      row.action = `skipped: ${host.kind}`;
      failed += 1;
      rows.push(row);
      continue;
    }
    if (host.kind === "no-pi") {
      // A host with swamp but no pi: ask its own swamp to run pi-agent, then
      // write the config in this same run. Writing a models.json first would
      // configure a program that is not there.
      if (!args.install) {
        row.action = "skipped: no pi installed there (install=false)";
        rows.push(row);
        continue;
      }
      if (args.dryRun) {
        row.action = host.reachable
          ? "would install pi with pi-agent, then write"
          : "skipped: unreachable";
        row.detail = [row.detail, `pi-agent on ${host.machine}`]
          .filter(Boolean).join("; ");
        wouldWrite += 1;
        rows.push(row);
        continue;
      }
      try {
        await remoteInstall(
          ctx,
          host.machine,
          args.repos[host.machine] ?? ctx.globalArgs.remoteRepo ?? "",
        );
        installed += 1;
        row.detail = ["pi installed", row.detail].filter(Boolean).join("; ");
      } catch (error) {
        row.action = `failed to install pi: ${
          error instanceof Error ? error.message : String(error)
        }`;
        failed += 1;
        rows.push(row);
        continue;
      }
    }
    if (host.config && row.upToDate) {
      row.action = "unchanged";
      unchanged += 1;
    } else if (args.dryRun) {
      row.action = "would write";
      wouldWrite += 1;
    } else {
      try {
        if (host.modelsText) {
          const backup = `${files.models}.bak`;
          await writeHost(ctx, host.machine, backup, host.modelsText);
          row.backup = backup;
        }
        await writeHost(ctx, host.machine, files.models, rendered);
        row.action = "written";
        written += 1;
      } catch (error) {
        row.action = `failed: ${
          error instanceof Error ? error.message : String(error)
        }`;
        failed += 1;
      }
    }
    rows.push(row);
  }

  // The theme travels as the file plus the settings key, never by rewriting
  // settings.json wholesale: every other key a person set is left alone.
  if (args.themes && themeSource) {
    const themeFile = `${files.themes}/${themeSource.theme}.json`;
    const themeText = await readLocal(themeFile);
    for (const row of rows) {
      if (row.action.startsWith("skipped")) continue;
      if (row.machine === themeSource.machine) continue;
      if (!themeText) break;
      // A host already selecting this theme needs no write at all; without this
      // check every sync rewrote the theme and settings.json on every host.
      const host = hosts.find((each) => each.machine === row.machine);
      if (host && !needsTheme(host.theme, themeSource.theme)) continue;
      if (args.dryRun) {
        row.detail = [row.detail, `theme ${themeSource.theme} would be copied`]
          .filter(Boolean).join("; ");
        continue;
      }
      try {
        await writeHost(
          ctx,
          row.machine,
          `${files.themes}/${themeSource.theme}.json`,
          themeText,
        );
        const settingsPath = files.settings;
        const current = row.machine === LOCAL
          ? await readLocal(settingsPath)
          : extractFile(
            await herdrData(ctx, "file-result"),
            settingsPath,
          )?.text ?? null;
        const settings = current ? JSON.parse(current) : {};
        settings.theme = themeSource.theme;
        await writeHost(
          ctx,
          row.machine,
          settingsPath,
          `${JSON.stringify(settings, null, 2)}\n`,
        );
        row.detail = [row.detail, `theme ${themeSource.theme} synced`]
          .filter(Boolean).join("; ");
      } catch (error) {
        row.detail = [
          row.detail,
          `theme failed: ${error instanceof Error ? error.message : error}`,
        ].filter(Boolean).join("; ");
      }
    }
  }

  const data = {
    rows,
    changed: rows.filter((row) => !row.upToDate).length,
    themeSource: themeSource?.machine ?? "",
    capturedAt: new Date().toISOString(),
    written,
    unchanged,
    failed,
    wouldWrite,
    installed,
    providersPassed: 0,
    providersFailed: 0,
    providers: [] as Array<Record<string, unknown>>,
  };

  // A provider is only proven by a call. This runs where pi runs - this host -
  // and reports every provider's verdict and the message pi gave. A host that
  // is not this one has to be verified there, which is why the sync report says
  // so rather than implying the config was proven on every machine.
  if (args.verify && ctx.runModel && ctx.readModelData) {
    try {
      const pi = await modelName(ctx, PI_TYPE, ctx.globalArgs.piModel);
      const run = await ctx.runModel({
        modelType: PI_TYPE,
        name: pi,
        method: "verifyProviders",
        arguments: {},
      });
      if (!run.ok) {
        ctx.logger?.warn(
          `provider verification did not run: ${run.error.message}`,
        );
      } else {
        const records = await ctx.readModelData(pi, "providers");
        const newest = [...records].sort((a, b) =>
          (b.version ?? 0) - (a.version ?? 0)
        )[0];
        const content = newest?.content as Record<string, unknown> | undefined;
        const results = Array.isArray(content?.results)
          ? content.results as Array<Record<string, unknown>>
          : [];
        data.providers = results;
        data.providersPassed = results.filter((row) => row.ok === true).length;
        data.providersFailed = results.filter((row) => row.ok !== true).length;
      }
    } catch (error) {
      ctx.logger?.warn(
        `provider verification failed to report: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
  for (const row of data.providers) {
    ctx.logger?.info(
      `provider ${row.provider}/${row.model}: ${
        row.ok === true ? "pass" : "fail"
      }` +
        (row.ok === true ? "" : ` - ${String(row.error ?? "")}`),
    );
  }
  ctx.logger?.info(
    args.dryRun
      ? `pi config sync (dry run): ${wouldWrite} host(s) would be written, ` +
        `${unchanged} already match, ${failed} failed - nothing was changed`
      : `pi config sync: ${written} written, ${unchanged} unchanged, ` +
        `${failed} failed, ${installed} pi install(s)`,
  );
  for (const row of rows) ctx.logger?.info(describeRow(row));
  return { dataHandles: [await ctx.writeResource("sync", "current", data)] };
}

/** Install or upgrade pi on this host, then theme it - via pi-agent. */
async function install(
  args: z.infer<typeof InstallArgsSchema>,
  ctx: MethodContext,
): Promise<{ dataHandles: Array<{ name: string }> }> {
  if (!ctx.runModel) {
    throw new Error(
      "context.runModel is unavailable, so @svendowideit/pi-agent cannot be " +
        "driven; install pi with swamp behavior run pi-agent install instead",
    );
  }
  const pi = await modelName(ctx, PI_TYPE, ctx.globalArgs.piModel);
  const method = args.update ? "update" : "install";
  const result = await ctx.runModel({
    modelType: PI_TYPE,
    name: pi,
    method,
    arguments: args.update ? {} : { force: args.force },
  });
  if (!result.ok) {
    throw new Error(`pi-agent ${method} failed: ${result.error.message}`);
  }
  const status = await ctx.runModel({
    modelType: PI_TYPE,
    name: pi,
    method: "status",
    arguments: {},
  });
  if (!status.ok) {
    throw new Error(`pi-agent status failed: ${status.error.message}`);
  }
  let version = "";
  if (ctx.readModelData) {
    const rows = await ctx.readModelData(pi, "pi");
    const newest = [...rows].sort((a, b) =>
      (b.version ?? 0) - (a.version ?? 0)
    )[0];
    const content = newest?.content as Record<string, unknown> | undefined;
    version = text(content?.piVersion);
  }
  let themeInstalled = false;
  let selectedTheme = "";
  if (args.theme) {
    const theme = await ctx.runModel({
      modelType: PI_TYPE,
      name: pi,
      method: "installTheme",
      arguments: { force: false },
    });
    themeInstalled = theme.ok;
    if (!theme.ok) {
      ctx.logger?.warn(`pi-agent installTheme failed: ${theme.error.message}`);
    }
  }
  if (ctx.readModelData) {
    const rows = await ctx.readModelData(pi, "pi");
    const newest = [...rows].sort((a, b) =>
      (b.version ?? 0) - (a.version ?? 0)
    )[0];
    const content = newest?.content as Record<string, unknown> | undefined;
    selectedTheme = text(content?.selectedTheme);
    if (!version) version = text(content?.piVersion);
  }
  const data = {
    machine: LOCAL,
    installed: true,
    version,
    updated: args.update,
    themeInstalled,
    selectedTheme,
    detail: "delegated to @svendowideit/pi-agent",
    capturedAt: new Date().toISOString(),
  };
  ctx.logger?.info(
    `pi ${args.update ? "update" : "install"} on this host: ${version || "?"}`,
  );
  return { dataHandles: [await ctx.writeResource("install", "current", data)] };
}

/** Enforce the settings a person decided on, on this host. */
async function configure(
  args: z.infer<typeof ConfigureArgsSchema>,
  ctx: MethodContext,
): Promise<{ dataHandles: Array<{ name: string }> }> {
  const desired = parseDesired(args.desired);
  const files = agentFiles(agentDir(ctx.globalArgs));
  const raw = await readLocal(files.models);
  if (raw === null) {
    throw new Error("no models.json to configure: " + files.models);
  }
  const applied = applyDesired(parseModelsJson(raw), desired);
  if (applied.missing.length > 0) {
    throw new Error(
      "no provider carries these models, so nothing was changed: " +
        applied.missing.join(", "),
    );
  }
  const content = renderConfig(applied.config);
  const changed = content !== raw;
  if (changed && !args.dryRun) {
    await writeHost(ctx, LOCAL, files.models + ".bak", raw);
    await writeHost(ctx, LOCAL, files.models, content);
  }
  for (const move of applied.moves) {
    ctx.logger?.info(
      "placed " + move.model + " on " + move.to + ", off " + move.from,
    );
  }
  const data = {
    machine: LOCAL,
    written: changed && !args.dryRun,
    moved: applied.moves.length,
    providers: Object.keys(applied.config.providers).length,
    moves: applied.moves.map((move) =>
      move.model + ": " + move.from + " to " + move.to
    ),
    capturedAt: new Date().toISOString(),
  };
  return {
    dataHandles: [await ctx.writeResource("configure", "current", data)],
  };
}

/** The extension's model. */
export const model = {
  type: "@figy/pi-agent",
  version: "2026.12.14.4",
  globalArguments: GlobalArgsSchema,
  upgrades: [
    {
      toVersion: "2026.12.13.1",
      description:
        "First release: reads models.json from the local host and any herdr-core machine one file per call, so a host without pi is reachable-but-empty rather than unreachable; matches herdr-core file-result records by machine as well as path so hosts cannot read each other's config; unions providers, models and overrides with newest-wins conflicts; writes the union back where it differs with a backup; copies the selected theme and its settings key; and delegates install, update and theme installation to @svendowideit/pi-agent.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.14.1",
      description:
        "Fixes the cross-host calls: runModel now receives the herdr-core and pi-agent modelType, and the instance name is resolved at run time (newest instance of the type unless a global argument pins one) instead of assuming a fixed name. Adds the regression tests for that resolver.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.14.2",
      description:
        "sync now proves the configuration it writes: after the files are in place it calls @svendowideit/pi-agent's verifyProviders, records providersPassed, providersFailed and one row per provider with pi's own message, and logs a pass or fail line each. A configured provider is not a working one, so the report no longer implies success from files alone. The check runs where pi runs, and a host that is not this one is verified there rather than reported as proven.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.14.3",
      description:
        "Adds a declared desired state for the parts a union must not undo: parseDesired refuses a state that is not usable (not JSON, not an object, providers not an object, placements not an array, a placement without a model or provider), applyDesired applies declared provider settings over the config and moves a model between providers so the old provider cannot keep a copy the union would resurrect, and extraModels reports a model a host carries that the union does not list. Parsing and the three decisions are tested in pi_desired_test.ts.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.14.4",
      description:
        "Records what each host talks to, not just which providers it names. endpointsOf derives one row per provider - the baseUrl pi sends requests to, the API style and how many models sit behind it - and the survey writes them into every host row as `endpoints`, so one provider name resolving to two different servers on two machines is visible instead of looking like a match. The extension version constant no longer disagrees with the model version.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
  ],
  resources: {
    host: {
      description: "One host's pi configuration as it was read.",
      schema: HostSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
    config: {
      description: "The union of every host's providers, models and overrides.",
      schema: ConfigSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
    plan: {
      description: "What would change on each host, and nothing else.",
      schema: PlanSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
    sync: {
      description: "What was written, what was already identical, what failed.",
      schema: SyncSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
    install: {
      description: "The result of installing, upgrading and theming pi here.",
      schema: InstallSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
    configure: {
      description: "What a configure run changed on this host.",
      schema: ConfigureSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
  },
  methods: {
    survey: {
      description:
        "Read models.json, the theme and the auth provider names from the local " +
        "host and from every requested herdr-core machine, then report the union.",
      arguments: HostArgsSchema,
      execute: (args: z.infer<typeof HostArgsSchema>, ctx: MethodContext) =>
        survey(args, ctx),
    },
    plan: {
      description:
        "Report which providers and models each host is missing against the " +
        "union. Read-only: nothing is written to any host.",
      arguments: PlanArgsSchema,
      execute: (args: z.infer<typeof PlanArgsSchema>, ctx: MethodContext) =>
        plan(args, ctx),
    },
    sync: {
      description:
        "Write the union of providers, models and overrides to every host that " +
        "differs, with a backup, and copy the selected theme and its settings key.",
      arguments: SyncArgsSchema,
      execute: (args: z.infer<typeof SyncArgsSchema>, ctx: MethodContext) =>
        sync(args, ctx),
    },
    install: {
      description:
        "Install or upgrade pi on this host through @svendowideit/pi-agent, then " +
        "install and select the bundled theme.",
      arguments: InstallArgsSchema,
      execute: (args: z.infer<typeof InstallArgsSchema>, ctx: MethodContext) =>
        install(args, ctx),
    },
    configure: {
      description:
        "Enforce declared provider settings and model placement in this host's " +
        "models.json, with a backup, so the union cannot undo the decision.",
      arguments: ConfigureArgsSchema,
      execute: (
        args: z.infer<typeof ConfigureArgsSchema>,
        ctx: MethodContext,
      ) => configure(args, ctx),
    },
  },
};
