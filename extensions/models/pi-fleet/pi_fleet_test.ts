/**
 * Tests for `@svendowideit/pi-fleet`.
 *
 * The join is pure, so every fate, version verdict, sample join and stat is
 * tested without a herdr-core server, a pi session or a process table.
 *
 * @module
 */
import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  buildFleet,
  classifyFate,
  dedupeBy,
  EXT_TYPE,
  EXT_VERSION,
  HOST_ENDED,
  model,
  newestRecord,
  PERSON_ENDED,
  REPORT_NAME,
  rowsOf,
  UNKNOWNS,
} from "./pi_fleet.ts";

/** A terminal exactly as herdr-core's `fleet` record holds it. */
function terminal(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    address: "t13",
    machine: "",
    agent: "pi",
    state: "live",
    status: "idle",
    where: "swamp-project / Pi",
    pid: 4242,
    turn: 12,
    ...over,
  };
}

Deno.test("a live terminal is running whether it holds pi or a shell", () => {
  assertEquals(classifyFate({ state: "live", agent: "pi" }), "running");
  assertEquals(classifyFate({ state: "live", agent: "bash" }), "running");
});

Deno.test("every way the host ends a terminal is unexpected", () => {
  for (const reason of HOST_ENDED) {
    assertEquals(
      classifyFate({ state: "finished", reason }),
      "died unexpectedly",
      reason,
    );
  }
});

Deno.test("a terminal the person ended is not unexpected", () => {
  for (const reason of PERSON_ENDED) {
    assertEquals(
      classifyFate({ state: "finished", reason }),
      "ended by a person",
      reason,
    );
  }
  assertEquals(
    classifyFate({ state: "finished", piState: "exited" }),
    "ended by a person",
  );
});

Deno.test("a finished terminal with no reason is only finished", () => {
  assertEquals(classifyFate({ state: "finished" }), "finished");
});

Deno.test("buildFleet covers every terminal, not only pi sessions", () => {
  const { rows, fleet } = buildFleet(
    {
      terminals: [
        terminal(),
        terminal({
          address: "t7",
          agent: "bash",
          status: "",
          where: "obsidian kanban / 1",
          pid: 7630,
          turn: 88,
        }),
        terminal({
          address: "xeon/t4",
          machine: "xeon",
          agent: "bash",
          state: "finished",
          reason: "holder_lost",
          where: "~ / 1",
          pid: 3792242,
        }),
      ],
      sessions: [{
        terminal: "t13",
        sessionId: "abc",
        piState: "running",
        piVersion: "2026.11.29.3",
        turn: 12,
      }],
      samples: [
        {
          terminal: "t13",
          cpuPercent: 7.5,
          rssBytes: 13_164_544,
          ioBytesPerSecond: 84.8,
          hot: "",
        },
        {
          terminal: "t7",
          cpuPercent: 0,
          rssBytes: 4_431_872,
          ioBytesPerSecond: 3,
          hot: "",
        },
        {
          terminal: "xeon/t4",
          cpuPercent: 91,
          rssBytes: 2_147_483_648,
          ioBytesPerSecond: 9_437_184,
          hot: "cpu 91%, memory 2.0 GiB, io 9.0 MiB/s",
        },
      ],
      usage: {
        addinVersion: "2026.11.29.3",
        sessions: [{
          session: "abc",
          turns: 9,
          totalTokens: 1000,
          costUsd: 0.25,
        }],
      },
    },
    "2026-11-29T05:00:00.000Z",
  );
  assertEquals(rows.length, 3);
  assertEquals(fleet.count, 3);
  assertEquals(fleet.running, 2);
  assertEquals(fleet.diedUnexpectedly, 1);
  assertEquals(fleet.piSessions, 1);
  assertEquals(fleet.piRecorded, 1);
  assertEquals(fleet.shells, 2);
  assertEquals(fleet.hotCount, 1);
  assertEquals(fleet.versionCurrent, 1);
  assertEquals(fleet.versionUnknown, 2);
  assertEquals(fleet.turns, 109);
  assertEquals(fleet.totalTokens, 1000);
  assertEquals(fleet.costUsd, 0.25);
  assertEquals(fleet.byMachine, { local: 2, xeon: 1 });
  // Space and tab come out of herdr-app's `where`, not a guess.
  assertEquals(rows[0].space, "swamp-project");
  assertEquals(rows[0].tab, "Pi");
  assertEquals(rows[0].cpuPercent, 7.5);
  assertEquals(rows[0].ioBytesPerSecond, 84.8);
  assertEquals(rows[0].turns, 9);
  assertEquals(rows[2].hot, "cpu 91%, memory 2.0 GiB, io 9.0 MiB/s");
  assert(Array.isArray(fleet.unknown) && fleet.unknown.length > 0);
});

