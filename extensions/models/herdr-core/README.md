# @svendowideit/herdr-core

Give an agent hands and eyes in a herdr-core session that stays running:
terminals, files, commands, search, and the whole machine fleet, as swamp
methods and data instead of a shell process per action.

## What it does

`herdr-core` is the persistent runtime behind the Herdr desktop app. A
background server owns terminals, their programs, scrollback, files and a fleet
of other machines. This extension turns that runtime into swamp methods:

- observe: `status`, `terminals`, `read`, `wait`, `machines`
- drive: `run`, `send`, `keys`, `interrupt`, `kill`, `rm`, `put`
- files: `file-read`, `file-write`, `file-edit`, `file-edit-lines`
- processes: `exec`, `search`
- sessions: `label`, `pi-sessions`, `pi-resume`, `reload-sessions`
- fleet: `machine-add`, `machine-remove`
- tracing: `otel-status`

Every call records typed swamp data. One call can fan out over many targets,
taking the swamp lock once. The same session is visible in every Herdr client,
so a human can watch while the agent works.

Every method can export one OTLP/HTTP span. The endpoint, mesh and bearer token
come from `@svendowideit/otel-settings` when that contract is configured, then
from the standard OTEL environment. A missing or broken observability setup is
reported by `otel-status`, never raised by the method.

## Install

```sh
swamp extension pull @svendowideit/herdr-core
```

The `herdr-core` binary (or its `hc` alias) must be on PATH, or set `herdrBin`.
It is installed by `@svendowideit/herdr-app` and shared by every Herdr install
on the machine.

Optional: pull `@svendowideit/otel-settings` and render its contract if you
want the extension to discover the OTLP endpoint automatically:

```sh
swamp extension pull @svendowideit/otel-settings
swamp behavior run @svendowideit/otel-settings render otel
```

Without that contract, set `OTEL_EXPORTER_OTLP_ENDPOINT` (and optionally
`OTEL_EXPORTER_OTLP_TOKEN`) or `otelEndpoint` on the model.

## Configuration

| Global argument | Default | Meaning |
| --- | --- | --- |
| `herdrBin` | `herdr-core` | The binary or `hc` alias to run |
| `defaultCwd` | `""` | Working directory when a method does not give one |
| `defaultMachine` | `""` | herdr-core machine to target by default |
| `maxOutputBytes` | `200000` | Maximum output retained in data |
| `otelEnabled` | `true` | Export OTLP spans |
| `otelModel` | `otel` | `@svendowideit/otel-settings` model name |
| `otelVaultName` | `""` | Vault holding the OTLP bearer token |
| `otelTokenRef` | `OTEL_EXPORTER_OTLP_TOKEN` | Vault/environment key for the token |
| `otelEndpoint` | `""` | Explicit OTLP/HTTP traces endpoint |
| `otelMesh` | `""` | Preferred contract mesh; empty uses `defaultMesh` |
| `otelServiceName` | `swamp-herdr-core` | `service.name` for spans |
| `otelTimeoutMs` | `2500` | Maximum time for one span POST |
| `otelDebug` | `false` | Log the resolved endpoint and export errors |
| `eventLogEnabled` | `true` | Append one JSONL event per method for the Herdr activity panel |
| `eventLog` | `~/.local/state/swamp-agent-ide/events.jsonl` | Shared activity log read by the panel |

Per-call arguments:

