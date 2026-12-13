/**
 * `@svendowideit/pi-agent` — install, update and theme the pi coding agent.
 * No configuration: pi installs itself where pi installs itself.
 * @module
 */
import { z } from "npm:zod@4";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { homedir, tmpdir } from "node:os";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";

const PI = "pi";
const AGENT_DIR = join(homedir(), ".pi", "agent");
const SETTINGS = join(AGENT_DIR, "settings.json");
const THEMES = join(AGENT_DIR, "themes");
const INSTALLER = "https://pi.dev/install.sh";
const BUNDLED = join(dirname(fileURLToPath(import.meta.url)), "themes");
const DEFAULT_THEME = "borland-modern-blue";
const THEME_FILE = join(THEMES, DEFAULT_THEME + ".json");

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

async function piVersion(): Promise<string> {
  const r = await run(PI, ["--version"]);
  return r.code === 0 ? (r.stdout.split("\n")[0] ?? "").trim() : "";
}

async function writeThemeSetting(
  settingsPath: string,
  theme: string,
): Promise<void> {
  const settings = (await readJson(settingsPath)) ?? {};
  await mkdir(dirname(settingsPath), { recursive: true });
  await writeFile(
    settingsPath,
    JSON.stringify({ ...settings, theme }, null, 2) + "\n",
    "utf8",
  );
}

const EmptyArgs = z.object({}).strict();
const InstallArgs = z.object({
  force: z.boolean().default(false).describe(
    "Reinstall even when pi already reports a version.",
  ),
}).strict();
const ThemeArgs = z.object({
  force: z.boolean().default(false).describe(
    "Select this theme even when another is already chosen.",
  ),
}).strict();
const SelectArgs = z.object({
  theme: z.string().describe("Theme id already present in the agent's themes."),
}).strict();

/** What is here and what would change. Read-only. */
async function plan(): Promise<void> {
  const version = await piVersion();
  const selected = String((await readJson(SETTINGS))?.theme ?? "");
  console.log("pi-agent plan");
  console.log(
    "  pi: " +
      (version || "not installed (would run " + INSTALLER + ")"),
  );
  console.log(
    "  agent dir " + AGENT_DIR +
      (existsSync(AGENT_DIR) ? " (exists)" : " (would be created)"),
  );
  console.log(
    "  theme " + DEFAULT_THEME +
      (existsSync(THEME_FILE) ? " (present)" : " (would be written)"),
  );
  console.log(
    "  selected: " +
      (selected || "none (would select " + DEFAULT_THEME + ")"),
  );
}

/** Install pi with pi's own installer, then verify what pi reports. */
async function install(args: z.infer<typeof InstallArgs>): Promise<void> {
  const before = await piVersion();
  if (before && !args.force) {
    console.log("pi already reports " + before + "; nothing to do");
    return;
  }
  const response = await fetch(INSTALLER);
  if (!response.ok) {
    throw new Error(
      "could not fetch " + INSTALLER + ": HTTP " + response.status,
    );
  }
  const script = await response.text();
  if (script.length < 200 || !script.includes("pi")) {
    throw new Error(
      "the download does not look like pi's installer; refusing to run it",
    );
  }
  console.log(
    "installer sha256 " + createHash("sha256").update(script).digest("hex"),
  );
  const path = join(tmpdir(), "pi-agent-install-" + Date.now() + ".sh");
  await writeFile(path, script, "utf8");
  console.log("running pi's installer from " + path);
  try {
    const r = await run("sh", [path]);
    if (r.stdout) console.log(r.stdout);
    if (r.code !== 0) {
      throw new Error(
        "pi installer failed (exit " + r.code + "): " + (r.stderr || r.stdout),
      );
    }
  } finally {
    await Deno.remove(path).catch(() => {});
  }
  const after = await piVersion();
  if (!after) {
    throw new Error(
      "the installer finished but `pi` does not run here; put pi's bin directory on PATH and retry",
    );
  }
  console.log("pi now reports " + after);
}

/** Update an installed pi with pi's own updater. */
async function update(): Promise<void> {
  const before = await piVersion();
  if (!before) throw new Error("pi is not installed; run install first");
  const r = await run(PI, ["update"]);
  if (r.stdout) console.log(r.stdout);
  if (r.code !== 0) {
    throw new Error("pi update failed (exit " + r.code + "): " + r.stderr);
  }
  const after = await piVersion();
  console.log("pi " + before + " -> " + (after || before));
}

