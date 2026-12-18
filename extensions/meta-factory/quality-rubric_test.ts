/**
 * Unit tests for the meta-factory documentation scorer.
 *
 * @module
 */
import { assert, assertEquals, assertStringIncludes } from "jsr:@std/assert@1";
import {
  checkConfigLifecycle,
  checkDefinitions,
  checkExamples,
  checkExplain,
  checkFastTypes,
  checkFormat,
  checkInstallStep,
  checkManifest,
  checkManual,
  checkNoMethodsSection,
  checkOrder,
  checkPackaging,
  checkPitch,
  checkSections,
  checkSetup,
  checkSingleEntrypoint,
  checkSubstance,
  checkSymbols,
  checkUpgrade,
  checkUserGuidance,
  checkVersionSource,
  configurableSurface,
  countCodeBlocks,
  declaredArtifactFiles,
  describesInstallOrUpgrade,
  extractExamples,
  extractExplainedExamples,
  gradeFor,
  MAX_SCORE,
  parseManifest,
  readmeHeadings,
  renderReadmeTemplate,
  scoreExtension,
  sectionBody,
  sectionPresent,
  SECTIONS,
  SLOW_TYPE_CODES,
  slowTypeCodes,
  WEIGHTS,
} from "./quality-rubric.ts";

const GOOD_README = `# @me/tool

A small swamp extension that does a useful thing for a specific audience. This
first paragraph is intentionally substantive so the README clears the minimum
substance bar: it explains the problem, the audience, and the side effects.

## What it does

Does a useful thing for a specific audience, writing a file and calling an API.
It reads the configured path, validates it, and writes a single result resource.
Nothing else on the host is touched.

## Install

\`\`\`sh
swamp extension pull @me/tool
\`\`\`

## Configuration

Set these global arguments when creating a model:

| Argument | Type | Default | Description |
| -------- | ---- | ------- | ----------- |
| \`path\` | string | \`"."\` | Where to work. |
| \`verbose\` | boolean | \`false\` | Log extra detail. |

## Setup

Configuration is precious and cumulative. Run the setup method to see every
detected value — including config already saved by this or another extension —
and how to change it. Passing values persists them, even when incomplete, and
each capability enables progressively as soon as its config is present.

\`\`\`sh
# Show detected/persisted config and how to change it.
swamp model method run t setup

# Persist a partial value so the next capability switches on.
swamp model method run t setup --input path=/tmp
\`\`\`

## Examples

\`\`\`sh
# Create the model, pointing it at the directory you want to inspect.
swamp model create @me/tool t --global-arg path=/tmp

# Run the primary method to produce the result resource.
swamp model method run t run

# Force a re-run even when a result already exists.
swamp model method run t run --input force=true
\`\`\`

## Upgrade

Upgrade an existing install with the single bundled upgrade workflow. It
migrates the model definition, rebuilds or reconciles anything on the host,
restarts the service, and prompts for any information it cannot infer. It is
idempotent, so re-running it is safe.

\`\`\`sh
# Upgrade an existing model in place.
swamp workflow run @me/tool-upgrade
\`\`\`

## Details

| Method | Arguments | Produces |
| ------ | --------- | -------- |
| \`run\` | none | a \`result\` resource |

Prerequisites: none beyond the swamp CLI. The result resource uses
\`lifetime: infinite\` and keeps ten versions. Re-running is idempotent because
the previous result is overwritten in place rather than appended.
`;

const GOOD_MANIFEST = `manifestVersion: 1
name: "@me/tool"
version: "2026.09.21.1"
description: >
  A small tool that ships one model and one report for a specific audience.

  WHAT IT DOES

    Reads a configured path, validates it, and writes one result resource, so
    you get a single, deterministic answer without hand-running shell tools.
    Prefer it over ad-hoc scripts when you need a repeatable, auditable result.

  INSTALL

      swamp extension pull @me/tool

  DEPENDENCIES

    None — it is self-contained and needs only the swamp CLI.

  RUN

      # Run the primary method to produce a result resource.
      swamp model method run my-tool run

      # Run the bundled workflow to do the whole job end to end.
      swamp workflow run @me/tool

  CONFIGURE

    Set the optional global arguments when creating the model, e.g.
    --global-arg path=/tmp, or override per call with --input.

  SETUP

    Run the setup method to see detected, reused config; it persists partial
    values and enables each capability progressively once enough is provided:

        swamp model method run my-tool setup

  UPGRADE

    Upgrade an existing install with the bundled upgrade workflow; it rebuilds
    anything on the host, migrates the model definition, and is idempotent:

        swamp workflow run @me/tool-upgrade

  WHAT IT INSTALLS

    Nothing — no services, triggers, schedules, or webhooks.

repository: https://github.com/me/tool

license: MIT

additionalFiles:
  - README.md
  - LICENSE.txt

models:
  - tool.ts

platforms: []
`;

