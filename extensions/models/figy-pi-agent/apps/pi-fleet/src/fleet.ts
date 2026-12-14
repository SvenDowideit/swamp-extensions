/** The fleet as the app reads it: one query, then pure shaping. */

export interface Endpoint {
  provider: string;
  baseUrl: string;
  api: string;
  models: number;
}

export interface HostRow {
  machine: string;
  kind: string;
  reachable: boolean;
  piInstalled: boolean;
  piVersion: string;
  theme: string;
  selectedModel: string;
  modelCount: number;
  providerCount: number;
  endpoints: Endpoint[];
  capturedAt: string;
  error: string;
}

export interface Probe {
  provider: string;
  model: string;
  ok: boolean;
  ms: number;
  timedOut: boolean;
  error: string;
}

export type Json = Record<string, unknown>;

export const rec = (value: unknown): Json =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Json
    : {};

export const str = (value: unknown): string =>
  typeof value === "string" ? value : "";

export const num = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;

/** A record's content, whether swamp sent it as an object or a JSON string. */
export function contentOf(record: Json): Json {
  const raw = record.content;
  if (typeof raw !== "string") return rec(raw);
  try {
    return rec(JSON.parse(raw));
  } catch {
    return {};
  }
}

/** Which spec a result belongs to, wherever this swamp version puts it. */
export function specOf(record: Json): string {
  return str(record.specName) || str(rec(record.tags).specName);
}

/** Only the current version of each record; history would double-count. */
export function latestOnly(records: Json[]): Json[] {
  return records.filter((record) => record.isLatest !== false);
}

/**
 * The records in a `data.query` reply.
 *
 * serve answers with `{data: {results: [...]}}`; the SDK's own shape is a map of
 * `columns` and `rows`, and a list of arrays. All three are read, so the app does
 * not depend on which of them this swamp build sends.
 */
export function replyRecords(reply: unknown): Json[] {
  const outer = rec(reply);
  const inner = Object.keys(rec(outer.data)).length > 0 ? rec(outer.data) : outer;
  const raw = Array.isArray(inner.results)
    ? inner.results
    : Array.isArray(inner.rows)
    ? inner.rows
    : Array.isArray(reply)
    ? reply
    : [];
  const columns = Array.isArray(inner.columns) ? inner.columns : [];
  const out: Json[] = [];
  for (const row of raw) {
    if (!Array.isArray(row)) {
      const asObject = rec(row);
      if (Object.keys(asObject).length > 0) out.push(asObject);
      continue;
    }
    if (columns.length !== row.length) continue;
    const mapped: Json = {};
    columns.forEach((column, index) => {
      mapped[str(column)] = row[index];
    });
    out.push(mapped);
  }
  return out;
}

export function endpointOf(value: unknown): Endpoint {
  const entry = rec(value);
  return {
    provider: str(entry.provider),
    baseUrl: str(entry.baseUrl),
    api: str(entry.api),
    models: num(entry.models),
  };
}

/** One host, from a `host` resource. */
export function hostOf(record: Json): HostRow {
  const data = contentOf(record);
  const kind = str(data.kind) || "unknown";
  const endpoints = Array.isArray(data.endpoints)
    ? data.endpoints.map(endpointOf).filter((point) => point.provider !== "")
    : [];
  return {
    machine: str(data.machine),
    kind,
    // A recorded false, or an "unreachable" state, is evidence; a row that
    // omits the flag is not.
    reachable: data.reachable === false ? false : kind !== "unreachable",
    piInstalled: data.piInstalled === true,
    piVersion: str(data.piVersion),
    theme: str(data.theme),
    selectedModel: str(data.selectedModel),
    modelCount: num(data.modelCount),
    providerCount: num(data.providerCount),
    endpoints,
    capturedAt: str(data.capturedAt),
    error: str(data.error),
  };
}

/** One provider probe, from the newest `sync` resource. */
export function probeOf(value: unknown): Probe {
  const row = rec(value);
  return {
    provider: str(row.provider),
    model: str(row.model),
    ok: row.ok === true,
    ms: num(row.ms),
    timedOut: row.timedOut === true,
    error: str(row.error),
  };
}

/** A provider name and every address the fleet points it at. */
export interface Reach {
  provider: string;
  targets: Array<{
    baseUrl: string;
    api: string;
    models: number;
    hosts: string[];
  }>;
  diverged: boolean;
}

export interface Fleet {
  hosts: HostRow[];
  probes: Probe[];
  probeCapturedAt: string;
  capturedAt: string;
}

