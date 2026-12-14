/**
 * Authoritative provider settings and model placement for pi's models.json.
 *
 * pi_sync unions what every host has, so a model that is moved off a provider
 * is re-added by the union while any host still lists it there. This module
 * declares the settings a person decided on - a provider's baseUrl, and which
 * provider owns which model - and applies them over the union, so the decision
 * survives a sync instead of being undone by it.
 *
 * Pure: no file access, no network, no context. Every decision is a function
 * of its arguments, which is what makes it testable.
 *
 * @module
 */
import type { ModelsConfig, ProviderConfig } from "./pi_sync.ts";
import { providerModels } from "./pi_sync.ts";

/** One model placed on the provider that owns it. */
export interface Placement {
  model: string;
  provider: string;
}

/** A model that left one provider for another. */
export interface Move {
  model: string;
  from: string;
  to: string;
}

/** The settings a person decided on, which the union must not undo. */
export interface DesiredState {
  providers?: Record<string, Record<string, unknown>>;
  placements?: Placement[];
}

const isObject = (value: unknown): boolean =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Parse a declared desired state, refusing anything that is not usable. */
export function parseDesired(raw: string): DesiredState {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    throw new Error("desired state is not valid JSON: " + why);
  }
  if (!isObject(parsed)) {
    throw new Error("desired state must be an object");
  }
  const state = parsed as DesiredState;
  if (state.providers !== undefined && !isObject(state.providers)) {
    throw new Error("desired state providers must be an object");
  }
  if (state.placements !== undefined && !Array.isArray(state.placements)) {
    throw new Error("desired state placements must be an array");
  }
  for (const placement of state.placements ?? []) {
    if (!isObject(placement) || !placement.model || !placement.provider) {
      throw new Error("every placement needs a model and a provider");
    }
  }
  return state;
}

/**
 * Apply the declared settings and placements over a config.
 *
 * Provider fields overwrite what is there. Every placement removes the model
 * from every provider and inserts it on the destination, so the old provider
 * cannot keep a copy that the union would later resurrect. A model nobody
 * carries is reported missing rather than invented, so a typo cannot silently
 * delete; a destination no provider declares is refused for the same reason.
 */
export function applyDesired(
  config: ModelsConfig,
  desired: DesiredState,
): { config: ModelsConfig; moves: Move[]; missing: string[] } {
  const providers = {} as Record<string, ProviderConfig>;
  const models = {} as Record<string, Record<string, Record<string, unknown>>>;
  for (const [name, provider] of Object.entries(config.providers)) {
    providers[name] = { ...provider };
    models[name] = providerModels(provider);
  }
  for (const [name, fields] of Object.entries(desired.providers ?? {})) {
    providers[name] = { ...(providers[name] ?? {}), ...fields };
    models[name] = models[name] ?? {};
  }
  const moves: Move[] = [];
  const missing: string[] = [];
  for (const placement of desired.placements ?? []) {
    const destination = placement.provider;
    if (!providers[destination]) {
      throw new Error("placement names an unknown provider: " + destination);
    }
    let found: Record<string, unknown> | undefined;
    let from = "";
    for (const [name, byId] of Object.entries(models)) {
      if (byId[placement.model]) {
        found = byId[placement.model];
        from = name;
        break;
      }
    }
    if (!found) {
      missing.push(placement.model);
      continue;
    }
    for (const byId of Object.values(models)) {
      delete byId[placement.model];
    }
    models[destination][placement.model] = found;
    if (from !== destination) {
      moves.push({ model: placement.model, from, to: destination });
    }
  }
  for (const [name, byId] of Object.entries(models)) {
    providers[name] = { ...providers[name], models: Object.values(byId) };
  }
  return { config: { ...config, providers }, moves, missing };
}

/**
 * Models a host carries inside a provider the union also has, but that the
 * union does not list there.
 *
 * diffConfig cannot see these: it compares what the union asks for and never
 * what a host has extra, so a model that was moved off a provider would be
 * judged up to date and keep answering from the old host.
 */
export function extraModels(
  host: ModelsConfig,
  merged: ModelsConfig,
): Array<{ provider: string; model: string }> {
  const extra: Array<{ provider: string; model: string }> = [];
  for (const [name, provider] of Object.entries(host.providers)) {
    const target = merged.providers[name];
    if (!target) continue;
    const want = providerModels(target);
    for (const id of Object.keys(providerModels(provider))) {
      if (!want[id]) extra.push({ provider: name, model: id });
    }
  }
  return extra;
}
