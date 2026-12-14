/**
 * Tests for `@svendowideit/herdr-core`.
 *
 * The CLI interactions are exercised by the extension's own smoke workflow; the
 * tests here cover the pure pieces and the model surface so a broken method
 * name or resource spec is caught without a live terminal.
 *
 * @module
 */
import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  applyLineEdits,
  decidePiResume,
  decideReload,
  decodeBase64,
  EXT_TYPE,
  EXT_VERSION,
  hotReason,
  mergeTerminalRow,
  model,
  parseElapsedSeconds,
  parseProcIo,
  parsePsRows,
  SAMPLE_UNKNOWNS,
  sha256Hex,
  splitTextLines,
} from "./herdr_core.ts";

Deno.test("decodeBase64 decodes the herdr-core exec stdout shape", () => {
  assertEquals(decodeBase64("aGVsbG8K"), "hello\n");
  assertEquals(decodeBase64(""), "");
  assertEquals(decodeBase64("not base64!!"), "");
});

const DAY = 86_400_000;
const daysAgo = (days: number) => Date.now() - days * DAY;

/** A terminal that carries a live pi record, overridable per case. */
function recorded(over: Record<string, unknown> = {}) {
  return {
    agent: "bash",
    liveState: "live",
    herdrReason: "",
    labels: { "pi.session": "abc123", "pi.state": "running" } as Record<
      string,
      string
    >,
    createdAtMs: daysAgo(1),
    ...over,
  };
}

Deno.test("decidePiResume ignores a terminal with no pi record", () => {
  const verdict = decidePiResume(recorded({ labels: {} }), Date.now(), 14);
  assertEquals(verdict.decision, "skip");
  assertEquals(verdict.why, "no pi session recorded");
});

Deno.test("decidePiResume never brings back a session a person quit", () => {
  const verdict = decidePiResume(
    recorded({
      liveState: "finished",
      herdrReason: "exited",
      labels: {
        "pi.session": "abc123",
        "pi.state": "exited",
        "pi.end": "quit",
      },
    }),
    Date.now(),
    14,
  );
  assertEquals(verdict.decision, "skip");
  assertEquals(verdict.why, "left deliberately (quit)");
});

Deno.test("decidePiResume resumes every way the host ends a program", () => {
  for (
    const reason of [
      "host_shutdown",
      "server_stop",
      "holder_lost",
      "signaled",
      "stopped_by_restart",
    ]
  ) {
    const verdict = decidePiResume(
      recorded({ liveState: "finished", herdrReason: reason }),
      Date.now(),
      14,
    );
    assertEquals(verdict.decision, "resume", reason);
    assertEquals(verdict.why, "host ended it (" + reason + ")");
  }
});

Deno.test("decidePiResume leaves a program the person ended alone", () => {
  for (const reason of ["exited", "killed"]) {
    const verdict = decidePiResume(
      recorded({ liveState: "finished", herdrReason: reason }),
      Date.now(),
      14,
    );
    assertEquals(verdict.decision, "skip", reason);
    assertEquals(verdict.why, "you ended it (" + reason + ")");
  }
});

Deno.test("decidePiResume leaves a session that is still running", () => {
  const verdict = decidePiResume(recorded({ agent: "pi" }), Date.now(), 14);
  assertEquals(verdict.decision, "skip");
  assertEquals(verdict.why, "session is still running");
});

Deno.test("decidePiResume resumes a shell where pi used to be", () => {
  // The reboot case: the record says running, the tab still points at the
  // terminal, and a shell sits where pi was.
  const verdict = decidePiResume(recorded(), Date.now(), 14);
  assertEquals(verdict.decision, "resume");
  assertEquals(verdict.why, "program lost when the host restarted");
});

Deno.test("decidePiResume does not resurrect a stale session", () => {
  const verdict = decidePiResume(
    recorded({ createdAtMs: daysAgo(30) }),
    Date.now(),
    14,
  );
  assertEquals(verdict.decision, "skip");
  assertEquals(verdict.why, "stale: 30 days old");
});

