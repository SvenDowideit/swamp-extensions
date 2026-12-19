import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import { renderPage, THEME_FILE, THEME_JS } from '../../html_page.ts';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '../../../..');

/** The page the last analysis wrote, when this machine has run one. */
function generated(): string {
  const file = join(repoRoot, 'release-train.html');
  return existsSync(file) ? readFileSync(file, 'utf8') : '';
}

/** The app serves that page unchanged; it is the same document, not a copy. */
function swampPage(): Plugin {
  return {
    name: 'release-train-page',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: THEME_FILE,
        source: THEME_JS,
      });
    },
    transformIndexHtml() {
      return {
        html: generated() ||
          renderPage({ nodes: [], graph: {}, plan: {}, summary: {} }),
        tags: [],
      };
    },
  };
}

export default defineConfig({ plugins: [swampPage()] });
