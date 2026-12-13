/**
 * `@svendowideit/pi-agent` — install, update and theme the pi coding agent.
 *
 * One model owns the whole loop on the machine it runs on: resolve, install or
 * update pi through its own documented installer, and install the bundled
 * Borland Modern Blue theme, selecting it only when no theme is chosen yet.
 *
 * @module
 */
import { z } from "npm:zod@4";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir, tmpdir } from "node:os";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";

const HERE = dirname(fileURLToPath(import.meta.url));
const BUNDLED_THEMES = join(HERE, "themes");

const GlobalArgsSchema = z.object({
  piBin: z.string().default("pi").describe("pi executable to run and verify."),
  agentDir: z.string().default("").describe(
    "pi agent directory; empty uses ~/.pi/agent.",
  ),
  installerUrl: z.string().default("https://pi.dev/install.sh").describe(
    "pi's own installer, which vendors the node version pi needs.",
  ),
  theme: z.string().default("borland-modern-blue").describe(
    "Bundled theme to install.",
  ),
}).strict();

type GlobalArgs = z.infer<typeof GlobalArgsSchema>;

/** A context we only read global arguments from, whatever shape they arrive. */
type Ctx = {
  globalArguments?: Record<string, unknown>;
  globals?: Record<string, unknown>;
  model?: { globalArguments?: Record<string, unknown> };
};

const GLOBAL_KEYS = ["piBin", "agentDir", "installerUrl", "theme"];

/**
 * Globals, with any of them overridden by an argument of the same name. swamp
 * documents per-call `--input` overriding a global, so both are merged here.
 */
function globalsOf(args: Record<string, unknown>, ctx: Ctx): GlobalArgs {
  const fromCtx = ctx?.globalArguments ?? ctx?.globals ??
    ctx?.model?.globalArguments ?? {};
  const merged: Record<string, unknown> = { ...fromCtx };
  for (const key of GLOBAL_KEYS) {
    if (args?.[key] !== undefined) merged[key] = args[key];
  }
  return GlobalArgsSchema.parse(merged);
}

function expandHome(path: string): string {
  const p = String(path ?? "");
  if (!p) return "";
  if (p === "~") return homedir();
  return p.startsWith("~/") ? join(homedir(), p.slice(2)) : p;
}

function agentDirOf(g: GlobalArgs): string {
  return expandHome(g.agentDir) || join(homedir(), ".pi", "agent");
}

function settingsPathOf(g: GlobalArgs): string {
  return join(agentDirOf(g), "settings.json");
}

function themePathOf(g: GlobalArgs): string {
  return join(agentDirOf(g), "themes", g.theme + ".json");
}

async function readJson(path: string): Promise<Record<string, unknown> | null> {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return null;
  }
}

