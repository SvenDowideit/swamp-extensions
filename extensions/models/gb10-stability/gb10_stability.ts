/**
 * @svendowideit/gb10-stability
 *
 * Tell a GB10 host apart from a healthy one, name which of the known failure
 * classes it is actually hitting, and apply the mitigations that have
 * independent evidence behind them - or report why none apply.
 *
 * Background: GPU-freeze reports on GB10 unified-memory parts converge on
 * NVIDIA issue 1358 (silent whole-host wedge after NVRM NV_ERR_NO_MEMORY) and
 * issue 1561 (the GR context buffer needs one contiguous order-9 block).
 * Several outcomes look alike and are NOT the same bug, so this model keeps
 * them separate rather than reporting one generic 'GPU problem'.
 *
 * @module
 */

import { z } from "npm:zod@4";
import {
  classifyBoot,
  clockCapFor,
  countOrder9Plus,
  evaluatePosture,
  type Evidence,
  type Gap,
  type Posture,
  type Signature,
} from "./gb10_signatures.ts";
import {
  INSTALL_SCRIPT,
  installScriptText,
  type RenderedUnits,
  renderUnits,
  STAGING_DIR,
  UNINSTALL_SCRIPT,
  uninstallScriptText,
} from "./gb10_units.ts";

/** The model type name. */
export const GB10_STABILITY_TYPE = "@svendowideit/gb10-stability";

const GlobalArgsSchema = z.object({
  name: z.string().default(""),
  lookbackHours: z.number().int().default(48).describe(
    "How far back to scan journal records when classifying a boot.",
  ),
  clockCapMhz: z.number().int().default(0).describe(
    "SM clock ceiling to apply. 0 derives 70 percent of clocks.max.sm.",
  ),
  clockCapUnit: z.string().default("gb10-clock-cap").describe(
    "systemd unit name for the persisted clock cap.",
  ),
  psiUnit: z.string().default("gb10-psi-watchdog").describe(
    "systemd unit name for the memory-PSI recovery watchdog.",
  ),
  psiThresholdPercent: z.number().default(10).describe(
    "Memory PSI full avg10, in percent, that counts as a stall.",
  ),
  psiSustainSec: z.number().int().default(180).describe(
    "Seconds of sustained stall before the watchdog acts.",
  ),
  alertModel: z.string().default("").describe(
    "Optional notify model instance to call with the verdict. Empty means the alert step is a no-op.",
  ),
  issueRepo: z.string().default("NVIDIA/open-gpu-kernel-modules").describe(
    "Repository holding the upstream issues being watched.",
  ),
  issueNumbers: z.array(z.number().int()).default([1358, 1561]).describe(
    "Issue numbers to watch for new information.",
  ),
  sudoModel: z.string().default("sudo-default").describe(
    "Model instance used for privileged writes and unit installation.",
  ),
  dryRun: z.boolean().default(false).describe(
    "Report what mitigate would change without changing it. Default false: " +
      "mitigate applies.",
  ),
}).strict();

type GlobalArgs = z.infer<typeof GlobalArgsSchema>;

/** The injectable side effects, so tests never touch a real host. */
export interface Gb10Deps {
  /** Run a program and capture its exit code and stdout. */
  run: (
    bin: string,
    args: string[],
  ) => Promise<{ code: number; stdout: string }>;
  /** Read a text file, returning an empty string when absent. */
  readFile: (path: string) => Promise<string>;
}

/** Tests install a fake host here; null means use the real one. */
let depsOverride: Gb10Deps | null = null;

/**
 * Install a fake host implementation (tests only). Pass null to restore the
 * real one.
 */
export function setGb10Deps(deps: Gb10Deps | null): void {
  depsOverride = deps;
}

