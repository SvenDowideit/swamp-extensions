/**
 * `@svendowideit/nvm` — install nvm, then keep a declared set of Node.js
 * versions installed and current, on Linux, macOS and Windows.
 *
 * One model, two managers behind it: the original POSIX nvm (a git checkout of
 * nvm-sh/nvm sourced as a shell function) and the rewritten NVM for Windows v2
 * (a signed Inno Setup installer plus `nvm.exe`). Which one runs is decided
 * from the host, overridable with the `os` global argument. Both expose the
 * same methods, so a workflow is written once.
 *
 * Specs are resolved here, against https://nodejs.org/dist/index.json, and a
 * concrete version is then handed to nvm. That is deliberate: it makes
 * `lts`/`22` mean the same thing on both platforms, lets a run report the
 * LTS codename and release date, and means an upgrade is a version comparison
 * rather than a guess about what an alias resolves to today.
 *
 * Methods:
 *   - `status`      what is installed, what is default, what is available
 *   - `install`     install or upgrade nvm / NVM for Windows itself
 *   - `resolve`     resolve specs (`lts`, `22`, `22.5`, `v22.5.1`) to versions
 *   - `sync`        install/update every requested version, optionally set the
 *                   default and prune what is not wanted
 *   - `use`         make one version the default (`nvm use` on Windows)
 *   - `uninstall`   remove Node.js versions
 *   - `shell`       write the shell integration block (POSIX) and report it
 *
 * @module
 */

// meta-factory-ignore config-lifecycle: there is no partial setup state to
// persist. Every configurable value is either a global argument (platform,
// directories, repos, cache) or a workflow input (specs, defaultSpec, prune)
// that the workflow itself carries, and the desired version set is declared per
// run rather than stored on the model — a `setup` method would only duplicate
// `sync`.

import { z } from "npm:zod@4";
import {
  applyShellBlock,
  compareVersions,
  DEFAULT_INDEX_URL,
  DEFAULT_NVM_REPO,
  DEFAULT_WINDOWS_REPO,
  defaultAliasFile,
  defaultAliasTarget,
  defaultNvmDir,
  defaultProfileFiles,
  detectOs,
  distinctVersions,
  type Env,
  expandHome,
  gitCloneArgs,
  isExactVersion,
  isPosix,
  joinPath,
  majorOf,
  needsUpgrade,
  type NodeRelease,
  nodeVersionsDir,
  normaliseVersion,
  nvmExePath,
  nvmShPath,
  parseReleaseIndex,
  parseRemoteTags,
  parseWindowsEnvJson,
  parseWindowsListOutput,
  posixNvmScript,
  pruneCandidates,
  type ResolvedSpec,
  resolveSpec,
  resolveSpecs,
  SHELL_BLOCK_BEGIN,
  shellBlock,
  sortVersionsDesc,
  summariseResolutions,
  type SupportedOs,
  versionsFromDirNames,
  windowsInstallerArgs,
  windowsInstallerAsset,
  withV,
} from "./nvm_shared.ts";

// ---------------------------------------------------------------------------
// Global arguments
// ---------------------------------------------------------------------------

const GlobalArgsSchema = z.object({
  name: z.string().default("").describe(
    "Model instance name (supplied by swamp).",
  ),
  os: z.string().default("").describe(
    "Override the detected platform: linux, darwin or windows. Empty detects " +
      "the host, which is what you normally want.",
  ),
  nvmDir: z.string().default("").describe(
    "Directory nvm lives in. Empty uses the platform default: $NVM_DIR or " +
      "~/.nvm on Linux/macOS, %LOCALAPPDATA%\\Author Software\\nvm on Windows.",
  ),
  shellPath: z.string().default("bash").describe(
    "POSIX shell used to source nvm.sh and run nvm commands. nvm is a shell " +
      "function, so it needs a bash (or zsh) process; this is ignored on Windows.",
  ),
  writeShellConfig: z.boolean().default(true).describe(
    "Maintain this extension's marked block in the shell rc file(s), so a new " +
      "shell finds nvm on PATH. Idempotent: the block is replaced, never " +
      "duplicated. Ignored on Windows, where the installer sets the variables.",
  ),
  profileFiles: z.array(z.string()).default([]).describe(
    "Shell rc files to maintain. Empty picks ~/.zshrc for zsh, ~/.bashrc " +
      "otherwise, from $SHELL.",
  ),
  nvmRepo: z.string().default(DEFAULT_NVM_REPO).describe(
    "Git repository the POSIX nvm is cloned from.",
  ),
  nvmVersion: z.string().default("").describe(
    "nvm version to install on Linux/macOS (e.g. 0.42.0). Empty uses the " +
      "newest tag in nvmRepo, resolved with git ls-remote.",
  ),
  windowsRepo: z.string().default(DEFAULT_WINDOWS_REPO).describe(
    "GitHub repository (owner/name) that publishes the NVM for Windows v2 " +
      "community installer.",
  ),
  windowsVersion: z.string().default("").describe(
    "NVM for Windows version to install (e.g. 2.0.1). Empty uses the newest " +
      "release in windowsRepo.",
  ),
  officialNode: z.enum(["adopt", "drop"]).default("adopt").describe(
    "What the Windows installer does with an official (non-nvm) Node.js " +
      "install it finds: adopt copies that version and its global modules " +
      "into nvm storage, drop uninstalls it without copying.",
  ),
  allowDegradedAcls: z.boolean().default(true).describe(
    "Pass /ALLOWDEGRADEDACLS=1 so a silent Windows install finishes when the " +
      "Node storage ACLs cannot be hardened (repair later with nvm doctor).",
  ),
  indexUrl: z.string().default(DEFAULT_INDEX_URL).describe(
    "Node.js release index used to resolve specs and report LTS codenames.",
  ),
  indexTtlMinutes: z.number().int().nonnegative().default(60).describe(
    "Reuse a cached copy of the release index for this many minutes " +
      "(0 always refetches).",
  ),
  cacheDir: z.string().default("~/.swamp/nvm").describe(
    "Directory for the cached release index and the downloaded Windows " +
      "installer.",
  ),
  githubToken: z.string().meta({ sensitive: true }).default("").describe(
    "GitHub token used to resolve and download the Windows installer. Empty " +
      "falls back to GITHUB_TOKEN / GH_TOKEN; anonymously the releases API is " +
      "rate limited to 60 requests an hour.",
  ),
});

type GlobalArgs = z.infer<typeof GlobalArgsSchema>;

// ---------------------------------------------------------------------------
// Method argument schemas
// ---------------------------------------------------------------------------

const StatusArgsSchema = z.object({
  refreshRemote: z.boolean().default(false).describe(
    "Also report what is available: the newest nvm release and the newest " +
      "Node.js LTS, resolved from the (cached) release index.",
  ),
});

const ResolveArgsSchema = z.object({
  specs: z.array(z.string()).default([]).describe(
    "Node.js versions to resolve: lts, lts/iron, latest, 22, 22.5, v22.5.1.",
  ),
  refresh: z.boolean().default(false).describe(
    "Ignore the cached release index and refetch it.",
  ),
});

const InstallArgsSchema = z.object({
  version: z.string().default("").describe(
    "nvm / NVM for Windows version to install. Empty uses the newest release.",
  ),
  force: z.boolean().default(false).describe(
    "Reinstall even when the wanted version is already present.",
  ),
  writeShellConfig: z.boolean().optional().describe(
    "Override the global writeShellConfig for this call.",
  ),
});

const SyncArgsSchema = z.object({
  specs: z.array(z.string()).default([]).describe(
    "Node.js versions to install and keep current: lts, lts/iron, latest, " +
      "22, 22.5, v22.5.1. Each is resolved to a concrete release first, so " +
      '"lts" installs the newest LTS today and the newest LTS next month.',
  ),
  setDefault: z.string().default("").describe(
    "Spec to make the default version after syncing (e.g. lts). Empty leaves " +
      "the current default alone; a default that is not in specs is kept only " +
      "when it is installed.",
  ),
  prune: z.boolean().default(false).describe(
    "Uninstall installed Node.js versions that the specs do not cover. The " +
      "default version is never pruned. Off by default: removing versions is " +
      "destructive.",
  ),
  force: z.boolean().default(false).describe(
    "Reinstall versions that are already present.",
  ),
  refresh: z.boolean().default(false).describe(
    "Ignore the cached release index and refetch it.",
  ),
  dryRun: z.boolean().default(false).describe(
    "Resolve and report what would be installed, upgraded or pruned without " +
      "running nvm.",
  ),
});

const UseArgsSchema = z.object({
  spec: z.string().default("lts").describe(
    "Spec to make the default version: lts, 22, v22.5.1. On Windows this runs " +
      "`nvm use`, which also switches the active symlink; on Linux/macOS it " +
      "sets the `default` alias, because activation is per shell.",
  ),
});