/** Split one `data.query` reply (or an array of records) into the fleet. */
export function parseFleet(reply: unknown): Fleet {
  const current = latestOnly(replyRecords(reply));
  const hosts = current.filter((record) => specOf(record) === "host")
    .map(hostOf)
    .filter((host) => host.machine !== "")
    .sort((left, right) =>
      left.machine === "local"
        ? -1
        : right.machine === "local"
        ? 1
        : left.machine.localeCompare(right.machine)
    );
  const syncs = current.filter((record) => specOf(record) === "sync")
    .map((record) => contentOf(record))
    .sort((left, right) =>
      str(left.capturedAt).localeCompare(str(right.capturedAt))
    );
  const newest = syncs.at(-1);
  const probes = Array.isArray(newest?.providers)
    ? (newest?.providers ?? []).map(probeOf)
    : [];
  const capturedAt = hosts.map((host) => host.capturedAt).sort().at(-1) ?? "";
  return {
    hosts,
    probes,
    probeCapturedAt: str(newest?.capturedAt),
    capturedAt,
  };
}

/**
 * Every provider, the addresses it is pointed at, and who points there.
 *
 * A provider name alone says nothing: `diverged` is true when the same name
 * resolves to more than one URL, which is the case a name-only view hides.
 */
export function reachability(hosts: HostRow[]): Reach[] {
  const byProvider = new Map<
    string,
    Map<string, { baseUrl: string; api: string; models: number; hosts: string[] }>
  >();
  for (const host of hosts) {
    for (const point of host.endpoints) {
      const targets = byProvider.get(point.provider) ?? new Map();
      byProvider.set(point.provider, targets);
      const key = point.baseUrl || "(no baseUrl)";
      const target = targets.get(key) ?? {
        baseUrl: key,
        api: point.api,
        models: point.models,
        hosts: [],
      };
      targets.set(key, target);
      if (!target.hosts.includes(host.machine)) target.hosts.push(host.machine);
    }
  }
  return [...byProvider.entries()].map(([provider, targets]) => {
    const rows = [...targets.values()].map((target) => ({
      ...target,
      hosts: [...target.hosts].sort(),
    }));
    rows.sort((left, right) =>
      right.hosts.length - left.hosts.length ||
      left.baseUrl.localeCompare(right.baseUrl)
    );
    return { provider, targets: rows, diverged: rows.length > 1 };
  }).sort((left, right) => left.provider.localeCompare(right.provider));
}

/** A host's state as a person reads it, not as the schema spells it. */
export function kindLabel(kind: string): string {
  if (kind === "models") return "pi + models";
  if (kind === "pi-no-models") return "pi, no models";
  if (kind === "no-pi") return "no pi";
  if (kind === "unreachable") return "unreachable";
  return kind || "unknown";
}

