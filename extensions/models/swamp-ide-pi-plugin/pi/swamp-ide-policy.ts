// Managed by @svendowideit/swamp-ide-pi-plugin. Do not edit this installed
// copy by hand; change the bundled source and reinstall with
// `swamp model @svendowideit/swamp-ide-pi-plugin method run install`.
//
/**
 * Pure policy for the swamp-ide capability gate.
 *
 * The addin must not be able to change the addin, guard, markers, Herdr
 * panels/layouts, state directory or the swamp-ide extension source without a
 * human-created lease. This module is deliberately pure so it can be tested
 * without pi or a live session.
 */

export interface CallInfo {
  system: string;
  method: string;
  model?: string;
  input?: Record<string, unknown>;
  cwd?: string;
  home?: string;
  /** Canonical path for file-* calls, when the addin could resolve it. */
  canonicalPath?: string;
  /** Hash of exact argv+cwd for exec/run. */
  commandHash?: string;
  /** Short, lowercase hostname of the machine the call will write to. */
  host?: string;
  /** User the mutation runs as. */
  user?: string;
  /** Herdr space id the caller sits in, or "-" when it cannot be known. */
  space?: string;
  /** Space name, for dialog display. */
  spaceName?: string;
  /** True when the write lands on a host other than this one. */
  remote?: boolean;
}

export interface Decision {
  mutating: boolean;
  scope: string;
  reason: string;
  host?: string;
  user?: string;
  space?: string;
  spaceName?: string;
  remote?: boolean;
}

export interface GuardPlan {
  hasSwampIde: boolean;
  enforcing: boolean;
  /** Tools to activate. Empty means "leave the current set alone". */
  activeTools: string[];
  reason: string;
}

/**
 * Decide what the guard should do with the tool set.
 *
 * A missing tracker must degrade, never lock the person out: when `swamp_ide`
 * is not registered the guard restores the baseline tool set and stops
 * enforcing. `activeTools` is empty when there is nothing safe to restore, so
 * the caller does not call `setActiveTools([])` and strand the session.
 */
export function guardPlan(allTools: string[]): GuardPlan {
  const tools = Array.isArray(allTools)
    ? allTools.filter((name) => typeof name === "string" && name.length > 0)
    : [];
  if (tools.includes("swamp_ide")) {
    return {
      hasSwampIde: true,
      enforcing: true,
      activeTools: ["swamp_ide"],
      reason: "swamp_ide registered",
    };
  }
  return {
    hasSwampIde: false,
    enforcing: false,
    activeTools: tools,
    reason:
      "swamp_ide is not registered; tracking off, baseline tools left enabled",
  };
}

export interface Lease {
  session?: string;
  scope?: string;
  scopes?: string[];
  scopeExpiry?: Record<string, string>;
  features?: Record<
    string,
    {
      scopes?: string[];
      expiresAt?: string;
      untilRevoked?: boolean;
      session?: string;
      purpose?: string;
      risk?: string;
      auto?: boolean;
    }
  >;
  issuedAt?: string;
  expiresAt?: string;
  purposes?: Record<string, { purpose?: string; risk?: string }>;
}

/**
 * Every scope a lease carries, from all four places one can hide in.
 *
 * The Leases panel enumerates `features[].scopes` and `scopes[]`; a scope
 * recorded only in `scopeExpiry` or `purposes` is a live grant nobody can see
 * or revoke. Collecting all four is what makes that impossible to miss.
 */
export function leaseScopes(lease: Lease | null): string[] {
  const scopes = new Set<string>();
  for (const feature of Object.values(lease?.features ?? {})) {
    for (const scope of Array.isArray(feature?.scopes) ? feature.scopes : []) {
      scopes.add(String(scope));
    }
  }
  for (const scope of Array.isArray(lease?.scopes) ? lease.scopes : []) {
    scopes.add(String(scope));
  }
  for (const scope of Object.keys(lease?.scopeExpiry ?? {})) scopes.add(scope);
  for (const scope of Object.keys(lease?.purposes ?? {})) scopes.add(scope);
  return [...scopes];
}

/**
 * Can the Leases panel display and revoke this scope? It must be non-empty and
 * free of control characters. Anything else is refused at write time, so a
 * grant can never become invisible.
 */
export function leasableScope(scope: unknown): boolean {
  const value = String(scope ?? "");
  if (!value.trim()) return false;
  return !/[\u0000-\u001f\u007f]/.test(value);
}

/**
 * The largest lease a writer may produce.
 *
 * Herdr's mod runtime reads and writes text files up to 1 MiB, so a lease that
 * crosses that line stops being readable *and* writable by the approval dialog
 * and the Leases panel: every approve, every revoke and every auto grant then
 * fails, and the file can never shrink because shrinking needs a write. The
 * limit here sits a quarter of the way in, so a lease can always be rewritten
 * with room to spare.
 */
export const LEASE_SIZE_LIMIT = 256 * 1024;

/** Milliseconds for an expiry string, or Infinity when it cannot be read: an
 * old lease without expiries must never be pruned by accident. */
function expiryMs(value: unknown): number {
  const at = Date.parse(String(value ?? ""));
  return Number.isFinite(at) ? at : Infinity;
}

function featureLive(
  feature: NonNullable<Lease["features"]>[string] | undefined,
  now: number,
): boolean {
  if (feature?.untilRevoked === true) return true;
  const scopes = Array.isArray(feature?.scopes) ? feature.scopes : [];
  if (scopes.length === 0) return false;
  if (feature?.expiresAt === undefined) return true;
  return expiryMs(feature.expiresAt) > now;
}

/**
 * Drop every grant that can no longer authorise anything.
 *
 * A lease is rewritten on every approval, and each approval used to add one
 * feature and one scope that nothing ever removed. Left unpruned it grows with
 * the number of approvals ever made, not the number still usable, until it
 * passes Herdr's text-file limit and every write is refused.
 */