const UninstallArgsSchema = z.object({
  versions: z.array(z.string()).default([]).describe(
    "Node.js versions to remove, e.g. [18.20.8, 20.19.1]. nvm uninstall cannot " +
      "remove a version that is in use, so the default is skipped unless " +
      "force is set.",
  ),
  force: z.boolean().default(false).describe(
    "Also remove the version that is currently the default.",
  ),
});

const ShellArgsSchema = z.object({
  apply: z.boolean().default(true).describe(
    "Write the block into the rc file(s). false only reports it, which is " +
      "useful when another tool owns those files.",
  ),
  files: z.array(z.string()).default([]).describe(
    "Override the rc files to maintain for this call.",
  ),
});

type StatusArgs = z.infer<typeof StatusArgsSchema>;
type ResolveArgs = z.infer<typeof ResolveArgsSchema>;
type InstallArgs = z.infer<typeof InstallArgsSchema>;
type SyncArgs = z.infer<typeof SyncArgsSchema>;
type UseArgs = z.infer<typeof UseArgsSchema>;
type UninstallArgs = z.infer<typeof UninstallArgsSchema>;
type ShellArgs = z.infer<typeof ShellArgsSchema>;

// ---------------------------------------------------------------------------
// Method context
// ---------------------------------------------------------------------------

interface MethodContext {
  globalArgs: GlobalArgs;
  definition?: { id: string; name: string; version: string };
  signal?: AbortSignal;
  logger?: {
    info: (msg: string, props?: Record<string, unknown>) => void;
    warn: (msg: string, props?: Record<string, unknown>) => void;
  };
  writeResource: (
    specName: string,
    name: string,
    data: Record<string, unknown>,
  ) => Promise<{ name: string }>;
}

/** The host, as this model sees it. */
interface Host {
  os: SupportedOs;
  arch: string;
  env: Env;
  nvmDir: string;
  /** True when `os` came from the override rather than the real host. */
  overridden: boolean;
  /** Whether commands can actually run here (false when os was overridden). */
  native: boolean;
}

/** Resolve the platform once per method call. */
function resolveHost(g: GlobalArgs): Host {
  const env = Deno.env.toObject();
  const override = g.os.trim();
  const realOs = detectOs(Deno.build.os);
  const chosen = override ? detectOs(override) : realOs;
  if (!chosen) {
    throw new Error(
      "Unsupported platform: " + (override || Deno.build.os) +
        ". This extension supports linux, darwin and windows. Set the os " +
        "global argument to one of those to inspect a plan for another machine.",
    );
  }
  const explicitDir = expandHome(g.nvmDir, env);
  return {
    os: chosen,
    arch: Deno.build.arch,
    env,
    nvmDir: explicitDir || defaultNvmDir(chosen, env),
    overridden: override !== "" &&
      override.toLowerCase() !== Deno.build.os.toLowerCase(),
    native: chosen === realOs,
  };
}

// ---------------------------------------------------------------------------
// Process and filesystem helpers
// ---------------------------------------------------------------------------

interface ProcessResult {
  code: number;
  stdout: string;
  stderr: string;
}

interface RunOptions {
  cwd?: string;
  env?: Record<string, string>;
  signal?: AbortSignal;
  /** Fail the method instead of returning a non-zero result. */
  throwOnError?: boolean;
}

/** Run a subprocess and capture both streams. */
async function run(
  bin: string,
  args: string[],
  options: RunOptions = {},
): Promise<ProcessResult> {
  let result: Deno.CommandOutput;
  try {
    // swamp-quality-ignore deno-command: installing nvm and Node.js means running git, bash and nvm itself. Arguments are built by this extension's own helpers from validated versions, never taken raw from the caller.
    const command = new Deno.Command(bin, {
      args,
      cwd: options.cwd,
      env: options.env,
      stdin: "null",
      stdout: "piped",
      stderr: "piped",
    });
    // Newer Deno honours a signal here; older Deno ignores the extra argument,
    // and a mocked command simply returns its canned result.
    result = await (command.output as OutputWithSignal)({
      signal: options.signal,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error("Failed to start " + bin + ": " + message);
  }
  const output = {
    code: result.code,
    stdout: decodeStream(result.stdout),
    stderr: decodeStream(result.stderr),
  };
  if (options.throwOnError && output.code !== 0) {
    throw new Error(
      bin + " " + args.join(" ") + " exited " + output.code + ": " +
        (output.stderr.trim() || output.stdout.trim() || "no output"),
    );
  }
  return output;
}

/** Decode a command's output bytes (or a mocked string) as text. */
function decodeStream(value: Uint8Array | string): string {
  return typeof value === "string" ? value : new TextDecoder().decode(value);
}

/** `Deno.Command#output` with the cancellation signal newer Deno accepts. */
type OutputWithSignal = (
  options?: { signal?: AbortSignal },
) => Promise<Deno.CommandOutput>;

/** Whether a path exists. */
async function pathExists(path: string): Promise<boolean> {
  try {
    await Deno.stat(path);
    return true;
  } catch {
    return false;
  }
}

/** Read a file as text, or '' when it is absent or unreadable. */
async function readTextSafe(path: string): Promise<string> {
  try {
    return await Deno.readTextFile(path);
  } catch {
    return "";
  }
}

/** Write a text file, creating its directory. */
async function writeTextFile(path: string, text: string): Promise<void> {
  const dir = dirnameOf(path);
  if (dir) await Deno.mkdir(dir, { recursive: true });
  await Deno.writeTextFile(path, text);
}

/** The directory part of a path, in either separator style. */
function dirnameOf(path: string): string {
  const index = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return index > 0 ? path.slice(0, index) : "";
}

/** List a directory's entry names, or [] when it does not exist. */
async function readDirNames(path: string): Promise<string[]> {
  try {
    const names: string[] = [];
    for await (const entry of Deno.readDir(path)) names.push(entry.name);
    return names;
  } catch {
    return [];
  }
}

/** The SHA-256 of a byte array, lowercase hex. */
async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", copy.buffer);
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

// ---------------------------------------------------------------------------
// Release index and GitHub helpers
// ---------------------------------------------------------------------------

/** The release index, cached on disk so a status check costs no network. */
interface IndexResult {
  releases: NodeRelease[];
  fetchedAt: string;
  cached: boolean;
  path: string;
}

/** Fetch (or reuse) the Node.js release index. */
async function fetchIndex(
  g: GlobalArgs,
  host: Host,
  refresh: boolean,
  signal?: AbortSignal,
): Promise<IndexResult> {
  const dir = expandHome(g.cacheDir, host.env);
  const path = joinPath(host.os, dir, "node-index.json");
  const raw = await readTextSafe(path);
  if (raw && !refresh && g.indexTtlMinutes > 0) {
    try {
      const stored = JSON.parse(raw) as {
        fetchedAt?: string;
        releases?: unknown;
      };
      const fetchedAt = typeof stored.fetchedAt === "string"
        ? stored.fetchedAt
        : "";
      const ageMinutes = fetchedAt
        ? (Date.now() - Date.parse(fetchedAt)) / 60000
        : Number.POSITIVE_INFINITY;
      if (ageMinutes >= 0 && ageMinutes < g.indexTtlMinutes) {
        const releases = parseReleaseIndex(stored.releases);
        if (releases.length > 0) {
          return { releases, fetchedAt, cached: true, path };
        }
      }
    } catch {
      // A corrupt cache is not an error: it is refetched below.
    }
  }
  const response = await fetch(g.indexUrl, { signal });
  if (!response.ok) {
    throw new Error(
      "Could not read the Node.js release index (" + g.indexUrl + "): HTTP " +
        response.status,
    );
  }
  const releases = parseReleaseIndex(await response.json());
  if (releases.length === 0) {
    throw new Error(
      "The Node.js release index at " + g.indexUrl + " returned no releases.",
    );
  }
  const fetchedAt = new Date().toISOString();
  await writeTextFile(path, JSON.stringify({ fetchedAt, releases }, null, 2));
  return { releases, fetchedAt, cached: false, path };
}

/** The GitHub token to use, from the global argument or the environment. */
function githubToken(g: GlobalArgs, host: Host): string {
  const explicit = g.githubToken.trim();
  if (explicit) return explicit;
  return (host.env.GITHUB_TOKEN ?? host.env.GH_TOKEN ?? "").trim();
}

/** Fetch a GitHub API URL as JSON, with the token when one is available. */
async function githubJson(
  url: string,
  g: GlobalArgs,
  host: Host,
  signal?: AbortSignal,
): Promise<unknown> {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "swamp-nvm/1.0",
  };
  const token = githubToken(g, host);
  if (token) headers.Authorization = "Bearer " + token;
  const response = await fetch(url, { headers, signal });
  if (!response.ok) {
    const hint = response.status === 403 || response.status === 429
      ? " (GitHub API rate limit: set the githubToken global argument, " +
        "export GITHUB_TOKEN, or run `gh auth login`)"
      : "";
    throw new Error(
      "GitHub API " + url + " returned HTTP " + response.status + hint,
    );
  }
  return await response.json();
}

/** The newest nvm (POSIX) tag, without spending a GitHub API request. */
async function latestNvmVersion(
  g: GlobalArgs,
  _host: Host,
  signal?: AbortSignal,
): Promise<string> {
  const pinned = normaliseVersion(g.nvmVersion);
  if (pinned) return pinned;
  const result = await run(
    "git",
    ["ls-remote", "--tags", "--refs", g.nvmRepo],
    { signal, throwOnError: true },
  );
  const tags = parseRemoteTags(result.stdout);
  if (tags.length === 0) {
    throw new Error("No nvm release tags found in " + g.nvmRepo);
  }
  return tags[0];
}

/** The newest NVM for Windows (v2) release version. */
async function latestWindowsVersion(
  g: GlobalArgs,
  host: Host,
  signal?: AbortSignal,
): Promise<string> {
  const pinned = normaliseVersion(g.windowsVersion);
  if (pinned) return pinned;
  const json = await githubJson(
    "https://api.github.com/repos/" + g.windowsRepo + "/releases/latest",
    g,
    host,
    signal,
  ) as { tag_name?: unknown };
  const tag = typeof json.tag_name === "string" ? json.tag_name : "";
  const version = normaliseVersion(tag);
  if (!isExactVersion(version)) {
    throw new Error(
      "Could not read a release version from " + g.windowsRepo +
        ' (got "' + tag + '").',
    );
  }
  return version;
}

/** Download a file once, returning its path and SHA-256. */
async function downloadFile(
  url: string,
  dest: string,
  g: GlobalArgs,
  host: Host,
  signal?: AbortSignal,
  force = false,
): Promise<{ path: string; sha256: string; bytes: number; reused: boolean }> {
  if (!force && await pathExists(dest)) {
    const existing = await Deno.readFile(dest);
    if (existing.byteLength > 0) {
      return {
        path: dest,
        sha256: await sha256Hex(existing),
        bytes: existing.byteLength,
        reused: true,
      };
    }
  }
  const headers: Record<string, string> = { "User-Agent": "swamp-nvm/1.0" };
  const token = githubToken(g, host);
  if (token) headers.Authorization = "Bearer " + token;
  const response = await fetch(url, { headers, signal, redirect: "follow" });
  if (!response.ok) {
    throw new Error(
      "Download failed: " + url + " returned HTTP " + response.status,
    );
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength === 0) {
    throw new Error("Download failed: " + url + " returned no bytes.");
  }
  const dir = dirnameOf(dest);
  if (dir) await Deno.mkdir(dir, { recursive: true });
  await Deno.writeFile(dest, bytes);
  return {
    path: dest,
    sha256: await sha256Hex(bytes),
    bytes: bytes.byteLength,
    reused: false,
  };
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

/** What the manager (nvm or NVM for Windows) looks like on this host. */
interface NvmInfo {
  installed: boolean;
  version: string;
  manager: string;
  dir: string;
  executable: string;
  shellWired: boolean;
  mode: string;
}

/** What Node.js versions exist and which one is the default. */
interface NodeInfo {
  installed: string[];
  default: string;
  defaultSpec: string;
  active: string;
}

/** What is available upstream, resolved on request. */
interface RemoteInfo {
  nvmLatest: string;
  nodeLatest: string;
  nodeLatestLts: string;
  nodeLatestLtsName: string;
  indexFetchedAt: string;
  indexCached: boolean;
}

/** The `state` resource: one snapshot of this host. */
interface StateRecord {
  checkedAt: string;
  os: string;
  arch: string;
  platform: string;
  overridden: boolean;
  nvm: NvmInfo;
  node: NodeInfo;
  remote: RemoteInfo;
  notes: string[];
}

/** The shell rc files this run maintains. */
function profileFilesFor(g: GlobalArgs, host: Host): string[] {
  if (!isPosix(host.os)) return [];
  const explicit = g.profileFiles
    .map((p) => expandHome(p, host.env))
    .filter((p) => p !== "");
  if (explicit.length > 0) return explicit;
  return defaultProfileFiles(host.os, host.env);
}

/** Whether any rc file already carries this extension's marked block. */
async function shellWired(g: GlobalArgs, host: Host): Promise<boolean> {
  for (const file of profileFilesFor(g, host)) {
    const text = await readTextSafe(file);
    if (text.includes(SHELL_BLOCK_BEGIN)) return true;
  }
  return false;
}

/** Read the nvm version from the checkout itself (package.json, else git tag). */
async function posixNvmVersion(
  host: Host,
  signal?: AbortSignal,
): Promise<string> {
  const manifest = joinPath(host.os, host.nvmDir, "package.json");
  const raw = await readTextSafe(manifest);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as { version?: unknown };
      const version = typeof parsed.version === "string"
        ? normaliseVersion(parsed.version)
        : "";
      if (isExactVersion(version)) return version;
    } catch {
      // fall through to the git tag
    }
  }
  try {
    const result = await run(
      "git",
      ["-C", host.nvmDir, "describe", "--tags", "--abbrev=0"],
      { signal },
    );
    if (result.code === 0) return normaliseVersion(result.stdout);
  } catch {
    // git is not required for a status read
  }
  return "";
}

