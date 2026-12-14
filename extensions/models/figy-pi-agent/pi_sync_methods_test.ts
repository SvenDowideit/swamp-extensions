/**
 * Tests for the half of `@figy/pi-agent` that touches hosts: instance
 * resolution, file-record reading, state classification and the commands run
 * on another machine.
 *
 * The pure merge/diff logic has its own sibling file, `pi_sync_test.ts`.
 */
import {
  agentDir,
  agentFiles,
  classifyHost,
  describeRow,
  extractExec,
  extractFile,
  HERDR_TYPE,
  isAbsentError,
  lastLine,
  machinesFrom,
  modelName,
  needsTheme,
  remoteInstallCommands,
  renderConfig,
  someNames,
  swampLookups,
  tail,
} from "./pi_sync_methods.ts";
import { parseModelsJson } from "./pi_sync.ts";

function assertEquals(actual: unknown, expected: unknown, what = "") {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${what || "value"}: expected ${e}, got ${a}`);
}

const fakeCtx = (rows: Array<Record<string, unknown>>) =>
  ({ queryData: () => Promise.resolve(rows) }) as unknown as Parameters<
    typeof modelName
  >[0];

Deno.test("swamp is looked up through shells, never the exec PATH", () => {
  const lookups = swampLookups();
  assertEquals(lookups.length, 2, "login then interactive");
  assertEquals(lookups[0], ["/bin/sh", "-lc", "command -v swamp"], "login");
  assertEquals(
    lookups[1],
    ["/bin/sh", "-c", "exec \"$SHELL\" -lic 'command -v swamp'"],
    "interactive",
  );
  // Neither lookup relies on the PATH herdr-core exec happens to carry.
  for (const argv of lookups) {
    assertEquals(argv.includes("swamp"), false, "no bare binary on PATH");
  }
  assertEquals(
    lastLine("noise\n/home/sven/.local/bin/swamp\n\n"),
    "/home/sven/.local/bin/swamp",
    "last line",
  );
  assertEquals(lastLine(""), "", "empty");
});

Deno.test("agentFiles hangs every path off the agent dir", () => {
  const files = agentFiles("/home/sven/.pi/agent");
  assertEquals(files.models, "/home/sven/.pi/agent/models.json", "models");
  assertEquals(
    files.settings,
    "/home/sven/.pi/agent/settings.json",
    "settings",
  );
  assertEquals(files.auth, "/home/sven/.pi/agent/auth.json", "auth");
  assertEquals(files.themes, "/home/sven/.pi/agent/themes", "themes");
  assertEquals(
    files.version,
    "/home/sven/.pi/agent/install/current-version",
    "version marker",
  );
});

Deno.test("agentDir honours the global override before HOME", () => {
  assertEquals(agentDir({ agentDir: "/x" }), "/x", "override");
  assertEquals(
    agentDir({ agentDir: "" }, "/home/sven"),
    "/home/sven/.pi/agent",
    "home",
  );
});

Deno.test("classifyHost separates the four states", () => {
  const kind = (
    reachable: boolean,
    modelsPresent: boolean,
    piInstalled: boolean,
  ) => classifyHost({ reachable, modelsPresent, piInstalled });
  assertEquals(kind(true, true, true), "models", "config and pi");
  assertEquals(kind(true, false, true), "pi-no-models", "pi, no models");
  assertEquals(kind(true, false, false), "no-pi", "no pi");
  assertEquals(kind(false, false, true), "unreachable", "unreachable wins");
});

Deno.test("describeRow tells a person what a host would get", () => {
  assertEquals(
    describeRow({
      machine: "t440s-2",
      action: "would write",
      missingProviders: ["ollama", "ollama-cloud"],
      missingModels: ["a", "b", "c"],
      backup: "/home/sven/.pi/agent/models.json.bak",
    }),
    "t440s-2: would write \u00b7 adds 2 provider(s): ollama, ollama-cloud \u00b7 " +
      "adds 3 model(s) \u00b7 backup /home/sven/.pi/agent/models.json.bak",
    "dry run row",
  );
  assertEquals(
    describeRow({
      machine: "local",
      action: "unchanged",
      missingProviders: [],
      missingModels: [],
    }),
    "local: unchanged",
    "unchanged row says nothing extra",
  );
});

Deno.test("describeRow names rewrites so a dry run explains itself", () => {
  assertEquals(
    describeRow({
      machine: "p1gen4",
      action: "would write",
      changedProviders: ["ollama"],
      changedModels: ["ollama/a", "ollama/b"],
    }),
    "p1gen4: would write \u00b7 rewrites 1 provider(s): ollama \u00b7 " +
      "rewrites 2 model(s): ollama/a, ollama/b",
    "rewrite row",
  );
  assertEquals(
    someNames(["a", "b", "c", "d", "e", "f", "g"]),
    "a, b, c, d, e, +2 more",
    "long list trimmed",
  );
});

Deno.test("needsTheme only asks for a write when the theme differs", () => {
  assertEquals(needsTheme("", "borland-modern-blue"), true, "none selected");
  assertEquals(needsTheme("solarized", "borland-modern-blue"), true, "other");
  assertEquals(
    needsTheme("borland-modern-blue", "borland-modern-blue"),
    false,
    "already selected",
  );
  assertEquals(needsTheme("anything", ""), false, "nothing to sync");
});

Deno.test("remote install asks the host's own swamp to run pi-agent", () => {
  const commands = remoteInstallCommands({
    repo: "/home/sven/src/swamp/repo",
    channel: "beta",
    swampBin: "swamp",
  });
  assertEquals(commands.length, 2, "pull then install");
  assertEquals(
    commands[0].argv,
    [
      "swamp",
      "extension",
      "pull",
      "@svendowideit/pi-agent",
      "--channel",
      "beta",
      "-y",
    ],
    "pull argv",
  );
  assertEquals(
    commands[1].argv,
    ["swamp", "workflow", "run", "@svendowideit/pi-agent-install"],
    "workflow argv",
  );
  assertEquals(commands[0].cwd, "/home/sven/src/swamp/repo", "cwd");
});

Deno.test("extractExec takes that machine's newest code and streams", () => {
  const rows = [
    { version: 1, content: { machine: "xeon", code: 0, stdout: "old" } },
    {
      version: 2,
      content: { machine: "p1gen4", code: 3, stdout: "", stderr: "boom" },
    },
  ];
  assertEquals(
    extractExec(rows, "p1gen4"),
    { code: 3, stdout: "", stderr: "boom" },
    "newest for that machine",
  );
  assertEquals(extractExec(rows, "xeon")?.code, 0, "its own");
  assertEquals(extractExec(rows, "macmini"), null, "absent");
  assertEquals(
    tail("a\nb\nc\nd\ne\nf\ng\nh"),
    "c | d | e | f | g | h",
    "tail",
  );
});

Deno.test("extractFile reads the flat record herdr-core writes", () => {
  const rows = [
    {
      version: 3,
      content: {
        machine: "xeon",
        path: "/home/sven/.pi/agent/models.json",
        text: '{"providers":{}}',
        capturedAt: "2026-12-13T00:00:00.000Z",
      },
    },
  ];
  const found = extractFile(
    rows,
    "/home/sven/.pi/agent/models.json",
    "xeon",
  );
  assertEquals(found?.text, '{"providers":{}}', "text");
  assertEquals(found?.capturedAt, "2026-12-13T00:00:00.000Z", "capturedAt");
});

Deno.test("extractFile also reads a files array and a bare string", () => {
  assertEquals(
    extractFile([{ version: 1, content: "literal" }], "x")?.text,
    "literal",
    "string",
  );
  assertEquals(
    extractFile(
      [{
        version: 1,
        content: { files: [{ path: "/a/x", content: "body" }] },
      }],
      "x",
    )?.text,
    "body",
    "files array",
  );
  assertEquals(
    extractFile([{ version: 1, content: { files: [] } }], "x"),
    null,
    "absent",
  );
});

Deno.test("extractFile takes the newest record that has the file", () => {
  const rows = [
    { version: 1, content: { files: [{ path: "/a/x", content: "old" }] } },
    { version: 2, content: { files: [{ path: "/a/x", content: "new" }] } },
  ];
  assertEquals(extractFile(rows, "x")?.text, "new", "newest");
});

Deno.test("extractFile matches the machine, not just the path", () => {
  const rows = [
    {
      version: 1,
      content: { machine: "xeon", path: "/h/m.json", text: "xeon" },
    },
    {
      version: 2,
      content: { machine: "p1gen4", path: "/h/m.json", text: "p1gen4" },
    },
  ];
  assertEquals(extractFile(rows, "/h/m.json", "xeon")?.text, "xeon", "own");
  assertEquals(
    extractFile(rows, "/h/m.json", "p1gen4")?.text,
    "p1gen4",
    "its own",
  );
  assertEquals(extractFile(rows, "/h/m.json", "macmini"), null, "no leak");
  assertEquals(extractFile(rows, "/h/m.json")?.text, "p1gen4", "unscoped");
});

Deno.test("a missing file is not an unreachable host", () => {
  // The exact payload herdr-core returns when the path is simply not there.
  assertEquals(
    isAbsentError(
      `herdr-core file-read on "herdr-core" failed: herdr-core file read ` +
        `--on xeon -- /home/sven/.pi/agent/models.json failed (3): ` +
        `{"error":{"hint":"check the path, or hc exec ls",` +
        `"kind":"not_found","message":"no file ` +
        `/home/sven/.pi/agent/models.json"}}`,
    ),
    true,
    "real not_found payload",
  );
  assertEquals(isAbsentError("No such file or directory"), true, "missing");
  assertEquals(
    isAbsentError("ssh: connect to host xeon port 22: Connection refused"),
    false,
    "refused is unreachable",
  );
  assertEquals(isAbsentError(""), false, "empty");
});

