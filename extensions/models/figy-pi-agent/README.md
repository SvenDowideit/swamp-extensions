# @figy/pi-agent

Keep every machine's pi configuration identical: install and upgrade pi with
`@svendowideit/pi-agent`, sync the theme, and union the models and providers that
any pi in the fleet has configured, so an experiment on one machine reaches all of
them.

## What it does

pi stores three different things in its agent directory:

| file | what it holds | this extension |
| --- | --- | --- |
| `models.json` | providers, the models inside each, `modelOverrides` | reads, unions, writes |
| `settings.json` | theme choice and defaults | reads the theme, writes only the `theme` key |
| `auth.json` | `/login` credentials | reads provider **names** only, never writes it |

Methods:

- `survey` reads `models.json`, `settings.json` and the provider names in
  `auth.json` from the local host and from every requested herdr-core machine,
  writes one `host` row each, and writes the union to `config`.
- `plan` reports, per host, the providers and models it is missing against the
  union. Read-only.
- `sync` writes the union to every host whose file differs, keeps the previous
  file as `models.json.bak`, and — unless `themes=false` — copies the selected
  theme file and sets only the `theme` key in `settings.json`.
- `install` installs or upgrades pi on this host through
  `@svendowideit/pi-agent`, then installs and selects the theme.

Every cross-host byte goes through `@svendowideit/herdr-core`'s `file-read` and
`file-write`. Nothing here reimplements pi's installer, the theme file, or a
shell copy over ssh.

## Install

```sh
swamp extension pull @figy/pi-agent
```

## Configuration

Global arguments:

| Argument | Default | Meaning |
| --- | --- | --- |
| `herdrModel` | *(empty → newest instance)* | behaviour instance of `@svendowideit/herdr-core` used to reach other hosts |
| `piModel` | *(empty → newest instance)* | behaviour instance of `@svendowideit/pi-agent` that installs and themes pi |
| `agentDir` | *(empty → `~/.pi/agent`)* | pi agent directory |
| `remoteRepo` | *(empty → refuse)* | swamp repository on the other hosts, used to install pi there |
| `channel` | `beta` | release channel for that pull |
| `swampBin` | `swamp` | swamp executable on the other hosts |

Per-call arguments:

| Argument | Methods | Default | Meaning |
| --- | --- | --- | --- |
| `machines` | survey, plan, sync | `[]` | herdr-core machine names; the local host is always included |
| `allMachines` | survey, plan, sync | `false` | ask herdr-core for every machine it knows |
| `install` | sync | `true` | install pi through `pi-agent` on a host that has swamp but no pi |
| `repos` | sync | `{}` | per-machine swamp repository, when they differ |
| `themes` | sync | `true` | copy the theme file and its settings key |
| `verify` | sync | `true` | after writing, call every provider once and report which answered |
| `desired` | configure | *(required)* | JSON of providers and placements to enforce |
| `dryRun` | sync | `false` | report what would be written |
| `update` | install | `false` | upgrade an installed pi instead of installing |
| `force` | install | `false` | reinstall even when already current |
| `theme` | install | `true` | install and select the theme after installing |

## Examples

Create the definition once — the name must not collide with `pi-agent`, which is
`@svendowideit/pi-agent`'s instance:

```sh
swamp behavior create @figy/pi-agent pi-config
```

See what every host has before changing anything. Read-only, and the right first
run on a fleet you have not surveyed:

```sh
swamp behavior run pi-config survey --input allMachines=true
```

The change set. This is the command to read when a machine's `/model` list looks
wrong, because it names the provider and model each host is missing:

```sh
swamp behavior run pi-config plan --input allMachines=true
```

Apply it. Each host that differs is rewritten with a backup, and the theme
follows:

```sh
swamp behavior run pi-config sync --input allMachines=true
```

Preview the same run without writing, when you want to see the file list before a
fleet-wide write:

```sh
swamp behavior run pi-config sync --input allMachines=true --input dryRun=true
```

Install or upgrade pi on this host and theme it, without touching any other
host's models:

```sh
swamp behavior run pi-config install --input update=true
```

## Details

Model type `@figy/pi-agent`, version `2026.12.14.1`.

### Instance names are discovered, not assumed

A herdr-core instance is named after the pi session that drives it
(`herdr-core-pi-t1x-01a20665`, for example), so a fixed default name would be
wrong on every machine except the one it was written on. With `herdrModel` and
`piModel` left empty this extension asks the datastore for the newest instance of
that type and logs which one it picked; set the global argument when you want to
pin a specific instance. With no instance of the type at all the error names the
type and says to pull it, rather than calling `undefined`.

| Method | Data written |
| --- | --- |
| `survey` | one `host` per machine, plus `config` |
| `plan` | `plan` |
| `sync` | `sync` |
| `install` | `install` |

