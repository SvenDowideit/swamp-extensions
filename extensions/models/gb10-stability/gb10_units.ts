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
 * WatchdogSec is a heartbeat-liveness timeout (three sampling intervals), not
 * a second sustain window. It used to be sustain+interval, which silently
 * doubled the wall clock from stall onset to reboot: the last heartbeat is
 * sent at sustain-interval and the reboot lands WatchdogSec after that, so the
 * host actually rebooted at 2*sustain. On a GB10 the kernel OOM killer reached
 * the host at 240-311 s of sustained stall, well inside the old window.
 *
 * @module
 */

export const SYSTEMD_DIR = "/etc/systemd/system";
export const PSI_SCRIPT_PATH = "/usr/local/lib/gb10-stability/psi-watchdog.sh";
export const PSI_LOG_DIR = "/var/log/gb10-stability";
export const PSI_LOG_PATH = PSI_LOG_DIR + "/psi-watchdog.log";
export const EARLYOOM_UNIT = "earlyoom";
export const EARLYOOM_DROPIN_DIR = SYSTEMD_DIR + "/" + EARLYOOM_UNIT +
  ".service.d";
export const EARLYOOM_DROPIN_PATH = EARLYOOM_DROPIN_DIR +
  "/10-gb10-stability.conf";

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
  psiLogDir: string;
  psiLogPath: string;
  earlyoomDropInDir: string;
  earlyoomDropInPath: string;
  earlyoomDropIn: string;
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

/**
 * The POSIX sh loop that withholds the heartbeat under sustained PSI.
 *
 * Three properties matter and each is a bug this loop used to have:
 *
 *   1. Every decision is appended to LOG and fsynced. journald is among the
 *      first casualties of the stall and reboot-immediate leaves no clean
 *      shutdown record, so a journal-only logger leaves no evidence at all.
 *   2. A sample below the threshold halves the accumulator instead of clearing
 *      it. Sustained pressure does flap, and a hard reset let a host stall
 *      indefinitely without ever reaching the sustain window.
 *   3. The kernel's own oom_kill counter is a second, immediate trigger. Once
 *      the OOM killer has fired on a unified-memory host it is already
 *      evicting unrelated processes, so waiting out the sustain window cannot
 *      help.
 */
export function psiScriptText(logPath: string = PSI_LOG_PATH): string {
  return [
    "#!/bin/sh",
    "# gb10-stability: memory-PSI recovery watchdog.",
    "# Withhold the systemd watchdog heartbeat while the memory stall is",
    "# sustained, so WatchdogSec fires and FailureAction=reboot-immediate",
    "# resets a wedged host.",
    "#",
    "# Every decision is also appended to LOG and fsynced: journald dies early",
    "# in the stall and reboot-immediate leaves no clean-shutdown record.",
    "set -u",
    'THRESHOLD="$1"',
    'SUSTAIN="$2"',
    'INTERVAL="$3"',
    'LOG="${4:-' + logPath + '}"',
    "above=0",
    "oom_seen=0",
    "",
    "log() {",
    '  printf \'%s %s\\n\' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >> "$LOG" 2>/dev/null',
    "  sync",
    "}",
    "",
    "oom_kills() {",
    "  n=$(grep -m1 '^oom_kill ' /proc/vmstat 2>/dev/null | cut -d' ' -f2)",
    '  [ -z "$n" ] && n=0',
    "  printf '%s' \"$n\"",
    "}",
    "",
    'mkdir -p "${LOG%/*}" 2>/dev/null || true',
    "oom_seen=$(oom_kills)",
    'log "start threshold=$THRESHOLD sustain=$SUSTAIN interval=$INTERVAL pid=$$ oom_kill=$oom_seen log=$LOG"',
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
    "  oom=$(oom_kills)",
    '  if [ "$oom" -gt "$oom_seen" ] 2>/dev/null; then',
    '    log "oom_kill rose $oom_seen -> $oom: withholding heartbeat now (psi full avg10=$avg10)"',
    '    oom_seen="$oom"',
    "    above=$SUSTAIN",
    "  fi",
    '  if [ "$int" -ge "$THRESHOLD" ]; then',
    "    above=$((above + INTERVAL))",
    '    echo "psi full avg10=$avg10 sustained $above s"',
    '    log "psi full avg10=$avg10 sustained ${above}s oom_kill=$oom"',
    "  else",
    '    if [ "$above" -gt 0 ]; then',
    "      above=$((above / 2))",
    '      [ "$above" -lt "$INTERVAL" ] && above=0',
    "    fi",
    "  fi",
    '  if [ "$above" -lt "$SUSTAIN" ]; then',
    "    systemd-notify WATCHDOG=1 || true",
    "  else",
    '    echo "psi full avg10=$avg10 sustained $above s: withholding heartbeat"',
    '    log "WITHHOLDING heartbeat: psi full avg10=$avg10 sustained ${above}s oom_kill=$oom"',
    "    sync",
    "  fi",
    '  sleep "$INTERVAL"',
    "done",
    "",
  ].join("\n");
}

