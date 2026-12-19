/**
 * @svendowideit/vim — live, semantic control of a Vim server.
 *
 * Vim is already a programmable editor when it is started with
 * `--servername`: `--remote-expr` can read lines, replace a buffer, move the
 * cursor, draw text properties and read quickfix. This model wraps that
 * surface so an agent can edit the buffer a human is watching, instead of
 * spawning `sed`/`cat` and hoping the file did not move.
 *
 * Methods:
 *   servers, open, status, read, edit, write, cursor, annotate,
 *   command, expr, keys, diagnostics, undo, close, otel-status.
 *
 * Every method emits one OTLP span (when OTEL is configured) with
 * `swamp.route=vim`; see `vim_otel.ts`.
 *
 * @module
 */
import { z } from "npm:zod@4";
import { realpath } from "node:fs/promises";
import {
  emitSpan,
  errorMessage,
  type OtelConfig,
  OtelConfigSchema,
  otelStatus,
  withOtelSpan,
} from "./vim_otel.ts";

/** Above this many bytes of JSON, a whole-buffer write goes via a temp file. */
const LARGE_EDIT_BYTES = 12_000;

/** The bundled Vim runtime's version; bump with swamp_vim.vim. */
export const RUNTIME_VERSION = 6;

/** The model type. */
export const EXT_TYPE = "@svendowideit/vim-controller";
/** The extension version; keep in step with manifest.yaml. */
export const EXT_VERSION = "2026.12.15.1";

// ---------------------------------------------------------------------------
// Global and method arguments
// ---------------------------------------------------------------------------

const GlobalArgsSchema = z.object({
  vimBin: z.string().default("vim").describe("Vim binary to run."),
  herdrBin: z.string().default("herdr-core").describe(
    "herdr-core binary used by `open` to host Vim in a persistent terminal.",
  ),
  herdrAppBin: z.string().default("herdr-app").describe(
    "Herdr app binary used by `open` to place Vim in a per-space editor tab, " +
      "and by `focus` to show it.",
  ),
  editorTab: z.string().default("Edit").describe(
    "Name of the per-space tab `open` creates for Vim.",
  ),
  autoOpen: z.boolean().default(true).describe(
    "Reopen this space's editor tab when a method needs a server that is not " +
      "running, so a tab the person closed comes back on next use.",
  ),
  serverPrefix: z.string().default("swamp-vim").describe(
    "Prefix for a server name derived from the working directory.",
  ),
  defaultServer: z.string().default("").describe(
    "Vim server to use when a method does not name one.",
  ),
  defaultCwd: z.string().default("").describe(
    "Working directory for `open` when the method does not give one.",
  ),
  maxOutputBytes: z.number().int().positive().default(65_536).describe(
    "Maximum bytes of buffer/command output retained in data; past it the " +
      "text is cut and a truncation marker says so.",
  ),
  ...OtelConfigSchema.shape,
});

/** Global arguments, resolved from the schema above. */
type GlobalArgs = z.infer<typeof GlobalArgsSchema>;

const ServerArgsSchema = z.object({
  terminal: z.string().default("").describe(
    "The caller's Herdr terminal id (a pane's HC_TERMINAL_ID). A method called " +
      "through swamp serve runs in the server's process, which has no such " +
      "variable, so pass it to let the method resolve the caller's space.",
  ),

  server: z.string().default("").describe(
    "Vim server name (`vim --servername`); empty uses defaultServer.",
  ),
});

const OpenArgsSchema = z.object({
  terminal: z.string().default("").describe(
    "The caller's Herdr terminal id (a pane's HC_TERMINAL_ID). Methods called " +
      "through swamp serve run in the server's process, which has no such " +
      "variable, so pass it here to let the method resolve the caller's space.",
  ),
  server: z.string().default("").describe(
    "Server name to create or reuse; empty derives one from the cwd.",
  ),
  file: z.string().default("").describe("File to open in the new server."),
  cwd: z.string().default("").describe("Working directory for the server."),
  reuse: z.boolean().default(true).describe(
    "Return an already-running server instead of failing.",
  ),
  place: z.enum(["tab", "background"]).default("tab").describe(
    "`tab` starts Vim in this space's editor tab without taking focus; " +
      "`background` keeps the old behaviour of a background terminal " +
      "parented to the calling pane.",
  ),
  waitMs: z.number().int().positive().default(5000).describe(
    "How long to wait for the server to appear.",
  ),
});

const SetupArgsSchema = z.object({
  probe: z.boolean().default(true).describe(
    "Run the binaries to detect features. false reports the configured values " +
      "only, so setup cannot fail on a host where nothing is installed.",
  ),
  cwd: z.string().default("").describe(
    "Directory the suggested server name is derived from; empty uses " +
      "defaultCwd, then the process working directory.",
  ),
});

const ReadArgsSchema = ServerArgsSchema.extend({
  mode: z.enum(["all", "visible", "selection"]).default("all").describe(
    "Read the whole buffer, the visible window, or the visual selection.",
  ),
  start: z.number().int().min(1).optional().describe(
    "Optional absolute first line to slice.",
  ),
  end: z.number().int().min(1).optional().describe(
    "Optional absolute last line to slice.",
  ),
});

const EditOperationSchema = z.object({
  old: z.string().optional().describe(
    "Exact text found exactly once in the buffer.",
  ),
  new: z.string().optional().describe("Replacement text for `old`."),
  startLine: z.number().int().min(1).optional().describe(
    "First line of a 1-indexed range to replace.",
  ),
  endLine: z.number().int().min(1).optional().describe(
    "Last line of the range; defaults to startLine.",
  ),
  lines: z.array(z.string()).optional().describe(
    "Replacement lines for a range edit.",
  ),
  setLines: z.array(z.string()).optional().describe(
    "Replace the whole buffer with these lines.",
  ),
  expectedLines: z.array(z.string()).optional().describe(
    "The lines the caller saw at this range; refuse if they no longer match.",
  ),
});

const EditArgsSchema = ServerArgsSchema.extend({
  path: z.string().default("").describe(
    "The file this edit is for. When given it must be the buffer's file; use " +
      "`editFile` to load a path into the buffer first.",
  ),
  expectedHash: z.string().default("").describe(
    "Optional SHA-256 of the buffer the caller saw; refuse if it changed.",
  ),
  edits: z.array(EditOperationSchema).min(1).describe(
    "Applied in order; the whole call is rejected if any edit is ambiguous.",
  ),
  save: z.boolean().default(false).describe(
    "Write the buffer after a successful edit.",
  ),
});

const WriteArgsSchema = ServerArgsSchema.extend({
  path: z.string().default("").describe(
    "The file this write is for. When given it must be the buffer's file, so a " +
      "write cannot land in whatever buffer happens to be loaded.",
  ),
  force: z.boolean().default(false).describe(
    "Use `write!`; only when intentionally overwriting.",
  ),
});

const OpenFileArgsSchema = ServerArgsSchema.extend({
  terminal: z.string().default("").describe(
    "The caller's Herdr terminal id (a pane's HC_TERMINAL_ID). Methods called " +
      "through swamp serve run in the server's process, which has no such " +
      "variable, so pass it here to let the method resolve the caller's space.",
  ),
  file: z.string().min(1).describe(
    "Path to load into the running server; a path that does not exist yet " +
      "opens as an empty buffer that `write` creates.",
  ),
  cwd: z.string().default("").describe(
    "Directory a relative `file` is resolved against; empty uses the process " +
      "working directory.",
  ),
  force: z.boolean().default(false).describe(
    "Discard unsaved changes in the current buffer instead of refusing.",
  ),
});

const EditFileArgsSchema = z.object({
  terminal: z.string().default("").describe(
    "The caller's Herdr terminal id (a pane's HC_TERMINAL_ID). Methods called " +
      "through swamp serve run in the server's process, which has no such " +
      "variable, so pass it here to let the method resolve the caller's space.",
  ),
  server: z.string().default("").describe(
    "Server to use; empty derives one from this space, opening the editor tab " +
      "when it is not running yet.",
  ),
  file: z.string().min(1).describe("Path to load, edit and save."),
  cwd: z.string().default("").describe(
    "Directory a relative `file` resolves against; empty uses the process " +
      "working directory.",
  ),
  edits: z.array(EditOperationSchema).min(1).describe(
    "Applied to the buffer, bottom-up for line ranges; all or none.",
  ),
  expectedHash: z.string().default("").describe(
    "Optional SHA-256 of the buffer the caller saw; refuse if it changed.",
  ),
  force: z.boolean().default(true).describe(
    "Replace a buffer with unsaved changes instead of refusing (this is the " +
      "single-writer path: the file on disk is the buffer).",
  ),
});

const CursorArgsSchema = ServerArgsSchema.extend({
  line: z.number().int().min(1).describe("1-indexed line."),
  col: z.number().int().min(1).default(1).describe("1-indexed column."),
});

const SelectArgsSchema = ServerArgsSchema.extend({
  line1: z.number().int().min(1).describe("Selection start line."),
  col1: z.number().int().min(1).default(1).describe("Selection start column."),
  line2: z.number().int().min(1).describe("Selection end line."),
  col2: z.number().int().min(1).default(1).describe("Selection end column."),
});

const AnnotateArgsSchema = ServerArgsSchema.extend({
  line: z.number().int().min(0).default(0).describe(
    "Line for the virtual text; 0 clears annotations.",
  ),
  col: z.number().int().min(1).default(1).describe(
    "Column for the virtual text.",
  ),
  text: z.string().default("").describe(
    "Virtual text shown after the line, e.g. `▶ agent`.",
  ),
  clear: z.boolean().default(false).describe("Clear all Swamp annotations."),
});

const CommandArgsSchema = ServerArgsSchema.extend({
  command: z.string().min(1).describe("Ex command to execute."),
  allowShell: z.boolean().default(false).describe(
    "Allow `!` shell escapes, `terminal`, `job_start` and similar.",
  ),
});

const ExprArgsSchema = ServerArgsSchema.extend({
  expr: z.string().min(1).describe("Vimscript expression to evaluate."),
  allowUnsafe: z.boolean().default(false).describe(
    "Allow expressions that mutate files or start processes.",
  ),
});

const KeysArgsSchema = ServerArgsSchema.extend({
  keys: z.string().min(1).describe(
    "Literal key sequence sent with `--remote-send`.",
  ),
});

const UndoArgsSchema = ServerArgsSchema.extend({
  seq: z.number().int().min(0).default(0).describe(
    "Undo sequence to return to; 0 performs one undo.",
  ),
});

const CloseArgsSchema = ServerArgsSchema.extend({
  force: z.boolean().default(true).describe(
    "Send `:qa!`; false sends `:qa` and may be refused by a modified buffer.",
  ),
});

const DiffArgsSchema = ServerArgsSchema.extend({});

const FocusArgsSchema = ServerArgsSchema.extend({
  terminal: z.string().default("").describe(
    "Herdr terminal holding Vim; empty uses the one recorded by `open`.",
  ),
  tab: z.string().default("").describe(
    "Editor tab id to select; empty uses the one recorded by `open`.",
  ),
});

const OtelStatusArgsSchema = z.object({
  test: z.boolean().default(false).describe(
    "Also post a test span and report the HTTP result.",
  ),
});

// ---------------------------------------------------------------------------
// Resource schemas
// ---------------------------------------------------------------------------

const ServerResourceSchema = z.object({
  server: z.string(),
  terminal: z.string().default(""),
  file: z.string().default(""),
  cwd: z.string().default(""),
  reused: z.boolean().default(false),
  /** Machine the Vim process runs on; empty means this host. */
  machine: z.string().default(""),
  /** Herdr space this server belongs to, when it was placed in one. */
  space: z.string().default(""),
  spaceName: z.string().default(""),
  tab: z.string().default(""),
  tabName: z.string().default(""),
  pane: z.string().default(""),
  /** `tab` when Vim runs in a visible editor tab, `background` otherwise. */
  placed: z.enum(["tab", "background"]).default("background"),
  /** A stale editor tab was closed to make room for this one. */
  replaced: z.boolean().default(false),
  /** Why the requested placement could not be used. */
  reason: z.string().default(""),
  openedAt: z.string(),
});

const ServerPlacementSchema = z.object({
  server: z.string(),
  machine: z.string().default(""),
  space: z.string().default(""),
  spaceName: z.string().default(""),
  tab: z.string().default(""),
  tabName: z.string().default(""),
  terminal: z.string().default(""),
  placed: z.enum(["tab", "background"]).default("background"),
});

const ServersResourceSchema = z.object({
  count: z.number(),
  servers: z.array(z.string()),
  /** Where each server this extension knows about was placed. */
  placements: z.array(ServerPlacementSchema).default([]),
  capturedAt: z.string(),
});

const FocusResultSchema = z.object({
  server: z.string(),
  space: z.string().default(""),
  spaceName: z.string().default(""),
  tab: z.string().default(""),
  terminal: z.string().default(""),
  focused: z.boolean(),
  reason: z.string().default(""),
  capturedAt: z.string(),
});

const ServerStatusSchema = z.object({
  server: z.string(),
  /** Where this server was placed, when the server resource is readable. */
  machine: z.string().default(""),
  space: z.string().default(""),
  spaceName: z.string().default(""),
  tab: z.string().default(""),
  tabName: z.string().default(""),
  placed: z.string().default(""),
  file: z.string().default(""),
  modified: z.boolean().default(false),
  lines: z.number().default(0),
  cursor: z.array(z.number()).default([]),
  mode: z.string().default(""),
  filetype: z.string().default(""),
  capturedAt: z.string(),
});

