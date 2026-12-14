/**
 * `@svendowideit/pi-agent` — install, update and theme the pi coding agent.
 * No configuration: pi installs itself where pi installs itself.
 * @module
 */
import { z } from "npm:zod@4";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { homedir, tmpdir } from "node:os";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";

const PI = "pi";
const AGENT_DIR = join(homedir(), ".pi", "agent");
const SETTINGS = join(AGENT_DIR, "settings.json");
const THEMES = join(AGENT_DIR, "themes");
const INSTALLER = "https://pi.dev/install.sh";
const DEFAULT_THEME = "borland-modern-blue";
const THEME_FILE = join(THEMES, DEFAULT_THEME + ".json");

async function readJson(path: string): Promise<Record<string, unknown> | null> {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return null;
  }
}

/** Run one program, never through a shell, and return its exact output. */
async function run(
  bin: string,
  args: string[],
  env?: Record<string, string>,
): Promise<{ code: number; stdout: string; stderr: string }> {
  const decoder = new TextDecoder();
  try {
    // swamp-quality-ignore deno-command
    const out = await new Deno.Command(bin, {
      args,
      env,
      stdout: "piped",
      stderr: "piped",
    }).output();
    return {
      code: out.code,
      stdout: decoder.decode(out.stdout).trim(),
      stderr: decoder.decode(out.stderr).trim(),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { code: 127, stdout: "", stderr: message };
  }
}

/** Where pi puts itself, then everything else on PATH. */
export function piSearchDirs(env: { PATH?: string }): string[] {
  return [
    ...new Set([
      join(AGENT_DIR, "bin"),
      join(homedir(), ".local", "bin"),
      join(AGENT_DIR, "install", "bin"),
      ...sanitizedPath(env.PATH ?? "").split(":"),
    ].filter((dir) => dir !== "")),
  ];
}

/** Where pi keeps its own runtime, which its launcher prefers over PATH. */
export function piRuntimeDir(
  env: { XDG_DATA_HOME?: string; HOME?: string } = {
    XDG_DATA_HOME: Deno.env.get("XDG_DATA_HOME"),
    HOME: Deno.env.get("HOME"),
  },
): string {
  const data = env.XDG_DATA_HOME && env.XDG_DATA_HOME !== ""
    ? env.XDG_DATA_HOME
    : join(env.HOME ?? homedir(), ".local", "share");
  return join(data, "pi-node", "current");
}

/**
 * Point pi's own runtime at a node we verified, so pi keeps working when the
 * shell default node changes underneath it. Returns the directory it uses.
 */
export async function ensurePiRuntime(
  nodeDir: string,
  runtime = piRuntimeDir(),
): Promise<string> {
  const target = dirname(nodeDir);
  if (existsSync(join(runtime, "bin", "node"))) return runtime;
  await mkdir(dirname(runtime), { recursive: true });
  try {
    await Deno.remove(runtime);
  } catch {
    // nothing there yet
  }
  await Deno.symlink(target, runtime);
  return runtime;
}
/**
 * The environment a person's own shell has, not the one swamp happens to run
 * with.
 *
 * Taking only PATH from the login shell was not enough: a credential exported
 * in the shell's rc file is absent from the process that runs swamp, so a real
 * call made from here reported "No API key found" on a machine where the person
 * uses that provider every day. The shell is asked for its whole environment
 * and that is what pi is given. The values are passed to the child and never
 * logged or recorded.
 */
export async function interactiveEnv(): Promise<Record<string, string>> {
  const shell = Deno.env.get("SHELL") ?? "/bin/sh";
  for (
    const argv of [[shell, "-lic", "env -0"], ["/bin/sh", "-lc", "env -0"]]
  ) {
    try {
      // swamp-quality-ignore deno-command
      const out = await new Deno.Command(argv[0], {
        args: argv.slice(1),
        stdout: "piped",
        stderr: "null",
      }).output();
      if (out.code !== 0) continue;
      const parsed: Record<string, string> = {};
      for (const entry of new TextDecoder().decode(out.stdout).split("\0")) {
        const eq = entry.indexOf("=");
        if (eq <= 0) continue;
        parsed[entry.slice(0, eq)] = entry.slice(eq + 1);
      }
      if (Object.keys(parsed).length > 0) return parsed;
    } catch {
      // try the next shell
    }
  }
  return Deno.env.toObject();
}

export async function piEnv(
  env: { SHELL?: string; PATH?: string; HOME?: string } = {
    SHELL: Deno.env.get("SHELL"),
    PATH: Deno.env.get("PATH"),
    HOME: Deno.env.get("HOME"),
  },
): Promise<Record<string, string>> {
  const shellEnv = await interactiveEnv();
  const userPath = await interactivePath({
    SHELL: env.SHELL ?? shellEnv.SHELL,
    PATH: shellEnv.PATH ?? env.PATH,
    HOME: env.HOME ?? shellEnv.HOME,
  });
  return { ...shellEnv, PATH: sanitizedPath(userPath) };
}

/** One provider's verdict from a real request. */
const ProviderResultSchema = z.object({
  provider: z.string(),
  model: z.string(),
  ok: z.boolean(),
  ms: z.number(),
  timedOut: z.boolean().default(false),
  answer: z.string().default(""),
  error: z.string().default(""),
});

const ProvidersOutputSchema = z.object({
  action: z.string(),
  checkedAt: z.string(),
  passed: z.number(),
  failed: z.number(),
  results: z.array(ProviderResultSchema),
});

const VerifyArgs = z.object({
  providers: z.array(z.string()).default([]).describe(
    "Only these providers; empty means every provider in models.json.",
  ),
  models: z.record(z.string(), z.string()).default({}).describe(
    "Provider to model id to call instead of that provider's first model, so " +
      "a verdict can name the model the person actually uses.",
  ),
  timeoutMs: z.number().int().positive().default(60_000).describe(
    "Milliseconds before one provider's call is killed and marked timed out. " +
      "Measured here: a healthy local call answered in 4s and ollama-cloud in " +
      "38s, while a host that is down takes the whole deadline - 180s each " +
      "turned a three-provider fleet check into six minutes. Raise it for a " +
      "model that has to load first.",
  ),
});

/**
 * Run a command with its own deadline, killing it if it overstays.
 *
 * A provider with no credential does not exit: it prints its reason and waits,
 * so a test without a kill would hang the whole run. Measured, not assumed.
 */
async function runTimed(
  bin: string,
  args: string[],
  env: Record<string, string> | undefined,
  timeoutMs: number,
): Promise<
  { code: number; stdout: string; stderr: string; timedOut: boolean }
> {
  const decoder = new TextDecoder();
  let timedOut = false;
  // swamp-quality-ignore deno-command
  const child = new Deno.Command(bin, {
    args,
    env,
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  // Read while it runs, so a process that never exits still yields whatever it
  // printed. Waiting only for exit lost the reason it was waiting.
  const outChunks: Uint8Array[] = [];
  const errChunks: Uint8Array[] = [];
  const drain = async (
    stream: ReadableStream<Uint8Array>,
    sink: Uint8Array[],
  ) => {
    const reader = stream.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) sink.push(value);
      }
    } catch {
      // stream closed under us when the child was killed
    }
  };
  const draining = Promise.all([
    drain(child.stdout, outChunks),
    drain(child.stderr, errChunks),
  ]);
  // pi prints its answer and then stays alive; measured in a terminal: "ok"
  // appeared in 4s and only ctrl-c ended the process. So the answer arriving is
  // completion, and waiting for exit turns a working provider into a timeout.
  let answered = false;
  const settle = async () => {
    while (!answered && !timedOut) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      const text = outChunks.map((chunk) => decoder.decode(chunk)).join("")
        .trim();
      if (text !== "") {
        answered = true;
        await new Promise((resolve) => setTimeout(resolve, 500));
        try {
          child.kill("SIGKILL");
        } catch {
          // already gone
        }
        return;
      }
    }
  };
  void settle();
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      child.kill("SIGKILL");
    } catch {
      // already gone
    }
  }, timeoutMs);
  try {
    const status = await child.status;
    await draining;
    const join = (chunks: Uint8Array[]) =>
      chunks.map((chunk) => decoder.decode(chunk)).join("").trim();
    return {
      code: status.code,
      stdout: join(outChunks),
      stderr: join(errChunks),
      timedOut,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { code: 127, stdout: "", stderr: message, timedOut };
  } finally {
    clearTimeout(timer);
  }
}