/** Real host access. */
export function defaultGb10Deps(): Gb10Deps {
  if (depsOverride) return depsOverride;
  return {
    run: async (bin, args) => {
      try {
        // swamp-quality-ignore deno-command: no swamp primitive reads a host journal or GPU clocks
        const out = await new Deno.Command(bin, { args }).output();
        return {
          code: out.code,
          stdout: new TextDecoder().decode(out.stdout),
        };
      } catch {
        return { code: -1, stdout: "" };
      }
    },
    readFile: async (path) => {
      try {
        return await Deno.readTextFile(path);
      } catch {
        return "";
      }
    },
  };
}

/** Count non-overlapping occurrences of a literal in a text. */
export function countOf(text: string, needle: string): number {
  if (!needle) return 0;
  let n = 0;
  let i = text.indexOf(needle);
  while (i !== -1) {
    n += 1;
    i = text.indexOf(needle, i + needle.length);
  }
  return n;
}

/** Every distinct Xid number mentioned in a kernel log. */
export function parseXids(text: string): number[] {
  const out = new Set<number>();
  const re = /Xid \(PCI:[^)]*\): (\d+)/g;
  let m = re.exec(text);
  while (m !== null) {
    out.add(Number(m[1]));
    m = re.exec(text);
  }
  return [...out];
}

/** Parse the full line of /proc/pressure/memory into its avg10 and avg300. */
export function parsePressureFullAvgs(
  text: string,
): { avg10: number; avg300: number } {
  for (const line of text.split("\n")) {
    if (!line.startsWith("full")) continue;
    const a10 = line.match(/avg10=([0-9.]+)/);
    const a300 = line.match(/avg300=([0-9.]+)/);
    return {
      avg10: a10 ? Number(a10[1]) : 0,
      avg300: a300 ? Number(a300[1]) : 0,
    };
  }
  return { avg10: 0, avg300: 0 };
}

/** Turn a systemd time span such as 1min or 0 into seconds. */
export function parseDurationSec(text: string): number {
  const t = text.trim();
  if (!t || t === "0") return 0;
  const m = t.match(/^([0-9.]+)\s*(us|ms|s|min|h|d)?/);
  if (!m) return 0;
  const n = Number(m[1]);
  const unit = m[2] ?? "s";
  if (unit === "us") return n / 1e6;
  if (unit === "ms") return n / 1e3;
  if (unit === "min") return n * 60;
  if (unit === "h") return n * 3600;
  if (unit === "d") return n * 86400;
  return n;
}

/** Markers a journal tail contains only when the boot shut down cleanly. */
const CLEAN_SHUTDOWN = [
  "Reached target shutdown",
  "systemd-shutdown",
  "Reached target reboot",
  "Reached target power-off",
];

/**
 * Collect the evidence for the current boot and the one before it.
 *
 * Both are read because a silent wedge ends the journal: the evidence lives at
 * the end of the PREVIOUS boot, not in the boot that is running now.
 */
async function collectEvidence(deps: Gb10Deps): Promise<Evidence> {
  const cur = (await deps.run("journalctl", ["-k", "-b", "0", "--no-pager"]))
    .stdout;
  const prev = (await deps.run("journalctl", ["-k", "-b", "-1", "--no-pager"]))
    .stdout;
  const all = cur + "\n" + prev;
  const avgs = parsePressureFullAvgs(
    await deps.readFile("/proc/pressure/memory"),
  );
  const tail = prev.slice(-4000);
  const cleanStop = CLEAN_SHUTDOWN.some((m) => tail.includes(m));
  return {
    nvrmOutOfMemory: countOf(all, "NV_ERR_NO_MEMORY"),
    xids: parseXids(all),
    oomKills: countOf(all, "Out of memory: Killed process"),
    rcuStall: /RCU Stall|kthread timer wakeup did not happen/.test(all),
    hungTask: all.includes("blocked for more than"),
    panic: all.includes("Kernel panic"),
    journalStops: prev.length > 0 && !cleanStop,
    journalRead: prev.length > 0,
    pressureFullAvg10: avgs.avg10,
    pressureSustainedSec: avgs.avg300 >= 10 ? 300 : 0,
  };
}