/** How long ago a survey read a host, so stale data is visible. */
export function formatAge(iso: string, nowMs: number): string {
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return "";
  const seconds = Math.max(0, Math.round((nowMs - then) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return String(minutes) + "m ago";
  const hours = Math.round(minutes / 60);
  if (hours < 24) return String(hours) + "h ago";
  return String(Math.round(hours / 24)) + "d ago";
}

/** One provider's row in the communications card. */
export interface CommsRow {
  provider: string;
  targets: Reach["targets"];
  diverged: boolean;
  hosts: string[];
  probe: Probe | null;
}

/** A pass beats a failure for the same provider, and a probe is never invented. */
export function bestProbe(probes: Probe[], provider: string): Probe | null {
  const candidates = probes.filter((entry) => entry.provider === provider);
  if (candidates.length === 0) return null;
  return candidates.find((entry) => entry.ok) ?? candidates[0];
}

/**
 * Join what each host points at with what the last sync proved.
 *
 * A provider with a verdict and no host is reported rather than dropped: either
 * the survey could not read that host, or the provider is a leftover.
 */
export function communications(fleet: Fleet): CommsRow[] {
  const rows: CommsRow[] = [];
  const reached = reachability(fleet.hosts);
  const seen = new Set<string>();
  for (const reach of reached) {
    seen.add(reach.provider);
    rows.push({
      provider: reach.provider,
      targets: reach.targets,
      diverged: reach.diverged,
      hosts: [...new Set(reach.targets.flatMap((target) => target.hosts))].sort(),
      probe: bestProbe(fleet.probes, reach.provider),
    });
  }
  for (const probe of fleet.probes) {
    if (seen.has(probe.provider)) continue;
    seen.add(probe.provider);
    rows.push({
      provider: probe.provider,
      targets: [],
      diverged: false,
      hosts: [],
      probe,
    });
  }
  return rows.sort((left, right) => left.provider.localeCompare(right.provider));
}

/** A verdict in words, or what is known instead of one. */
export function verdictLabel(probe: Probe | null): string {
  if (probe === null) return "never checked";
  if (probe.ok) return "answers";
  if (probe.timedOut) return "timed out";
  return "failed";
}

export interface FleetSummary {
  hosts: number;
  installed: number;
  missing: number;
  unreachable: number;
  providers: number;
  models: number;
  diverged: number;
}

/** Counts a person can act on, with the four host states kept apart. */
export function summarise(hosts: HostRow[]): FleetSummary {
  const providers = new Set<string>();
  for (const host of hosts) {
    for (const point of host.endpoints) providers.add(point.provider);
  }
  const local = hosts.filter((host) => host.machine === "local");
  return {
    hosts: hosts.length,
    installed: hosts.filter((host) => host.piInstalled).length,
    missing: hosts.filter((host) => host.reachable && !host.piInstalled).length,
    unreachable: hosts.filter((host) => !host.reachable).length,
    providers: providers.size,
    models: local.length > 0 ? local[0].modelCount : 0,
    diverged: reachability(hosts).filter((reach) => reach.diverged).length,
  };
}

/** An empty fleet is a survey that has not run, not a fleet of zero hosts. */
export function emptyReason(hosts: HostRow[]): string {
  if (hosts.length > 0) return "";
  return "No survey recorded yet: run swamp behavior run pi-config survey.";
}

/** One pi session as the addin counted it. */
export interface UsageSession {
  session: string;
  terminal: string;
  model: string;
  turns: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  costUsd: number;
  lastTurnAt: string;
}

/** One model, summed over every session that used it. */
export interface ModelRow {
  model: string;
  turns: number;
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  sessions: number;
  terminals: string[];
  lastTurnAt: string;
}

export interface UsageSummary {
  capturedAt: string;
  turns: number;
  turnsWithoutUsage: number;
  windowed: boolean;
  sessions: UsageSession[];
  models: ModelRow[];
  totalTokens: number;
  costUsd: number;
}

function sessionOf(value: unknown): UsageSession | null {
  const record = rec(value);
  const session = str(record.session);
  if (session === "") return null;
  return {
    session,
    terminal: str(record.terminal),
    model: str(record.model),
    turns: num(record.turns),
    inputTokens: num(record.inputTokens),
    outputTokens: num(record.outputTokens),
    totalTokens: num(record.totalTokens),
    costUsd: num(record.costUsd),
    lastTurnAt: str(record.lastTurnAt),
  };
}

/** A model string, with a named placeholder rather than a blank cell. */
export function modelLabel(model: string): string {
  return model === "" ? "unrecorded model" : model;
}

/** Fold sessions by model: turns, tokens, cost and when it was last used. */
export function usageByModel(sessions: UsageSession[]): ModelRow[] {
  const byModel = new Map<string, ModelRow>();
  for (const session of sessions) {
    const key = modelLabel(session.model);
    const seen = byModel.get(key) ?? {
      model: key,
      turns: 0,
      totalTokens: 0,
      inputTokens: 0,
      outputTokens: 0,
      costUsd: 0,
      sessions: 0,
      terminals: [],
      lastTurnAt: "",
    };
    seen.turns += session.turns;
    seen.totalTokens += session.totalTokens;
    seen.inputTokens += session.inputTokens;
    seen.outputTokens += session.outputTokens;
    seen.costUsd += session.costUsd;
    seen.sessions += 1;
    if (session.terminal !== "" && !seen.terminals.includes(session.terminal)) {
      seen.terminals.push(session.terminal);
    }
    if (session.lastTurnAt > seen.lastTurnAt) seen.lastTurnAt = session.lastTurnAt;
    byModel.set(key, seen);
  }
  return [...byModel.values()].sort((a, b) => b.totalTokens - a.totalTokens);
}

/** The newest usage fold, or null when the addin has never written one. */
export function parseUsage(reply: unknown): UsageSummary | null {
  const folds = latestOnly(replyRecords(reply))
    .filter((record) => specOf(record) === "usage")
    .map((record) => contentOf(record))
    .sort((left, right) =>
      str(left.capturedAt).localeCompare(str(right.capturedAt))
    );
  const newest = folds.at(-1);
  if (newest === undefined) return null;
  const sessions = (Array.isArray(newest.sessions) ? newest.sessions : [])
    .map(sessionOf)
    .filter((entry): entry is UsageSession => entry !== null);
  const totals = rec(newest.totals);
  return {
    capturedAt: str(newest.capturedAt),
    turns: num(newest.turns),
    turnsWithoutUsage: num(newest.turnsWithoutUsage),
    windowed: newest.windowed === true,
    sessions,
    models: usageByModel(sessions),
    totalTokens: num(totals.totalTokens),
    costUsd: num(totals.costUsd),
  };
}

/** 69876062 becomes 69.9M; nothing is rounded away silently. */
export function compactTokens(value: number): string {
  if (value < 1000) return String(Math.round(value));
  if (value < 1000000) return (value / 1000).toFixed(1) + "k";
  if (value < 1000000000) return (value / 1000000).toFixed(1) + "M";
  return (value / 1000000000).toFixed(2) + "B";
}

/** Dollars as USD text, so no currency symbol has to be escaped anywhere. */
export function money(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0.00 USD";
  if (value < 0.01) return "<0.01 USD";
  return value.toFixed(2) + " USD";
}

