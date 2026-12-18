/**
 * Test-coverage metrics for a candidate extension's documented surface.
 *
 * A `test-factory.yaml` is only as good as what it exercises. This module
 * answers two questions, purely (no filesystem, no subprocess):
 *
 *   1. How many distinct `swamp …` commands does the manifest `description:`
 *      show to the user, and how many of those does the acceptance test suite
 *      actually run? (the "documented" axis)
 *   2. Of every method the extension ships across its declared model types, and
 *      every workflow it declares, how many does the suite exercise? (the
 *      "surface" axis)
 *
 * A documented command and a test command are matched by a *normalized key*
 * rather than by literal text, because a test must bind the documented command
 * to its own instance (`swamp model method run e2e-caddy installCaddy`) whereas
 * the manifest shows a friendlier one (`… my-caddy installCaddy`). The key keeps
 * the meaningful part — the method name — and drops the instance name.
 *
 * @module
 */
import type { TestSpec } from "./tests.ts";

/** A declared model type and the method names its source exports. */
export interface TypeMethods {
  /** Model type, e.g. `@acme/thing`. */
  type: string;
  /** Method keys found in the model's `methods:` block. */
  methods: string[];
}

/** A `swamp …` command found in a manifest description or a test step. */
export interface CommandRef {
  /** The command line that was parsed. */
  command: string;
  /** Top-level swamp group: `model`, `workflow`, `data`, `extension`, … */
  group: string;
  /** Second-level verb: `create`, `run`, `get`, `method`, `edit`, … */
  verb: string;
  /** Model type for a `model` group command, when present. */
  type?: string;
  /** Method name for `swamp model … method run <method>`. */
  method?: string;
  /** Model instance for `model method run` / `model get` / `model edit`. */
  instance?: string;
  /** Workflow name for `workflow run|validate|create <name>`. */
  workflow?: string;
}

/**
 * Coverage of the shipped method/workflow surface by the test suite.
 *
 * Both the full set and the exercised subset are stored as the literal
 * `type.method` / workflow names, so a reader sees exactly what is covered and
 * what is not — the counts are just each list's length.
 */
export interface SurfaceCoverage {
  /** Number of declared model types scanned. */
  types: number;
  /** Every declared method, as `type.method`. */
  methods: string[];
  /** Declared methods at least one test step runs, as `type.method`. */
  methodsCovered: string[];
  /** Every declared workflow name. */
  workflows: string[];
  /** Declared workflow names at least one test step runs. */
  workflowsCovered: string[];
}

/**
 * The full coverage report for one candidate extension.
 *
 * Every field is a literal list (or a count of one); nothing is a normalized
 * key, so the stored resource is self-describing. `documentedCommands` is the
 * set of commands the manifest `description:` shows the user;
 * `documentedCovered`/`uncoveredCommands` partition it by whether the tests
 * exercise it.
 */
export interface CoverageReport {
  /** Number of documented acceptance tests in `test-factory.yaml`. */
  testCount: number;
  /** Distinct swamp commands the test steps invoke, as written. */
  testCommands: string[];
  /** Distinct swamp commands the manifest `description:` shows, as written. */
  documentedCommands: string[];
  /** Documented commands a test step also runs, as written. */
  documentedCovered: string[];
  /** Documented commands no test step runs, as written. */
  uncoveredCommands: string[];
  /** Shipped-surface axis. */
  surface: SurfaceCoverage;
}

