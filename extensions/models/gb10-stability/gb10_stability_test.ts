/**
 * Method-level tests: every documented method is executed against a fabricated
 * host, so the behaviour a user runs is the behaviour under test - not just the
 * pure helpers underneath it.
 *
 * @module
 */
import { assertEquals } from "jsr:@std/assert@1";
import { createModelTestContext } from "jsr:@swamp-club/swamp-testing@^0.3.0";
import {
  buildConfig,
  type Gb10Deps,
  model,
  parseDurationSec,
  provedSudoRoute,
  setGb10Deps,
} from "./gb10_stability.ts";

const GLOBALS = {
  name: "gb10",
  lookbackHours: 48,
  clockCapMhz: 0,
  clockCapUnit: "gb10-clock-cap",
  psiUnit: "gb10-psi-watchdog",
  psiThresholdPercent: 10,
  psiSustainSec: 300,
  alertModel: "",
  issueRepo: "NVIDIA/open-gpu-kernel-modules",
  issueNumbers: [1358, 1561],
  sudoModel: "sudo-default",
  dryRun: false,
};

/** A host whose previous boot ended in a silent wedge. */
function wedgeHost(): Gb10Deps {
  const files: Record<string, string> = {
    "/proc/pressure/memory":
      "some avg10=0.00 avg60=0.00 avg300=0.00 total=1\n" +
      "full avg10=0.00 avg60=0.00 avg300=0.00 total=1\n",
    "/sys/kernel/mm/transparent_hugepage/enabled": "always [madvise] never\n",
    "/proc/sys/kernel/panic": "0\n",
    "/proc/sys/kernel/hung_task_panic": "0\n",
    "/proc/buddyinfo":
      "Node 0, zone Normal 100 200 300 400 500 60 7 8 9 10 11\n",
  };
  return {
    run: (bin, args) => {
      if (bin === "journalctl" && args.includes("-1")) {
        return Promise.resolve({
          code: 0,
          stdout: "NVRM: Check failed: Out of memory [NV_ERR_NO_MEMORY] 0x51\n",
        });
      }
      if (bin === "journalctl") {
        return Promise.resolve({ code: 0, stdout: "" });
      }
      if (bin === "nvidia-smi") {
        return Promise.resolve({ code: 0, stdout: "3003\n" });
      }
      if (bin === "systemctl") {
        return Promise.resolve({ code: 0, stdout: "1min\n" });
      }
      return Promise.resolve({ code: -1, stdout: "" });
    },
    readFile: (path) => Promise.resolve(files[path] ?? ""),
  };
}

/** Call a method the way the harness expects, without the cast at each site. */
async function run(
  methodName: string,
  ctx: { context: unknown },
): Promise<void> {
  const method = (model.methods as Record<string, unknown>)[methodName] as
    | { execute: (a: Record<string, unknown>, c: unknown) => Promise<unknown> }
    | undefined;
  if (!method) throw new Error("no such method: " + methodName);
  await method.execute({}, ctx.context);
}

Deno.test("diagnose names the silent wedge and the gaps it found", async () => {
  setGb10Deps(wedgeHost());
  try {
    const ctx = createModelTestContext({
      globalArgs: GLOBALS,
      methodName: "diagnose",
    });
    await run("diagnose", ctx);
    const written = ctx.getWrittenResources();
    assertEquals(written.length, 1);
    assertEquals(written[0].specName, "diagnosis");
    const d = written[0].data as Record<string, unknown>;
    assertEquals(d.signature, "silent-wedge");
    assertEquals(d.nvrmOutOfMemory, 1);
    assertEquals(d.journalStops, true);
    assertEquals(d.smClockMax, 3003);
    assertEquals(d.suggestedCapMhz, 2100);
    assertEquals(d.highGaps, 2);
  } finally {
    setGb10Deps(null);
  }
});