| Method | Arguments |
| --- | --- |
| `status` | none |
| `terminals` | `all`, `machine`, `agent`, `cwd`, `state`, `label`, `detail` |
| `read` | `targets`, `machine`, `lines` |
| `run` | `argv`, `name`, `cwd`, `machine`, `labels`, `bg`, `keep`, `timeout` |
| `send` | `targets`, `machine`, `text`, `force`, `ifStatus`, `wait`, `timeout` |
| `keys` | `targets`, `machine`, `keys` |
| `interrupt`, `kill`, `rm` | `targets`, `machine` |
| `put` | `target`, `file`, `machine` |
| `wait` | `target`, `machine`, `output`, `children`, `timeout` |
| `exec` | `argv`, `machines`, `machine`, `cwd`, `env`, `timeout`, `stdin` |
| `file-read` | `paths`, `machine`, `cwd`, `offset`, `limit` |
| `file-write` | `path`, `content`, `machine`, `cwd` |
| `file-edit` | `path`, `edits` (each `{old,new}`), `machine`, `cwd` |
| `file-edit-lines` | `path`, `edits` (each `{startLine,endLine,lines,expectedLines}`), `machine`, `cwd`, `expectedHash` |
| `search` | `pattern`, `paths`, `globs`, `machine`, `cwd`, `caseSensitive`, `fixedStrings`, `hidden`, `noIgnore`, `maxResults` |
| `machines` | none |
| `machine-add` | `target`, `name`, `via`, `install`, `temporary` |
| `machine-remove` | `machine` |
| `otel-status` | `test` |
| `label` | `target`, `machine`, `labels` |
| `pi-sessions` | `all`, `machine`, `maxAgeDays` |
| `pi-resume` | `all`, `machine`, `maxAgeDays`, `dryRun`, `only` |
| `reload-sessions` | `agents`, `all`, `machine`, `dryRun`, `skipSelf` |
| `sample` | `all`, `machine`, `hotCpuPercent`, `hotRssBytes`, `hotIoBytesPerSecond` |

## Examples

Read the live session before choosing a target:

```sh
swamp behavior run @svendowideit/herdr-core terminals herdr-core \
  --input all=true --input agent=pi
```

This lists the terminals an agent can attach to or read, with the machine and
working directory already resolved.

Run a test in a terminal a human can watch, and wait for its exit code:

```sh
swamp behavior run @svendowideit/herdr-core run herdr-core \
  --input 'argv:json=["npm","test"]' \
  --input cwd="$PWD" \
  --input name=test-run
```

This replaces `npm test` in a throwaway shell with a real terminal that stays
alive, so the output is still there after the run.

Search a repository and replace one exact sentence:

```sh
swamp behavior run @svendowideit/herdr-core search herdr-core \
  --input pattern=agent-ide-control

swamp behavior run @svendowideit/herdr-core file-edit herdr-core \
  --input path=docs/notes.md \
  --input 'edits:json=[{"old":"old sentence","new":"new sentence"}]'
```

The search returns path/line/column evidence. The edit replaces exactly one
occurrence and writes the file atomically; if the old text is missing or
ambiguous, the call fails and the file is unchanged.

When the lines are already known, replace a line range instead of guessing at
exact text. `expectedLines` is the context the caller saw; if those lines have
moved, the call is refused rather than writing to the wrong place:

```sh
swamp behavior run @svendowideit/herdr-core file-edit-lines herdr-core \
  --input path=src/index.ts \
  --input 'edits:json=[{"startLine":12,"endLine":14,"lines":["return 42;"],"expectedLines":["// TODO","return 0;","}"]}]'
```

Use `search` or `file-read` first to find the line numbers. `expectedHash` adds
a whole-file check when the caller has a prior read.

Do the same on a machine the server already knows:

```sh
swamp behavior run @svendowideit/herdr-core exec herdr-core \
  --input machine=xeon \
  --input 'argv:json=["git","status","--short"]'
```

This is the fleet path: `exec` runs without a terminal, returns the exit code
and exact output, and can fan out over several machines in one call.

Check tracing:

```sh
swamp behavior run @svendowideit/herdr-core otel-status herdr-core
swamp behavior run @svendowideit/herdr-core otel-status herdr-core \
  --input test=true
```

The first call says whether spans are enabled, where they go and why not. The
second posts one test span and reports the HTTP result without failing the run.

Bring every pi session onto a newly installed addin, without touching the
session that is typing:

```sh
swamp behavior run @svendowideit/herdr-core reload-sessions herdr-core \
  --input dryRun=true
```

`dryRun` lists every terminal as `planned` or `skipped` before anything is
typed, so a reload across seven sessions on four machines is reviewable first.
Then run the same command without it. Each terminal is reported with a reason:
`working` (it is mid-turn), `is the caller` (its address is `HC_TERMINAL_ID`),
`not a pi session` (a shell where pi exited) or `finished`. A send herdr-core
refuses because the status changed after the read is reported as `send failed`
with herdr-core's own words, never as a reload.

```sh
swamp behavior run @svendowideit/herdr-core reload-sessions herdr-core \
  --input machine=xeon
```

`machine` limits the fan-out to one machine's terminals, and `skipSelf` is on by
default so an agent can refresh the fleet it monitors without restarting
itself. The run writes one `reload-session` per terminal plus the
`reload-sessions` roll-up, which counts each outcome by reason.

