/**
 * `@svendowideit/pi-fleet` report: render the fleet a snapshot wrote.
 *
 * One table, one row per terminal: where it sits, what is running it, how it
 * ended, which swamp-ide it loaded, and what it costs in turns, tokens, cpu,
 * memory and io. A renderer, not a second implementation: it formats the
 * resources the method already wrote and prints the unknown list verbatim, so
 * a missing number is never mistaken for a zero.
 *
 * @module
 */

import { REPORT_NAME } from "./pi_fleet.ts";

type DataHandle = {
  name: string;
  specName: string;
  kind: string;
  version?: number;
};

export type MethodReportContext = {
  scope: "method";
  modelType: string;
  modelId: string;
  methodName: string;
  executionStatus: "succeeded" | "failed";
  errorMessage?: string;
  dataHandles: DataHandle[];
  dataRepository: {
    getContent: (
      type: string,
      modelId: string,
      dataName: string,
      version?: number,
    ) => Promise<Uint8Array | null>;
  };
  logger: { info: (msg: string, props?: Record<string, unknown>) => void };
};

type Json = Record<string, unknown>;

/** Escape a value for a markdown table cell. */
function cell(value: unknown): string {
  return String(value ?? "")
    .replaceAll("|", "\\|")
    .replace(/\r?\n/g, " ")
    .trim();
}

/** Render a table with a header and rows. */
function table(headers: string[], rows: unknown[][]): string {
  const head = `| ${headers.map(cell).join(" | ")} |`;
  const rule = `| ${headers.map(() => "---").join(" | ")} |`;
  const body = rows.map((row) => `| ${row.map(cell).join(" | ")} |`);
  return [head, rule, ...body].join("\n");
}

/** Dollars to four places, or "—" when nothing measured it. */
function money(value: unknown): string {
  return typeof value === "number" && isFinite(value) && value > 0
    ? `$${value.toFixed(4)}`
    : "—";
}

/** A count with thousands separators, or "—" when it is not measured. */
function count(value: unknown): string {
  return typeof value === "number" && isFinite(value) && value > 0
    ? String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ",")
    : "—";
}

/** A byte size a person can read at a glance. */
function bytes(value: unknown): string {
  if (typeof value !== "number" || !isFinite(value) || value <= 0) return "—";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let size = value;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit++;
  }
  return `${size.toFixed(size >= 10 || unit === 0 ? 0 : 1)}${units[unit]}`;
}

/** Read every data handle, grouping parsed payloads by spec name. */
export async function readHandles(
  context: MethodReportContext,
): Promise<Map<string, Json[]>> {
  const by = new Map<string, Json[]>();
  for (const handle of context.dataHandles) {
    const raw = await context.dataRepository.getContent(
      context.modelType,
      context.modelId,
      handle.name,
      handle.version,
    );
    if (!raw) continue;
    let parsed: Json;
    try {
      parsed = JSON.parse(new TextDecoder().decode(raw)) as Json;
    } catch {
      continue;
    }
    const list = by.get(handle.specName) ?? [];
    list.push(parsed);
    by.set(handle.specName, list);
  }
  return by;
}