export function pruneLease(lease: Lease | null, now = Date.now()): Lease {
  const features: NonNullable<Lease["features"]> = {};
  const covered = new Set<string>();
  for (const [name, feature] of Object.entries(lease?.features ?? {})) {
    if (!featureLive(feature, now)) continue;
    const scopes = Array.isArray(feature?.scopes)
      ? feature.scopes.map((scope) => String(scope))
      : [];
    if (scopes.length === 0) continue;
    features[name] = { ...feature, scopes };
    for (const scope of scopes) covered.add(scope);
  }
  const fallback = String(lease?.expiresAt ?? "");
  const scopeExpiry: Record<string, string> = {
    ...(lease?.scopeExpiry ?? {}),
  };
  const purposes: NonNullable<Lease["purposes"]> = {
    ...(lease?.purposes ?? {}),
  };
  // A scope is live while a live feature covers it, or while its own expiry
  // has not passed.
  const live = (scope: string): boolean =>
    covered.has(scope) ||
    expiryMs(scopeExpiry[scope] ?? fallback) > now;
  const scopes = (Array.isArray(lease?.scopes) ? lease.scopes : [])
    .map((scope) => String(scope))
    .filter(live);
  for (const scope of Object.keys(scopeExpiry)) {
    if (!live(scope)) delete scopeExpiry[scope];
  }
  for (const scope of Object.keys(purposes)) {
    if (!live(scope)) delete purposes[scope];
  }
  return { ...lease, features, scopes, scopeExpiry, purposes };
}

/**
 * Keep a lease under the size a Herdr text file allows, dropping the grants
 * that expire soonest first. Only a lease with hundreds of *live* grants ever
 * reaches this, and a lease nobody can rewrite authorises nothing anyway.
 */