Deno.test("parseManifest parses fields", () => {
  const m = parseManifest(GOOD_MANIFEST);
  assertEquals(m.name, "@me/tool");
  assertEquals(m.models, ["tool.ts"]);
  assertEquals(m.platforms, []);
});

Deno.test("declaredArtifactFiles collects across content types", () => {
  const m = parseManifest(`name: "@a/b"
models: [x.ts]
reports: [r.ts]
workflows: [w.yaml]
skills: [s]
`);
  assertEquals(declaredArtifactFiles(m).sort(), [
    "r.ts",
    "s",
    "w.yaml",
    "x.ts",
  ]);
});

Deno.test("countCodeBlocks counts fenced pairs", () => {
  assertEquals(countCodeBlocks("```sh\nx\n```"), 1);
  assertEquals(countCodeBlocks("```sh\nx\n```\n\n```ts\ny\n```"), 2);
  assertEquals(countCodeBlocks("no fences"), 0);
});

Deno.test("readmeHeadings lowercases all headings", () => {
  assertEquals(readmeHeadings("# Title\n## What it does\n"), [
    "title",
    "what it does",
  ]);
});

Deno.test("sectionPresent requires a substantive body", () => {
  const spec = SECTIONS[0];
  assertEquals(sectionPresent("## What it does\n\nreal text here", spec), true);
  assertEquals(sectionPresent("## What it does\n\n", spec), false);
  assertEquals(sectionPresent("# nothing", spec), false);
});

Deno.test("sectionBody stops at the next equal heading", () => {
  const body = sectionBody(
    "## Install\n\nstep\n\n## Examples\n\nx",
    SECTIONS[1],
  );
  assertEquals(body, "step");
});

Deno.test("checkManifest rewards a valid name and real description", () => {
  const good = checkManifest(parseManifest(GOOD_MANIFEST));
  assertEquals(good.earned, WEIGHTS.manifest);
  const bad = checkManifest(parseManifest('name: "nope"\ndescription: TODO\n'));
  assertEquals(bad.earned, 0);
});

Deno.test("checkManual passes a complete user manual", () => {
  const check = checkManual(parseManifest(GOOD_MANIFEST));
  assertEquals(check.earned, WEIGHTS.manual);
  assertEquals(check.status, "pass");
});

Deno.test("checkManual names the missing manual elements", () => {
  const check = checkManual(
    parseManifest('name: "@a/b"\ndescription: "Nope."\n'),
  );
  assertStringIncludes(check.note ?? "", "install");
  assertStringIncludes(check.note ?? "", "run");
  assertEquals(check.status, "fail");
});

Deno.test("checkOrder passes sections in canonical order", () => {
  const check = checkOrder(GOOD_MANIFEST);
  assertEquals(check.earned, WEIGHTS.order);
  assertEquals(check.status, "pass");
});

Deno.test("checkPitch passes a short pitch", () => {
  const check = checkPitch(GOOD_MANIFEST);
  assertEquals(check.earned, WEIGHTS.pitch);
  assertEquals(check.status, "pass");
});

Deno.test("checkPitch rejects a method dump in WHAT IT DOES", () => {
  const dump = GOOD_MANIFEST.replace(
    / {2}WHAT IT DOES\n\n(.*?)\n\n {2}INSTALL/s,
    `  WHAT IT DOES

    A tool.

      run      Does a thing.
      sync     Does another thing.
      reset    Does a third thing.

  INSTALL`,
  );
  const check = checkPitch(dump);
  assertEquals(check.status !== "pass", true);
  assertStringIncludes(check.note ?? "", "method");
});

Deno.test("checkNoMethodsSection rejects a methods section in the manifest", () => {
  const withMethods = GOOD_MANIFEST.replace(
    /( {2}WHAT IT INSTALLS\n\n[^\n]*\n)/,
    `$1\n  METHODS\n\n    run   Read the configured path and write a result resource.\n`,
  );
  const check = checkNoMethodsSection(withMethods);
  assertEquals(check.earned, 0);
  assertEquals(check.status, "fail");
  assertStringIncludes(check.note ?? "", "remove the methods section");
});

Deno.test("checkNoMethodsSection passes a manifest without one", () => {
  const check = checkNoMethodsSection(GOOD_MANIFEST);
  assertEquals(check.earned, WEIGHTS.noMethods);
  assertEquals(check.status, "pass");
});

Deno.test("checkOrder penalises WHAT IT INSTALLS appearing early", () => {
  const reordered = GOOD_MANIFEST.replace(
    /description: >\n([\s\S]*?)\nrepository:/,
    (_m, body) => {
      // Move the WHAT IT INSTALLS block to the top of the manual.
      const lines = (body as string).split("\n");
      const start = lines.findIndex((l) => /WHAT IT INSTALLS/.test(l));
      const block = lines.splice(start, lines.length - start);
      return `description: >\n${
        [...block, "", ...lines].join("\n")
      }\nrepository:`;
    },
  );
  const check = checkOrder(reordered);
  assertEquals(check.status !== "pass", true);
  assertStringIncludes(check.note ?? "", "WHAT IT INSTALLS");
});

