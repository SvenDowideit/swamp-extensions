/**
 * @svendowideit/gb10-stability - fault-signature classification.
 *
 * Pure functions only: no IO, no clock, no process access. The model reads
 * the host and the journal, then hands the raw values here. Everything in
 * this file is deterministic so it can be unit-tested without a GB10.
 *
 * The classes are deliberately separate. NVIDIA issue 1358 is about the
 * silent wedge; the same thread documents other outcomes that must not be
 * merged with it, because they have different mitigations.
 */

export type Signature =
  | "silent-wedge"
  | "reclaim-livelock"
  | "global-oom-sweep"
  | "gsp-reset"
  | "rcu-stall"
  | "power-path"
  | "unknown"
  | "none";

/** What one boot's records show. */
export interface Evidence {
  /** NVRM NV_ERR_NO_MEMORY lines in the boot. */
  nvrmOutOfMemory: number;
  /** Every Xid number logged in the boot. */
  xids: number[];
  /** Kernel OOM-killer kills in the boot. */
  oomKills: number;
  /** An RCU stall was logged. */
  rcuStall: boolean;
  /** A hung-task warning was logged. */
  hungTask: boolean;
  /** A kernel panic was recorded. */
  panic: boolean;
  /** The journal ends abruptly with no shutdown record. */
  journalStops: boolean;
  /** Whether the previous boot's journal could be read at all. */
  journalRead: boolean;
  /** Memory PSI full avg10 at the time of sampling. */
  pressureFullAvg10: number;
  /** Seconds that PSI full avg10 stayed at or above the threshold. */
  pressureSustainedSec: number;
}

/** PSI full avg10, in percent, that counts as a real memory stall. */
export const PRESSURE_STALL_PERCENT = 10;

/** Seconds of sustained stall that separate a livelock from a spike. */
export const PRESSURE_SUSTAIN_SEC = 300;

/** Xid numbers meaning the GPU firmware crashed and needs a reset. */
export const GSP_RESET_XIDS = [120, 154];

/**
 * Name the failure class for one boot, most specific first.
 *
 * A panic is deliberately not a class of its own: it is evidence that a
 * watchdog was armed and caught something, which is recorded separately.
 */
export function classifyBoot(e: Evidence): Signature {
  if (e.xids.some((x) => GSP_RESET_XIDS.includes(x))) return "gsp-reset";
  if (e.rcuStall) return "rcu-stall";
  if (e.oomKills > 0) return "global-oom-sweep";
  if (e.journalStops && e.nvrmOutOfMemory > 0) return "silent-wedge";
  if (
    e.pressureFullAvg10 >= PRESSURE_STALL_PERCENT &&
    e.pressureSustainedSec >= PRESSURE_SUSTAIN_SEC
  ) return "reclaim-livelock";
  if (e.journalStops) return "power-path";
  // Reading nothing is not the same as finding nothing: a host whose previous
  // boot could not be read must not be reported as clean.
  return e.journalRead ? "none" : "unknown";
}

/** The host's protective posture, as read from the machine. */
export interface Posture {
  /** clocks.max.sm reported by nvidia-smi, in MHz. */
  smClockMax: number;
  /** Applied SM clock ceiling, or null when uncapped. */
  clockCapMhz: number | null;
  /** A userspace OOM arbiter is installed. */
  earlyoomInstalled: boolean;
  /** /proc/pressure/memory is readable. */
  psiAvailable: boolean;
  /** PID 1 hardware watchdog timeout in seconds (0 = disarmed). */
  runtimeWatchdogSec: number;
  /** kernel.panic. */
  kernelPanic: number;
  /** kernel.hung_task_panic. */
  hungTaskPanic: number;
  /** transparent_hugepage setting. */
  transparentHugepage: string;
  /** Free order-9-and-larger blocks in the Normal zone. */
  order9PlusFree: number;
}

/** One missing protection. */
export interface Gap {
  id: string;
  severity: "high" | "medium" | "low";
  detail: string;
}

/** The SM clock ceiling the upstream thread converged on, as a fraction. */
export const CLOCK_CAP_FRACTION = 0.7;

/** Ceiling to apply for a given clocks.max.sm, rounded down to 10 MHz. */
export function clockCapFor(smClockMax: number): number {
  const target = Math.floor((smClockMax * CLOCK_CAP_FRACTION) / 10) * 10;
  return target > 0 ? target : 2100;
}

/**
 * List what this host is missing, ordered by how much it matters.
 *
 * An armed hardware watchdog is deliberately NOT treated as protection:
 * every report on the upstream thread that armed RuntimeWatchdogUSec found it
 * never fired on a GPU-induced wedge.
 */
export function evaluatePosture(p: Posture): Gap[] {
  const gaps: Gap[] = [];
  if (p.smClockMax > 0 && p.clockCapMhz === null) {
    gaps.push({
      id: "no-clock-cap",
      severity: "high",
      detail: "SM clock uncapped (max " + p.smClockMax +
        " MHz); the only mitigation with repeated independent success",
    });
  }
  if (!p.earlyoomInstalled) {
    gaps.push({
      id: "no-earlyoom",
      severity: "high",
      detail: "no userspace OOM arbiter, so nothing stops a runaway workload",
    });
  }
  if (p.runtimeWatchdogSec > 0) {
    gaps.push({
      id: "watchdog-unproven",
      severity: "low",
      detail: "watchdog armed but reported not to fire on this wedge",
    });
  } else {
    gaps.push({
      id: "no-watchdog",
      severity: "medium",
      detail:
        "RuntimeWatchdogUSec=0 and kernel.panic=0, so a hang never self-recovers",
    });
  }
  if (!p.psiAvailable) {
    gaps.push({
      id: "no-psi",
      severity: "medium",
      detail:
        "memory PSI unreadable, so the livelock precursor cannot be measured",
    });
  }
  if (p.transparentHugepage !== "never") {
    gaps.push({
      id: "thp-on",
      severity: "low",
      detail: "transparent_hugepage is " + p.transparentHugepage +
        "; never reduces order-9 starvation for the GR context buffer",
    });
  }
  if (p.order9PlusFree < 16) {
    gaps.push({
      id: "order9-starved",
      severity: "medium",
      detail: "only " + p.order9PlusFree +
        " free order-9+ blocks in Normal zone",
    });
  }
  return gaps;
}

/** Parse /proc/pressure/memory and return the full avg10 value. */
export function parsePressureFullAvg10(text: string): number {
  for (const line of text.split("\n")) {
    const m = line.match(/^full\s+avg10=([0-9.]+)/);
    if (m) return Number(m[1]);
  }
  return 0;
}

/**
 * Count free order-9-and-larger blocks in a buddyinfo zone, which is what the
 * GR context buffer needs. Returns 0 when the zone is absent. Column 0 is
 * order 0, so order n is field 4 + n.
 */
export function countOrder9Plus(buddyinfo: string, zone = "Normal"): number {
  for (const line of buddyinfo.split("\n")) {
    const f = line.trim().split(/\s+/);
    if (f.length < 6 || f[3] !== zone) continue;
    let total = 0;
    for (let i = 9; i < f.length - 4; i++) total += Number(f[4 + i]) || 0;
    return total;
  }
  return 0;
}