/** The providers in models.json, each with the first model to call. */
export function providersIn(
  models: Record<string, unknown>,
): Array<{ provider: string; model: string }> {
  const out: Array<{ provider: string; model: string }> = [];
  const providers = (models.providers ?? {}) as Record<
    string,
    Record<string, unknown>
  >;
  for (const [provider, config] of Object.entries(providers)) {
    const list = Array.isArray(config?.models)
      ? config.models as Array<Record<string, unknown>>
      : [];
    const first = list.find((model) => typeof model?.id === "string");
    if (first) out.push({ provider, model: String(first.id) });
  }
  return out;
}

/**
 * Call every configured provider once and report what came back.
 *
 * The only honest test of a provider is a request through pi itself: a set
 * environment variable, an apiKey reference or a line in auth.json proves
 * nothing about whether the credential works. The call runs in pi's own
 * environment (piEnv inherits this process and the login shell's PATH), which
 * is why a run from a stripped environment reports a missing key that the
 * person's own shell does not have.
 */
async function verifyProviders(
  args: z.infer<typeof VerifyArgs>,
): Promise<Record<string, unknown>> {
  const raw = await Deno.readTextFile(join(AGENT_DIR, "models.json"));
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  const targets = providersIn(parsed).filter((entry) =>
    args.providers.length === 0 || args.providers.includes(entry.provider)
  );
  const env = await piEnv();
  const bin = await piBinary();
  const results: Array<z.infer<typeof ProviderResultSchema>> = [];
  for (const target of targets) {
    const model = args.models[target.provider] ?? target.model;
    const started = Date.now();
    const call = await runTimed(
      bin,
      [
        "-p",
        "--no-session",
        "--no-tools",
        // Startup network (catalog refresh, update checks) can hang under a
        // proxy; the provider call itself is all this method needs.
        "--offline",
        // A working directory with project files makes pi ask to trust them;
        // with no stdin that prompt waits forever.
        "--no-approve",
        "--provider",
        target.provider,
        "--model",
        `${target.provider}/${model}`,
        "Reply with the single word ok",
      ],
      env,
      args.timeoutMs,
    );
    const ok = call.stdout.trim() !== "";
    const elapsed = Date.now() - started;
    results.push({
      provider: target.provider,
      model,
      ok,
      ms: elapsed,
      timedOut: call.timedOut,
      answer: ok ? call.stdout.slice(0, 200) : "",
      error: ok
        ? ""
        : call.timedOut
        ? `no answer within ${args.timeoutMs}ms, so the call was killed; raise timeoutMs if the model loads slowly`
        : (call.stderr || `exit ${call.code}`).slice(0, 500),
    });
  }
  return {
    action: "verified",
    checkedAt: new Date().toISOString(),
    passed: results.filter((row) => row.ok).length,
    failed: results.filter((row) => !row.ok).length,
    results,
  };
}