Deno.test("checkInstallStep passes a single pull", () => {
  const check = checkInstallStep(GOOD_MANIFEST);
  assertEquals(check.earned, WEIGHTS.install);
  assertEquals(check.status, "pass");
});

Deno.test("checkInstallStep fails a multi-step install (10% penalty)", () => {
  const multi = GOOD_MANIFEST.replace(
    "  INSTALL\n\n      swamp extension pull @me/tool",
    "  INSTALL\n\n      swamp extension source add ./extensions/tool\n\n      swamp extension pull @me/tool",
  );
  const check = checkInstallStep(multi);
  assertEquals(check.earned, 0);
  assertEquals(check.status, "fail");
  assertEquals(WEIGHTS.install, 10);
});

Deno.test("checkSections passes a full contract README", () => {
  const check = checkSections(GOOD_README, parseManifest(GOOD_MANIFEST));
  assertEquals(check.earned, WEIGHTS.sections);
});

Deno.test("checkSections errors on a missing section", () => {
  const noInstall = GOOD_README.replace("## Install", "## Nope");
  const check = checkSections(noInstall, parseManifest(GOOD_MANIFEST));
  assertEquals(check.status, "partial");
  assertStringIncludes(check.note ?? "", "Install");
});

Deno.test("checkSections auto-credits Examples when Configuration is absent", () => {
  const noConfig =
    `# x\n\n## What it does\n\nSomething useful here for a reader.\n\n## Install\n\n\`\`\`sh\nswamp extension pull x\n\`\`\`\n\n## Upgrade\n\nRun the upgrade workflow to rebuild and restart in place.\n\n\`\`\`sh\nswamp workflow run x-upgrade\n\`\`\`\n\n## Details\n\nSome details about the model and its methods.\n`;
  const check = checkSections(noConfig, parseManifest(GOOD_MANIFEST));
  assertStringIncludes(check.note ?? "", "Configuration");
  assertEquals(check.earned, WEIGHTS.sections - 1);
});

Deno.test("checkUpgrade documents a single upgrade workflow", () => {
  const check = checkUpgrade(GOOD_README);
  assertEquals(check.earned, WEIGHTS.upgrade);
  assertEquals(check.status, "pass");
  assertStringIncludes(check.note ?? "", "@me/tool-upgrade");
});

Deno.test("checkUpgrade fails when the section is missing", () => {
  const check = checkUpgrade("# x\n\n## Details\n\nnone");
  assertEquals(check.earned, 0);
  assertEquals(check.status, "fail");
});

Deno.test("checkUpgrade accepts a no-host-artifacts exemption", () => {
  const md =
    "## Upgrade\n\nThe extension installs nothing on the host, so upgrading is\n" +
    "just `swamp extension update @me/tool` — nothing to rebuild.\n";
  const check = checkUpgrade(md);
  assertEquals(check.earned, WEIGHTS.upgrade);
  assertEquals(check.status, "pass");
});

Deno.test("checkUpgrade partial when the entry point is unexplained", () => {
  const md = "## Upgrade\n\n```sh\nswamp workflow run @me/tool-upgrade\n```\n";
  const check = checkUpgrade(md);
  assertEquals(check.earned, Math.round(WEIGHTS.upgrade * 0.75));
  assertEquals(check.status, "partial");
});

Deno.test("checkUpgrade penalises making the user know a name", () => {
  const md =
    "## Upgrade\n\nRun the upgrade workflow and explain what it rebuilds and\n" +
    "restarts automatically:\n\n```sh\n" +
    "swamp workflow run @me/tool-upgrade --input model=my-thing\n```\n";
  const check = checkUpgrade(md);
  assertEquals(check.earned, Math.round(WEIGHTS.upgrade * 0.4));
  assertEquals(check.status, "partial");
  assertStringIncludes(check.note ?? "", "name");
});

Deno.test("checkUpgrade accepts an identity input when discovery is documented", () => {
  const md =
    "## Upgrade\n\nIt discovers and lists every model this repo manages, so you\n" +
    "never have to know a name, then upgrades them automatically. To restrict it\n" +
    "to one you saw in the list:\n\n```sh\n" +
    "swamp workflow run @me/tool-upgrade --input model=my-thing\n```\n";
  const check = checkUpgrade(md);
  assertEquals(check.earned, WEIGHTS.upgrade);
  assertEquals(check.status, "pass");
});

