import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { copyFileSync, cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
// swamp writes .swamp-platform on app init, dev and build
import { swampApp } from "./.swamp-platform/app-sdk/vite.ts";

const here = dirname(fileURLToPath(import.meta.url));
const dist = join(here, "dist");

/** The dashboard reads apps from <repo>/extensions/apps/<name> only. */
const dashboard = resolve(here, "../../../../apps/extension-advisor-app");
const hasDashboard = existsSync(resolve(here, "../../../../apps"));

/** Emit the demo folder after the build that packages the extension. */
function dashboardCopy() {
  return {
    name: "extension-advisor-dashboard-copy",
    apply: "build" as const,
    closeBundle() {
      if (!hasDashboard) return;
      // Replaced, never merged: a stale asset hash would be served forever.
      rmSync(dashboard, { recursive: true, force: true });
      mkdirSync(dashboard, { recursive: true });
      cpSync(dist, join(dashboard, "dist"), { recursive: true });
      copyFileSync(join(here, "app.yaml"), join(dashboard, "app.yaml"));
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), swampApp(), dashboardCopy()],
});