/** The pi executable, wherever it landed, and the version it reports. */
export async function resolvePi(
  dirs: string[],
  env?: Record<string, string>,
): Promise<{ bin: string; version: string } | null> {
  for (const dir of dirs) {
    const candidate = join(dir, "pi");
    if (!existsSync(candidate)) continue;
    const result = await run(candidate, ["--version"], env);
    if (result.code !== 0) continue;
    return {
      bin: candidate,
      version: (result.stdout.split("\n")[0] ?? "").trim(),
    };
  }
  return null;
}

/** Run pi, finding it first: PATH alone misses ~/.local/bin over ssh or exec. */
async function piBinary(): Promise<string> {
  const found = await resolvePi(
    piSearchDirs({ PATH: Deno.env.get("PATH") }),
    await piEnv(),
  );
  return found?.bin ?? PI;
}

async function piVersion(): Promise<string> {
  const r = await run(await piBinary(), ["--version"], await piEnv());
  return r.code === 0 ? (r.stdout.split("\n")[0] ?? "").trim() : "";
}

/** The part of swamp's method context this extension uses. */
export interface PiContext {
  writeResource(
    key: string,
    name: string,
    data: Record<string, unknown>,
  ): Promise<unknown>;
}

/** What is installed, as data another behaviour can read. */
export async function piRecord(
  action: string,
): Promise<Record<string, unknown>> {
  const info = await interactivePathInfo({
    SHELL: Deno.env.get("SHELL"),
    PATH: Deno.env.get("PATH"),
    HOME: Deno.env.get("HOME"),
  });
  const userPath = info.path;
  const found = await resolvePi(
    piSearchDirs({ PATH: userPath }),
    await piEnv(),
  );
  const link = join(homedir(), ".local", "bin", "pi");
  let linkTarget = "";
  try {
    linkTarget = Deno.readLinkSync(link);
  } catch {
    linkTarget = existsSync(link) ? "(a real file, not a link)" : "";
  }
  return {
    action,
    piBinary: found?.bin ?? "",
    piVersion: found?.version ?? "",
    piManaged: found ? found.bin.startsWith(AGENT_DIR) : false,
    piLink: link,
    piLinkTarget: linkTarget,
    piOnPath: piOnPathValue(info),
    piPath: info.path,
    piPathSource: info.source,
    agentDir: AGENT_DIR,
    themeFile: THEME_FILE,
    themeInstalled: existsSync(THEME_FILE),
    selectedTheme: String((await readJson(SETTINGS))?.theme ?? ""),
    piRuntime: piRuntimeDir(),
    piRuntimeNode: existsSync(join(piRuntimeDir(), "bin", "node")),
    updatedAt: new Date().toISOString(),
  };
}

/** Run the work, then record what is on disk as the run's data. */
async function record(
  ctx: PiContext,
  action: string,
  work: () => Promise<void>,
): Promise<{ dataHandles: unknown[] }> {
  await work();
  return {
    dataHandles: [
      await ctx.writeResource("pi", "status", await piRecord(action)),
    ],
  };
}

/** Node major, minor and patch, or null when the text is not a version. */
export function nodeVersionParts(version: string): number[] | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