Deno.test("decidePiResume keeps a session inside the age window", () => {
  const verdict = decidePiResume(
    recorded({ createdAtMs: daysAgo(13) }),
    Date.now(),
    14,
  );
  assertEquals(verdict.decision, "resume");
});

Deno.test("decideReload reloads a live, waiting pi session", () => {
  const verdict = decideReload(
    { address: "t13", agent: "pi", liveState: "live", status: "idle" },
    { agents: ["pi"], selfAddress: "t3w", skipSelf: true },
  );
  assertEquals(verdict, { reload: true, why: "" });
});

Deno.test("decideReload accepts a session that finished its turn", () => {
  const verdict = decideReload(
    { address: "t1x", agent: "pi", liveState: "live", status: "done" },
    { agents: ["pi"], selfAddress: "", skipSelf: true },
  );
  assertEquals(verdict.reload, true);
});

Deno.test("decideReload never reloads the terminal the caller runs in", () => {
  const verdict = decideReload(
    { address: "t3w", agent: "pi", liveState: "live", status: "working" },
    { agents: ["pi"], selfAddress: "t3w", skipSelf: true },
  );
  assertEquals(verdict, { reload: false, why: "is the caller" });
});

Deno.test("decideReload reloads the caller's own address only when asked", () => {
  const verdict = decideReload(
    { address: "t3w", agent: "pi", liveState: "live", status: "idle" },
    { agents: ["pi"], selfAddress: "t3w", skipSelf: false },
  );
  assertEquals(verdict.reload, true);
});

Deno.test("decideReload leaves a shell alone with no caller to protect", () => {
  const verdict = decideReload(
    { address: "t2f", agent: "bash", liveState: "live", status: "" },
    { agents: ["pi"], selfAddress: "", skipSelf: true },
  );
  assertEquals(verdict, { reload: false, why: "not a pi session" });
});

Deno.test("decideReload leaves a finished terminal alone", () => {
  const verdict = decideReload(
    {
      address: "t1n",
      agent: "pi",
      liveState: "finished",
      status: "idle",
    },
    { agents: ["pi"], selfAddress: "", skipSelf: true },
  );
  assertEquals(verdict, { reload: false, why: "finished" });
});

Deno.test("decideReload never types into a working agent", () => {
  const verdict = decideReload(
    { address: "t22", agent: "pi", liveState: "live", status: "working" },
    { agents: ["pi"], selfAddress: "", skipSelf: true },
  );
  assertEquals(verdict, { reload: false, why: "working" });
});

Deno.test("decideReload reads an unknown status as working", () => {
  for (const status of ["", "starting", "error"]) {
    const verdict = decideReload(
      { address: "t1c", agent: "pi", liveState: "live", status },
      { agents: ["pi"], selfAddress: "", skipSelf: true },
    );
    assertEquals(verdict, { reload: false, why: "working" }, status);
  }
});

Deno.test("decideReload treats a missing liveState as live", () => {
  const verdict = decideReload(
    { address: "t1c", agent: "pi", liveState: "", status: "idle" },
    { agents: ["pi"], selfAddress: "", skipSelf: true },
  );
  assertEquals(verdict.reload, true);
});

Deno.test("decideReload honours a wider agent list", () => {
  const verdict = decideReload(
    { address: "t7", agent: "bash", liveState: "live", status: "idle" },
    { agents: ["pi", "bash"], selfAddress: "", skipSelf: true },
  );
  assertEquals(verdict.reload, true);
});

Deno.test("decideReload matches the caller by exact address only", () => {
  const verdict = decideReload(
    { address: "xeon/t3w", agent: "pi", liveState: "live", status: "idle" },
    { agents: ["pi"], selfAddress: "t3w", skipSelf: true },
  );
  assertEquals(verdict.reload, true);
});

