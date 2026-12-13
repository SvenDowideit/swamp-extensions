/** Tests for the pi-agent model's declared surface. */
import { assert, assertEquals } from "jsr:@std/assert@1";
import { join } from "node:path";
import {
  applyTheme,
  model,
  nodeSearchDirs,
  nodeVersionOk,
  resolveNode,
  sanitizedPath,
} from "./pi_agent.ts";

Deno.test("the model declares its type and version", () => {
  assertEquals(model.type, "@svendowideit/pi-agent");
  assertEquals(model.version, "2026.12.13.3");
});

Deno.test("the upgrade chain ends at the model own version", () => {
  const upgrades = model.upgrades as Array<{ toVersion: string }>;
  assert(
    upgrades.length > 0,
    "a versioned extension carries an upgrades entry",
  );
  assertEquals(upgrades[upgrades.length - 1].toVersion, model.version);
});

Deno.test("the installer, updater and theme methods are exposed", () => {
  const methods = Object.keys(model.methods ?? {}).sort();
  assertEquals(methods, [
    "install",
    "installTheme",
    "plan",
    "setTheme",
    "status",
    "update",
  ]);
});

/** A throwaway agent directory holding a copy of the real bundled theme. */
async function tempDirs() {
  const root = await Deno.makeTempDir({ prefix: "pi-agent-test-" });
  const bundled = join(root, "bundled");
  await Deno.mkdir(bundled, { recursive: true });
  const source = await Deno.readFile(
    new URL("./themes/borland-modern-blue.json", import.meta.url),
  );
  await Deno.writeFile(join(bundled, "borland-modern-blue.json"), source);
  return {
    root,
    source,
    dirs: {
      bundled,
      themes: join(root, "agent", "themes"),
      settings: join(root, "agent", "settings.json"),
    },
  };
}