Deno.test("status reports baseline when there is no previous diagnosis", async () => {
  setGb10Deps(wedgeHost());
  try {
    const ctx = createModelTestContext({
      globalArgs: GLOBALS,
      methodName: "status",
    });
    await run("status", ctx);
    const d = ctx.getWrittenResources()[0].data as Record<string, unknown>;
    assertEquals(d.verdict, "baseline");
    assertEquals(d.signature, "silent-wedge");
  } finally {
    setGb10Deps(null);
  }
});

Deno.test("mitigate stages the units and records the commands", async () => {
  setGb10Deps(wedgeHost());
  try {
    const ctx = createModelTestContext({
      globalArgs: GLOBALS,
      methodName: "mitigate",
    });
    await run("mitigate", ctx);
    const d = ctx.getWrittenResources()[0].data as Record<string, unknown>;
    assertEquals(d.dryRun, false);
    const applied = d.applied as string[];
    assertEquals(applied[0], "staged /tmp/gb10-stability-staging");
    const commands = d.commands as string[];
    assertEquals(commands.includes("nvidia-smi -lgc 0,2100"), true);
  } finally {
    setGb10Deps(null);
  }
});

/** The wedge host, plus a GitHub API that answers. */
function issueHost(): Gb10Deps {
  const base = wedgeHost();
  return {
    run: (bin, args) => {
      if (bin === "gh") {
        return Promise.resolve({
          code: 0,
          stdout: JSON.stringify({
            number: 1358,
            state: "open",
            comments: 4,
            updated_at: "2026-12-14T00:00:00Z",
            title: "GB10 wedge",
          }),
        });
      }
      return base.run(bin, args);
    },
    readFile: base.readFile,
  };
}

Deno.test("rollback stages the teardown script", async () => {
  setGb10Deps(wedgeHost());
  try {
    const ctx = createModelTestContext({
      globalArgs: GLOBALS,
      methodName: "rollback",
    });
    await run("rollback", ctx);
    const d = ctx.getWrittenResources()[0].data as Record<string, unknown>;
    const commands = d.commands as string[];
    assertEquals(commands[0], "sh /tmp/gb10-stability-staging/uninstall.sh");
  } finally {
    setGb10Deps(null);
  }
});

Deno.test("watch reads the upstream issues and reports baseline", async () => {
  setGb10Deps(issueHost());
  try {
    const ctx = createModelTestContext({
      globalArgs: GLOBALS,
      methodName: "watch",
    });
    await run("watch", ctx);
    const d = ctx.getWrittenResources()[0].data as Record<string, unknown>;
    assertEquals(d.repo, "NVIDIA/open-gpu-kernel-modules");
    assertEquals(d.verdict, "baseline");
    const issues = d.issues as Array<Record<string, unknown>>;
    assertEquals(issues.length, 2);
    assertEquals(issues[0].state, "open");
  } finally {
    setGb10Deps(null);
  }
});

Deno.test("setup persists the configuration and reports no proved route", async () => {
  const ctx = createModelTestContext({
    globalArgs: GLOBALS,
    methodName: "setup",
  });
  await run("setup", ctx);
  const written = ctx.getWrittenResources();
  assertEquals(written[0].specName, "config");
  const c = written[0].data as Record<string, unknown>;
  assertEquals(c.clockCapMhz, 0);
  assertEquals(c.psiSustainSec, 300);
  assertEquals(c.sudoRoute, "");
  assertEquals(c.sudoRouteProven, false);
  assertEquals(c.reusedConfigAt, "");
});

Deno.test("setup reuses stored config and the sudo route already proved", async () => {
  const ctx = createModelTestContext({
    globalArgs: GLOBALS,
    methodName: "setup",
  });
  const inner = ctx.context as unknown as Record<string, unknown>;
  inner.readResource = () =>
    Promise.resolve({ configuredAt: "2026-12-01T00:00:00Z" });
  inner.readModelData = () =>
    Promise.resolve([
      { attributes: { winner: { id: "sudo-nopasswd" } } },
    ]);
  await run("setup", ctx);
  const c = ctx.getWrittenResources()[0].data as Record<string, unknown>;
  assertEquals(c.sudoRoute, "sudo-nopasswd");
  assertEquals(c.sudoRouteProven, true);
  assertEquals(c.reusedConfigAt, "2026-12-01T00:00:00Z");
});