/**
 * Turn a default-alias target into a concrete installed version where possible.
 * `lts/*` and other aliases can only be resolved against the release index, so
 * without one the spec is reported and the version stays empty.
 */
function resolveDefaultVersion(
  target: string,
  installed: string[],
  releases: NodeRelease[],
): { version: string; note: string } {
  const spec = target.trim();
  if (!spec) return { version: "", note: "" };
  const shape = spec.replace(/^v/, "");
  const isInstalled = (version: string) =>
    installed.some((i) => compareVersions(i, version) === 0);
  // nvm resolves a numeric alias against the versions it already has, so `22`
  // means the newest installed 22.x — not the newest 22.x upstream.
  if (/^\d+(\.\d+)?$/.test(shape)) {
    const parts = shape.split(".");
    const major = parseInt(parts[0], 10);
    const minor = parts.length > 1 ? parseInt(parts[1], 10) : -1;
    const matches = installed.filter((version) => {
      if (majorOf(version) !== major) return false;
      if (minor < 0) return true;
      return parseInt(version.split(".")[1] ?? "", 10) === minor;
    });
    if (matches.length > 0) return { version: matches[0], note: "" };
    return {
      version: "",
      note: 'default alias "' + spec + '" matches no installed version.',
    };
  }
  if (isExactVersion(shape)) {
    if (isInstalled(shape)) {
      return { version: normaliseVersion(shape), note: "" };
    }
    return {
      version: "",
      note: 'default alias "' + spec + '" is not installed.',
    };
  }
  // Keyword aliases (lts, lts/<name>, node, latest) resolve upstream. Report
  // the version nvm would pick today, and say when it is not installed yet.
  const resolved = releases.length > 0 ? resolveSpec(spec, releases) : null;
  if (!resolved) return { version: "", note: "" };
  if (isInstalled(resolved.version)) {
    return { version: resolved.version, note: "" };
  }
  return {
    version: resolved.version,
    note: 'default alias "' + spec + '" resolves to v' + resolved.version +
      ", which is not installed; run sync to install it.",
  };
}

/** Gather the POSIX half of the state. */
async function posixState(
  g: GlobalArgs,
  host: Host,
  releases: NodeRelease[],
  signal?: AbortSignal,
): Promise<{ nvm: NvmInfo; node: NodeInfo; notes: string[] }> {
  const sh = nvmShPath(host.os, host.nvmDir);
  const installed = await pathExists(sh);
  const notes: string[] = [];
  let version = "";
  if (installed) {
    version = await posixNvmVersion(host, signal);
  } else {
    notes.push("nvm is not installed at " + host.nvmDir + " (run `install`).");
  }
  const versions = versionsFromDirNames(
    await readDirNames(nodeVersionsDir(host.os, host.nvmDir)),
  );
  const defaultSpec = defaultAliasTarget(
    await readTextSafe(defaultAliasFile(host.os, host.nvmDir)),
  );
  const resolvedDefault = resolveDefaultVersion(
    defaultSpec,
    versions,
    releases,
  );
  const defaultVersion = resolvedDefault.version;
  if (resolvedDefault.note) notes.push(resolvedDefault.note);
  if (installed && !defaultSpec) {
    notes.push(
      "No default alias is set. Set one with `use` so a new shell finds a " +
        "Node.js version.",
    );
  }
  return {
    nvm: {
      installed,
      version,
      manager: installed ? "git" : "",
      dir: host.nvmDir,
      executable: sh,
      shellWired: await shellWired(g, host),
      mode: "",
    },
    node: {
      installed: versions,
      default: defaultVersion,
      defaultSpec,
      active: "",
    },
    notes,
  };
}