Deno.test("checkSubstance requires length, blocks, and a table", () => {
  const check = checkSubstance(GOOD_README);
  assertEquals(check.earned, WEIGHTS.substance);
  const thin = checkSubstance("# x\n\nshort");
  assertEquals(thin.earned, 0);
});

Deno.test("checkPackaging requires README and license files", () => {
  const good = checkPackaging(parseManifest(GOOD_MANIFEST));
  assertEquals(good.earned, WEIGHTS.packaging);
  const bad = checkPackaging(
    parseManifest('name: "@a/b"\nadditionalFiles: [foo.txt]\n'),
  );
  assertEquals(bad.earned, 0);
});

Deno.test("checkSymbols scores JSDoc coverage fraction", () => {
  const docJson = {
    nodes: {
      "file:///a.ts": {
        symbols: [
          { declarations: [{ jsDoc: { doc: "documented" } }] },
          { declarations: [{ jsDoc: {} }] },
        ],
      },
    },
  };
  const check = checkSymbols(docJson);
  assertEquals(check.earned, Math.round(WEIGHTS.symbols / 2));
  assertEquals(check.status, "partial");
});

Deno.test("checkFormat passes a well-spaced manifest", () => {
  const check = checkFormat(GOOD_MANIFEST);
  assertEquals(check.earned, WEIGHTS.format);
  assertEquals(check.status, "pass");
});

Deno.test("checkFormat flags an inline one-line description", () => {
  const flat = `manifestVersion: 1
name: "@me/tool"
description: "one long line that is not a literal block and has no spacing at all"
models:
  - tool.ts
`;
  const check = checkFormat(flat);
  assertStringIncludes(check.note ?? "", "literal block");
  assertEquals(check.status, "partial");
});

Deno.test("checkFormat flags a description without blank-line separation", () => {
  const dense = `manifestVersion: 1
name: "@me/tool"
description: >
  Line one of the manual.
  Line two immediately after with no blank line.
  Line three.

models:
  - tool.ts
`;
  const check = checkFormat(dense);
  assertStringIncludes(check.note ?? "", "blank lines");
  assertEquals(check.status, "partial");
});

Deno.test("extractExamples finds swamp invocations only", () => {
  const text = `Some prose.
swamp model method run my-model run
# a comment
swamp workflow run my-flow
echo not-a-swamp-command
  swamp extension pull @me/tool`;
  const found = extractExamples(text);
  assertEquals(found.length, 3);
  assertStringIncludes(found[0], "swamp model method run");
});

Deno.test("extractExamples counts the current behavior spelling", () => {
  const text = [
    "# Show what a method does, so the manual is usable.",
    "swamp behavior run @me/tool run",
    "swamp behavior run @me/tool other --input since=2026-06-16",
  ].join("\n");
  const found = extractExamples(text);
  assertEquals(found.length, 2);
  assertStringIncludes(found[0], "swamp behavior run");
});

Deno.test("checkExamples rewards distinct functional commands", () => {
  const manifest = `description: >
  MANUAL

      swamp extension pull @me/tool

      swamp model method run my-model run

      swamp workflow run @me/tool

models:
  - tool.ts
`;
  const { check, examples } = checkExamples(manifest, "");
  assertEquals(check.earned, WEIGHTS.examples);
  assertEquals(examples.filter((e) => e.functional).length, 3);
});

Deno.test("extractExplainedExamples attributes a comment to its command", () => {
  const text = `\`\`\`sh
# Run the primary method to produce a result resource.
swamp model method run t run

# Run the whole job end to end.
swamp workflow run @me/tool
\`\`\``;
  const found = extractExplainedExamples(text);
  assertEquals(found.length, 2);
  assertEquals(found[0].explained, true);
  assertEquals(found[1].explained, true);
});

Deno.test("extractExplainedExamples leaves a bare command list unexplained", () => {
  const text = `## Examples

\`\`\`sh
swamp model method run t run
swamp workflow run @me/tool
\`\`\``;
  const found = extractExplainedExamples(text);
  assertEquals(found.length, 2);
  assertEquals(found[0].explained, false);
  assertEquals(found[1].explained, false);
});

Deno.test("extractExplainedExamples lets prose introduce a block", () => {
  const text = `Compiling in extra modules needs a different create command:

\`\`\`sh
swamp model create @me/tool t --global-arg 'plugins:json=["a/b"]'
swamp model method run t install
\`\`\``;
  const found = extractExplainedExamples(text);
  assertEquals(found.length, 2);
  assertEquals(found[0].explained, true);
  assertEquals(found[1].explained, true);
});

Deno.test("checkExplain passes when every command is explained", () => {
  const examples = [
    {
      source: "manifest" as const,
      command: "swamp extension pull @me/tool",
      functional: true,
      explained: false,
    },
    {
      source: "manifest" as const,
      command: "swamp model method run t run",
      functional: true,
      explained: true,
    },
  ];
  const check = checkExplain(examples);
  assertEquals(check.earned, WEIGHTS.explain);
  assertEquals(check.status, "pass");
});

