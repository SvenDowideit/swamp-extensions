/**
 * Tests for the pi plugin installer/gate.
 *
 * @module
 */
import { assert, assertEquals } from "jsr:@std/assert@1";
import { join } from "node:path";
import {
  addinVersionOf,
  EXT_VERSION,
  type GlobalArgs,
  guardPathFor,
  MANAGED_MARKER,
  model,
  nodeBinCandidates,
  pathsFor,
  piEnvFor,
  scopeConflict,
  type SessionUsage,
  summariseUsage,
  UNKNOWN_USAGE,
  usageWindow,
} from "./swamp_ide_pi_plugin.ts";

function args(overrides: Partial<GlobalArgs> = {}): GlobalArgs {
  return {
    piBin: "pi",
    scope: "project",
    projectDir: "/tmp/swamp-ide-project",
    force: false,
    ...overrides,
  };
}

Deno.test("node candidates prefer pi's own node, then nvm newest first", () => {
  const root = Deno.makeTempDirSync({ prefix: "pi-plugin-nodes-" });
  try {
    for (const version of ["v16.14.0", "v24.14.1", "v22.22.2"]) {
      Deno.mkdirSync(join(root, ".nvm", "versions", "node", version, "bin"), {
        recursive: true,
      });
    }
    const dirs = nodeBinCandidates(root);
    assertEquals(
      dirs[0],
      join(root, ".local", "share", "pi-node", "current", "bin"),
      "pi's own node is tried first",
    );
    assertEquals(
      dirs[1],
      join(root, ".nvm", "versions", "node", "v24.14.1", "bin"),
    );
    assertEquals(
      dirs[2],
      join(root, ".nvm", "versions", "node", "v22.22.2", "bin"),
    );
    assertEquals(dirs.includes("/usr/bin"), true);
  } finally {
    Deno.removeSync(root, { recursive: true });
  }
});

Deno.test("the pi environment keeps the caller's PATH without duplicating it", () => {
  const env = piEnvFor("/home/nobody", "/usr/bin:/bin:/usr/bin");
  const parts = env.PATH.split(":");
  assertEquals(parts.filter((part) => part === "/usr/bin").length, 1);
  assertEquals(parts[parts.length - 1], "/bin");
});

Deno.test("the bundled addin declares the model's version", async () => {
  const source = await Deno.readTextFile(
    new URL("./pi/swamp-ide.ts", import.meta.url),
  );
  assertEquals(addinVersionOf(source), EXT_VERSION);
  assertEquals(model.version, EXT_VERSION);
});

Deno.test("addinVersionOf reads the constant and nothing else", () => {
  assertEquals(
    addinVersionOf('const ADDIN_VERSION = "2026.01.02.3";'),
    "2026.01.02.3",
  );
  assertEquals(addinVersionOf("export default function pi() {}"), "");
  assertEquals(addinVersionOf("const ADDIN_VERSION = 'x';"), "");
});

Deno.test("summariseUsage folds each session's turns and tokens", () => {
  const rows = summariseUsage([
    {
      kind: "turn",
      session: "s1",
      target: "t13",
      model: "claude",
      ts: "2026-11-29T01:00:00.000Z",
      usage: {
        input: 100,
        output: 20,
        cacheRead: 5,
        cacheWrite: 1,
        totalTokens: 126,
        costUsd: 0.5,
      },
    },
    {
      kind: "turn",
      session: "s1",
      target: "t13",
      model: "claude",
      ts: "2026-11-29T02:00:00.000Z",
      usage: { input: 50, totalTokens: 50, costUsd: 0.25 },
    },
    { kind: "startup", session: "s2" },
    { kind: "turn", session: "s2", ts: "2026-11-29T03:00:00.000Z" },
  ]);
  assertEquals(rows.length, 2);
  const [first, second] = rows as [SessionUsage, SessionUsage];
  assertEquals(first.session, "s1");
  assertEquals(first.turns, 2);
  assertEquals(first.inputTokens, 150);
  assertEquals(first.outputTokens, 20);
  assertEquals(first.cacheReadTokens, 5);
  assertEquals(first.cacheWriteTokens, 1);
  assertEquals(first.totalTokens, 176);
  assertEquals(first.costUsd, 0.75);
  assertEquals(first.terminal, "t13");
  assertEquals(first.model, "claude");
  assertEquals(first.firstTurnAt, "2026-11-29T01:00:00.000Z");
  assertEquals(first.lastTurnAt, "2026-11-29T02:00:00.000Z");
  // An event with no usage is still a turn, counted with zero tokens.
  assertEquals(second.session, "s2");
  assertEquals(second.turns, 1);
  assertEquals(second.totalTokens, 0);
});