/** Gather the Windows half of the state. */
async function windowsState(
  _g: GlobalArgs,
  host: Host,
  signal?: AbortSignal,
): Promise<{ nvm: NvmInfo; node: NodeInfo; notes: string[] }> {
  const exe = nvmExePath(host.os, host.nvmDir);
  const installed = await pathExists(exe);
  const notes: string[] = [];
  let root = host.nvmDir;
  let version = "";
  let active = "";
  let defaultVersion = "";
  let defaultSpec = "";
  let mode = "";
  const versions = new Set<string>();
  if (installed && host.native) {
    const envResult = await run(exe, ["env", "--json"], { signal });
    if (envResult.code === 0) {
      try {
        const parsed = parseWindowsEnvJson(JSON.parse(envResult.stdout));
        if (parsed.installRoot) root = parsed.installRoot;
        version = parsed.nvmVersion;
        active = parsed.activeVersion;
        mode = parsed.mode;
      } catch {
        notes.push(
          "`nvm env --json` did not return JSON; using the filesystem.",
        );
      }
    }
    const listResult = await run(exe, ["list"], { signal });
    if (listResult.code === 0) {
      const parsed = parseWindowsListOutput(listResult.stdout);
      for (const v of parsed.installed) versions.add(v);
      if (!active && parsed.activeVersion) active = parsed.activeVersion;
      if (parsed.defaultVersion) defaultVersion = parsed.defaultVersion;
    }
    const defaultResult = await run(exe, ["default"], { signal });
    if (defaultResult.code === 0) {
      const match = defaultResult.stdout.match(/v?(\d+\.\d+\.\d+)/);
      if (match) defaultVersion = defaultVersion || match[1];
    }
  } else if (!installed) {
    notes.push(
      "NVM for Windows is not installed at " + host.nvmDir +
        " (run `install`).",
    );
  }
  for (const dir of [root, host.nvmDir]) {
    for (const v of versionsFromDirNames(await readDirNames(dir))) {
      versions.add(v);
    }
  }
  const installedVersions = sortVersionsDesc([...versions]);
  if (!defaultVersion) defaultVersion = active;
  if (defaultVersion) defaultSpec = "v" + defaultVersion;
  return {
    nvm: {
      installed,
      version,
      manager: installed ? "installer" : "",
      dir: root,
      executable: exe,
      shellWired: installed,
      mode,
    },
    node: {
      installed: installedVersions,
      default: defaultVersion,
      defaultSpec,
      active,
    },
    notes,
  };
}