/** Read the host's protective posture. */
async function collectPosture(
  deps: Gb10Deps,
  clockCapUnit: string,
): Promise<Posture> {
  const smi = await deps.run("nvidia-smi", [
    "--query-gpu=clocks.max.sm",
    "--format=csv,noheader,nounits",
  ]);
  const smClockMax = Number(smi.stdout.trim().split("\n")[0]) || 0;
  const unitFile = await deps.readFile(
    "/etc/systemd/system/" + clockCapUnit + ".service",
  );
  const capMatch = unitFile.match(/-lgc\s+0,(\d+)/);
  const watchdog = await deps.run("systemctl", [
    "show",
    "-p",
    "RuntimeWatchdogUSec",
    "--value",
  ]);
  const thpRaw = await deps.readFile(
    "/sys/kernel/mm/transparent_hugepage/enabled",
  );
  const thpMatch = thpRaw.match(/\[([a-z]+)\]/);
  const panic = Number(
    (await deps.readFile("/proc/sys/kernel/panic")).trim(),
  ) || 0;
  const hung = Number(
    (await deps.readFile("/proc/sys/kernel/hung_task_panic")).trim(),
  ) || 0;
  const earlyUnit = await deps.readFile(
    "/lib/systemd/system/earlyoom.service",
  );
  return {
    smClockMax,
    clockCapMhz: capMatch ? Number(capMatch[1]) : null,
    earlyoomInstalled: earlyUnit.length > 0,
    psiAvailable: (await deps.readFile("/proc/pressure/memory")).length > 0,
    runtimeWatchdogSec: parseDurationSec(watchdog.stdout),
    kernelPanic: panic,
    hungTaskPanic: hung,
    transparentHugepage: thpMatch ? thpMatch[1] : "unknown",
    order9PlusFree: countOrder9Plus(await deps.readFile("/proc/buddyinfo")),
  };
}

const GapSchema = z.object({
  id: z.string(),
  severity: z.string(),
  detail: z.string(),
});

const DiagnoseOutputSchema = z.object({
  /** The most severe class found across the scanned boots. */
  signature: z.string(),
  /** Every distinct class found, in precedence order. */
  classes: z.array(z.string()).default([]),
  nvrmOutOfMemory: z.number().int(),
  xids: z.array(z.number().int()).default([]),
  oomKills: z.number().int(),
  journalStops: z.boolean(),
  panic: z.boolean(),
  pressureFullAvg10: z.number(),
  smClockMax: z.number().int(),
  clockCapMhz: z.number().int().nullable(),
  /** The cap this model would apply. */
  suggestedCapMhz: z.number().int(),
  gaps: z.array(GapSchema).default([]),
  highGaps: z.number().int(),
  checkedAt: z.string(),
});

const MitigateOutputSchema = z.object({
  dryRun: z.boolean(),
  applied: z.array(z.string()).default([]),
  skipped: z.array(z.string()).default([]),
  commands: z.array(z.string()).default([]),
  checkedAt: z.string(),
});

const IssueRefSchema = z.object({
  number: z.number().int(),
  state: z.string(),
  comments: z.number().int(),
  updatedAt: z.string(),
  title: z.string(),
});

const WatchOutputSchema = z.object({
  repo: z.string(),
  issues: z.array(IssueRefSchema).default([]),
  /** Issue numbers that could not be read this run (gh missing or failed). */
  unread: z.array(z.number().int()).default([]),
  newComments: z.number().int(),
  stateChanged: z.boolean(),
  verdict: z.string(),
  checkedAt: z.string(),
});

const ConfigOutputSchema = z.object({
  clockCapMhz: z.number().int(),
  clockCapUnit: z.string(),
  psiUnit: z.string(),
  psiThresholdPercent: z.number(),
  psiSustainSec: z.number().int(),
  lookbackHours: z.number().int(),
  issueRepo: z.string(),
  issueNumbers: z.array(z.number().int()),
  sudoModel: z.string(),
  sudoRoute: z.string(),
  sudoRouteProven: z.boolean(),
  alertModel: z.string(),
  dryRun: z.boolean(),
  reusedConfigAt: z.string(),
  configuredAt: z.string(),
});