/** pi's installer requires Node 22.19.0 or newer. */
export function nodeVersionOk(version: string): boolean {
  const parts = nodeVersionParts(version);
  if (!parts) return false;
  if (parts[0] !== 22) return parts[0] > 22;
  if (parts[1] !== 19) return parts[1] > 19;
  return parts[2] >= 0;
}

/** A PATH without the entries whose binaries cannot run on this host. */
export function sanitizedPath(path: string): string {
  return path
    .split(":")
    .filter((entry) => entry !== "" && !entry.split("/").includes("snap"))
    .join(":");
}

/** Directories to look for a node, best first. */
export function nodeSearchDirs(
  env: { PATH?: string; HOME?: string; NVM_DIR?: string },
  nvmVersions: string[] = [],
): string[] {
  const nvmDir = env.NVM_DIR ?? join(env.HOME ?? "", ".nvm");
  const newestFirst = nvmVersions.slice().sort((a, b) => {
    const pa = nodeVersionParts(a) ?? [0, 0, 0];
    const pb = nodeVersionParts(b) ?? [0, 0, 0];
    return pb[0] - pa[0] || pb[1] - pa[1] || pb[2] - pa[2];
  });
  const dirs = [
    ...sanitizedPath(env.PATH ?? "").split(":"),
    ...newestFirst.map((version) =>
      join(nvmDir, "versions", "node", version, "bin")
    ),
    "/usr/local/bin",
    "/usr/bin",
    "/opt/homebrew/bin",
  ].filter((dir) => dir !== "");
  return [...new Set(dirs)];
}

/** The node builds nvm has, highest first. Never installs anything. */
export async function nvmNodes(nvmDir: string): Promise<string[]> {
  try {
    return await readdir(join(nvmDir, "versions", "node"));
  } catch {
    return [];
  }
}

/** The first usable node in {dirs}: one that runs and is new enough. */
export async function resolveNode(
  dirs: string[],
): Promise<{ dir: string; version: string } | null> {
  for (const dir of dirs) {
    const candidate = join(dir, "node");
    if (!existsSync(candidate)) continue;
    const result = await run(candidate, ["--version"]);
    if (result.code !== 0) continue;
    const version = (result.stdout.split("\n")[0] ?? "").trim();
    if (nodeVersionOk(version)) return { dir, version };
  }
  return null;
}

/** Where a PATH came from, so a report can never pretend to know. */
export interface PathInfo {
  path: string;
  source: "shell" | "fallback";
}

/** The PATH a person actually has, and whether we really got it. */
export async function interactivePathInfo(
  env: { SHELL?: string; PATH?: string; HOME?: string },
  runner: (
    bin: string,
    args: string[],
  ) => Promise<{ code: number; stdout: string; stderr: string }> = run,
): Promise<PathInfo> {
  const shell = env.SHELL && env.SHELL !== "" ? env.SHELL : "/bin/bash";
  const fallback = env.PATH ?? "";
  try {
    const result = await runner(shell, ["-lic", 'printf %s "$PATH"']);
    if (result.code !== 0) return { path: fallback, source: "fallback" };
    const lines = result.stdout.trim().split("\n").filter((line) =>
      line !== ""
    );
    const candidate = lines[lines.length - 1] ?? "";
    return candidate.includes("/")
      ? { path: candidate, source: "shell" }
      : { path: fallback, source: "fallback" };
  } catch {
    return { path: fallback, source: "fallback" };
  }
}

/** Expand a PATH entry the way a shell would, including a literal ~. */
export function expandPathEntry(entry: string, home: string): string {
  if (entry === "~") return home;
  if (entry.startsWith("~/")) return join(home, entry.slice(2));
  return entry;
}

/**
 * Whether a person can type `pi`: does any directory on their shell PATH hold
 * one? The managed binary lives in ~/.pi/agent/bin, which is not on PATH; the
 * link in ~/.local/bin is. Asking about the binary's own directory answers a
 * question nobody asked.
 */
export function piOnPathValue(
  info: PathInfo,
  home = homedir(),
): "true" | "false" | "unknown" {
  if (info.source !== "shell") return "unknown";
  for (const entry of info.path.split(":")) {
    if (entry === "") continue;
    if (existsSync(join(expandPathEntry(entry, home), "pi"))) return "true";
  }
  return "false";
}

/** The PATH a person actually has: ask their login shell, never assume. */
export async function interactivePath(
  env: { SHELL?: string; PATH?: string; HOME?: string },
  runner: (
    bin: string,
    args: string[],
  ) => Promise<{ code: number; stdout: string; stderr: string }> = run,
): Promise<string> {
  return (await interactivePathInfo(env, runner)).path;
}

/** The PATH the installer runs with: the chosen node first, then the shell's. */
export function installerPath(nodeDir: string, userPath: string): string {
  const parts = [nodeDir, ...sanitizedPath(userPath).split(":")].filter((
    entry,
  ) => entry !== "");
  return [...new Set(parts)].join(":");
}