Deno.test("checkExplain fails an unexplained command", () => {
  const examples = [
    {
      source: "readme" as const,
      command: "swamp model method run t run",
      functional: true,
      explained: false,
    },
    {
      source: "readme" as const,
      command: "swamp workflow run @me/tool",
      functional: true,
      explained: true,
    },
  ];
  const check = checkExplain(examples);
  assertEquals(check.earned, Math.round(WEIGHTS.explain / 2));
  assertStringIncludes(check.note ?? "", "no explanation");
});

Deno.test("checkExplain exempts the self-evident install command", () => {
  const check = checkExplain([
    {
      source: "manifest" as const,
      command: "swamp extension pull @me/tool",
      functional: true,
      explained: false,
    },
  ]);
  assertEquals(check.earned, WEIGHTS.explain);
  assertEquals(check.status, "pass");
});

Deno.test("checkExamples rejects placeholder commands", () => {
  const manifest = `description: >
  Run:

      swamp model method run <name> run

models:
  - tool.ts
`;
  const { check, examples } = checkExamples(manifest, "");
  assertEquals(check.status, "fail");
  assertEquals(examples[0].functional, false);
});

Deno.test("checkDefinitions passes with no issues", () => {
  const check = checkDefinitions([]);
  assertEquals(check.earned, WEIGHTS.creation);
  assertEquals(check.status, "pass");
});

Deno.test("checkDefinitions fails on a copied or hand-written definition", () => {
  const check = checkDefinitions([
    {
      severity: "error",
      rule: "id-duplicate",
      message: "copied",
      path: "models/copy.yaml",
    },
  ]);
  assertEquals(check.earned, 0);
  assertEquals(check.status, "fail");
  assertStringIncludes(check.note ?? "", "swamp model create");
});

Deno.test("checkDefinitions does not penalise advisory warnings", () => {
  const check = checkDefinitions([
    { severity: "warning", rule: "create-unconfirmed", message: "no command" },
    { severity: "warning", rule: "name-missing", message: "no name" },
  ]);
  assertEquals(check.earned, WEIGHTS.creation);
  assertEquals(check.status, "pass");
  assertStringIncludes(check.note ?? "", "advisory");
});

Deno.test("checkVersionSource passes when the version comes from the manifest", () => {
  const check = checkVersionSource([]);
  assertEquals(check.earned, WEIGHTS.versionSource);
  assertEquals(check.status, "pass");
});

Deno.test("checkVersionSource fails on a model/instance version reference", () => {
  const check = checkVersionSource([
    {
      severity: "error",
      rule: "model-version-used",
      message: "used model.version",
      path: "tool.ts",
      line: 12,
    },
  ]);
  assertEquals(check.earned, 0);
  assertEquals(check.status, "fail");
  assertStringIncludes(check.note ?? "", "manifest.yaml");
});

Deno.test("model and extension versions are not required to be in lock-step", () => {
  // The check consumes issues, never the version values, so an extension whose
  // model schema version differs from the manifest version still passes.
  assertEquals(checkVersionSource([]).status, "pass");
});

Deno.test("configurableSurface detects a real Configuration table", () => {
  const withTable =
    "## Configuration\n\n| Argument | Type | Description |\n| --- | --- | --- |\n| `path` | string | Where. |\n";
  assertEquals(configurableSurface(withTable), true);
  const headingOnly =
    "## Configuration\n\n| Argument | Type | Description |\n| --- | --- | --- |\n";
  assertEquals(configurableSurface(headingOnly), false);
  assertEquals(configurableSurface("# x\n\n## Details\n\nnone"), false);
  const inputMention = "## Configuration\n\nSet `--input foo` to change it.\n";
  assertEquals(configurableSurface(inputMention), true);
});

Deno.test("checkSetup accepts a behavior run setup command", () => {
  // The current spelling must count: `swamp behavior run <name> setup`.
  const md =
    "## Configuration\n\n| Global | Default | Meaning |\n| --- | --- | --- |\n" +
    "| `bin` | `vim` | binary |\n\n## Setup\n\n" +
    "Run the setup method to detect existing config and reuse it; partial " +
    "values are persisted so capabilities enable progressively, and the run " +
    "stops on a blocking failure after verifying the real state.\n\n" +
    "```sh\nswamp behavior run vim setup\n```\n";
  const check = checkSetup(md, true);
  assertEquals(check.status, "pass");
});

Deno.test("checkSetup credits an extension with no configurable surface", () => {
  const check = checkSetup("# x\n\n## Details\n\nnothing to configure");
  assertEquals(check.earned, WEIGHTS.setup);
  assertEquals(check.status, "pass");
});