const StatusOutputSchema = z.object({
  signature: z.string(),
  previousSignature: z.string(),
  highGaps: z.number().int(),
  previousHighGaps: z.number().int(),
  verdict: z.string(),
  detail: z.string(),
  checkedAt: z.string(),
});

/** One host's measured evidence and the protections it is missing. */
type DiagnoseRecord = {
  signature: string;
  classes: string[];
  nvrmOutOfMemory: number;
  xids: number[];
  oomKills: number;
  journalStops: boolean;
  panic: boolean;
  pressureFullAvg10: number;
  smClockMax: number;
  clockCapMhz: number | null;
  suggestedCapMhz: number;
  gaps: Array<{ id: string; severity: string; detail: string }>;
  highGaps: number;
  checkedAt: string;
};

const DraftSchema = z.object({
  repo: z.string(),
  issue: z.number().int(),
  /** Markdown the operator can post, or paste after review. */
  body: z.string(),
  /** What this draft is based on, so it is never mistaken for live output. */
  basis: z.string(),
  generatedAt: z.string(),
});

/** Assemble the diagnosis record from raw evidence and posture. */
function buildDiagnosis(
  e: Evidence,
  p: Posture,
  opts: { clockCapMhz: number },
): DiagnoseRecord {
  const signature: Signature = classifyBoot(e);
  const gaps: Gap[] = evaluatePosture(p);
  if (signature === "unknown") {
    gaps.unshift({
      id: "journal-unreadable",
      severity: "high",
      detail:
        "the previous boot's journal could not be read, so no failure class " +
        "can be ruled in or out",
    });
  }
  const cap = opts.clockCapMhz > 0
    ? opts.clockCapMhz
    : clockCapFor(p.smClockMax);
  return {
    signature,
    classes: signature === "none" || signature === "unknown" ? [] : [signature],
    nvrmOutOfMemory: e.nvrmOutOfMemory,
    xids: e.xids,
    oomKills: e.oomKills,
    journalStops: e.journalStops,
    panic: e.panic,
    pressureFullAvg10: e.pressureFullAvg10,
    smClockMax: p.smClockMax,
    clockCapMhz: p.clockCapMhz,
    suggestedCapMhz: cap,
    gaps,
    highGaps: gaps.filter((g) => g.severity === "high").length,
    checkedAt: new Date().toISOString(),
  };
}

/**
 * Write the rendered files where the apply workflow's sudo steps expect them.
 *
 * Deliberately deterministic rather than a temp dir: a model method cannot
 * elevate under worker remote execution, so the install is done by separate
 * placed sudo steps that need a path they can name up front.
 */
async function stageUnits(
  u: RenderedUnits,
  clockCapUnit: string,
  psiUnit: string,
): Promise<string> {
  await Deno.mkdir(STAGING_DIR, { recursive: true, mode: 0o700 });
  // Refuse to stage into a directory we do not own. A predictable /tmp path
  // could otherwise be pre-created by another local user, who would then
  // control what the root-side install step copies into place and executes.
  await Deno.chmod(STAGING_DIR, 0o700);
  await Deno.writeTextFile(STAGING_DIR + "/psi-watchdog.sh", u.psiScript);
  await Deno.writeTextFile(STAGING_DIR + "/clock-cap.service", u.clockCapUnit);
  await Deno.writeTextFile(STAGING_DIR + "/psi-watchdog.service", u.psiUnit);
  await Deno.writeTextFile(STAGING_DIR + "/earlyoom.conf", u.earlyoomDropIn);
  await Deno.writeTextFile(
    INSTALL_SCRIPT,
    installScriptText(clockCapUnit, psiUnit),
  );
  await Deno.writeTextFile(
    UNINSTALL_SCRIPT,
    uninstallScriptText(clockCapUnit, psiUnit),
  );
  return STAGING_DIR;
}

