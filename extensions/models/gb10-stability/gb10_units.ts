/**
 * @svendowideit/gb10-stability - systemd unit rendering.
 *
 * Pure: these functions build the unit and script text and nothing else, so
 * the rendering is unit-tested while the privileged write stays in the model.
 *
 * Two units are rendered:
 *   gb10-clock-cap    oneshot, pins the SM clock ceiling at boot
 *   gb10-psi-watchdog a Type=notify loop that withholds its watchdog
 *                     heartbeat while memory PSI is sustained, so
 *                     FailureAction=reboot-immediate reboots a wedged host
 *
 * The clock cap is ordered After=nvidia-persistenced.service on purpose: some
 * GB10 boards never reach multi-user.target, so an After=multi-user.target
 * unit silently never runs there.
 *
 * @module
 */

export const SYSTEMD_DIR = "/etc/systemd/system";
export const PSI_SCRIPT_PATH = "/usr/local/lib/gb10-stability/psi-watchdog.sh";

/** Deterministic staging dir, so placed sudo steps can address the files. */
export const STAGING_DIR = "/tmp/gb10-stability-staging";

export interface RenderOptions {
  /** SM clock ceiling in MHz. */
  capMhz: number;
  /** Unit name for the clock cap, without .service. */
  clockCapUnit: string;
  /** Unit name for the PSI watchdog, without .service. */
  psiUnit: string;
  /** PSI full avg10 percent that counts as a stall. */
  threshold: number;
  /** Seconds of sustained stall before the heartbeat is withheld. */
  sustainSec: number;
  /** Sampling interval in seconds. */
  intervalSec: number;
}

export interface RenderedUnits {
  clockCapUnitPath: string;
  clockCapUnit: string;
  psiUnitPath: string;
  psiUnit: string;
  psiScriptPath: string;
  psiScript: string;
}

/**
 * The oneshot unit that pins the SM clock ceiling at boot.
 *
 * Anchored on nvidia-persistenced rather than multi-user.target: several GB10
 * boards never reach multi-user.target, so the usual anchor never runs.
 */
export function clockCapUnitText(capMhz: number): string {
  return [
    "[Unit]",
    "Description=GB10 SM clock cap (gb10-stability)",
    "After=nvidia-persistenced.service",
    "Wants=nvidia-persistenced.service",
    "",
    "[Service]",
    "Type=oneshot",
    "RemainAfterExit=yes",
    "ExecStart=/usr/bin/nvidia-smi -lgc 0," + String(capMhz),
    "",
    "[Install]",
    "WantedBy=multi-user.target",
    "",
  ].join("\n");
}

/** The POSIX sh loop that withholds the heartbeat under sustained PSI. */
export function psiScriptText(): string {
  return [
    "#!/bin/sh",
    "# gb10-stability: memory-PSI recovery watchdog.",
    "# Withhold the systemd watchdog heartbeat while the memory stall is",
    "# sustained, so WatchdogSec fires and the unit reboots a wedged host.",
    "set -u",
    'THRESHOLD="$1"',
    'SUSTAIN="$2"',
    'INTERVAL="$3"',
    "above=0",
    "systemd-notify --ready || true",
    "while :; do",
    '  full=""',
    "  while IFS= read -r line; do",
    '    case "$line" in',
    "      'full '*) full=\"$line\" ;;",
    "    esac",
    "  done < /proc/pressure/memory",
    "  avg10=0",
    '  oldifs="$IFS"',
    "  IFS=' '",
    "  for w in $full; do",
    '    case "$w" in',
    "      avg10=*) avg10=$(printf '%s' \"$w\" | cut -d= -f2) ;;",
    "    esac",
    "  done",
    '  IFS="$oldifs"',
    "  int=$(printf '%s' \"$avg10\" | cut -d. -f1)",
    '  [ -z "$int" ] && int=0',
    '  if [ "$int" -ge "$THRESHOLD" ]; then',
    "    above=$((above + INTERVAL))",
    '    echo "psi full avg10=$avg10 sustained $above s"',
    "  else",
    "    above=0",
    "  fi",
    '  if [ "$above" -lt "$SUSTAIN" ]; then',
    "    systemd-notify WATCHDOG=1 || true",
    "  else",
    '    echo "psi full avg10=$avg10 sustained $above s: withholding heartbeat"',
    "  fi",
    '  sleep "$INTERVAL"',
    "done",
    "",
  ].join("\n");
}

/** The Type=notify unit that runs the PSI watchdog script. */
export function psiUnitText(
  scriptPath: string,
  threshold: number,
  sustainSec: number,
  intervalSec: number,
  watchdogSec: number,
): string {
  return [
    "[Unit]",
    "Description=GB10 memory-PSI recovery watchdog (gb10-stability)",
    "",
    "[Service]",
    "Type=notify",
    "NotifyAccess=all",
    "WatchdogSec=" + String(watchdogSec),
    "ExecStart=" + scriptPath + " " + String(threshold) + " " +
    String(sustainSec) + " " + String(intervalSec),
    "Restart=on-failure",
    "FailureAction=reboot-immediate",
    "",
    "[Install]",
    "WantedBy=multi-user.target",
    "",
  ].join("\n");
}