async function writeThemeSetting(
  settingsPath: string,
  theme: string,
): Promise<void> {
  const settings = (await readJson(settingsPath)) ?? {};
  await mkdir(dirname(settingsPath), { recursive: true });
  await writeFile(
    settingsPath,
    JSON.stringify({ ...settings, theme }, null, 2) + "\n",
    "utf8",
  );
}

const EmptyArgs = z.object({}).strict();
const InstallArgs = z.object({
  force: z.boolean().default(false).describe(
    "Reinstall even when pi already reports a version.",
  ),
}).strict();
const ThemeArgs = z.object({
  force: z.boolean().default(false).describe(
    "Select this theme even when another is already chosen.",
  ),
}).strict();
const SelectArgs = z.object({
  theme: z.string().describe("Theme id already present in the agent's themes."),
}).strict();

/** What every pi-agent method records about the install. */
const PiOutputSchema = z.object({
  action: z.string(),
  piBinary: z.string(),
  piVersion: z.string(),
  piManaged: z.boolean(),
  piLink: z.string(),
  piLinkTarget: z.string(),
  piOnPath: z.enum(["true", "false", "unknown"]),
  piPath: z.string(),
  piPathSource: z.string(),
  agentDir: z.string(),
  themeFile: z.string(),
  themeInstalled: z.boolean(),
  selectedTheme: z.string(),
  piRuntime: z.string(),
  piRuntimeNode: z.boolean(),
  updatedAt: z.string(),
});

/** What is here and what would change. Read-only. */
async function plan(): Promise<void> {
  const version = await piVersion();
  const selected = String((await readJson(SETTINGS))?.theme ?? "");
  console.log("pi-agent plan");
  console.log(
    "  pi: " +
      (version || "not installed (would run " + INSTALLER + ")"),
  );
  console.log(
    "  agent dir " + AGENT_DIR +
      (existsSync(AGENT_DIR) ? " (exists)" : " (would be created)"),
  );
  console.log(
    "  theme " + DEFAULT_THEME +
      (existsSync(THEME_FILE) ? " (present)" : " (would be written)"),
  );
  console.log(
    "  selected: " +
      (selected || "none (would select " + DEFAULT_THEME + ")"),
  );
}

/** Install pi with pi's own installer, then verify what pi reports. */
async function install(args: z.infer<typeof InstallArgs>): Promise<void> {
  const before = await piVersion();
  if (before && !args.force) {
    console.log("pi already reports " + before + "; nothing to do");
    return;
  }
  const nvmDir = join(homedir(), ".nvm");
  const dirs = nodeSearchDirs(
    { PATH: Deno.env.get("PATH"), HOME: homedir() },
    await nvmNodes(nvmDir),
  );
  const node = await resolveNode(dirs);
  if (!node) {
    throw new Error(
      "pi needs Node.js 22.19.0 or newer and none was found; looked in " +
        dirs.join(", ") +
        ". Install Node yourself: this extension never installs Node or nvm.",
    );
  }
  console.log("using node " + node.version + " from " + node.dir);
  const response = await fetch(INSTALLER);
  if (!response.ok) {
    throw new Error(
      "could not fetch " + INSTALLER + ": HTTP " + response.status,
    );
  }
  const script = await response.text();
  if (script.length < 200 || !script.includes("pi")) {
    throw new Error(
      "the download does not look like pi's installer; refusing to run it",
    );
  }
  console.log(
    "installer sha256 " + createHash("sha256").update(script).digest("hex"),
  );
  const path = join(tmpdir(), "pi-agent-install-" + Date.now() + ".sh");
  await writeFile(path, script, "utf8");
  console.log("running pi's installer from " + path);
  const userPath = await interactivePath({
    SHELL: Deno.env.get("SHELL"),
    PATH: Deno.env.get("PATH"),
  });
  const env = {
    ...Deno.env.toObject(),
    PATH: sanitizedPath(userPath),
  };
  console.log(
    "installer PATH: your login shell's PATH, so it installs what a person gets",
  );
  let output = "";
  try {
    const r = await run("sh", [path], env);
    output = [r.stdout, r.stderr].filter((part) => part !== "").join("\n");
    if (r.stdout) console.log(r.stdout);
    if (r.stderr) console.log("installer stderr: " + r.stderr);
    if (r.code !== 0) {
      throw new Error(
        "pi installer failed (exit " + r.code + "): " + (r.stderr || r.stdout),
      );
    }
  } finally {
    await Deno.remove(path).catch(() => {});
  }
  const after = await piVersion();
  if (!after) {
    throw new Error(
      "the installer exited 0 but left no pi that runs; searched " +
        piSearchDirs({ PATH: Deno.env.get("PATH") }).join(", ") +
        (output === ""
          ? "; the installer printed nothing at all"
          : "; the installer said: " + output.slice(-2000)),
    );
  }
  console.log("pi now reports " + after);
  const runtime = await ensurePiRuntime(node.dir);
  console.log("pi runs on its own runtime: " + runtime);
  const independent = await run(await piBinary(), ["--version"], {
    ...Deno.env.toObject(),
    PATH: "/usr/bin:/bin",
  });
  if (independent.code !== 0) {
    throw new Error(
      "pi does not run without the shell's node: " + independent.stderr,
    );
  }
  console.log(
    "pi runs without the shell's node; it reports " + independent.stdout.trim(),
  );
}

