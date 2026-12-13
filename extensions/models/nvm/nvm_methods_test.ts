/**
 * Execute-level tests for the `@svendowideit/nvm` methods.
 *
 * These drive the real `execute` functions: the filesystem is pointed at a temp
 * directory (so a "machine" with nvm, installed versions and a default alias
 * can be built per test), and `withMockedCommand` stands in for `git` and
 * `bash`, so what a run would do is asserted without spawning anything or
 * touching the real ~/.nvm. Every fixture is removed in a `finally`.
 *
 * @module
 */
import {
  assertEquals,
  assertRejects,
  assertStringIncludes,
} from "jsr:@std/assert@1";
import { withMockedCommand } from "jsr:@swamp-club/swamp-testing@^0.3.0";
import { model } from "./nvm.ts";

/** A release index small enough to reason about, newest first. */
const INDEX = [
  { version: "v26.15.0", date: "2026-12-01", lts: "Lithium", security: false },
  { version: "v22.24.0", date: "2026-12-07", lts: "Jod", security: false },
  { version: "v22.22.2", date: "2025-01-01", lts: "Jod", security: true },
  { version: "v18.20.8", date: "2025-01-01", lts: "Hydrogen", security: false },
];

/** Join path segments for the temp fixtures (POSIX-only tests). */
function p(...parts: string[]): string {
  return parts.join("/");
}

interface RecordedWrite {
  spec: string;
  name: string;
  data: Record<string, unknown>;
}

type Execute = typeof model.methods.status.execute;
type Ctx = Parameters<Execute>[1];

interface FixtureOptions {
  /** The nvm version installed in the fixture, or "" for a bare machine. */
  nvmVersion?: string;
  /** Node.js versions present under <nvmDir>/versions/node. */
  installed?: string[];
  /** Contents of <nvmDir>/alias/default. */
  defaultAlias?: string;
  /** Global argument overrides. */
  globals?: Record<string, unknown>;
}

interface Fixture {
  root: string;
  nvmDir: string;
  cacheDir: string;
  profile: string;
  ctx: Ctx;
  writes: RecordedWrite[];
}

/** Build a temp "machine" plus a context that records what a method writes. */
async function makeFixture(options: FixtureOptions = {}): Promise<Fixture> {
  const root = await Deno.makeTempDir({ prefix: "swamp-nvm-test-" });
  const nvmDir = p(root, ".nvm");
  const cacheDir = p(root, "cache");
  const profile = p(root, ".bashrc");
  await Deno.mkdir(cacheDir, { recursive: true });
  // Seed the index cache so a run costs no network.
  await Deno.writeTextFile(
    p(cacheDir, "node-index.json"),
    JSON.stringify({ fetchedAt: new Date().toISOString(), releases: INDEX }),
  );
  const nvmVersion = options.nvmVersion ?? "0.42.0";
  if (nvmVersion !== "") {
    await Deno.mkdir(nvmDir, { recursive: true });
    await Deno.writeTextFile(p(nvmDir, "nvm.sh"), "# mock nvm\n");
    await Deno.writeTextFile(
      p(nvmDir, "package.json"),
      JSON.stringify({ name: "nvm", version: nvmVersion }),
    );
  }
  for (const version of options.installed ?? []) {
    await Deno.mkdir(p(nvmDir, "versions", "node", "v" + version), {
      recursive: true,
    });
  }
  if (options.defaultAlias) {
    await Deno.mkdir(p(nvmDir, "alias"), { recursive: true });
    await Deno.writeTextFile(
      p(nvmDir, "alias", "default"),
      options.defaultAlias,
    );
  }
  const writes: RecordedWrite[] = [];
  const globalArgs = model.globalArguments.parse({
    nvmDir,
    cacheDir,
    profileFiles: [profile],
    ...options.globals,
  });
  const ctx = {
    globalArgs,
    definition: { id: "test", name: "nvm", version: model.version },
    logger: { info: () => {}, warn: () => {} },
    writeResource: (spec: string, name: string, data: unknown) => {
      writes.push({ spec, name, data: data as Record<string, unknown> });
      return Promise.resolve({ name });
    },
  } as unknown as Ctx;
  return { root, nvmDir, cacheDir, profile, ctx, writes };
}

/** Run a test body against a fixture, always removing the temp tree. */
async function withFixture(
  options: FixtureOptions,
  body: (fixture: Fixture) => Promise<unknown>,
): Promise<void> {
  const fixture = await makeFixture(options);
  try {
    await body(fixture);
  } finally {
    await Deno.remove(fixture.root, { recursive: true }).catch(() => {});
  }
}

/** The record a method wrote for one spec name, or undefined. */
function record(
  writes: RecordedWrite[],
  spec: string,
): Record<string, unknown> | undefined {
  return writes.find((w) => w.spec === spec)?.data;
}