Deno.test("mergeTerminalRow keeps the agent and status hc get lacks", () => {
  const merged = mergeTerminalRow(
    { address: "t3w", agent: "pi", state: "live", status: "idle", turn: 4 },
    {
      address: "t3w",
      state: "live",
      status: null,
      turn: 0,
      pid: 4242,
      labels: { "pi.session": "abc" },
    },
  );
  assertEquals(merged.agent, "pi");
  assertEquals(merged.status, "idle");
  assertEquals(merged.turn, 4);
  assertEquals(merged.pid, 4242);
  assertEquals(merged.labels, { "pi.session": "abc" });
});

Deno.test("mergeTerminalRow keeps the list word over hc get's status object", () => {
  const merged = mergeTerminalRow(
    { address: "t13", agent: "pi", status: "done", turn: 89 },
    {
      address: "t13",
      status: { app: "pi", state: "done" },
      turn: 0,
      pid: 7638,
    },
  );
  assertEquals(merged.status, "done");
  assertEquals(merged.turn, 89);
  assertEquals(merged.pid, 7638);
});

Deno.test("parseElapsedSeconds reads ps etime in every shape", () => {
  assertEquals(parseElapsedSeconds("04"), 4);
  assertEquals(parseElapsedSeconds("03:04"), 184);
  assertEquals(parseElapsedSeconds("02:03:04"), 7384);
  assertEquals(parseElapsedSeconds("1-02:03:04"), 93_784);
  assertEquals(parseElapsedSeconds("not-a-time"), 0);
  assertEquals(parseElapsedSeconds(""), 0);
});

Deno.test("parsePsRows reads avg cpu, memory in bytes and threads", () => {
  const rows = parsePsRows(
    "  1234  7.5 10240 204800 01:02:03 4\n" +
      "  5678  0.0  1024   2048 12:00 1\n" +
      "garbage line\n" +
      "    0  1.0     1      1 00:01 1\n",
  );
  assertEquals(rows.size, 2);
  const first = rows.get(1234)!;
  assertEquals(first.cpuPercent, 7.5);
  assertEquals(first.rssBytes, 10240 * 1024);
  assertEquals(first.vszBytes, 204800 * 1024);
  assertEquals(first.elapsedSeconds, 3723);
  assertEquals(first.threads, 4);
  assertEquals(rows.get(5678)!.elapsedSeconds, 720);
});

Deno.test("parseProcIo reads the two kernel counters per pid", () => {
  const io = parseProcIo(
    "/proc/1234/io rchar: 999\n" +
      "/proc/1234/io read_bytes: 4096\n" +
      "/proc/1234/io write_bytes: 8192\n" +
      "/proc/5678/io read_bytes: 10\n" +
      "/proc/5678/io write_bytes: 20\n",
  );
  assertEquals(io.get(1234), { readBytes: 4096, writeBytes: 8192 });
  assertEquals(io.get(5678), { readBytes: 10, writeBytes: 20 });
  assertEquals(parseProcIo("io: not readable").size, 0);
});

Deno.test("hotReason names every threshold a terminal crosses", () => {
  const limits = {
    cpuPercent: 50,
    rssBytes: 1024 * 1024 * 1024,
    ioBytesPerSecond: 5 * 1024 * 1024,
  };
  assertEquals(
    hotReason(
      { cpuPercent: 10, rssBytes: 1024, ioBytesPerSecond: 1024 },
      limits,
    ),
    "",
  );
  assertEquals(
    hotReason(
      { cpuPercent: 87, rssBytes: null, ioBytesPerSecond: null },
      limits,
    ),
    "cpu 87%",
  );
  assertEquals(
    hotReason(
      {
        cpuPercent: 51,
        rssBytes: 2 * limits.rssBytes,
        ioBytesPerSecond: 6 * 1024 * 1024,
      },
      limits,
    ),
    "cpu 51%, memory 2.0 GiB, io 6.0 MiB/s",
  );
  assertEquals(
    hotReason(
      { cpuPercent: null, rssBytes: null, ioBytesPerSecond: null },
      limits,
    ),
    "",
  );
});