Deno.test("machinesFrom reads the machines array and skips local", () => {
  const rows = [{
    content: {
      machines: [{ name: "xeon" }, { name: "p1gen4" }, { name: "local" }],
    },
  }];
  assertEquals(machinesFrom(rows), ["p1gen4", "xeon"], "machines");
  assertEquals(machinesFrom([]), [], "none");
});

Deno.test("modelName returns an explicit instance name untouched", async () => {
  assertEquals(
    await modelName(fakeCtx([]), HERDR_TYPE, "herdr-core-pi-t1x"),
    "herdr-core-pi-t1x",
    "explicit",
  );
});

Deno.test("modelName picks the newest instance of the type", async () => {
  const name = await modelName(
    fakeCtx([
      { modelName: "herdr-core-old", version: 2 },
      { modelName: "herdr-core-new", version: 9 },
      { modelName: "herdr-core-new", version: 4 },
    ]),
    HERDR_TYPE,
    "",
  );
  assertEquals(name, "herdr-core-new", "newest");
});

Deno.test("modelName resolves once per run, not once per call", async () => {
  let queries = 0;
  const ctx = {
    queryData: () => {
      queries += 1;
      return Promise.resolve([
        { modelName: "herdr-core", version: 5 },
        { modelName: "older", version: 1 },
      ]);
    },
  } as unknown as Parameters<typeof modelName>[0];
  assertEquals(await modelName(ctx, HERDR_TYPE, ""), "herdr-core", "first");
  assertEquals(await modelName(ctx, HERDR_TYPE, ""), "herdr-core", "second");
  assertEquals(queries, 1, "resolved once");
});

Deno.test("modelName with no instance names the type and says what to do", async () => {
  let message = "";
  try {
    await modelName(fakeCtx([]), HERDR_TYPE, "");
  } catch (error) {
    message = error instanceof Error ? error.message : String(error);
  }
  assertEquals(message.includes(HERDR_TYPE), true, "names the type");
  assertEquals(message.includes("no "), true, "says none exists");
});

Deno.test("renderConfig round-trips through the parser", () => {
  const config = parseModelsJson('{"providers":{"p":{"models":[]}}}');
  assertEquals(
    parseModelsJson(renderConfig(config)).providers,
    config.providers,
    "providers",
  );
});
