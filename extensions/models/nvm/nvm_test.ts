/**
 * Model-level tests for `@svendowideit/nvm`: the declared surface (type,
 * version, methods, upgrade chain, resource schemas) and the behaviour that can
 * be proven without touching nvm or the network — schema-valid state snapshots
 * for both platforms, the policy check, and the input validation that stops a
 * destructive or ambiguous call before it does anything.
 *
 * @module
 */
import { assertEquals, assertRejects } from "jsr:@std/assert@1";
import { model } from "./nvm.ts";

/** A context that records what a method wrote instead of storing it. */
interface RecordedWrite {
  spec: string;
  name: string;
  data: Record<string, unknown>;
}

type Execute = typeof model.methods.status.execute;
type Ctx = Parameters<Execute>[1];

type AnyExecute = (
  args: unknown,
  ctx: Ctx,
) => Promise<{ dataHandles: Array<{ name: string }> }>;

function fakeContext(globalArgs: Record<string, unknown> = {}): {
  ctx: Ctx;
  writes: RecordedWrite[];
} {
  const writes: RecordedWrite[] = [];
  const parsed = model.globalArguments.parse(globalArgs);
  const ctx = {
    globalArgs: parsed,
    definition: { id: "test", name: "nvm", version: model.version },
    logger: { info: () => {}, warn: () => {} },
    writeResource: (spec: string, name: string, data: unknown) => {
      writes.push({ spec, name, data: data as Record<string, unknown> });
      return Promise.resolve({ name });
    },
  } as unknown as Ctx;
  return { ctx, writes };
}

Deno.test("the model declares its type, version and methods", () => {
  assertEquals(model.type, "@svendowideit/nvm");
  assertEquals(model.version, "2026.12.13.1");
  assertEquals(Object.keys(model.methods).sort(), [
    "install",
    "resolve",
    "shell",
    "status",
    "sync",
    "uninstall",
    "use",
  ]);
  assertEquals(Object.keys(model.resources).sort(), [
    "node",
    "nvmInstall",
    "resolved",
    "shellConfig",
    "state",
    "sync",
  ]);
});

Deno.test("the upgrade chain terminates at the model version", () => {
  const versions = model.upgrades.map((u) => u.toVersion);
  assertEquals(versions[versions.length - 1], model.version);
  // The oldest entry is the only one that needs upgradeAttributes.
  assertEquals(typeof model.upgrades[0].upgradeAttributes, "function");
});

Deno.test("method arguments parse to safe defaults", () => {
  const sync = model.methods.sync.arguments.parse({});
  assertEquals(sync.specs, []);
  assertEquals(sync.prune, false);
  assertEquals(sync.dryRun, false);
  assertEquals(sync.force, false);
  assertEquals(sync.setDefault, "");
  const use = model.methods.use.arguments.parse({});
  assertEquals(use.spec, "lts");
  const status = model.methods.status.arguments.parse({});
  assertEquals(status.refreshRemote, false);
});

Deno.test("the platform check passes on this host and rejects a bad override", () => {
  const check = model.checks["supported-platform"];
  const ok = check.execute({ globalArgs: model.globalArguments.parse({}) });
  assertEquals(ok.pass, true);

  const badOs = check.execute({
    globalArgs: model.globalArguments.parse({ os: "plan9" }),
  });
  assertEquals(badOs.pass, false);
  assertEquals(
    (badOs.errors ?? []).some((e) => e.includes("os must be one of")),
    true,
  );

  const badUrl = check.execute({
    globalArgs: model.globalArguments.parse({
      indexUrl: "http://example.test",
    }),
  });
  assertEquals(badUrl.pass, false);
});

Deno.test("status writes a schema-valid snapshot for windows without running it", async () => {
  const { ctx, writes } = fakeContext({ os: "windows", nvmDir: "C:\\nvm" });
  const execute = model.methods.status.execute as unknown as AnyExecute;
  await execute({ refreshRemote: false }, ctx);
  const state = writes.find((w) => w.spec === "state");
  assertEquals(state !== undefined, true);
  const parsed = model.resources.state.schema.parse(state!.data);
  assertEquals(parsed.os, "windows");
  assertEquals(parsed.overridden, true);
  assertEquals(parsed.nvm.dir, "C:\\nvm");
  // A Windows plan must never claim a POSIX executable.
  assertEquals(parsed.nvm.executable.endsWith("nvm.exe"), true);
});

Deno.test("status writes a schema-valid snapshot for linux", async () => {
  const { ctx, writes } = fakeContext({ os: "linux" });
  const execute = model.methods.status.execute as unknown as AnyExecute;
  await execute({ refreshRemote: false }, ctx);
  const state = writes.find((w) => w.spec === "state");
  assertEquals(state !== undefined, true);
  const parsed = model.resources.state.schema.parse(state!.data);
  assertEquals(parsed.os, "linux");
  assertEquals(parsed.nvm.executable.endsWith("nvm.sh"), true);
  assertEquals(Array.isArray(parsed.node.installed), true);
});

Deno.test("sync refuses an empty request before it touches anything", async () => {
  const { ctx } = fakeContext();
  const execute = model.methods.sync.execute as unknown as AnyExecute;
  await assertRejects(
    () => execute({ specs: [] }, ctx),
    Error,
    "at least one spec",
  );
});

Deno.test("uninstall refuses specs so a series cannot be removed", async () => {
  const { ctx } = fakeContext();
  const execute = model.methods.uninstall.execute as unknown as AnyExecute;
  await assertRejects(
    () => execute({ versions: ["22"] }, ctx),
    Error,
    "not an exact version",
  );
  await assertRejects(
    () => execute({ versions: [] }, ctx),
    Error,
    "at least one version",
  );
});