Deno.test("an unsampled terminal keeps null numbers, never zero", () => {
  const { rows } = buildFleet(
    {
      terminals: [
        terminal({ address: "t3v", state: "finished", pid: 1876488 }),
      ],
      sessions: [],
      samples: [{
        terminal: "t3v",
        pid: 1876488,
        why: "ps did not report this pid",
      }],
      usage: null,
    },
    "now",
  );
  assertEquals(rows[0].cpuPercent, null);
  assertEquals(rows[0].rssBytes, null);
  assertEquals(rows[0].ioBytesPerSecond, null);
  assertEquals(rows[0].fate, "finished");
  assertEquals(rows[0].versionMatch, "unknown");
});

Deno.test("buildFleet prefers the addin's turn count and falls back to herdr-core's", () => {
  const withUsage = buildFleet(
    {
      terminals: [terminal({ turn: 12 })],
      sessions: [{ terminal: "t13", sessionId: "abc" }],
      samples: [],
      usage: { sessions: [{ session: "abc", turns: 40 }] },
    },
    "now",
  );
  assertEquals(withUsage.rows[0].turns, 40);
  const withoutUsage = buildFleet(
    {
      terminals: [terminal({ turn: 12 })],
      sessions: [{ terminal: "t13", sessionId: "abc" }],
      samples: [],
      usage: null,
    },
    "now",
  );
  assertEquals(withoutUsage.rows[0].turns, 12);
});

Deno.test("dedupeBy merges instances that saw the same terminal", () => {
  const rows = dedupeBy([
    { address: "t13", agent: "pi", pid: null, where: "" },
    { address: "t13", agent: "", pid: 7638, where: "swamp-project / Pi" },
    { address: "t13", agent: "pi", pid: 7638, where: "swamp-project / Pi" },
    { address: "", agent: "bash" },
  ], "address");
  assertEquals(rows.length, 1);
  assertEquals(rows[0].address, "t13");
  assertEquals(rows[0].agent, "pi");
  assertEquals(rows[0].pid, 7638);
  assertEquals(rows[0].where, "swamp-project / Pi");
});

Deno.test("newestRecord picks the newest captured record by attributes", () => {
  const records = [
    {
      name: "current",
      attributes: { capturedAt: "2026-01-01T00:00:00Z", n: 1 },
    },
    {
      name: "current",
      attributes: { capturedAt: "2026-02-01T00:00:00Z", n: 2 },
    },
  ];
  assertEquals(newestRecord(records), {
    capturedAt: "2026-02-01T00:00:00Z",
    n: 2,
  });
  assertEquals(newestRecord([]), null);
});

Deno.test("rowsOf reads a list out of a record and never throws", () => {
  assertEquals(rowsOf({ rows: [{ a: 1 }, { a: 2 }] }, "rows"), [{ a: 1 }, {
    a: 2,
  }]);
  assertEquals(rowsOf({ rows: "nope" }, "rows"), []);
  assertEquals(rowsOf(null, "rows"), []);
});

Deno.test("the unknown list names %context, cpu/memory/io and the rest", () => {
  const joined = UNKNOWNS.join(" ");
  for (const word of ["%context", "cpu, memory and io", "finished terminal"]) {
    assert(joined.includes(word), `missing ${word}`);
  }
});

Deno.test("model surface", () => {
  assertEquals(model.type, EXT_TYPE);
  assertEquals(model.version, EXT_VERSION);
  assertEquals(model.reports, [REPORT_NAME]);
  assertEquals(Object.keys(model.methods), ["snapshot"]);
  assertEquals(Object.keys(model.resources).sort(), ["fleet", "session"]);
  assert(/^\d{4}\.\d{2}\.\d{2}\.\d+$/.test(model.version));
  assert(model.upgrades[model.upgrades.length - 1].toVersion === model.version);
});
