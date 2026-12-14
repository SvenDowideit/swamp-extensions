/**
 * Tests for the pure half of `@figy/pi-agent`: parsing, merging and diffing pi
 * configuration. Nothing here touches a host or the filesystem, so it runs
 * anywhere.
 *
 * The host-facing half has its own sibling file, `pi_sync_methods_test.ts`.
 */
import {
  authProviders,
  configView,
  dedupeConflicts,
  diffConfig,
  endpointsOf,
  hashText,
  isUpToDate,
  mergeConfigs,
  parseModelsJson,
  providerModels,
  redactApiKey,
  redactConfig,
  safeName,
} from "./pi_sync.ts";

function assertEquals(actual: unknown, expected: unknown, what = "") {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${what || "value"}: expected ${e}, got ${a}`);
}

function assertThrows(fn: () => unknown, contains: string) {
  try {
    fn();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!message.includes(contains)) {
      throw new Error(
        `expected message to contain "${contains}", got ${message}`,
      );
    }
    return;
  }
  throw new Error("expected a throw, nothing was thrown");
}

const base = () => ({
  $schema: "https://pi.dev/schemas/models.schema.json",
  providers: {
    ollama: {
      baseUrl: "http://p1gen4:11434/v1",
      api: "openai-completions",
      apiKey: "ollama",
      models: [{ id: "ornith:latest", contextWindow: 262144 }],
    },
  },
});

Deno.test("parseModelsJson accepts the real shape and rejects junk", () => {
  const config = parseModelsJson(JSON.stringify(base()));
  assertEquals(Object.keys(config.providers), ["ollama"], "providers");
  assertThrows(() => parseModelsJson("not json"), "not valid JSON");
  assertThrows(() => parseModelsJson("[]"), "must be an object");
  assertThrows(
    () => parseModelsJson('{"providers": []}'),
    "providers must be an object",
  );
});

Deno.test("a host with no providers key is read as having none", () => {
  assertEquals(Object.keys(parseModelsJson("{}").providers), [], "providers");
});

Deno.test("providerModels keys by id and skips entries without one", () => {
  const models = providerModels({
    models: [{ id: "a" }, { id: "b" }, { name: "nameless" }],
  });
  assertEquals(Object.keys(models), ["a", "b"], "ids");
});

Deno.test("endpointsOf lists one endpoint per provider, sorted", () => {
  const rows = endpointsOf({
    providers: {
      zeta: {
        baseUrl: "http://zeta:11434/v1",
        api: "openai-completions",
        models: [{ id: "one" }],
      },
      alpha: { models: [{ id: "two" }, { id: "three" }] },
    },
  });
  assertEquals(rows.length, 2);
  assertEquals(rows[0].provider, "alpha");
  assertEquals(
    rows[0].baseUrl,
    "",
    "a provider with no baseUrl must report empty, not undefined",
  );
  assertEquals(rows[0].models, 2);
  assertEquals(rows[1].provider, "zeta");
  assertEquals(rows[1].baseUrl, "http://zeta:11434/v1");
  assertEquals(rows[1].api, "openai-completions");
});

Deno.test("configView counts providers, models and overrides", () => {
  const view = configView({
    providers: {
      one: { models: [{ id: "a" }, { id: "b" }] },
      two: { models: [{ id: "c" }] },
    },
    modelOverrides: { a: { contextWindow: 1 } },
  });
  assertEquals(view.providers, ["one", "two"], "providers");
  assertEquals(view.models, 3, "models");
  assertEquals(view.overrides, 1, "overrides");
});

Deno.test("literal credentials are redacted, references are kept", () => {
  assertEquals(redactApiKey("$OLLAMA_API_KEY"), "$OLLAMA_API_KEY", "env");
  assertEquals(redactApiKey("!pass show key"), "!pass show key", "command");
  assertEquals(redactApiKey("sk-live-123"), "***", "literal");
  assertEquals(redactApiKey(undefined), "", "absent");
  const redacted = redactConfig({
    providers: { p: { apiKey: "sk-live-123", baseUrl: "http://x" } },
  });
  assertEquals(redacted.providers.p.apiKey, "***", "config apiKey");
  assertEquals(redacted.providers.p.baseUrl, "http://x", "kept baseUrl");
});

Deno.test("merge unions providers and their models", () => {
  const newer = {
    providers: {
      cloud: {
        baseUrl: "https://ollama.com/v1",
        apiKey: "$OLLAMA_API_KEY",
        models: [{ id: "glm-5.3" }],
      },
    },
  };
  const { merged, conflicts } = mergeConfigs([
    { machine: "local", mtimeMs: 1, config: base() },
    { machine: "xeon", mtimeMs: 2, config: newer },
  ]);
  assertEquals(
    Object.keys(merged.providers).sort(),
    ["cloud", "ollama"],
    "union",
  );
  assertEquals(conflicts, [], "no conflict");
  assertEquals(
    merged.$schema,
    "https://pi.dev/schemas/models.schema.json",
    "schema kept",
  );
});

Deno.test("models inside one provider are unioned, not replaced", () => {
  const { merged } = mergeConfigs([
    {
      machine: "local",
      mtimeMs: 1,
      config: { providers: { p: { models: [{ id: "a" }] } } },
    },
    {
      machine: "xeon",
      mtimeMs: 2,
      config: { providers: { p: { models: [{ id: "b" }] } } },
    },
  ]);
  const ids = (merged.providers.p.models ?? []).map((model) => model.id).sort();
  assertEquals(ids, ["a", "b"], "union of models");
});

Deno.test("the newest file wins a conflict and the loser is named", () => {
  const local = {
    providers: { p: { models: [{ id: "a", contextWindow: 1 }] } },
  };
  const remote = {
    providers: { p: { models: [{ id: "a", contextWindow: 2 }] } },
  };
  const { merged, conflicts } = mergeConfigs([
    { machine: "local", mtimeMs: 5, config: local },
    { machine: "xeon", mtimeMs: 9, config: remote },
  ]);
  assertEquals(
    merged.providers.p.models,
    [{ id: "a", contextWindow: 2 }],
    "newest",
  );
  assertEquals(conflicts.length, 1, "one conflict");
  assertEquals(conflicts[0].winner, "xeon", "winner");
  assertEquals(conflicts[0].losers, ["local"], "losers");
});

Deno.test("dedupeConflicts keeps one row per provider/model", () => {
  const rows = dedupeConflicts([
    { provider: "p", model: "a", winner: "xeon", losers: ["local"] },
    { provider: "p", model: "a", winner: "macmini", losers: ["xeon"] },
  ]);
  assertEquals(rows.length, 1, "deduped");
  assertEquals(rows[0].winner, "macmini", "last winner");
  assertEquals(rows[0].losers, ["local", "xeon"], "every loser");
});

Deno.test("diffConfig names what a host lacks and what only it has", () => {
  const host = { providers: { p: { models: [{ id: "a" }] }, mine: {} } };
  const merged = {
    providers: {
      p: { models: [{ id: "a" }, { id: "b" }] },
      q: { models: [{ id: "c" }] },
    },
  };
  const diff = diffConfig(host, merged);
  assertEquals(diff.missingProviders, ["q"], "missing providers");
  assertEquals(
    diff.missingModels,
    [{ provider: "p", model: "b" }],
    "missing models",
  );
  assertEquals(diff.extraProviders, ["mine"], "extra providers");
});

Deno.test("diffConfig reports a definition that differs, not just a missing one", () => {
  const host = {
    providers: {
      p: { baseUrl: "http://a", models: [{ id: "m", contextWindow: 1 }] },
    },
  };
  const merged = {
    providers: {
      p: { baseUrl: "http://b", models: [{ id: "m", contextWindow: 2 }] },
    },
  };
  const diff = diffConfig(host, merged);
  assertEquals(diff.missingProviders, [], "nothing missing");
  assertEquals(diff.missingModels, [], "no model missing");
  assertEquals(diff.changedProviders, ["p"], "provider rewritten");
  assertEquals(
    diff.changedModels,
    [{ provider: "p", model: "m" }],
    "model rewritten",
  );
  assertEquals(isUpToDate(host, merged), false, "not up to date");
});

Deno.test("isUpToDate is false for a stale model definition", () => {
  const merged = {
    providers: { p: { models: [{ id: "a", contextWindow: 2 }] } },
  };
  const stale = {
    providers: { p: { models: [{ id: "a", contextWindow: 1 }] } },
  };
  const same = {
    providers: { p: { models: [{ id: "a", contextWindow: 2 }] } },
  };
  assertEquals(isUpToDate(stale, merged), false, "stale");
  assertEquals(isUpToDate(same, merged), true, "same");
});

Deno.test("a host with an extra provider is not rewritten for that alone", () => {
  const merged = { providers: { p: { models: [{ id: "a" }] } } };
  const host = { providers: { p: { models: [{ id: "a" }] }, localOnly: {} } };
  assertEquals(isUpToDate(host, merged), true, "extra provider is not drift");
});

Deno.test("a host with no models.json is missing the whole union", () => {
  const merged = {
    providers: {
      a: { models: [{ id: "x" }, { id: "y" }] },
      b: { models: [{ id: "z" }] },
    },
  };
  const diff = diffConfig({ providers: {} }, merged);
  assertEquals(diff.missingProviders, ["a", "b"], "every provider");
  // A missing provider implies its models; naming each one under it is noise.
  assertEquals(diff.missingModels, [], "models travel with their provider");
  assertEquals(isUpToDate({ providers: {} }, merged), false, "not current");
});

Deno.test("authProviders lists providers without reading their secrets", () => {
  assertEquals(
    authProviders('{"version":1,"providers":{"openai":{"key":"x"}}}'),
    ["openai"],
    "providers key",
  );
  assertEquals(
    authProviders('{"anthropic":{},"openai":{}}'),
    ["anthropic", "openai"],
    "flat keys",
  );
  assertEquals(authProviders(null), [], "absent");
  assertEquals(authProviders("not json"), [], "junk");
});

Deno.test("safeName is stable and short enough for a resource name", () => {
  assertEquals(safeName("p1gen4.home.org.au"), "p1gen4-home-org-au", "dotted");
  assertEquals(safeName("xeon"), "xeon", "plain");
  assertEquals(safeName("---"), "host", "empty fallback");
});

Deno.test("hashText is stable and distinguishes one byte", async () => {
  const a = await hashText('{"providers":{}}');
  const b = await hashText('{"providers":{}}');
  const c = await hashText('{"providers":{}} ');
  assertEquals(a, b, "stable");
  assertEquals(a === c, false, "different");
  assertEquals(a.length, 64, "sha256 hex");
});
