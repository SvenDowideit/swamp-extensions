# @svendowideit/pi-fleet

Report a fleet of pi sessions as it really is: what is running, what the host
killed, whether each session is on the addin version installed now, and what
the fleet has cost. Every number it cannot know is named as unknown.

## What it does

A herdr-core fleet already records where every terminal and every pi session ran
and how each ended, herdr-core turns each terminal's pid into real cpu, memory
and io, and the pi addin already counts each session's turns, tokens and cost.
This extension joins those records - it never samples, scrapes or restarts
anything:

- `snapshot` reads the newest `terminal`, `terminal-sample` and `pi-session`
  records from any `@svendowideit/herdr-core` instance and the newest `usage`
  record from any `@svendowideit/swamp-ide-pi-plugin` instance, and writes one
  `session` resource per terminal plus a `fleet` roll-up.
- The `@svendowideit/pi-fleet-report` report renders that roll-up: one table with a row per session and every stat as a column — terminal, machine, session, space/tab, fate, reason, `pi.version`, version match, turns, tokens, cost and pid — followed by counts per fate, the machine split, the addin version match, turn/token/cost totals, and the list of what stays unknown.

How a session is classified:

| fate | when |
| --- | --- |
| `running` | the terminal is live and its agent is still `pi` |
| `died unexpectedly` | the reason is `host_shutdown`, `server_stop`, `holder_lost`, `signaled` or `stopped_by_restart` |
| `ended by a person` | the reason is `exited` or `killed`, or the terminal carries `pi.state=exited` |
| `finished` | finished with no reason at all |

A live terminal that still carries a pi record but has a shell inside is
`finished`, not running: the reboot left the record behind and nothing
restarted the session in that terminal.

## Install

```sh
swamp extension pull @svendowideit/pi-fleet
```

## Configuration

Global arguments:

| Argument | Default | Meaning |
| --- | --- | --- |
| `herdrType` | `@svendowideit/herdr-core` | behavior type that owns the `pi-sessions` record |
| `addinType` | `@svendowideit/swamp-ide-pi-plugin` | behavior type that owns the `usage` record |

Per-call arguments: `snapshot` takes none. Change the global arguments when a
fleet records under a different type name.

## Examples

Create the definition once. `pi-fleet` matches the type, and `fleet` is
already the name of this repo's `@svendowideit/fleet-inventory` definition:

```sh
swamp behavior create @svendowideit/pi-fleet pi-fleet
```

Join the two records and print the report:

```sh
swamp behavior run pi-fleet snapshot
```

The report is printed after the method run. It answers "what is running, what
did the machine kill, and is anything on an old addin?" in one page.

Both records are snapshots taken by other methods, so refresh them first when
the picture must be current. Both are read-only:

```sh
swamp behavior run herdr-core terminals --input all=true
swamp behavior run herdr-core sample
swamp behavior run herdr-core pi-sessions
swamp behavior run @svendowideit/swamp-ide-pi-plugin usage ide-pi
```

The first writes a record per terminal with its space, tab, agent, state and
pid. The second turns those pids into cpu, memory and io. The third records each
pi session and the addin version it labelled. The fourth folds the addin's
`turn_end` events into one usage row per session.

Read the report again later without re-running anything, because it is stored
with the run:

```sh
# stored with the run, so this reads it back without re-running anything
swamp report get @svendowideit/pi-fleet-report \
  --model pi-fleet --markdown
```

Query the machine-readable fleet for one question - here, which sessions the
host killed - as JSON:

```sh
# the machine-readable fleet, filtered to one question
swamp data query 'name == "current" && modelName == "pi-fleet"' \
  --select content
```

## Upgrade

Nothing is installed on the host, so upgrading this extension is a refresh and a
re-run. One workflow does both: it re-reads the four records the report joins -
herdr-core's terminals, samples and pi-sessions, and the pi addin's usage - then
snapshots them:

```sh
swamp workflow run @svendowideit/pi-fleet-upgrade \
  --input herdrModel=herdr-core-pi-t1x-01a20665
```

`herdrModel` has no default on purpose: herdr-core instances are named per
session, so the workflow cannot guess the one this machine uses. The extension's
own code is upgraded separately, with `swamp extension update
@svendowideit/pi-fleet`.

## Details

Model type: `@svendowideit/pi-fleet`, version `2026.12.14.1`.

| Method | Data written |
| --- | --- |
| `snapshot` | one `session` per terminal, plus `fleet` |

Report: `@svendowideit/pi-fleet-report` (scope `method`).

### What is unknown, and why

The report prints these rather than a zero, because a zero looks like a
measurement:

- **%context** - pi keeps the share of the model's context window in its own
  interface and does not hand it to an extension. It is not machine readable
  yet, so it is unknown.
- **cpu and memory per session** - the addin samples neither. herdr-core reports
  each terminal's pid, which the report prints; a sampler would need that pid,
  and this extension does not invent the numbers.
- **a person's own message count** - only assistant turns reach the addin, so
  turns are counted and the person's messages are not.
- **tokens and cost before an addin that emitted usage** - reported as zero,
  never estimated.
- **a session with no `pi.version` label** - it started before the addin wrote
  one, so its version is unknown.

### Reading the records it joins

`pi-sessions` (herdr-core): `terminal`, `machine`, `sessionId`, `spaceName`,
`tabName`, `cwd`, `agent`, `liveState`, `herdrReason`, `piState`, `piVersion`,
`pid`, `turn`. `hc get` reports no agent and answers `status` with an object, so
herdr-core builds each row from `hc ls` plus `hc get`; this extension reads only
what that record holds.

`usage` (swamp-ide-pi-plugin): `addinVersion`, `sessions[]` with `session`,
`terminal`, `model`, `turns`, `inputTokens`, `outputTokens`, `cacheReadTokens`,
`cacheWriteTokens`, `totalTokens`, `costUsd`, `firstTurnAt`, `lastTurnAt`.

### Extending it

`classifyFate` and `buildFleet` are pure and exported, so a new fate or stat is
a test-sized change: add the reason set, the test, and the report row. The
report reads only the `fleet` and `session` resources, so a new field on the
row is all the report needs to show it.

Run the tests with the bundled Deno:

```sh
~/.swamp/deno/deno test -A extensions/models/pi-fleet/
```
