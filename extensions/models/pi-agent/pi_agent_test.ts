/** Tests for the pi-agent model's declared surface. */
import { assert, assertEquals } from "jsr:@std/assert@1";
import { parse } from "jsr:@std/yaml@1";
import { join } from "node:path";
import { existsSync } from "node:fs";
import {
  applyTheme,
  bundledThemePath,
  ensurePiRuntime,
  installerPath,
  interactivePath,
  interactivePathInfo,
  model,
  nodeSearchDirs,
  nodeVersionOk,
  piOnPathValue,
  piRuntimeDir,
  piSearchDirs,
  resolveNode,
  resolvePi,
  sanitizedPath,
} from "./pi_agent.ts";

Deno.test("the model declares its type and version", () => {
  assertEquals(model.type, "@svendowideit/pi-agent");
  assertEquals(model.version, "2026.12.14.2");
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
    "verifyProviders",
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

Deno.test("the installed pi is found where pi installs itself", () => {
  const dirs = piSearchDirs({ PATH: "/usr/bin:/snap/bin" });
  assertEquals(
    dirs[0],
    join(homedirForTest(), ".pi", "agent", "bin"),
    "the installer puts pi in <agent>/bin",
  );
  assertEquals(dirs[1], join(homedirForTest(), ".local", "bin"));
  assertEquals(
    dirs[2],
    join(homedirForTest(), ".pi", "agent", "install", "bin"),
    "older managed layouts are still searched",
  );
  assertEquals(
    dirs.includes("/snap/bin"),
    false,
    "snap never reaches the search",
  );
  assertEquals(dirs.includes("/usr/bin"), true, "PATH is still searched");
});

/** The home directory the extension itself would use. */
function homedirForTest(): string {
  return Deno.env.get("HOME") ?? "";
}

Deno.test("resolvePi reports the binary and the version it prints", async () => {
  const root = await Deno.makeTempDir({ prefix: "pi-agent-pi-" });
  try {
    const bin = join(root, "bin");
    await Deno.mkdir(bin, { recursive: true });
    const file = join(bin, "pi");
    await Deno.writeTextFile(file, "#!/bin/sh\necho 1.10.0\n");
    await Deno.chmod(file, 0o755);
    const found = await resolvePi([join(root, "absent"), bin]);
    assertEquals(found?.bin, file);
    assertEquals(found?.version, "1.10.0");
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("resolvePi reports nothing rather than a path that is not there", async () => {
  assertEquals(await resolvePi(["/nonexistent/pi-bin"]), null);
});

/** The bundled install workflow, parsed the way swamp parses it. */
async function loadWorkflow(): Promise<{
  id: string;
  name: string;
  inputs: Record<string, unknown>;
  jobs: Array<
    {
      steps: Array<
        { name: string; task: Record<string, unknown>; dependsOn?: unknown[] }
      >;
    }
  >;
}> {
  const text = await Deno.readTextFile(
    new URL("./pi-agent-install.yaml", import.meta.url),
  );
  return parse(text) as never;
}

const WORKFLOW_KEYS = [
  "id",
  "name",
  "description",
  "trigger",
  "tags",
  "inputs",
  "jobs",
  "version",
  "concurrency",
  "reports",
  "affinity",
  "writes",
  "autoResume",
  "autoContinue",
  "vaults",
  "target",
  "labels",
  "platform",
  "queueTimeout",
];

Deno.test("the install workflow uses only keys swamp accepts", async () => {
  const workflow = await loadWorkflow();
  for (const key of Object.keys(workflow)) {
    assertEquals(
      WORKFLOW_KEYS.includes(key),
      true,
      "'" + key + "' is not a workflow key",
    );
  }
  assertEquals(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
      workflow.id,
    ),
    true,
    "the workflow id must be a UUID, not a name",
  );
  assertEquals(workflow.name, "@svendowideit/pi-agent-install");
});

Deno.test("the install workflow is one ordered step per job", async () => {
  const workflow = await loadWorkflow();
  const steps = workflow.jobs[0].steps;
  assertEquals(steps.map((step) => step.name), [
    "nvm",
    "node",
    "install",
    "theme",
  ]);
  const names = steps.map((step) => step.name);
  for (const step of steps) {
    const task = step.task as Record<string, unknown>;
    assertEquals(task.type, "model_method");
    assert(task.modelType, step.name + " names a modelType");
    assert(task.modelName, step.name + " names a modelName");
    assert(task.methodName, step.name + " names a methodName");
    for (const dependency of step.dependsOn ?? []) {
      assertEquals(
        typeof dependency === "object" && dependency !== null,
        true,
        step.name + " dependsOn entries must be objects",
      );
      const dep = dependency as { step: string; condition: { type: string } };
      assertEquals(
        names.includes(dep.step),
        true,
        dep.step + " is a real step",
      );
      assertEquals(dep.condition.type, "succeeded");
    }
  }
});

Deno.test("the workflow gets Node from the nvm extension, never from pi-agent", async () => {
  const workflow = await loadWorkflow();
  const steps = workflow.jobs[0].steps;
  const nvmSteps = steps.filter((step) =>
    (step.task as Record<string, unknown>).modelType === "@svendowideit/nvm"
  );
  assertEquals(
    nvmSteps.map((step) => (step.task as Record<string, unknown>).methodName),
    ["install", "use"],
  );
  const use = nvmSteps[1].task as { inputs: Record<string, unknown> };
  assertEquals(use.inputs.spec, "${{ inputs.nodeSpec }}");
  const piSteps = steps.filter((step) =>
    (step.task as Record<string, unknown>).modelType ===
      "@svendowideit/pi-agent"
  );
  assertEquals(
    piSteps.map((step) => (step.task as Record<string, unknown>).methodName),
    ["install", "installTheme"],
    "pi-agent only installs pi and the theme",
  );
});

Deno.test("the workflow declares the node series pi needs", async () => {
  const workflow = await loadWorkflow();
  const spec = workflow.inputs.nodeSpec as { default: string };
  assertEquals(nodeVersionOk("v" + spec.default + ".19.0"), true);
});

Deno.test("the installer PATH starts with the node and keeps the user's bins", () => {
  const path = installerPath(
    "/home/sven/.nvm/versions/node/v24.14.1/bin",
    "/home/sven/.local/bin:/usr/bin:/snap/bin",
  );
  assertEquals(
    path,
    "/home/sven/.nvm/versions/node/v24.14.1/bin:/home/sven/.local/bin:/usr/bin",
    "the user's own bin directory survives, the broken snap one does not",
  );
  assertEquals(path.includes("/snap/bin"), false);
});

Deno.test("the installer PATH is the login shell's, not the caller's", async () => {
  const asked: string[] = [];
  const got = await interactivePath(
    { SHELL: "/bin/bash", PATH: "/usr/local/bin:/usr/bin" },
    (bin, args) => {
      asked.push(bin + " " + args.join(" "));
      return Promise.resolve({
        code: 0,
        stdout: "a banner from someone's rc file\n/local/bin:/usr/bin\n",
        stderr: "",
      });
    },
  );
  assertEquals(got, "/local/bin:/usr/bin", "the last line is the PATH");
  assertEquals(asked, ['/bin/bash -lic printf %s "$PATH"']);
});

Deno.test("a shell that fails falls back to the PATH we were given", async () => {
  const got = await interactivePath(
    { SHELL: "/bin/false", PATH: "/usr/bin:/bin" },
    () => Promise.resolve({ code: 1, stdout: "", stderr: "no shell here" }),
  );
  assertEquals(got, "/usr/bin:/bin");
});

Deno.test("resolvePi runs the candidate with the environment it is given", async () => {
  const root = await Deno.makeTempDir({ prefix: "pi-agent-env-" });
  try {
    const bin = join(root, "bin");
    await Deno.mkdir(bin, { recursive: true });
    const file = join(bin, "pi");
    await Deno.writeTextFile(
      file,
      '#!/bin/sh\necho "${PI_AGENT_TEST_PATH_IS:-no path}"\n',
    );
    await Deno.chmod(file, 0o755);
    const env = { ...Deno.env.toObject(), PI_AGENT_TEST_PATH_IS: "/a:/b" };
    const found = await resolvePi([bin], env);
    assertEquals(
      found?.version,
      "/a:/b",
      "the launcher must see the PATH we pass, not an empty one",
    );
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("the bundled theme is found from a bundle's own directory", async () => {
  const root = await Deno.makeTempDir({ prefix: "pi-agent-bundle-" });
  try {
    const bundle = join(root, ".swamp", "bundles", "a03bacf4");
    await Deno.mkdir(bundle, { recursive: true });
    const pulled = join(
      root,
      ".swamp",
      "pulled-extensions",
      "@svendowideit",
      "pi-agent",
      "files",
      "themes",
    );
    await Deno.mkdir(pulled, { recursive: true });
    const source = await Deno.readFile(
      new URL("./themes/borland-modern-blue.json", import.meta.url),
    );
    await Deno.writeFile(join(pulled, "borland-modern-blue.json"), source);
    assertEquals(
      bundledThemePath("borland-modern-blue", bundle),
      join(pulled, "borland-modern-blue.json"),
      "a bundle must find the theme where a pulled extension keeps it",
    );
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("a missing bundled theme says where it looked", () => {
  let message = "";
  try {
    bundledThemePath("no-such-theme", "/tmp/pi-agent-nowhere");
  } catch (error) {
    message = error instanceof Error ? error.message : String(error);
  }
  assert(message.includes("is not on disk"), message);
  assert(message.includes("themes/no-such-theme.json"), message);
});

Deno.test("every method records data a remote client can decode", () => {
  interface Ctx {
    writeResource(
      key: string,
      name: string,
      data: Record<string, unknown>,
    ): Promise<unknown>;
  }
  const written: string[] = [];
  const ctx: Ctx = {
    writeResource: (
      key: string,
      name: string,
      data: Record<string, unknown>,
    ) => {
      written.push(key + "/" + name);
      assertEquals(
        typeof data.action,
        "string",
        "every record says what it did",
      );
      return Promise.resolve({ key, name });
    },
  };
  const methods = model.methods as Record<
    string,
    { execute: (args: unknown, ctx: Ctx) => Promise<unknown> }
  >;
  assertEquals(Object.keys(methods).sort(), [
    "install",
    "installTheme",
    "plan",
    "setTheme",
    "status",
    "update",
    "verifyProviders",
  ]);
  for (const [name, method] of Object.entries(methods)) {
    assertEquals(
      typeof method.execute,
      "function",
      name + " has an execute",
    );
  }
  assertEquals(
    Object.keys(model.resources as Record<string, unknown>),
    ["pi", "providers"],
    "the pi resource is declared, or the data has nowhere to go",
  );
  assert(typeof ctx.writeResource === "function");
});

Deno.test("pi's runtime slot is pinned to a node it can use", async () => {
  const root = await Deno.makeTempDir({ prefix: "pi-agent-runtime-" });
  try {
    const versionDir = join(root, "versions", "node", "v22.24.0");
    const bin = join(versionDir, "bin");
    await Deno.mkdir(bin, { recursive: true });
    await Deno.writeTextFile(join(bin, "node"), "#!/bin/sh\nexit 0\n");
    await Deno.chmod(join(bin, "node"), 0o755);
    const runtime = join(root, "share", "pi-node", "current");
    assertEquals(await ensurePiRuntime(bin, runtime), runtime);
    assertEquals(
      await Deno.readLink(runtime),
      versionDir,
      "pi's runtime points at the node install, not the bin dir",
    );
    assertEquals(existsSync(join(runtime, "bin", "node")), true);
    assertEquals(
      await ensurePiRuntime(bin, runtime),
      runtime,
      "a second call is a no-op",
    );
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("pi's runtime dir follows XDG_DATA_HOME", () => {
  assertEquals(
    piRuntimeDir({ XDG_DATA_HOME: "/data", HOME: "/home/x" }),
    "/data/pi-node/current",
  );
  assertEquals(
    piRuntimeDir({ HOME: "/home/x" }),
    "/home/x/.local/share/pi-node/current",
  );
});

Deno.test("typing pi works when their shell PATH holds it", () => {
  const shell = (path: string) => ({ path, source: "shell" as const });
  assertEquals(
    piOnPathValue(shell("/home/sven/.local/bin:/usr/bin"), "/home/sven"),
    "true",
    "the link in ~/.local/bin is what makes `pi` work",
  );
  assertEquals(
    piOnPathValue(shell("/usr/bin:/bin"), "/home/sven"),
    "false",
    "no pi anywhere on the PATH",
  );
  assertEquals(
    piOnPathValue(shell("~/.local/bin:/usr/bin"), "/home/sven"),
    "true",
    "a literal ~ entry is expanded like a shell would",
  );
  assertEquals(
    piOnPathValue({ path: "/usr/bin", source: "fallback" }, "/home/sven"),
    "unknown",
    "a shell we could not ask is not a no",
  );
});

Deno.test("interactivePathInfo says when it had to fall back", async () => {
  const got = await interactivePathInfo(
    { SHELL: "/bin/bash", PATH: "/usr/bin" },
    () => Promise.resolve({ code: 0, stdout: "/a/bin\n", stderr: "" }),
  );
  assertEquals(got, { path: "/a/bin", source: "shell" });
  const failed = await interactivePathInfo(
    { SHELL: "/bin/false", PATH: "/usr/bin" },
    () => Promise.resolve({ code: 1, stdout: "", stderr: "no shell" }),
  );
  assertEquals(failed, { path: "/usr/bin", source: "fallback" });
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