/**
 * Render both units and the watchdog script for one configuration.
 *
 * The watchdog timeout is the sustain window plus one interval: a single
 * missed sample cannot trip a reboot, but a genuinely stuck sampler does.
 */
export function renderUnits(opts: RenderOptions): RenderedUnits {
  return {
    clockCapUnitPath: SYSTEMD_DIR + "/" + opts.clockCapUnit + ".service",
    clockCapUnit: clockCapUnitText(opts.capMhz),
    psiUnitPath: SYSTEMD_DIR + "/" + opts.psiUnit + ".service",
    psiUnit: psiUnitText(
      PSI_SCRIPT_PATH,
      opts.threshold,
      opts.sustainSec,
      opts.intervalSec,
      opts.sustainSec + opts.intervalSec,
    ),
    psiScriptPath: PSI_SCRIPT_PATH,
    psiScript: psiScriptText(),
  };
}

/** One privileged step, as the @svendowideit/sudo model takes it. */
export interface SudoStep {
  operation: string;
  args: Record<string, unknown>;
}

/**
 * The operations this model needs that sudo does not enable by default.
 * manageService is in sudo's narrow set already; these three are not.
 */
export const SUDO_ALLOWED_OPERATIONS = [
  "ensureDirectory",
  "installFile",
  "daemonReload",
];

/**
 * The steps that install the rendered files. Staged copies are written
 * unprivileged and moved into place by sudo, so nothing here needs root in the
 * swamp process itself.
 */
export function installSteps(
  u: RenderedUnits,
  stagingDir: string,
): SudoStep[] {
  return [
    {
      operation: "ensureDirectory",
      args: { path: "/usr/local/lib/gb10-stability", mode: "0755" },
    },
    {
      operation: "installFile",
      args: {
        src: stagingDir + "/psi-watchdog.sh",
        dest: u.psiScriptPath,
        mode: "0755",
      },
    },
    {
      operation: "installFile",
      args: {
        src: stagingDir + "/clock-cap.service",
        dest: u.clockCapUnitPath,
        mode: "0644",
      },
    },
    {
      operation: "installFile",
      args: {
        src: stagingDir + "/psi-watchdog.service",
        dest: u.psiUnitPath,
        mode: "0644",
      },
    },
  ];
}

/**
 * The install script the apply workflow runs through sudo.
 *
 * Elevation lives here, outside the model, because a model method cannot
 * elevate under worker remote execution. The clock-cap restart is allowed to
 * fail so a host without nvidia-smi still gets the watchdog.
 */
export function installScriptText(
  clockCapUnit: string,
  psiUnit: string,
): string {
  const s = STAGING_DIR;
  return [
    "#!/bin/sh",
    "set -eu",
    "install -D -m 0755 " + s + "/psi-watchdog.sh " +
    PSI_SCRIPT_PATH,
    "install -D -m 0644 " + s + "/clock-cap.service " +
    SYSTEMD_DIR + "/" + clockCapUnit + ".service",
    "install -D -m 0644 " + s + "/psi-watchdog.service " +
    SYSTEMD_DIR + "/" + psiUnit + ".service",
    "systemctl daemon-reload",
    "systemctl enable " + clockCapUnit + ".service || true",
    "systemctl restart " + clockCapUnit + ".service || true",
    "systemctl enable " + psiUnit + ".service",
    "systemctl restart " + psiUnit + ".service",
    "echo gb10-stability-installed",
    "",
  ].join("\n");
}

/** The teardown script the rollback workflow runs through sudo. */
export function uninstallScriptText(
  clockCapUnit: string,
  psiUnit: string,
): string {
  return [
    "#!/bin/sh",
    "set -u",
    "systemctl stop " + psiUnit + ".service || true",
    "systemctl disable " + psiUnit + ".service || true",
    "systemctl disable " + clockCapUnit + ".service || true",
    "nvidia-smi -rgc || true",
    "rm -f " + SYSTEMD_DIR + "/" + clockCapUnit + ".service",
    "rm -f " + SYSTEMD_DIR + "/" + psiUnit + ".service",
    "rm -f " + PSI_SCRIPT_PATH,
    "rmdir /usr/local/lib/gb10-stability 2>/dev/null || true",
    "systemctl daemon-reload",
    "echo gb10-stability-removed",
    "",
  ].join("\n");
}

/** The apply workflow's script path. */
export const INSTALL_SCRIPT = STAGING_DIR + "/install.sh";

/** The rollback workflow's script path. */
export const UNINSTALL_SCRIPT = STAGING_DIR + "/uninstall.sh";
