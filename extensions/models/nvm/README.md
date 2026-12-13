# @svendowideit/nvm

Install nvm, then keep exactly the Node.js versions you declare installed and
current — on Linux, macOS and Windows, from one model.

Node.js version management is two unrelated projects: [nvm](https://github.com/nvm-sh/nvm)
(a shell script for Linux/macOS) and [NVM for Windows](https://github.com/nvm-windows/nvm),
which was fully rewritten as v2 (signed installer, `nvm.exe`, shim or link
mode). This extension drives both behind one surface, so a workflow is written
once and runs on every machine.

## What it does

- **Installs and upgrades the manager itself.** On Linux/macOS a pinned git
  checkout of `nvm-sh/nvm` plus one marked block in the shell rc file; on
  Windows the signed NVM for Windows v2 community installer, run silently.
  Idempotent: an already-current manager is reported as `unchanged`, not
  reinstalled.
- **Declares Node.js versions, not commands.** `specs=[lts,22]` means "the
  newest LTS and the newest 22.x, kept current". Specs are resolved against the
  Node.js release index before nvm is invoked, so `lts`/`22`/`lts/iron`/
  `v22.22.2` mean the same thing on both platforms, each run reports the LTS
  codename and release date, an upgrade is a version comparison, and a typo
  fails before anything is downloaded.
- **One fan-out run.** `sync` installs every requested version in a single
  call — one lock, one record, one state snapshot — and never re-downloads a
  version that is already present.
- **Safe by default.** Pruning is opt-in and never removes the default
  version; `uninstall` takes exact versions only, so a series cannot be removed
  by accident; `sync --dryRun` reports the plan without touching the machine.
- **Evidence.** Every run writes swamp data: what is installed, what the
  manager is, the exact nvm command and its output tail, what was pruned, and
  what is available upstream.

## Install

```sh
swamp extension pull @svendowideit/nvm
```

The pull brings the model, the shared helpers, the bundled workflow and the
tests. No other swamp extension is required.

## Configuration

### Workflow inputs (`@svendowideit/nvm-install`)

| Input | Type | Default | Meaning |
| --- | --- | --- | --- |
| `specs` | array | `[lts]` | Node.js versions to install and keep current: `lts`, `lts/<name>`, `latest`, `22`, `22.5`, `v22.22.2`. On the command line pass it as JSON: `--input 'specs:json=["lts","22"]'` |
| `defaultSpec` | string | `lts` | Spec to make the default afterwards; empty leaves the current default alone |
| `prune` | boolean | `false` | Uninstall installed versions the specs no longer cover (never the default) |
| `force` | boolean | `false` | Reinstall versions that are present, and re-upgrade nvm |
| `dryRun` | boolean | `false` | Resolve and report only; run no nvm command |
| `writeShellConfig` | boolean | `true` | Maintain the marked nvm block in the shell rc file(s) on Linux/macOS; `false` leaves them alone |
| `nvmDir` | string | `''` | Where nvm lives; empty uses the platform default |
| `nvmVersion` | string | `''` | nvm version on Linux/macOS; empty uses the newest tag |
| `windowsVersion` | string | `''` | NVM for Windows version; empty uses the newest release |

### Model global arguments (`@svendowideit/nvm`)

| Argument | Default | Meaning |
| --- | --- | --- |
| `os` | `''` | Override platform detection (`linux`, `darwin`, `windows`) to inspect another platform's plan |
| `nvmDir` | `''` | nvm directory; empty = `$NVM_DIR`, else `~/.nvm` (`%LOCALAPPDATA%\Author Software\nvm` on Windows) |
| `shellPath` | `bash` | Shell used to source `nvm.sh` and run nvm (POSIX only) |
| `writeShellConfig` | `true` | Maintain the marked block in the shell rc file(s) |
| `profileFiles` | `[]` | rc files to maintain; empty picks `~/.zshrc` for zsh, `~/.bashrc` otherwise |
| `nvmRepo` | `https://github.com/nvm-sh/nvm.git` | Git repository the POSIX nvm is cloned from |
| `nvmVersion` | `''` | nvm version to install (POSIX); empty = newest tag from `git ls-remote` |
| `windowsRepo` | `nvm-windows/nvm` | Repository publishing the NVM for Windows installer |
| `windowsVersion` | `''` | NVM for Windows version; empty = newest release |
| `officialNode` | `adopt` | What the Windows installer does with an official Node.js install (`adopt` or `drop`) |
| `allowDegradedAcls` | `true` | Pass `/ALLOWDEGRADEDACLS=1` so a silent Windows install finishes when storage ACLs cannot be hardened |
| `indexUrl` | `https://nodejs.org/dist/index.json` | Node.js release index used to resolve specs |
| `indexTtlMinutes` | `60` | Reuse the cached index for this long (`0` always refetches) |
| `cacheDir` | `~/.swamp/nvm` | Cached release index and downloaded Windows installer |
| `githubToken` | `''` | Token for the GitHub releases API; empty uses `GITHUB_TOKEN` / `GH_TOKEN` |

### Method arguments

| Method | Arguments |
| --- | --- |
| `status` | `refreshRemote` (boolean, `false`) — also report the newest nvm release and Node.js LTS |
| `install` | `version` (string, `''`), `force` (boolean, `false`), `writeShellConfig` (boolean, inherited) |
| `resolve` | `specs` (array, `[lts]`), `refresh` (boolean, `false`) |
| `sync` | `specs` (array, required), `setDefault` (string, `''`), `prune` (boolean, `false`), `force` (boolean, `false`), `refresh` (boolean, `false`), `dryRun` (boolean, `false`) |
| `use` | `spec` (string, `lts`) |
| `uninstall` | `versions` (array of exact versions, required), `force` (boolean, `false`) |
| `shell` | `apply` (boolean, `true`), `files` (array, `[]`) |

## Examples

```sh
# The whole loop on a new machine: install nvm, install the newest LTS, make it
# the default. Re-running later only upgrades; nothing is re-downloaded.
swamp workflow run @svendowideit/nvm-install

# Track two series and keep both current on every run. Array inputs go in as
# JSON on the command line.
swamp workflow run @svendowideit/nvm-install \
  --input 'specs:json=["lts","22"]' --input defaultSpec=lts

# Report the plan for a stricter set, changing nothing.
swamp workflow run @svendowideit/nvm-install \
  --input 'specs:json=["lts","20"]' --input dryRun=true

# What does this machine have, and what is available?
swamp behavior run nvm status --input refreshRemote=true

# Resolve specs offline-style (index cached) without touching nvm.
swamp behavior run nvm resolve \
  --input 'specs:json=["lts","lts/iron","22.5"]'

# Make the newest 22.x the default (installed first if it is missing).
swamp behavior run nvm use --input spec=22

# Remove one exact version. Add --input force=true to remove the default.
swamp behavior run nvm uninstall \
  --input 'versions:json=["18.20.8"]'

# Pin nvm itself to a known release instead of the newest tag.
swamp behavior run nvm install --input version=0.42.0

# Preview the shell block without editing any rc file.
swamp behavior run nvm shell --input apply=false
```

## Upgrade

Two things can be out of date: the extension itself, and what it put on the
machine. Upgrading is one idempotent run each:

```sh
# Refresh the pulled model, workflow and bundled files.
swamp extension update

# Upgrade nvm (or NVM for Windows) to the newest release and move every
# tracked series to the newest release in that series.
swamp workflow run @svendowideit/nvm-install \
  --input 'specs:json=["lts","22"]'
```

There is no separate upgrade workflow on purpose: `install` + `sync` already
converge (they install what is missing, upgrade what is behind, and touch
nothing that is current), so a second workflow would be the same steps under a
second name. An existing install is upgraded by re-running the workflow that
created it.

## Details

### Model `@svendowideit/nvm`

One model, both platforms. Which manager it drives is decided from the host
(`Deno.build.os`) and can be overridden with the `os` global argument, which is
how a Linux machine can report a Windows or macOS plan without running it.

| Method | What it does |
| --- | --- |
| `status` | Writes the `state` snapshot: manager installed/version/dir, installed Node.js versions, the default, whether the shell is wired, and (with `refreshRemote`) the newest nvm release and Node.js LTS. Read-only. |
| `install` | Installs or upgrades the manager, then maintains the shell block on POSIX. Writes `nvmInstall` and refreshes `state`. |
| `resolve` | Resolves specs against the release index into concrete versions with LTS codename and date. Writes `resolved`. |
| `sync` | The fan-out: resolves every spec, installs the missing/newer versions, optionally sets the default and prunes. Writes one `node` record per version, plus `sync` and `state`. |
| `use` | Makes one spec the default, installing it first if needed. POSIX sets the `default` alias; Windows runs `nvm use`, which also switches the active shim. |
| `uninstall` | Removes exact versions with `nvm uninstall`. Refuses the default unless `force`; reports versions that are not installed as `absent`. |
| `shell` | Writes (or previews with `apply=false`) the marked block in the shell rc file(s). |

### Resources

| Resource | Contents |
| --- | --- |
| `state` | One snapshot of the host: platform, manager, installed versions, default, notes. |
| `nvmInstall` | Manager install/upgrade outcome: action, version before/after, commands, installer path and SHA-256 (Windows), rc files touched. |
| `resolved` | Specs resolved to releases with LTS codename and date, plus the newest release and LTS in the index. |
| `node` | One Node.js version action (`installed`, `already-present`, `reinstalled`, `default`, `pruned`, `would-install`, `failed`, `absent`, `skipped-default`) with the exact command and its output tail. |
| `sync` | One sync run: specs, resolutions, installed, already present, pruned, default, errors, log. |
| `shellConfig` | The maintained shell block and what happened to each rc file. |

### How each platform is handled

**Linux and macOS.** nvm is a shell function, not a binary, so it cannot be
executed directly: the model runs `bash -c` (configurable via `shellPath`) with
`NVM_DIR` exported and `nvm.sh` sourced with `--no-use`, so an install never
silently switches the caller's version. Installs are pinned git tags
(`git clone --depth 1 --branch v0.42.0`), upgrades fetch and check out the tag,
and the installed version is read from the checkout's `package.json` (falling
back to `git describe`) rather than by parsing `nvm --version`. Installed
versions are read from `<nvmDir>/versions/node/v*` and the default from
`<nvmDir>/alias/default`, which is why `status` costs no subprocess and no
network.

**Windows.** NVM for Windows v2 is a real executable, so commands run directly:
`nvm install`, `nvm use`, `nvm uninstall`, `nvm list`, `nvm env --json`,
`nvm default`. The installer is the signed community Inno Setup package
(`nvm-<version>-x64-setup.exe` or `-arm64-setup.exe`), run with
`/VERYSILENT /SUPPRESSMSGBOXES /NORESTART` plus `/OFFICIALNODE=adopt|drop` and
`/ALLOWDEGRADEDACLS=1`; `/DIR` is deliberately never passed, because the
community installer ignores it and stops with NVM4100. State comes from
`nvm env --json` (install root, active version, mode) with `nvm list` and the
filesystem as fallbacks, since the JSON report's section names are prose.

**Both.** A spec is resolved to an exact version here before any manager is
called, so `lts` and `22` behave identically everywhere and a wrong spec fails
before a download. `sync` compares installed versions with `compareVersions`
and skips what is already there, so a scheduled run is a no-op when nothing
changed.

### Upgrading an existing install

See [Upgrade](#upgrade) above: `swamp extension update` refreshes the pulled
copy, and re-running the install workflow upgrades nvm and every tracked Node.js
series. The model's `upgrades` entry migrates existing model instances
automatically on the next method run, and nothing on the host is rebuilt by an
extension upgrade — nvm and Node.js versions are only touched when a method asks
for them.

### Tests

```sh
~/.swamp/deno/deno test --allow-all extensions/models/nvm/
```

`nvm_shared_test.ts` covers the pure helpers (platform detection, path rules,
version comparison, spec resolution against a fixture index, shell-block
replacement, Windows output parsing, installer argv). `nvm_test.ts` covers the
declared surface, the upgrade chain, schema-valid state snapshots for both
platforms, and the validation that refuses a destructive or ambiguous call
before it does anything. `nvm_methods_test.ts` drives the real `install`,
`sync`, `use` and `uninstall` methods against a temp `nvmDir` with `git` and
`bash` mocked, so the argv nvm is handed, the records written, idempotency,
failure reporting, prune safety and the default-version guard are all asserted
— every fixture directory is removed in a `finally`. No test touches the
network or the real `~/.nvm`.

No example needs a placeholder: every command above is complete as written.

