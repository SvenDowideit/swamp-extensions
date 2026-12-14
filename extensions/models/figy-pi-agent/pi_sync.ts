/**
 * `@figy/pi-agent` — keep every host's pi configuration identical.
 *
 * pi keeps providers and custom models in `<agentDir>/models.json`, credentials
 * in `auth.json`, and the theme choice in `settings.json`. This model reads
 * `models.json` from every host it can reach, unions the providers, the models
 * inside each provider and the model overrides, and writes the union back to
 * every host whose file differs. It never reads or writes credentials as data:
 * `auth.json` is inspected only to list which providers a host can use, and a
 * literal `apiKey` is redacted before it reaches a report.
 *
 * It does not reimplement pi's installer or the theme file. Everything that
 * installs, upgrades or themes pi is delegated to `@svendowideit/pi-agent`
 * through `context.runModel`, and every cross-host file access goes through
 * `@svendowideit/herdr-core`'s `file-read` and `file-write`.
 *
 * @module
 */
/** The model type. */
export const EXT_TYPE = "@figy/pi-agent";
/** The extension version; keep in step with manifest.yaml. */
export const EXT_VERSION = "2026.12.14.4";

/** A provider entry as pi writes it in models.json. */
export interface ProviderConfig {
  name?: string;
  baseUrl?: string;
  api?: string;
  apiKey?: string;
  models?: Array<Record<string, unknown>>;
  [key: string]: unknown;
}

/** models.json, as far as this model cares about it. */
export interface ModelsConfig {
  providers: Record<string, ProviderConfig>;
  modelOverrides?: Record<string, unknown>;
  [key: string]: unknown;
}

/** One host's file, with the timestamp that decides a conflict. */
export interface Source {
  machine: string;
  mtimeMs: number;
  config: ModelsConfig;
}

/** A definition two hosts disagree about. */
export interface Conflict {
  provider: string;
  model: string;
  winner: string;
  losers: string[];
}

const text = (value: unknown): string => typeof value === "string" ? value : "";