export function trimLease(
  lease: Lease,
  limit = LEASE_SIZE_LIMIT,
): Lease {
  const size = (value: Lease): number =>
    JSON.stringify(value, null, 2).length;
  if (size(lease) <= limit) return lease;
  const fallback = String(lease.expiresAt ?? "");
  const expiry = (scope: string): number =>
    expiryMs(lease.scopeExpiry?.[scope] ?? fallback);
  // Latest-expiring first: the grants most likely to still be wanted survive.
  const ordered = (Array.isArray(lease.scopes) ? lease.scopes : [])
    .map((scope) => String(scope))
    .sort((a, b) => expiry(b) - expiry(a));
  const keepFirst = (count: number): Lease => {
    const keep = new Set(ordered.slice(0, count));
    const inKeep = (value: unknown): boolean => keep.has(String(value));
    const features: NonNullable<Lease["features"]> = {};
    for (const [name, feature] of Object.entries(lease.features ?? {})) {
      const scopes = (Array.isArray(feature?.scopes) ? feature.scopes : [])
        .filter(inKeep);
      if (scopes.length === 0) continue;
      features[name] = { ...feature, scopes };
    }
    const scopeExpiry: Record<string, string> = {};
    for (const [scope, at] of Object.entries(lease.scopeExpiry ?? {})) {
      if (inKeep(scope)) scopeExpiry[scope] = at;
    }
    const purposes: NonNullable<Lease["purposes"]> = {};
    for (const [scope, purpose] of Object.entries(lease.purposes ?? {})) {
      if (inKeep(scope)) purposes[scope] = purpose;
    }
    return {
      ...lease,
      features,
      scopes: ordered.slice(0, count),
      scopeExpiry,
      purposes,
    };
  };
  let low = 0;
  let high = ordered.length;
  let best = keepFirst(0);
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const candidate = keepFirst(mid);
    if (size(candidate) <= limit) {
      best = candidate;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return best;
}

/**
 * Normalise a lease so every scope it carries is reachable by the Leases panel:
 * `scopes` becomes the union of every scope source, and `scopeExpiry` and
 * `purposes` hold no key outside it. Expired grants are pruned and the result
 * is kept under the size a Herdr text file allows. Returns null when a scope
 * could not be displayed — the caller must refuse the write rather than persist
 * a lease nobody can see or revoke.
 */
export function normalizeLease(
  lease: Lease | null,
  now = Date.now(),
): Lease | null {
  lease = trimLease(pruneLease(lease, now));
  const features: NonNullable<Lease["features"]> = {};
  for (const [name, feature] of Object.entries(lease?.features ?? {})) {
    const scopes = Array.isArray(feature?.scopes)
      ? feature.scopes.map((scope) => String(scope))
      : [];
    for (const scope of scopes) if (!leasableScope(scope)) return null;
    features[name] = { ...feature, scopes };
  }
  const scopes = leaseScopes({ ...lease, features });
  if (scopes.some((scope) => !leasableScope(scope))) return null;
  const fallbackExpiry = String(lease?.expiresAt ?? "");
  const scopeExpiry: Record<string, string> = { ...(lease?.scopeExpiry ?? {}) };
  for (const scope of scopes) {
    if (!(scope in scopeExpiry)) scopeExpiry[scope] = fallbackExpiry;
  }
  for (const scope of Object.keys(scopeExpiry)) {
    if (!scopes.includes(scope)) delete scopeExpiry[scope];
  }
  const purposes: NonNullable<Lease["purposes"]> = {
    ...(lease?.purposes ?? {}),
  };
  for (const scope of Object.keys(purposes)) {
    if (!scopes.includes(scope)) delete purposes[scope];
  }
  return trimLease({ ...lease, features, scopes, scopeExpiry, purposes });
}

const SHELL_WRAPPERS = new Set(["sh", "bash", "zsh", "dash", "ksh"]);

/** A shell wrapper hides the real command from the approval dialog. */
export function isShellWrapper(argv: unknown): boolean {
  if (!Array.isArray(argv) || argv.length < 2) return false;
  const command = String(argv[0] ?? "").split("/").pop() ?? "";
  return SHELL_WRAPPERS.has(command) && String(argv[1] ?? "") === "-c";
}

export interface CommandAlternative {
  program: string;
  system: "herdr-core" | "vim" | "swamp";
  method: string;
  reason: string;
}

/**
 * Commands that should normally be replaced by a swamp_ide method. Add a new
 * entry here when a new internal tool covers another command; the approval
 * dialog and policy tests pick it up automatically.
 */
const COMMAND_ALTERNATIVES: Record<
  string,
  Omit<CommandAlternative, "program">
> = {
  rg: {
    system: "herdr-core",
    method: "search",
    reason: "search files without spawning a process",
  },
  grep: {
    system: "herdr-core",
    method: "search",
    reason: "search files without spawning a process",
  },
  find: {
    system: "herdr-core",
    method: "search",
    reason: "search files without spawning a process",
  },
  fd: {
    system: "herdr-core",
    method: "search",
    reason: "search files without spawning a process",
  },
  cat: {
    system: "herdr-core",
    method: "file-read",
    reason: "read file identity and content through swamp data",
  },
  head: {
    system: "herdr-core",
    method: "file-read",
    reason: "read file identity and content through swamp data",
  },
  tail: {
    system: "herdr-core",
    method: "file-read",
    reason: "read file identity and content through swamp data",
  },
  sed: {
    system: "herdr-core",
    method: "file-edit",
    reason: "apply an exact-once edit and return a diff",
  },
  awk: {
    system: "herdr-core",
    method: "file-edit",
    reason: "apply an exact-once edit and return a diff",
  },
};

/** Native method alternatives for a command's first executable. */
export function commandAlternatives(argv: unknown): CommandAlternative[] {
  if (!Array.isArray(argv) || argv.length === 0) return [];
  const program = String(argv[0] ?? "").split("/").pop() ?? "";
  const entry = COMMAND_ALTERNATIVES[program];
  return entry ? [{ program, ...entry }] : [];
}

const BROAD_SCOPES = new Set([
  "all",
  "protected",
  "file-edit",
  "file-write",
  "file-edit-lines",
  "exec",
  "run",
  "exec:unhashed",
  "run:unhashed",
  "send",
  "keys",
  "interrupt",
  "kill",
  "rm",
  "put",
  "vim:edit",
  "vim:write",
  "vim:command",
]);

/** A scope that does not name the actual target is too broad to approve. */
export function isBroadScope(scope: string): boolean {
  const value = String(scope ?? "");
  return BROAD_SCOPES.has(value) || value === "dir:" || value === "dir:/";
}

/** Normalize a host name for lease scopes: trimmed, lowercased, no trailing dot. */
export function normalizeHost(host: string): string {
  const h = String(host ?? "").trim().toLowerCase().replace(/\.+$/, "");
  return h;
}

/** A space id, or "-" when the caller has no Herdr space to name. */
export function normalizeSpace(space: string): string {
  const s = String(space ?? "").trim();
  return s === "" ? "-" : s;
}

/** The `<user>@<host>:<space>` prefix shared by every new-style scope. */
export function identityPrefix(
  user: string,
  host: string,
  space: string,
): string {
  const u = String(user ?? "").trim().toLowerCase() || "unknown";
  const h = normalizeHost(host) || "unknown";
  return `${u}@${h}:${normalizeSpace(space)}`;
}

export interface ScopeParts {
  kind: string;
  user: string;
  host: string;
  space: string;
  rest: string;
}

/**
 * Parse `kind:user@host:space[:rest]`.
 *
 * Legacy scopes (`file:/abs/path`, `protected:/...`) do not parse and never
 * match: existing leases expire rather than silently authorising work in
 * places the person never approved.
 */
export function parseScope(scope: string): ScopeParts | null {
  const s = String(scope ?? "");
  const i0 = s.indexOf(":");
  if (i0 <= 0) return null;
  const kind = s.slice(0, i0);
  const rest = s.slice(i0 + 1);
  const m = /^([^@:]+)@([^:]+):([^:]*)(?::([\s\S]+))?$/.exec(rest);
  if (!m) return null;
  const [, user, host, space, rest2] = m;
  return { kind, user, host, space, rest: rest2 ?? "" };
}

export function scopeIsSpecific(scope: string): boolean {
  const p = parseScope(scope);
  return !!p && !!p.user && p.user !== "unknown" && !!p.host &&
    p.host !== "unknown" && p.space !== "" && p.space !== "-";
}

/**
 * Whether a granted scope covers a requested scope.
 *
 * Specific scopes only: both sides must name `user@host:space`, and the two
 * must match. A `dir:<user>@<host>:<space>:<path>` grant covers files under
 * that path for that user on that host in that space - never another user,
 * host, space, or directory. Legacy scopes without the identity prefix never
 * match.
 */
export function scopeCovers(granted: string, requested: string): boolean {
  const g = parseScope(granted);
  const r = parseScope(requested);
  if (!g || !r) return false;
  if (g.user !== r.user || g.host !== r.host || g.space !== r.space) {
    return false;
  }
  if (g.kind === "dir") {
    if (r.kind !== "file" && r.kind !== "protected") return false;
    const dir = g.rest.replace(/\/+$/, "");
    if (!dir || dir === ".") return false;
    return r.rest.startsWith(`${dir}/`);
  }
  if (g.kind !== r.kind) return false;
  return g.rest === r.rest;
}

/**
 * The space a call is identified by.
 *
 * A remote machine is named by its host, so the space stays the pi session's
 * own space. Substituting a placeholder here produced scopes such as
 * exec:sven@xeon:-:abc123, which scopeIsSpecific() must refuse: the person
 * could approve such a call forever and it could never be honoured, and the
 * Leases panel could not say what the grant was tied to. A session with no
 * Herdr space falls back to a named token, never '' and never '-', so the
 * scope stays specific, displayable and revocable.
 */
export const NO_HERDR_SPACE = "no-herdr-space";

export function scopePlace(input: {
  host?: string;
  space?: string;
  spaceName?: string;
}): { host: string; space: string; spaceName: string } {
  return {
    host: String(input.host ?? "").trim(),
    space: String(input.space ?? "").trim() || NO_HERDR_SPACE,
    spaceName: String(input.spaceName ?? "").trim(),
  };
}

/**
 * One line naming where a mutation will land, for the person watching and for
 * the approval dialog. A remote call reads REMOTE host xeon, space
 * swamp-project (sp1) - never 'space unknown' when the session has a space.
 */
export type WriteTarget = {
  mutating?: boolean;
  remote?: boolean;
  host?: string;
  user?: string;
  space?: string;
  spaceName?: string;
} | null;

export function writeReceipt(d: WriteTarget, _place?: unknown): string {
  if (!d?.mutating) return "";
  const where = (d.remote ? "REMOTE host " : "host ") + String(d.host ?? "");
  const space = String(d.space ?? "");
  const spaceName = String(d.spaceName ?? "");
  const described = space === NO_HERDR_SPACE
    ? "no Herdr space (pi runs outside one)"
    : space && space !== "-"
    ? (spaceName ? "space " + spaceName + " (" + space + ")" : "space " + space)
    : "space unknown";
  // No 'the window shows space X' hint: the window's active space is UI focus,
  // not identity, so comparing against it invents a mismatch that does not
  // exist. The space a write lands in is the pi tab's own binding.
  return "Write target: " + where + ", user " + String(d.user ?? "") +
    ", " + described;
}

const TOP_LEVEL = ["system", "method", "model", "reason", "goal"];

export function missingReasonProblem(
  reason?: unknown,
  goal?: unknown,
): string {
  const hasReason = String(reason ?? "").trim().length > 0;
  const hasGoal = String(goal ?? "").trim().length > 0;
  if (hasReason && hasGoal) return "";
  if (!hasReason && !hasGoal) {
    return "a mutation needs a complete reason and goal";
  }
  return "a mutation needs a " + (hasReason ? "goal" : "reason");
}

export function misplacedInputKeys(
  input: Record<string, unknown> | undefined,
): string {
  const wrong = TOP_LEVEL.filter((key) => input?.[key] !== undefined);
  if (wrong.length === 0) return "";
  return "these belong at the top level of the tool call, not inside input: " +
    wrong.join(", ");
}

const WRITE_METHODS = new Set([
  "file-write",
  "file-edit",
  "file-edit-lines",
]);

/** Write methods take one `path`; `paths` is only for file-read/search. */
export function writeInputProblem(
  system: string,
  method: string,
  input: Record<string, unknown> | undefined,
): string {
  if (system !== "herdr-core" || !WRITE_METHODS.has(method)) return "";
  if (input !== undefined && (typeof input !== "object" || input === null)) {
    return "write methods need an object input; input is " +
      (Array.isArray(input) ? "array" : typeof input);
  }
  const hasPath = typeof input?.path === "string" &&
    String(input.path).trim().length > 0;
  const hasPaths = Array.isArray(input?.paths);
  if (hasPath && hasPaths) {
    return "write methods take a single `path`, not both `path` and `paths`";
  }
  if (hasPaths) {
    return `write methods take a single \`path\`; \`paths\` is only for file-read/search. Call ${method} once per file.`;
  }
  if (!hasPath) {
    if (input === undefined) {
      return 'write methods need an input carrying a `path`; no input arrived';
    }
    const bytes = JSON.stringify(input).length;
    if (!('path' in input)) {
      return 'write methods need a `path`; received keys=[' +
        Object.keys(input).join(',') + '] (bytes=' + bytes +
        ') — if you sent path, the call arrived incomplete';
    }
    const value = input.path;
    if (typeof value !== 'string') {
      return 'write methods need `path` as a string; path is ' +
        (Array.isArray(value) ? 'array' : typeof value) +
        ' (bytes=' + bytes + ')';
    }
    return 'write methods need a non-empty `path`; path is empty (bytes=' +
      bytes + ')';
  }
  return "";
}

export interface Authorization {
  status: "allowed" | "not-required" | "blocked";
  scope: string;
  via: "read-only" | "lease" | "dialog" | "auto" | "none";
  feature?: string;
  expiresAt?: string;
  approval?:
    | "approve"
    | "deny"
    | "fallback"
    | "explain"
    | "timeout"
    | "unavailable"
    | "cancelled"
    | "too-broad"
    | "use-tool"
    | null;
  reason: string;
}

/** The named feature that covers a scope, if one does. */
export function matchingFeature(
  lease: Lease | null,
  scope: string,
): { name: string; expiresAt: string } | null {
  let best: { name: string; expiresAt: string } | null = null;
  let bestTime = -Infinity;
  for (const [name, feature] of Object.entries(lease?.features ?? {})) {
    if (
      !Array.isArray(feature.scopes) ||
      !feature.scopes.some((granted) => scopeCovers(granted, scope))
    ) continue;
    const expiresAt = String(feature.expiresAt ?? "");
    const time = Date.parse(expiresAt);
    if (time > bestTime) {
      best = { name, expiresAt };
      bestTime = time;
    }
  }
  return best;
}

/** Build the structured authorization record from a lease that allowed the call. */
export function authorizationFromLease(
  lease: Lease | null,
  scope: string,
  via: "lease" | "dialog" | "auto",
  approval: Authorization["approval"] = null,
): Authorization {
  const feature = matchingFeature(lease, scope);
  return {
    status: "allowed",
    scope,
    via,
    feature: feature?.name,
    expiresAt: feature?.expiresAt ||
      lease?.scopeExpiry?.[scope] || lease?.expiresAt || "",
    approval,
    reason: via === "auto"
      ? "auto mode approved it with no dialog"
      : via === "dialog"
      ? "approval accepted and lease written"
      : "exact scope already covered",
  };
}

export function blockedAuthorization(
  scope: string,
  approval: Authorization["approval"],
  reason: string,
): Authorization {
  return { status: "blocked", scope, via: "none", approval, reason };
}

export function notRequiredAuthorization(reason: string): Authorization {
  return {
    status: "not-required",
    scope: "",
    via: "read-only",
    approval: null,
    reason,
  };
}

function cleanReason(reason: string): string {
  return String(reason ?? "").replace(/\s+/g, " ").replace(/\.$/, "");
}

function expiryLabel(expiresAt: string | undefined): string {
  if (!expiresAt) return "";
  if (String(expiresAt).startsWith("2099")) return "until revoked";
  return `expires ${expiresAt}`;
}

/** Fixed, human-readable output. The addin includes this verbatim. */
export function formatAuthorization(auth: Authorization): string {
  const reason = cleanReason(auth.reason);
  if (auth.status === "not-required") {
    return `Authorization: not required; ${reason}.`;
  }
  if (auth.status === "allowed") {
    const feature = auth.feature ? ` \`${auth.feature}\`` : "";
    const expiry = expiryLabel(auth.expiresAt);
    const when = expiry ? ` (${expiry})` : "";
    if (auth.via === "auto") {
      return `Authorization: allowed by auto mode (no dialog); a lease now covers this exact scope${feature}${when}.`;
    }
    if (auth.via === "dialog") {
      return `Authorization: allowed because you approved the Herdr dialog; a lease now covers this exact scope${feature}${when}.`;
    }
    return `Authorization: allowed by existing lease${feature}${when}; this exact scope was already covered.`;
  }
  return `Authorization: blocked; ${reason}.`;
}

const READ_ONLY_HERDR = new Set([
  "status",
  "terminals",
  "read",
  "wait",
  "search",
  "file-read",
  "machines",
  "otel-status",
]);

const READ_ONLY_VIM = new Set([
  "servers",
  "status",
  "read",
  "diagnostics",
  "diff",
]);

/**
 * Paths whose edit would change how approval itself works *right now*.
 *
 * Exactly four trees, all of them live runtime state:
 *   ~/.pi/                                   the addin and guard pi actually loads
 *   ~/.config/herdr-app/mods/                the running Herdr mods (incl. the dialog)
 *   ~/.config/herdr-app/layouts/             the layout that places those mods
 *   ~/.local/state/swamp-agent-ide/          lease, pending, decision, mode
 *
 * Extension source in a project is deliberately NOT protected: it is inert
 * until installed, and the install writes into ~/.pi/, which is covered. A
 * rule that protected source anywhere would make ordinary work in the repo
 * that owns the extension permanently un-automatable, for no safety gain.
 */
export function isProtectedPath(path: string, home: string): boolean {
  const p = String(path ?? "").replace(/\\/g, "/");
  const h = String(home ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
  if (!p) return false;
  const roots = [
    `${h}/.pi/`,
    `${h}/.config/herdr-app/mods/`,
    `${h}/.config/herdr-app/layouts/`,
    `${h}/.local/state/swamp-agent-ide/`,
  ];
  return roots.some((root) => p === root.slice(0, -1) || p.startsWith(root));
}

/** Classify a swamp_ide call without performing it. */
export function classifyCall(info: CallInfo): Decision {
  const system = String(info.system ?? "");
  const method = String(info.method ?? "");
  const input = info.input ?? {};
  const home = info.home ?? "";
  const cwd = info.cwd ?? process.cwd();
  const user = String(info.user ?? "").trim().toLowerCase() || "unknown";
  const host = normalizeHost(String(info.host ?? "")) || "unknown";
  const space = normalizeSpace(String(info.space ?? ""));
  const spaceName = String(info.spaceName ?? "");
  const auth = `${user}@${host}:${space}`;
  const extra = {
    host,
    user,
    space,
    spaceName,
    remote: info.remote === true,
  };

  if (system === "herdr-core") {
    if (READ_ONLY_HERDR.has(method)) {
      return {
        mutating: false,
        scope: "",
        reason: "read-only herdr-core call",
      };
    }
    if (
      method === "file-write" || method === "file-edit" ||
      method === "file-edit-lines"
    ) {
      const raw = String(input.path ?? "");
      const path = info.canonicalPath || raw;
      if (isProtectedPath(path, home)) {
        return {
          mutating: true,
          scope: `protected:${auth}:${path}`,
          reason: `write to protected path ${path}`,
          ...extra,
        };
      }
      return {
        mutating: true,
        scope: path ? `file:${auth}:${path}` : method,
        reason: path
          ? `edit exactly ${path}`
          : `mutating ${method} without a resolved file path`,
        ...extra,
      };
    }
    return {
      mutating: true,
      scope: method === "exec"
        ? `exec:${auth}:${info.commandHash ?? "unhashed"}`
        : method === "run"
        ? `run:${auth}:${info.commandHash ?? "unhashed"}`
        : method,
      reason: `mutating herdr-core ${method}`,
      ...extra,
    };
  }

  if (system === "vim") {
    if (READ_ONLY_VIM.has(method)) {
      return {
        mutating: false,
        scope: "",
        reason: "read-only vim call",
        ...extra,
      };
    }
    return {
      mutating: true,
      scope: `vim:${auth}:${method}`,
      reason: `mutating vim ${method}`,
      ...extra,
    };
  }

  if (system === "image") {
    // An image call reads a file and returns a block; it writes nothing, so it
    // needs no lease. Any method this build does not know is treated as a
    // mutation so a future writer cannot slip through unclassified.
    if (method === "show" || method === "capabilities") {
      return {
        mutating: false,
        scope: "",
        reason: "read-only image call",
        ...extra,
      };
    }
    return {
      mutating: true,
      scope: "image:" + auth + ":" + method,
      reason: "unknown image method " + method,
      ...extra,
    };
  }

  if (system === "swamp") {
    if (method === "status") {
      return {
        mutating: false,
        scope: "",
        reason: "read-only swamp status",
        ...extra,
      };
    }
    const model = String(info.model ?? "");
    return {
      mutating: true,
      scope: `swamp:${auth}:${model}.${method}`,
      reason: `mutating swamp method ${model}.${method}`,
      ...extra,
    };
  }

  return {
    mutating: true,
    scope: `system:${auth}:${system || "unknown"}`,
    reason: `unknown system ${system || "unknown"}`,
    ...extra,
  };
}

/** A lease is valid only for the matching session, an exactly equal, specific
 * scope, and before expiry. Legacy (path-only) scopes never match: a lease that
 * does not name the user, the host and the space is not specific, so it is
 * ignored and the caller must approve again. */
export function leaseAllows(
  lease: Lease | null,
  scope: string,
  session?: string,
  now = Date.now(),
): boolean {
  if (!lease || !scope) return false;
  if (!scopeIsSpecific(scope)) return false;
  let expiry = lease.scopeExpiry?.[scope] ?? lease.expiresAt;
  const matching = Object.values(lease.features ?? {}).filter((feature) =>
    Array.isArray(feature.scopes) &&
    feature.scopes.some((granted) => scopeCovers(granted, scope))
  );
  if (matching.length > 0) {
    let best = null;
    let bestTime = -Infinity;
    for (const feature of matching) {
      const featureSession = String(feature.session ?? "");
      if (session && featureSession && featureSession !== session) continue;
      if (
        session && !featureSession && lease.session &&
        lease.session !== session
      ) continue;
      const candidate = String(feature.expiresAt ?? "");
      const time = Date.parse(candidate);
      if (time > bestTime) {
        best = feature;
        bestTime = time;
      }
    }
    if (!best) return false;
    expiry = best.expiresAt ?? expiry;
  } else if (lease.session && session && lease.session !== session) {
    return false;
  }
  const expires = Date.parse(String(expiry ?? ""));
  if (!isFinite(expires) || expires <= now) return false;
  const scopes = Array.isArray(lease.scopes) && lease.scopes.length > 0
    ? lease.scopes
    : [String(lease.scope ?? "")];
  if (scopes.includes("all")) return true;
  return scopes.some((granted) => scopeCovers(String(granted), scope));
}

/**
 * Pi auto-discovers every `extensions/*.ts` file as an extension and refuses to
 * load a module whose default export is not a factory function ("Extension
 * does not export a valid factory function"). This module is a library: it
 * must sit beside the addin and the guard, which import the helpers above by
 * name. The inert factory below only satisfies pi's loader, so the addin
 * keeps loading; it registers no hooks, tools or commands of its own.
 */
export default function swampIdePolicyLibrary(): void {
  // Intentionally empty. The addin and the guard import named helpers.
}

/** The minimum of an activity event these helpers read. */
export interface ActivityEvent {
  ts?: string;
  via?: string;
  reason?: string;
  route?: string;
  outcome?: string;
  durationMs?: number;
  name?: string;
  model?: string;
  method?: string;
  target?: string;
  kind?: string;
  error?: string;
}

/**
 * How a call reached swamp: `ws` for the serve socket, `cli` for a spawned
 * swamp process, `herdr-core`/`vim`/`guard`/`bypass` for the other routes, and
 * `none` for an event with neither field — the shape written before `via`
 * existed, where `route: "swamp"` cannot tell the two apart.
 */
export function activityVia(event: ActivityEvent): string {
  const via = String(event?.via ?? "").trim().toLowerCase();
  if (via) return via;
  const route = String(event?.route ?? "").trim().toLowerCase();
  if (
    route === "herdr-core" || route === "vim" || route === "guard" ||
    route === "bypass"
  ) {
    return route;
  }
  return "none";
}

/** What the call was: `model.method`, a tool and its method, or a plain name. */
export function activityTarget(event: ActivityEvent): string {
  const model = String(event?.model ?? "").trim();
  const method = String(event?.method ?? "").trim();
  const name = String(event?.name ?? "").trim();
  if (model && model !== "pi" && method) return `${model}.${method}`;
  if (name && method && name !== method) return `${name} ${method}`;
  if (name) return name;
  return String(event?.target ?? "").trim() || "?";
}

/**
 * One line per activity event, for the panel and `/swamp-ide log`:
 * `12:47:31  ws   data.query  ok     0.8s`. A `cli` line carries the reason it
 * could not use the socket; an `error` line carries the error.
 */
export function formatActivityLine(event: ActivityEvent): string {
  const time = String(event?.ts ?? "").slice(11, 19) || "--:--:--";
  const via = activityVia(event);
  const target = activityTarget(event).slice(0, 28).padEnd(28);
  const failed = String(event?.outcome ?? "").trim() === "error";
  const outcome = (failed ? "error" : "ok").padEnd(5);
  const ms = Number(event?.durationMs ?? 0);
  const duration = (ms > 0 ? `${(ms / 1000).toFixed(1)}s` : "-").padStart(6);
  const note = failed
    ? String(event?.error ?? "").split("\n")[0].slice(0, 40)
    : via === "cli"
    ? String(event?.reason ?? "").slice(0, 40)
    : "";
  return [time, via.padEnd(10), target, outcome, duration, note]
    .filter((part) => part.trim() !== "")
    .join(" ");
}

/** Count `ws` against `cli` over the events, collecting why the cli ones fell back. */
export function activitySummary(events: ActivityEvent[]): {
  total: number;
  ws: number;
  cli: number;
  other: number;
  reasons: string[];
} {
  let ws = 0;
  let cli = 0;
  let other = 0;
  const reasons = new Set<string>();
  for (const event of events ?? []) {
    const via = activityVia(event);
    if (via === "ws") {
      ws += 1;
    } else if (via === "cli") {
      cli += 1;
      const reason = String(event?.reason ?? "").trim();
      if (reason) reasons.add(reason);
    } else {
      other += 1;
    }
  }
  return {
    total: (events ?? []).length,
    ws,
    cli,
    other,
    reasons: [...reasons].sort(),
  };
}

/** `activity 42 · ws 38 · cli 4 (extension.fmt, workflow.validate)` */
export function formatActivitySummary(events: ActivityEvent[]): string {
  const summary = activitySummary(events);
  const reasons = summary.reasons.length
    ? ` (${summary.reasons.join(", ")})`
    : "";
  return `activity ${summary.total} · ws ${summary.ws} · cli ${summary.cli}${reasons}`;
}

/** Extensions Vim should not be asked to open: binary buffers mangle. */
const BINARY_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "bmp",
  "ico",
  "pdf",
  "zip",
  "gz",
  "tgz",
  "bz2",
  "xz",
  "7z",
  "tar",
  "jar",
  "wasm",
  "so",
  "dylib",
  "dll",
  "exe",
  "o",
  "a",
  "pyc",
  "class",
  "mp3",
  "mp4",
  "mov",
  "mkv",
  "wav",
  "flac",
  "ogg",
  "woff",
  "woff2",
  "ttf",
  "otf",
  "db",
  "sqlite",
  "sqlite3",
]);