type MockReturn = { stdout?: string; code?: number };

interface MockCall {
  args: string[];
}

/**
 * Run a body with `git` and `bash` mocked, recording every argv. Routing is by
 * argv alone, so a test asserts on what nvm was told to do, not on a fake.
 */
async function withCommands(
  route: (args: string[]) => MockReturn,
  body: () => Promise<unknown>,
): Promise<MockCall[]> {
  const { calls } = await withMockedCommand(
    (_cmd: string, args: string[]) => {
      const out = route(args);
      return { stdout: out.stdout ?? "", code: out.code ?? 0 };
    },
    body,
  );
  return calls as MockCall[];
}

/** The shell script of every `bash -c` call, in order. */
function scriptsOf(calls: MockCall[]): string[] {
  return calls.filter((c) => c.args[0] === "-c").map((c) => c.args[1]);
}

Deno.test("install clones the pinned nvm tag and writes the shell block", async () => {
  await withFixture({ nvmVersion: "" }, async (fixture) => {
    const calls = await withCommands(
      (args) => {
        if (args[0] === "ls-remote") {
          return { stdout: "abc\trefs/tags/v0.42.0\ndef\trefs/tags/v0.41.0\n" };
        }
        return { code: 0 };
      },
      () =>
        model.methods.install.execute(
          { version: "", force: false },
          fixture.ctx,
        ),
    );
    const clone = calls.find((c) => c.args[0] === "clone");
    assertEquals(clone !== undefined, true);
    assertStringIncludes(clone!.args.join(" "), "--branch v0.42.0");
    const install = record(fixture.writes, "nvmInstall")!;
    assertEquals(install.action, "installed");
    assertEquals(install.manager, "git");
    assertEquals(install.versionAfter, "0.42.0");
    const shellFiles = install.shellFiles as Array<{
      path: string;
      action: string;
    }>;
    assertEquals(shellFiles[0].action, "added");
    assertStringIncludes(
      await Deno.readTextFile(fixture.profile),
      "# >>> swamp-nvm >>>",
    );
  });
});

Deno.test("install is a no-op when nvm is already current", async () => {
  await withFixture({ nvmVersion: "0.42.0" }, async (fixture) => {
    const calls = await withCommands(
      (args) =>
        args[0] === "ls-remote"
          ? { stdout: "abc\trefs/tags/v0.42.0\n" }
          : { code: 0 },
      () =>
        model.methods.install.execute(
          { version: "", force: false, writeShellConfig: false },
          fixture.ctx,
        ),
    );
    // One request (which tag is newest) and nothing else.
    assertEquals(calls.length, 1);
    assertEquals(record(fixture.writes, "nvmInstall")!.action, "unchanged");
  });
});

Deno.test("sync installs the newest release of every series", async () => {
  await withFixture({ installed: [] }, async (fixture) => {
    const calls = await withCommands(
      (
        args,
      ) => (args[0] === "-c" ? { code: 0, stdout: "installed" } : { code: 0 }),
      () =>
        model.methods.sync.execute(
          {
            specs: ["lts", "22"],
            setDefault: "lts",
            prune: false,
            force: false,
            refresh: false,
            dryRun: false,
          },
          fixture.ctx,
        ),
    );
    const scripts = scriptsOf(calls);
    assertEquals(scripts.length, 3);
    assertStringIncludes(scripts[0], "nvm install 26.15.0");
    assertStringIncludes(scripts[0], "--no-use");
    assertStringIncludes(scripts[1], "nvm install 22.24.0");
    assertStringIncludes(scripts[2], "nvm alias default 26.15.0");
    const sync = record(fixture.writes, "sync")!;
    assertEquals(sync.installed, ["26.15.0", "22.24.0"]);
    assertEquals(sync.defaultVersion, "26.15.0");
    assertEquals(sync.failed, []);
  });
});

Deno.test("sync runs nothing when every version is present", async () => {
  await withFixture({ installed: ["22.24.0"] }, async (fixture) => {
    const calls = await withCommands(
      () => ({ code: 1 }),
      () =>
        model.methods.sync.execute(
          {
            specs: ["22"],
            setDefault: "",
            prune: false,
            force: false,
            refresh: false,
            dryRun: false,
          },
          fixture.ctx,
        ),
    );
    assertEquals(calls.length, 0);
    const sync = record(fixture.writes, "sync")!;
    assertEquals(sync.alreadyPresent, ["22.24.0"]);
    assertEquals(sync.installed, []);
  });
});

