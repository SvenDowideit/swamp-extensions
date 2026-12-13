/**
 * Platform-aware helpers shared by the @svendowideit/nvm models and their tests.
 *
 * Everything here is pure: no filesystem, no subprocesses, no network. That
 * keeps spec resolution, version comparison and command construction testable
 * without touching a machine, and keeps `nvm.ts` free of the fiddly parts.
 *
 * @module
 */

/** Operating systems this extension supports. */
export type SupportedOs = "linux" | "darwin" | "windows";

/** The fields we read from https://nodejs.org/dist/index.json. */
export interface NodeRelease {
  version: string;
  date: string;
  lts: string | false;
  security: boolean;
}

/** What a requested spec means. */
export type SpecKind =
  | "latest"
  | "lts"
  | "lts-line"
  | "major"
  | "major-minor"
  | "exact";

/** A parsed spec. */
export interface SpecShape {
  kind: SpecKind;
  major: number;
  minor: number;
  ltsName: string;
}

/** A spec resolved to a concrete Node.js release. */
export interface ResolvedSpec {
  spec: string;
  kind: SpecKind;
  version: string;
  lts: string | null;
  date: string;
}

/** A spec that could not be resolved, and why. */
export interface SpecError {
  spec: string;
  reason: string;
}

/** The outcome of resolving a whole requested set. */
export interface Resolution {
  resolutions: ResolvedSpec[];
  errors: SpecError[];
}

/** A case-insensitive environment view. */
export type Env = Record<string, string | undefined>;

/** The marker lines that delimit the block this extension maintains in a shell rc file. */
export const SHELL_BLOCK_BEGIN = "# >>> swamp-nvm >>>";
export const SHELL_BLOCK_END = "# <<< swamp-nvm <<<";

/** The public Node.js release index, the source of truth for what exists. */
export const DEFAULT_INDEX_URL = "https://nodejs.org/dist/index.json";

/** The POSIX nvm repository. */
export const DEFAULT_NVM_REPO = "https://github.com/nvm-sh/nvm.git";

/** The rewritten (v2) NVM for Windows repository. */
export const DEFAULT_WINDOWS_REPO = "nvm-windows/nvm";

// ---------------------------------------------------------------------------
// Platform and path helpers
// ---------------------------------------------------------------------------

/**
 * Normalise a Deno/OS platform token to the three platforms this extension
 * supports, or null when the host is something else (FreeBSD, a BSD, ...).
 */
export function detectOs(raw: string): SupportedOs | null {
  const value = raw.trim().toLowerCase();
  if (value === "linux") return "linux";
  if (
    value === "darwin" || value === "macos" || value === "osx" ||
    value === "mac"
  ) {
    return "darwin";
  }
  if (value === "windows" || value === "win32" || value === "win") {
    return "windows";
  }
  return null;
}

/** Whether a platform is the one nvm (the original, POSIX project) runs on. */
export function isPosix(os: SupportedOs): boolean {
  return os === "linux" || os === "darwin";
}

/** The user's home directory, from HOME (POSIX) or USERPROFILE (Windows). */
export function homeDir(env: Env): string {
  return env.HOME ?? env.USERPROFILE ?? "";
}

/** Expand a leading `~` in a path. Empty stays empty. */
export function expandHome(raw: string, env: Env): string {
  const value = raw.trim();
  if (!value) return "";
  if (value === "~") return homeDir(env);
  if (value.startsWith("~/") || value.startsWith("~\\")) {
    const home = homeDir(env);
    return home ? home + value.slice(1) : value;
  }
  return value;
}

/** Join path segments with the separator the target platform uses. */
export function joinPath(os: SupportedOs, ...parts: string[]): string {
  const sep = os === "windows" ? "\\" : "/";
  const pieces = parts.filter((p) => p !== "");
  if (pieces.length === 0) return "";
  const head = pieces[0].replace(/[\\/]+$/, "");
  const tail = pieces.slice(1).map((p) =>
    p.replace(/^[\\/]+/, "").replace(/[\\/]+$/, "")
  );
  return [head, ...tail.filter((p) => p !== "")].join(sep);
}

/**
 * Where nvm itself lives. On POSIX that is `~/.nvm` unless NVM_DIR says
 * otherwise; on Windows the v2 community build installs under LocalAppData.
 */