/**
 * The Type=notify unit that runs the PSI watchdog script.
 *
 * WatchdogSec is the loop's liveness timeout, so it must exceed one sampling
 * interval without being generous: every second here is a second the host
 * stays wedged after the decision to reboot was already made.
 */
export function psiUnitText(
  scriptPath: string,
  threshold: number,
  sustainSec: number,
  intervalSec: number,
  watchdogSec: number,
  logPath: string = PSI_LOG_PATH,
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
    String(sustainSec) + " " + String(intervalSec) + " " + logPath,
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
 * The watchdog timeout is three sampling intervals: a single missed sample
 * cannot trip a reboot, but a genuinely stuck sampler does, and the reboot
 * lands as soon as the sustain decision is made rather than a whole sustain
 * window later.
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
      opts.intervalSec * 3,
    ),
    psiScriptPath: PSI_SCRIPT_PATH,
    psiScript: psiScriptText(),
    psiLogDir: PSI_LOG_DIR,
    psiLogPath: PSI_LOG_PATH,
    earlyoomDropInDir: EARLYOOM_DROPIN_DIR,
    earlyoomDropInPath: EARLYOOM_DROPIN_PATH,
    earlyoomDropIn: earlyoomDropInText(),
  };
}

/**
 * The earlyoom policy drop-in.
 *
 * The kernel OOM killer cannot see the GPU-side allocations on a GB10 (see
 * the accounting gap in issue 1358), so it scores processes by a resident set
 * that is almost empty for the processes that actually hold the memory. On the
 * reference host it killed Xorg, gnome-shell and mutter while the two model
 * servers kept their ~110 GiB. earlyoom acts earlier, from /proc/meminfo, and
 * can be told which processes to spare and which to prefer.
 *
 *   -m 5        SIGTERM at 5 percent free
 *   -M 2000000  SIGKILL at 2 GB free, leaving the kernel room to finish the
 *               kill and systemd room to record it
 *   -r 3600     hourly report, so a quiet host still leaves a trail
 *   --syslog    decisions go to the journal
 *   --avoid     the session, the shell and the agent, which is what the
 *               kernel killed on the reference host
 *   --prefer    the processes holding the unified pool, which is what should
 *               be reclaimed first
 */
export function earlyoomDropInText(): string {
  const avoid =
    "(^|/)(Xorg|Xwayland|gnome-shell|mutter|gdm|gdm3|sshd|systemd-journald|herdr-core)$";
  const prefer = "(^|/)(tensorfold-native|llama-server|ollama)$";
  return [
    "[Unit]",
    "Description=gb10-stability earlyoom policy (unified-memory host)",
    "Documentation=https://github.com/NVIDIA/open-gpu-kernel-modules/issues/1358",
    "",
    "[Service]",
    "# Reset the distro ExecStart so the policy does not depend on how that",
    "# package's unit happens to parse /etc/default/earlyoom.",
    "ExecStart=",
    "ExecStart=/usr/bin/earlyoom -m 5 -M 2000000 -r 3600 --syslog " +
    "--avoid '" + avoid + "' --prefer '" + prefer + "'",
    "",
  ].join("\n");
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
      operation: "ensureDirectory",
      args: { path: u.psiLogDir, mode: "0755" },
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
    {
      operation: "ensureDirectory",
      args: { path: u.earlyoomDropInDir, mode: "0755" },
    },
    {
      operation: "installFile",
      args: {
        src: stagingDir + "/earlyoom.conf",
        dest: u.earlyoomDropInPath,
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
    "install -d -m 0755 " + PSI_LOG_DIR,
    "install -D -m 0755 " + s + "/psi-watchdog.sh " +
    PSI_SCRIPT_PATH,
    "install -D -m 0644 " + s + "/clock-cap.service " +
    SYSTEMD_DIR + "/" + clockCapUnit + ".service",
    "install -D -m 0644 " + s + "/psi-watchdog.service " +
    SYSTEMD_DIR + "/" + psiUnit + ".service",
    "install -d -m 0755 " + EARLYOOM_DROPIN_DIR,
    "install -D -m 0644 " + s + "/earlyoom.conf " + EARLYOOM_DROPIN_PATH,
    "systemctl daemon-reload",
    "systemctl enable " + clockCapUnit + ".service || true",
    "systemctl restart " + clockCapUnit + ".service || true",
    "systemctl enable " + psiUnit + ".service",
    "systemctl restart " + psiUnit + ".service",
    "if command -v earlyoom >/dev/null 2>&1; then",
    "  systemctl enable " + EARLYOOM_UNIT + ".service || true",
    "  systemctl restart " + EARLYOOM_UNIT + ".service || true",
    "else",
    "  echo 'earlyoom not installed: policy staged, run apt-get install -y earlyoom to activate it'",
    "fi",
    "echo gb10-stability-installed",
    "",
  ].join("\n");
}

/**
 * The teardown script the rollback workflow runs through sudo.
 *
 * The watchdog log is deliberately left in place: it is the only record of why
 * a host rebooted itself, and a rollback is exactly when someone asks.
 */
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
    "rm -f " + EARLYOOM_DROPIN_PATH,
    "rmdir " + EARLYOOM_DROPIN_DIR + " 2>/dev/null || true",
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