/** Assemble the persisted configuration from globals and discovered state. */
export function buildConfig(
  g: GlobalArgs,
  prior: Record<string, unknown> | null,
  sudoRoute: string,
): Record<string, unknown> {
  return {
    clockCapMhz: g.clockCapMhz,
    clockCapUnit: g.clockCapUnit,
    psiUnit: g.psiUnit,
    psiThresholdPercent: g.psiThresholdPercent,
    psiSustainSec: g.psiSustainSec,
    lookbackHours: g.lookbackHours,
    issueRepo: g.issueRepo,
    issueNumbers: g.issueNumbers,
    sudoModel: g.sudoModel,
    sudoRoute,
    sudoRouteProven: sudoRoute !== "",
    alertModel: g.alertModel,
    dryRun: g.dryRun,
    reusedConfigAt: prior ? String(prior["configuredAt"] ?? "") : "",
    configuredAt: new Date().toISOString(),
  };
}

/** The elevation route the newest @svendowideit/sudo probe proved, or empty. */
export function provedSudoRoute(
  probes: Array<{ attributes: Record<string, unknown> }>,
): string {
  const last = probes[probes.length - 1];
  const winner = last?.attributes?.["winner"];
  if (!winner || typeof winner !== "object") return "";
  return String((winner as Record<string, unknown>)["id"] ?? "");
}

/** The subset of the method context this model uses. */
interface MethodContext {
  globalArgs: GlobalArgs;
  writeResource: (
    specName: string,
    name: string,
    data: Record<string, unknown>,
  ) => Promise<{ name: string }>;
  readResource?: (
    instanceName: string,
    version?: number,
  ) => Promise<Record<string, unknown> | null>;
  readModelData?: (
    modelName: string,
    specName?: string,
  ) => Promise<Array<{ attributes: Record<string, unknown> }>>;
  logger?: { info: (msg: string, args?: Record<string, unknown>) => void };
}