Deno.test("draftIssueUpdate composes a comment from the stored diagnosis", async () => {
  const ctx = createModelTestContext({
    globalArgs: GLOBALS,
    methodName: "draftIssueUpdate",
  });
  const inner = ctx.context as unknown as Record<string, unknown>;
  inner.readResource = () =>
    Promise.resolve({
      signature: "silent-wedge",
      nvrmOutOfMemory: 3,
      oomKills: 0,
      journalStops: true,
      pressureFullAvg10: 0,
      smClockMax: 3003,
      clockCapMhz: null,
      gaps: [{ id: "clock-cap", severity: "high", detail: "no cap" }],
      checkedAt: "2026-12-14T00:00:00Z",
    });
  await run("draftIssueUpdate", ctx);
  const d = ctx.getWrittenResources()[0].data as Record<string, unknown>;
  assertEquals(d.issue, 1358);
  const body = String(d.body);
  assertEquals(body.includes("signature: silent-wedge"), true);
  assertEquals(body.includes("high clock-cap: no cap"), true);
});

Deno.test("draftIssueUpdate refuses to invent a report with no diagnosis", async () => {
  const ctx = createModelTestContext({
    globalArgs: GLOBALS,
    methodName: "draftIssueUpdate",
  });
  let threw = false;
  try {
    await run("draftIssueUpdate", ctx);
  } catch {
    threw = true;
  }
  assertEquals(threw, true);
  assertEquals(ctx.getWrittenResources().length, 0);
});

Deno.test("diagnose says unknown when the journal cannot be read", async () => {
  setGb10Deps({
    run: () => Promise.resolve({ code: 127, stdout: "" }),
    readFile: () => Promise.resolve(""),
  });
  try {
    const ctx = createModelTestContext({
      globalArgs: GLOBALS,
      methodName: "diagnose",
    });
    await run("diagnose", ctx);
    const d = ctx.getWrittenResources()[0].data as Record<string, unknown>;
    assertEquals(d.signature, "unknown");
    assertEquals(d.classes, []);
    const gaps = d.gaps as Array<Record<string, unknown>>;
    assertEquals(gaps[0].id, "journal-unreadable");
    assertEquals(gaps[0].severity, "high");
  } finally {
    setGb10Deps(null);
  }
});

Deno.test("watch reports incomplete when gh cannot read the issues", async () => {
  setGb10Deps({
    run: () => Promise.resolve({ code: 1, stdout: "" }),
    readFile: () => Promise.resolve(""),
  });
  try {
    const ctx = createModelTestContext({
      globalArgs: GLOBALS,
      methodName: "watch",
    });
    await run("watch", ctx);
    const d = ctx.getWrittenResources()[0].data as Record<string, unknown>;
    assertEquals(d.verdict, "incomplete");
    assertEquals(d.unread, [1358, 1561]);
  } finally {
    setGb10Deps(null);
  }
});

Deno.test("parseDurationSec reads every systemd time unit", () => {
  assertEquals(parseDurationSec("0"), 0);
  assertEquals(parseDurationSec(""), 0);
  assertEquals(parseDurationSec("junk"), 0);
  assertEquals(parseDurationSec("45"), 45);
  assertEquals(parseDurationSec("1min"), 60);
  assertEquals(parseDurationSec("2h"), 7200);
  assertEquals(parseDurationSec("1d"), 86400);
  assertEquals(parseDurationSec("500ms"), 0.5);
  assertEquals(parseDurationSec("2000000us"), 2);
});