/** A line that begins a swamp invocation (with an optional `$`/`#` prompt). */
const SWAMP_INVOCATION = /^\s*(?:\$#?\s*)?swamp\s+/;

/**
 * Recognized swamp groups and their verbs.
 *
 * The description block is wrapped prose, so a line can begin with the literal
 * word "swamp" mid-sentence ("swamp model becomes a table", "swamp container to
 * several networks"). Requiring a known group *and* verb is what separates a
 * real invocation from such a line. A `null` value means the group takes no
 * sub-verb (`swamp audit`, `swamp serve`, `swamp init`, `swamp doctor X`).
 */
const KNOWN: Record<string, Set<string> | null> = {
  model: new Set([
    "cancel",
    "create",
    "delete",
    "edit",
    "evaluate",
    "get",
    "list",
    "method",
    "output",
    "search",
    "type",
    "validate",
  ]),
  behavior: new Set([
    "cancel",
    "create",
    "delete",
    "edit",
    "get",
    "list",
    "run",
    "search",
    "type",
    "validate",
  ]),
  workflow: new Set([
    "cancel",
    "create",
    "delete",
    "describe",
    "edit",
    "get",
    "history",
    "list",
    "resume",
    "run",
    "search",
    "validate",
  ]),
  data: new Set(["delete", "export", "get", "list", "query", "versions"]),
  extension: new Set([
    "fmt",
    "info",
    "install",
    "list",
    "pull",
    "push",
    "quality",
    "remove",
    "search",
    "source",
    "trust",
    "update",
    "version",
  ]),
  vault: new Set([
    "create",
    "delete",
    "edit",
    "get",
    "list",
    "list-keys",
    "put",
    "read-secret",
    "rename",
    "status",
  ]),
  report: new Set(["delete", "get", "list", "run"]),
  auth: new Set(["login", "logout", "status", "token"]),
  datastore: new Set(["migrate", "setup", "status", "test"]),
  serve: null,
  init: null,
  audit: null,
  doctor: null,
};

/** The verb from a token, treating a flag as "no verb". */
function verbToken(token: string | undefined): string {
  return token && !token.startsWith("-") ? token : "";
}

/**
 * Split a shell-ish line into tokens, honouring single/double quotes.
 *
 * Deliberately small: a command's exact quoting does not matter for matching —
 * only the positional tokens (`model`, `method`, `run`, the method name) do — so
 * quotes are simply stripped from each token.
 */
export function tokenize(line: string): string[] {
  const out: string[] = [];
  const re = /'([^']*)'|"([^"]*)"|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line)) !== null) {
    out.push(m[1] ?? m[2] ?? m[3] ?? "");
  }
  return out;
}

/** True when a token is a flag (`--input`, `--type=…`) or a bare `-`. */
function isFlag(token: string): boolean {
  return token.startsWith("-");
}

/** The first non-flag token at or after `from`. */
function firstPositional(tokens: string[], from: number): string | undefined {
  for (let i = from; i < tokens.length; i++) {
    if (!isFlag(tokens[i])) return tokens[i];
  }
  return undefined;
}