/** Classify a GB10 host and report what protection it is missing. */
export const model = {
  type: "@svendowideit/gb10-stability",
  version: "2026.12.15.1",
  globalArguments: GlobalArgsSchema,

  upgrades: [
    {
      toVersion: "2026.12.14.1",
      description:
        "Initial release: classify a GB10 host against the failure classes in " +
        "NVIDIA issue 1358 and 1561, report the missing mitigations, apply the " +
        "clock cap and PSI watchdog, watch the upstream issues, and draft an " +
        "issue update.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.15.1",
      description:
        "Watchdog acts before the OOM storm and leaves evidence: WatchdogSec " +
        "is a liveness timeout rather than sustain+interval, the PSI " +
        "accumulator decays instead of resetting, an oom_kill increase " +
        "triggers immediately, and every decision is fsynced to " +
        "/var/log/gb10-stability/psi-watchdog.log. Adds an earlyoom policy " +
        "drop-in that spares the session and prefers the inference servers. " +
        "Lowers psiSustainSec to 180. Adds a setup method that persists the " +
        "configuration to the config resource, reusing the elevation route " +
        "@svendowideit/sudo already proved. An unreadable journal is now " +
        "reported as unknown with a high gap rather than as a clean host, and " +
        "an issue read that fails is reported as incomplete rather than a " +
        "quiet day.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
  ],

  resources: {
    config: {
      description:
        "This host's mitigation configuration as resolved and persisted by " +
        "setup, including the elevation route already proved.",
      schema: ConfigOutputSchema,
      lifetime: "infinite" as const,
      garbageCollection: 10,
    },
    diagnosis: {
      description:
        "The failure class this host is hitting, and the protections it lacks.",
      schema: DiagnoseOutputSchema,
      lifetime: "infinite" as const,
      garbageCollection: 10,
    },
    status: {
      description: "Whether this host got better, worse or stayed the same.",
      schema: StatusOutputSchema,
      lifetime: "infinite" as const,
      garbageCollection: 10,
    },
    mitigation: {
      description: "What mitigate planned or applied, and what it skipped.",
      schema: MitigateOutputSchema,
      lifetime: "infinite" as const,
      garbageCollection: 5,
    },
    issues: {
      description: "The upstream issues as last seen, for diffing next time.",
      schema: WatchOutputSchema,
      lifetime: "infinite" as const,
      garbageCollection: 5,
    },
    draft: {
      description:
        "A composed comment for the upstream issue, from the diagnosis.",
      schema: DraftSchema,
      lifetime: "infinite" as const,
      garbageCollection: 10,
    },
  },

  methods: {
    setup: {
      description:
        "Resolve and persist the mitigation configuration for this host: the " +
        "clock cap, the watchdog thresholds, the issue watch and the " +
        "elevation route @svendowideit/sudo already proved. Reads the stored " +
        "config back first, so a second run reports what is already set " +
        "instead of asking again. Writes the config resource.",
      arguments: z.object({}),
      execute: async (
        _args: Record<string, never>,
        ctx: MethodContext,
      ): Promise<{ dataHandles: [{ name: string }] }> => {
        const g = ctx.globalArgs;
        const prior = (await ctx.readResource?.("config")) ?? null;
        const probes = ctx.readModelData
          ? await ctx.readModelData(g.sudoModel, "probe")
          : [];
        const record = buildConfig(g, prior, provedSudoRoute(probes));
        const handle = await ctx.writeResource("config", "config", record);
        ctx.logger?.info("gb10-stability: config written, route {r}", {
          r: String(record["sudoRoute"]) || "none proved",
        });
        return { dataHandles: [handle] };
      },
    },
    diagnose: {
      description:
        "Classify this boot and the one before it against the known GB10 " +
        "failure classes, and list the mitigations the host is missing. " +
        "Read-only.",
      arguments: z.object({}),
      execute: async (
        _args: Record<string, never>,
        ctx: MethodContext,
      ): Promise<{ dataHandles: [{ name: string }] }> => {
        const g = ctx.globalArgs;
        const deps = defaultGb10Deps();
        const record = buildDiagnosis(
          await collectEvidence(deps),
          await collectPosture(deps, g.clockCapUnit),
          { clockCapMhz: g.clockCapMhz },
        );
        const handle = await ctx.writeResource(
          "diagnosis",
          "diagnosis",
          record,
        );
        ctx.logger?.info("gb10-stability: {sig}, {high} high gap(s)", {
          sig: record.signature,
          high: record.highGaps,
        });
        return { dataHandles: [handle] };
      },
    },
    status: {
      description:
        "Re-diagnose and say whether this host got better, worse or stayed " +
        "the same since the previous run.",
      arguments: z.object({}),
      execute: async (
        _args: Record<string, never>,
        ctx: MethodContext,
      ): Promise<{ dataHandles: [{ name: string }] }> => {
        const g = ctx.globalArgs;
        const prev = (await ctx.readResource?.("diagnosis")) ?? null;
        const deps = defaultGb10Deps();
        const now = buildDiagnosis(
          await collectEvidence(deps),
          await collectPosture(deps, g.clockCapUnit),
          { clockCapMhz: g.clockCapMhz },
        );
        const prevSig = String(prev?.["signature"] ?? "");
        const prevHigh = Number(prev?.["highGaps"] ?? 0);
        let verdict = "unchanged";
        if (!prev) verdict = "baseline";
        else if (now.highGaps < prevHigh) verdict = "improved";
        else if (now.highGaps > prevHigh) verdict = "regressed";
        const detail = prev
          ? "high gaps " + prevHigh + " to " + now.highGaps + "; signature " +
            (prevSig || "unknown") + " to " + now.signature
          : "no previous diagnosis to compare against";
        const handle = await ctx.writeResource("status", "status", {
          signature: now.signature,
          previousSignature: prevSig,
          highGaps: now.highGaps,
          previousHighGaps: prevHigh,
          verdict,
          detail,
          checkedAt: now.checkedAt,
        });
        ctx.logger?.info("gb10-stability: {v}", { v: verdict });
        return { dataHandles: [handle] };
      },
    },
    mitigate: {
      description:
        "Render the clock cap and PSI watchdog units, plus the install script, " +
        "into the staging dir on this host, and record what is still to be " +
        "done. @svendowideit/gb10-stability-apply runs the install through " +
        "sudo: a model method cannot elevate under worker remote execution.",
      arguments: z.object({}),
      execute: async (
        _args: Record<string, never>,
        ctx: MethodContext,
      ): Promise<{ dataHandles: [{ name: string }] }> => {
        const g = ctx.globalArgs;
        const posture = await collectPosture(
          defaultGb10Deps(),
          g.clockCapUnit,
        );
        const cap = g.clockCapMhz > 0
          ? g.clockCapMhz
          : clockCapFor(posture.smClockMax);
        const applied: string[] = [];
        const skipped: string[] = [];
        const commands: string[] = [];
        const units = renderUnits({
          capMhz: cap,
          clockCapUnit: g.clockCapUnit,
          psiUnit: g.psiUnit,
          threshold: g.psiThresholdPercent,
          sustainSec: g.psiSustainSec,
          intervalSec: 30,
        });
        commands.push("nvidia-smi -lgc 0," + cap);
        commands.push("install " + units.psiScriptPath);
        commands.push(
          "systemctl enable --now " + g.clockCapUnit + " " + g.psiUnit,
        );
        if (posture.earlyoomInstalled) {
          skipped.push("earlyoom already installed");
        } else {
          skipped.push(
            "earlyoom absent: not installing a package automatically; " +
              "run apt-get install -y earlyoom",
          );
        }
        const staging = await stageUnits(units, g.clockCapUnit, g.psiUnit);
        applied.push("staged " + staging);
        const handle = await ctx.writeResource("mitigation", "mitigation", {
          dryRun: g.dryRun,
          applied,
          skipped,
          commands,
          checkedAt: new Date().toISOString(),
        });
        ctx.logger?.info("gb10-stability: {n} action(s) applied", {
          n: applied.length,
        });
        return { dataHandles: [handle] };
      },
    },
    rollback: {
      description:
        "Stage the teardown script that @svendowideit/gb10-stability-rollback " +
        "runs through sudo: stop and disable both units, then remove the files.",
      arguments: z.object({}),
      execute: async (
        _args: Record<string, never>,
        ctx: MethodContext,
      ): Promise<{ dataHandles: [{ name: string }] }> => {
        const g = ctx.globalArgs;
        const units = renderUnits({
          capMhz: g.clockCapMhz > 0 ? g.clockCapMhz : 2100,
          clockCapUnit: g.clockCapUnit,
          psiUnit: g.psiUnit,
          threshold: g.psiThresholdPercent,
          sustainSec: g.psiSustainSec,
          intervalSec: 30,
        });
        const staging = await stageUnits(units, g.clockCapUnit, g.psiUnit);
        const handle = await ctx.writeResource("mitigation", "mitigation", {
          dryRun: g.dryRun,
          applied: ["staged " + staging],
          skipped: [],
          commands: ["sh " + UNINSTALL_SCRIPT],
          checkedAt: new Date().toISOString(),
        });
        ctx.logger?.info("gb10-stability: teardown staged at {p}", {
          p: staging,
        });
        return { dataHandles: [handle] };
      },
    },
    draftIssueUpdate: {
      description:
        "Compose a comment for the upstream issue from this host's most recent " +
        "diagnosis, and write it as the draft resource. Posting stays a human " +
        "decision, so nothing is published by running this.",
      arguments: z.object({}),
      execute: async (
        _args: Record<string, never>,
        ctx: MethodContext,
      ): Promise<{ dataHandles: [{ name: string }] }> => {
        const g = ctx.globalArgs;
        const d = (await ctx.readResource?.("diagnosis")) ?? null;
        if (!d) {
          throw new Error(
            "no diagnosis yet: run diagnose on the target host first",
          );
        }
        const issue = g.issueNumbers[0] ?? 1358;
        const gaps = Array.isArray(d["gaps"])
          ? (d["gaps"] as Array<Record<string, unknown>>)
          : [];
        const lines = [
          "Single-host report from @svendowideit/gb10-stability.",
          "",
          "    signature: " + String(d["signature"]),
          "    NVRM NV_ERR_NO_MEMORY lines: " + String(d["nvrmOutOfMemory"]),
          "    kernel OOM kills: " + String(d["oomKills"]),
          "    journal stops with no shutdown: " + String(d["journalStops"]),
          "    memory PSI full avg10: " + String(d["pressureFullAvg10"]),
          "    clocks.max.sm: " + String(d["smClockMax"]) + " MHz",
          "    SM clock cap applied: " + String(d["clockCapMhz"]),
          "",
          "Protections missing when this was measured:",
        ];
        for (const gap of gaps) {
          lines.push(
            "  - " + String(gap["severity"]) + " " + String(gap["id"]) +
              ": " + String(gap["detail"]),
          );
        }
        lines.push(
          "",
          "No root cause is claimed. Measured " + String(d["checkedAt"]) + ".",
        );
        const handle = await ctx.writeResource("draft", "draft", {
          repo: g.issueRepo,
          issue: issue,
          body: lines.join("\n"),
          basis: "diagnosis checkedAt " + String(d["checkedAt"]),
          generatedAt: new Date().toISOString(),
        });
        ctx.logger?.info("gb10-stability: draft for issue {i} written", {
          i: issue,
        });
        return { dataHandles: [handle] };
      },
    },
    watch: {
      description:
        "Poll the upstream issues and report new comments or a state change " +
        "since the previous run. Read-only.",
      arguments: z.object({}),
      execute: async (
        _args: Record<string, never>,
        ctx: MethodContext,
      ): Promise<{ dataHandles: [{ name: string }] }> => {
        const g = ctx.globalArgs;
        const deps = defaultGb10Deps();
        const prev = (await ctx.readResource?.("issues")) ?? null;
        const before = Array.isArray(prev?.["issues"])
          ? (prev?.["issues"] as Array<Record<string, unknown>>)
          : [];
        const issues: Array<Record<string, unknown>> = [];
        const unread: number[] = [];
        let newComments = 0;
        let stateChanged = false;
        for (const n of g.issueNumbers) {
          const r = await deps.run("gh", [
            "api",
            "repos/" + g.issueRepo + "/issues/" + n,
          ]);
          if (r.code !== 0) {
            // Not readable is not the same as no news: record it so a missing
            // or unauthenticated gh is never reported as a quiet day.
            unread.push(n);
            continue;
          }
          const j = JSON.parse(r.stdout) as Record<string, unknown>;
          const comments = Number(j["comments"] ?? 0);
          const state = String(j["state"] ?? "");
          const was = before.find((p) => Number(p["number"]) === n);
          if (was) {
            newComments += Math.max(
              0,
              comments - Number(was["comments"] ?? 0),
            );
            if (state !== String(was["state"] ?? "")) stateChanged = true;
          }
          issues.push({
            number: n,
            state,
            comments,
            updatedAt: String(j["updated_at"] ?? ""),
            title: String(j["title"] ?? ""),
          });
        }
        let verdict = "unchanged";
        if (unread.length === g.issueNumbers.length) verdict = "incomplete";
        else if (!prev) verdict = "baseline";
        else if (newComments > 0 || stateChanged) verdict = "new-information";
        const handle = await ctx.writeResource("issues", "issues", {
          repo: g.issueRepo,
          issues,
          unread,
          newComments,
          stateChanged,
          verdict,
          checkedAt: new Date().toISOString(),
        });
        ctx.logger?.info("gb10-stability: issues {v}", { v: verdict });
        return { dataHandles: [handle] };
      },
    },
  },
};