Deno.test("checkSetup fails when the Configuration surface has no Setup section", () => {
  const md =
    "## Configuration\n\n| Argument | Type | Description |\n| --- | --- | --- |\n| `path` | string | Where. |\n";
  const check = checkSetup(md);
  assertEquals(check.earned, 0);
  assertEquals(check.status, "fail");
  assertStringIncludes(check.note ?? "", "## Setup");
});

Deno.test("checkSetup rewards the full config-lifecycle story", () => {
  const md = `## Configuration

| Argument | Type | Description |
| --- | --- | --- |
| \`path\` | string | Where. |

## Setup

Run the setup method to see config detected from this or another extension and
already saved; partial values are persisted, and each capability enables
progressively once enough is provided. It verifies the actual state before
reporting it, stops on a blocking failure, and says how long until a DNS change
is ready.

\`\`\`sh
swamp model method run t setup
\`\`\`
`;
  const check = checkSetup(md);
  assertEquals(check.earned, WEIGHTS.setup);
  assertEquals(check.status, "pass");
});

Deno.test("checkSetup is partial when the section omits the lifecycle story", () => {
  const md =
    "## Configuration\n\n| Argument | Type | Description |\n| --- | --- | --- |\n| `path` | string | Where. |\n\n" +
    "## Setup\n\nRun setup to see the settings.\n\n```sh\nswamp model method run t setup\n```\n";
  const check = checkSetup(md);
  assert(check.earned > 0 && check.earned < WEIGHTS.setup);
  assertEquals(check.status, "partial");
});

Deno.test("checkSetup flags a section that reports intended state only", () => {
  const md =
    "## Configuration\n\n| Argument | Type | Description |\n| --- | --- | --- |\n| `path` | string | Where. |\n\n" +
    "## Setup\n\nRun the setup method to see detected config; values are persisted " +
    "and capabilities enable progressively on approval.\n\n```sh\n" +
    "swamp model method run t setup\n```\n";
  const check = checkSetup(md);
  assertStringIncludes(check.note ?? "", "verified");
});

Deno.test("checkConfigLifecycle passes with no config-lifecycle issues", () => {
  const check = checkConfigLifecycle([]);
  assertEquals(check.earned, WEIGHTS.configLifecycle);
  assertEquals(check.status, "pass");
});

Deno.test("checkConfigLifecycle reports warnings but keeps full credit", () => {
  const check = checkConfigLifecycle([
    { severity: "warning", rule: "config-not-reused", message: "no peer read" },
  ]);
  assertEquals(check.earned, WEIGHTS.configLifecycle);
  assertEquals(check.status, "pass");
  assertStringIncludes(check.note ?? "", "advisory");
});

Deno.test("checkConfigLifecycle fails on a structural error", () => {
  const check = checkConfigLifecycle([
    {
      severity: "error",
      rule: "setup-method-missing",
      message: "has config args but no setup method",
      path: "tool.ts",
      line: 12,
    },
  ]);
  assertEquals(check.earned, 0);
  assertEquals(check.status, "fail");
  assertStringIncludes(check.note ?? "", "setup-method-missing");
});

Deno.test("the weighted maximum stays 100", () => {
  assertEquals(MAX_SCORE, 100);
});

Deno.test("checkUserGuidance fails on any substitution placeholder", () => {
  const clean = checkUserGuidance([]);
  assertEquals(clean.earned, WEIGHTS.userGuidance);
  assertEquals(clean.status, "pass");

  const bad = checkUserGuidance([
    {
      severity: "error",
      rule: "substitution-placeholder",
      message: "print the real value",
      placeholder: "<serve-unit>",
      command: "systemctl --user status <serve-unit>",
      line: 12,
      path: "linkdrop.ts",
    },
  ]);
  assertEquals(bad.earned, 0);
  assertEquals(bad.status, "fail");
  assertStringIncludes(bad.note ?? "", "<serve-unit>");
});

Deno.test("gradeFor maps score bands", () => {
  assertEquals(gradeFor(95), "A");
  assertEquals(gradeFor(80), "B");
  assertEquals(gradeFor(65), "C");
  assertEquals(gradeFor(45), "D");
  assertEquals(gradeFor(10), "F");
});

Deno.test("scoreExtension totals to MAX_SCORE for a perfect extension", () => {
  const result = scoreExtension({
    manifest: parseManifest(GOOD_MANIFEST),
    manifestSource: GOOD_MANIFEST,
    readme: GOOD_README,
    types: ["@me/tool"],
    methodsByType: { "@me/tool": ["run"] },
    docJson: {
      nodes: {
        "file:///a.ts": {
          symbols: [{ declarations: [{ jsDoc: { doc: "x" } }] }],
        },
      },
    },
    lintStdout: "",
    depsAudited: true,
    depsPassed: true,
  });
  assertEquals(result.earnedMax, MAX_SCORE);
  assertEquals(result.score, 100);
  assertEquals(result.grade, "A");
  assertEquals(result.coverage.length, 1);
  assertEquals(result.nextActions.length, 0);
});