/**
 * Map a herdr-core file mutation to one `editFile` call on this space's editor.
 *
 * Returns null when the call must stay on herdr-core: a remote `machine`, a
 * binary-ish path, content holding a NUL byte, or a method that is not a text
 * write. Null is not a silent pass-through - the caller records why.
 */
export function vimEditInputs(
  system: string,
  method: string,
  input: Record<string, unknown> | undefined,
  cwd: string,
  terminal = "",
  parentExists: (folder: string) => boolean = () => true,
): { inputs: Record<string, unknown>; fallback: string } | null {
  if (system !== "herdr-core") return null;
  if (
    method !== "file-write" && method !== "file-edit" &&
    method !== "file-edit-lines"
  ) {
    return null;
  }
  const args = input ?? {};
  if (String(args.machine ?? "").trim()) {
    return null;
  }
  const path = String(args.path ?? "").trim();
  if (!path) return null;
  // The editor buffer cannot create a folder: with a missing directory the
  // write fails, and herdr-core's file-write makes missing folders. The check
  // is injected so this stays pure and a regression is testable.
  const baseDir = String(args.cwd ?? "") || cwd;
  const cut = path.lastIndexOf("/");
  const parent = cut > 0 ? path.slice(0, cut) : "";
  const folder = !parent
    ? baseDir
    : parent.startsWith("/")
    ? parent
    : `${baseDir}/${parent}`;
  if (folder && !parentExists(folder)) {
    return { inputs: {}, fallback: "parent directory missing" };
  }
  // The caller's terminal travels with the request: a method run inside swamp
  // serve has no HC_TERMINAL_ID, so it cannot resolve the caller's space alone.
  const base = {
    file: path,
    cwd: String(args.cwd ?? "") || cwd,
    force: true,
    ...(String(terminal ?? "").trim()
      ? { terminal: String(terminal).trim() }
      : {}),
  };
  if (method === "file-write") {
    const content = String(args.content ?? "");
    if (content.includes("\u0000")) {
      return { inputs: {}, fallback: "binary content" };
    }
    const extension = path.split(".").pop()?.toLowerCase() ?? "";
    if (BINARY_EXTENSIONS.has(extension)) {
      return { inputs: {}, fallback: "binary file type" };
    }
    return {
      inputs: { ...base, edits: [{ setLines: content.split("\n") }] },
      fallback: "",
    };
  }
  const edits = Array.isArray(args.edits) ? args.edits : [];
  if (edits.length === 0) return null;
  if (method === "file-edit") {
    return {
      inputs: {
        ...base,
        edits: edits.map((edit) => {
          const row = edit as Record<string, unknown>;
          return { old: row.old, new: row.new };
        }),
      },
      fallback: "",
    };
  }
  return {
    inputs: {
      ...base,
      expectedHash: String(args.expectedHash ?? ""),
      edits: edits.map((edit) => {
        const row = edit as Record<string, unknown>;
        return {
          startLine: row.startLine,
          endLine: row.endLine,
          lines: row.lines,
          expectedLines: row.expectedLines,
        };
      }),
    },
    fallback: "",
  };
}