export function defaultNvmDir(os: SupportedOs, env: Env): string {
  if (os === "windows") {
    const local = env.LOCALAPPDATA ?? "";
    if (local) return joinPath(os, local, "Author Software", "nvm");
    return joinPath(
      os,
      homeDir(env),
      "AppData",
      "Local",
      "Author Software",
      "nvm",
    );
  }
  const configured = (env.NVM_DIR ?? "").trim();
  if (configured) return configured;
  return joinPath(os, homeDir(env), ".nvm");
}

/** The nvm.sh entry point on POSIX. */
export function nvmShPath(os: SupportedOs, nvmDir: string): string {
  return joinPath(os, nvmDir, "nvm.sh");
}

/** The nvm.exe entry point on Windows. */
export function nvmExePath(os: SupportedOs, nvmDir: string): string {
  return joinPath(os, nvmDir, "nvm.exe");
}

/**
 * Where installed Node.js builds live. POSIX nvm keeps them under
 * `versions/node`; NVM for Windows keeps `v<version>` trees in the install
 * root itself.
 */
export function nodeVersionsDir(os: SupportedOs, nvmDir: string): string {
  return isPosix(os) ? joinPath(os, nvmDir, "versions", "node") : nvmDir;
}

/** The file nvm writes the default alias into (POSIX only). */
export function defaultAliasFile(os: SupportedOs, nvmDir: string): string {
  return joinPath(os, nvmDir, "alias", "default");
}

// ---------------------------------------------------------------------------
// Version helpers
// ---------------------------------------------------------------------------

/** Strip a leading `v`/`V` and surrounding whitespace from a version string. */
export function normaliseVersion(raw: string): string {
  return raw.trim().replace(/^[vV]/, "");
}

/** A version with a leading `v`, as nvm tags and release assets spell it. */
export function withV(raw: string): string {
  return "v" + normaliseVersion(raw);
}

/** Whether a string is a fully qualified `major.minor.patch` version. */
export function isExactVersion(raw: string): boolean {
  return /^\d+\.\d+\.\d+$/.test(normaliseVersion(raw));
}

/**
 * Compare two dotted numeric versions (missing parts count as 0).
 * Returns -1, 0 or 1, so it can be handed straight to `Array.prototype.sort`.
 */
export function compareVersions(a: string, b: string): number {
  const left = normaliseVersion(a).split(".");
  const right = normaliseVersion(b).split(".");
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i++) {
    const l = parseInt(left[i] ?? "0", 10);
    const r = parseInt(right[i] ?? "0", 10);
    if (Number.isNaN(l) || Number.isNaN(r)) continue;
    if (l !== r) return l < r ? -1 : 1;
  }
  return 0;
}

/** Sort versions highest first, without mutating the input. */
export function sortVersionsDesc(versions: string[]): string[] {
  return versions.slice().sort((a, b) => compareVersions(b, a));
}

/** The major component of a version, or -1 when it is not numeric. */
export function majorOf(version: string): number {
  const major = parseInt(normaliseVersion(version).split(".")[0] ?? "", 10);
  return Number.isNaN(major) ? -1 : major;
}

/**
 * Turn directory names into installed versions. Accepts `v22.20.0` (both
 * platforms) and ignores everything that is not a complete version, so runtime
 * directories such as `.cache` or `alias` never leak in.
 */
export function versionsFromDirNames(names: string[]): string[] {
  const versions: string[] = [];
  for (const name of names) {
    const candidate = normaliseVersion(name);
    if (isExactVersion(candidate)) versions.push(candidate);
  }
  return sortVersionsDesc(versions);
}

/** Whether two versions are the same release, ignoring a leading `v`. */
export function sameVersion(a: string, b: string): boolean {
  return compareVersions(a, b) === 0 && isExactVersion(a) && isExactVersion(b);
}

// ---------------------------------------------------------------------------
// Specs
// ---------------------------------------------------------------------------

/**
 * Classify a requested Node.js spec.
 *
 * Accepted forms (the ones nvm itself accepts, plus the LTS lines it supports):
 *
 *   latest | current | node | ""   the newest release of any kind
 *   lts                            the newest LTS release
 *   lts/iron, lts-iron             the newest release of one LTS line
 *   22                             the newest release of a major
 *   22.5                           the newest release of a major.minor
 *   22.5.1, v22.5.1                exactly that release
 *
 * Returns null for anything else, so a typo fails loudly instead of silently
 * installing the wrong Node.js.
 */
