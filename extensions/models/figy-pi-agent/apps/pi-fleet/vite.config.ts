import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { copyFileSync, cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
// swamp writes .swamp-platform on app init, dev and build
import { swampApp } from './.swamp-platform/app-sdk/vite.ts';

const here = dirname(fileURLToPath(import.meta.url));
const dist = join(here, 'dist');

/**
 * Where this machine's dashboard reads apps from: <repo>/extensions/apps/<name>.
 *
 * swamp discovers apps only there, and the extension manifest may not point
 * outside its own folder ('Path must be relative and must not contain ..'), so the
 * app ships from inside the extension and the dashboard folder is emitted from
 * each build rather than maintained by hand.
 */
const dashboard = resolve(here, '../../../../apps/pi-fleet');
const hasDashboard = existsSync(resolve(here, '../../../../apps'));

/**
 * Emit the dashboard folder from the build that just ran.
 *
 * The build still writes the ordinary `dist/` beside the source, because that is
 * what the extension packages and ships; overriding outDir instead would leave a
 * stale dist behind for packaging to ship. Declared after swampApp() so it runs
 * after the bundling it copies.
 */
function dashboardCopy() {
  return {
    name: 'pi-fleet-dashboard-copy',
    apply: 'build' as const,
    closeBundle() {
      if (!hasDashboard) return;
      // Replaced, never merged: an asset hash from a previous build would
      // otherwise be served by the old index.html forever.
      rmSync(dashboard, { recursive: true, force: true });
      mkdirSync(dashboard, { recursive: true });
      cpSync(dist, join(dashboard, 'dist'), { recursive: true });
      copyFileSync(join(here, 'app.yaml'), join(dashboard, 'app.yaml'));
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), swampApp(), dashboardCopy()],
});