/** Run one program, never through a shell, and return its exact output. */
async function run(
  bin: string,
  args: string[],
): Promise<{ code: number; stdout: string; stderr: string }> {
  const decoder = new TextDecoder();
  try {
    // swamp-quality-ignore deno-command
    const out = await new Deno.Command(bin, {
      args,
      stdout: "piped",
      stderr: "piped",
    }).output();
    return {
      code: out.code,
      stdout: decoder.decode(out.stdout).trim(),
      stderr: decoder.decode(out.stderr).trim(),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { code: 127, stdout: "", stderr: message };
  }
}

async function piVersionOf(g: GlobalArgs): Promise<string> {
  const r = await run(g.piBin, ["--version"]);
  return r.code === 0 ? (r.stdout.split("\n")[0] ?? "").trim() : "";
}

/** What is installed, and what a run would change. Read-only. */
async function observed(g: GlobalArgs) {
  const agentDir = agentDirOf(g);
  const settings = await readJson(settingsPathOf(g));
  const version = await piVersionOf(g);
  return {
    piBin: g.piBin,
    piVersion: version,
    piInstalled: version !== "",
    agentDir,
    agentDirExists: existsSync(agentDir),
    settingsPath: settingsPathOf(g),
    settingsExists: settings !== null,
    selectedTheme: String(settings?.theme ?? ""),
    themeFile: themePathOf(g),
    themeInstalled: existsSync(themePathOf(g)),
  };
}

const PlanArgsSchema = z.object({}).strict();
const InstallArgsSchema = z.object({
  force: z.boolean().default(false).describe(
    "Reinstall even when pi already reports a version.",
  ),
  piBin: z.string().optional().describe("Override the pi executable."),
  agentDir: z.string().optional().describe("Override the agent directory."),
  installerUrl: z.string().optional().describe("Override the installer URL."),
}).strict();
const UpdateArgsSchema = z.object({
  piBin: z.string().optional(),
  agentDir: z.string().optional(),
}).strict();
const ThemeArgsSchema = z.object({
  theme: z.string().optional().describe("Bundled theme id."),
  force: z.boolean().default(false).describe(
    "Select this theme even when another is already chosen.",
  ),
  agentDir: z.string().optional(),
}).strict();
const StatusArgsSchema = z.object({
  agentDir: z.string().optional(),
  theme: z.string().optional(),
}).strict();

/** Report what a run would do, touching nothing. */
async function plan(args: Record<string, unknown>, ctx: Ctx): Promise<void> {
  const g = globalsOf(args, ctx);
  const o = await observed(g);
  console.log("pi-agent plan");
  console.log(
    "  pi " + o.piBin +
      (o.piInstalled
        ? ": " + o.piVersion
        : ": not installed (install would run " + g.installerUrl + ")"),
  );
  console.log(
    "  agent dir " + o.agentDir +
      (o.agentDirExists ? " (exists)" : " (would be created)"),
  );
  console.log(
    "  theme " + g.theme +
      (o.themeInstalled
        ? " already present at " + o.themeFile
        : " would be written to " + o.themeFile),
  );
  console.log(
    "  selected theme " +
      (o.selectedTheme
        ? o.selectedTheme + " (left alone)"
        : "none (would select " + g.theme + ")"),
  );
}

/** Install pi through its own installer, then verify the version it reports. */
async function install(args: Record<string, unknown>, ctx: Ctx): Promise<void> {
  const g = globalsOf(args, ctx);
  const force = args?.force === true;
  const before = await piVersionOf(g);
  if (before && !force) {
    console.log(
      "pi already reports " + before +
        "; nothing to install (force to reinstall)",
    );
    return;
  }
  const response = await fetch(g.installerUrl);
  if (!response.ok) {
    throw new Error(
      "could not fetch " + g.installerUrl + ": HTTP " + response.status,
    );
  }
  const script = await response.text();
  if (!script.includes("pi") || script.length < 200) {
    throw new Error(
      "the downloaded installer does not look like pi's installer; refusing to run it",
    );
  }
  const path = join(tmpdir(), "pi-agent-install-" + Date.now() + ".sh");
  await writeFile(path, script, "utf8");
  console.log("running pi's installer from " + path);
  const r = await run("sh", [path]);
  if (r.stdout) console.log(r.stdout);
  if (r.code !== 0) {
    throw new Error(
      "pi installer failed (exit " + r.code + "): " + (r.stderr || r.stdout),
    );
  }
  const after = await piVersionOf(g);
  if (!after) {
    throw new Error(
      "the installer finished but " + g.piBin +
        " still reports no version; check that its bin directory is on PATH",
    );
  }
  console.log("pi now reports " + after);
}

/** Move an installed pi to the newest release with pi's own updater. */
async function update(args: Record<string, unknown>, ctx: Ctx): Promise<void> {
  const g = globalsOf(args, ctx);
  const before = await piVersionOf(g);
  if (!before) {
    throw new Error(
      "pi is not installed on this host; run install first",
    );
  }
  const r = await run(g.piBin, ["update"]);
  if (r.stdout) console.log(r.stdout);
  if (r.code !== 0) {
    throw new Error("pi update failed (exit " + r.code + "): " + r.stderr);
  }
  const after = await piVersionOf(g);
  console.log("pi " + before + " -> " + (after || before));
}

/**
 * Write the bundled theme and select it. A theme the person already chose is
 * never overwritten unless force is set, and no other settings key is touched.
 */
async function installTheme(
  args: Record<string, unknown>,
  ctx: Ctx,
): Promise<void> {
  const g = globalsOf(args, ctx);
  const force = args?.force === true;
  const source = join(BUNDLED_THEMES, g.theme + ".json");
  const body = await readFile(source, "utf8");
  const target = themePathOf(g);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, body, "utf8");
  console.log("wrote " + target);
  const settings = (await readJson(settingsPathOf(g))) ?? {};
  const chosen = String(settings.theme ?? "");
  if (chosen === g.theme) {
    console.log("theme " + g.theme + " already selected; settings untouched");
    return;
  }
  if (chosen && !force) {
    console.log(
      "theme " + chosen + " is already selected; left alone (force to switch)",
    );
    return;
  }
  const next = { ...settings, theme: g.theme };
  await mkdir(dirname(settingsPathOf(g)), { recursive: true });
  await writeFile(
    settingsPathOf(g),
    JSON.stringify(next, null, 2) + "\n",
    "utf8",
  );
  console.log("selected theme " + g.theme + " in " + settingsPathOf(g));
}

