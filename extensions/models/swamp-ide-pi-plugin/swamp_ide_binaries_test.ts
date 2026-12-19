// pi auto-discovers every file in its extensions directory as an extension and
// refuses one whose default export is not a factory. Every module this addin
// installs sits in that directory, so each must declare one - a library module
// exports an inert factory that registers nothing. Missing this broke a pi
// start with "Extension does not export a valid factory function".
import { assert } from "jsr:@std/assert@1";

const here = new URL(".", import.meta.url);

const installed = [
  "pi/swamp-ide.ts",
  "pi/swamp-ide-guard.ts",
  "pi/swamp-ide-policy.ts",
  "pi/swamp-ide-lock.ts",
  "pi/swamp-ide-image.ts",
  "pi/swamp-ide-image-call.ts",
];

Deno.test("every module pi loads exports a factory default", async () => {
  for (const file of installed) {
    const text = await Deno.readTextFile(new URL(file, here));
    assert(
      /export default (async )?function/.test(text),
      file + " declares no default factory, so pi will refuse to load it",
    );
  }
});