/** A shell-out the agent should express as a native method instead. */
export interface NativeToolRefusal {
  program: string;
  system: string;
  method: string;
  reason: string;
  /** The exact swamp_ide call to make instead, arguments filled in. */
  instead: string;
}

/** Flags whose following argument is not the pattern or a path. */
const VALUE_FLAGS = new Set([
  "-e",
  "-f",
  "-m",
  "-A",
  "-B",
  "-C",
  "-g",
  "--include",
  "--exclude",
  "-t",
  "--type",
  "--max-count",
  "--glob",
  "--type-add",
]);

/** The positional arguments of a simple command, skipping flags and values. */
export function positionalArgs(argv: string[]): string[] {
  const out: string[] = [];
  let skipNext = false;
  for (const arg of argv.slice(1)) {
    if (skipNext) {
      skipNext = false;
      continue;
    }
    if (arg.startsWith("-")) {
      if (VALUE_FLAGS.has(arg) && !arg.includes("=")) skipNext = true;
      continue;
    }
    out.push(arg);
  }
  return out;
}

/** JSON an agent can paste into `input=`, with no placeholders. */
function inputJson(value: Record<string, string>): string {
  return JSON.stringify(value);
}

/**
 * Refuse a shell-out that has a native method, and say exactly what to call.
 *
 * The approval dialog offers this choice too, but that asks a person to reject
 * the same command over and over; a shell-out with a first-class replacement is
 * refused before the dialog, so the agent learns the tool rather than the
 * person learning the refusal.
 */
