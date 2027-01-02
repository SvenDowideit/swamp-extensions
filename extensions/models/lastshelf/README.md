# @svendowideit/lastshelf

Install or update [The Last Shelf](https://thelastshelf.org) — the app that
downloads books and keeps them alive with the disk you lend — with its library
on the partition you choose, and serve both of its web UIs through Caddy.

One command does the whole job, on a fresh host and on every host afterwards:

```sh
swamp workflow run @svendowideit/lastshelf-install
```

The vendor's install is `curl` two files, edit `.env`, `docker compose up -d`,
and then you are on your own for upgrades, ports and TLS. This extension treats
the compose file and `.env` as generated output of typed global arguments, and
leaves Caddy, DNS and certificates entirely to `@svendowideit/caddy`.

## What it does

- **One workflow, install or update.** `@svendowideit/lastshelf-install` creates
  the model on first run with the defaults, installs where nothing exists, and
  on later runs pulls the images, recreates the containers only when something
  actually changed, and re-declares the same two routes. There is no separate
  upgrade path and nothing to type but the workflow name.
- **Everything persisted goes on the partition you name.** `dataRoot` (default
  `/data/lastshelf`) holds the app's `/data`, the book library `/downloads`
  (shared with qBittorrent) and qBittorrent's `/config`. Bind mounts are rendered
  **absolute**, so the library cannot land beside the compose file instead.
- **The host ports are not configuration.** Caddy proxies by hostname, so which
  loopback port the containers publish is an implementation detail: `install`
  picks free ports on first run, records them in the generated compose file, and
  reuses them forever after. A host where 8765/8080 are already taken needs no
  input at all.
- **Two web UIs, two hostnames, derived not asked for.** The app's UI and
  qBittorrent's WebUI are each proxied as `<label>.<hostFqdn>`, where `hostFqdn`
  is this machine's own A record in the caddy model — so, on a host the caddy
  model knows as `xeon.fi.gy`, the routes are `lastshelf.xeon.fi.gy` and
  `qtorrent.xeon.fi.gy`. Caddy derives their TLS subjects and A records from the
  routes; nothing here writes a Caddyfile, a certificate or a DNS record.
- **You never handle the app's login.** The app refuses to run in Docker without
  one (it binds `0.0.0.0` and exits otherwise), so the model keeps a password —
  generated on first install, stored in `vaultName` (created if absent), written
  only to a 0600 `.env`, never printed — and the **reverse proxy holds it**:
  Caddy sends it upstream as a Basic header, so opening the hostname just opens
  the app. qBittorrent's own WebUI login is handled the same way, by its first
  run config trusting the local proxy. There is no global argument for the
  password on purpose: a literal in a definition is exactly what swamp refuses
  to persist for a sensitive value.
- **It says where everything is and what to change next.** `guidance` prints both
  URLs, the password command, the Caddy facts, and the exact
  `swamp model edit` command for any knob.

## Install

```sh
swamp extension pull @svendowideit/lastshelf
swamp workflow run @svendowideit/lastshelf-install
```

`@svendowideit/caddy` comes with it (it is a declared dependency). Without a
caddy model the app still installs and runs on loopback; `guidance` then tells
you to run `@svendowideit/caddy-setup` and re-run this workflow.

Docker (or Podman) with the compose v2 plugin must be on the host the workflow
runs on. Run the `install` method's sibling `status` to see whether the runtime
answers: `swamp model method run lastshelf status`.

Nothing else has to be prepared: the app password is generated and vaulted on
first install. Only if you want to pre-seed optional secrets:

```sh
swamp vault put lastshelf QBIT_PASSWORD        # only if you use qBittorrent's own UI
swamp vault put lastshelf LASTSHELF_SERVER_KEY # only for a catalog that needs one
```

## Configuration

Global arguments on the single model — set at creation with `--global-arg
key=value`, changed later with the `model get | jq | model edit` pipeline above,
then re-run the workflow:

| Argument | Default | What it does |
| --- | --- | --- |
| `dataRoot` | `/data/lastshelf` | Host directory holding **all** persisted state: app data, the book library and qBittorrent config. Also where the generated `docker-compose.yml` and `.env` live. |
| `bindAddress` | `127.0.0.1` | Loopback address both web UIs are published on. Keep it: the app's own connection is not encrypted, Caddy is the public door. |
| `appPort` | `0` | Loopback port for the app's UI. `0` picks a free port on first install and reuses the one recorded in the compose file. |
| `qbitPort` | `0` | Same, for qBittorrent's WebUI. |
| `peerPort` | `6891` | Host port for the app's torrent peers, TCP+UDP on every interface so other people can download from you. `0` publishes none. |
| `qbitPeerPort` | `6881` | Same, for qBittorrent's peers. |
| `runtime` | `docker` | `docker` or `podman` (needs the compose v2 plugin). |
| `image` | `git.thelastshelf.org/thelastshelf/lastshelf:latest` | The Last Shelf image. Pin a tag for a reproducible host; `:latest` makes every run an update. |
| `qbitImage` | `lscr.io/linuxserver/qbittorrent:latest` | qBittorrent image composed beside the app. |
| `projectName` | derived from the model name | Compose project name and container name prefix. |
| `lastShelfUser` | `lastshelf` | Web UI user (`LASTSHELF_USER`). |
| `qbitUser` | `admin` | qBittorrent WebUI user (`QBIT_USER`). |
| `puid` / `pgid` | `1000` / `1000` | UID/GID that owns `dataRoot` and that both containers run as. |
| `catalogServer` | `https://catalog.thelastshelf.org` | `LASTSHELF_SERVER`. |
| `vaultName` | `lastshelf` | Vault holding the generated `LASTSHELF_PASSWORD`, and optionally `QBIT_PASSWORD` / `LASTSHELF_SERVER_KEY`. |
| `caddyModelName` | empty | The `@svendowideit/caddy` model that owns this host. Empty auto-selects the single Caddy the repo defines — several additive peer models for one Caddy (same `target`/`serviceName`, as `@svendowideit/caddy` merges them) still count as one. |
| `appHostname` | empty | Override `lastshelf.<host>.<domain>`. |
| `qbitHostname` | empty | Override `qtorrent.<host>.<domain>`. |
| `restartPolicy` | `unless-stopped` | Container restart policy for both services. |
| `healthTimeoutMs` | `180000` | How long `install` waits for the app's UI after a (re)start; the first start downloads the catalog. |
| `extraEnv` | `{}` | Extra app environment variables, merged over the generated ones. |

Method arguments: `status` takes `measureDisk`; `logs` takes `service` and
`lines`; `stop` takes `remove` (delete the containers, keep the data); `remove`
takes `purgeData`, which deletes the whole `dataRoot` and is irreversible.

Ownership: both containers run as `puid:pgid`, so `dataRoot` must be theirs. When
the method runs as another user it applies `chown -R` and, failing that, reports
the exact `sudo chown -R <puid>:<pgid> <dataRoot>` — it never elevates on its own
(elevation belongs to `@svendowideit/sudo`).

## Examples

Install with the library on the `/data` partition. This is the whole first run:

```sh
# Creates the model with the defaults, installs the stack, generates the
# password into the lastshelf vault, and declares both routes on the caddy
# model that owns this host.
swamp workflow run @svendowideit/lastshelf-install
```

Move the library to another directory (or another disk) and converge:

```sh
# Change the one thing that matters, then re-run the same workflow. `swamp model
# edit` takes the definition on stdin (it has no --global-arg flag), so the
# command is this pipeline. install rewrites the compose file, recreates the
# containers and leaves the old directory untouched for you to migrate by hand.
swamp model get lastshelf --json \
  | jq --arg v '/srv/books/lastshelf' \
      '{name, version, tags, globalArguments} | .globalArguments.dataRoot = $v' \
  | swamp model edit lastshelf --json
swamp workflow run @svendowideit/lastshelf-install
```

Read the result back:

```sh
# Both services, whether both UIs answer locally, and how much of the partition
# the library holds (the walk is opt-in because a library is big).
swamp model method run lastshelf status --input measureDisk=true

# The app's own credentials, if you ever want them: the proxy already carries
# them, so no browser asks.
swamp vault read-secret lastshelf LASTSHELF_PASSWORD
```

When the first catalog download looks stuck:

```sh
# The app's own logs, through the same compose project the workflow manages.
swamp model method run lastshelf logs --input service=lastshelf --input lines=200
```

## Details

One behavior type, `@svendowideit/lastshelf`, and one workflow.

`@svendowideit/lastshelf` — resources: `topology` (which caddy model owns this
host and the two hostnames), `install` (generated files, loopback ports, both
upstreams, health, whether the image moved), `status`, `logs`, `stop`, `remove`,
`guidance`.

| Method | Purpose |
| --- | --- |
| `resolve` | Discovers the Caddy that owns this machine — one Caddy is auto-selected even when it is split across additive peer models; several *distinct* Caddies is an error naming them — then derives `lastshelf.<hostFqdn>` and `qtorrent.<hostFqdn>` from its `baseDomain` and the host's own A record. Writes `topology` only. |
| `install` | Install or update: reuse the loopback ports recorded in the generated compose file or pick free ones, read `LASTSHELF_PASSWORD` from the vault or generate and store it, render `docker-compose.yml` (0644) and `.env` (0600) only when changed, `compose pull`, `compose up -d` only when a file changed, a service is down, or the image moved, then wait for both UIs. |
| `status` | `compose ps --all --format json` parsed into service states plus an HTTP probe of both UIs, and optional `du`/`df` measurement. |
| `logs` | `compose logs --no-color --tail N [service]`, recorded (truncated to 100 kB, flagged). |
| `stop` | `compose stop`, or `compose down --remove-orphans` with `remove=true`. Never touches `dataRoot`. Nothing to stop is a success. |
| `remove` | `compose down --remove-orphans`, and with `purgeData=true` deletes `dataRoot`. |
| `guidance` | Prints both URLs, the password command, the caddy facts, and the exact `swamp model edit` line for any knob. |

Health is two separate facts, not one. The app answers `401` without
credentials, which proves it is up but says nothing about the password, so
`install`/`status` report `reachable` (any HTTP status) separately from
`authenticated` (2xx/3xx with `lastShelfUser` + the vault's password). A stack
that is up but rejecting the configured login is a warning naming the `.env`
path, not a silent success.

`@svendowideit/lastshelf-install` — workflow, one job: `resolve` (allowed to
fail) → `install` → `proxy-app` + `proxy-qbit` (`@svendowideit/caddy`
`ensureDnsProxy`, one per web UI, each allowed to fail so a host without Caddy
still installs) → `dns` (`applyDnsRecords`, allowed to fail) → `status` →
`serving` (asserts both services running and both UIs answering) → `guidance`
(always runs). Its only input is `modelName`, which defaults to `lastshelf`.

The `proxy-app` step passes `authUser` + `authPassword` (read with
`vault.get`) to the caddy model, whose route then sends
`Authorization: Basic …` to the app. `proxy-qbit` needs none: qBittorrent has no
way to accept an injected header, so `install` seeds its first-run config with
`WebUI\AuthSubnetWhitelist` (the Docker bridge) and pins `Session\Port` to the
published peer port. That file is qBittorrent's from then on; this model only
writes it when it does not exist.

### Deviations from the vendor's compose file, and why

- Both web UIs are published on `bindAddress` (loopback) only. The vendor
  publishes the app's UI on every interface and not qBittorrent's at all;
  loopback-plus-Caddy is what makes TLS possible without exposing an unencrypted
  session.
- Peer ports (6891/6881, TCP+UDP) stay on every interface — they are how other
  people download from you, and they are not HTTP.
- Bind mounts are absolute and under `dataRoot`.
- `qbittorrent/qBittorrent/qBittorrent.conf` is seeded on first install only, so
  the WebUI opens from `qtorrent.<host>.<domain>` instead of demanding a login
  whose password lives in the container log. qBittorrent rewrites that file
  itself afterwards.

### Extending it

The pure functions are exported and unit-tested, so a change to the contract is
a change to one function plus its test: `layoutFor`/`validateDataRoot` (paths),
`renderComposeFile`/`renderEnvFile` (`yamlScalar`, `validateEnvValue`),
`parseComposeHostPort` + `portCandidates`/`pickPort` (the port record and the
pick), `parseEnvFile` + `generatePassword` (the generated secret),
`parseCaddyFacts`/`pickCaddyModel`/`routeHostnameFor`/`hostnamesFor` (hostname
derivation, the same rule `@svendowideit/swamp-serve` and
`@svendowideit/network-status` use), `validateConfig` (the `valid-config`
check), `parseComposePs`/`allRunning`, `classifyProbe`, and `renderGuidance`.

To add a knob: add it to `GlobalArgsSchema`, thread it through `resolve` or
`composeText`, and assert it in the test that covers that renderer. Tests:

```sh
~/.swamp/deno/deno check extensions/models/lastshelf/lastshelf.ts
~/.swamp/deno/deno test extensions/models/lastshelf/lastshelf_test.ts
```
