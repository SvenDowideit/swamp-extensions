/**
 * Tests for the authoritative placement layer: the decisions a union must
 * not undo.
 */
import { applyDesired, extraModels, parseDesired } from "./pi_desired.ts";
import type { ModelsConfig } from "./pi_sync.ts";

function assertEquals(actual: unknown, expected: unknown, what = "") {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(what + ": expected " + b + ", got " + a);
}

function assertThrows(fn: () => unknown, contains: string) {
  try {
    fn();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!message.includes(contains)) {
      throw new Error("expected " + contains + ", got " + message);
    }
    return;
  }
  throw new Error("expected a throw containing " + contains);
}

const config = (
  providers: Record<string, unknown>,
): ModelsConfig => ({ providers } as ModelsConfig);

const ids = (c: ModelsConfig, name: string): string[] =>
  (c.providers[name].models ?? []).map((model) => String(model.id));

Deno.test("a placement moves the model off the provider it was on", () => {
  const before = config({
    ollama: {
      baseUrl: "http://p1:11434/v1",
      models: [{ id: "ornith" }, { id: "ornith-1.5:35b" }],
    },
    "ollama-eieio": { baseUrl: "http://eieio:11434/v1", models: [] },
  });
  const after = applyDesired(before, {
    placements: [{ model: "ornith-1.5:35b", provider: "ollama-eieio" }],
  });
  assertEquals(
    ids(after.config, "ollama"),
    ["ornith"],
    "source keeps the rest",
  );
  assertEquals(
    ids(after.config, "ollama-eieio"),
    ["ornith-1.5:35b"],
    "destination owns it",
  );
  assertEquals(after.moves, [{
    model: "ornith-1.5:35b",
    from: "ollama",
    to: "ollama-eieio",
  }], "the move is reported");
});

Deno.test("declared provider settings overwrite and keep the rest", () => {
  const before = config({
    ollama: { baseUrl: "http://p1gen4:11434/v1", api: "openai-completions" },
  });
  const after = applyDesired(before, {
    providers: { ollama: { baseUrl: "http://eieio:11434/v1" } },
  });
  assertEquals(
    after.config.providers.ollama.baseUrl,
    "http://eieio:11434/v1",
    "baseUrl replaced",
  );
  assertEquals(
    after.config.providers.ollama.api,
    "openai-completions",
    "api kept",
  );
});

Deno.test("a model nobody carries is reported, not invented", () => {
  const after = applyDesired(
    config({ ollama: { models: [{ id: "ornith" }] } }),
    { placements: [{ model: "qwen3.8:latest", provider: "ollama" }] },
  );
  assertEquals(after.missing, ["qwen3.8:latest"], "missing");
  assertEquals(ids(after.config, "ollama"), ["ornith"], "nothing added");
});

Deno.test("a placement onto an undeclared provider is refused", () => {
  assertThrows(
    () =>
      applyDesired(
        config({ ollama: { models: [{ id: "ornith" }] } }),
        { placements: [{ model: "ornith", provider: "nowhere" }] },
      ),
    "unknown provider",
  );
});

Deno.test("extraModels sees a model the union does not list there", () => {
  const host = config({
    ollama: { models: [{ id: "ornith" }, { id: "qwen3.8:latest" }] },
  });
  const merged = config({ ollama: { models: [{ id: "ornith" }] } });
  assertEquals(
    extraModels(host, merged),
    [{ provider: "ollama", model: "qwen3.8:latest" }],
    "stale model found",
  );
  assertEquals(extraModels(merged, merged), [], "identical is clean");
});

Deno.test("parseDesired reads a declared state", () => {
  const state = parseDesired(
    JSON.stringify({
      providers: { ollama: { baseUrl: "http://p1gen4:11434/v1" } },
      placements: [{ model: "ornith", provider: "ollama-eieio" }],
    }),
  );
  assertEquals(
    Object.keys(state.providers ?? {}),
    ["ollama"],
    "providers kept",
  );
  assertEquals(state.placements?.length, 1, "one placement");
});

Deno.test("parseDesired accepts an empty state", () => {
  assertEquals(parseDesired("{}"), {}, "nothing declared");
});

Deno.test("parseDesired refuses what it cannot use", () => {
  assertThrows(() => parseDesired("not json"), "not valid JSON");
  assertThrows(() => parseDesired("[]"), "must be an object");
  assertThrows(
    () => parseDesired('{"providers": []}'),
    "providers must be an object",
  );
  assertThrows(
    () => parseDesired('{"placements": {}}'),
    "placements must be an array",
  );
  assertThrows(
    () => parseDesired('{"placements": [{"model": "ornith"}]}'),
    "needs a model and a provider",
  );
});