/** Gather the whole state snapshot, optionally including what is available. */
async function gatherState(
  g: GlobalArgs,
  host: Host,
  options: {
    refreshRemote: boolean;
    releases: NodeRelease[];
    signal?: AbortSignal;
  },
): Promise<StateRecord> {
  const index = options.refreshRemote
    ? await fetchIndex(g, host, false, options.signal)
    : null;
  const releases = index ? index.releases : options.releases;
  const local = isPosix(host.os)
    ? await posixState(g, host, releases, options.signal)
    : await windowsState(g, host, options.signal);
  const remote: RemoteInfo = {
    nvmLatest: "",
    nodeLatest: "",
    nodeLatestLts: "",
    nodeLatestLtsName: "",
    indexFetchedAt: "",
    indexCached: false,
  };
  if (index) {
    remote.indexFetchedAt = index.fetchedAt;
    remote.indexCached = index.cached;
    const lts = index.releases.find((r) => r.lts !== false);
    if (lts) {
      remote.nodeLatestLts = lts.version;
      remote.nodeLatestLtsName = lts.lts === false ? "" : lts.lts;
    }
    const newest = index.releases[0];
    if (newest) remote.nodeLatest = newest.version;
    try {
      remote.nvmLatest = isPosix(host.os)
        ? await latestNvmVersion(g, host, options.signal)
        : await latestWindowsVersion(g, host, options.signal);
    } catch (err) {
      local.notes.push(
        "Could not resolve the newest nvm release: " +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }
  return {
    checkedAt: new Date().toISOString(),
    os: host.os,
    arch: host.arch,
    platform: host.os + "-" + host.arch,
    overridden: !host.native,
    nvm: local.nvm,
    node: local.node,
    remote,
    notes: local.notes,
  };
}

// ---------------------------------------------------------------------------
// Installing nvm itself
// ---------------------------------------------------------------------------

/** What installing or upgrading the manager did. */
interface InstallOutcome {
  manager: string;
  action: string;
  versionBefore: string;
  versionAfter: string;
  dir: string;
  executable: string;
  installerPath: string;
  installerSha256: string;
  commands: string[];
  log: string[];
}

/** Find nvm.exe under the program root, tolerating a nested layout. */
async function findNvmExe(host: Host): Promise<string> {
  const expected = nvmExePath(host.os, host.nvmDir);
  if (await pathExists(expected)) return expected;
  for (const name of await readDirNames(host.nvmDir)) {
    if (name.toLowerCase() !== "nvm.exe") continue;
    const candidate = joinPath(host.os, host.nvmDir, name);
    if (await pathExists(candidate)) return candidate;
  }
  return expected;
}

/** Install or upgrade the POSIX nvm checkout. */
async function installPosixNvm(
  g: GlobalArgs,
  host: Host,
  version: string,
  force: boolean,
  signal?: AbortSignal,
): Promise<InstallOutcome> {
  const sh = nvmShPath(host.os, host.nvmDir);
  const present = await pathExists(sh);
  const before = present ? await posixNvmVersion(host, signal) : "";
  const commands: string[] = [];
  const log: string[] = [];
  let action = "unchanged";
  const target = normaliseVersion(version);
  if (!present) {
    const names = await readDirNames(host.nvmDir);
    if (names.length > 0) {
      throw new Error(
        host.nvmDir +
          " exists but is not an nvm checkout (no nvm.sh). Move it " +
          "aside, or set the nvmDir global argument to another path.",
      );
    }
    const parent = dirnameOf(host.nvmDir);
    if (parent) await Deno.mkdir(parent, { recursive: true });
    const argv = gitCloneArgs(g.nvmRepo, host.nvmDir, target);
    commands.push("git " + argv.join(" "));
    const result = await run("git", argv, { signal });
    log.push("git clone exited " + result.code);
    if (result.code !== 0) {
      throw new Error(
        "git clone of nvm failed: " +
          (result.stderr.trim() || result.stdout.trim() || "no output"),
      );
    }
    action = "installed";
  } else if (force || (target && compareVersions(before, target) !== 0)) {
    const tag = withV(target);
    const refspec = "refs/tags/" + tag + ":refs/tags/" + tag;
    const fetchArgv = [
      "-C",
      host.nvmDir,
      "fetch",
      "--depth",
      "1",
      "--force",
      "origin",
      refspec,
    ];
    const checkoutArgv = [
      "-C",
      host.nvmDir,
      "checkout",
      "--force",
      "--quiet",
      tag,
    ];
    commands.push("git " + fetchArgv.join(" "));
    commands.push("git " + checkoutArgv.join(" "));
    const fetched = await run("git", fetchArgv, { signal });
    if (fetched.code !== 0) {
      throw new Error(
        "Could not fetch nvm " + tag + ": " +
          (fetched.stderr.trim() || fetched.stdout.trim() || "no output"),
      );
    }
    const checkedOut = await run("git", checkoutArgv, { signal });
    if (checkedOut.code !== 0) {
      throw new Error(
        "Could not check out nvm " + tag + ": " +
          (checkedOut.stderr.trim() || checkedOut.stdout.trim() || "no output"),
      );
    }
    action = before ? "upgraded" : "installed";
    log.push("nvm moved from " + (before || "unknown") + " to " + target);
  }
  const after = await posixNvmVersion(host, signal);
  return {
    manager: "git",
    action,
    versionBefore: before,
    versionAfter: after || target,
    dir: host.nvmDir,
    executable: sh,
    installerPath: "",
    installerSha256: "",
    commands,
    log,
  };
}

/** Install or upgrade NVM for Windows with its silent Inno Setup installer. */
async function installWindowsNvm(
  g: GlobalArgs,
  host: Host,
  version: string,
  force: boolean,
  signal?: AbortSignal,
): Promise<InstallOutcome> {
  const exe = await findNvmExe(host);
  const present = await pathExists(exe);
  const before = present
    ? (await windowsState(g, host, signal)).nvm.version
    : "";
  const commands: string[] = [];
  const log: string[] = [];
  const target = normaliseVersion(version);
  let action = "unchanged";
  let installerPath = "";
  let installerSha256 = "";
  if (!present || force || needsUpgrade(before, target)) {
    if (!host.native) {
      throw new Error(
        "Installing NVM for Windows has to run on Windows itself. This run has " +
          "os=" + host.os + " on a " + Deno.build.os + " host.",
      );
    }
    const asset = windowsInstallerAsset(target, host.arch);
    const url = "https://github.com/" + g.windowsRepo + "/releases/download/" +
      withV(target) + "/" + asset;
    const dest = joinPath(
      host.os,
      expandHome(g.cacheDir, host.env),
      "installers",
      asset,
    );
    const downloaded = await downloadFile(url, dest, g, host, signal, force);
    installerPath = downloaded.path;
    installerSha256 = downloaded.sha256;
    log.push(
      "Downloaded " + asset + " (" + downloaded.bytes + " bytes, sha256 " +
        downloaded.sha256 + (downloaded.reused ? ", reused" : "") + ")",
    );
    const argv = windowsInstallerArgs({
      allowDegradedAcls: g.allowDegradedAcls,
      officialNode: g.officialNode,
    });
    commands.push(downloaded.path + " " + argv.join(" "));
    const result = await run(downloaded.path, argv, { signal });
    log.push("Installer exited " + result.code);
    if (result.code !== 0) {
      throw new Error(
        "The NVM for Windows installer exited " + result.code + ": " +
          (result.stderr.trim() || result.stdout.trim() || "no output"),
      );
    }
    action = before ? "upgraded" : "installed";
  }
  const afterExe = await findNvmExe(host);
  const after = await pathExists(afterExe)
    ? (await windowsState(g, host, signal)).nvm.version
    : "";
  return {
    manager: "installer",
    action,
    versionBefore: before,
    versionAfter: after || target,
    dir: host.nvmDir,
    executable: afterExe,
    installerPath,
    installerSha256,
    commands,
    log,
  };
}

/** Install or upgrade the platform's manager, whichever it is. */
async function installManager(
  g: GlobalArgs,
  host: Host,
  version: string,
  force: boolean,
  signal?: AbortSignal,
): Promise<InstallOutcome> {
  if (isPosix(host.os)) {
    const target = normaliseVersion(version) ||
      await latestNvmVersion(g, host, signal);
    return await installPosixNvm(g, host, target, force, signal);
  }
  const target = normaliseVersion(version) ||
    await latestWindowsVersion(g, host, signal);
  return await installWindowsNvm(g, host, target, force, signal);
}

/** One rc file's outcome. */
interface ShellFileResult {
  path: string;
  action: string;
}

/** Write (or dry-run) the nvm block into the shell rc files. */
async function applyShellConfig(
  g: GlobalArgs,
  host: Host,
  files: string[],
  apply: boolean,
): Promise<{ block: string; files: ShellFileResult[] }> {
  const block = shellBlock(host.nvmDir);
  const results: ShellFileResult[] = [];
  if (!isPosix(host.os)) return { block: "", files: results };
  const targets = files.length > 0
    ? files.map((f) => expandHome(f, host.env))
    : profileFilesFor(g, host);
  for (const file of targets) {
    const existing = await readTextSafe(file);
    const outcome = applyShellBlock(existing, block);
    let action = outcome.action;
    if (apply && action !== "unchanged") {
      await writeTextFile(file, outcome.text);
    }
    if (!apply && action !== "unchanged") action = "would-" + action;
    results.push({ path: file, action });
  }
  return { block, files: results };
}

// ---------------------------------------------------------------------------
// Node.js version operations
// ---------------------------------------------------------------------------

/** The argv actually executed for one nvm operation, and what it said. */
interface NvmCall {
  command: string[];
  code: number;
  stdout: string;
  stderr: string;
}

/**
 * Run one nvm command on whichever manager this host has. Both take the same
 * subcommands for what this extension does (`install`, `uninstall`), and the
 * default differs by design: nvm sets the `default` alias, NVM for Windows
 * switches with `use`.
 */
async function runNvm(
  g: GlobalArgs,
  host: Host,
  args: string[],
  signal?: AbortSignal,
): Promise<NvmCall> {
  if (isPosix(host.os)) {
    const script = posixNvmScript(host.nvmDir, args);
    const shell = g.shellPath.trim() || "bash";
    const command = [shell, "-c", script];
    const result = await run(shell, ["-c", script], { signal });
    return { command, ...result };
  }
  const exe = await findNvmExe(host);
  const command = [exe, ...args];
  const result = await run(exe, args, { signal });
  return { command, ...result };
}

/** How many output lines a node record keeps. */
const TAIL_LINES = 12;

/** The last meaningful lines of a command's output, for a report. */
function tailOf(call: NvmCall, maxLines = TAIL_LINES): string {
  const lines = outputLines(call);
  if (lines.length === 0) return "";
  const kept = lines.slice(-maxLines);
  // Say so in the text: a record must never look like the whole output.
  if (lines.length > maxLines) {
    kept.unshift(
      "… " + (lines.length - maxLines) + " earlier line(s) omitted …",
    );
  }
  return kept.join("\n");
}

/** The non-empty output lines of a call. */
function outputLines(call: NvmCall): string[] {
  const text = (call.stdout + "\n" + call.stderr).trim();
  if (!text) return [];
  return text.split(/\r?\n/).filter((line) => line.trim() !== "");
}

/** Install one concrete Node.js version. */
async function installNodeVersion(
  g: GlobalArgs,
  host: Host,
  version: string,
  signal?: AbortSignal,
): Promise<NvmCall> {
  return await runNvm(g, host, ["install", normaliseVersion(version)], signal);
}

/** Remove one concrete Node.js version. */
async function uninstallNodeVersion(
  g: GlobalArgs,
  host: Host,
  version: string,
  signal?: AbortSignal,
): Promise<NvmCall> {
  return await runNvm(
    g,
    host,
    ["uninstall", normaliseVersion(version)],
    signal,
  );
}

/** Make one concrete Node.js version the default. */
async function setDefaultVersion(
  g: GlobalArgs,
  host: Host,
  version: string,
  signal?: AbortSignal,
): Promise<NvmCall> {
  const target = normaliseVersion(version);
  return isPosix(host.os)
    ? await runNvm(g, host, ["alias", "default", target], signal)
    : await runNvm(g, host, ["use", target], signal);
}

/**
 * Make sure the platform's manager is installed, installing or upgrading it
 * when needed. Every method that touches Node.js versions goes through this,
 * so `sync` on a fresh machine does the whole job in one call.
 */
async function ensureManager(
  g: GlobalArgs,
  host: Host,
  signal?: AbortSignal,
): Promise<InstallOutcome | null> {
  const present = isPosix(host.os)
    ? await pathExists(nvmShPath(host.os, host.nvmDir))
    : await pathExists(await findNvmExe(host));
  const wanted = isPosix(host.os)
    ? normaliseVersion(g.nvmVersion)
    : normaliseVersion(g.windowsVersion);
  if (present && !wanted) return null;
  return await installManager(g, host, wanted, false, signal);
}

// ---------------------------------------------------------------------------
// Record schemas
// ---------------------------------------------------------------------------

const NvmInfoSchema = z.object({
  installed: z.boolean(),
  version: z.string(),
  manager: z.string(),
  dir: z.string(),
  executable: z.string(),
  shellWired: z.boolean(),
  mode: z.string(),
});

const NodeInfoSchema = z.object({
  installed: z.array(z.string()),
  default: z.string(),
  defaultSpec: z.string(),
  active: z.string(),
});

const RemoteInfoSchema = z.object({
  nvmLatest: z.string(),
  nodeLatest: z.string(),
  nodeLatestLts: z.string(),
  nodeLatestLtsName: z.string(),
  indexFetchedAt: z.string(),
  indexCached: z.boolean(),
});

const StateSchema = z.object({
  checkedAt: z.string(),
  os: z.string(),
  arch: z.string(),
  platform: z.string(),
  overridden: z.boolean(),
  nvm: NvmInfoSchema,
  node: NodeInfoSchema,
  remote: RemoteInfoSchema,
  notes: z.array(z.string()),
});

const ShellFileSchema = z.object({
  path: z.string(),
  action: z.string(),
});

const InstallRecordSchema = z.object({
  startedAt: z.string(),
  finishedAt: z.string(),
  manager: z.string(),
  action: z.string(),
  versionBefore: z.string(),
  versionAfter: z.string(),
  dir: z.string(),
  executable: z.string(),
  installerPath: z.string(),
  installerSha256: z.string(),
  commands: z.array(z.string()),
  log: z.array(z.string()),
  shellFiles: z.array(ShellFileSchema),
});

const ResolvedEntrySchema = z.object({
  spec: z.string(),
  kind: z.string(),
  version: z.string(),
  lts: z.string().nullable(),
  date: z.string(),
});

const SpecErrorSchema = z.object({
  spec: z.string(),
  reason: z.string(),
});

const ResolvedRecordSchema = z.object({
  requestedAt: z.string(),
  specs: z.array(z.string()),
  resolutions: z.array(ResolvedEntrySchema),
  errors: z.array(SpecErrorSchema),
  newest: z.string(),
  newestLts: z.string(),
  newestLtsName: z.string(),
  indexFetchedAt: z.string(),
  indexCached: z.boolean(),
});

const NodeRecordSchema = z.object({
  version: z.string(),
  spec: z.string(),
  lts: z.string().nullable(),
  action: z.string(),
  dir: z.string(),
  command: z.array(z.string()),
  exitCode: z.number().int(),
  output: z
    .string()
    .describe(
      "The command's output, kept as its last 12 lines with a marker when " +
        "more was omitted.",
    ),
});

const SyncRecordSchema = z.object({
  startedAt: z.string(),
  finishedAt: z.string(),
  dryRun: z.boolean(),
  manager: z.string(),
  managerAction: z.string(),
  specs: z.array(z.string()),
  resolutions: z.array(ResolvedEntrySchema),
  installed: z.array(z.string()),
  alreadyPresent: z.array(z.string()),
  pruned: z.array(z.string()),
  failed: z.array(z.string()),
  defaultSpec: z.string(),
  defaultVersion: z.string(),
  errors: z.array(z.string()),
  log: z.array(z.string()),
});

const ShellRecordSchema = z.object({
  appliedAt: z.string(),
  os: z.string(),
  nvmDir: z.string(),
  block: z.string(),
  files: z.array(ShellFileSchema),
  notes: z.array(z.string()),
});

// ---------------------------------------------------------------------------
// Methods
// ---------------------------------------------------------------------------

/**
 * Hand a typed record to the resource writer. The writer takes a plain record;
 * the shape is enforced by the resource schema, not by this cast.
 */
function asRecord(value: object): Record<string, unknown> {
  return value as unknown as Record<string, unknown>;
}

/** Write a fresh `state` snapshot. */
async function writeState(
  g: GlobalArgs,
  host: Host,
  ctx: MethodContext,
  refreshRemote = false,
): Promise<{ handle: { name: string }; state: StateRecord }> {
  const state = await gatherState(g, host, {
    refreshRemote,
    releases: [],
    signal: ctx.signal,
  });
  const handle = await ctx.writeResource("state", "state", asRecord(state));
  return { handle, state };
}

/** `status`: what is installed, what is default, and optionally what is new. */
async function runStatus(
  args: StatusArgs,
  ctx: MethodContext,
): Promise<{ dataHandles: Array<{ name: string }> }> {
  const g = ctx.globalArgs;
  const host = resolveHost(g);
  const { handle, state } = await writeState(g, host, ctx, args.refreshRemote);
  ctx.logger?.info(
    state.nvm.installed
      ? "nvm v{version} at {dir}"
      : "nvm is not installed at {dir}",
    {
      version: state.nvm.version || "unknown",
      dir: state.nvm.dir,
    },
  );
  ctx.logger?.info("node {count} installed{names} · default {default}", {
    count: state.node.installed.length,
    names: state.node.installed.length > 0
      ? " (" + state.node.installed.map((v) => "v" + v).join(", ") + ")"
      : "",
    default: state.node.default ? "v" + state.node.default : "none",
  });
  if (state.remote.nvmLatest || state.remote.nodeLatest) {
    ctx.logger?.info("available: nvm {nvm} · node {node} (LTS {lts})", {
      nvm: state.remote.nvmLatest || "unknown",
      node: state.remote.nodeLatest || "unknown",
      lts: state.remote.nodeLatestLts
        ? state.remote.nodeLatestLts +
          (state.remote.nodeLatestLtsName
            ? " " + state.remote.nodeLatestLtsName
            : "")
        : "none",
    });
  }
  for (const note of state.notes) {
    ctx.logger?.info("note: {note}", { note });
  }
  return { dataHandles: [handle] };
}

/** `resolve`: turn specs into concrete versions without changing anything. */
async function runResolve(
  args: ResolveArgs,
  ctx: MethodContext,
): Promise<{ dataHandles: Array<{ name: string }> }> {
  const g = ctx.globalArgs;
  const host = resolveHost(g);
  const specs = args.specs.length > 0 ? args.specs : ["lts"];
  const index = await fetchIndex(g, host, args.refresh, ctx.signal);
  const resolution = resolveSpecs(specs, index.releases);
  const newest = index.releases[0];
  const newestLts = index.releases.find((r) => r.lts !== false);
  const record = {
    requestedAt: new Date().toISOString(),
    specs,
    resolutions: resolution.resolutions,
    errors: resolution.errors,
    newest: newest ? newest.version : "",
    newestLts: newestLts ? newestLts.version : "",
    newestLtsName: newestLts && newestLts.lts !== false ? newestLts.lts : "",
    indexFetchedAt: index.fetchedAt,
    indexCached: index.cached,
  };
  const handle = await ctx.writeResource(
    "resolved",
    "resolved",
    asRecord(record),
  );
  ctx.logger?.info("resolved {resolutions} (index {source})", {
    resolutions: summariseResolutions(resolution.resolutions),
    source: index.cached ? "cached" : "fetched",
  });
  for (const error of resolution.errors) {
    ctx.logger?.warn("could not resolve {spec}: {reason}", {
      spec: error.spec,
      reason: error.reason,
    });
  }
  return { dataHandles: [handle] };
}

/** `install`: install or upgrade nvm / NVM for Windows itself. */
async function runInstallNvm(
  args: InstallArgs,
  ctx: MethodContext,
): Promise<{ dataHandles: Array<{ name: string }> }> {
  const g = ctx.globalArgs;
  const host = resolveHost(g);
  const startedAt = new Date().toISOString();
  const outcome = await installManager(
    g,
    host,
    args.version,
    args.force,
    ctx.signal,
  );
  const wantsShell = isPosix(host.os) &&
    (args.writeShellConfig ?? g.writeShellConfig);
  const shell = wantsShell
    ? await applyShellConfig(g, host, [], true)
    : { block: "", files: [] as ShellFileResult[] };
  const record = {
    startedAt,
    finishedAt: new Date().toISOString(),
    ...outcome,
    shellFiles: shell.files,
  };
  const handle = await ctx.writeResource(
    "nvmInstall",
    "install",
    asRecord(record),
  );
  const { handle: stateHandle, state } = await writeState(g, host, ctx);
  ctx.logger?.info("nvm {action}: {from}v{to} ({manager})", {
    action: outcome.action,
    from: outcome.versionBefore ? "v" + outcome.versionBefore + " -> " : "",
    to: outcome.versionAfter || "unknown",
    manager: outcome.manager,
  });
  for (const entry of shell.files) {
    ctx.logger?.info("shell {action}: {path}", {
      action: entry.action,
      path: entry.path,
    });
  }
  if (isPosix(host.os) && !state.nvm.shellWired) {
    ctx.logger?.warn(
      "nvm is installed but no shell rc file carries the swamp-nvm block; " +
        "run `shell` (or create a new shell) before expecting `nvm` on PATH.",
    );
  }
  return { dataHandles: [handle, stateHandle] };
}

/** Where one installed version lives, for the report. */
function versionDir(host: Host, version: string): string {
  return isPosix(host.os)
    ? joinPath(host.os, nodeVersionsDir(host.os, host.nvmDir), "v" + version)
    : joinPath(host.os, host.nvmDir, "v" + version);
}

/** Whether a list already holds a version, ignoring a leading `v`. */
function hasVersion(list: string[], version: string): boolean {
  return list.some((v) => compareVersions(v, version) === 0);
}

/** `sync`: install and keep current every requested spec. */
async function runSync(
  args: SyncArgs,
  ctx: MethodContext,
): Promise<{ dataHandles: Array<{ name: string }> }> {
  const g = ctx.globalArgs;
  const host = resolveHost(g);
  const startedAt = new Date().toISOString();
  if (args.specs.length === 0) {
    throw new Error(
      "sync needs at least one spec (e.g. specs=[lts] or specs=[20,22]); " +
        "nothing was changed.",
    );
  }
  const index = await fetchIndex(g, host, args.refresh, ctx.signal);
  const resolution = resolveSpecs(args.specs, index.releases);
  if (resolution.errors.length > 0) {
    throw new Error(
      "Could not resolve every spec, so nothing was installed: " +
        resolution.errors.map((e) => e.spec + " (" + e.reason + ")").join(", "),
    );
  }
  const requested = distinctVersions(resolution.resolutions);
  const meta = new Map<string, ResolvedSpec>();
  for (const resolved of resolution.resolutions) {
    if (!meta.has(resolved.version)) meta.set(resolved.version, resolved);
  }
  const handles: Array<{ name: string }> = [];
  const log: string[] = [];
  const installedNow: string[] = [];
  const alreadyPresent: string[] = [];
  const pruned: string[] = [];
  const failed: string[] = [];
  const errors: string[] = [];

  let managerAction = "present";
  if (!args.dryRun) {
    const outcome = await ensureManager(g, host, ctx.signal);
    if (outcome) {
      managerAction = outcome.action;
      log.push(
        "nvm " + outcome.action + " v" + (outcome.versionAfter || "unknown") +
          " (" + outcome.manager + ")",
      );
    }
  }

  const current = await gatherState(g, host, {
    refreshRemote: false,
    releases: index.releases,
    signal: ctx.signal,
  });

  for (const version of requested) {
    const resolved = meta.get(version) as ResolvedSpec;
    const present = hasVersion(current.node.installed, version);
    let action = "already-present";
    let call: NvmCall = { command: [], code: 0, stdout: "", stderr: "" };
    if (present && !args.force) {
      alreadyPresent.push(version);
    } else if (args.dryRun) {
      action = present ? "would-reinstall" : "would-install";
    } else {
      call = await installNodeVersion(g, host, version, ctx.signal);
      if (call.code === 0) {
        action = present ? "reinstalled" : "installed";
        installedNow.push(version);
      } else {
        action = "failed";
        failed.push(version);
        errors.push(
          "installing v" + version + " failed (exit " + call.code + "): " +
            tailOf(call),
        );
      }
    }
    const record = {
      version,
      spec: resolved.spec,
      lts: resolved.lts,
      action,
      dir: versionDir(host, version),
      command: call.command,
      exitCode: call.code,
      output: tailOf(call),
    };
    handles.push(await ctx.writeResource("node", version, asRecord(record)));
    log.push(
      action + " v" + version + (resolved.lts ? " (" + resolved.lts + ")" : ""),
    );
  }

  let defaultVersion = "";
  if (args.setDefault.trim()) {
    const wanted = args.setDefault.trim();
    const resolved = resolveSpec(wanted, index.releases);
    if (!resolved) {
      errors.push('could not resolve setDefault "' + wanted + '"');
    } else if (failed.some((v) => compareVersions(v, resolved.version) === 0)) {
      errors.push(
        "not setting the default: v" + resolved.version + " failed to install",
      );
    } else if (args.dryRun) {
      defaultVersion = resolved.version;
      log.push("would set default -> v" + resolved.version);
    } else {
      const call = await setDefaultVersion(
        g,
        host,
        resolved.version,
        ctx.signal,
      );
      if (call.code === 0) {
        defaultVersion = resolved.version;
        log.push("default -> v" + resolved.version);
      } else {
        errors.push(
          "setting the default to v" + resolved.version + " failed (exit " +
            call.code + "): " + tailOf(call),
        );
      }
    }
  }

  if (args.prune) {
    const after = args.dryRun
      ? current.node.installed
      : (await gatherState(g, host, {
        refreshRemote: false,
        releases: index.releases,
        signal: ctx.signal,
      })).node.installed;
    const keepDefault = defaultVersion || current.node.default;
    const candidates = pruneCandidates(after, requested).filter((v) =>
      !(keepDefault !== "" && compareVersions(v, keepDefault) === 0)
    );
    for (const version of candidates) {
      let action = "would-prune";
      let call: NvmCall = { command: [], code: 0, stdout: "", stderr: "" };
      if (!args.dryRun) {
        call = await uninstallNodeVersion(g, host, version, ctx.signal);
        if (call.code === 0) {
          action = "pruned";
          pruned.push(version);
        } else {
          action = "failed";
          failed.push(version);
          errors.push(
            "removing v" + version + " failed (exit " + call.code + "): " +
              tailOf(call),
          );
        }
      } else {
        pruned.push(version);
      }
      log.push(action + " v" + version);
      handles.push(
        await ctx.writeResource(
          "node",
          version,
          asRecord({
            version,
            spec: "",
            lts: null,
            action,
            dir: versionDir(host, version),
            command: call.command,
            exitCode: call.code,
            output: tailOf(call),
          }),
        ),
      );
    }
  }

  const { handle: stateHandle, state } = await writeState(g, host, ctx);
  const record = {
    startedAt,
    finishedAt: new Date().toISOString(),
    dryRun: args.dryRun,
    manager: state.nvm.manager,
    managerAction,
    specs: args.specs,
    resolutions: resolution.resolutions,
    installed: installedNow,
    alreadyPresent,
    pruned,
    failed,
    defaultSpec: args.setDefault.trim(),
    defaultVersion: defaultVersion || state.node.default,
    errors,
    log,
  };
  handles.push(await ctx.writeResource("sync", "sync", asRecord(record)));
  handles.push(stateHandle);
  ctx.logger?.info("{mode}: {resolutions}", {
    mode: args.dryRun ? "plan" : "sync",
    resolutions: summariseResolutions(resolution.resolutions),
  });
  for (const line of log) ctx.logger?.info("{line}", { line });
  if (errors.length > 0) {
    throw new Error(
      "sync finished with errors (the sync record was written): " +
        errors.join("; "),
    );
  }
  return { dataHandles: handles };
}

/** `use`: make one version the default, installing it first when needed. */
async function runUse(
  args: UseArgs,
  ctx: MethodContext,
): Promise<{ dataHandles: Array<{ name: string }> }> {
  const g = ctx.globalArgs;
  const host = resolveHost(g);
  const index = await fetchIndex(g, host, false, ctx.signal);
  const resolved = resolveSpec(args.spec, index.releases);
  if (!resolved) {
    throw new Error(
      'Could not resolve "' + args.spec + '" to a Node.js release. Use lts, ' +
        "lts/<name>, a major (22), a major.minor (22.5) or an exact version.",
    );
  }
  await ensureManager(g, host, ctx.signal);
  const current = await gatherState(g, host, {
    refreshRemote: false,
    releases: index.releases,
    signal: ctx.signal,
  });
  let action = "default";
  let call: NvmCall = { command: [], code: 0, stdout: "", stderr: "" };
  if (!hasVersion(current.node.installed, resolved.version)) {
    const installCall = await installNodeVersion(
      g,
      host,
      resolved.version,
      ctx.signal,
    );
    if (installCall.code !== 0) {
      throw new Error(
        "Could not install v" + resolved.version + " before using it: " +
          tailOf(installCall),
      );
    }
    action = "installed-and-default";
  }
  call = await setDefaultVersion(g, host, resolved.version, ctx.signal);
  if (call.code !== 0) {
    throw new Error(
      "Setting v" + resolved.version + " as the default failed (exit " +
        call.code + "): " + tailOf(call),
    );
  }
  const handle = await ctx.writeResource(
    "node",
    resolved.version,
    asRecord({
      version: resolved.version,
      spec: resolved.spec,
      lts: resolved.lts,
      action,
      dir: versionDir(host, resolved.version),
      command: call.command,
      exitCode: call.code,
      output: tailOf(call),
    }),
  );
  const { handle: stateHandle } = await writeState(g, host, ctx);
  ctx.logger?.info("default -> v{version} ({spec}){hint}", {
    version: resolved.version,
    spec: resolved.spec,
    hint: isPosix(host.os)
      ? "; open a new shell (or run `nvm use default`) to activate it"
      : "",
  });
  return { dataHandles: [handle, stateHandle] };
}

/** `uninstall`: remove Node.js versions. */
async function runUninstall(
  args: UninstallArgs,
  ctx: MethodContext,
): Promise<{ dataHandles: Array<{ name: string }> }> {
  const g = ctx.globalArgs;
  const host = resolveHost(g);
  if (args.versions.length === 0) {
    throw new Error(
      "uninstall needs at least one version (e.g. versions=[18.20.8]).",
    );
  }
  const requested: string[] = [];
  for (const raw of args.versions) {
    const version = normaliseVersion(raw);
    if (!isExactVersion(version)) {
      throw new Error(
        '"' + raw + '" is not an exact version. uninstall takes versions ' +
          "(18.20.8), not specs, so a series cannot be removed by accident.",
      );
    }
    requested.push(version);
  }
  const current = await gatherState(g, host, {
    refreshRemote: false,
    releases: [],
    signal: ctx.signal,
  });
  const handles: Array<{ name: string }> = [];
  const removed: string[] = [];
  const absent: string[] = [];
  const errors: string[] = [];
  for (const version of requested) {
    let action = "absent";
    let call: NvmCall = { command: [], code: 0, stdout: "", stderr: "" };
    if (!hasVersion(current.node.installed, version)) {
      absent.push(version);
    } else if (
      current.node.default !== "" &&
      compareVersions(current.node.default, version) === 0 &&
      !args.force
    ) {
      action = "skipped-default";
      errors.push(
        "v" + version +
          " is the default version; pass force=true to remove it " +
          "(set another default first with `use`)",
      );
    } else {
      call = await uninstallNodeVersion(g, host, version, ctx.signal);
      if (call.code === 0) {
        action = "removed";
        removed.push(version);
      } else {
        action = "failed";
        errors.push(
          "removing v" + version + " failed (exit " + call.code + "): " +
            tailOf(call),
        );
      }
    }
    handles.push(
      await ctx.writeResource(
        "node",
        version,
        asRecord({
          version,
          spec: "",
          lts: null,
          action,
          dir: versionDir(host, version),
          command: call.command,
          exitCode: call.code,
          output: tailOf(call),
        }),
      ),
    );
    ctx.logger?.info("{action} v{version}", { action, version });
  }
  const { handle: stateHandle } = await writeState(g, host, ctx);
  handles.push(stateHandle);
  if (errors.length > 0) {
    throw new Error(
      "uninstall finished with errors (the node records were written): " +
        errors.join("; "),
    );
  }
  return { dataHandles: handles };
}

/** `shell`: write the marked nvm block into the shell rc file(s). */
async function runShell(
  args: ShellArgs,
  ctx: MethodContext,
): Promise<{ dataHandles: Array<{ name: string }> }> {
  const g = ctx.globalArgs;
  const host = resolveHost(g);
  const notes: string[] = [];
  const result = await applyShellConfig(g, host, args.files, args.apply);
  if (!isPosix(host.os)) {
    notes.push(
      "NVM for Windows sets NVM_HOME / NVM_SYMLINK and PATH itself, so there " +
        "is no shell block to write. Open a new terminal after an install.",
    );
  }
  for (const entry of result.files) {
    ctx.logger?.info("shell {action}: {path}", {
      action: entry.action,
      path: entry.path,
    });
  }
  if (isPosix(host.os) && result.files.length === 0) {
    notes.push("No shell rc file was selected; pass files=[...] to write one.");
  }
  const handle = await ctx.writeResource(
    "shellConfig",
    "shell",
    asRecord({
      appliedAt: new Date().toISOString(),
      os: host.os,
      nvmDir: host.nvmDir,
      block: result.block,
      files: result.files,
      notes,
    }),
  );
  for (const note of notes) ctx.logger?.info("note: {note}", { note });
  return { dataHandles: [handle] };
}

// ---------------------------------------------------------------------------
// Model definition
// ---------------------------------------------------------------------------

/** Declare Node.js versions, and keep exactly those installed and current. */
export const model = {
  type: "@svendowideit/nvm",
  version: "2026.12.13.1",
  globalArguments: GlobalArgsSchema,

  upgrades: [
    {
      toVersion: "2026.12.13.1",
      description:
        "Initial release: install and upgrade nvm on Linux/macOS (a pinned git " +
        "checkout plus a marked shell-rc block) and the rewritten NVM for " +
        "Windows v2 (signed silent installer), and keep a declared set of " +
        "Node.js specs installed and current. Specs (lts, lts/<name>, latest, " +
        "22, 22.5, v22.5.1) are resolved against the Node.js release index, so " +
        "a series upgrades to the newest release in it. `sync` fans out over " +
        "every spec, optionally sets the default and prunes what is no longer " +
        "wanted; `status`, `resolve`, `use`, `uninstall` and `shell` cover the " +
        "rest of the loop.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
  ],

  resources: {
    state: {
      description:
        "What this host has right now: the manager (nvm or NVM for Windows) " +
        "with its version and directory, every installed Node.js version, the " +
        "default version, whether the shell is wired, and — when asked — what " +
        "is available upstream.",
      schema: StateSchema,
      lifetime: "infinite" as const,
      garbageCollection: 20,
    },
    nvmInstall: {
      description:
        "The outcome of installing or upgrading the manager itself: action, " +
        "version before and after, the commands that ran, the installer path " +
        "and SHA-256 (Windows), and which shell rc files were touched.",
      schema: InstallRecordSchema,
      lifetime: "infinite" as const,
      garbageCollection: 10,
    },
    resolved: {
      description:
        "Specs resolved to concrete Node.js releases, with the LTS codename " +
        "and release date for each, plus the newest release and newest LTS in " +
        "the index.",
      schema: ResolvedRecordSchema,
      lifetime: "infinite" as const,
      garbageCollection: 20,
    },
    node: {
      description:
        "One Node.js version action: installed, already present, reinstalled, " +
        "made default, pruned or failed — with the exact command and its " +
        "output tail.",
      schema: NodeRecordSchema,
      lifetime: "infinite" as const,
      garbageCollection: 30,
    },
    sync: {
      description:
        "The result of one sync run: the specs and their resolutions, what was " +
        "installed, what was already present, what was pruned, the default, " +
        "and every error.",
      schema: SyncRecordSchema,
      lifetime: "infinite" as const,
      garbageCollection: 20,
    },
    shellConfig: {
      description:
        "The shell integration block this extension maintains, and what " +
        "happened to each rc file.",
      schema: ShellRecordSchema,
      lifetime: "infinite" as const,
      garbageCollection: 5,
    },
  },

  checks: {
    "supported-platform": {
      description:
        "Ensure the platform is one this extension can drive (linux, darwin, " +
        "windows) and that the paths and index URL are usable before anything " +
        "is downloaded or installed.",
      labels: ["policy"],
      execute: (ctx: { globalArgs: GlobalArgs }) => {
        const errors: string[] = [];
        const override = ctx.globalArgs.os.trim();
        if (override && !detectOs(override)) {
          errors.push(
            'os must be one of linux, darwin or windows (got "' + override +
              '").',
          );
        }
        if (!detectOs(Deno.build.os) && !override) {
          errors.push(
            "This host (" + Deno.build.os + ") is not supported; set os to " +
              "linux, darwin or windows to run against another machine.",
          );
        }
        if (!ctx.globalArgs.indexUrl.startsWith("https://")) {
          errors.push("indexUrl must be an https URL.");
        }
        if (!ctx.globalArgs.cacheDir.trim()) {
          errors.push("cacheDir must not be empty.");
        }
        if (ctx.globalArgs.indexTtlMinutes < 0) {
          errors.push("indexTtlMinutes must not be negative.");
        }
        return errors.length > 0 ? { pass: false, errors } : { pass: true };
      },
    },
  },

  methods: {
    status: {
      description:
        "Report the state of this host: whether nvm / NVM for Windows is " +
        "installed and at which version, every installed Node.js version, the " +
        "default version, whether the shell rc carries the nvm block, and with " +
        "refreshRemote also the newest nvm release and the newest Node.js LTS. " +
        "Read-only.",
      arguments: StatusArgsSchema,
      execute: (args: StatusArgs, ctx: MethodContext) => runStatus(args, ctx),
    },

    install: {
      description:
        "Install or upgrade nvm itself: on Linux/macOS a pinned git checkout of " +
        "nvm-sh/nvm plus the marked shell-rc block, on Windows the signed NVM " +
        "for Windows v2 community installer run silently. Idempotent: the " +
        "wanted version already being present is reported as unchanged.",
      arguments: InstallArgsSchema,
      execute: (args: InstallArgs, ctx: MethodContext) =>
        runInstallNvm(args, ctx),
    },

    resolve: {
      description:
        "Resolve specs (lts, lts/<name>, latest, 22, 22.5, v22.5.1) to concrete " +
        "Node.js releases using the release index, reporting the LTS codename " +
        "and release date, and the newest release and LTS. Changes nothing.",
      arguments: ResolveArgsSchema,
      execute: (args: ResolveArgs, ctx: MethodContext) => runResolve(args, ctx),
    },

    sync: {
      description:
        "Install and keep current every requested spec in one fan-out run: " +
        "resolve each spec to a concrete release, install the ones that are " +
        "missing (or newer), optionally set the default and prune versions the " +
        "specs no longer cover. One lock, one report, one state snapshot.",
      arguments: SyncArgsSchema,
      execute: (args: SyncArgs, ctx: MethodContext) => runSync(args, ctx),
    },

    use: {
      description:
        "Make one spec the default Node.js version, installing it first when it " +
        "is missing. On Linux/macOS this sets the `default` alias (activation is " +
        "per shell); on Windows it runs `nvm use`, which switches the active " +
        "shim too.",
      arguments: UseArgsSchema,
      execute: (args: UseArgs, ctx: MethodContext) => runUse(args, ctx),
    },

    uninstall: {
      description:
        "Remove one or more exact Node.js versions with nvm uninstall. The " +
        "default version is refused unless force is set, and versions that are " +
        "not installed are reported as absent rather than failing.",
      arguments: UninstallArgsSchema,
      execute: (args: UninstallArgs, ctx: MethodContext) =>
        runUninstall(args, ctx),
    },

    shell: {
      description:
        "Write (or preview) the marked nvm block in the shell rc file(s), so a " +
        "new shell finds nvm on PATH. Idempotent: the block is replaced in " +
        "place, never appended twice. On Windows it reports that the installer " +
        "owns the environment instead.",
      arguments: ShellArgsSchema,
      execute: (args: ShellArgs, ctx: MethodContext) => runShell(args, ctx),
    },
  },
};