const BufferSchema = z.object({
  server: z.string(),
  file: z.string().default(""),
  modified: z.boolean().default(false),
  start: z.number().default(1),
  end: z.number().default(0),
  hasSelection: z.boolean().default(false),
  lines: z.array(z.string()),
  cursor: z.array(z.number()).default([]),
  mode: z.string().default(""),
  filetype: z.string().default(""),
  capturedAt: z.string(),
});

const EditResultSchema = z.object({
  server: z.string(),
  file: z.string().default(""),
  changed: z.boolean(),
  saved: z.boolean(),
  undoSeq: z.number().default(0),
  beforeHash: z.string(),
  afterHash: z.string(),
  beforeLineCount: z.number(),
  afterLineCount: z.number(),
  diff: z.string(),
  capturedAt: z.string(),
});

const OpenFileResultSchema = z.object({
  server: z.string(),
  file: z.string(),
  /** True when the path existed before this call; false means it will be created. */
  existed: z.boolean(),
  /** The buffer that was showing before this call, when it had one. */
  previous: z.string().default(""),
  capturedAt: z.string(),
});

const AnnotationSchema = z.object({
  server: z.string(),
  line: z.number(),
  col: z.number(),
  text: z.string(),
  cleared: z.boolean(),
  capturedAt: z.string(),
});

const DiagnosticsSchema = z.object({
  server: z.string(),
  quickfix: z.array(z.record(z.string(), z.unknown())).default([]),
  location: z.array(z.record(z.string(), z.unknown())).default([]),
  capturedAt: z.string(),
});

const CommandResultSchema = z.object({
  server: z.string(),
  command: z.string(),
  output: z.string(),
  capturedAt: z.string(),
});

const ExprResultSchema = z.object({
  server: z.string(),
  expr: z.string(),
  value: z.string(),
  capturedAt: z.string(),
});

const KeysResultSchema = z.object({
  server: z.string(),
  keys: z.string(),
  pressedAt: z.string(),
});

const WriteResultSchema = z.object({
  server: z.string(),
  force: z.boolean(),
  output: z.string(),
  capturedAt: z.string(),
});

const CloseResultSchema = z.object({
  server: z.string(),
  force: z.boolean(),
  closed: z.boolean(),
  /** The editor tab this extension placed the server in was closed too. */
  tabClosed: z.boolean().default(false),
  capturedAt: z.string(),
});

const DiffResultSchema = z.object({
  server: z.string(),
  file: z.string(),
  changed: z.boolean(),
  bufferHash: z.string(),
  fileHash: z.string(),
  diff: z.string(),
  capturedAt: z.string(),
});

const OtelStatusResourceSchema = z.object({
  enabled: z.boolean(),
  endpoint: z.string(),
  mesh: z.string(),
  source: z.string(),
  tokenPresent: z.boolean(),
  reason: z.string(),
  serviceName: z.string(),
  model: z.string(),
  test: z.record(z.string(), z.unknown()).nullable().default(null),
  checkedAt: z.string(),
});

/** One binary `setup` probed. */
const SetupCheckSchema = z.object({
  bin: z.string(),
  available: z.boolean(),
  problem: z.string(),
});

/** What `setup` found on this host. */
const SetupResourceSchema = z.object({
  vim: z.object({
    bin: z.string(),
    available: z.boolean(),
    version: z.string(),
    clientserver: z.boolean(),
    channel: z.boolean(),
    textprop: z.boolean(),
    quickfix: z.boolean(),
    display: z.string(),
    usable: z.boolean(),
    problem: z.string(),
  }),
  herdrCore: SetupCheckSchema,
  herdrApp: SetupCheckSchema,
  otel: z.object({
    enabled: z.boolean(),
    endpoint: z.string(),
    source: z.string(),
    reason: z.string(),
  }),
  servers: z.array(z.string()),
  checkedAt: z.string(),
});

/** The configuration in force, so a later call or a report can read it back. */
const ConfigResourceSchema = z.object({
  effective: z.record(z.string(), z.unknown()),
  suggestedServer: z.string(),
  next: z.array(z.string()),
  /** `persistedAt` of the run this one carried values forward from, or "". */
  reusedFrom: z.string(),
  /** Global arguments whose value differs from the reused record. */
  changed: z.array(z.string()),
  persistedAt: z.string(),
});

// ---------------------------------------------------------------------------
// Process and Vim helpers
// ---------------------------------------------------------------------------

/** The part of swamp's method context this extension uses. */
interface MethodContext {
  globalArgs: GlobalArgs;
  writeResource: (
    spec: string,
    name: string,
    data: unknown,
  ) => Promise<{ name: string }>;
  readModelData?: (
    model: string,
    spec: string,
  ) => Promise<Array<Record<string, unknown>>>;
  /** CEL query over every behaviour's data, all versions when version is named. */
  queryData?: (
    predicate: string,
    select?: string,
  ) => Promise<Array<Record<string, unknown>>>;
  vaultService?: {
    get(vault: string, key: string, reason: string): Promise<string>;
  };
  logger?: {
    info: (message: string, props?: Record<string, unknown>) => void;
    warn: (message: string, props?: Record<string, unknown>) => void;
    debug?: (message: string, props?: Record<string, unknown>) => void;
  };
  definition?: { name?: string };
  /** Resolve a file bundled in this extension (swamp_vim.vim). */
  extensionFile?: (relative: string) => string;
}

interface CommandResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Run a process, optionally feeding stdin. */
async function runProcess(
  bin: string,
  args: string[],
  stdin?: string,
): Promise<CommandResult> {
  // swamp-quality-ignore deno-command
  const command = new Deno.Command(bin, {
    args,
    stdin: stdin === undefined ? "null" : "piped",
    stdout: "piped",
    stderr: "piped",
  });
  let child: Deno.ChildProcess;
  try {
    child = command.spawn();
  } catch (error) {
    // A missing binary must not escape as a raw NotFound: every caller turns a
    // non-zero exit into a message naming the binary and the setting to change.
    return { code: 127, stdout: "", stderr: `${bin}: ${errorMessage(error)}` };
  }
  if (stdin !== undefined) {
    const writer = child.stdin.getWriter();
    await writer.write(new TextEncoder().encode(stdin));
    await writer.close();
  }
  const output = await child.output();
  return {
    code: output.code,
    stdout: new TextDecoder().decode(output.stdout),
    stderr: new TextDecoder().decode(output.stderr),
  };
}

/** Run a herdr-core command that must return JSON. */
async function hcJson<T = Record<string, unknown>>(
  bin: string,
  args: string[],
): Promise<T> {
  const separator = args.indexOf("--");
  const withJson = separator === -1
    ? [...args, "--json"]
    : [...args.slice(0, separator), "--json", ...args.slice(separator)];
  const result = await runProcess(bin, withJson);
  if (result.code !== 0) {
    throw new Error(
      `herdr-core ${args.join(" ")} failed (${result.code}): ` +
        (result.stderr.trim() || result.stdout.trim() || "no output"),
    );
  }
  const text = result.stdout.trim();
  if (!text) return {} as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(
      `herdr-core ${args.join(" ")} did not return JSON: ${text.slice(0, 500)}`,
    );
  }
}

/** List the Vim servers on this host. */
export async function listServers(vimBin: string): Promise<string[]> {
  const result = await runProcess(vimBin, ["--serverlist"]);
  if (result.code !== 0) {
    throw new Error(
      `vim --serverlist failed (${result.code}): ${result.stderr.trim()}`,
    );
  }
  return result.stdout.split(/\r?\n/).map((line) => line.trim()).filter(
    Boolean,
  );
}

/**
 * One read of the buffer: its lines and the metadata the callers need.
 *
 * The whole buffer goes through a file, not a `--remote-expr` response: a real
 * source file is tens of kilobytes of JSON and a response that size does not
 * survive the round trip, which used to show up as an empty buffer ("the buffer
 * has no file"). Small slices (visible/selection) still travel as expressions.
 */
export async function bufferRead(
  readExpr: (expr: string) => Promise<string>,
  mode: "all" | "visible" | "selection",
): Promise<{
  file: string;
  modified: boolean;
  start: number;
  end: number;
  hasSelection: boolean;
  lines: string[];
  cursor: number[];
  mode: string;
  filetype: string;
}> {
  if (mode !== "all") {
    const raw = JSON.parse(
      await readExpr(`SwampVimRead(${JSON.stringify(mode)})`),
    ) as Record<string, unknown>;
    return {
      file: String(raw.file ?? ""),
      modified: raw.modified === true || raw.modified === 1,
      start: Number(raw.start ?? 1),
      end: Number(raw.end ?? 0),
      hasSelection: raw.has_selection === true || raw.has_selection === 1,
      lines: Array.isArray(raw.lines)
        ? raw.lines.map((line) => String(line))
        : [],
      cursor: Array.isArray(raw.cursor) ? raw.cursor.map(Number) : [],
      mode: String(raw.mode ?? ""),
      filetype: String(raw.filetype ?? ""),
    };
  }
  const temp = await Deno.makeTempFile({ suffix: ".swamp-vim-dump" });
  try {
    const raw = JSON.parse(
      await readExpr("SwampVimDumpBuffer(" + JSON.stringify(temp) + ")"),
    ) as Record<string, unknown>;
    const text = await Deno.readTextFile(temp);
    // writefile() terminates the last line; a buffer's last line has none.
    const lines = text.length === 0 ? [] : text.replace(/\n$/, "").split("\n");
    return {
      file: String(raw.file ?? ""),
      modified: raw.modified === true || raw.modified === 1,
      start: 1,
      end: lines.length,
      hasSelection: false,
      lines,
      cursor: Array.isArray(raw.cursor) ? raw.cursor.map(Number) : [],
      mode: String(raw.mode ?? ""),
      filetype: String(raw.filetype ?? ""),
    };
  } finally {
    await Deno.remove(temp).catch(() => {});
  }
}

/** Run one `--remote-expr` and return its stdout. */
async function remoteExpr(
  vimBin: string,
  server: string,
  expr: string,
): Promise<string> {
  const result = await runProcess(vimBin, [
    "--servername",
    server,
    "--remote-expr",
    expr,
  ]);
  if (result.code !== 0) {
    throw new Error(
      `Vim server '${server}' rejected ${
        expr.slice(0, 120)
      } (${result.code}): ` +
        (result.stderr.trim() || result.stdout.trim() || "no output"),
    );
  }
  return result.stdout.trim();
}

/** Send a literal key sequence. */
async function remoteSend(
  vimBin: string,
  server: string,
  keys: string,
): Promise<CommandResult> {
  return await runProcess(vimBin, [
    "--servername",
    server,
    "--remote-send",
    keys,
  ]);
}

/** How a missing server is brought back, from what `open` last recorded. */
export function autoOpenPlan(
  stored: { file?: string; cwd?: string } | null,
  fallbackCwd: string,
): { file: string; cwd: string; reason: string } {
  const file = String(stored?.file ?? "");
  const cwd = String(stored?.cwd ?? "") || fallbackCwd;
  return {
    file,
    cwd,
    reason: file
      ? `reopened the editor tab on ${file}`
      : "reopened the editor tab with no file; call open with a file to load one",
  };
}

/**
 * Make sure a server exists before a method uses it.
 *
 * The person can close the editor tab at any time; that ends the Vim in it. The
 * next call in that space puts the tab back, on the file `open` last recorded,
 * so a closed tab never leaves the tooling with a dead server.
 */
async function ensureServer(
  ctx: MethodContext,
  server: string,
  terminal = "",
): Promise<void> {
  const g = ctx.globalArgs;
  const running = (await listServers(g.vimBin)).some((name) =>
    name.toLowerCase() === server.toLowerCase()
  );
  if (running) return;
  if (!g.autoOpen) {
    throw new Error(
      `Vim server '${server}' is not running and autoOpen is off; run open ` +
        `for this space first, or set autoOpen=true`,
    );
  }
  const plan = autoOpenPlan(
    await storedServer(ctx, server),
    g.defaultCwd || Deno.cwd(),
  );
  try {
    await open({
      server,
      terminal,
      file: plan.file,
      cwd: plan.cwd,
      reuse: true,
      place: "tab",
      waitMs: 5000,
    }, ctx);
  } catch (error) {
    throw new Error(
      `Vim server '${server}' is not running and could not be reopened: ${
        errorMessage(error)
      }`,
    );
  }
  ctx.logger?.info(`vim: ${plan.reason}`, { server, cwd: plan.cwd });
}

/** Source the bundled Vim runtime into a server when it is not there yet. */
async function ensureRuntime(
  ctx: MethodContext,
  server: string,
  terminal = "",
): Promise<void> {
  await ensureServer(ctx, server, terminal);
  const has = await remoteExpr(
    ctx.globalArgs.vimBin,
    server,
    'exists("*SwampVimRuntime") ? SwampVimRuntime() : 0',
  );
  if (Number(has) >= RUNTIME_VERSION) return;
  if (!ctx.extensionFile) {
    throw new Error(
      "cannot source swamp_vim.vim: this swamp build does not expose " +
        "extension files; start Vim with the runtime sourced or upgrade swamp",
    );
  }
  const path = ctx.extensionFile("swamp_vim.vim");
  await remoteExpr(
    ctx.globalArgs.vimBin,
    server,
    'execute("source " . fnameescape(' + JSON.stringify(path) + "))",
  );
}

/** Run a Vim expression and parse its JSON result. */
async function vimJson<T = Record<string, unknown>>(
  ctx: MethodContext,
  server: string,
  expr: string,
): Promise<T> {
  const text = await remoteExpr(ctx.globalArgs.vimBin, server, expr);
  if (!text) return {} as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(
      `Vim returned non-JSON from ${expr.slice(0, 120)}: ${text}`,
    );
  }
}