export function classifySpec(raw: string): SpecShape | null {
  const spec = raw.trim();
  const lower = spec.toLowerCase();
  const base: SpecShape = { kind: "latest", major: -1, minor: -1, ltsName: "" };
  if (
    spec === "" || lower === "latest" || lower === "current" || lower === "node"
  ) {
    return base;
  }
  if (lower === "lts" || lower === "lts/*") return { ...base, kind: "lts" };
  const line = lower.match(/^lts[/\-]([a-z]+)$/);
  if (line) return { ...base, kind: "lts-line", ltsName: line[1] };
  const parts = normaliseVersion(spec).split(".");
  if (parts.length === 1 && /^\d+$/.test(parts[0])) {
    return { ...base, kind: "major", major: parseInt(parts[0], 10) };
  }
  if (parts.length === 2 && parts.every((p) => /^\d+$/.test(p))) {
    return {
      ...base,
      kind: "major-minor",
      major: parseInt(parts[0], 10),
      minor: parseInt(parts[1], 10),
    };
  }
  if (parts.length === 3 && parts.every((p) => /^\d+$/.test(p))) {
    return {
      ...base,
      kind: "exact",
      major: parseInt(parts[0], 10),
      minor: parseInt(parts[1], 10),
    };
  }
  return null;
}

/** Parse the Node.js release index into the fields this extension uses. */
export function parseReleaseIndex(raw: unknown): NodeRelease[] {
  if (!Array.isArray(raw)) return [];
  const releases: NodeRelease[] = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    const version = typeof record.version === "string"
      ? normaliseVersion(record.version)
      : "";
    if (!isExactVersion(version)) continue;
    const ltsField = record.lts;
    const lts = typeof ltsField === "string" && ltsField.trim()
      ? ltsField.trim()
      : false;
    releases.push({
      version,
      date: typeof record.date === "string" ? record.date : "",
      lts,
      security: record.security === true,
    });
  }
  return releases.sort((a, b) => compareVersions(b.version, a.version));
}

/** The newest release of any kind. */
export function newestOverall(releases: NodeRelease[]): NodeRelease | null {
  let best: NodeRelease | null = null;
  for (const release of releases) {
    if (!best || compareVersions(release.version, best.version) > 0) {
      best = release;
    }
  }
  return best;
}

/** The newest release that is on an LTS line. */
export function newestLts(releases: NodeRelease[]): NodeRelease | null {
  let best: NodeRelease | null = null;
  for (const release of releases) {
    if (!release.lts) continue;
    if (!best || compareVersions(release.version, best.version) > 0) {
      best = release;
    }
  }
  return best;
}

/** The newest release on one named LTS line (case-insensitive codename). */
export function newestOfLtsLine(
  releases: NodeRelease[],
  name: string,
): NodeRelease | null {
  const wanted = name.trim().toLowerCase();
  let best: NodeRelease | null = null;
  for (const release of releases) {
    if (!release.lts) continue;
    if (release.lts.toLowerCase() !== wanted) continue;
    if (!best || compareVersions(release.version, best.version) > 0) {
      best = release;
    }
  }
  return best;
}

/** The newest release of a major version. */
export function newestOfMajor(
  releases: NodeRelease[],
  major: number,
): NodeRelease | null {
  let best: NodeRelease | null = null;
  for (const release of releases) {
    if (majorOf(release.version) !== major) continue;
    if (!best || compareVersions(release.version, best.version) > 0) {
      best = release;
    }
  }
  return best;
}

/** The newest release of a major.minor. */
export function newestOfMajorMinor(
  releases: NodeRelease[],
  major: number,
  minor: number,
): NodeRelease | null {
  let best: NodeRelease | null = null;
  for (const release of releases) {
    const parts = release.version.split(".");
    if (parseInt(parts[0] ?? "", 10) !== major) continue;
    if (parseInt(parts[1] ?? "", 10) !== minor) continue;
    if (!best || compareVersions(release.version, best.version) > 0) {
      best = release;
    }
  }
  return best;
}