/** Update an installed pi with pi's own updater. */
async function update(): Promise<void> {
  const before = await piVersion();
  if (!before) throw new Error("pi is not installed; run install first");
  const r = await run(await piBinary(), ["update"], await piEnv());
  if (r.stdout) console.log(r.stdout);
  if (r.code !== 0) {
    throw new Error("pi update failed (exit " + r.code + "): " + r.stderr);
  }
  const after = await piVersion();
  console.log("pi " + before + " -> " + (after || before));
}

/** Where a theme is written from and to; split out so a test can point
 * every path at a temporary directory. */
export interface ThemeDirs {
  bundled: string;
  themes: string;
  settings: string;
}

/** Write a bundled theme into an agent directory and select it. */
export async function applyTheme(
  dirs: ThemeDirs,
  theme = DEFAULT_THEME,
  force = false,
): Promise<{ wrotePath: string; selected: boolean; skippedReason: string }> {
  const body = await readFile(join(dirs.bundled, theme + ".json"), "utf8");
  const wrotePath = join(dirs.themes, theme + ".json");
  await mkdir(dirs.themes, { recursive: true });
  await writeFile(wrotePath, body, "utf8");
  const selected = String((await readJson(dirs.settings))?.theme ?? "");
  if (selected === theme) {
    return { wrotePath, selected: false, skippedReason: "already selected" };
  }
  if (selected && !force) {
    return {
      wrotePath,
      selected: false,
      skippedReason: selected + " is already selected; left alone",
    };
  }
  await writeThemeSetting(dirs.settings, theme);
  return { wrotePath, selected: true, skippedReason: "" };
}

/** Where the bundled theme can be: from source, or from a pulled extension. */
export function themeCandidates(here: string, theme: string): string[] {
  const dirs: string[] = [];
  let dir = here;
  for (let step = 0; step < 8; step += 1) {
    dirs.push(dir);
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  const file = theme + ".json";
  const out: string[] = [];
  for (const dir of dirs) {
    out.push(join(dir, "themes", file));
    out.push(join(dir, "files", "themes", file));
    out.push(
      join(
        dir,
        "pulled-extensions",
        "@svendowideit",
        "pi-agent",
        "files",
        "themes",
        file,
      ),
    );
  }
  return out;
}

/** The bundled theme file, found from source or from a swamp bundle. */
export function bundledThemePath(
  theme = DEFAULT_THEME,
  here = dirname(fileURLToPath(import.meta.url)),
): string {
  const candidates = themeCandidates(here, theme);
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    return candidate;
  }
  throw new Error(
    "the bundled theme " + theme + " is not on disk; looked for " +
      candidates.join(", "),
  );
}

/** Write the bundled theme, selecting it only when none is chosen yet. */
async function installTheme(args: z.infer<typeof ThemeArgs>): Promise<void> {
  const bundled = dirname(bundledThemePath());
  const result = await applyTheme(
    { bundled, themes: THEMES, settings: SETTINGS },
    DEFAULT_THEME,
    args.force,
  );
  console.log("wrote " + result.wrotePath);
  console.log(
    result.selected
      ? "selected theme " + DEFAULT_THEME
      : "settings untouched: " + result.skippedReason,
  );
}

/** Select a theme that is already on disk. */
async function setTheme(args: z.infer<typeof SelectArgs>): Promise<void> {
  const file = join(THEMES, args.theme + ".json");
  if (!existsSync(file)) {
    throw new Error("no theme file at " + file + "; run installTheme first");
  }
  await writeThemeSetting(SETTINGS, args.theme);
  console.log("selected theme " + args.theme);
}

/** Read-only report of pi, its agent directory and its theme. */
async function status(): Promise<void> {
  const version = await piVersion();
  const selected = String((await readJson(SETTINGS))?.theme ?? "");
  const piFound = await resolvePi(piSearchDirs({ PATH: Deno.env.get("PATH") }));
  const link = join(homedir(), ".local", "bin", "pi");
  let linkTarget = "";
  try {
    linkTarget = Deno.readLinkSync(link);
  } catch {
    linkTarget = existsSync(link) ? "(a real file, not a link)" : "";
  }
  const onPath = (await resolvePi(
    sanitizedPath(Deno.env.get("PATH") ?? "").split(":"),
  )) !== null;
  const rows: Array<[string, string]> = [
    ["piVersion", version],
    ["piBinary", piFound?.bin ?? ""],
    ["piManaged", String(piFound ? piFound.bin.startsWith(AGENT_DIR) : false)],
    ["piLink", link],
    ["piLinkTarget", linkTarget],
    ["piOnPath", String(onPath)],
    ["agentDir", AGENT_DIR],
    ["agentDirExists", String(existsSync(AGENT_DIR))],
    ["themeFile", THEME_FILE],
    ["themeInstalled", String(existsSync(THEME_FILE))],
    ["selectedTheme", selected],
  ];
  for (const [key, value] of rows) console.log("  " + key + ": " + value);
}