/** Where a theme is written from and to; split out so a test can point
 * every path at a temporary directory. */
export interface ThemeDirs {
  bundled: string;
  themes: string;
  settings: string;
}

/** Write a bundled theme into an agent directory and select it. */
export async function applyTheme(
  dirs: ThemeDirs,
  theme = DEFAULT_THEME,
  force = false,
): Promise<{ wrotePath: string; selected: boolean; skippedReason: string }> {
  const body = await readFile(join(dirs.bundled, theme + ".json"), "utf8");
  const wrotePath = join(dirs.themes, theme + ".json");
  await mkdir(dirs.themes, { recursive: true });
  await writeFile(wrotePath, body, "utf8");
  const selected = String((await readJson(dirs.settings))?.theme ?? "");
  if (selected === theme) {
    return { wrotePath, selected: false, skippedReason: "already selected" };
  }
  if (selected && !force) {
    return {
      wrotePath,
      selected: false,
      skippedReason: selected + " is already selected; left alone",
    };
  }
  await writeThemeSetting(dirs.settings, theme);
  return { wrotePath, selected: true, skippedReason: "" };
}

/** Write the bundled theme, selecting it only when none is chosen yet. */
async function installTheme(args: z.infer<typeof ThemeArgs>): Promise<void> {
  const result = await applyTheme(
    { bundled: BUNDLED, themes: THEMES, settings: SETTINGS },
    DEFAULT_THEME,
    args.force,
  );
  console.log("wrote " + result.wrotePath);
  console.log(
    result.selected
      ? "selected theme " + DEFAULT_THEME
      : "settings untouched: " + result.skippedReason,
  );
}

/** Select a theme that is already on disk. */
async function setTheme(args: z.infer<typeof SelectArgs>): Promise<void> {
  const file = join(THEMES, args.theme + ".json");
  if (!existsSync(file)) {
    throw new Error("no theme file at " + file + "; run installTheme first");
  }
  await writeThemeSetting(SETTINGS, args.theme);
  console.log("selected theme " + args.theme);
}

/** Read-only report of pi, its agent directory and its theme. */
async function status(): Promise<void> {
  const version = await piVersion();
  const selected = String((await readJson(SETTINGS))?.theme ?? "");
  const rows: Array<[string, string]> = [
    ["piVersion", version],
    ["agentDir", AGENT_DIR],
    ["agentDirExists", String(existsSync(AGENT_DIR))],
    ["themeFile", THEME_FILE],
    ["themeInstalled", String(existsSync(THEME_FILE))],
    ["selectedTheme", selected],
  ];
  for (const [key, value] of rows) console.log("  " + key + ": " + value);
}

/** The pi installer, updater and theme manager. */
export const model = {
  type: "@svendowideit/pi-agent",
  version: "2026.12.13.2",
  upgrades: [
    {
      toVersion: "2026.12.13.1",
      description: "First release.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.13.2",
      description:
        "Removes the four global arguments (piBin, agentDir, installerUrl, " +
        "theme) that had no user purpose and broke every method: swamp " +
        "merges globals into each method's arguments, so the strict schemas " +
        "rejected the call. They are constants now — pi installs itself " +
        "where it installs itself. install deletes its temporary installer " +
        "file, and setTheme takes the theme to select.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
  ],
  methods: {
    plan: {
      description:
        "Report what install and installTheme would do, touching nothing.",
      arguments: EmptyArgs,
      execute: () => plan(),
    },
    install: {
      description:
        "Install pi with pi's own installer and verify the version it reports.",
      arguments: InstallArgs,
      execute: (args: z.infer<typeof InstallArgs>) => install(args),
    },
    update: {
      description: "Update an installed pi with pi's own updater.",
      arguments: EmptyArgs,
      execute: () => update(),
    },
    installTheme: {
      description:
        "Write the bundled theme and select it if no theme is chosen yet.",
      arguments: ThemeArgs,
      execute: (args: z.infer<typeof ThemeArgs>) => installTheme(args),
    },
    setTheme: {
      description: "Select a theme that is already installed.",
      arguments: SelectArgs,
      execute: (args: z.infer<typeof SelectArgs>) => setTheme(args),
    },
    status: {
      description: "Read-only report of pi, its agent directory and its theme.",
      arguments: EmptyArgs,
      execute: () => status(),
    },
  },
};