### How a conflict is decided

Sources are applied oldest first, so the newest `models.json` wins a conflicting
definition of the same `provider/model` and every loser is recorded in
`config.conflicts`. A provider or model that only one host has is unioned in, never
dropped. Local recency comes from the file's mtime; a remote host's comes from
herdr-core's `capturedAt`, and when neither is available the read order decides,
which is why `conflicts` is reported rather than silently trusted.

### The four states a host can be in

Every `host` row carries a `kind`, so "nothing to sync" is never ambiguous:

| kind | reachable | means | what to do |
| --- | --- | --- | --- |
| `models` | true | pi is there and has `models.json` | nothing, or `sync` it |
| `pi-no-models` | true | pi is installed, no custom models yet | `sync` fills it in |
| `no-pi` | true | the host answered, pi is not installed | install pi there; `sync` skips it |
| `unreachable` | false | the host did not answer | fix access; `error` has the reason |

`piInstalled` and `piVersion` back that up: presence is not guessed from `models.json`
but read from pi's own `install/current-version` marker and `settings.json`, so a
host that has pi with no custom models is distinguishable from one that has no pi
at all. `piVersion` is reported only where the marker was read — a host that
already has `models.json` proves pi is there, and every remote read costs a
nested run, so the marker is read only when it decides something. `sync` writes
nothing to a `no-pi` host, because a `models.json` there would configure a
program that does not exist.

Each file is read in its own `file-read` call on purpose: herdr-core loops the
paths and throws on the first failure, so asking for `models.json`,
`settings.json` and `auth.json` together reads nothing at all on a host that has
only one of them. Records are matched by **machine and path**, because every host
keeps its models at the same path and a path-only match reads whichever host
wrote last.

### A host with swamp but no pi is installed, not skipped

`sync` asks that host's own swamp to run `@svendowideit/pi-agent`: it pulls the
extension into that repository and runs its install workflow, then writes the
configuration in the same run. Two commands, both of which are the extension
that owns installing pi — nothing here reimplements the installer.

That needs to know where the repository is, which differs per host, so `repos`
carries it per machine and `remoteRepo` is the fallback for all of them. With
neither set the install fails with a message naming the fix rather than guessing
a path. A host with no swamp at all is out of scope: that is a decision for the
operator, not for this extension.

### A declared state the union must not undo

A union drifts towards whatever every host has, which is wrong when a model
belongs on one provider on purpose. `configure` applies a declared state over
the config on this host:

```sh
swamp behavior run pi-config configure \
  --input 'desired:json={"placements":[{"model":"Qwen4-35B-FP8","provider":"eieio-qwen4"}]}' \
  --input dryRun=true
```

A placement removes the model from every provider before inserting it on the
destination, so the old provider cannot keep a copy the union would resurrect.
A provider entry overwrites those fields and keeps the rest. A model nobody
carries is reported as missing rather than invented, and a destination no
provider declares is refused — a typo cannot silently delete a model.

### A synced config proves nothing until a provider answers

`sync` finishes by calling every provider in the union once, through
`@svendowideit/pi-agent`'s `verifyProviders`, and records `providersPassed`,
`providersFailed` and one row per provider with pi's own message for any that
fail. That check runs where pi runs — this host — because a call made anywhere
else would report a credential it cannot see as missing. A remote host is
verified there, and the report does not imply otherwise.

Set `verify=false` for a run that only edits files, or `timeoutMs` on the
pi-agent method when a model has to load before it answers.

### What it will not do

- **Copy credentials, or even read them elsewhere.** `auth.json` is read only on
  the local host, and only for provider names. Reading it on another host would
  make herdr-core store the file's text as swamp data, so that is deliberately
  not done and `authProviders` is empty for remote hosts. A host without an
  `/login` entry and without the provider's environment variable will list the
  model and fail to authenticate it.
- **Store a literal `apiKey` as data.** `redactConfig` masks anything that is not
  a `$VAR` or `!command` reference, so a report never carries a secret.
- **Rewrite `settings.json`.** Only the `theme` key is set; every other setting is
  read, merged and written back.
- **Install on a host with no swamp.** Installing pi on a `no-pi` host works
  only through that host's own swamp; a machine without swamp is reported, not
  guessed at.

### Extending it

All the logic that decides anything is pure and exported from `pi_sync.ts`:
`parseModelsJson`, `providerModels`, `mergeConfigs`, `dedupeConflicts`,
`diffConfig`, `isUpToDate`, `redactApiKey`, `redactConfig`, `authProviders`. The
host-touching half is `pi_sync_methods.ts`, where `extractFile` accepts the three
shapes herdr-core's `file-read` has written over its life. A new rule is a
test-sized change: add the function, the test, and the row.

```sh
~/.swamp/deno/deno test -A extensions/models/figy-pi-agent/
```