Which session is on an old addin? `pi-sessions` reads the `pi.version` label the
addin records on session start:

```sh
swamp behavior run @svendowideit/herdr-core pi-sessions herdr-core \
  --input all=false
```

What is a terminal costing? `sample` turns the pid `hc get` reports into real
numbers, read from `ps` and `/proc/<pid>/io` on the machine the terminal runs on
- one read per machine, not per terminal - and flags an unusually hot one:

```sh
swamp behavior run @svendowideit/herdr-core sample herdr-core
swamp behavior run @svendowideit/herdr-core sample herdr-core \
  --input hotCpuPercent=80 --input hotRssBytes=2147483648
```

`cpu` is the average since the process started (`ps` pcpu), `rss`/`vsz` its
memory now, and io its cumulative read and write bytes over that time. A number
that cannot be read is null with a reason: a finished terminal, or io on a
machine without `/proc`.

## Details

Model type: `@svendowideit/herdr-core`.

Methods and data:

| Method | Data written |
| --- | --- |
| `status` | `status` |
| `terminals` | one `terminal` per terminal, plus `fleet` |
| `read` | one `read-result` per target |
| `run` | `run-result` |
| `send` | `send-result` per target |
| `keys` | `keys-result` per target |
| `interrupt` | `interrupt-result` per target |
| `kill` | `kill-result` per target |
| `rm` | `remove-result` per target |
| `put` | `put-result` |
| `wait` | `wait-result` |
| `exec` | `exec-result` per machine |
| `file-read` / `file-write` / `file-edit` | `file-result` |
| `search` | `search-result` |
| `machines` | `machines`, plus one `machine` per machine |
| `machine-add` / `machine-remove` | `machine` |
| `label` | `terminal` |
| `pi-sessions` | one `pi-session` per recorded session, plus `pi-sessions` |
| `pi-resume` | `pi-resume` |
| `reload-sessions` | one `reload-session` per terminal, plus `reload-sessions` |
| `sample` | one `terminal-sample` per terminal, plus `samples` |
| `otel-status` | `otel-status` |

The extension is a client of the existing `herdr-core` binary. It does not
start its own server, edit herdr-core's state files, or replace the Herdr app.
It writes only swamp resources.

### Sessions

The addin in `@svendowideit/swamp-ide-pi-plugin` labels its terminal on session
start: `pi.session=<id>`, `pi.state=running` and `pi.version=<addin version>`.
The labels are the record, so a restart can put a session back without guessing
from a process table, and "which addin is this session running?" is a label read
rather than a file mtime. A deliberate quit writes `pi.state=exited` with
`pi.end`, which is what stops `pi-resume` from bringing back a session a person
dismissed.

`reload-sessions` is the other direction: it may only type into a session that
is live and waiting, so the terminal's agent and status come from `hc ls` and
its pid, labels and created time from `hc get`. Neither view is complete —
`hc get` reports no agent, a null status and a zero turn — so the two are merged
instead of one replacing the other. The rule itself is the exported pure
function `decideReload`, and `hc send --if idle` re-checks the status at the
moment of typing.

### Agent adoption

The extension is designed to be called by an agent, not just by a person. A
tool-call router (for example a pi extension) can expose these methods as a
single `swamp_ide` tool, add a prompt rule that prefers it over `bash`/`read`/
`edit`, and record bypassed calls with `swamp.route=bypass`. The extension's
spans then use `swamp.route=herdr-core` and the same `TRACEPARENT`, so a trace
shows both routed and bypassed work.

### Tracing

`otel-status` resolves in this order:

1. `otelEndpoint`
2. the newest `resolved` (or legacy `settings`) resource on `otelModel`
3. `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` or `OTEL_EXPORTER_OTLP_ENDPOINT`

The bearer token comes from `otelVaultName` + `otelTokenRef`, then the same
environment key, then `authorization` in `OTEL_EXPORTER_OTLP_*_HEADERS`.

Spans carry `swamp.route`, `swamp.method`, `swamp.target`, `swamp.machine`,
`swamp.outcome`, `swamp.success`, `swamp.duration_ms` and `swamp.error`. Use
those attributes to define what success means in your observability backend.

## Upgrade

```sh
swamp extension update
```

Nothing is installed on the host, so updating the pulled model type is enough.
