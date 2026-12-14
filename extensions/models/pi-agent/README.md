# @svendowideit/pi-agent

Install, update and theme the [pi](https://pi.dev) coding agent from swamp, on
whichever machine swamp is running on.

## What it does

| Method | What it does |
| --- | --- |
| `plan` | read-only: what install and installTheme would do |
| `install` | run pi's own installer, then verify the version pi reports |
| `update` | move an installed pi with pi's own updater |
| `installTheme` | write the bundled theme and select it if none is chosen |
| `setTheme` | select a theme that is already installed |
| `status` | read-only report of pi, its agent directory and its theme |
| `verifyProviders` | **call every configured provider once** and report which answered, with the message pi gave for each failure |

`verifyProviders` exists because a configured provider is not a working one. It
reads `models.json`, makes one real request per provider through pi, and passes a
provider only when an answer arrives. It never inspects a credential variable: a
set variable proves nothing, only the call does. Every provider gets its own
deadline, `timedOut` is reported separately from a refusal, and a `models` map
lets a run name the model you actually use instead of a provider's first entry.


- `plan` — read-only. Reports which pi is installed and its version, whether the
  agent directory exists, which theme is selected, and exactly what `install`
  and `installTheme` would change.
- `install` — runs pi's own installer (`https://pi.dev/install.sh`), written to a
  temporary file first and sanity-checked, then **verifies `pi --version`** rather
  than trusting the installer's exit code. Idempotent: an installed pi short
  circuits unless `force=true`.
- `update` — moves an installed pi with pi's own `pi update`, then reads the
  version back before and after.
- `installTheme` — writes the bundled `themes/borland-modern-blue.json` into
  `<agentDir>/themes/` and selects it **only when no theme is chosen yet**,
  preserving every other `settings.json` key.
- `setTheme` — selects a theme file already on disk.
- `status` — read-only report of pi, the agent directory and the theme.

Prefer this over a `curl | sh`: the installer is fetched to a file, checked, and
executed as one argv, so the exact command appears in the run report.

## Install

```sh
swamp extension pull @svendowideit/pi-agent
```

## Configuration

Global arguments (set with `--global-arg` at create, or override per call with
`--input`):

| argument | meaning | default |
| --- | --- | --- |
| `piBin` | pi executable to run and verify | `pi` |
| `agentDir` | pi agent directory | `~/.pi/agent` |
| `installerUrl` | pi's own installer | `https://pi.dev/install.sh` |
| `theme` | bundled theme id | `borland-modern-blue` |

Method arguments: `install` takes `force`, `piBin`, `agentDir`,
`installerUrl`; `installTheme` and `setTheme` take `theme`, `force`,
`agentDir`; `update` takes `piBin`, `agentDir`; `plan` and `status` take nothing
of their own.

## Examples

```sh
# What is here, and what would a run change? Safe first, touches nothing.
swamp behavior run pi-agent plan

# Install pi, then verify the version it reports. Re-running downloads nothing.
swamp behavior run pi-agent install

# Upgrade an existing install through pi's own updater.
swamp behavior run pi-agent update

# Write the bundled Borland theme. A theme you already chose is left alone;
# force=true switches to it anyway.
swamp behavior run pi-agent installTheme

# Report the installed binary, agent directory and selected theme.
swamp behavior run pi-agent status
```

## Details

The extension ships one model, `@svendowideit/pi-agent`, and the theme file
`themes/borland-modern-blue.json` (the Borland Modern Blue palette, `appearance:
dark`, `$schema: https://pi.dev/schemas/theme.schema.json`).

Methods: `plan`, `install`, `update`, `installTheme`, `setTheme`, `status`.

Behaviour worth knowing:

- pi is installed by pi's own installer, not by npm, because the installer
  vendors the pinned node runtime pi requires. On a host whose PATH `node` is
  older than pi's minimum (v14 on a stock Ubuntu image, for instance) the npm
  route produces a `pi` whose shebang resolves to that old node; the installer
  does not.
- `install` throws if the download does not look like pi's installer, if the
  installer exits non-zero, or if `pi --version` still reports nothing
  afterwards — the last one catches the common "installed, but its bin directory
  is not on PATH" case.
- `installTheme` never replaces a theme the person selected. `force=true` is the
  only way to switch.
- `update` refuses to run when pi is absent, pointing at `install` instead.
- The model writes no swamp resources in this release: it reports through its
  run log. A `state` resource is the natural next addition.

## Licence

MIT. See `LICENSE.txt`.