/** The server named by the method or the model default. */
function serverOf(g: GlobalArgs, args: { server?: string }): string {
  const server = (args.server ?? "").trim() || g.defaultServer.trim();
  if (!server) {
    throw new Error(
      "no Vim server: this call named none and defaultServer is empty. Call " +
        "this model's `open` method to start the space's editor and read the " +
        "name it reports, or pass server= with a name from its `servers` " +
        "method.",
    );
  }
  return server;
}

/** A safe herdr-core terminal name. */
function hcName(server: string): string {
  const name = server.toLowerCase().replace(/[^a-z0-9-_]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return (name || "vim").slice(0, 32);
}

/** Derive a Vim server name from a cwd. */
export function deriveServerName(prefix: string, cwd: string): string {
  const base = cwd.split(/[\\/]/).filter(Boolean).pop() ?? "vim";
  return sanitizeServerName(`${prefix}-${base}`, prefix);
}

/**
 * Derive a Vim server name from a Herdr space. One server per space is the
 * rule: the editor tab is a place the person can learn, not one tab per
 * project.
 */
export function spaceServerName(
  prefix: string,
  spaceName: string,
  spaceId: string,
): string {
  const base = spaceName.trim() || spaceId.slice(-8) || "vim";
  return sanitizeServerName(`${prefix}-${base}`, prefix);
}

function sanitizeServerName(name: string, prefix: string): string {
  const cleaned = name.toLowerCase().replace(/[^a-z0-9-_]+/g, "-");
  return (cleaned || prefix).slice(0, 60);
}

/** The Vim argv placed inside an editor tab. */
export function vimArgv(
  vimBin: string,
  server: string,
  file: string,
): string[] {
  return [
    vimBin,
    "--servername",
    server,
    "-n",
    ...(file ? [file] : []),
  ];
}

/** Where one Herdr terminal lives. */
export interface HerdrPlacement {
  /** Machine the space runs on; empty when it is local. */
  machine: string;
  /** Space id the terminal belongs to. */
  space: string;
  /** Human-readable space name used to derive the server name. */
  spaceName: string;
  /** Tab id that holds the editor. */
  tab: string;
  /** Tab title. */
  tabName: string;
  /** Pane id inside the tab. */
  pane: string;
  /** Terminal id of the pane (its HC_TERMINAL_ID). */
  terminal: string;
}

/** One tab of a space and the terminals in it. */
export interface HerdrTab {
  /** Tab id. */
  tab: string;
  /** Tab title. */
  tabName: string;
  /** Terminals running in the tab, with the program each shows. */
  terminals: Array<{
    /** Terminal id. */
    terminal: string;
    /** Pane the terminal is attached to. */
    pane: string;
    /** Lifecycle status reported by herdr-core. */
    status: string;
  }>;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object"
    ? value as Record<string, unknown>
    : {};
}

function stringAt(value: unknown, key: string): string {
  const raw = record(value)[key];
  return typeof raw === "string" ? raw : "";
}

function arrayAt(value: unknown, key: string): unknown[] {
  const raw = record(value)[key];
  return Array.isArray(raw) ? raw : [];
}

/**
 * Find the space, tab and pane holding `terminalId` in `herdr-app ls` output.
 * This is how a call learns which space it belongs to: a pi pane carries
 * `HC_TERMINAL_ID`, and the app maps that to its space.
 */
export function findTerminalPlacement(
  lsJson: unknown,
  terminalId: string,
): HerdrPlacement | null {
  const wanted = String(terminalId ?? "").trim();
  if (!wanted) return null;
  for (const space of arrayAt(lsJson, "spaces")) {
    for (const tab of arrayAt(space, "tabs")) {
      for (const terminal of arrayAt(tab, "terminals")) {
        if (stringAt(terminal, "terminal") !== wanted) continue;
        return {
          machine: stringAt(space, "machine"),
          space: stringAt(space, "id"),
          spaceName: stringAt(space, "name"),
          tab: stringAt(tab, "id"),
          tabName: stringAt(tab, "name"),
          pane: stringAt(terminal, "pane"),
          terminal: wanted,
        };
      }
    }
  }
  return null;
}

/**
 * Whether a herdr-core terminal state means the program is still running.
 *
 * `herdr-app ls` carries no status for a terminal that is not an agent, so the
 * window cannot say whether a Vim is alive. `hc ls --all` can: `state` is `live`
 * while the program runs and `finished` once it has ended.
 */
export function coreStateLive(state: string): boolean {
  const value = String(state ?? "").trim().toLowerCase();
  return value !== "" && value !== "finished" && value !== "exited";
}

/** Whether any terminal of a tab is still running, per herdr-core states. */
export function tabHasLiveTerminal(
  tab: HerdrTab,
  states: Map<string, string>,
): boolean {
  return tab.terminals.some((terminal) =>
    coreStateLive(states.get(terminal.terminal) ?? "")
  );
}

/** Agents that are a bare shell: a tab holding only these is idle, not busy. */
const SHELL_AGENTS = new Set([
  "bash",
  "zsh",
  "sh",
  "fish",
  "dash",
  "ksh",
  "tcsh",
  "nu",
]);

/**
 * Whether a tab is an idle shell prompt rather than someone's work.
 *
 * The editor tab is a place the person can learn, so an idle shell there is the
 * editor's to take and a tab holding a live program is not. The signal is the
 * agent `hc ls --all` reports per terminal.
 */
export function tabIsIdleShell(
  tab: HerdrTab,
  terminals: Map<string, CoreTerminal>,
): boolean {
  const live = tab.terminals.filter((terminal) =>
    coreStateLive(terminals.get(terminal.terminal)?.state ?? "")
  );
  return live.length > 0 &&
    live.every((terminal) =>
      SHELL_AGENTS.has(
        String(terminals.get(terminal.terminal)?.agent ?? "").toLowerCase(),
      )
    );
}

/** What a tab is running, for a refusal that names it rather than guessing. */
export function tabProgram(
  tab: HerdrTab,
  terminals: Map<string, CoreTerminal>,
): string {
  const terminal =
    tab.terminals.find((candidate) =>
      coreStateLive(terminals.get(candidate.terminal)?.state ?? "")
    ) ?? tab.terminals[0];
  const address = terminal?.terminal ?? "?";
  const agent = String(terminals.get(address)?.agent ?? "").trim();
  return agent ? `${agent} in terminal ${address}` : `terminal ${address}`;
}

/** One terminal as herdr-core state reports it. */
export interface CoreTerminal {
  /** Lifecycle state herdr-core reports (`live`, `exited`, ...). */
  state: string;
  /** Program the terminal is running (`bash`, `pi`, `vim`); empty if unknown. */
  agent: string;
}

/**
 * Terminal address to herdr-core state and agent, or an empty map when hc is
 * absent. `agent` is the program `hc ls --all` reports (`bash`, `pi`, `vim`),
 * which is the only way to tell an idle shell from work in progress: herdr-core
 * keeps a shell alive after a program exits, so liveness alone cannot.
 */
async function coreTerminals(
  g: GlobalArgs,
): Promise<Map<string, CoreTerminal>> {
  const terminals = new Map<string, CoreTerminal>();
  try {
    const raw = await hcJson<{
      terminals?: Array<{ address?: string; state?: string; agent?: string }>;
    }>(g.herdrBin, ["ls", "--all"]);
    for (const terminal of raw.terminals ?? []) {
      terminals.set(String(terminal.address ?? ""), {
        state: String(terminal.state ?? ""),
        agent: String(terminal.agent ?? ""),
      });
    }
  } catch {
    // No herdr-core: every terminal counts as not live.
  }
  return terminals;
}

/** Terminal address to herdr-core state, or an empty map when hc is absent. */
async function coreStates(g: GlobalArgs): Promise<Map<string, string>> {
  const states = new Map<string, string>();
  for (const [address, terminal] of await coreTerminals(g)) {
    states.set(address, terminal.state);
  }
  return states;
}

/** Every tab of a space with this name, so a duplicate cannot hide a dead one. */
export function findTabsInSpace(
  lsJson: unknown,
  spaceId: string,
  tabName: string,
): HerdrTab[] {
  const wanted = String(tabName ?? "").trim();
  if (!spaceId || !wanted) return [];
  const found: HerdrTab[] = [];
  for (const space of arrayAt(lsJson, "spaces")) {
    if (stringAt(space, "id") !== spaceId) continue;
    for (const tab of arrayAt(space, "tabs")) {
      if (stringAt(tab, "name") !== wanted) continue;
      found.push({
        tab: stringAt(tab, "id"),
        tabName: wanted,
        terminals: arrayAt(tab, "terminals").map((terminal) => ({
          terminal: stringAt(terminal, "terminal"),
          pane: stringAt(terminal, "pane"),
          status: stringAt(terminal, "status"),
        })),
      });
    }
  }
  return found;
}

/** Find a tab by name inside one space, with the terminals it holds. */
export function findTabInSpace(
  lsJson: unknown,
  spaceId: string,
  tabName: string,
): HerdrTab | null {
  return findTabsInSpace(lsJson, spaceId, tabName)[0] ?? null;
}

/** Resolve `file` against `cwd` without touching the filesystem. */
export function resolveFilePath(file: string, cwd: string): string {
  const raw = String(file ?? "").trim();
  if (!raw) return "";
  // A relative path is resolved against the caller's cwd, or the process's:
  // Vim resolves against its own, and comparing the two as strings fails.
  const base = String(cwd ?? "").trim() || Deno.cwd();
  if (raw.startsWith("~")) {
    const home = Deno.env.get("HOME") ?? "";
    return `${home}${raw.slice(1)}`;
  }
  if (raw.startsWith("/")) return raw;
  return base ? `${base.replace(/\/+$/, "")}/${raw}` : raw;
}

/**
 * The Ex command that loads `path` into the buffer.
 *
 * `:edit` replaces the buffer, and on a path that does not exist it opens an
 * empty buffer under that name, so `write` creates the file. Vim's
 * `fnameescape()` keeps spaces, quotes and `%`/`#` literal.
 */
export function vimEditCommand(path: string): string {
  return `execute("edit " . fnameescape(${JSON.stringify(path)}))`;
}

/** The Herdr app binary, when it answers with JSON. */
async function herdrAppJson(bin: string, args: string[]): Promise<unknown> {
  const result = await runProcess(bin, args);
  if (result.code !== 0) {
    throw new Error(
      `herdr-app ${args.join(" ")} failed (${result.code}): ` +
        (result.stderr.trim() || result.stdout.trim() || "no output"),
    );
  }
  const text = result.stdout.trim();
  if (!text) return {};
  return JSON.parse(text);
}

/** Run one Herdr app command; true when it was accepted. */
async function herdrAppDo(
  bin: string,
  args: string[],
): Promise<boolean> {
  try {
    const result = await runProcess(bin, ["do", ...args]);
    return result.code === 0;
  } catch {
    return false;
  }
}

/** The tabs Herdr reports, or null when the app is not answering. */
async function herdrTabs(bin: string): Promise<unknown | null> {
  try {
    return await herdrAppJson(bin, ["ls"]);
  } catch {
    return null;
  }
}

/** Truncate retained output. */
function cap(text: string, maxBytes: number): string {
  if (text.length <= maxBytes) return text;
  return text.slice(0, maxBytes) + `\n… truncated at ${maxBytes} bytes`;
}

/** SHA-256 hex. */
export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return Array.from(
    new Uint8Array(digest),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
}

/** FNV-1a, used only for compact resource names. */
function fnv1a(value: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/** A safe resource name. */
function safeName(value: string): string {
  return (value.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") ||
    "item").slice(0, 64);
}

/** ISO timestamp. */
/** A short hex suffix, for a terminal name that is already taken. */
function shortSuffix(bytes = 2): string {
  const data = crypto.getRandomValues(new Uint8Array(bytes));
  return Array.from(data, (b) => b.toString(16).padStart(2, "0")).join("");
}

function now(): string {
  return new Date().toISOString();
}

/** Map a `SwampVimStatus()` result to a resource. */
function statusResource(
  server: string,
  raw: Record<string, unknown>,
  placement: {
    machine?: string;
    space?: string;
    spaceName?: string;
    tab?: string;
    tabName?: string;
    placed?: string;
  } = {},
): z.infer<typeof ServerStatusSchema> {
  return {
    server,
    machine: placement.machine ?? "",
    space: placement.space ?? "",
    spaceName: placement.spaceName ?? "",
    tab: placement.tab ?? "",
    tabName: placement.tabName ?? "",
    placed: placement.placed ?? "",
    file: String(raw.file ?? ""),
    modified: raw.modified === true || raw.modified === 1,
    lines: Number(raw.lines ?? 0),
    cursor: Array.isArray(raw.cursor) ? raw.cursor.map((v) => Number(v)) : [],
    mode: String(raw.mode ?? ""),
    filetype: String(raw.filetype ?? ""),
    capturedAt: now(),
  };
}

/** Build the OTEL config from this model's global arguments. */
function otelConfig(g: GlobalArgs): OtelConfig {
  return {
    otelEnabled: g.otelEnabled,
    otelModel: g.otelModel,
    otelVaultName: g.otelVaultName,
    otelTokenRef: g.otelTokenRef,
    otelEndpoint: g.otelEndpoint,
    otelMesh: g.otelMesh,
    otelServiceName: g.otelServiceName,
    otelTimeoutMs: g.otelTimeoutMs,
    otelDebug: g.otelDebug,
    eventLogEnabled: g.eventLogEnabled,
    eventLog: g.eventLog,
  };
}

/** The OTEL span input for a method. */
function spanInput(
  method: string,
  args: Record<string, unknown>,
  extra: { target?: string; attributes?: Record<string, unknown> } = {},
): {
  name: string;
  target?: string;
  attributes?: Record<string, unknown>;
  extensionVersion: string;
  route: string;
} {
  return {
    name: `vim.${method}`,
    target: extra.target,
    attributes: {
      ...(args ?? {}),
      ...(extra.attributes ?? {}),
    },
    extensionVersion: EXT_VERSION,
    route: "vim",
  };
}

// ---------------------------------------------------------------------------
// Editing and diffing
// ---------------------------------------------------------------------------

/** One parsed edit operation. */
export interface EditOperation {
  /** Exact text to find; must occur exactly once. */
  old?: string;
  /** Replacement for `old`. */
  new?: string;
  /** First line of a 1-indexed range edit. */
  startLine?: number;
  /** Last line of the range edit, inclusive. */
  endLine?: number;
  /** Replacement lines for the range. */
  lines?: string[];
  /** Replace the whole buffer with these lines. */
  setLines?: string[];
  /** The lines the caller saw at this range; refuse if they no longer match. */
  expectedLines?: string[];
}

/** Apply edit operations to buffer lines, rejecting ambiguity. */
export function applyEdits(
  lines: string[],
  edits: EditOperation[],
): string[] {
  let current = [...lines];
  // A list made only of line ranges is applied bottom-up, the contract
  // herdr-core's file-edit-lines documents: editing a lower range cannot then
  // shift the line numbers of a range above it. Mixed lists keep their order.
  const ordered =
    edits.every((edit) => typeof edit.startLine === "number" && !edit.setLines)
      ? [...edits].sort((a, b) => (b.startLine ?? 0) - (a.startLine ?? 0))
      : edits;
  for (const edit of ordered) {
    if (edit.setLines) {
      current = edit.setLines.length > 0 ? [...edit.setLines] : [""];
      continue;
    }
    if (typeof edit.startLine === "number") {
      const start = edit.startLine;
      const end = edit.endLine ?? start;
      if (start < 1 || end < start) {
        throw new Error(`invalid line range ${start}..${end}`);
      }
      if (start > current.length) {
        throw new Error(
          `line range ${start}..${end} starts past the buffer (${current.length} lines)`,
        );
      }
      if (end > current.length) {
        throw new Error(
          `line range ${start}..${end} ends past the buffer (${current.length} lines)`,
        );
      }
      if (edit.expectedLines) {
        const seen = current.slice(start - 1, end);
        if (
          seen.length !== edit.expectedLines.length ||
          seen.some((line, index) => line !== edit.expectedLines![index])
        ) {
          throw new Error(
            `lines ${start}..${end} changed since they were read; ` +
              `expected ${JSON.stringify(edit.expectedLines)}, found ${
                JSON.stringify(seen)
              }`,
          );
        }
      }
      current.splice(start - 1, end - start + 1, ...(edit.lines ?? []));
      continue;
    }
    if (typeof edit.old === "string" && typeof edit.new === "string") {
      if (edit.old.length === 0) {
        throw new Error("an exact-text edit cannot use an empty old string");
      }
      const text = current.join("\n");
      const count = text.split(edit.old).length - 1;
      if (count === 0) {
        throw new Error(`old text not found: ${JSON.stringify(edit.old)}`);
      }
      if (count > 1) {
        throw new Error(
          `old text occurs ${count} times; make it unique or use a line range: ` +
            JSON.stringify(edit.old),
        );
      }
      current = text.replace(edit.old, edit.new).split("\n");
      continue;
    }
    throw new Error(
      "each edit needs setLines, startLine, or old+new",
    );
  }
  return current;
}

/** A minimal LCS-based unified diff, capped for very large buffers. */
export function unifiedDiff(
  before: string[],
  after: string[],
  file: string,
): string {
  const maxLines = 4000;
  if (before.length > maxLines || after.length > maxLines) {
    return `--- a/${file}\n+++ b/${file}\n` +
      `(diff omitted: ${before.length} → ${after.length} lines exceeds ${maxLines})`;
  }
  const rows = before.length + 1;
  const cols = after.length + 1;
  const lcs: number[][] = Array.from(
    { length: rows },
    () => new Array<number>(cols).fill(0),
  );
  for (let i = before.length - 1; i >= 0; i--) {
    for (let j = after.length - 1; j >= 0; j--) {
      lcs[i][j] = before[i] === after[j]
        ? lcs[i + 1][j + 1] + 1
        : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  type Op = {
    kind: " " | "-" | "+";
    text: string;
    oldLine: number;
    newLine: number;
  };
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < before.length && j < after.length) {
    if (before[i] === after[j]) {
      ops.push({ kind: " ", text: before[i], oldLine: i + 1, newLine: j + 1 });
      i++;
      j++;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      ops.push({ kind: "-", text: before[i], oldLine: i + 1, newLine: j + 1 });
      i++;
    } else {
      ops.push({ kind: "+", text: after[j], oldLine: i + 1, newLine: j + 1 });
      j++;
    }
  }
  while (i < before.length) {
    ops.push({ kind: "-", text: before[i], oldLine: i + 1, newLine: j + 1 });
    i++;
  }
  while (j < after.length) {
    ops.push({ kind: "+", text: after[j], oldLine: i + 1, newLine: j + 1 });
    j++;
  }

  const context = 3;
  const changed = ops
    .map((op, index) => op.kind === " " ? -1 : index)
    .filter((index) => index >= 0);
  if (changed.length === 0) return "";
  const ranges: Array<[number, number]> = [];
  for (const index of changed) {
    const start = Math.max(0, index - context);
    const end = Math.min(ops.length - 1, index + context);
    const last = ranges[ranges.length - 1];
    if (last && start <= last[1] + 1) {
      last[1] = end;
    } else {
      ranges.push([start, end]);
    }
  }
  const out: string[] = [`--- a/${file}`, `+++ b/${file}`];
  for (const [start, end] of ranges) {
    const slice = ops.slice(start, end + 1);
    const oldStart = slice.find((op) => op.kind !== "+")?.oldLine ?? 1;
    const newStart = slice.find((op) => op.kind !== "-")?.newLine ?? 1;
    const oldCount = slice.filter((op) => op.kind !== "+").length;
    const newCount = slice.filter((op) => op.kind !== "-").length;
    out.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
    for (const op of slice) out.push(`${op.kind}${op.text}`);
  }
  return out.join("\n");
}

// ---------------------------------------------------------------------------
// Methods
// ---------------------------------------------------------------------------

async function servers(
  _args: z.infer<typeof ServerArgsSchema>,
  ctx: MethodContext,
): Promise<{ dataHandles: Array<{ name: string }> }> {
  const list = await listServers(ctx.globalArgs.vimBin);
  const known = await knownServers(ctx);
  const data: z.infer<typeof ServersResourceSchema> = {
    count: list.length,
    servers: list,
    placements: list
      .map((server) => known.get(server.toLowerCase()))
      .filter((placement): placement is z.infer<typeof ServerPlacementSchema> =>
        placement !== undefined
      ),
    capturedAt: now(),
  };
  return { dataHandles: [await save(ctx, "servers", "current", data)] };
}

/** The placement recorded for each server this model opened, by server name. */
async function knownServers(
  ctx: MethodContext,
): Promise<
  Map<string, z.infer<typeof ServerPlacementSchema>>
> {
  const placements = new Map<string, z.infer<typeof ServerPlacementSchema>>();
  const stored = (await serverResources(ctx)).sort((a, b) =>
    b.version - a.version
  );
  for (const entry of stored) {
    const row = entry.payload;
    const server = String(row.server ?? "");
    if (!server) continue;
    const parsed = ServerResourceSchema.safeParse(row);
    if (!parsed.success) continue;
    placements.set(server.toLowerCase(), {
      server,
      machine: parsed.data.machine,
      space: parsed.data.space,
      spaceName: parsed.data.spaceName,
      tab: parsed.data.tab,
      tabName: parsed.data.tabName,
      terminal: parsed.data.terminal,
      placed: parsed.data.placed,
    });
  }
  return placements;
}

/**
 * The data name of one server's placement record.
 *
 * It carries a suffix because swamp refuses two data items with the same name
 * written by different specs in one run, and an auto-open inside `status` or
 * `edit` writes this record before the method writes its own result.
 */
export function placementName(server: string): string {
  return `${server}-placement`;
}

/** One stored placement record, with the name and version it was written under. */
interface StoredPlacement {
  payload: Record<string, unknown>;
  name: string;
  version: number;
}

/** Every `server` resource this model has written. */
async function serverResources(
  ctx: MethodContext,
): Promise<StoredPlacement[]> {
  const model = ctx.definition?.name ?? "";
  if (!model) return [];
  const payloads = (rows: Array<Record<string, unknown>>) =>
    rows.map((row): StoredPlacement => {
      const record = row as {
        attributes?: Record<string, unknown>;
        content?: Record<string, unknown>;
        name?: string;
        version?: number;
      };
      // swamp's SDK puts the parsed payload in `attributes`; the CLI's JSON uses
      // `content`. Tolerate both, and a bare record.
      return {
        payload: record.attributes ?? record.content ??
          record as unknown as Record<string, unknown>,
        name: String(record.name ?? ""),
        version: Number(record.version ?? 0),
      };
    }).filter((entry) => entry.payload.server !== undefined);
  try {
    // `version` in the predicate asks for every version: the placement record
    // shares its name with the transient results of other methods, so a
    // latest-per-name read can see a status snapshot instead of it.
    if (ctx.queryData) {
      const rows = await ctx.queryData(
        `modelName == "${model}" && specName == "server" && version >= 1`,
      );
      const found = payloads(rows ?? []);
      if (found.length > 0) return found;
    }
    if (ctx.readModelData) {
      return payloads(await ctx.readModelData(model, "server") ?? []);
    }
    return [];
  } catch {
    return [];
  }
}

/** The newest stored resource for one server, when it is readable. */
async function storedServer(
  ctx: MethodContext,
  server: string,
): Promise<z.infer<typeof ServerResourceSchema> | null> {
  const wanted = server.toLowerCase();
  const candidates = (await serverResources(ctx)).filter((entry) =>
    String(entry.payload.server ?? "").toLowerCase() === wanted
  );
  if (candidates.length === 0) return null;
  // Records written before the `-placement` suffix exist under the bare server
  // name; the suffixed one is the current, unambiguous form.
  const suffixed = candidates.filter((entry) =>
    entry.name === `${entry.payload.server}-placement` ||
    entry.name.endsWith("-placement")
  );
  const newest = (suffixed.length > 0 ? suffixed : candidates).reduce(
    (best, entry) => entry.version >= best.version ? entry : best,
  );
  const parsed = ServerResourceSchema.safeParse(newest.payload);
  return parsed.success ? parsed.data : null;
}

/** Which space this call belongs to, from `HC_TERMINAL_ID` and `herdr-app ls`. */
async function callerPlacement(
  g: GlobalArgs,
  explicit = "",
): Promise<HerdrPlacement | null> {
  // A call over swamp serve runs in the server's process, which has no
  // HC_TERMINAL_ID, so the caller's terminal has to arrive as an argument. The
  // environment stays as a fallback for a method run straight from a pane.
  const terminal = String(explicit ?? "").trim() ||
    (Deno.env.get("HC_TERMINAL_ID") ?? "").trim();
  if (!terminal) return null;
  const tabs = await herdrTabs(g.herdrAppBin);
  if (tabs === null) return null;
  return findTerminalPlacement(tabs, terminal);
}

/** Every tab of a space with this name, or none when the app is absent. */
async function tabsInSpace(
  g: GlobalArgs,
  spaceId: string,
  tabName: string,
): Promise<HerdrTab[]> {
  const tabs = await herdrTabs(g.herdrAppBin);
  return tabs === null ? [] : findTabsInSpace(tabs, spaceId, tabName);
}

/**
 * The tab `tab.new` just created: the only tab of that name in the space once
 * the stale ones are gone. Waiting for exactly one avoids recording a tab that
 * is still closing.
 */
async function createdTab(
  g: GlobalArgs,
  spaceId: string,
  tabName: string,
  waitMs: number,
): Promise<HerdrTab | null> {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const found = await tabsInSpace(g, spaceId, tabName);
    if (found.length === 1) return found[0];
    if (Date.now() >= deadline) return found[found.length - 1] ?? null;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

/** Wait for the Vim server named `server` to answer `--serverlist`. */
async function waitForServer(
  g: GlobalArgs,
  server: string,
  waitMs: number,
): Promise<boolean> {
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    const found = (await listServers(g.vimBin)).some((name) =>
      name.toLowerCase() === server.toLowerCase()
    );
    if (found) return true;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return false;
}

async function open(
  args: z.infer<typeof OpenArgsSchema>,
  ctx: MethodContext,
): Promise<{ dataHandles: Array<{ name: string }> }> {
  const g = ctx.globalArgs;
  const cwd = args.cwd || g.defaultCwd || ".";
  // A pi pane carries its own terminal address; the app maps it to a space.
  // With a space we place Vim in that space's editor tab and name the server
  // after the space, so one space keeps one editor.
  const placement = args.place === "tab"
    ? await callerPlacement(g, args.terminal)
    : null;
  const server = args.server ||
    (placement
      ? spaceServerName(g.serverPrefix, placement.spaceName, placement.space)
      : deriveServerName(g.serverPrefix, cwd));
  const existing = await listServers(g.vimBin);
  const running = existing.find((name) =>
    name.toLowerCase() === server.toLowerCase()
  );
  if (running) {
    if (!args.reuse) {
      throw new Error(`Vim server '${server}' is already running`);
    }
    // A space can hold more than one tab with the editor name (an older one
    // whose Vim died); prefer the tab that really holds this server: a live
    // terminal first, then the recorded one.
    const stored = await storedServer(ctx, server);
    const reuseTabs = placement
      ? await tabsInSpace(g, placement.space, g.editorTab)
      : [];
    const states = await coreStates(g);
    const located = reuseTabs.find((tab) => tabHasLiveTerminal(tab, states)) ??
      reuseTabs.find((tab) =>
        stored?.terminal !== undefined && stored.terminal !== "" &&
        tab.terminals.some((terminal) => terminal.terminal === stored.terminal)
      ) ?? null;
    const data: z.infer<typeof ServerResourceSchema> = {
      server,
      terminal: located?.terminals[0]?.terminal ?? "",
      file: args.file,
      cwd,
      reused: true,
      machine: placement?.machine ?? "",
      space: placement?.space ?? "",
      spaceName: placement?.spaceName ?? "",
      tab: located?.tab ?? "",
      tabName: located ? g.editorTab : "",
      pane: located?.terminals[0]?.pane ?? "",
      placed: located ? "tab" : "background",
      replaced: false,
      reason: "",
      openedAt: now(),
    };
    return {
      dataHandles: [await save(ctx, "server", placementName(server), data)],
    };
  }

  let placed: "tab" | "background" = "background";
  let tab: HerdrTab | null = null;
  let terminal = "";
  let replaced = false;
  let reason = "";

  if (placement) {
    // Tabs carrying our name whose Vim has ended are stale: close every one so a
    // space never accumulates dead editor tabs. A tab that still holds a live
    // terminal is someone else's editor, and a second tab of the same name would
    // make the placement ambiguous, so refuse rather than guess.
    const stored = await storedServer(ctx, server);
    const terminals = await coreTerminals(g);
    const states = new Map<string, string>();
    for (const [address, terminal] of terminals) {
      states.set(address, terminal.state);
    }
    for (
      const candidate of await tabsInSpace(g, placement.space, g.editorTab)
    ) {
      // Our own recorded tab, or a tab whose only terminal has ended, is ours to
      // replace. Anything else with that name belongs to the person: herdr-core
      // keeps a shell running in a terminal after Vim exits, so liveness alone
      // cannot tell our leftover from their editor.
      const ours = stored?.tab !== undefined && stored.tab !== "" &&
        candidate.tab === stored.tab;
      const ended = !tabHasLiveTerminal(candidate, states);
      // An idle shell is the editor's to take. The promise of this extension is
      // that an edit lands in the tab in front of the person, so a prompt there
      // is repaired rather than refused; a tab holding a live program still
      // belongs to the person and is reported instead of replaced.
      const idleShell = tabIsIdleShell(candidate, terminals);
      if (!ours && !ended && !idleShell) {
        throw new Error(
          `the space already has a tab named "${g.editorTab}" holding ` +
            `${tabProgram(candidate, terminals)}; close it or set the ` +
            `editorTab global argument, then run open again`,
        );
      }
      replaced = await herdrAppDo(g.herdrAppBin, [
        "tab.close",
        "--id",
        candidate.tab,
        "--confirmed",
        "true",
      ]) || replaced;
    }
    const created = await herdrAppDo(g.herdrAppBin, [
      "tab.new",
      "--space",
      placement.space,
      "--name",
      g.editorTab,
      "--folder",
      cwd,
      "--argv",
      JSON.stringify(vimArgv(g.vimBin, server, args.file)),
      "--focus",
      "false",
    ]);
    if (created) {
      placed = "tab";
      tab = await createdTab(g, placement.space, g.editorTab, args.waitMs);
      terminal = tab?.terminals[0]?.terminal ?? "";
    } else {
      reason = "herdr-app did not create the editor tab; Vim was started in " +
        "a background terminal instead";
    }
  }

  if (placed === "background") {
    const hcArgs = [
      "run",
      "--bg",
      "--no-notify",
      "--name",
      hcName(server),
      "--cwd",
      cwd,
      "--",
      ...vimArgv(g.vimBin, server, args.file),
    ];
    try {
      const raw = await hcJson(g.herdrBin, hcArgs);
      terminal = String(raw.address ?? "");
    } catch (error) {
      // A terminal with this name already exists (its Vim has ended, or it is a
      // leftover shell). Start under a unique name rather than refusing: the
      // person's editor must come back even if the old terminal lingers.
      const message = errorMessage(error);
      if (/name_taken|already named|already exists/i.test(message)) {
        const unique = `${hcName(server)}-${shortSuffix(2)}`;
        try {
          const raw = await hcJson(g.herdrBin, [
            ...hcArgs.slice(0, hcArgs.indexOf("--name") + 2).map((arg, index) =>
              index === hcArgs.indexOf("--name") + 1 ? unique : arg
            ),
            ...hcArgs.slice(hcArgs.indexOf("--name") + 2),
          ]);
          terminal = String(raw.address ?? "");
        } catch (retry) {
          throw new Error(
            `open could not start a terminal for Vim (${message}), and a ` +
              `retry as '${unique}' failed too: ${errorMessage(retry)}`,
          );
        }
      } else {
        throw new Error(
          `open needs a working herdr-core (hc) to host Vim: ${message}. ` +
            `Start Vim yourself with \`vim --servername ${server}\` and pass ` +
            `server=${server}.`,
        );
      }
    }
  }

  const found = await waitForServer(g, server, args.waitMs);
  if (!found) {
    throw new Error(
      `Vim server '${server}' did not appear within ${args.waitMs}ms ` +
        `(placed ${placed}${terminal ? `, terminal ${terminal}` : ""}${
          tab ? `, tab ${tab.tab}` : ""
        })`,
    );
  }
  const data: z.infer<typeof ServerResourceSchema> = {
    server,
    terminal,
    file: args.file,
    cwd,
    reused: false,
    machine: placement?.machine ?? "",
    space: placement?.space ?? "",
    spaceName: placement?.spaceName ?? "",
    tab: tab?.tab ?? "",
    tabName: tab ? g.editorTab : "",
    pane: tab?.terminals[0]?.pane ?? "",
    placed,
    replaced,
    reason,
    openedAt: now(),
  };
  return {
    dataHandles: [await save(ctx, "server", placementName(server), data)],
  };
}

/**
 * Close the tab this extension placed Vim in, once its Vim has actually gone.
 * Vim answers `:qa!` before its terminal reports the exit, so a single look is a
 * race; wait for the terminal to end, then close a tab that holds nothing else.
 */
async function closePlacedTab(
  g: GlobalArgs,
  stored: { space: string; tab: string; tabName: string; terminal: string },
  waitMs: number,
): Promise<boolean> {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const tabs = await herdrTabs(g.herdrAppBin);
    // The recorded tab id wins: a tab duplicated or renamed by the person must
    // not make us close the wrong one.
    const candidates = tabs === null
      ? []
      : findTabsInSpace(tabs, stored.space, stored.tabName);
    const tab = candidates.find((candidate) =>
      stored.tab ? candidate.tab === stored.tab : true
    ) ?? null;
    if (!tab) {
      return true;
    }
    const others = tab.terminals.filter((terminal) =>
      terminal.terminal !== stored.terminal
    );
    if (others.length === 0) {
      const closed = await herdrAppDo(g.herdrAppBin, [
        "tab.close",
        "--id",
        tab.tab,
        "--confirmed",
        "true",
      ]);
      if (closed) {
        return true;
      }
    }
    if (Date.now() >= deadline) {
      return false;
    }
    await new Promise((resolve) =>
      setTimeout(resolve, 200)
    );
  }
}

/** Put the person in front of this server's editor tab, when they ask. */
async function focus(
  args: z.infer<typeof FocusArgsSchema>,
  ctx: MethodContext,
): Promise<{ dataHandles: Array<{ name: string }> }> {
  const g = ctx.globalArgs;
  const server = serverOf(g, args);
  const stored = await storedServer(ctx, server);
  const terminal = args.terminal || stored?.terminal || "";
  const tab = args.tab || stored?.tab || "";
  let focused = false;
  let reason = "";
  if (terminal) {
    focused = await herdrAppDo(g.herdrAppBin, [
      "agent.focus",
      "--terminal",
      terminal,
    ]);
    if (focused) reason = "focused the terminal holding Vim";
  }
  if (!focused && tab) {
    focused = await herdrAppDo(g.herdrAppBin, ["tab.select", "--id", tab]);
    if (focused) reason = "selected the editor tab";
  }
  if (!focused) {
    reason = reason ||
      "no tab or terminal is recorded for this server; run open first";
  }
  const data: z.infer<typeof FocusResultSchema> = {
    server,
    space: stored?.space ?? "",
    spaceName: stored?.spaceName ?? "",
    tab,
    terminal,
    focused,
    reason,
    capturedAt: now(),
  };
  return { dataHandles: [await save(ctx, "focus-result", server, data)] };
}

async function status(
  args: z.infer<typeof ServerArgsSchema>,
  ctx: MethodContext,
): Promise<{ dataHandles: Array<{ name: string }> }> {
  const server = serverOf(ctx.globalArgs, args);
  await ensureRuntime(ctx, server, args.terminal ?? "");
  const raw = await vimJson(ctx, server, "SwampVimStatus()");
  const stored = await storedServer(ctx, server);
  const data = statusResource(server, raw, {
    machine: stored?.machine,
    space: stored?.space,
    spaceName: stored?.spaceName,
    tab: stored?.tab,
    tabName: stored?.tabName,
    placed: stored?.placed,
  });
  return { dataHandles: [await save(ctx, "server-status", server, data)] };
}

async function read(
  args: z.infer<typeof ReadArgsSchema>,
  ctx: MethodContext,
): Promise<{ dataHandles: Array<{ name: string }> }> {
  const server = serverOf(ctx.globalArgs, args);
  await ensureRuntime(ctx, server, args.terminal ?? "");
  const mode = args.mode === "selection"
    ? "selection"
    : args.mode === "visible"
    ? "visible"
    : "all";
  const raw = await bufferRead(
    (expr) => remoteExpr(ctx.globalArgs.vimBin, server, expr),
    mode,
  );
  let start = raw.start;
  const rawEnd = raw.end;
  let lines = raw.lines;
  if (typeof args.start === "number" || typeof args.end === "number") {
    const from = Math.max(start, args.start ?? start);
    const to = Math.min(rawEnd, args.end ?? rawEnd);
    const offset = from - start;
    lines = to >= from ? lines.slice(offset, offset + (to - from + 1)) : [];
    start = from;
  }
  const data: z.infer<typeof BufferSchema> = {
    server,
    file: raw.file,
    modified: raw.modified,
    start,
    end: typeof args.start === "number" || typeof args.end === "number"
      ? start + lines.length - 1
      : rawEnd,
    hasSelection: raw.hasSelection,
    lines,
    cursor: raw.cursor,
    mode: raw.mode,
    filetype: raw.filetype,
    capturedAt: now(),
  };
  return {
    dataHandles: [
      await save(
        ctx,
        "buffer",
        `${server}-${fnv1a(data.file || "buffer")}`,
        data,
      ),
    ],
  };
}

async function edit(
  args: z.infer<typeof EditArgsSchema>,
  ctx: MethodContext,
): Promise<{ dataHandles: Array<{ name: string }> }> {
  const g = ctx.globalArgs;
  const server = serverOf(g, args);
  await ensureRuntime(ctx, server, args.terminal ?? "");
  const beforeRaw = await bufferRead(
    (expr) => remoteExpr(g.vimBin, server, expr),
    "all",
  );
  const beforeLines = beforeRaw.lines;
  if (args.expectedHash) {
    const current = await sha256Hex(beforeLines.join("\n"));
    if (current !== args.expectedHash) {
      throw new Error(
        `buffer changed since it was read: expected hash ${args.expectedHash}, ` +
          `found ${current}; read it again before editing`,
      );
    }
  }
  await requireBufferFile(String(beforeRaw.file ?? ""), args.path);
  const afterLines = applyEdits(beforeLines, args.edits);
  const changed = beforeLines.join("\n") !== afterLines.join("\n");
  let undoSeq = 0;
  if (changed) {
    // A whole-buffer write of a real source file is tens of kilobytes of JSON;
    // sending that as one `--remote-expr` is where "Vim reported no change"
    // came from. Above the threshold, hand Vim a file to read instead.
    const payload = JSON.stringify(afterLines);
    if (payload.length > LARGE_EDIT_BYTES) {
      const temp = await Deno.makeTempFile({ suffix: ".swamp-vim" });
      try {
        await Deno.writeTextFile(temp, afterLines.join("\n") + "\n");
        const loaded = await vimJson<Record<string, unknown>>(
          ctx,
          server,
          "SwampVimLoadFile(" + JSON.stringify(temp) + ")",
        );
        undoSeq = Number(loaded.undo_seq ?? 0);
      } finally {
        await Deno.remove(temp).catch(() => {});
      }
      if (args.save) {
        await remoteExpr(g.vimBin, server, 'execute("write")');
      }
      const file = String(beforeRaw.file ?? "");
      const data: z.infer<typeof EditResultSchema> = {
        server,
        file,
        changed: true,
        saved: args.save,
        undoSeq,
        beforeHash: await sha256Hex(beforeLines.join("\n")),
        afterHash: await sha256Hex(afterLines.join("\n")),
        beforeLineCount: beforeLines.length,
        afterLineCount: afterLines.length,
        diff: unifiedDiff(beforeLines, afterLines, file),
        capturedAt: now(),
      };
      return {
        dataHandles: [await save(ctx, "edit-result", server, data)],
      };
    }
    const applied = await vimJson<Record<string, unknown>>(
      ctx,
      server,
      "SwampVimSetLines(" + JSON.stringify(afterLines) + ")",
    );
    undoSeq = Number(applied.undo_seq ?? 0);
    if (Number(applied.changed ?? 0) !== 1) {
      // Vim saw the buffer already holding our target: something reloaded it
      // between the read and the set (another writer, or autoread). Accept that
      // when the content matches, otherwise set it once more.
      const nowRaw = await bufferRead(
        (expr) => remoteExpr(g.vimBin, server, expr),
        "all",
      );
      const nowLines = nowRaw.lines;
      if (nowLines.join("\n") !== afterLines.join("\n")) {
        const again = await vimJson<Record<string, unknown>>(
          ctx,
          server,
          "SwampVimSetLines(" + JSON.stringify(afterLines) + ")",
        );
        if (Number(again.changed ?? 0) !== 1) {
          throw new Error(
            "the buffer changed under this edit and could not be set twice; " +
              "re-read it and try again",
          );
        }
        undoSeq = Number(again.undo_seq ?? 0);
      }
    }
  }
  const file = String(beforeRaw.file ?? "");
  if (args.save && changed) {
    // A buffer whose file sits in a folder that does not exist cannot be
    // written: `:write` fails with E212 and `execute("write")` reports
    // nothing, which is how a failed save used to look like a good one.
    if (file) {
      const slash = file.lastIndexOf("/");
      if (slash > 0) {
        await Deno.mkdir(file.slice(0, slash), { recursive: true });
      }
    }
    await remoteExpr(g.vimBin, server, 'execute("write")');
    if (file) {
      const written = await Deno.stat(file).then((entry) => entry.isFile)
        .catch(() => false);
      if (!written) {
        throw new Error(
          `the buffer's file was not written: ${file} — the edit is in the buffer only; fix the path or its permissions, then run the write method`,
        );
      }
    }
  }
  const data: z.infer<typeof EditResultSchema> = {
    server,
    file,
    changed,
    saved: args.save && changed,
    undoSeq,
    beforeHash: await sha256Hex(beforeLines.join("\n")),
    afterHash: await sha256Hex(afterLines.join("\n")),
    beforeLineCount: beforeLines.length,
    afterLineCount: afterLines.length,
    diff: changed ? unifiedDiff(beforeLines, afterLines, file) : "",
    capturedAt: now(),
  };
  return {
    dataHandles: [
      await save(
        ctx,
        "edit-result",
        `${server}-${fnv1a(file || "buffer")}-${Date.now()}`,
        data,
      ),
    ],
  };
}

async function write(
  args: z.infer<typeof WriteArgsSchema>,
  ctx: MethodContext,
): Promise<{ dataHandles: Array<{ name: string }> }> {
  const g = ctx.globalArgs;
  const server = serverOf(g, args);
  await ensureRuntime(ctx, server, args.terminal ?? "");
  const output = await remoteExpr(
    g.vimBin,
    server,
    'execute("write' + (args.force ? "!" : "") + '")',
  );
  const data: z.infer<typeof WriteResultSchema> = {
    server,
    force: args.force,
    output: cap(output, g.maxOutputBytes),
    capturedAt: now(),
  };
  return { dataHandles: [await save(ctx, "write-result", server, data)] };
}

async function cursor(
  args: z.infer<typeof CursorArgsSchema>,
  ctx: MethodContext,
): Promise<{ dataHandles: Array<{ name: string }> }> {
  const g = ctx.globalArgs;
  const server = serverOf(g, args);
  await ensureRuntime(ctx, server, args.terminal ?? "");
  await remoteExpr(g.vimBin, server, `cursor(${args.line}, ${args.col})`);
  const raw = await vimJson<Record<string, unknown>>(
    ctx,
    server,
    "SwampVimStatus()",
  );
  const data = statusResource(server, raw);
  return { dataHandles: [await save(ctx, "server-status", server, data)] };
}

async function select(
  args: z.infer<typeof SelectArgsSchema>,
  ctx: MethodContext,
): Promise<{ dataHandles: Array<{ name: string }> }> {
  const g = ctx.globalArgs;
  const server = serverOf(g, args);
  await ensureRuntime(ctx, server, args.terminal ?? "");
  const raw = await vimJson<Record<string, unknown>>(
    ctx,
    server,
    `SwampVimSelect(${args.line1}, ${args.col1}, ${args.line2}, ${args.col2})`,
  );
  const data: z.infer<typeof BufferSchema> = {
    server,
    file: String(raw.file ?? ""),
    modified: raw.modified === true || raw.modified === 1,
    start: Number(raw.start ?? 0),
    end: Number(raw.end ?? 0),
    hasSelection: raw.has_selection === true || raw.has_selection === 1,
    lines: Array.isArray(raw.lines) ? raw.lines.map((v) => String(v)) : [],
    cursor: Array.isArray(raw.cursor) ? raw.cursor.map((v) => Number(v)) : [],
    mode: String(raw.mode ?? ""),
    filetype: String(raw.filetype ?? ""),
    capturedAt: now(),
  };
  return {
    dataHandles: [
      await save(ctx, "buffer", `${server}-selection-${Date.now()}`, data),
    ],
  };
}

async function diff(
  args: z.infer<typeof DiffArgsSchema>,
  ctx: MethodContext,
): Promise<{ dataHandles: Array<{ name: string }> }> {
  const g = ctx.globalArgs;
  const server = serverOf(g, args);
  await ensureRuntime(ctx, server, args.terminal ?? "");
  const raw = await vimJson<Record<string, unknown>>(
    ctx,
    server,
    'SwampVimRead("all")',
  );
  const file = String(raw.file ?? "");
  const bufferLines = Array.isArray(raw.lines)
    ? raw.lines.map((v) => String(v))
    : [];
  let fileLines: string[] = [];
  try {
    fileLines = (await Deno.readTextFile(file)).split(/\r?\n/);
  } catch {
    fileLines = [];
  }
  const diffText = unifiedDiff(fileLines, bufferLines, file);
  const data: z.infer<typeof DiffResultSchema> = {
    server,
    file,
    changed: diffText.length > 0,
    bufferHash: await sha256Hex(bufferLines.join("\n")),
    fileHash: await sha256Hex(fileLines.join("\n")),
    diff: diffText,
    capturedAt: now(),
  };
  return {
    dataHandles: [
      await save(
        ctx,
        "diff-result",
        `${server}-${fnv1a(file || "buffer")}-${Date.now()}`,
        data,
      ),
    ],
  };
}

async function annotate(
  args: z.infer<typeof AnnotateArgsSchema>,
  ctx: MethodContext,
): Promise<{ dataHandles: Array<{ name: string }> }> {
  const g = ctx.globalArgs;
  const server = serverOf(g, args);
  await ensureRuntime(ctx, server, args.terminal ?? "");
  const line = args.clear ? 0 : args.line;
  const raw = await vimJson<Record<string, unknown>>(
    ctx,
    server,
    `SwampVimAnnotate(${line}, ${args.col}, ${JSON.stringify(args.text)})`,
  );
  if (Number(raw.ok ?? 0) !== 1) {
    throw new Error(`Vim annotation failed: ${String(raw.error ?? "unknown")}`);
  }
  const data: z.infer<typeof AnnotationSchema> = {
    server,
    line,
    col: args.col,
    text: args.clear ? "" : args.text,
    cleared: args.clear || line === 0,
    capturedAt: now(),
  };
  return {
    dataHandles: [await save(ctx, "annotation", server, data)],
  };
}

async function command(
  args: z.infer<typeof CommandArgsSchema>,
  ctx: MethodContext,
): Promise<{ dataHandles: Array<{ name: string }> }> {
  const g = ctx.globalArgs;
  const server = serverOf(g, args);
  await ensureRuntime(ctx, server, args.terminal ?? "");
  if (!args.allowShell) {
    if (/!/.test(args.command)) {
      throw new Error(
        "Ex command contains '!' (a shell escape); pass allowShell=true if " +
          "that is really intended",
      );
    }
    if (
      /\b(terminal|term|job_start|system|systemlist|writefile)\b/.test(
        args.command,
      )
    ) {
      throw new Error(
        "Ex command starts a shell/process or writes outside Vim; pass " +
          "allowShell=true if that is really intended",
      );
    }
  }
  if (/\b(qa|qall|quit|exit)\b/.test(args.command)) {
    throw new Error("use the close method instead of :qa/:quit");
  }
  const output = await remoteExpr(
    g.vimBin,
    server,
    "execute(" + JSON.stringify(args.command) + ")",
  );
  const data: z.infer<typeof CommandResultSchema> = {
    server,
    command: args.command,
    output: cap(output, g.maxOutputBytes),
    capturedAt: now(),
  };
  return {
    dataHandles: [await save(ctx, "command-result", server, data)],
  };
}

async function expr(
  args: z.infer<typeof ExprArgsSchema>,
  ctx: MethodContext,
): Promise<{ dataHandles: Array<{ name: string }> }> {
  const g = ctx.globalArgs;
  const server = serverOf(g, args);
  await ensureRuntime(ctx, server, args.terminal ?? "");
  if (!args.allowUnsafe) {
    if (
      /\b(writefile|delete|rename|system|systemlist|job_start|term_start|feedkeys|execute|source|setline|append|deletebufline|call)\b/
        .test(args.expr)
    ) {
      throw new Error(
        "expression can mutate the buffer/files or start a process; pass " +
          "allowUnsafe=true if that is really intended",
      );
    }
  }
  const value = await remoteExpr(g.vimBin, server, args.expr);
  const data: z.infer<typeof ExprResultSchema> = {
    server,
    expr: args.expr,
    value: cap(value, g.maxOutputBytes),
    capturedAt: now(),
  };
  return { dataHandles: [await save(ctx, "expr-result", server, data)] };
}

async function keys(
  args: z.infer<typeof KeysArgsSchema>,
  ctx: MethodContext,
): Promise<{ dataHandles: Array<{ name: string }> }> {
  const g = ctx.globalArgs;
  const server = serverOf(g, args);
  await ensureRuntime(ctx, server, args.terminal ?? "");
  const result = await remoteSend(g.vimBin, server, args.keys);
  if (result.code !== 0) {
    throw new Error(
      `Vim server '${server}' rejected keys (${result.code}): ${result.stderr}`,
    );
  }
  const data: z.infer<typeof KeysResultSchema> = {
    server,
    keys: args.keys,
    pressedAt: now(),
  };
  return { dataHandles: [await save(ctx, "keys-result", server, data)] };
}

async function diagnostics(
  args: z.infer<typeof ServerArgsSchema>,
  ctx: MethodContext,
): Promise<{ dataHandles: Array<{ name: string }> }> {
  const g = ctx.globalArgs;
  const server = serverOf(g, args);
  await ensureRuntime(ctx, server, args.terminal ?? "");
  const raw = await vimJson<Record<string, unknown>>(
    ctx,
    server,
    "SwampVimDiagnostics()",
  );
  const data: z.infer<typeof DiagnosticsSchema> = {
    server,
    quickfix: Array.isArray(raw.quickfix)
      ? raw.quickfix as Array<Record<string, unknown>>
      : [],
    location: Array.isArray(raw.location)
      ? raw.location as Array<Record<string, unknown>>
      : [],
    capturedAt: now(),
  };
  return { dataHandles: [await save(ctx, "diagnostics", server, data)] };
}

async function undo(
  args: z.infer<typeof UndoArgsSchema>,
  ctx: MethodContext,
): Promise<{ dataHandles: Array<{ name: string }> }> {
  const g = ctx.globalArgs;
  const server = serverOf(g, args);
  await ensureRuntime(ctx, server, args.terminal ?? "");
  const raw = await vimJson<Record<string, unknown>>(
    ctx,
    server,
    `SwampVimUndo(${args.seq})`,
  );
  const data = statusResource(server, raw);
  return { dataHandles: [await save(ctx, "server-status", server, data)] };
}

async function close(
  args: z.infer<typeof CloseArgsSchema>,
  ctx: MethodContext,
): Promise<{ dataHandles: Array<{ name: string }> }> {
  const g = ctx.globalArgs;
  const server = serverOf(g, args);
  const stored = await storedServer(ctx, server);
  const result = await remoteSend(
    g.vimBin,
    server,
    args.force ? "\x1b:qa!\r" : "\x1b:qa\r",
  );
  // Close the editor tab this extension placed Vim in, but only while our
  // terminal is all it holds: a tab the person added panes to is theirs.
  // Close the tab even when the server had already gone: a closed tab leaves a
  // shell behind, and that leftover is our tab to remove.
  let tabClosed = false;
  if (stored?.placed === "tab" && stored.tab) {
    tabClosed = await closePlacedTab(g, {
      space: stored.space,
      tab: stored.tab,
      tabName: stored.tabName,
      terminal: stored.terminal,
    }, 3000);
  }
  const data: z.infer<typeof CloseResultSchema> = {
    server,
    force: args.force,
    closed: result.code === 0,
    tabClosed,
    capturedAt: now(),
  };
  return { dataHandles: [await save(ctx, "close-result", server, data)] };
}

/**
 * Refuse when the caller named a file the buffer is not showing.
 *
 * `edit` and `write` act on the buffer, so a call naming a path must mean that
 * buffer's file: otherwise the write lands wherever the buffer happens to be,
 * which is what the prusa test hit.
 */
async function requireBufferFile(
  bufferFile: string,
  path: string,
): Promise<void> {
  const wanted = String(path ?? "").trim();
  if (!wanted) return;
  const actual = String(bufferFile ?? "").trim();
  if (!actual) {
    throw new Error(
      `the buffer has no file, so it cannot be ${wanted}; use editFile to load ` +
        `that path into the buffer first`,
    );
  }
  const same = async (value: string) => {
    try {
      return await realpath(value);
    } catch {
      return value;
    }
  };
  if (await same(actual) !== await same(wanted)) {
    throw new Error(
      `the buffer is showing ${actual}, not ${wanted}; use editFile (which ` +
        `loads the path first) instead of editing whatever buffer is open`,
    );
  }
}

/**
 * The single write path: make sure the space's editor is running, load the
 * path into its buffer, apply the edits and save.
 *
 * This is what the addin routes every text create/edit through, so the buffer
 * the person is watching is the one that wrote the file. Line-range edits are
 * applied bottom-up by `applyEdits`; a failed edit changes nothing on disk.
 */
async function editFile(
  args: z.infer<typeof EditFileArgsSchema>,
  ctx: MethodContext,
): Promise<{ dataHandles: Array<{ name: string }> }> {
  const g = ctx.globalArgs;
  let server = args.server.trim();
  if (!server) {
    // One editor per Herdr space: derive the server from the space this call
    // belongs to, the same way `open` does, so a write cannot land in another
    // space's editor.
    const placement = await callerPlacement(g, args.terminal);
    if (!placement) {
      throw new Error(
        "this call could not be tied to a Herdr space, so there is no editor " +
          "tab to write through; pass terminal= with the calling pane's " +
          "HC_TERMINAL_ID, or run `swamp behavior run vim open` first and " +
          "pass the server name it reports",
      );
    }
    server = spaceServerName(
      g.serverPrefix,
      placement.spaceName,
      placement.space,
    );
  }
  // Create or reuse the editor tab (never taking focus), then make the buffer
  // and the file the same thing before changing it.
  await open({
    server,
    terminal: args.terminal,
    file: args.file,
    cwd: args.cwd,
    reuse: true,
    place: "tab",
    waitMs: 5000,
  }, ctx);
  await openFile({
    server,
    terminal: args.terminal,
    file: args.file,
    cwd: args.cwd,
    force: args.force,
  }, ctx);
  return await edit({
    server,
    terminal: args.terminal,
    path: resolveFilePath(args.file, args.cwd),
    edits: args.edits,
    expectedHash: args.expectedHash,
    save: true,
  }, ctx);
}

/**
 * Load a path into the running server, so the person watching the editor sees
 * the file the agent is about to change. Refuses to throw away unsaved work.
 */
async function openFile(
  args: z.infer<typeof OpenFileArgsSchema>,
  ctx: MethodContext,
): Promise<{ dataHandles: Array<{ name: string }> }> {
  const g = ctx.globalArgs;
  const server = serverOf(g, args);
  await ensureRuntime(ctx, server, args.terminal ?? "");
  const path = resolveFilePath(args.file, args.cwd);
  const before = await vimJson<Record<string, unknown>>(
    ctx,
    server,
    "SwampVimStatus()",
  );
  if (before.modified === true && !args.force) {
    throw new Error(
      `buffer '${
        String(before.file ?? "") || "untitled"
      }' has unsaved changes; ` +
        `save them with the \`write\` method or pass force=true to discard them`,
    );
  }
  const existed = await pathExists(path);
  await remoteExpr(g.vimBin, server, vimEditCommand(path));
  const after = await vimJson<Record<string, unknown>>(
    ctx,
    server,
    "SwampVimStatus()",
  );
  const loaded = String(after.file ?? "");
  const samePath = async (value: string) => {
    try {
      return await realpath(value);
    } catch {
      return value;
    }
  };
  if (loaded && await samePath(loaded) !== await samePath(path)) {
    throw new Error(
      `Vim loaded '${loaded}' instead of '${path}'; the buffer was not switched`,
    );
  }
  const data: z.infer<typeof OpenFileResultSchema> = {
    server,
    file: path,
    existed,
    previous: String(before.file ?? ""),
    capturedAt: now(),
  };
  // A distinct data name: `editFile` writes the open-file and edit-result
  // resources in one run, and swamp refuses two names that collide.
  return {
    dataHandles: [await save(ctx, "open-file", `${server}-open`, data)],
  };
}

/** Whether a path exists, without following a permission error into a throw. */
async function pathExists(path: string): Promise<boolean> {
  try {
    await Deno.stat(path);
    return true;
  } catch {
    return false;
  }
}

async function otelStatusMethod(
  args: z.infer<typeof OtelStatusArgsSchema>,
  ctx: MethodContext,
): Promise<{ dataHandles: Array<{ name: string }> }> {
  const g = ctx.globalArgs;
  const config = otelConfig(g);
  const resolution = await otelStatus(ctx, config);
  let test: Record<string, unknown> | null = null;
  if (args.test && resolution.enabled) {
    const result = await emitSpan(
      ctx,
      config,
      {
        name: "vim.otel-test",
        route: "vim",
        extensionVersion: EXT_VERSION,
        attributes: { "swamp.otel.test": true },
      },
      {
        success: true,
        startTimeMs: Date.now(),
        endTimeMs: Date.now() + 1,
      },
    );
    test = result === null ? { attempted: false } : { ...result };
  }
  const data: z.infer<typeof OtelStatusResourceSchema> = {
    enabled: resolution.enabled,
    endpoint: resolution.endpoint,
    mesh: resolution.mesh,
    source: resolution.source,
    tokenPresent: resolution.tokenPresent,
    reason: resolution.reason,
    serviceName: config.otelServiceName,
    model: config.otelModel,
    test,
    checkedAt: now(),
  };
  return { dataHandles: [await save(ctx, "otel-status", "current", data)] };
}

/** The Vim features this extension needs. */
export interface VimFeatures {
  /** Version from the first line of `vim --version`, e.g. `9.1`. */
  version: string;
  /** `+clientserver`: required by every method. */
  clientserver: boolean;
  /** `+channel`: required by the bundled runtime's JSON replies. */
  channel: boolean;
  /** `+textprop`: required by `annotate`. */
  textprop: boolean;
  /** `+quickfix`: required by `diagnostics`. */
  quickfix: boolean;
}

/**
 * Parse `vim --version` into the features this extension depends on.
 *
 * A disabled feature is printed `-clientserver`, so the flag only counts when
 * a `+` precedes it: a build without it must not read as supported.
 */
export function parseVimVersion(text: string): VimFeatures {
  const first = text.split("\n")[0] ?? "";
  const flag = (name: string) => new RegExp(`(^|\\s)\\+${name}\\b`).test(text);
  return {
    version: first.match(/\d+(?:\.\d+)+/)?.[0] ?? first.trim(),
    clientserver: flag("clientserver"),
    channel: flag("channel"),
    textprop: flag("textprop"),
    quickfix: flag("quickfix"),
  };
}

/** Probe one binary with `--version`, then `--help`, without throwing. */
async function probeBinary(
  bin: string,
): Promise<z.infer<typeof SetupCheckSchema>> {
  const version = await runProcess(bin, ["--version"]);
  if (version.code === 0) return { bin, available: true, problem: "" };
  const help = await runProcess(bin, ["--help"]);
  if (help.code === 0) return { bin, available: true, problem: "" };
  return {
    bin,
    available: false,
    problem: version.stderr.trim() || help.stderr.trim() ||
      `exit ${version.code}`,
  };
}

/**
 * Detect what this host offers, and record the configuration actually in force.
 *
 * It never throws for a missing binary or an unset display: the point is to say
 * what is wrong and what to run, so a person on a fresh host gets a next step
 * instead of a stack trace. The resolved values are written back as `config`,
 * so a later call or report reads them again instead of re-detecting.
 */
async function setup(
  args: z.infer<typeof SetupArgsSchema>,
  ctx: MethodContext,
): Promise<{ dataHandles: Array<{ name: string }> }> {
  const g = ctx.globalArgs;
  const display = (Deno.env.get("DISPLAY") ?? "").trim() ||
    (Deno.env.get("WAYLAND_DISPLAY") ?? "").trim();
  const bin = g.vimBin.trim() || "vim";
  let vim: z.infer<typeof SetupResourceSchema>["vim"] = {
    bin,
    available: false,
    version: "",
    clientserver: false,
    channel: false,
    textprop: false,
    quickfix: false,
    display,
    usable: false,
    problem: args.probe ? "" : "not probed",
  };
  let servers: string[] = [];
  if (args.probe) {
    const version = await runProcess(bin, ["--version"]);
    if (version.code === 0) {
      const features = parseVimVersion(version.stdout);
      const problems: string[] = [];
      if (!features.clientserver) problems.push("no +clientserver");
      if (!features.channel) problems.push("no +channel");
      if (!features.textprop) problems.push("no +textprop (annotate)");
      if (!features.quickfix) problems.push("no +quickfix (diagnostics)");
      if (!display) problems.push("no DISPLAY or WAYLAND_DISPLAY");
      // --serverlist needs clientserver, so only ask a build that has it.
      if (features.clientserver) {
        servers = await listServers(bin).catch(() => []);
      }
      vim = {
        ...vim,
        ...features,
        available: true,
        usable: problems.length === 0,
        problem: problems.join("; "),
      };
    } else {
      vim.problem = version.stderr.trim() || `exit ${version.code}`;
    }
  }
  const [herdrCore, herdrApp] = await Promise.all([
    probeBinary(g.herdrBin),
    probeBinary(g.herdrAppBin),
  ]);
  const resolution = await otelStatus(ctx, otelConfig(g));
  const cwd = args.cwd.trim() || g.defaultCwd.trim() || Deno.cwd();
  const suggestedServer = deriveServerName(g.serverPrefix, cwd);
  const next: string[] = [];
  if (!vim.available) {
    next.push(
      `install Vim 9, or point vimBin at a binary that exists (${vim.problem})`,
    );
  } else if (!vim.usable) {
    next.push(`fix the Vim setup: ${vim.problem}`);
  }
  if (!herdrCore.available) {
    next.push(`install herdr-core or set herdrBin (${herdrCore.problem})`);
  }
  if (!herdrApp.available) {
    next.push(`install herdr-app or set herdrAppBin (${herdrApp.problem})`);
  }
  if (!resolution.enabled) {
    next.push(
      "configure @svendowideit/otel-settings or set otelEndpoint to export " +
        `spans (${resolution.reason})`,
    );
  }
  next.push(
    `set defaultServer=${suggestedServer} once, instead of passing server= ` +
      "on every call",
  );
  next.push("swamp behavior run vim open");

  const setupData: z.infer<typeof SetupResourceSchema> = {
    vim,
    herdrCore,
    herdrApp,
    otel: {
      enabled: resolution.enabled,
      endpoint: resolution.endpoint,
      source: resolution.source,
      reason: resolution.reason,
    },
    servers,
    checkedAt: now(),
  };
  // Read back what the previous run recorded, so a re-run reuses it instead of
  // asking the same questions again.
  const previous = await readPersistedConfig(ctx);
  const effective = { ...g } as Record<string, unknown>;
  const changed = changedSettings(previous?.effective, effective);
  if (previous && changed.length === 0) {
    next.push(`nothing changed since ${previous.persistedAt}`);
  }
  // The bearer token is never persisted: otelTokenRef is the reference, and the
  // rest of the global arguments are what a later call reuses.
  const configData: z.infer<typeof ConfigResourceSchema> = {
    effective,
    suggestedServer: String(previous?.effective?.defaultServer ?? "") ||
      suggestedServer,
    next,
    reusedFrom: previous?.persistedAt ?? "",
    changed,
    persistedAt: now(),
  };
  ctx.logger?.info(
    "vim setup: vim={vim} usable={usable} herdrCore={core} herdrApp={app} " +
      "otel={otel} servers={servers}",
    {
      vim: vim.version || vim.bin,
      usable: vim.usable,
      core: herdrCore.available,
      app: herdrApp.available,
      otel: resolution.enabled,
      servers: servers.length,
    },
  );
  return {
    dataHandles: [
      // Distinct names, and neither may equal a method name: the method-summary
      // data uses the method name, so `data.latest("vim", "setup")` would be
      // ambiguous.
      await save(ctx, "probe", "host", setupData),
      // Written through writeResource directly so the durable config write is
      // visible where the config lifecycle is reviewed.
      await ctx.writeResource("config", safeName("effective"), configData),
    ],
  };
}

/** The newest persisted config record, or null when setup has not run yet. */
async function readPersistedConfig(
  ctx: MethodContext,
): Promise<z.infer<typeof ConfigResourceSchema> | null> {
  let rows: Array<Record<string, unknown>> = [];
  try {
    if (ctx.queryData) {
      rows = await ctx.queryData(
        `modelType == "${EXT_TYPE}" && specName == "config" && version >= 1`,
      ) ?? [];
    }
    const model = ctx.definition?.name ?? "";
    if (rows.length === 0 && ctx.readModelData && model) {
      rows = await ctx.readModelData(model, "config");
    }
  } catch {
    // An unreadable record is not a reason to fail setup.
    return null;
  }
  let newest: z.infer<typeof ConfigResourceSchema> | null = null;
  for (const row of rows) {
    const payload = (row.attributes ?? row.content ?? row) as Record<
      string,
      unknown
    >;
    const parsed = ConfigResourceSchema.safeParse(payload);
    if (!parsed.success) continue;
    if (!newest || parsed.data.persistedAt > newest.persistedAt) {
      newest = parsed.data;
    }
  }
  return newest;
}

/** Global arguments whose value changed since the previous config record. */
function changedSettings(
  previous: Record<string, unknown> | undefined,
  current: Record<string, unknown>,
): string[] {
  if (!previous) return [];
  return Object.keys(current).filter((key) =>
    JSON.stringify(previous[key]) !== JSON.stringify(current[key])
  );
}

/** Write a resource and return its handle. */
async function save(
  ctx: MethodContext,
  spec: string,
  name: string,
  data: unknown,
): Promise<{ name: string }> {
  return await ctx.writeResource(spec, safeName(name), data);
}

// ---------------------------------------------------------------------------
// Model definition
// ---------------------------------------------------------------------------

/** A live Vim server: buffer edits, annotations, diagnostics and commands. */
export const model = {
  // Kept as string literals so the registry catalogue lists this behaviour:
  // the catalogue only reads literals, not EXT_TYPE/EXT_VERSION constants.
  // `vim_test.ts` asserts they match the exported constants.
  type: "@svendowideit/vim-controller",
  version: "2026.12.15.1",
  globalArguments: GlobalArgsSchema,
  upgrades: [
    {
      toVersion: "2026.11.23.2",
      description:
        "Adds the edit-session report, visual select and buffer-vs-file diff, and JSONL activity events for the Herdr panel.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.11.26.1",
      description:
        "`open` now places Vim in one editor tab per Herdr space instead of a background terminal inside the calling pane: it reads HC_TERMINAL_ID to find its space, creates the tab with herdr-app without taking focus, names the server after the space (one editor per space), records machine/space/tab/pane/placed on the server resource, closes a stale editor tab whose Vim died, and falls back to the background terminal when no space or app is available. Adds a `focus` method to show the editor tab when the person asks, and reports placement in `servers` and `status`.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.11.26.2",
      description:
        "Adds `openFile`: load any path into the running server's buffer, creating the file on `write` when it does not exist yet, and refusing to discard unsaved changes unless force=true. This is what lets every create and edit land in the one editor the person is watching.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.11.28.1",
      description:
        'editFile now creates the buffer file\'s parent directory before writing, and throws naming the path when the file is still not on disk. Previously `execute("write")` failed silently on a missing directory and the result still reported saved:true, so a whole buffer could be edited and lost.',
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.02.1",
      description:
        "The editor tab is repaired rather than refused. A tab named `editorTab` whose live terminals are all bare shells (bash, zsh, sh, fish, dash, ksh, tcsh, nu, read from `hc ls --all`) is taken over by the editor; only a tab holding a live program is refused, and that refusal now names the program and its terminal. Previously an idle shell in the tab blocked every write, which pushed callers to write on another machine instead.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.15.1",
      description:
        "Adds `setup`, which detects the Vim build, display, herdr binaries " +
        "and tracing endpoint, writes `probe` and `config`, and names the next " +
        "step instead of throwing. Lowers the retained-output default to " +
        "64 KiB (past it a truncation marker says so) and the span-export " +
        "timeout to 1s, which sits on the critical path of every method. A " +
        "missing `vim`/`herdr-core` binary now reports exit 127 with the " +
        "binary's name rather than a raw spawn error, error messages name the " +
        "methods to call instead of placeholders, and the bundled runtime " +
        "version is asserted against RUNTIME_VERSION. Documentation teaches " +
        "the canonical `swamp behavior run` spelling and documents setup, and " +
        "the extension now ships documented acceptance tests.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
  ],
  reports: ["@svendowideit/edit-session"],

  resources: {
    server: {
      description: "One Vim server created or adopted by this extension.",
      schema: ServerResourceSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
    servers: {
      description: "The Vim servers reachable on this host.",
      schema: ServersResourceSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
    "server-status": {
      description: "File, modified flag, cursor, mode and line count.",
      schema: ServerStatusSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
    buffer: {
      description: "The whole, visible or selected buffer with line numbers.",
      schema: BufferSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
    "diff-result": {
      description: "The current buffer compared with the saved file.",
      schema: DiffResultSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
    "edit-result": {
      description: "One atomic buffer edit, its undo sequence and its diff.",
      schema: EditResultSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
    "open-file": {
      description: "The path loaded into the buffer, and whether it existed.",
      schema: OpenFileResultSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
    annotation: {
      description: "The agent's virtual cursor/annotation in the buffer.",
      schema: AnnotationSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
    diagnostics: {
      description: "Vim's quickfix and location lists.",
      schema: DiagnosticsSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
    "command-result": {
      description: "The output of one Ex command.",
      schema: CommandResultSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
    "expr-result": {
      description: "The value of one Vimscript expression.",
      schema: ExprResultSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
    "keys-result": {
      description: "One literal key sequence sent to Vim.",
      schema: KeysResultSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
    "write-result": {
      description: "The result of writing the buffer.",
      schema: WriteResultSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
    "close-result": {
      description: "The result of closing the Vim server.",
      schema: CloseResultSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
    "focus-result": {
      description:
        "Whether the person was put in front of the server's editor tab.",
      schema: FocusResultSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
    "otel-status": {
      description: "Whether and where this model exports OTLP spans.",
      schema: OtelStatusResourceSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
    probe: {
      description: "What this host can do: Vim build, display, herdr binaries",
      schema: SetupResourceSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
    config: {
      description: "The configuration in force and the next step it implies.",
      schema: ConfigResourceSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
  },

  methods: {
    setup: {
      description:
        "Detect the Vim build, display, herdr binaries and tracing endpoint, " +
        "report what is missing, and record the config in force.",
      arguments: SetupArgsSchema,
      execute: (args: z.infer<typeof SetupArgsSchema>, ctx: MethodContext) =>
        withOtelSpan(
          ctx,
          otelConfig(ctx.globalArgs),
          spanInput("setup", args),
          () => setup(args, ctx),
        ),
    },
    servers: {
      description: "List the Vim servers reachable with --serverlist.",
      arguments: ServerArgsSchema,
      execute: (args: z.infer<typeof ServerArgsSchema>, ctx: MethodContext) =>
        withOtelSpan(
          ctx,
          otelConfig(ctx.globalArgs),
          spanInput("servers", args),
          () => servers(args, ctx),
        ),
    },
    open: {
      description:
        "Start Vim with a stable --servername in a herdr-core terminal, or " +
        "adopt an existing server. The window stays open for a human to watch.",
      arguments: OpenArgsSchema,
      execute: (args: z.infer<typeof OpenArgsSchema>, ctx: MethodContext) =>
        withOtelSpan(
          ctx,
          otelConfig(ctx.globalArgs),
          spanInput("open", args, {
            target: args.server,
            attributes: { "swamp.file": args.file },
          }),
          () => open(args, ctx),
        ),
    },
    status: {
      description:
        "Report the file, modified flag, line count, cursor, mode and filetype.",
      arguments: ServerArgsSchema,
      execute: (args: z.infer<typeof ServerArgsSchema>, ctx: MethodContext) =>
        withOtelSpan(
          ctx,
          otelConfig(ctx.globalArgs),
          spanInput("status", args, { target: args.server }),
          () => status(args, ctx),
        ),
    },
    read: {
      description:
        "Read the whole buffer, the visible window, or the visual selection.",
      arguments: ReadArgsSchema,
      execute: (args: z.infer<typeof ReadArgsSchema>, ctx: MethodContext) =>
        withOtelSpan(
          ctx,
          otelConfig(ctx.globalArgs),
          spanInput("read", args, {
            target: args.server,
            attributes: { "swamp.mode": args.mode },
          }),
          () => read(args, ctx),
        ),
    },
    edit: {
      description:
        "Apply exact-text or line-range edits to the buffer in one atomic " +
        "call, returning an undo sequence and a unified diff.",
      arguments: EditArgsSchema,
      execute: (args: z.infer<typeof EditArgsSchema>, ctx: MethodContext) =>
        withOtelSpan(
          ctx,
          otelConfig(ctx.globalArgs),
          spanInput("edit", args, {
            target: args.server,
            attributes: { "swamp.edit_count": args.edits.length },
          }),
          () => edit(args, ctx),
        ),
    },
    write: {
      description: "Write the buffer; force is a separate, explicit choice.",
      arguments: WriteArgsSchema,
      execute: (args: z.infer<typeof WriteArgsSchema>, ctx: MethodContext) =>
        withOtelSpan(
          ctx,
          otelConfig(ctx.globalArgs),
          spanInput("write", args, { target: args.server }),
          () => write(args, ctx),
        ),
    },
    cursor: {
      description: "Move the cursor to a 1-indexed line and column.",
      arguments: CursorArgsSchema,
      execute: (args: z.infer<typeof CursorArgsSchema>, ctx: MethodContext) =>
        withOtelSpan(
          ctx,
          otelConfig(ctx.globalArgs),
          spanInput("cursor", args, { target: args.server }),
          () => cursor(args, ctx),
        ),
    },
    select: {
      description:
        "Select a visual range (1-indexed) and return the selected lines; the " +
        "human's real cursor is not moved outside the selection.",
      arguments: SelectArgsSchema,
      execute: (args: z.infer<typeof SelectArgsSchema>, ctx: MethodContext) =>
        withOtelSpan(
          ctx,
          otelConfig(ctx.globalArgs),
          spanInput("select", args, { target: args.server }),
          () => select(args, ctx),
        ),
    },
    diff: {
      description:
        "Compare the current buffer with the file on disk and return a unified diff.",
      arguments: DiffArgsSchema,
      execute: (args: z.infer<typeof DiffArgsSchema>, ctx: MethodContext) =>
        withOtelSpan(
          ctx,
          otelConfig(ctx.globalArgs),
          spanInput("diff", args, { target: args.server }),
          () => diff(args, ctx),
        ),
    },
    annotate: {
      description:
        "Draw the agent's virtual cursor/annotation with Vim text properties; " +
        "clear=true removes it. The human keeps the real cursor.",
      arguments: AnnotateArgsSchema,
      execute: (args: z.infer<typeof AnnotateArgsSchema>, ctx: MethodContext) =>
        withOtelSpan(
          ctx,
          otelConfig(ctx.globalArgs),
          spanInput("annotate", args, { target: args.server }),
          () => annotate(args, ctx),
        ),
    },
    command: {
      description:
        "Execute one Ex command. Shell escapes and process-starting commands " +
        "require allowShell=true.",
      arguments: CommandArgsSchema,
      execute: (args: z.infer<typeof CommandArgsSchema>, ctx: MethodContext) =>
        withOtelSpan(
          ctx,
          otelConfig(ctx.globalArgs),
          spanInput("command", args, { target: args.server }),
          () => command(args, ctx),
        ),
    },
    expr: {
      description:
        "Evaluate a Vimscript expression. Expressions that can mutate files or " +
        "start processes require allowUnsafe=true.",
      arguments: ExprArgsSchema,
      execute: (args: z.infer<typeof ExprArgsSchema>, ctx: MethodContext) =>
        withOtelSpan(
          ctx,
          otelConfig(ctx.globalArgs),
          spanInput("expr", args, { target: args.server }),
          () => expr(args, ctx),
        ),
    },
    keys: {
      description:
        "Send a literal key sequence with --remote-send. Prefer the structured " +
        "methods; use this only for a UI action they cannot express.",
      arguments: KeysArgsSchema,
      execute: (args: z.infer<typeof KeysArgsSchema>, ctx: MethodContext) =>
        withOtelSpan(
          ctx,
          otelConfig(ctx.globalArgs),
          spanInput("keys", args, { target: args.server }),
          () => keys(args, ctx),
        ),
    },
    diagnostics: {
      description: "Read Vim's quickfix and location lists.",
      arguments: ServerArgsSchema,
      execute: (args: z.infer<typeof ServerArgsSchema>, ctx: MethodContext) =>
        withOtelSpan(
          ctx,
          otelConfig(ctx.globalArgs),
          spanInput("diagnostics", args, { target: args.server }),
          () => diagnostics(args, ctx),
        ),
    },
    undo: {
      description: "Undo to a sequence recorded by an edit, or one step.",
      arguments: UndoArgsSchema,
      execute: (args: z.infer<typeof UndoArgsSchema>, ctx: MethodContext) =>
        withOtelSpan(
          ctx,
          otelConfig(ctx.globalArgs),
          spanInput("undo", args, { target: args.server }),
          () => undo(args, ctx),
        ),
    },
    editFile: {
      description:
        "Make sure this space's editor is running, load the path into its " +
        "buffer, apply the edits bottom-up and save: the single write path, so " +
        "the buffer the person is watching is the one that wrote the file.",
      arguments: EditFileArgsSchema,
      execute: (args: z.infer<typeof EditFileArgsSchema>, ctx: MethodContext) =>
        withOtelSpan(
          ctx,
          otelConfig(ctx.globalArgs),
          spanInput("editFile", args, {
            target: args.file,
            attributes: { "swamp.edit_count": args.edits.length },
          }),
          () => editFile(args, ctx),
        ),
    },
    openFile: {
      description:
        "Load a path into the running server so the person watching the editor " +
        "sees the file being changed; a path that does not exist opens an empty " +
        "buffer that `write` creates.",
      arguments: OpenFileArgsSchema,
      execute: (args: z.infer<typeof OpenFileArgsSchema>, ctx: MethodContext) =>
        withOtelSpan(
          ctx,
          otelConfig(ctx.globalArgs),
          spanInput("openFile", args, { target: args.file }),
          () => openFile(args, ctx),
        ),
    },
    focus: {
      description:
        "Show a server's editor tab to the person: focus the Herdr terminal " +
        "holding Vim, or select the tab, when they ask for it.",
      arguments: FocusArgsSchema,
      execute: (args: z.infer<typeof FocusArgsSchema>, ctx: MethodContext) =>
        withOtelSpan(
          ctx,
          otelConfig(ctx.globalArgs),
          spanInput("focus", args, { target: args.server }),
          () => focus(args, ctx),
        ),
    },
    close: {
      description:
        "Close the Vim server. force=true sends :qa!; false sends :qa and can " +
        "be refused by a modified buffer.",
      arguments: CloseArgsSchema,
      execute: (args: z.infer<typeof CloseArgsSchema>, ctx: MethodContext) =>
        withOtelSpan(
          ctx,
          otelConfig(ctx.globalArgs),
          spanInput("close", args, { target: args.server }),
          () => close(args, ctx),
        ),
    },
    "otel-status": {
      description:
        "Report whether OTLP tracing is configured, where it points, and why " +
        "it is disabled. test=true posts one test span.",
      arguments: OtelStatusArgsSchema,
      execute: (
        args: z.infer<typeof OtelStatusArgsSchema>,
        ctx: MethodContext,
      ) => otelStatusMethod(args, ctx),
    },
  },
};