/** Render the fleet. Pure, so it is unit-tested. */
export function formatPiFleet(
  method: string,
  by: Map<string, Json[]>,
  error?: string,
): { markdown: string; json: Record<string, unknown> } {
  const lines: string[] = [`# Fleet — ${method}`, ""];
  if (error) lines.push(`**Failed:** ${error}`, "");
  const fleet = by.get("fleet")?.[0];
  if (!fleet) {
    lines.push(
      "_No fleet data was produced. Run `snapshot` after `herdr-core terminals`, `sample` and `pi-sessions`, and the addin's `usage`, have written their records._",
      "",
    );
    return {
      markdown: lines.join("\n").trimEnd() + "\n",
      json: { method, error: error ?? null },
    };
  }
  const rows = Array.isArray(fleet.rows) ? fleet.rows as Json[] : [];
  lines.push(
    "## Terminals",
    "",
    "One row per terminal, in every tab of every space on every machine. " +
      "`cpu` is the average since the process started and `io` its total bytes " +
      "over that time, read from the kernel by herdr-core; `hot` names the " +
      "threshold a terminal crossed. `—` was never measured, not zero.",
    "",
    table(
      [
        "terminal",
        "machine",
        "space / tab",
        "agent",
        "state",
        "fate",
        "reason",
        "swamp-ide",
        "match",
        "turns",
        "tokens",
        "cost",
        "cpu",
        "rss",
        "io/s",
        "hot",
      ],
      rows.map((row) => [
        row.terminal,
        row.machine || "local",
        [row.space, row.tab].filter(Boolean).join(" / ") || "—",
        row.agent || "—",
        row.state || "—",
        row.fate,
        row.reason || "—",
        row.piVersion || "—",
        row.versionMatch,
        count(row.turns),
        count(row.totalTokens),
        money(row.costUsd),
        typeof row.cpuPercent === "number"
          ? `${(row.cpuPercent as number).toFixed(1)}%`
          : "—",
        bytes(row.rssBytes),
        bytes(row.ioBytesPerSecond),
        row.hot || "—",
      ]),
    ),
    "",
  );

  lines.push(
    "## Fleet",
    "",
    table(
      ["what", "terminals"],
      [
        ["running", fleet.running],
        ["died unexpectedly", fleet.diedUnexpectedly],
        ["ended by a person", fleet.endedByPerson],
        ["finished, no reason", fleet.finishedOther],
        ["pi sessions", fleet.piSessions],
        ["  with a pi.session label", fleet.piRecorded],
        [
          "  without a label (addin not enabled)",
          Number(fleet.piSessions ?? 0) - Number(fleet.piRecorded ?? 0),
        ],
        ["shells", fleet.shells],
        ["unusually hot", fleet.hotCount],
      ],
    ),
    "",
    table(
      ["machine", "terminals"],
      Object.entries((fleet.byMachine ?? {}) as Record<string, unknown>).map((
        [machine, n],
      ) => [machine, n]),
    ),
    "",
  );

  lines.push(
    "## Swamp-ide version",
    "",
    table(
      ["installed", "current", "stale", "unknown"],
      [[
        fleet.installedVersion || "not recorded",
        fleet.versionCurrent,
        fleet.versionStale,
        fleet.versionUnknown,
      ]],
    ),
    "",
    "`current` is a session that labelled the addin version installed now; " +
      "`unknown` is a terminal with no `pi.version` label at all.",
    "",
  );

  lines.push(
    "## Tokens and cost",
    "",
    table(
      ["turns", "tokens", "cost"],
      [[count(fleet.turns), count(fleet.totalTokens), money(fleet.costUsd)]],
    ),
    "",
    "Turns and tokens are the addin's own count of assistant turns; a person's " +
      "messages are not in it.",
    "",
  );

  const unknown = Array.isArray(fleet.unknown)
    ? fleet.unknown as unknown[]
    : [];
  if (unknown.length > 0) {
    lines.push("## Unknown", "");
    for (const line of unknown) lines.push(`- ${String(line)}`);
    lines.push("");
  }

  const json: Record<string, unknown> = { method, error: error ?? null };
  for (const [spec, payload] of by) json[spec] = payload;
  return { markdown: lines.join("\n").trimEnd() + "\n", json };
}

/** Report definition: the whole fleet after a snapshot. */
export const report = {
  name: REPORT_NAME,
  description:
    "Render every terminal in the fleet: where it sits, what is running, how it ended, its swamp-ide version match, turns/tokens/cost, cpu/memory/io and whether it is unusually hot, with what stays unknown named",
  scope: "method",
  labels: ["pi", "fleet", "terminals", "sessions", "summary"],
  execute: async (
    context: MethodReportContext,
  ): Promise<{ markdown: string; json: Record<string, unknown> }> => {
    if (context.executionStatus === "failed") {
      return formatPiFleet(
        context.methodName,
        new Map(),
        context.errorMessage ?? "the method failed",
      );
    }
    const by = await readHandles(context);
    return formatPiFleet(context.methodName, by);
  },
};