Deno.test("scoreExtension flags an undocumented method", () => {
  const result = scoreExtension({
    manifest: parseManifest(GOOD_MANIFEST),
    readme: GOOD_README,
    types: ["@me/tool"],
    methodsByType: { "@me/tool": ["run", "unlistedMethod"] },
    lintStdout: "",
    depsAudited: false,
  });
  const missing = result.coverage.filter((c) => !c.documented);
  assertEquals(missing.map((c) => c.name), ["unlistedMethod"]);
  assertEquals(result.nextActions.some((a) => a.startsWith("coverage")), true);
});

Deno.test("slowTypeCodes extracts only slow-type codes", () => {
  const diags = [
    "error[missing-jsdoc]: exported symbol is missing JSDoc documentation",
    "error[private-type-ref]: public type 'x' references private type 'Y'",
    "error[missing-return-type]: exported function is missing a return type",
  ].join("\n");
  assertEquals(slowTypeCodes(diags), [
    "missing-return-type",
    "private-type-ref",
  ]);
  assertEquals(slowTypeCodes("error[missing-jsdoc]: only jsdoc"), []);
  assertEquals(SLOW_TYPE_CODES.has("private-type-ref"), true);
  assertEquals(SLOW_TYPE_CODES.has("missing-jsdoc"), false);
});

Deno.test("slowTypeCodes tolerates ANSI-colored diagnostics", () => {
  // `deno` colorizes output; the ESC sequences must not hide the codes.
  const ansi = "\u001b[0m\u001b[1m\u001b[31merror[private-type-ref]\u001b[0m:" +
    " public type 'x'";
  assertEquals(slowTypeCodes(ansi), ["private-type-ref"]);
  // Slow types carry no weight, so they are reported rather than failed.
  const check = checkFastTypes(ansi);
  assertEquals(check.status, "pass");
  assertStringIncludes(check.note ?? "", "not scored");
});

Deno.test("checkFastTypes passes on empty diagnostics", () => {
  assertEquals(checkFastTypes("").status, "pass");
});

Deno.test("checkFastTypes ignores jsdoc-only diagnostics", () => {
  const check = checkFastTypes(
    "error[missing-jsdoc]: exported symbol is missing JSDoc documentation",
  );
  assertEquals(check.status, "pass");
  assertEquals(check.earned, WEIGHTS.fasttypes);
});

Deno.test("checkFastTypes reports a slow-type diagnostic without scoring it", () => {
  // A zero weight must not become a permanent ❌: the reader is told what was
  // found, and the score is untouched (MAX_SCORE still totals 100).
  const check = checkFastTypes(
    "error[private-type-ref]: public type 'x' references private type 'Y'",
  );
  assertEquals(WEIGHTS.fasttypes, 0);
  assertEquals(check.status, "pass");
  assertEquals(check.earned, 0);
  assertStringIncludes(check.note ?? "", "private-type-ref");
  assertStringIncludes(check.note ?? "", "not scored");
});

Deno.test("renderReadmeTemplate produces every canonical section", () => {
  const md = renderReadmeTemplate(parseManifest(GOOD_MANIFEST));
  for (const spec of SECTIONS) {
    assertStringIncludes(md, `## ${spec.heading}`);
  }
});

Deno.test("checkManual accepts a vault RUN command as a runnable example", () => {
  const check = checkManual(
    parseManifest(`name: "@me/vault"
description: >
  Stores secrets.

  WHAT IT DOES

    Stores encrypted secrets so they survive restarts.

  INSTALL

      swamp extension pull @me/vault

  DEPENDENCIES

    None.

  RUN

      swamp vault create @me/vault my-vault

  CONFIGURE

    Set --config credstoreDir.

  SETUP

    Run the setup method to see detected/reused config; it persists partial
    values and enables capabilities progressively.

  UPGRADE

    Upgrade in place with the bundled workflow; it rebuilds the vault store and
    is idempotent.

        swamp workflow run @me/vault-upgrade

  WHAT IT INSTALLS

    Nothing.
`),
  );
  assertEquals(check.status, "pass");
});

Deno.test("checkManual accepts a behavior RUN command as a runnable example", () => {
  const check = checkManual(
    parseManifest(`name: "@me/vim"
description: >
  Drives the editor a person is watching.

  WHAT IT DOES

    Drives the Vim server the person is already looking at, so an agent edit
    lands in the buffer they are reading instead of in a private copy.

  INSTALL

      swamp extension pull @me/vim

  DEPENDENCIES

    None beyond Vim itself with clientserver and textprop support.

  RUN

      swamp behavior run vim read

  CONFIGURE

    Set the server name the open method reports for this space.

  UPGRADE

    It installs nothing on the host, so a swamp extension update is the whole
    upgrade; the bundled runtime is re-sourced automatically on the next call.

  WHAT IT INSTALLS

    No services, daemons or cron entries.
`),
    false,
  );
  assertEquals(check.status, "pass");
});