Deno.test("sync records a failed install and still writes its report", async () => {
  await withFixture({ installed: [] }, async (fixture) => {
    await withCommands(
      (args) =>
        args[0] === "-c"
          ? { code: 7, stdout: "boom: no such version" }
          : { code: 0 },
      async () => {
        await assertRejects(
          () =>
            model.methods.sync.execute(
              {
                specs: ["22"],
                setDefault: "",
                prune: false,
                force: false,
                refresh: false,
                dryRun: false,
              },
              fixture.ctx,
            ),
          Error,
          "sync finished with errors",
        );
      },
    );
    const node = fixture.writes.find((w) => w.spec === "node")!.data;
    assertEquals(node.action, "failed");
    assertEquals(node.exitCode, 7);
    assertStringIncludes(node.output as string, "boom: no such version");
    const sync = record(fixture.writes, "sync")!;
    assertEquals(sync.failed, ["22.24.0"]);
    assertEquals((sync.errors as string[]).length, 1);
  });
});

Deno.test("prune removes what specs dropped but never the default", async () => {
  // The default (18.20.8) is not in specs, yet it must survive pruning.
  await withFixture(
    { installed: ["22.24.0", "18.20.8"], defaultAlias: "18.20.8" },
    async (fixture) => {
      const calls = await withCommands(
        () => ({ code: 0 }),
        () =>
          model.methods.sync.execute(
            {
              specs: ["22"],
              setDefault: "",
              prune: true,
              force: false,
              refresh: false,
              dryRun: false,
            },
            fixture.ctx,
          ),
      );
      assertEquals(calls.length, 0);
      assertEquals(record(fixture.writes, "sync")!.pruned, []);
    },
  );
});

Deno.test("prune uninstalls a version the specs no longer cover", async () => {
  await withFixture(
    { installed: ["22.24.0", "18.20.8"], defaultAlias: "22.24.0" },
    async (fixture) => {
      const calls = await withCommands(
        () => ({ code: 0 }),
        () =>
          model.methods.sync.execute(
            {
              specs: ["22"],
              setDefault: "",
              prune: true,
              force: false,
              refresh: false,
              dryRun: false,
            },
            fixture.ctx,
          ),
      );
      assertStringIncludes(scriptsOf(calls)[0], "nvm uninstall 18.20.8");
      assertEquals(record(fixture.writes, "sync")!.pruned, ["18.20.8"]);
    },
  );
});

Deno.test("uninstall refuses the default version without force", async () => {
  await withFixture(
    { installed: ["22.22.2"], defaultAlias: "v22.22.2" },
    async (fixture) => {
      const calls = await withCommands(
        () => ({ code: 0 }),
        async () => {
          await assertRejects(
            () =>
              model.methods.uninstall.execute(
                { versions: ["22.22.2"], force: false },
                fixture.ctx,
              ),
            Error,
            "is the default version",
          );
        },
      );
      assertEquals(calls.length, 0);
      assertEquals(
        fixture.writes.find((w) => w.spec === "node")!.data.action,
        "skipped-default",
      );
    },
  );
});

Deno.test("uninstall with force removes the default version", async () => {
  await withFixture(
    { installed: ["22.22.2"], defaultAlias: "v22.22.2" },
    async (fixture) => {
      const calls = await withCommands(
        () => ({ code: 0 }),
        () =>
          model.methods.uninstall.execute(
            { versions: ["22.22.2"], force: true },
            fixture.ctx,
          ),
      );
      assertStringIncludes(scriptsOf(calls)[0], "nvm uninstall 22.22.2");
      assertEquals(
        fixture.writes.find((w) => w.spec === "node")!.data.action,
        "removed",
      );
    },
  );
});

Deno.test("use installs a missing version and makes it the default", async () => {
  await withFixture({ installed: ["22.22.2"] }, async (fixture) => {
    const calls = await withCommands(
      () => ({ code: 0 }),
      () =>
        model.methods.use.execute(
          { spec: "22" },
          fixture.ctx,
        ),
    );
    const scripts = scriptsOf(calls);
    assertEquals(scripts.length, 2);
    assertStringIncludes(scripts[0], "nvm install 22.24.0");
    assertStringIncludes(scripts[1], "nvm alias default 22.24.0");
    assertEquals(
      fixture.writes.find((w) => w.spec === "node")!.data.action,
      "installed-and-default",
    );
  });
});

Deno.test("a Windows install refuses to run on a non-Windows host", async () => {
  await withFixture(
    { nvmVersion: "", globals: { os: "windows", windowsVersion: "2.0.1" } },
    async (fixture) => {
      await withCommands(
        () => ({ code: 0 }),
        async () => {
          await assertRejects(
            () =>
              model.methods.install.execute(
                { version: "", force: false },
                fixture.ctx,
              ),
            Error,
            "has to run on Windows itself",
          );
        },
      );
    },
  );
});