/** Find one exact release. */
export function findExact(
  releases: NodeRelease[],
  version: string,
): NodeRelease | null {
  const wanted = normaliseVersion(version);
  for (const release of releases) {
    if (release.version === wanted) return release;
  }
  return null;
}

/**
 * Resolve one spec to a concrete release.
 *
 * An exact version is checked against the index rather than trusted, so a
 * version that does not exist (or a typo) is reported instead of being handed
 * to nvm, which would only fail later, after downloading.
 */
export function resolveSpec(
  spec: string,
  releases: NodeRelease[],
): ResolvedSpec | null {
  const shape = classifySpec(spec);
  if (!shape) return null;
  let found: NodeRelease | null = null;
  switch (shape.kind) {
    case "latest":
      found = newestOverall(releases);
      break;
    case "lts":
      found = newestLts(releases);
      break;
    case "lts-line":
      found = newestOfLtsLine(releases, shape.ltsName);
      break;
    case "major":
      found = newestOfMajor(releases, shape.major);
      break;
    case "major-minor":
      found = newestOfMajorMinor(releases, shape.major, shape.minor);
      break;
    case "exact":
      found = findExact(releases, spec);
      break;
  }
  if (!found) return null;
  return {
    spec: spec.trim() === "" ? "latest" : spec.trim(),
    kind: shape.kind,
    version: found.version,
    lts: found.lts === false ? null : found.lts,
    date: found.date,
  };
}

/**
 * Resolve a whole requested set, keeping order and reporting each miss with a
 * reason (so one bad spec does not hide the good ones).
 */
export function resolveSpecs(
  specs: string[],
  releases: NodeRelease[],
): Resolution {
  const resolutions: ResolvedSpec[] = [];
  const errors: SpecError[] = [];
  const seen = new Set<string>();
  for (const raw of specs) {
    const spec = raw.trim();
    const key = spec === "" ? "latest" : spec.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const shape = classifySpec(spec);
    if (!shape) {
      errors.push({
        spec,
        reason: "not a version, major, LTS line or one of latest/lts",
      });
      continue;
    }
    const resolved = resolveSpec(spec, releases);
    if (!resolved) {
      errors.push({
        spec: spec === "" ? "latest" : spec,
        reason: shape.kind === "lts-line"
          ? 'no release on LTS line "' + shape.ltsName + '"'
          : "no matching Node.js release in the index",
      });
      continue;
    }
    resolutions.push(resolved);
  }
  return { resolutions, errors };
}

/** The distinct concrete versions a resolution set asks for, highest first. */
export function distinctVersions(resolutions: ResolvedSpec[]): string[] {
  const unique = new Set<string>();
  for (const resolved of resolutions) unique.add(resolved.version);
  return sortVersionsDesc([...unique]);
}

/**
 * Installed versions that are not in the keep set. Used by `prune`.
 * Ordering is highest first so the report reads like the LTS list.
 */
export function pruneCandidates(installed: string[], keep: string[]): string[] {
  const keepSet = new Set(keep.map((v) => normaliseVersion(v)));
  return sortVersionsDesc(
    installed.filter((v) => !keepSet.has(normaliseVersion(v))),
  );
}

// ---------------------------------------------------------------------------
// Default alias and shell integration
// ---------------------------------------------------------------------------

/**
 * The target of the default alias: the first non-comment line of
 * `$NVM_DIR/alias/default`. nvm stores whatever was aliased (`lts/*`, `22`,
 * `v22.20.0`, `node`), so this is a spec, not necessarily a version.
 */
export function defaultAliasTarget(raw: string): string {
  for (const line of raw.split(/\r?\n/)) {
    const value = line.trim();
    if (!value || value.startsWith("#")) continue;
    return value;
  }
  return "";
}

/** Shells whose rc files carry the nvm block, and the files themselves. */
export function defaultProfileFiles(os: SupportedOs, env: Env): string[] {
  if (!isPosix(os)) return [];
  const home = homeDir(env);
  const shell = (env.SHELL ?? "").trim();
  const files: string[] = [];
  const zsh = shell.endsWith("/zsh") || shell.endsWith("zsh");
  const bash = shell.endsWith("/bash") || shell.endsWith("bash") ||
    shell === "";
  if (zsh) files.push(joinPath(os, home, ".zshrc"));
  else if (bash) files.push(joinPath(os, home, ".bashrc"));
  else files.push(joinPath(os, home, ".zshrc"), joinPath(os, home, ".bashrc"));
  return files;
}