export function nativeToolRefusal(argv: unknown): NativeToolRefusal | null {
  if (!Array.isArray(argv) || argv.length === 0) return null;
  const args = argv.map((arg) => String(arg));
  const program = args[0].split("/").pop() ?? "";
  const alternative = COMMAND_ALTERNATIVES[program];
  if (!alternative) return null;
  const positional = positionalArgs(args);
  let instead = "";
  if (program === "grep" || program === "rg") {
    const pattern = positional[0] ?? "";
    const paths = positional.slice(1);
    const input: Record<string, unknown> = { pattern };
    if (paths.length > 0) input.paths = paths;
    instead =
      `swamp_ide system=${alternative.system} method=${alternative.method} ` +
      `input=${JSON.stringify(input)}`;
  } else if (program === "find" || program === "fd") {
    const path = positional[0] || ".";
    const pattern = positional[1] ?? "";
    const input: Record<string, unknown> = { pattern: pattern || "." };
    input.paths = [path];
    instead =
      `swamp_ide system=${alternative.system} method=${alternative.method} ` +
      `input=${JSON.stringify(input)}`;
  } else if (positional.length > 0) {
    instead =
      `swamp_ide system=${alternative.system} method=${alternative.method} ` +
      `input=${inputJson({ path: positional[positional.length - 1] })}`;
  } else {
    instead =
      `swamp_ide system=${alternative.system} method=${alternative.method}`;
  }
  return {
    program,
    system: alternative.system,
    method: alternative.method,
    reason: alternative.reason,
    instead,
  };
}

