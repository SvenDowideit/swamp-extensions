/**
 * Tests for the fleet report.
 *
 * @module
 */
import { assertEquals, assertStringIncludes } from "jsr:@std/assert@1";
import { formatPiFleet, report } from "./pi_fleet_report.ts";
import { REPORT_NAME } from "./pi_fleet.ts";

const fleet = {
  count: 3,
  running: 2,
  diedUnexpectedly: 1,
  endedByPerson: 0,
  finishedOther: 0,
  piSessions: 1,
  piRecorded: 1,
  shells: 2,
  hotCount: 1,
  versionCurrent: 1,
  versionStale: 0,
  versionUnknown: 2,
  turns: 9,
  totalTokens: 1000,
  costUsd: 0.25,
  installedVersion: "2026.11.29.3",
  byMachine: { local: 2, xeon: 1 },
  rows: [
    {
      terminal: "t13",
      machine: "",
      space: "swamp-project",
      tab: "Pi",
      agent: "pi",
      state: "live",
      status: "idle",
      fate: "running",
      reason: "",
      session: "abc",
      piVersion: "2026.11.29.3",
      versionMatch: "current",
      turns: 9,
      totalTokens: 1000,
      costUsd: 0.25,
      pid: 4242,
      cpuPercent: 7.5,
      rssBytes: 13_164_544,
      ioBytesPerSecond: 84.8,
      hot: "",
    },
    {
      terminal: "t7",
      machine: "",
      space: "obsidian kanban",
      tab: "1",
      agent: "bash",
      state: "live",
      status: "",
      fate: "running",
      reason: "",
      session: "",
      piVersion: "",
      versionMatch: "unknown",
      turns: 0,
      totalTokens: 0,
      costUsd: 0,
      pid: 7630,
      cpuPercent: null,
      rssBytes: 4_431_872,
      ioBytesPerSecond: null,
      hot: "",
    },
    {
      terminal: "xeon/t4",
      machine: "xeon",
      space: "~",
      tab: "1",
      agent: "bash",
      state: "finished",
      status: "",
      fate: "died unexpectedly",
      reason: "holder_lost",
      session: "",
      piVersion: "",
      versionMatch: "unknown",
      turns: 0,
      totalTokens: 0,
      costUsd: 0,
      pid: 3792242,
      cpuPercent: 91,
      rssBytes: 2_147_483_648,
      ioBytesPerSecond: 9_437_184,
      hot: "cpu 91%, memory 2.0 GiB, io 9.0 MiB/s",
    },
  ],
  unknown: [
    "%context: pi does not expose it",
    "cpu, memory and io on a machine without /proc (macOS)",
  ],
  capturedAt: "2026-11-29T05:00:00.000Z",
};

Deno.test("the report is one table over every terminal", () => {
  const out = formatPiFleet(
    "snapshot",
    new Map([["fleet", [fleet]]]) as Map<
      string,
      Array<Record<string, unknown>>
    >,
  );
  for (
    const expected of [
      "# Fleet — snapshot",
      "## Terminals",
      "One row per terminal, in every tab of every space",
      "| terminal | machine | space / tab | agent | state | fate | reason | swamp-ide | match | turns | tokens | cost | cpu | rss | io/s | hot |",
      "| t13 | local | swamp-project / Pi | pi | live | running | — | 2026.11.29.3 | current | 9 | 1,000 | $0.2500 | 7.5% | 13MiB | 85B | — |",
      "| t7 | local | obsidian kanban / 1 | bash | live | running | — | — | unknown | — | — | — | — | 4.2MiB | — | — |",
      "| xeon/t4 | xeon | ~ / 1 | bash | finished | died unexpectedly | holder_lost | — | unknown | — | — | — | 91.0% | 2.0GiB | 9.0MiB | cpu 91%, memory 2.0 GiB, io 9.0 MiB/s |",
      "## Fleet",
      "died unexpectedly",
      "pi sessions",
      "with a pi.session label",
      "without a label (addin not enabled)",
      "unusually hot",
      "## Swamp-ide version",
      "2026.11.29.3",
      "## Tokens and cost",
      "1,000",
      "$0.2500",
      "## Unknown",
      "%context",
      "cpu, memory and io",
    ]
  ) {
    assertStringIncludes(out.markdown, expected);
  }
  assertEquals(out.json.method, "snapshot");
});

Deno.test("the report says plainly when there is no fleet data", () => {
  const out = formatPiFleet("snapshot", new Map());
  assertStringIncludes(out.markdown, "No fleet data");
});

Deno.test("the report renders a failure", () => {
  const out = formatPiFleet("snapshot", new Map(), "boom");
  assertStringIncludes(out.markdown, "**Failed:** boom");
});

Deno.test("report metadata", () => {
  assertEquals(report.name, REPORT_NAME);
  assertEquals(report.scope, "method");
});
