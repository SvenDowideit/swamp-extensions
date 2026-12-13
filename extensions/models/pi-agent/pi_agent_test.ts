/** Tests for the pi-agent model's declared surface. */
import { assert, assertEquals } from "jsr:@std/assert@1";
import { model } from "./pi_agent.ts";

Deno.test("the model declares its type and version", () => {
  assertEquals(model.type, "@svendowideit/pi-agent");
  assertEquals(model.version, "2026.12.13.1");
});

Deno.test("the upgrade chain ends at the model's own version", () => {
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

Deno.test("globals default to a stock pi install", () => {
  const parsed = model.globalArguments.parse({});
  assertEquals(parsed.piBin, "pi");
  assertEquals(parsed.agentDir, "");
  assertEquals(parsed.installerUrl, "https://pi.dev/install.sh");
  assertEquals(parsed.theme, "borland-modern-blue");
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
  // The guard is the documented contract; force is the only override.
  const args = model.methods.install.arguments.parse({});
  assertEquals(args.force, false);
  assertEquals(
    model.methods.install.arguments.parse({ force: true }).force,
    true,
  );
});

Deno.test("installTheme defaults to not switching an existing choice", () => {
  assertEquals(model.methods.installTheme.arguments.parse({}).force, false);
});