/** Parse models.json, refusing anything that is not the shape pi reads. */
export function parseModelsJson(raw: string): ModelsConfig {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(
      `models.json is not valid JSON: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("models.json must be an object with a providers key");
  }
  const config = parsed as ModelsConfig;
  const providers = config.providers ?? {};
  if (typeof providers !== "object" || Array.isArray(providers)) {
    throw new Error("models.json providers must be an object");
  }
  return { ...config, providers };
}

/** A provider's models keyed by id, so two lists can be unioned. */
export function providerModels(
  provider: ProviderConfig,
): Record<string, Record<string, unknown>> {
  const by = {} as Record<string, Record<string, unknown>>;
  for (const model of Array.isArray(provider.models) ? provider.models : []) {
    if (typeof model !== "object" || model === null) continue;
    const id = text((model as Record<string, unknown>).id);
    if (id) by[id] = model as Record<string, unknown>;
  }
  return by;
}

/** What a host has, in the shape the report prints. */
export function configView(config: ModelsConfig): {
  providers: string[];
  models: number;
  overrides: number;
} {
  const providers = Object.keys(config.providers).sort();
  let models = 0;
  for (const provider of Object.values(config.providers)) {
    models += Object.keys(providerModels(provider)).length;
  }
  const overrides = config.modelOverrides &&
      typeof config.modelOverrides === "object"
    ? Object.keys(config.modelOverrides).length
    : 0;
  return { providers, models, overrides };
}

/** One provider endpoint a host's pi would call. */
export interface ProviderEndpoint {
  provider: string;
  baseUrl: string;
  api: string;
  models: number;
}

/**
 * Every endpoint a host's pi would call, one row per provider.
 *
 * `baseUrl` is the address pi actually sends requests to, so this list is the
 * fleet's communication surface. Two hosts that name the same provider but
 * point it at different URLs are talking to different servers, and a report
 * that showed only the provider names would call them a match.
 */
export function endpointsOf(config: ModelsConfig): ProviderEndpoint[] {
  const rows: ProviderEndpoint[] = [];
  for (const name of Object.keys(config.providers).sort()) {
    const provider = config.providers[name];
    rows.push({
      provider: name,
      baseUrl: text(provider.baseUrl),
      api: text(provider.api),
      models: Object.keys(providerModels(provider)).length,
    });
  }
  return rows;
}

/** Redact a credential, keeping the references pi resolves at request time. */
export function redactApiKey(value: unknown): string {
  const key = text(value);
  if (!key) return "";
  if (key.startsWith("$") || key.startsWith("!")) return key;
  return "***";
}

/** The same providers and models, with every literal credential masked. */
export function redactConfig(config: ModelsConfig): ModelsConfig {
  const providers = {} as Record<string, ProviderConfig>;
  for (const [name, provider] of Object.entries(config.providers)) {
    providers[name] = { ...provider, apiKey: redactApiKey(provider.apiKey) };
  }
  return { ...config, providers };
}

const canonical = (value: unknown): string => {
  const sort = (input: unknown): unknown => {
    if (Array.isArray(input)) return input.map(sort);
    if (typeof input === "object" && input !== null) {
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(input as Record<string, unknown>).sort()) {
        out[key] = sort((input as Record<string, unknown>)[key]);
      }
      return out;
    }
    return input;
  };
  return JSON.stringify(sort(value));
};

/**
 * Union the providers, their models and the overrides of every host.
 *
 * Sources are applied oldest first, so the newest file wins a conflict - the
 * machine where the experiment happened last is the one that decides. Nothing
 * is deleted here: a host that has a provider nobody else has keeps it unless
 * the caller prunes.
 */
export function mergeConfigs(sources: Source[]): {
  merged: ModelsConfig;
  conflicts: Conflict[];
} {
  // Oldest first, so the newest file decides a conflict. herdr-core reports no
  // mtime for another machine's file - its capturedAt is when we read it - so
  // ties are broken by machine name to keep a run reproducible instead of
  // leaving it to iteration order.
  const ordered = [...sources].sort((a, b) =>
    a.mtimeMs === b.mtimeMs
      ? a.machine.localeCompare(b.machine)
      : a.mtimeMs - b.mtimeMs
  );
  const merged: ModelsConfig = { providers: {} };
  const overrides: Record<string, unknown> = {};
  const seen = new Map<string, { machine: string; json: string }>();
  const conflicts: Conflict[] = [];
  let schema = "";

  for (const source of ordered) {
    if (!schema && text(source.config.$schema)) {
      schema = text(source.config.$schema);
    }
    for (const [name, provider] of Object.entries(source.config.providers)) {
      const existing = merged.providers[name];
      const incomingModels = providerModels(provider);
      if (!existing) {
        merged.providers[name] = { ...provider };
        for (const [id, model] of Object.entries(incomingModels)) {
          seen.set(`${name}\u0000${id}`, {
            machine: source.machine,
            json: canonical(model),
          });
        }
        continue;
      }
      // Provider-level fields: newest wins, but keep everything both have.
      const combined: ProviderConfig = { ...existing, ...provider };
      const models: Record<string, Record<string, unknown>> = {
        ...providerModels(existing),
      };
      for (const [id, model] of Object.entries(incomingModels)) {
        const key = `${name}\u0000${id}`;
        const before = seen.get(key);
        const json = canonical(model);
        if (before && before.json !== json) {
          conflicts.push({
            provider: name,
            model: id,
            winner: source.machine,
            losers: [before.machine],
          });
        }
        seen.set(key, { machine: source.machine, json });
        models[id] = model;
      }
      combined.models = Object.values(models);
      merged.providers[name] = combined;
    }
    if (
      source.config.modelOverrides &&
      typeof source.config.modelOverrides === "object"
    ) {
      Object.assign(overrides, source.config.modelOverrides);
    }
  }

  if (Object.keys(overrides).length > 0) merged.modelOverrides = overrides;
  if (schema) merged.$schema = schema;
  return { merged, conflicts: dedupeConflicts(conflicts) };
}

/** One conflict per provider/model, with every loser named once. */
export function dedupeConflicts(conflicts: Conflict[]): Conflict[] {
  const by = new Map<string, Conflict>();
  for (const conflict of conflicts) {
    const key = `${conflict.provider}\u0000${conflict.model}`;
    const existing = by.get(key);
    if (!existing) {
      by.set(key, { ...conflict, losers: [...conflict.losers] });
      continue;
    }
    existing.winner = conflict.winner;
    for (const loser of conflict.losers) {
      if (!existing.losers.includes(loser)) existing.losers.push(loser);
    }
  }
  return [...by.values()];
}

/** A provider's own fields, without its model list. */
export function providerFields(
  provider: ProviderConfig,
): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(provider)) {
    if (key !== "models") fields[key] = value;
  }
  return fields;
}

/**
 * Everything one host would gain or have rewritten, against the union.
 *
 * `missing` is what the host lacks; `changed` is what the host has but defines
 * differently - a different baseUrl, api or model field. Without the second
 * kind a host could report "would write" and give no reason, which is exactly
 * what a dry run must never do.
 */
export function diffConfig(
  host: ModelsConfig,
  merged: ModelsConfig,
): {
  missingProviders: string[];
  missingModels: Array<{ provider: string; model: string }>;
  extraProviders: string[];
  changedProviders: string[];
  changedModels: Array<{ provider: string; model: string }>;
} {
  const missingProviders: string[] = [];
  const missingModels: Array<{ provider: string; model: string }> = [];
  const changedProviders: string[] = [];
  const changedModels: Array<{ provider: string; model: string }> = [];
  for (const [name, provider] of Object.entries(merged.providers)) {
    const mine = host.providers[name];
    if (!mine) {
      missingProviders.push(name);
      continue;
    }
    if (
      canonical(providerFields(mine)) !== canonical(providerFields(provider))
    ) {
      changedProviders.push(name);
    }
    const have = providerModels(mine);
    for (const [id, model] of Object.entries(providerModels(provider))) {
      if (!have[id]) {
        missingModels.push({ provider: name, model: id });
      } else if (canonical(have[id]) !== canonical(model)) {
        changedModels.push({ provider: name, model: id });
      }
    }
  }
  const extraProviders = Object.keys(host.providers)
    .filter((name) => !merged.providers[name])
    .sort();
  return {
    missingProviders,
    missingModels,
    extraProviders,
    changedProviders,
    changedModels,
  };
}

/** Whether writing the union would change a host's file at all. */
export function isUpToDate(host: ModelsConfig, merged: ModelsConfig): boolean {
  const diff = diffConfig(host, merged);
  // A host may carry providers the union does not; that is not a difference
  // this method repairs, so it does not make the host stale.
  return !(
    diff.missingProviders.length ||
    diff.missingModels.length ||
    diff.changedProviders.length ||
    diff.changedModels.length
  );
}

/** Provider names a host's auth.json covers, without reading any secret. */
export function authProviders(raw: string | null): string[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (typeof parsed !== "object" || parsed === null) return [];
  const record = parsed as Record<string, unknown>;
  const providers = typeof record.providers === "object" && record.providers
    ? Object.keys(record.providers as Record<string, unknown>)
    : Object.keys(record).filter((key) => key !== "version");
  return providers.sort();
}

/** A resource-safe resource name. */
export function safeName(value: string): string {
  const name = value.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  return (name || "host").slice(0, 64);
}

/** SHA-256 of a file's text, so an unchanged host is detected not guessed. */
export async function hashText(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/** The part of swamp's method context this model uses. */
export interface MethodContext {
  globalArgs: {
    herdrModel: string;
    piModel: string;
    agentDir: string;
    remoteRepo?: string;
    channel?: string;
    swampBin?: string;
  };
  logger?: {
    info: (msg: string, props?: Record<string, unknown>) => void;
    warn: (msg: string, props?: Record<string, unknown>) => void;
  };
  writeResource: (
    specName: string,
    name: string,
    data: Record<string, unknown>,
  ) => Promise<{ name: string }>;
  queryData?: (
    predicate: string,
    select?: string,
  ) => Promise<Array<Record<string, unknown>>>;
  runModel?: (options: {
    modelType?: string;
    definition?: string;
    name?: string;
    method: string;
    arguments?: Record<string, unknown>;
  }) => Promise<
    | { ok: true; resources: Array<{ name: string; specName?: string }> }
    | { ok: false; error: { message: string } }
  >;
  readModelData?: (
    modelName: string,
    specName?: string,
  ) => Promise<Array<{ content?: unknown; version?: number }>>;
}