// ---------------------------------------------------------------------------
// One install-or-upgrade workflow
// ---------------------------------------------------------------------------

/** A manifest that declares the given lifecycle workflow files. */
function manifestWithWorkflows(
  files: string[],
  { installsHost = true }: { installsHost?: boolean } = {},
): string {
  const withWorkflows = GOOD_MANIFEST.replace(
    "models:\n  - tool.ts",
    `models:\n  - tool.ts\n\nworkflows:\n${
      files.map((f) => `  - ${f}`).join("\n")
    }`,
  );
  if (!installsHost) return withWorkflows;
  return withWorkflows.replace(
    "    Nothing — no services, triggers, schedules, or webhooks.",
    "    A systemd user service and the CLI it registers on PATH.",
  );
}

Deno.test("checkSingleEntrypoint fails an install + upgrade pair", () => {
  const raw = manifestWithWorkflows(["tool-install.yaml", "tool-upgrade.yaml"]);
  const check = checkSingleEntrypoint(parseManifest(raw), raw, GOOD_README);
  assertEquals(check.status, "fail");
  assertEquals(check.earned, 0);
  assertStringIncludes(check.note ?? "", "tool-install.yaml");
  assertStringIncludes(check.note ?? "", "install when it");
  assertStringIncludes(check.note ?? "", "delete");
});

Deno.test("checkSingleEntrypoint credits a single documented workflow", () => {
  const raw = manifestWithWorkflows(["tool-upgrade.yaml"]);
  const readme = GOOD_README.replace(
    "## Upgrade",
    "## Upgrade\n\nA fresh machine and an existing one run the same command: it installs when the tool is absent and upgrades when it is present.",
  );
  const check = checkSingleEntrypoint(parseManifest(raw), raw, readme);
  assertEquals(check.status, "pass");
  assertEquals(check.earned, WEIGHTS.singleEntrypoint);
  assertStringIncludes(check.note ?? "", "tool-upgrade.yaml");
});

Deno.test("checkSingleEntrypoint asks for the fresh-install half", () => {
  const raw = manifestWithWorkflows(["tool-upgrade.yaml"]);
  const bare = GOOD_MANIFEST.replace(
    /UPGRADE\n[\s\S]*?WHAT IT INSTALLS/,
    "UPGRADE\n\n    Run the upgrade workflow.\n\n  WHAT IT INSTALLS",
  );
  const check = checkSingleEntrypoint(parseManifest(raw), raw, bare);
  assertEquals(check.status, "partial");
  assertEquals(check.earned, Math.round(WEIGHTS.singleEntrypoint * 0.5));
  assertStringIncludes(check.note ?? "", "absent");
});

Deno.test("checkSingleEntrypoint credits an extension with no lifecycle workflow", () => {
  const raw = GOOD_MANIFEST; // no `workflows:` at all
  const check = checkSingleEntrypoint(parseManifest(raw), raw, GOOD_README);
  assertEquals(check.status, "pass");
  assertEquals(check.earned, WEIGHTS.singleEntrypoint);
  assertStringIncludes(check.note ?? "", "no install/upgrade workflow");
});

Deno.test("checkSingleEntrypoint ignores workflows that are not the lifecycle", () => {
  const raw = manifestWithWorkflows(["tool-setup.yaml", "tool-report.yaml"]);
  const check = checkSingleEntrypoint(parseManifest(raw), raw, GOOD_README);
  assertEquals(check.status, "pass");
  assertEquals(check.earned, WEIGHTS.singleEntrypoint);
});

Deno.test("describesInstallOrUpgrade recognizes the honest phrasings", () => {
  assert(describesInstallOrUpgrade("it installs or upgrades the tool"));
  assert(
    describesInstallOrUpgrade("upgrades an install, and installs it first"),
  );
  assert(describesInstallOrUpgrade("installs when the tool is missing"));
  assert(
    describesInstallOrUpgrade("if there is no install yet it installs it"),
  );
  assert(describesInstallOrUpgrade("use it for a fresh install too"));
  assert(!describesInstallOrUpgrade("Run the upgrade workflow."));
  assert(!describesInstallOrUpgrade("It upgrades an existing tool."));
});

Deno.test("checkSingleEntrypoint honours the no-host-artifacts exemption", () => {
  const raw = manifestWithWorkflows(["tool-upgrade.yaml"], {
    installsHost: false,
  });
  const check = checkSingleEntrypoint(parseManifest(raw), raw, GOOD_README);
  assertEquals(check.status, "pass");
  assertEquals(check.earned, WEIGHTS.singleEntrypoint);
  assertStringIncludes(check.note ?? "", "installs nothing on the host");
});