Deno.test("applyTheme writes the byte-identical theme and selects it", async () => {
  const { root, source, dirs } = await tempDirs();
  try {
    const result = await applyTheme(dirs);
    assertEquals(result.selected, true, "nothing was chosen, so it is chosen");
    assertEquals(
      result.wrotePath,
      join(dirs.themes, "borland-modern-blue.json"),
    );
    assertEquals(await Deno.readFile(result.wrotePath), source);
    const settings = JSON.parse(await Deno.readTextFile(dirs.settings));
    assertEquals(settings.theme, "borland-modern-blue");
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("applyTheme is idempotent on a second run", async () => {
  const { root, dirs } = await tempDirs();
  try {
    await applyTheme(dirs);
    const again = await applyTheme(dirs);
    assertEquals(again.selected, false);
    assertEquals(again.skippedReason, "already selected");
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("applyTheme leaves a person's chosen theme alone unless forced", async () => {
  const { root, dirs } = await tempDirs();
  try {
    await Deno.copyFile(
      join(dirs.bundled, "borland-modern-blue.json"),
      join(dirs.bundled, "another-theme.json"),
    );
    await applyTheme(dirs, "another-theme");
    const kept = await applyTheme(dirs);
    assertEquals(kept.selected, false);
    assert(kept.skippedReason.includes("left alone"));
    assertEquals(
      JSON.parse(await Deno.readTextFile(dirs.settings)).theme,
      "another-theme",
    );
    const forced = await applyTheme(dirs, "borland-modern-blue", true);
    assertEquals(forced.selected, true);
    assertEquals(
      JSON.parse(await Deno.readTextFile(dirs.settings)).theme,
      "borland-modern-blue",
    );
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("applyTheme refuses a theme that is not bundled", async () => {
  const { root, dirs } = await tempDirs();
  try {
    let failed = false;
    try {
      await applyTheme(dirs, "no-such-theme");
    } catch {
      failed = true;
    }
    assertEquals(
      failed,
      true,
      "a missing bundled theme is an error, not a no-op",
    );
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("only node 22.19.0 and newer passes the installer gate", () => {
  for (const good of ["v22.19.0", "v22.20.1", "v23.0.0", "v24.14.1"]) {
    assertEquals(nodeVersionOk(good), true, good + " is new enough");
  }
  for (const bad of ["v14.21.2", "v22.18.9", "v20.11.1", "node", ""]) {
    assertEquals(nodeVersionOk(bad), false, bad + " is not new enough");
  }
});

Deno.test("a PATH loses its snap entries and keeps the rest", () => {
  const path =
    "/usr/local/bin:/snap/bin:/usr/bin:/home/sven/.nvm/versions/node/v22.22.2/bin";
  assertEquals(
    sanitizedPath(path),
    "/usr/local/bin:/usr/bin:/home/sven/.nvm/versions/node/v22.22.2/bin",
  );
  assertEquals(sanitizedPath(""), "");
});

Deno.test("node search starts with PATH, then nvm newest first", () => {
  const dirs = nodeSearchDirs(
    { PATH: "/usr/bin:/snap/bin", HOME: "/home/sven" },
    ["v22.22.2", "v24.14.1", "v20.1.0"],
  );
  assertEquals(dirs[0], "/usr/bin");
  assertEquals(
    dirs.includes("/snap/bin"),
    false,
    "snap never reaches the search",
  );
  assertEquals(dirs[1], "/home/sven/.nvm/versions/node/v24.14.1/bin");
  assertEquals(dirs[2], "/home/sven/.nvm/versions/node/v22.22.2/bin");
  assertEquals(dirs[3], "/home/sven/.nvm/versions/node/v20.1.0/bin");
  assertEquals(dirs.includes("/usr/local/bin"), true);
});

Deno.test("node search does not list a directory twice", () => {
  const dirs = nodeSearchDirs({ PATH: "/usr/bin:/usr/bin", HOME: "/tmp" });
  assertEquals(dirs.filter((dir) => dir === "/usr/bin").length, 1);
});

/** A directory holding a fake node that reports the given version. */
async function fakeNode(root: string, version: string): Promise<string> {
  const dir = join(root, "bin-" + version);
  await Deno.mkdir(dir, { recursive: true });
  const file = join(dir, "node");
  await Deno.writeTextFile(file, "#!/bin/sh\necho " + version + "\n");
  await Deno.chmod(file, 0o755);
  return dir;
}

Deno.test("resolveNode skips a node that is too old and takes the next", async () => {
  const root = await Deno.makeTempDir({ prefix: "pi-agent-node-" });
  try {
    const oldDir = await fakeNode(root, "v14.21.2");
    const goodDir = await fakeNode(root, "v22.20.1");
    const found = await resolveNode([oldDir, join(root, "absent"), goodDir]);
    assertEquals(found?.dir, goodDir);
    assertEquals(found?.version, "v22.20.1");
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("resolveNode reports nothing when no node is new enough", async () => {
  const root = await Deno.makeTempDir({ prefix: "pi-agent-node-" });
  try {
    const oldDir = await fakeNode(root, "v14.21.2");
    assertEquals(await resolveNode([oldDir, join(root, "absent")]), null);
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("resolveNode ignores a node that will not run", async () => {
  const root = await Deno.makeTempDir({ prefix: "pi-agent-node-" });
  try {
    const dir = join(root, "broken");
    await Deno.mkdir(dir, { recursive: true });
    await Deno.writeTextFile(join(dir, "node"), "#!/bin/sh\nexit 3\n");
    await Deno.chmod(join(dir, "node"), 0o755);
    assertEquals(await resolveNode([dir]), null);
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("every method accepts the call swamp actually makes", () => {
  // No globals exist, so swamp injects nothing. This is the shape that broke
  // the first publish: globals were injected and strict schemas rejected them.
  const calls: Record<string, Record<string, unknown>> = {
    install: {},
    installTheme: {},
    plan: {},
    setTheme: { theme: "borland-modern-blue" },
    status: {},
    update: {},
  };
  for (const name of Object.keys(calls)) {
    const schema = model.methods[name as keyof typeof model.methods].arguments;
    assertEquals(schema.parse(calls[name]) !== undefined, true);
  }
  assertEquals("globalArguments" in model, false);
  // setTheme with no theme must be refused, not silently run.
  assertEquals(model.methods.setTheme.arguments.safeParse({}).success, false);
});

Deno.test("the bundled theme is the Borland palette pi expects", async () => {
  const raw = await Deno.readTextFile(
    new URL("./themes/borland-modern-blue.json", import.meta.url),
  );
  const theme = JSON.parse(raw);
  assertEquals(theme.name, "borland-modern-blue");
  assertEquals(theme.appearance, "dark");
  assertEquals(theme["$schema"], "https://pi.dev/schemas/theme.schema.json");
  assertEquals(theme.colors.accent, "lightcyan");
  assertEquals(theme.colors.text, "lightyellow");
});

Deno.test("install refuses to clobber an installed pi unless forced", () => {
  assertEquals(model.methods.install.arguments.parse({}).force, false);
  assertEquals(
    model.methods.install.arguments.parse({ force: true }).force,
    true,
  );
});

Deno.test("installTheme defaults to not switching an existing choice", () => {
  assertEquals(model.methods.installTheme.arguments.parse({}).force, false);
});