/**
 * The block this extension maintains in a shell rc file. It is written between
 * marker lines so it can be replaced in place instead of appended again on
 * every run.
 */
export function shellBlock(nvmDir: string): string {
  const quoted = nvmDir.replace(/"/g, '\\"');
  return [
    SHELL_BLOCK_BEGIN,
    'export NVM_DIR="' + quoted + '"',
    '[ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh"',
    '[ -s "$NVM_DIR/bash_completion" ] && . "$NVM_DIR/bash_completion"',
    SHELL_BLOCK_END,
  ].join("\n");
}

/** What applying the block to a file actually did. */
export type ShellBlockAction = "added" | "replaced" | "unchanged";

/**
 * Apply the nvm block to the text of an rc file: replace the block between the
 * markers when it is already there (so an upgrade to a new NVM_DIR does not
 * leave two blocks), otherwise append it once.
 */
export function applyShellBlock(
  existing: string,
  block: string,
): { text: string; action: ShellBlockAction } {
  const begin = existing.indexOf(SHELL_BLOCK_BEGIN);
  const end = existing.indexOf(SHELL_BLOCK_END);
  if (begin >= 0 && end > begin) {
    const tail = end + SHELL_BLOCK_END.length;
    const updated = existing.slice(0, begin) + block + existing.slice(tail);
    return {
      text: updated,
      action: updated === existing ? "unchanged" : "replaced",
    };
  }
  const trimmed = existing.replace(/\s*$/, "");
  const prefix = trimmed ? trimmed + "\n\n" : "";
  return { text: prefix + block + "\n", action: "added" };
}

// ---------------------------------------------------------------------------
// NVM for Windows output parsing
// ---------------------------------------------------------------------------

/** The default NVM for Windows program root, given LOCALAPPDATA. */
export function windowsProgramRoot(env: Env): string {
  return defaultNvmDir("windows", env);
}

/**
 * Best-effort extraction from `nvm env --json`. The report is a nested
 * structure whose section names are prose, so the keys are matched loosely and
 * anything missing is simply undefined: callers fall back to the globals.
 */
export function parseWindowsEnvJson(raw: unknown): {
  installRoot: string;
  activeVersion: string;
  nvmVersion: string;
  mode: string;
} {
  const found = {
    installRoot: "",
    activeVersion: "",
    nvmVersion: "",
    mode: "",
  };
  const visit = (node: unknown, depth: number): void => {
    if (depth > 8 || typeof node !== "object" || node === null) return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item, depth + 1);
      return;
    }
    for (
      const [key, value] of Object.entries(node as Record<string, unknown>)
    ) {
      const name = key.toLowerCase().replace(/[^a-z]/g, "");
      if (typeof value === "string") {
        const text = value.trim();
        if (
          !found.installRoot &&
          (name === "installroot" || name === "nvmroot" || name === "root")
        ) {
          if (text) found.installRoot = text;
        }
        if (
          !found.activeVersion &&
          (name === "activeversion" || name === "currentversion" ||
            name === "active")
        ) {
          const candidate = normaliseVersion(text);
          if (isExactVersion(candidate)) found.activeVersion = candidate;
        }
        if (
          !found.nvmVersion && (name === "version" || name === "nvmversion")
        ) {
          const candidate = normaliseVersion(text);
          if (isExactVersion(candidate)) found.nvmVersion = candidate;
        }
        if (!found.mode && name === "mode" && text) {
          found.mode = text
            .toLowerCase();
        }
      } else {
        visit(value, depth + 1);
      }
    }
  };
  visit(raw, 0);
  return found;
}

/**
 * Parse the human `nvm list` output as a fallback: one version per line, a
 * starred line for the active build, and `(default)` on the default one.
 */
export function parseWindowsListOutput(text: string): {
  installed: string[];
  activeVersion: string;
  defaultVersion: string;
} {
  const installed: string[] = [];
  let activeVersion = "";
  let defaultVersion = "";
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s*(\*?)\s*v?(\d+\.\d+\.\d+)\b/);
    if (!match) continue;
    const version = match[2];
    installed.push(version);
    if (match[1] === "*") activeVersion = version;
    if (/\(default\)/i.test(line)) defaultVersion = version;
  }
  return {
    installed: sortVersionsDesc(installed),
    activeVersion,
    defaultVersion,
  };
}