/** The pi installer, updater and theme manager. */
export const model = {
  type: "@svendowideit/pi-agent",
  version: "2026.12.14.2",
  upgrades: [
    {
      toVersion: "2026.12.13.1",
      description: "First release.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.13.2",
      description:
        "Removes the four global arguments (piBin, agentDir, installerUrl, " +
        "theme) that had no user purpose and broke every method: swamp " +
        "merges globals into each method's arguments, so the strict schemas " +
        "rejected the call. They are constants now — pi installs itself " +
        "where it installs itself. install deletes its temporary installer " +
        "file, and setTheme takes the theme to select.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.13.3",
      description:
        "Resolves a Node for the installer instead of letting it install one: " +
        "PATH first, then nvm's builds newest first, then the usual prefixes, " +
        "accepting only 22.19.0 or newer and only a node that actually runs. " +
        "The installer runs with that node first on PATH and /snap/bin removed, " +
        "so its own node check passes and its install-node branch cannot fire. " +
        "With no usable node it refuses and names every directory searched.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.13.4",
      description: "Finds the pi it installed: ~/.local/bin/pi and " +
        "~/.pi/agent/install/bin/pi are searched before PATH, so install no " +
        "longer succeeds and then fails its own version check on a host whose " +
        "PATH lacks ~/.local/bin. Adds the @svendowideit/pi-agent-install " +
        "workflow, which runs the nvm extension first so a machine with no " +
        "usable Node gets nvm and a Node that satisfies pi's 22.19.0 floor; " +
        "pi-agent itself still never installs Node or nvm.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.13.5",
      description:
        "An installer that exits 0 having installed nothing is no longer " +
        "silent: stdout and stderr are always logged, and a missing pi after " +
        "a zero exit fails with the directories searched and the tail of what " +
        "the installer actually said. .4 resolved Node and found pi correctly " +
        'but could not distinguish "installed" from "did nothing".',
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.13.6",
      description:
        "Finds pi where its installer actually puts it. pi installs to " +
        "~/.pi/agent/bin/pi; this extension searched ~/.local/bin and " +
        "~/.pi/agent/install/bin but never that directory, so a successful " +
        "install was reported as 'no pi that runs'. <agent>/bin is searched " +
        "first now, the older managed layout is still searched, and a test " +
        "asserts that order.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.13.7",
      description:
        "Installs the way a person does. The installer now runs with the " +
        "login shell's PATH (asked with $SHELL -lic), with the resolved node " +
        "first and only unusable snap entries removed, instead of the PATH of " +
        "whatever process swamp runs in. That PATH difference is why pi was " +
        "installed without a ~/.local/bin/pi link here but with one on a " +
        "machine where the installer was run by hand. status also reports the " +
        "binary it found, whether it is the managed install, where the " +
        "~/.local/bin/pi link points, and whether pi resolves on PATH.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.13.9",
      description:
        "Two fixes found by running it on a real host. Verifies pi in an " +
        "environment that can run it: <agent>/bin/pi is a shell launcher that " +
        "execs a node-shebang binary, so checking it with the PATH of whatever " +
        "process swamp runs in fails and looked exactly like 'no pi installed' " +
        "- resolvePi, piVersion and update now use the resolved node first on " +
        "PATH. And finds the bundled theme from a bundle: it lived at " +
        "'themes/' beside the module, which is inside .swamp/bundles/<hash>/ " +
        "when running bundled, so installTheme never found it. The theme is now " +
        "resolved from the pulled-extension layout too, and a test reproduces " +
        "that layout instead of only a temp directory.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.13.10",
      description:
        "Every method now records a 'pi' resource (action, piBinary, " +
        "piVersion, piManaged, piLink, piLinkTarget, piOnPath, agentDir, " +
        "themeFile, themeInstalled, selectedTheme, updatedAt). A method with " +
        "no data output cannot be decoded by a remote client - the run " +
        "succeeded and the client reported 'Cannot read properties of " +
        "undefined (reading dataHandles)' - so pi could be installed, " +
        "linked and themed with every step looking like a failure.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.13.11",
      description:
        "Stops pre-empting node, because doing so broke the install it was " +
        "meant to protect. With a modern node forced first on PATH the vendor " +
        "installer concluded node was fine and skipped installing its own " +
        "runtime, so pi then ran on whatever node the person's shell found - " +
        "on one host an old node without node:module enableCompileCache, and " +
        "`pi` died on import while every check here said it worked. The " +
        "installer now runs with the login shell's PATH and nothing injected, " +
        "so it installs the runtime a person actually gets, and verification " +
        "runs in that same environment.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.13.12",
      description:
        "Answers two things the reports got wrong. piOnPath was computed from " +
        "the PATH of whatever process swamp runs in, so it said false on a " +
        "host where the person's shell does have ~/.local/bin; discovery and " +
        "the PATH field now use the interactive shell's PATH. And pi is no " +
        "longer at the mercy of the shell's default node: the shell default " +
        "is ephemeral (nvm can move it under pi), so install pins pi's own " +
        "runtime slot - $XDG_DATA_HOME/pi-node/current, which pi's launcher " +
        "prefers - at the node it verified, then proves pi still runs with " +
        "PATH=/usr/bin:/bin before reporting success.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.13.13",
      description:
        "Stops reporting a PATH it never asked for. The run now records " +
        "piPath and piPathSource, and piOnPath is true, false or unknown - " +
        "unknown when the login shell could not be asked and the value is " +
        "therefore the serve process's PATH, not the person's. A previous " +
        "version answered false in exactly that case, on a host whose shell " +
        "does have the directory.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.13.14",
      description:
        "Answers the question that was actually asked. piOnPath compared the " +
        "managed binary's own directory (~/.pi/agent/bin) against the PATH, " +
        "which is never on it, so a person who can type `pi` was told they " +
        "could not - confirmed on a host whose shell PATH contains " +
        "~/.local/bin, where pi's link lives. It now asks whether any " +
        "directory on the shell PATH holds a pi, and expands a literal ~ " +
        "entry the way a shell would.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.14.1",
      description:
        "Adds verifyProviders: one real request per provider in models.json, run with the shell's whole environment (a credential exported in the shell is invisible to the swamp process, so taking only PATH reported a working provider as No API key found), with its own kill deadline, timedOut distinguished from a refusal, and a per-provider model override. Completion is the answer arriving, not the process exiting: measured in a terminal, pi prints its answer and then stays alive, so waiting for exit turned a working provider into a timeout.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.14.2",
      description:
        "Refines verifyProviders with the behaviour measured against pi 1.10.0: the call is run with the shell's whole environment rather than only its PATH (a credential exported in the shell is invisible to the swamp process, which reported a working provider as No API key found), completion is the answer arriving rather than the process exiting (pi prints its answer and then stays alive), the kill deadline distinguishes timedOut from a refusal, and a models map names the model under test instead of a provider's first entry.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
  ],
  resources: {
    pi: {
      description:
        "The pi install and its theme: the binary that was found, whether it " +
        "is the managed install, where the ~/.local/bin/pi link points, " +
        "whether pi resolves on PATH, and the selected theme.",
      schema: PiOutputSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
    providers: {
      description:
        "One real request per configured provider: which answered, which did " +
        "not, and the message pi gave for each failure.",
      schema: ProvidersOutputSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
  },
  methods: {
    plan: {
      description:
        "Report what install and installTheme would do, touching nothing.",
      arguments: EmptyArgs,
      execute: (_args: unknown, ctx: PiContext) =>
        record(ctx, "planned", () => plan()),
    },
    install: {
      description:
        "Install pi with pi's own installer and verify the version it reports.",
      arguments: InstallArgs,
      execute: (args: z.infer<typeof InstallArgs>, ctx: PiContext) =>
        record(ctx, "installed", () => install(args)),
    },
    update: {
      description: "Update an installed pi with pi's own updater.",
      arguments: EmptyArgs,
      execute: (_args: unknown, ctx: PiContext) =>
        record(ctx, "updated", () => update()),
    },
    installTheme: {
      description:
        "Write the bundled theme and select it if no theme is chosen yet.",
      arguments: ThemeArgs,
      execute: (args: z.infer<typeof ThemeArgs>, ctx: PiContext) =>
        record(ctx, "theme", () => installTheme(args)),
    },
    setTheme: {
      description: "Select a theme that is already installed.",
      arguments: SelectArgs,
      execute: (args: z.infer<typeof SelectArgs>, ctx: PiContext) =>
        record(ctx, "theme-selected", () => setTheme(args)),
    },
    status: {
      description: "Read-only report of pi, its agent directory and its theme.",
      arguments: EmptyArgs,
      execute: (_args: unknown, ctx: PiContext) =>
        record(ctx, "reported", () => status()),
    },
    verifyProviders: {
      description:
        "Call every configured provider once through pi and report which " +
        "answered. A set credential variable proves nothing; only the request does.",
      arguments: VerifyArgs,
      execute: async (args: z.infer<typeof VerifyArgs>, ctx: PiContext) => ({
        dataHandles: [
          await ctx.writeResource(
            "providers",
            "current",
            await verifyProviders(args),
          ),
        ],
      }),
    },
  },
};