Deno.test("the sample unknown list says what cannot be measured", () => {
  const joined = SAMPLE_UNKNOWNS.join(" ");
  for (const word of ["proc", "finished terminal", "average since"]) {
    assert(joined.includes(word), `missing ${word}`);
  }
});

Deno.test("model exposes the herdr-core type and a stable version", () => {
  assertEquals(model.type, EXT_TYPE);
  assertEquals(model.version, EXT_VERSION);
  assertEquals(model.type, "@svendowideit/herdr-core");
  assert(/^\d{4}\.\d{2}\.\d{2}\.\d+$/.test(model.version));
});

Deno.test("splitTextLines preserves the trailing-newline fact", () => {
  assertEquals(splitTextLines("a\nb\n"), {
    lines: ["a", "b"],
    trailingNewline: true,
  });
  assertEquals(splitTextLines("a\nb"), {
    lines: ["a", "b"],
    trailingNewline: false,
  });
  assertEquals(splitTextLines(""), {
    lines: [""],
    trailingNewline: false,
  });
});

Deno.test("applyLineEdits replaces a range and can check expected lines", () => {
  assertEquals(
    applyLineEdits(["a", "b", "c", "d"], [{
      startLine: 2,
      endLine: 3,
      lines: ["B", "C"],
      expectedLines: ["b", "c"],
    }]),
    ["a", "B", "C", "d"],
  );
  assertEquals(
    applyLineEdits(["a", "b"], [{ startLine: 3, endLine: 2, lines: ["c"] }]),
    ["a", "b", "c"],
  );
});

Deno.test("applyLineEdits refuses stale or out-of-range ranges", () => {
  let message = "";
  try {
    applyLineEdits(["a", "b"], [{
      startLine: 1,
      expectedLines: ["a", "changed"],
      lines: ["x"],
    }]);
  } catch (error) {
    message = error instanceof Error ? error.message : String(error);
  }
  assert(message.includes("no longer"));
  message = "";
  try {
    applyLineEdits(["a"], [{ startLine: 3, lines: ["x"] }]);
  } catch (error) {
    message = error instanceof Error ? error.message : String(error);
  }
  assert(message.includes("starts past"));
});

Deno.test("sha256Hex is the standard SHA-256 of the text", async () => {
  assertEquals(
    await sha256Hex("hello"),
    "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
  );
});

Deno.test("model has the phase-one methods", () => {
  const methods = Object.keys(model.methods).sort();
  for (
    const expected of [
      "exec",
      "file-edit",
      "file-edit-lines",
      "file-read",
      "file-write",
      "interrupt",
      "keys",
      "kill",
      "machine-add",
      "machine-remove",
      "machines",
      "otel-status",
      "put",
      "read",
      "reload-sessions",
      "rm",
      "run",
      "sample",
      "search",
      "send",
      "status",
      "terminals",
      "wait",
    ]
  ) {
    assert(methods.includes(expected), `missing method ${expected}`);
  }
});

Deno.test("model declares the data the methods write", () => {
  const resources = Object.keys(model.resources).sort();
  for (
    const expected of [
      "exec-result",
      "fleet",
      "machines",
      "otel-status",
      "read-result",
      "reload-session",
      "reload-sessions",
      "run-result",
      "samples",
      "search-result",
      "status",
      "terminal",
      "terminal-sample",
    ]
  ) {
    assert(resources.includes(expected), `missing resource ${expected}`);
  }
});

Deno.test("every method has a description and an execute function", () => {
  for (const [name, method] of Object.entries(model.methods)) {
    assert(
      typeof method.description === "string" && method.description.length > 20,
      `${name} has no meaningful description`,
    );
    assertEquals(typeof method.execute, "function");
  }
});
