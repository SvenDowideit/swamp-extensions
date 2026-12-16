# @svendowideit/gb10-stability

**Mitigates [NVIDIA issue 1358](https://github.com/NVIDIA/open-gpu-kernel-modules/issues/1358)** —
the silent whole-host wedge on GB10. The allocator failure it logs is explained
by [issue 1561](https://github.com/NVIDIA/open-gpu-kernel-modules/issues/1561),
order-9 block starvation.

Diagnose a GB10 unified-memory host's GPU freezes, name the failure class, and
report the mitigations it is missing.

## What it does

GB10 hosts (DGX Spark, Dell Pro Max GB10, Gigabyte AI TOP ATOM, ASUS GX10) can
wedge so hard that the kernel never panics, the OOM killer never fires, and
the machine needs a physical power cycle. "The GPU froze" is not a diagnosis:
several distinct faults produce the same outward symptom and have different
fixes. This model separates them.

It reads the **current boot and the one before it**, because a silent wedge
ends the journal - the evidence lives at the end of the previous boot, not in
the boot now running.


## Install

```bash
swamp extension pull @svendowideit/gb10-stability
```

## Configuration

Global arguments, set at creation with --global-arg key=value.

| Argument | Default | Meaning |
| --- | --- | --- |
| clockCapMhz | 0 | SM clock cap; 0 derives 70 percent of clocks.max.sm |
| clockCapUnit | gb10-clock-cap | systemd unit name for the persisted cap |
| psiUnit | gb10-psi-watchdog | systemd unit name for the PSI watchdog |
| psiThresholdPercent | 10 | memory PSI full avg10 that counts as a stall |
| psiSustainSec | 180 | seconds of sustained stall before acting |
| alertModel | empty | notify model instance; empty means no alert |
| issueRepo | NVIDIA/open-gpu-kernel-modules | repository to watch |
| issueNumbers | 1358, 1561 | issues to watch |
| sudoModel | sudo-default | model used for privileged writes |
| dryRun | false | plan rather than apply |
| lookbackHours | 48 | journal scan window, in hours |

## Setup

Run setup once after creating the model. It resolves the configuration,
writes it to the durable `config` resource, and reports which elevation route
@svendowideit/sudo has already proved, so you are not asked for something the
host already knows.

    swamp behavior run gb10 setup

Setup reads the stored `config` back on every run and reuses it: re-running
reports what is already set rather than asking again, and the sudo route is
read from the existing probe data instead of being re-probed.

Configuration is cumulative rather than all-or-nothing. A partial config is
persisted, and each protection enables progressively as its values arrive: the
PSI watchdog works on the defaults alone, while the clock cap follows the
host's own `clocks.max.sm` (70 percent of it, or 2100 MHz when no GPU reports
one).

Verify the recorded config before applying, and treat a failure as blocking:

    swamp data get gb10 config --json

`sudoRouteProven: false` means no elevation route has been proved yet. Setup
records that rather than guessing one, and the apply workflow is where the sudo
extension states why it cannot proceed. For the host itself the reality check
is `diagnose`: it reports what the last boot actually logged, not what the
configuration intends.

## Examples

Create the model once, then run methods against it.

    swamp model create @svendowideit/gb10-stability gb10

Resolve and persist the configuration, and see which elevation route sudo has
already proved. Run this once after creating the model: it reads the stored
config back, so a second run reports what is set instead of asking again.

    swamp behavior run gb10 setup

Classify the host. Run this first on any machine that has frozen: it writes
what class of fault it is hitting and which protections are missing.

    swamp behavior run gb10 diagnose

Compare against the previous diagnosis. The verdict is baseline on the first
run, then improved, regressed or unchanged as the count of high-severity gaps
moves - which is what tells you a mitigation helped, rather than whether the
box happens to be up right now.

    swamp behavior run gb10 status

Apply the protection. The mitigate method renders both units and the install
script into a staging dir on the host; the workflow's sudo step installs,
enables and starts them, so a wedged host reboots itself instead of needing a
power cycle. A model method cannot elevate under worker remote execution, which
is why the split exists.

    swamp workflow run @svendowideit/gb10-stability-apply

Undo it with the rollback workflow, which also resets the GPU clock range:

    swamp workflow run @svendowideit/gb10-stability-rollback

Watch the upstream issues. The verdict is baseline the first time, then
new-information when comments were added or an issue changed state. If nothing
could be read (no gh, or not signed in) the verdict is incomplete and the
`unread` list names the issues, rather than reporting a quiet day.

    swamp behavior run gb10 watch

Read the results back as data:

    swamp data get gb10 diagnosis --json
    swamp data get gb10 issues --json

## Upgrade

Update the extension, then run the upgrade workflow. The same command installs
when nothing is on the host and upgrades when it is: it re-renders both units,
reinstalls them and restarts the services, so what runs matches the installed
version. It is idempotent, it asks nothing, and a host that is already current
is a no-op.

```bash
# fetch the new version, so the units rendered below are the ones it ships
swamp extension update @svendowideit/gb10-stability
# then reconcile this host's units and services to that version
swamp workflow run @svendowideit/gb10-stability-upgrade
```

Upgrade is apply under a name that says what you mean, so the two cannot
drift apart.

## Details

### The failure classes

The order matters: the first matching class wins.

  silent-wedge      the journal stops after NVRM NV_ERR_NO_MEMORY with no OOM
                    kill and no panic. NVIDIA issue 1358.
  global-oom-sweep  the kernel OOM killer fired instead. Recoverable, but it
                    kills unrelated services. Outranks the wedge because the
                    outcome is materially different.
  gsp-reset         Xid 120 or 154 was logged: the GPU firmware crashed.
  rcu-stall         an RCU stall was logged.
  reclaim-livelock  memory PSI full avg10 stayed at or above the threshold
                    for the sustain window.
  power-path        the journal stopped with no fault evidence at all, which
                    can be the power path rather than the GPU.
  unknown           the previous boot's journal could not be read at all, so no
                    class can be ruled in or out. It is reported as a high gap,
                    so "nothing found" is never passed off as "nothing wrong".

### The PSI watchdog

WatchdogSec is the loop's liveness timeout - three sampling intervals, not a
second sustain window. It used to be sustain+interval, which quietly doubled
the wall clock: the last heartbeat is sent at sustain-interval, so the host
actually rebooted 2*sustain after stall onset. On a GB10 the kernel OOM killer
arrives at 240-311 s, so the default psiSustainSec is 180 and the reboot lands
around 360 s.

The script appends every decision to /var/log/gb10-stability/psi-watchdog.log
and fsyncs it, because journald dies early in the stall and
FailureAction=reboot-immediate leaves no clean-shutdown record. That file is
the only evidence of why the host rebooted itself, so rollback deliberately
keeps it.

Three conditions withhold the heartbeat: sustained PSI at or above the
threshold for the sustain window; an accumulator that decays (a sample below
the threshold halves it) instead of resetting, so flapping pressure still adds
up; and any increase in the kernel's own oom_kill counter from /proc/vmstat,
which fires immediately - once the OOM killer has acted on a unified-memory
host it is already evicting unrelated processes.

### The earlyoom guard

The kernel OOM killer cannot see the GPU-side allocations on a GB10, so it
scores processes by a resident set that is nearly empty for the two that
actually hold the memory. On the reference host it killed Xorg, gnome-shell and
mutter while both model servers kept their ~110 GiB.

mitigate now stages an `earlyoom.service` drop-in that overrides the distro
`ExecStart` with a policy chosen from that evidence: SIGTERM at 5 percent free,
SIGKILL at 2 GB free, `--avoid` for Xorg, Xwayland, gnome-shell, mutter, gdm,
sshd, systemd-journald and herdr-core, `--prefer` for tensorfold-native,
llama-server and ollama, `--syslog` and an hourly report so a quiet host still
leaves a trail.

The package is never installed automatically. The drop-in is staged regardless,
so `apt-get install -y earlyoom` activates it with no second run; when the
binary is absent the install step says so and leaves the unit alone. Rollback
removes only the drop-in and leaves the distro unit as it found it.

### Methods

  setup      resolve and persist this host's configuration and proved route
  diagnose   classify this boot and the previous one, and list the gaps
  status     re-diagnose and compare against the stored diagnosis
  mitigate   stage the units and the install script on this host
  rollback   stage the teardown script on this host
  watch      poll the upstream issues and diff against the last run
  draftIssueUpdate  compose an issue comment from the stored diagnosis

### Workflows

  @svendowideit/gb10-stability-apply     stage, then install and start both units
  @svendowideit/gb10-stability-rollback  stage, then stop, remove and reset the cap
  @svendowideit/gb10-stability-upgrade   apply under a name that says install-or-upgrade

### Data

  config      the resolved configuration and the elevation route in use
  diagnosis   signature, evidence counts, posture, gaps, suggested cap
  status      verdict, current and previous signature and high-gap count
  mitigation  the commands that would add the missing protection
  issues      per-issue state, comment count, what changed, and which could not be read
  draft       a composed issue comment, built from the diagnosis

### How it reads the host

It shells out, because a host's kernel log, GPU clock state and unit state have
no swamp primitive: journalctl for this boot and the one before it, nvidia-smi
for clocks.max.sm, systemctl for the runtime watchdog and earlyoom, the gh CLI
for the issue watch, and plain file reads for /proc/pressure/memory,
/proc/buddyinfo, /proc/sys/kernel/panic, /proc/sys/kernel/hung_task_panic and
/sys/kernel/mm/transparent_hugepage/enabled. Every argument is a literal in the
source - no shell, no interpolation - and diagnose, status and watch change
nothing on the host.

### Known limitations

  - Applying needs an elevation route that @svendowideit/sudo can find. If
    none is granted, the workflow's install step fails and says so; nothing is
    half-installed.
  - Verified on a real GB10 (Gigabyte AI TOP ATOM, driver 580.196.07): diagnose
    read the host journal and classified silent-wedge; the apply workflow,
    placed on that host's worker, installed both units, nvidia-smi set the
    clock range on GPU 0000000F:01:00.0, the PSI watchdog reached active (so
    its Type=notify handshake works), and rollback removed both units.
  - alertModel is accepted and stored, but no notification is sent yet.
  - reclaim-livelock uses the 300-second PSI average, so it describes the
    last five minutes rather than an arbitrary past window.
  - The clock cap is read back from the unit file this model would write, so
    a cap applied by other means reports as uncapped.