/**
 * What a vim mutation is missing.
 *
 * `edit` and `write` act on the loaded buffer, so without a path the request has
 * no file to be about: it becomes a broad scope, which the policy refuses. Say
 * what is missing instead of letting it surface as "too broad".
 */
export function vimWriteInputProblem(
  system: string,
  method: string,
  input: Record<string, unknown> | undefined,
): string {
  if (system !== "vim") return "";
  if (method !== "edit" && method !== "write" && method !== "undo") return "";
  const args = input ?? {};
  if (String(args.path ?? "").trim()) return "";
  return `a vim ${method} needs input.path: the buffer is the writer, so name ` +
    `the file it is for (or use system=herdr-core method=file-edit, which ` +
    `loads the path through this space's editor)`;
}

/** Model types this addin drives by name. */
export const HERDR_CORE_TYPE = "@svendowideit/herdr-core";
export const VIM_CONTROLLER_TYPE = "@svendowideit/vim-controller";

/**
 * The per-session instance name for a shared behaviour.
 *
 * One instance per pi session keeps each session's calls off everyone else's
 * lock; the name says which pane and which session it belongs to, so a person or
 * agent reading `swamp run doctor` or `swamp model list` can see who is holding
 * what: `<behaviour>-pi-<terminal>-<session>` (e.g. `herdr-core-pi-t2g-01a206`).
 */