/** Normalize a name for matching: lower-case, strip quotes and a trailing `,`. */
export function normalizeName(value: string): string {
  return value.replace(/^["']|["',]$/g, "").toLowerCase();
}

/**
 * Parse the first `swamp …` invocation in a line into a {@link CommandRef}.
 *
 * Returns `null` when the line does not begin a swamp invocation. Only the first
 * line of a multi-line command is parsed: line continuations carry flags, not a
 * new command.
 */
export function parseSwampCommand(line: string): CommandRef | null {
  const trimmed = line.replace(/^\s*\$#?\s*/, "");
  if (!SWAMP_INVOCATION.test(line)) return null;
  const tokens = tokenize(trimmed);
  if (tokens[0] !== "swamp") return null;
  const group = tokens[1] ?? "";
  if (!group || !(group in KNOWN)) return null;
  const knownVerbs = KNOWN[group];
  // `swamp model <@type> method run …` puts a type before the verb; treat the
  // token after it as the verb for validation.
  const rawVerb = verbToken(tokens[2]);
  const verb = rawVerb.startsWith("@") && verbToken(tokens[3])
    ? verbToken(tokens[3])
    : rawVerb;
  if (knownVerbs && !knownVerbs.has(verb)) return null;

  const ref: CommandRef = {
    command: trimmed.replace(/\\\s*$/, "").trimEnd(),
    group,
    verb: "",
  };

  if (group === "model") {
    let verb = tokens[2] ?? "";
    // `swamp model <type> method run …` — a type before the `method` keyword.
    if (verb.startsWith("@") && tokens[3] === "method") {
      ref.type = verb;
      verb = tokens[3] ?? "";
    }
    ref.verb = verb;
    if (verb === "method") {
      // Two accepted forms, which swap the first two positionals:
      //   swamp model <instance> method run <method> [--input …]
      //   swamp model <@type> method run <method> <instance>
      const runIdx = tokens.indexOf("run", 2);
      if (runIdx >= 0) {
        if (ref.type) {
          ref.method = tokens[runIdx + 1];
          ref.instance = firstPositional(tokens, runIdx + 2);
        } else {
          ref.instance = tokens[runIdx + 1];
          ref.method = firstPositional(tokens, runIdx + 2);
        }
      }
    } else if (verb === "create") {
      const first = firstPositional(tokens, 3);
      const typeFlagIdx = tokens.findIndex((t) => t.startsWith("--type"));
      if (first && first.startsWith("@")) {
        ref.type = first;
        ref.instance = firstPositional(tokens, 4);
      } else if (typeFlagIdx >= 0) {
        ref.instance = first;
        const value = tokens[typeFlagIdx].includes("=")
          ? tokens[typeFlagIdx].split("=").slice(1).join("=")
          : tokens[typeFlagIdx + 1];
        if (value) ref.type = value;
      } else {
        ref.instance = first;
      }
    } else if (verb === "get" || verb === "edit" || verb === "delete") {
      const first = firstPositional(tokens, 3);
      if (first && first.startsWith("@")) ref.type = first;
      else ref.instance = first;
    }
    return ref;
  }

  if (group === "behavior") {
    // The current spelling, which puts the name after the subcommand:
    //   swamp behavior run <instance> <method> [--input …]
    //   swamp behavior run <@type> <method> <instance> [--input …]
    ref.verb = tokens[2] ?? "";
    if (ref.verb === "run") {
      const first = verbToken(tokens[3]);
      const second = verbToken(tokens[4]);
      if (first.startsWith("@")) {
        ref.type = first;
        ref.method = second;
        ref.instance = firstPositional(tokens, 5);
      } else {
        ref.instance = first;
        ref.method = second;
      }
    } else if (ref.verb === "create") {
      const first = firstPositional(tokens, 3);
      if (first && first.startsWith("@")) {
        ref.type = first;
        ref.instance = firstPositional(tokens, 4);
      } else {
        ref.instance = first;
      }
    } else if (
      ref.verb === "get" || ref.verb === "edit" || ref.verb === "delete"
    ) {
      const first = firstPositional(tokens, 3);
      if (first && first.startsWith("@")) ref.type = first;
      else ref.instance = first;
    }
    return ref;
  }

  if (group === "workflow") {
    ref.verb = tokens[2] ?? "";
    if (
      ["run", "validate", "create", "describe", "resume"].includes(ref.verb)
    ) {
      const name = firstPositional(tokens, 3);
      if (name) ref.workflow = name;
    }
    return ref;
  }

  ref.verb = tokens[2] ?? "";
  return ref;
}

/** Extract every distinct `swamp …` invocation from a block of text. */
export function extractCommands(text: string): CommandRef[] {
  const out: CommandRef[] = [];
  const seen = new Set<string>();
  for (const line of text.split("\n")) {
    const ref = parseSwampCommand(line);
    if (!ref) continue;
    const key = documentationKey(ref);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(ref);
  }
  return out;
}

/**
 * The normalized matching key for a command, used only for de-duplication.
 *
 * Commands that differ only by instance name collapse to the same key, so a
 * documented `… run my-caddy installCaddy` is deduplicated against a test
 * running `… run e2e-caddy installCaddy`. When a model *type* is present it is
 * kept, so `@typeA … run sync` and `@typeB … run sync` stay distinct. Instance
 * names are always dropped.
 */
export function documentationKey(ref: CommandRef): string {
  // A method call, whichever spelling it uses: `swamp model … method run` or
  // the current `swamp behavior run`. Both name the same method, so the key is
  // the same and two methods on one type stay distinct.
  const call = methodRef(ref);
  if (call && call.method) {
    const m = normalizeName(call.method);
    return call.type
      ? `model.method.${normalizeName(call.type)}.${m}`
      : `model.method.${m}`;
  }
  if (ref.group === "model") return `model.${normalizeName(ref.verb)}`;
  if (ref.group === "workflow") {
    return ref.workflow
      ? `workflow.${normalizeName(ref.verb)}.${normalizeName(ref.workflow)}`
      : `workflow.${normalizeName(ref.verb)}`;
  }
  return `${ref.group}.${normalizeName(ref.verb)}`;
}

/**
 * Whether two command types are compatible for matching.
 *
 * An unknown type (a command that omits `@type`, e.g. `swamp model method run
 * my-inst installCaddy`) is compatible with anything — the test bound an
 * instance, so the type is implicit. Two *known*, different types are not
 * compatible: running `@alpha … run sync` must not count as covering
 * `@beta … run sync`.
 */
function typeCompatible(a?: string, b?: string): boolean {
  if (!a || !b) return true;
  return normalizeName(a) === normalizeName(b);
}

/** `behavior` is the current name of the group `model` used to spell. */
function sameGroup(a: string, b: string): boolean {
  const norm = (group: string) => group === "behavior" ? "model" : group;
  return norm(a) === norm(b);
}

/**
 * A command that runs one method, whichever spelling it uses.
 *
 * `swamp behavior run <name> <method>` replaced
 * `swamp model <name> method run <method>`; both name a method, so coverage
 * must treat them as the same thing.
 */
function methodRef(
  ref: CommandRef,
): { type?: string; method?: string } | null {
  if (ref.group === "model" && ref.verb === "method") {
    return { type: ref.type, method: ref.method };
  }
  if (ref.group === "behavior" && ref.verb === "run") {
    return { type: ref.type, method: ref.method };
  }
  return null;
}

/**
 * Whether a tested command `t` exercises a documented or declared command `d`.
 *
 * Matching is type-aware (a shared method name across two types is not
 * over-counted), name-based for workflows, and spelling-agnostic for methods:
 * `behavior run` and `model … method run` name the same thing.
 */
function exercises(d: CommandRef, t: CommandRef): boolean {
  const dm = methodRef(d);
  const tm = methodRef(t);
  if (dm || tm) {
    if (!dm || !tm) return false;
    return Boolean(dm.method) && Boolean(tm.method) &&
      normalizeName(dm.method!) === normalizeName(tm.method!) &&
      typeCompatible(dm.type, tm.type);
  }
  if (!sameGroup(d.group, t.group) || d.verb !== t.verb) return false;
  if (d.group === "workflow" && d.verb === "run") {
    return Boolean(d.workflow) && Boolean(t.workflow) &&
      normalizeName(d.workflow!) === normalizeName(t.workflow!);
  }
  return true;
}

/**
 * Every distinct `swamp …` command the tests' steps invoke, as written.
 *
 * Deduplicated by {@link documentationKey} so the same method bound to two
 * instances counts once; the first literal line seen wins.
 */
export function testCommands(tests: TestSpec[]): CommandRef[] {
  const seen = new Map<string, CommandRef>();
  for (const t of tests) {
    for (const step of t.steps) {
      for (const ref of extractCommands(step.run)) {
        const key = documentationKey(ref);
        if (!seen.has(key)) seen.set(key, ref);
      }
    }
  }
  return [...seen.values()];
}

/** Every distinct documented command's normalized key, sorted. */
export function testCommandKeys(tests: TestSpec[]): string[] {
  return testCommands(tests).map(documentationKey).sort();
}

/** Compute the coverage of a documented command set by the tests. */
export function computeCoverage(opts: {
  /** Raw manifest `description:` text. */
  description: string;
  /** Parsed acceptance tests. */
  tests: TestSpec[];
  /** Declared model types and their methods. */
  typeMethods: TypeMethods[];
  /** Declared workflow names. */
  workflows: string[];
}): CoverageReport {
  const documented = extractCommands(opts.description);
  const tested = testCommands(opts.tests);

  const documentedCovered: string[] = [];
  const uncoveredCommands: string[] = [];
  for (const ref of documented) {
    const line = ref.command.trim();
    if (tested.some((t) => exercises(ref, t))) documentedCovered.push(line);
    else uncoveredCommands.push(line);
  }

  const methods: string[] = [];
  const methodsCovered: string[] = [];
  for (const tm of opts.typeMethods) {
    for (const name of tm.methods) {
      const label = `${tm.type}.${name}`;
      methods.push(label);
      // A declared method is covered only by a test that runs the same method
      // on the same type (or on an unspecified type, which binds an instance).
      if (
        tested.some((t) =>
          exercises(
            {
              command: "",
              group: "model",
              verb: "method",
              type: tm.type,
              method: name,
            },
            t,
          )
        )
      ) {
        methodsCovered.push(label);
      }
    }
  }
  const workflows = [...opts.workflows].sort();
  const workflowsCovered = workflows.filter((w) =>
    tested.some((t) =>
      exercises(
        { command: "", group: "workflow", verb: "run", workflow: w },
        t,
      )
    )
  );

  const byName = (a: string, b: string) => a.localeCompare(b);
  return {
    testCount: opts.tests.length,
    testCommands: tested.map((r) => r.command.trim()).sort(byName),
    documentedCommands: documented.map((r) => r.command.trim()).sort(byName),
    documentedCovered: documentedCovered.sort(byName),
    uncoveredCommands: uncoveredCommands.sort(byName),
    surface: {
      types: opts.typeMethods.length,
      methods: methods.sort(byName),
      methodsCovered: methodsCovered.sort(byName),
      workflows,
      workflowsCovered,
    },
  };
}