/** Set only the theme key, for a theme file that is already on disk. */
async function setTheme(
  args: Record<string, unknown>,
  ctx: Ctx,
): Promise<void> {
  const g = globalsOf(args, ctx);
  const settings = (await readJson(settingsPathOf(g))) ?? {};
  const next = { ...settings, theme: g.theme };
  await mkdir(dirname(settingsPathOf(g)), { recursive: true });
  await writeFile(
    settingsPathOf(g),
    JSON.stringify(next, null, 2) + "\n",
    "utf8",
  );
  console.log("selected theme " + g.theme);
}

/** Read-only report of what is installed on this host. */
async function status(args: Record<string, unknown>, ctx: Ctx): Promise<void> {
  const g = globalsOf(args, ctx);
  const o = await observed(g);
  for (const [key, value] of Object.entries(o)) {
    console.log("  " + key + ": " + String(value));
  }
}

/** The pi installer, updater and theme manager. */
export const model = {
  type: "@svendowideit/pi-agent",
  version: "2026.12.13.1",
  globalArguments: GlobalArgsSchema,
  upgrades: [
    {
      toVersion: "2026.12.13.1",
      description:
        "First release: plans, installs and updates pi through pi's own " +
        "installer, writes the bundled Borland Modern Blue theme into the pi " +
        "agent directory, and selects it only when no theme is already " +
        "chosen. Reports what is installed without changing anything.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
  ],
  methods: {
    plan: {
      description:
        "Report what install and installTheme would do on this host, touching nothing.",
      arguments: PlanArgsSchema,
      execute: (args: z.infer<typeof PlanArgsSchema>, ctx: Ctx) =>
        plan(args as Record<string, unknown>, ctx),
    },
    install: {
      description:
        "Install pi through its own installer and verify the version it reports.",
      arguments: InstallArgsSchema,
      execute: (args: z.infer<typeof InstallArgsSchema>, ctx: Ctx) =>
        install(args as Record<string, unknown>, ctx),
    },
    update: {
      description: "Update an installed pi with pi's own updater.",
      arguments: UpdateArgsSchema,
      execute: (args: z.infer<typeof UpdateArgsSchema>, ctx: Ctx) =>
        update(args as Record<string, unknown>, ctx),
    },
    installTheme: {
      description:
        "Write the bundled theme and select it, never replacing a theme already chosen.",
      arguments: ThemeArgsSchema,
      execute: (args: z.infer<typeof ThemeArgsSchema>, ctx: Ctx) =>
        installTheme(args as Record<string, unknown>, ctx),
    },
    setTheme: {
      description: "Select an already-installed theme in pi's settings.",
      arguments: ThemeArgsSchema,
      execute: (args: z.infer<typeof ThemeArgsSchema>, ctx: Ctx) =>
        setTheme(args as Record<string, unknown>, ctx),
    },
    status: {
      description: "Read-only report of pi, its agent directory and its theme.",
      arguments: StatusArgsSchema,
      execute: (args: z.infer<typeof StatusArgsSchema>, ctx: Ctx) =>
        status(args as Record<string, unknown>, ctx),
    },
  },
};