export function sessionInstanceName(
  base: string,
  terminal: string,
  session: string,
): string {
  const clean = (value: string) =>
    String(value ?? "").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(
      /^-+|-+$/g,
      "",
    );
  const parts = [
    clean(base) || "model",
    "pi",
    clean(terminal).slice(0, 12) || "local",
    clean(session).slice(0, 8) || "anon",
  ];
  return parts.join("-").slice(0, 60).replace(/-+$/, "");
}

/** What a call was trying to do, in one readable phrase. */
export function describeAttempt(
  system: string,
  method: string,
  input: Record<string, unknown> | undefined,
): string {
  const args = input ?? {};
  if (system === "herdr-core") {
    if ((method === "exec" || method === "run") && Array.isArray(args.argv)) {
      return `${method} ${(args.argv as unknown[]).map(String).join(" ")}`;
    }
    if (String(args.path ?? "").trim()) {
      return `${method} ${String(args.path)}`;
    }
    if (String(args.pattern ?? "").trim()) {
      return `${method} ${JSON.stringify(String(args.pattern))}`;
    }
    return method;
  }
  if (system === "vim") {
    const path = String(args.path ?? args.file ?? "").trim();
    const server = String(args.server ?? "").trim();
    return [method, path, server ? `on ${server}` : ""].filter(Boolean).join(
      " ",
    );
  }
  const model = String(args.model ?? "").trim();
  return [model, method].filter(Boolean).join(".") || method;
}

/** A swamp lock timeout, split into the parts a reader needs. */
export interface LockDetail {
  /** The lock that was contended: a model instance name. */
  waiting: string;
  /** The process the error names as the holder. */
  holderPid: string;
  /** The swamp error code, when the message carried one. */
  code: string;
}

/**
 * Pull the lock facts out of a swamp error message.
 *
 * A lock timeout is only useful if it says what was contended and who held it;
 * swamp's message names the holder pid, and the caller knows which instance it
 * was asking for, so both end up on the event.
 */
export function lockDetailFromError(
  text: string,
  waiting = "",
): LockDetail | null {
  const message = String(text ?? "");
  const isLock =
    /lock_timeout|holds the (model|behaviour|behavior) lock|model lock/i
      .test(message);
  if (!isLock) return null;
  const pid = message.match(/pid[\s:=]+(\d{2,})/i);
  const code = message.match(/lock_timeout/i) ? "lock_timeout" : "lock_held";
  return {
    waiting: String(waiting ?? "").trim(),
    holderPid: pid ? pid[1] : "",
    code,
  };
}