Deno.test("summariseUsage ignores events that name no session", () => {
  assertEquals(summariseUsage([{ kind: "turn" }]), []);
  assertEquals(summariseUsage([]), []);
});

Deno.test("the unknown list names what pi does not expose", () => {
  const joined = UNKNOWN_USAGE.join(" ");
  for (const word of ["%context", "message count", "cpu and memory"]) {
    assert(joined.includes(word), `missing ${word}`);
  }
});

Deno.test("project paths live under .pi", () => {
  const paths = pathsFor(args(), "project");
  assertEquals(
    paths.path,
    "/tmp/swamp-ide-project/.pi/extensions/swamp-ide.ts",
  );
  assertEquals(paths.markerDir, "/tmp/swamp-ide-project/.pi/swamp-ide");
});

Deno.test("global paths live under ~/.pi/agent", () => {
  const paths = pathsFor(args({ scope: "global" }), "global");
  assert(paths.path.endsWith("/.pi/agent/extensions/swamp-ide.ts"));
  assert(paths.markerDir.endsWith("/.pi/agent/swamp-ide"));
});

Deno.test("the guard is always installed globally", () => {
  assert(guardPathFor().endsWith("/.pi/agent/extensions/swamp-ide-guard.ts"));
});

Deno.test("the managed marker is stable", () => {
  assertEquals(MANAGED_MARKER, "Managed by @svendowideit/swamp-ide-pi-plugin");
});

Deno.test("usageWindow keeps the last limit and says the log was cut", () => {
  const lines = ["a", "b", "c", "d"];
  assertEquals(usageWindow(lines, 2), { window: ["c", "d"], windowed: true });
  assertEquals(usageWindow(lines, 0), { window: lines, windowed: false });
  assertEquals(usageWindow(lines, 99), { window: lines, windowed: false });
  assertEquals(usageWindow([], 2), { window: [], windowed: false });
});

Deno.test("a project install refuses when a global install is managed", () => {
  const conflict = scopeConflict(
    "project",
    "/p/.pi/extensions/swamp-ide.ts",
    "/h/.pi/agent/extensions/swamp-ide.ts",
    `// ${MANAGED_MARKER}.\nexport default function pi() {}\n`,
  );
  assert(conflict.includes("/h/.pi/agent/extensions/swamp-ide.ts"));
  assert(conflict.includes("two swamp_ide tools"));
  assert(conflict.includes("--input scope=global"));
  assert(conflict.includes("uninstall"));
});

Deno.test("a project install is allowed over an unmanaged global file", () => {
  assertEquals(
    scopeConflict(
      "project",
      "/p/.pi/extensions/swamp-ide.ts",
      "/h/.pi/agent/extensions/swamp-ide.ts",
      "export default function mine() {}\n",
    ),
    "",
  );
  assertEquals(
    scopeConflict(
      "project",
      "/p/.pi/extensions/swamp-ide.ts",
      "/h/.pi/agent/extensions/swamp-ide.ts",
      null,
    ),
    "",
  );
});

Deno.test("a global install is never blocked: it retires the project copy", () => {
  assertEquals(
    scopeConflict(
      "global",
      "/h/.pi/agent/extensions/swamp-ide.ts",
      "/p/.pi/extensions/swamp-ide.ts",
      `// ${MANAGED_MARKER}.\n`,
    ),
    "",
  );
});

Deno.test("one path is never a conflict with itself", () => {
  assertEquals(
    scopeConflict(
      "project",
      "/h/.pi/agent/extensions/swamp-ide.ts",
      "/h/.pi/agent/extensions/swamp-ide.ts",
      `// ${MANAGED_MARKER}.\n`,
    ),
    "",
  );
});

Deno.test("model exposes install, set, uninstall, usage and status", () => {
  assertEquals(model.type, "@svendowideit/swamp-ide-pi-plugin");
  assertEquals(
    Object.keys(model.methods).sort(),
    ["install", "set", "status", "uninstall", "usage"],
  );
});