// ---------------------------------------------------------------------------
// Command construction
// ---------------------------------------------------------------------------

/** Quote a value for a POSIX shell, single-quote style. */
export function quotePosix(value: string): string {
  return "'" + value.replace(/'/g, "'\\''") + "'";
}

/**
 * Build the `bash -c` script that runs one nvm command.
 *
 * nvm is a shell function, not a binary, so it has to be sourced in the same
 * process. `--no-use` keeps the install from silently switching the version a
 * caller's shell would use; `nvm use`/`nvm alias default` are explicit
 * decisions in this extension.
 */
export function posixNvmScript(nvmDir: string, nvmArgs: string[]): string {
  const target = nvmShPath("linux", nvmDir);
  return [
    "set -e",
    "export NVM_DIR=" + quotePosix(nvmDir),
    ". " + quotePosix(target) + " --no-use",
    "nvm " +
    nvmArgs.map((a) => (/^[A-Za-z0-9._/:=+-]+$/.test(a) ? a : quotePosix(a)))
      .join(" "),
  ].join("\n");
}

/** Everything a silent NVM for Windows install can be told. */
export interface WindowsInstallOptions {
  /** Finish the install when the Node storage ACLs cannot be hardened. */
  allowDegradedAcls: boolean;
  /** What to do with an official (non-nvm) Node.js install found on the host. */
  officialNode: "adopt" | "drop";
}

/**
 * The setup.exe arguments for a silent, wizard-free install. `/DIR` is
 * deliberately absent: the community installer ignores it and stops with
 * NVM4100, so the program root is left at its default.
 */
export function windowsInstallerArgs(options: WindowsInstallOptions): string[] {
  const args = ["/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART"];
  if (options.allowDegradedAcls) args.push("/ALLOWDEGRADEDACLS=1");
  args.push(
    "/OFFICIALNODE=" + (options.officialNode === "drop" ? "drop" : "adopt"),
  );
  return args;
}

/** Map a Deno/OS architecture token onto the installer's architecture names. */
export function installerArch(raw: string): "x64" | "arm64" {
  const value = raw.trim().toLowerCase();
  if (value === "aarch64" || value === "arm64") return "arm64";
  return "x64";
}

/**
 * The release asset name of the NVM for Windows community installer, e.g.
 * `nvm-2.0.1-x64-setup.exe`.
 */
export function windowsInstallerAsset(version: string, arch: string): string {
  return "nvm-" + normaliseVersion(version) + "-" + installerArch(arch) +
    "-setup.exe";
}

/**
 * Parse `git ls-remote --tags --refs` output into nvm release versions,
 * highest first. nvm tags look like `v0.42.0`.
 */
export function parseRemoteTags(output: string): string[] {
  const versions: string[] = [];
  for (const line of output.split(/\r?\n/)) {
    const match = line.match(/refs\/tags\/(v?\d+\.\d+\.\d+)\s*$/);
    if (!match) continue;
    versions.push(normaliseVersion(match[1]));
  }
  return sortVersionsDesc([...new Set(versions)]);
}

/** git argv that clones one nvm tag into a fresh directory. */
export function gitCloneArgs(
  repo: string,
  dir: string,
  version: string,
): string[] {
  return ["clone", "--depth", "1", "--branch", withV(version), repo, dir];
}

/** git argv that moves an existing nvm checkout onto one tag. */
export function gitCheckoutTagArgs(version: string): string[] {
  return ["fetch", "--depth", "1", "origin", "tag", withV(version)];
}

/**
 * Whether a version needs upgrading, given what is installed and what is
 * wanted. An empty `installed` always needs the install.
 */
export function needsUpgrade(installed: string, wanted: string): boolean {
  if (!wanted) return false;
  const current = normaliseVersion(installed);
  if (!isExactVersion(current)) return true;
  return compareVersions(current, wanted) < 0;
}

/** A one-line, human summary of a resolved set, for logs and reports. */
export function summariseResolutions(resolutions: ResolvedSpec[]): string {
  return resolutions
    .map((r) =>
      r.spec + " -> v" + r.version + (r.lts ? " (" + r.lts + ")" : "")
    )
    .join(", ");
}
