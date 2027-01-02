# @svendowideit/caddy

A [swamp](https://swamp-club.com) model extension that installs and manages
[Caddy](https://caddyserver.com) on a Linux host with systemd. It is a **swamp
extension** (a TypeScript model type) that drives Caddy through its **admin
API** and **systemd** — it is **not** a Go Caddy plugin.

## What it does

Installs the Caddy binary and runs it as a systemd **user** service, then
manages reverse-proxy routes and TLS live through Caddy's admin API. Routes are
applied via the admin API (not the Caddyfile) and **persist across service
restarts and reboots** (Caddy autosave + `--resume`). Nothing except this
extension should write Caddy's config or run the caddy binary; use the model
methods, and use `addRoute` to add a route. It can:

- **Install Caddy** — download the current release, optionally compiling in
  extra modules (DNS providers, etc.) with no local Go toolchain, and place it at
  `caddyBinPath`. `github.com/SvenDowideit/caddy-host-dns` and
  `github.com/hairyhenderson/caddy-teapot-module` are always compiled in.
- **Run it as a service** — write and manage a systemd user service, either as
  a normal TLS reverse proxy on 80/443 or unprivileged on high ports with plain
  HTTP.
- **Proxy services** — add/remove reverse-proxy routes live through the admin
  API (no restart), or declare the route you want and let `ensureDnsProxy`
  reconcile it. **Adding a route implies the DNS and TLS it needs**: every route
  hostname under `baseDomain` is automatically added to the TLS subjects and
  given an A record (see [Automatic route DNS and TLS](#automatic-route-dns-and-tls)),
  so a single `ensureDnsProxy` makes a host reachable.
- **Serve static files** — publish a directory (e.g. a rendered settings bundle)
  over HTTP(S) at a hostname with `serveSettings` (`file_server`), so documents
  are fetchable network-wide without running another server.
- **One safe route call** — `addRoute` takes `hostname`, `kind` (`proxy` or
  `file_server`) and `upstream`/`root`. It migrates an old unit to the managed
  config file if needed, then declares the route idempotently. Agents should use
  this instead of running `caddy` or editing a config file directly.
- **A default status page** — a fresh install answers `http://localhost` and
  `https://localhost` with a page summarising what's installed (version, domain,
  ACME email, privileged-port capability) and linking to the admin API and any
  configured routes, so a new host is never a blank 404. It is the default for
  every hostname the models name (minus those with their own route). The page
  labels each name accurately: routed services, `status page (this page)`,
  `DNS only (CNAME … / A …)`, `DNS + TLS (A …)` for a certificate passed to an
  embedded device, or `TLS only` for a certificate with no DNS record. A
  **Desired vs live** section lists routes that are desired but missing, live
  but not desired, or hand-added, so drift is visible on the page.
- **Static DNS records, including DNS-only hosts** — declare A/AAAA/CNAME
  records that Caddy owns and reconciles through any `dns.providers.*` module
  (via `caddy-host-dns`), reusing the same credential as the TLS DNS-01
  challenge. `addDnsRecord` (and the `@svendowideit/caddy-add-host` workflow)
  publishes a name in one call — record + TLS subject, **no route and no
  proxy** — for a host that serves nothing through Caddy: a NAS, a printer, a
  NanoKVM/GL.iNet-style device, a database.
- **A health contract** — on status/default hostnames, `/` → 200 (status page),
  `/teapot` → 418 (the teapot module), and any other path → 404, so the three
  cases are trivially testable on every configured host.
- **Terminate TLS** — configure ACME (Let's Encrypt/ZeroSSL), including DNS
  challenge providers for wildcard certificates. Supports single-field providers
  (`api_token`) and multi-field ones (Gandi `bearer_token`; Namecheap
  `api_key`+`user`; DreamHost `api_key`) via `providerConfig`.
- **Operate it** — health checks, service lifecycle, config snapshots,
  Vault-backed settings, and binary upgrades.

Side effects: it writes a binary to `caddyBinPath`, writes a systemd user unit
and a Caddyfile under `~/.config`, starts/stops services via `systemctl --user`,
and downloads from `caddyserver.com`.

## Automatic route DNS and TLS

**You usually do not need to list TLS subjects or DNS records by hand.** Adding
a route is a promise that clients will connect on that name, so the model
derives what the name needs:

- Every route hostname **under `baseDomain`** is added to the **TLS subjects**,
  so Caddy issues it a certificate (`autoRouteTls`, default `true`).
- **When a DNS provider is configured, the DNS-01 challenge covers *every* name
  this Caddy serves — automatically.** That is the route hostnames *and* the
  status page's hostnames (the `baseDomain` and any declared DNS-record names),
  not just the ones in `subjects`. Loopback (`localhost`, `127.0.0.1`, `::1`)
  keeps Caddy's internal CA. You do not have to list anything: no served name
  ever falls back to HTTP-01, which ACME cannot validate when the name resolves
  to a private/otherwise unreachable address (Let's Encrypt reports *"no valid A
  records"*). `subjects` is therefore optional — use it only for a wildcard, or
  for a name you want certified but do not serve from this Caddy.
- Each such hostname also gets an **A record** in `dnsRecords`
  (`autoRouteDns`, default `true`), pointing at `routeIp` — or, when that is
  empty, at an IP this Caddy already declares for that zone. Writing the record
  needs a DNS provider (set `dnsProvider` via `configureTls`); without one the
  TLS subject is still added but no record is written.

So a model with `baseDomain=example.com` and a `configureTls` DNS provider needs
**nothing else** — not even a `subjects` list:

```sh
# Configure TLS once (DNS-01 provider + a shared credential). DNS-01 then
# covers every served name (routes and the status page) by itself.
swamp model method run my-caddy configureTls \
  --input dnsProvider=gandi \
  --input 'providerConfig:json={"bearer_token":"GANDI_BEARER_TOKEN"}'
# Add a route — its cert and A record follow automatically.
swamp model method run my-caddy ensureDnsProxy \
  --input hostname=app.example.com --input upstream=127.0.0.1:8080
# The derived records still need one apply step.
swamp model method run my-caddy applyDnsRecords
```

Scope and safety: only names under this Caddy's `baseDomain` are touched; a name
already covered by a wildcard subject is left alone; an existing subject or
record is never duplicated; and a name listed in `dnsRemovals` is skipped rather
than fought over. Set `autoRouteTls=false` / `autoRouteDns=false` (or leave
`baseDomain` unset) to opt out, and `routeIp=192.0.2.5` to pin the address when
there is no record to infer it from.

### Avoiding DNS propagation waits

Because the record and the certificate are reconciled together from the same
declared state, the only wait is Caddy's own ACME issuance. To keep it short:

- Set a short `dnsTtl` (the default is `5m`) so a freshly written record is
  visible to the ACME resolver quickly.
- Give `baseDomain` a DNS provider (DNS-01) — issuance then does not depend on
  the host being publicly reachable, and a wildcard subject (`*.example.com`)
  covers every new route under it with **one** certificate, so adding routes
  later needs no new issuance or propagation wait at all.

## Install

```sh
swamp extension pull @svendowideit/caddy
```

This release requires **`@svendowideit/sudo` 2026.11.07.1 or newer** — it uses
that version's `run` method `allowedOperations` argument for the capability
grant. On an existing host, update it explicitly:

```sh
swamp extension pull @svendowideit/sudo --channel beta
```

Requires Linux with systemd user services, and network access to
`caddyserver.com` to download the binary. See
[Requirements](#requirements) for details.

## Configuration

Global arguments are set at model creation (or `swamp model edit my-caddy`) and
apply to every method run. Every argument is optional; the defaults below apply
when it is unset.

| Argument | Type | Default | Purpose |
| -------- | ---- | ------- | ------- |
| `caddyBinPath` | string | `~/.local/bin/caddy` | Where the Caddy binary is installed. |
| `configPath` | string | `~/.config/caddy/Caddyfile` | Caddy config file the service starts from. |
| `serviceName` | string | `caddy` | systemd user service name. |
| `adminApiAddr` | string | `localhost:2019` | Admin API listen address (or `unix//path`); written to the Caddyfile global options. |
| `adminApiToken` | string | *(unset)* | Optional admin API token (Bearer header). |
| `autoHttps` | string | `on` | Automatic HTTPS mode: `on`, `off` (plain HTTP), or `disable_redirects` / `disable_certs` / `ignore_loaded_certs`. |
| `listenAddrs` | array | `[":443", ":80"]` | HTTP server listen addresses for admin-API routes (e.g. `[":8888", ":8443"]` for unprivileged ports). |
| `baseDomain` | string | *(unset)* | Base domain for derived hostnames (`addProxyService`) and for the scope of automatic route TLS/DNS. |
| `autoRouteTls` | boolean | `true` | Add every route hostname under `baseDomain` to the TLS subjects automatically, so Caddy issues it a certificate. Set `false` to opt out (e.g. a plain-HTTP name). |
| `autoRouteDns` | boolean | `true` | Give every route hostname under `baseDomain` an A record in `dnsRecords`, pointing at `routeIp` or an already-declared IP. Needs `dnsProvider` via `configureTls`; skipped without one. |
| `routeIp` | string | *(unset)* | Comma-separated IP(s) for auto-created route A records. Empty infers from an existing A/AAAA record in this Caddy's `dnsRecords`. |
| `letsEncryptEmail` | string | *(unset)* | ACME / Let's Encrypt email (`configureTls`). |
| `plugins` | array | `[]` | Extra module packages to compile into the downloaded binary, each optionally `@version`-pinned. `github.com/SvenDowideit/caddy-host-dns` and `github.com/hairyhenderson/caddy-teapot-module` are always added automatically. |
| `dnsRecords` | array | `[]` | Static A/AAAA/CNAME records this model wants Caddy to own, e.g. `[{"name":"otel.example.com","type":"A","value":["192.0.2.5"],"zone":"example.com"}]` (optional `ttl`). Set `zone` unless the provider implements `libdns.ZoneLister` (Gandi does not). Requires `tls`'s `dnsProvider`; apply with `applyDnsRecords` — or just use **`addDnsRecord`**, which writes this global and adds the TLS subject. See [Static DNS records](#static-dns-records). |
| `dnsRemovals` | array | `[]` | Records to delete on every reconcile, e.g. `[{"name":"old.example.com","type":"A","zone":"example.com"}]` (empty `value` removes the whole name+type RRset). Dropping a `dnsRecords` entry does **not** delete it. Apply with `applyDnsRecords`. |
| `healthRoutes` | boolean | `true` | On status/default hostnames serve `/` → 200 (status page), `/teapot` → 418, any other path → 404. See [Health contract](#health-contract). |
| `dnsTtl` | string | `5m` | Default TTL for `dnsRecords` (e.g. `5m`/`300s`). Short by default so record changes propagate quickly; a record's own `ttl` overrides it. |
| `dnsSoa` | object | `{}` | Manage the zone SOA through caddy-host-dns (the `dns_records` app's `soa` block; requires a 2026-10-18+ binary). Written verbatim: `mname`, `rname`, `serial`, `refresh`, `retry`, `expire`, `minimum`, `ttl`, `min_ttl`, `zone`. Set `minimum` (RFC 2308 **negative-caching TTL**, e.g. `300s`) so a newly added/changed name is usable sooner. Gandi does not return the existing SOA, so set `mname`/`rname` (`ns1.gandi.net.` / `hostmaster.gandi.net.`). Empty leaves the SOA untouched. |
<!-- swamp-quality-ignore ipv4-address-literals -->
| `dnsResolvers` | array | `["1.1.1.1:53","8.8.8.8:53"]` | Recursive DNS servers the ACME DNS-01 propagation check queries when a DNS provider is set. Explicit resolvers keep a stale NXDOMAIN in the host resolver (e.g. systemd-resolved; Gandi's negative TTL is 3h) from hiding a freshly written challenge record and stalling a new name's first certificate. Empty uses the system resolver. Override per call with `configureTls resolvers`. |
| `vaultName` | string | *(unset)* | Vault used by `storeConfig` to write secrets. |
| `environmentFile` | string | *(unset)* | Path to a systemd `EnvironmentFile` for secrets (e.g. `~/.config/caddy/dns.env`, chmod 600), rendered as `EnvironmentFile=-<path>`. Required for DNS-challenge credentials — see [Wildcard certificates with a DNS provider](#wildcard-certificates-with-a-dns-provider-step-by-step). |

Methods also take **per-run arguments** (`--input …`) that override the global
for that call. See the [method reference](#methods) for every argument. Several
common configuration choices:

| I want… | Set |
| ------- | --- |
| Public TLS reverse proxy on 443 | `baseDomain=example.com letsEncryptEmail=admin@example.com` — adding a route then also gets it a cert + DNS automatically |
| A route with no DNS/TLS derivation | `autoRouteTls=false autoRouteDns=false` (or leave `baseDomain` unset) |
| Unprivileged plain HTTP | `autoHttps=off listenAddrs:json=[":8888",":8443"]` |
| Extra Caddy modules in the binary | `plugins:json=["github.com/caddy-dns/route53"]` |
| Own static DNS records | `dnsRecords:json=[{"name":"otel.example.com","type":"A","value":["192.0.2.5"]}]` + `dnsProvider` via `configureTls` |
| A protected admin API | `adminApiAddr=unix//run/user/1000/caddy.sock` |
| Vault-backed settings | `vaultName=caddy-secrets` then `storeConfig` |

Secrets are read from the Vault by setting global arguments to
`${{ vault.get(<vault>, <key>) }}` expressions (resolved by swamp before the
method runs) — e.g.
`--global-arg 'adminApiToken=${{ vault.get(caddy-secrets, caddy-admin-token) }}'`.

## Examples

Minimal end-to-end setup:

```sh
# 1. Create a model. Set baseDomain/letsEncryptEmail for a public TLS proxy,
#    or autoHttps=off + listenAddrs for unprivileged plain HTTP.
swamp model create @svendowideit/caddy my-caddy \
  --global-arg baseDomain=example.com \
  --global-arg letsEncryptEmail=admin@example.com

# 2. Install the binary, create and start the service.
swamp model method run my-caddy installCaddy
swamp model method run my-caddy createService
swamp model method run my-caddy startService

# 3. Proxy a backend, then check health.
swamp model method run my-caddy addProxyService \
  --input serviceName=my-app --input upstream=127.0.0.1:8080
swamp model method run my-caddy checkHealth
```

Bundled idempotent workflows:

```sh
# Full setup in one command: installCaddy (downloads the binary) →
# grant-capability (@svendowideit/sudo `run` of operation `setcap` — its own
# placed step, never runModel) → createService → startService → restart →
# configureTls (provider inferred from plugins) → applyDnsRecords →
# configureStatusPage, then a closing gap report. Models for the same Caddy
# are additive and set up together; only distinct Caddy instances need
# --input model=<name> (and fail with the list otherwise).
swamp workflow run @svendowideit/caddy-setup
```

To point a hostname at a backend, use `ensureDnsProxy` (it also creates the
route if it is missing):

```sh
swamp model method run my-caddy ensureDnsProxy \
  --input hostname=foo.example.com --input upstream=127.0.0.1:8080
```

A route can carry headers to its upstream — `reverse_proxy`'s `header_up`. That
is how the proxy holds a login the browser cannot supply: give it
`authUser`/`authPassword` and Caddy sends `Authorization: Basic …` on every
forwarded request, so the app opens without a prompt. `requestHeaders` does the
same for any other header. The header is part of the route in this model's
desired state, so a reconcile keeps it.

```sh
# The app insists on a login; the browser never sees it. The credential stays
# in the vault and is passed as an expression, exactly as a workflow step does:
#
#   inputs:
#     hostname: books.example.com
#     upstream: 127.0.0.1:8766
#     authUser: appuser
#     authPassword: ${{ vault.get("my-vault", "APP_PASSWORD") }}
#
# (store it once with `swamp vault put my-vault APP_PASSWORD`).

# Any other header, on the same route kind.
swamp model method run my-caddy ensureDnsProxy \
  --input hostname=api.example.com --input upstream=127.0.0.1:9000 \
  --input 'requestHeaders:json={"X-Forwarded-Proto":"https"}'
```

Compiling in extra Caddy modules (the teapot handler, one of several packages):

```sh
swamp model create @svendowideit/caddy my-caddy \
  --global-arg 'plugins:json=[
    "github.com/hairyhenderson/caddy-teapot-module",
    "github.com/caddy-dns/cloudflare@v0.2.4"
  ]'
swamp model method run my-caddy installCaddy
```

Wildcard certificate via a single-field DNS ACME challenge:

```sh
# Cloudflare et al. use one `api_token` field, read from dnsEnvVar.
swamp model method run my-caddy configureTls \
  --input dnsProvider=cloudflare \
  --input dnsEnvVar=CLOUDFLARE_API_TOKEN \
  --input 'subjects:json=["*.example.com","example.com"]'
```

Wildcard certificate via a multi-field DNS provider (Gandi / Namecheap):

```sh
# Gandi's libdns driver expects `bearer_token`, not `api_token`; map each
# credential field to the environment variable that holds it.
swamp model method run my-caddy configureTls \
  --input dnsProvider=gandi \
  --input 'providerConfig:json={"bearer_token":"GANDI_TOKEN"}' \
  --input 'subjects:json=["*.otel.fi.gy","otel.fi.gy"]'

# Namecheap needs both `api_key` and `user` (and a whitelisted client IP).
swamp model method run my-caddy configureTls \
  --input dnsProvider=namecheap \
  --input 'providerConfig:json={"api_key":"NAMECHEAP_API_KEY","user":"NAMECHEAP_USER"}' \
  --input 'subjects:json=["*.example.com"]'
```

Serve a rendered settings directory over HTTPS at a hostname:

```sh
# Publishes /srv/otel/current as static files at settings.otel.fi.gy; Caddy
# terminates TLS for the hostname if automatic HTTPS is configured.
swamp model method run my-caddy serveSettings \
  --input hostname=settings.otel.fi.gy \
  --input root=/srv/otel/current
```

Plain HTTP on unprivileged ports:

```sh
swamp model create @svendowideit/caddy my-caddy \
  --global-arg 'listenAddrs:json=[":8888", ":8443"]' \
  --global-arg autoHttps=off
```

Changing configuration and inspecting it later:

```sh
swamp model get my-caddy --json | jq '.globalArguments'
swamp model edit my-caddy
```

## Managing the model: find, change, and multiple models

### Which Caddy model is "the" one?

There is no registry of "the active model" — a swamp model is just a definition
file, and the extension is driven by *which model you name in the command*. To
find the ones you have:

```sh
# List every model of this type in the repo:
swamp model list --json | jq -r '.results[] | select(.type=="@svendowideit/caddy") | .name'
# -> otel-caddy

# Inspect one: its global args (ports, domain, plugins, serviceName) and type version.
swamp model get otel-caddy --json | jq '{name, typeVersion, globalArguments}'
```

What makes a model "the active one" is its **`serviceName`** (default `caddy`):
that is the systemd unit, and `adminApiAddr` (`localhost:2019`) is the single
running Caddy's admin API. Two models that share the same `serviceName` /
`adminApiAddr` describe **the same running Caddy**; whichever you run a method
on edits that one service. Which model last configured it is recorded on the
status page itself ("Managed by swamp model `<name>`").

### Change an existing model

`swamp model create` fails on an existing name (`Model already exists:
otel-caddy`) — that guard stops you clobbering a model by accident. To change
one, use `swamp model edit`. It is interactive by default; for scripts, feed it
the full definition on stdin (`--json`), including the fields you want to keep:

```sh
# Read the current definition, change one field, write it back.
swamp model get otel-caddy --json \
  | jq '{name, version, tags, globalArguments} | .globalArguments.baseDomain = "new.example.com"' \
  | swamp model edit otel-caddy --json

# Verify the change.
swamp model get otel-caddy --json | jq '.globalArguments.baseDomain'
```

Changing a global arg does **not** touch the running service — global args are
only read when you next run a method. So after editing, re-run whatever consumes
it: edit `plugins` → `installCaddy`; edit `listenAddrs` /
`autoHttps` / `environmentFile` → `createService` + `restartService`; edit
`baseDomain` → `configureTls`, `configureStatusPage`, etc.

### More than one Caddy model: they merge, they don't fight

You can (and should) split configuration across several models — e.g. one for
TLS + the status page, another per application or per team. Because only one
process can own :80/:443, those models must cooperate, and the extension makes
them: **every mutating method records what that model wants, then reconciles the
union of all models managing the same Caddy into one valid config.**

A model's Caddy is identified by **(`target`, `serviceName`)**, where `target`
defaults to this machine's hostname. Models with the same pair are merged;
models with a different `serviceName` (or `target`) manage a *separate* Caddy.

How the merge behaves:

- **Routes union.** Each model contributes its routes; a duplicate hostname is a
  real conflict, reported by name (see below).
- **`listenAddrs` and TLS subjects union.**
- **Real conflicts error, naming the models** — rather than a silent last-writer
  wins. Conflicts are: two different upstreams for the same hostname, two
  different TLS emails, or two different DNS providers.
- **Only swamp-managed routes are replaced.** Every route swamp writes carries a
  Caddy `@id` of `swamp:<model>:<hostname>`; reconcile adds/updates/removes only
  those, so routes a human added through the admin API are preserved.
- **The status page is a singleton** on localhost; several models may request one
  (installs do so automatically), and the extension picks one deterministically.

So this is the normal, supported way to work:

```sh
# Model A owns TLS; model B adds an app route. Both manage the same Caddy.
swamp model method run caddy-tls configureTls \
  --input dnsProvider=gandi \
  --input 'providerConfig:json={"bearer_token":"GANDI_BEARER_TOKEN"}' \
  --input 'subjects:json=["*.example.com"]'
swamp model method run caddy-apps ensureDnsProxy \
  --input hostname=shop.example.com --input upstream=127.0.0.1:8080

# Serve an app that lives under a sub-path at the hostname root. The rewrite
# applies only to "/", so /dashboard/assets/... still reaches the app.
swamp model method run caddy-apps ensureDnsProxy \
  --input hostname=dashboard.example.com \
  --input upstream=127.0.0.1:9090 --input rootPath=/dashboard

# The running config contains BOTH: the TLS policy and shop.example.com.
# Adding another route from either model never removes the other's.
```

A conflicting edit is rejected and **not** committed:

```sh
# If caddy-apps and another model both claim shop.example.com with different
# upstreams, this fails loudly and changes nothing:
#   Caddy reconcile conflict for target 'host:caddy':
#   route conflict for 'shop.example.com': desired by 'caddy-b' and 'caddy-apps'
```

To manage a genuinely separate Caddy on the same host (e.g. a second, unprivileged
instance on high ports), give it distinct identity so it does not merge:

```sh
swamp model create @svendowideit/caddy caddy-lab \
  --global-arg serviceName=caddy-lab \
  --global-arg adminApiAddr=localhost:2020 \
  --global-arg configPath=~/.config/caddy-lab/Caddyfile \
  --global-arg caddyBinPath=~/.local/bin/caddy-lab \
  --global-arg autoHttps=off \
  --global-arg 'listenAddrs:json=[":8080"]'
swamp model method run caddy-lab installCaddy
swamp model method run caddy-lab createService
swamp model method run caddy-lab startService
```

Set `reconcile=false` on a model if you want it to write only its own config and
ignore peers (rarely what you want). The `reconcile` resource records which
models were merged on the last run, and the status page names the owning model.

## Upgrade

Upgrade the Caddy this repo manages, and see exactly what is missing, with no
model name to remember:

```sh
# Update the extension, then upgrade. With a single caddy model in the repo,
# running with no arguments upgrades it automatically.
swamp extension update @svendowideit/caddy
swamp workflow run @svendowideit/caddy-upgrade
```

The first step lists every `@svendowideit/caddy` model this repo defines — by
reading the model *definitions* on disk, not stored state, so it finds a model
that has never had a method run, and never mistakes the auto-created scratch
instance for a real one.

**Several models for one Caddy are the normal case.** Models with the same
`(target, serviceName)` are additive peers: routes, listen addresses and TLS
subjects merge, and every method reconciles all of them. The workflow upgrades
that Caddy automatically with no model name, and says so:

```
All 2 model(s) target the same Caddy (xeon / caddy); their configurations are additive and will be upgraded together via caddy.
```

A model name is required **only when the repo defines more than one distinct
Caddy** (different `serviceName` or `target`). In that case the run lists them
and **fails** with the exact command for each — it does not finish “successfully”
after skipping the work:

```
This repo defines 2 distinct Caddy targets (target / serviceName). Models that
share a target are additive and upgraded together, but different targets each
need their own run. Choose one:
  • xeon / caddy: caddy, news-caddy  ->  --input model=caddy
  • xeon / caddy-lab: caddy-lab  ->  --input model=caddy-lab
  swamp workflow run @svendowideit/caddy-upgrade --input model=<name>
```

The email and provider shown are what the model is actually **configured** with
(its stored state), not just its definition's globals.

Copy and run the one you want:

```sh
swamp workflow run @svendowideit/caddy-upgrade --input model=caddy-lab
```

Why run it: a version bump alone is not enough. Global arguments only take
effect on the next method run, and replacing the binary drops its file
capability, so an updated extension leaves the host running the old binary and
systemd unit until the right methods run again.

**The gap report.** With a model named, the workflow runs `upgradeCheck`: it first
prints the configuration it found **and the command to change each setting** — so
the confirmation step is meaningful even when nothing is wrong — then reports only
what actually blocks Caddy serving, each with a copy-paste `fix` command. A model
with no domain yet:

```
Upgrade check for caddy: baseDomain=(none), ACME email=(none), TLS subjects=[(none)], DNS provider=cloudflare, static records=0
To change any of these (then re-run):
  baseDomain      swamp model get caddy --json | jq '{name, version, tags, globalArguments} | .globalArguments.baseDomain = "YOUR.DOMAIN"' | swamp model edit caddy --json
  email / TLS     swamp model method run caddy configureTls --input email=you@example.com --input 'subjects:json=["*.YOUR.DOMAIN"]'
  DNS provider    swamp model method run caddy configureTls --input dnsProvider=<provider>   # multi-field providers also --input providerConfig=...
  DNS records     swamp model get caddy --json | jq '{name, version, tags, globalArguments} | .globalArguments.dnsRecords = [/* record objects */]' | swamp model edit caddy --json  then  swamp model method run caddy applyDnsRecords
  bind 80/443     a @svendowideit/sudo step (operation `setcap`); caddy-setup does it for you   # setCapabilities only reports the step
  service         swamp model method run caddy startService
Upgrade check for caddy: 2 thing(s) to fix:
  ✗ The Caddy binary is missing compiled modules: github.com/caddy-dns/cloudflare.
      fix: swamp model method run caddy installCaddy
  ✗ No baseDomain is set — the domain this Caddy serves (e.g. example.com) — so there is no domain for TLS subjects or DNS records. Set this first, then re-run upgradeCheck to see the rest.
      fix: swamp model get caddy --json | jq '{name, version, tags, globalArguments} | .globalArguments.baseDomain = "YOUR.DOMAIN"' | swamp model edit caddy --json
```

Once the domain is set it moves on to the ACME email and TLS subjects (with the
real domain filled in), and lists the DNS provider and static DNS records as
**optional** `•` items. It never assumes a provider: it detects the one your
setup already uses — this model's plugins, the running Caddy config, the
`environmentFile`'s variable names (`GANDI_BEARER_TOKEN` → gandi, …), or your
other caddy models — and offers the exact command for it (and, when the token is
already in the env file, skips telling you to add it again), or asks which
provider you use if it can't tell:

```
Upgrade check for caddy: baseDomain=example.com, ACME email=you@example.com, TLS subjects=[*.example.com, example.com], DNS provider=gandi, static records=0
Serving on (listening on :443, :80; automatic HTTPS on): https://*.example.com, https://example.com, https://app.example.com
Status page (the generated HTML that lists your routes and links): https://example.com/
  (also served on http://localhost/ on this host)
Test it:
  curl -sI https://example.com/          # 200 (status page)
  curl -sI https://example.com/teapot    # 418 (health contract)
  curl -sI https://example.com/nope      # 404
  curl -s http://localhost:2019/config/ | jq -r '[.apps.http.servers[]?.routes[]?.match[]?.host[]?] | unique[]'
Upgrade check for caddy: ready — nothing blocks Caddy serving.
  • Optional (only for a wildcard cert *.example.com or static records): no static DNS records are declared, so a hostname you route under example.com has no A/AAAA record created by swamp.
      fix: swamp model get caddy --json | jq '{name, version, tags, globalArguments} | .globalArguments.dnsRecords = [{"name":"app.example.com","type":"A","value":["YOUR.SERVER.IP"],"zone":"example.com"}]' | swamp model edit caddy --json
      swamp model method run caddy applyDnsRecords
```

When it can't detect a provider, it asks — `Which DNS provider do you use?
Supported: cloudflare, route53, digitalocean, duckdns, porkbun, namecheap,
gandi, dreamhost.` — and gives a template, rather than guessing one.

Every fix is a real command: the domain/record/provider fixes are a
`swamp model get … | jq … | swamp model edit …` pipeline (you replace the
`YOUR.DOMAIN`/`YOUR.SERVER.IP` placeholders), and the rest are
`swamp model method run` commands and, for the capability, a placed
`@svendowideit/sudo` step (operation `setcap`) — a caddy method cannot elevate
in-process because `context.runModel` is unavailable under swamp worker remote
execution, so the grant is its own workflow step (which `caddy-upgrade` runs for
you).
`✗` marks something that blocks serving; `•` marks an optional extra.

**Already up to date → DONE, and a no-op.** If the model's type version is
current **and** the running Caddy config already equals what the upgrade would
apply (the same desired-vs-actual check `plan`/`audit` do — proven against the
live config, not assumed), `upgradeCheck` reports
`DONE — already up to date … Nothing to upgrade`, the discovery list marks it
`DONE` and omits its upgrade command, and the workflow makes no mutating steps.
Re-running the upgrade is then a genuine no-op.

It then **performs the repair automatically** — there is no approval gate. It
migrates the model definition, rebuilds the binary only when a wanted module
(including the always-on `caddy-host-dns` and `caddy-teapot-module`) is missing,
re-grants `CAP_NET_BIND_SERVICE` through a placed `@svendowideit/sudo` step
(operation `setcap`, whose elevation ladder must find a route — sudo/doas/
polkit/container — that the host actually grants), regenerates the systemd unit
from the current global args, restarts the service, recovers a stale autosave
that replays the local-CA root-trust failure, and re-applies
the status page and any declared DNS records, and **re-runs the gap report** so
the run ends by telling you exactly what is still missing — and **where to see
it**: the status-page URL and how to test it (`curl` for `/` 200, `/teapot` 418,
`/nope` 404). It is idempotent, so re-running is safe.

It also **owns `autoHttps` and `listenAddrs` on your behalf.** Those aren't
settings you should have to manage: the unprivileged high-port / HTTPS-off preset
exists only because Caddy couldn't bind 80/443. Once the upgrade has granted
`CAP_NET_BIND_SERVICE` and the model wants public HTTPS (`baseDomain` + ACME
email), it corrects them to `autoHttps=on`, `listenAddrs=[":443",":80"]` and
**saves that back to the model** before regenerating the unit — so the run ends
with Caddy serving on 443/80 with certificates, and later runs re-check and
re-correct if the situation changes.

To (re)configure TLS as part of the same run, name the provider:

```sh
swamp workflow run @svendowideit/caddy-upgrade \
  --input model=otel-caddy --input dnsProvider=gandi \
  --input 'providerConfig:json={"bearer_token":"GANDI_TOKEN"}'
```

The same discovery and gap report are available read-only:

```sh
# List every caddy model this repo defines (definition-based, no names needed).
swamp model method run @svendowideit/caddy upgradeTargets caddy-status

# Report just the gaps for one model, changing nothing.
swamp model method run @svendowideit/caddy upgradeCheck caddy-status
```

## Details

`@svendowideit/caddy` ships one model type (`@svendowideit/caddy`). Every method
it exposes, with its per-run arguments:

| Method | Arguments | Purpose |
| ------ | --------- | ------- |
| `installCaddy` | `plugins` (array), `force` (boolean), `setCapabilities` (boolean, default false), `configureStatusPage` (boolean, default true) | Download the binary (with module packages compiled in — `caddy-host-dns` and `caddy-teapot-module` are always added), place it at `caddyBinPath`, verify it runs (`caddy version` + `caddy list-modules`), check for `CAP_NET_BIND_SERVICE` (see [Privileged ports](#privileged-ports-80443) — the grant is a separate workflow step, never a method), and install the status page + health contract when the admin API is up. **Rebuilds automatically when the existing binary is missing a wanted/built-in module** (not just when the file is absent). If it rebuilt a *running* service it restarts and waits for the service — failing with a `journalctl` hint if it did not come back (Caddy runs `--resume`, so a stale `autosave.json` can crash-loop it). The `install` resource reports `rebuilt`, `missingPluginsBeforeBuild`, and `restarted`. |
| `setCapabilities` | `capabilities` (array), `binPath` (string), `quiet` (boolean), `require` (boolean) | Check for `CAP_NET_BIND_SERVICE` on the binary and, when it is missing, report the exact placed step that grants it (a `@svendowideit/sudo` `run` of operation `setcap`). It never elevates in-process — `context.runModel` is unavailable under swamp worker remote execution — so a workflow must run that step itself (`caddy-setup`/`caddy-upgrade` do). Records `applied`, `requiresSudo` and the command. With `require=true` it throws that command when the capability was not actually applied, which is how the workflows verify a route that exited 0 without taking effect. Root counts as applied (it can bind without a file capability). |
| `normalizeServingSettings` | none | Reconcile `autoHttps` / `listenAddrs` with what the model wants and what the host can do: once the binary can bind privileged ports (CAP_NET_BIND_SERVICE) and the model wants public HTTPS (`baseDomain` + ACME email), correct the unprivileged high-port / HTTPS-off preset back to `autoHttps=on`, `listenAddrs=[":443",":80"]` **and persist it to the model**. Idempotent; a no-op when already right. |
| `configureStatusPage` | `title` (string), `extraLinks` (array of `{label,url}`), `disabled` (boolean) | Install (or, with `disabled=true`, remove) the status page answering `/` (200) on the status/default hostnames, plus the health contract (`/teapot` → 418, other → 404). Idempotent. |
| `plan` | none | Read-only: for **one** Caddy, merge all its models' desired state, compute the config that would be applied, read the live config, and record desired/actual routes, `onlyDesired`/`onlyActual` drift, foreign routes, the desired DNS records, and both full configs for diffing. Changes nothing. |
| `audit` | none | Read-only, and the one-command entry point: find **every** caddy model, group by the Caddy each manages, and per Caddy report the merged routes (and which model wants each), desired-vs-actual drift, the TLS/DNS layer (including desired static DNS records), and reachability. Prints a table via the `@svendowideit/caddy-status` report. |
| `upgradeTargets` | none | Read-only: list every `@svendowideit/caddy` model this repo **defines** (read from the model definition files on disk, so a never-run model is found and the auto-created scratch instance is not), with each one's target, serviceName, baseDomain, and its **configured** ACME email / DNS provider (from stored state) plus typeVersion/staleness. Writes an `upgradeTargets` resource. |
| `upgradeCheck` | none | Read-only: print this model's configuration **and the command to change each setting**, then report everything blocking Caddy serving — capability to bind 80/443, baseDomain, ACME email, TLS, DNS provider/records, a stale binary, service health — each with the exact command to fix it. Writes an `upgradeCheck` resource. |
| `createService` | `serviceName` (string) | Write the systemd user unit (`~/.config/systemd/user/caddy.service`) and a minimal Caddyfile. |
| `startService` | `serviceName` (string) | `systemctl --user enable --now caddy` and verify the admin API responds on `localhost:2019`. |
| `stopService` | `serviceName` (string) | Stop the Caddy systemd user service. |
| `restartService` | `serviceName` (string) | Restart the Caddy systemd user service. |
| `checkHealth` | `serviceName` (string) | Report Caddy service + admin API health (healthy / down / service-not-active / admin-api-unreachable). |
| `settingsGuidance` | none | Print the minimal Let's Encrypt settings (base domain, ACME email, admin API token). |
| `addProxyService` | `serviceName`, `upstream`, `baseDomain` | Derive a hostname (`<service-name>.<base-domain>`) and add a reverse-proxy route via the admin API (`POST /config/`) — live, no restart. |
| `removeProxyService` | `serviceName`, `baseDomain` | Stop the backend systemd service and remove the Caddy route for the derived domain. |
| `addRoute` | `hostname`, `kind`, `upstream`, `root`, `browse`, `rootPath` | The one-call agent-safe route API. Calls `ensureDnsProxy` (`kind=proxy`) or `serveSettings` (`kind=file_server`) idempotently. Never run `caddy` or edit its config directly. |
| `materializeDesired` | none | Record this model's desired state without applying it. Used by plan/reconcile tests to stage a model (including a deliberately bad one) for evaluation and rejection. |
| `ensureDnsProxy` | `hostname`, `upstream`, `rootPath` | Idempotently ensure a full hostname proxies to a backend `host:port` (add if missing, update if the upstream changed, no-op if correct). A hostname under `baseDomain` also gains a TLS subject and an A record automatically (see [Automatic route DNS and TLS](#automatic-route-dns-and-tls)). `rootPath` (e.g. `/dashboard`) serves an app that lives under a sub-path at the hostname root: only the exact path `/` is rewritten to it, so the app's absolute asset/API paths pass through. Safe to run repeatedly — the desired-state entry point. |
| `serveSettings` | `hostname`, `root`, `browse` (boolean) | Idempotently serve a static directory (e.g. a rendered settings bundle) at a full hostname via Caddy `file_server` (add if missing, update if the root or browse flag changed, no-op if correct). |
| `startBackendService` | `serviceName` | Start a backend systemd user service by name. |
| `stopBackendService` | `serviceName` | Stop a backend systemd user service by name. |
| `restartBackendService` | `serviceName` | Restart a backend systemd user service by name. |
| `storeConfig` | `baseDomain`, `letsEncryptEmail`, `adminApiToken`, `vaultName` | Validate and write the base domain, ACME email, and admin API token to the swamp Vault (`swamp vault put`). |
| `syncConfig` | none | Snapshot the effective config into a swamp resource. |
| `getConfig` | none | Read the stored config back from the swamp resource. |
| `configureTls` | `email`, `dnsProvider`, `dnsEnvVar`, `providerConfig` (object), `subjects` (array), `issuer`, `keyType`, `resolvers` | Configure the Caddy TLS app with the ACME email and an optional DNS provider for wildcard / DNS-challenge issuance. Single-field providers use `dnsEnvVar` (rendered as `api_token`); multi-field providers use `providerConfig` (field → env var), e.g. Gandi `{bearer_token: GANDI_TOKEN}`. `issuer=internal` uses Caddy's **local CA** (self-signed) instead of ACME — for non-public names such as `*.example.com`, or tests, where Let's Encrypt cannot issue; `email`/`dnsProvider` are then ignored. `keyType` sets the issued certificate's key type (Caddy's `key_type`): `p256` (default), `rsa2048`, `p384`, `p521` or `ed25519` — use `rsa2048` for a device that only accepts an RSA private key. `resolvers` overrides the `dnsResolvers` global for the DNS-01 propagation check. **An omitted argument keeps the value already configured** (email, provider, subjects, …), so re-running to change one thing never loses the rest. |
| `applyDnsRecords` | none | Reconcile the desired static DNS records (`dnsRecords`/`dnsRemovals` globals) into Caddy and write a `dnsConfig` resource. The one command to add/update/delete records. Errors clearly if no records are set or no `dnsProvider` is configured. Idempotent. |
| `addDnsRecord` | `hostname`, `ip`, `type`, `target`, `zone`, `ttl`, `tls` | The one-call way to publish a **DNS-only host**: upsert the A/AAAA/CNAME record into the model's `dnsRecords` global (persisted to the model definition, so a later run keeps it), drop a conflicting `dnsRemovals` entry, add the hostname to the model's TLS subjects (unless `tls=false`), then reconcile. Creates **no route and no proxy**; writes a `dnsHost` resource. Idempotent. |
| `autoProxySwampServe` | `baseDomain`, `prefix`, `port` | Detect running `swamp serve` systemd user services (prefix `swamp-serve-`), derive hostnames, and reconcile their reverse-proxy routes (adds new, removes stopped). |
| `upgradeCaddy` | `plugins` (array), `confirm` (string) | Replace the Caddy binary (current release, with module packages) after explicit confirmation (`confirm=upgrade`), then restart the service. Existing configuration is preserved. |

Resources: the model writes a `install` resource (binary status + capabilities),
`service`, `guidance`, `proxyServices`, `config` (via `syncConfig`), `tlsConfig`,
`autoProxy`, `upgrade`, `health`, `ensureProxy`, `serveSettings`, `capabilities`,
`statusPage`, `dnsHost` (a DNS-only host declared by `addDnsRecord`), `desired`
(what this model wants from its Caddy), and `reconcile`
(which peer models were merged on the last run).

### Extra Caddy modules (`plugins`)

Caddy's stock binary does **not** include third-party modules. The extension
asks the [caddyserver.com download API](https://caddyserver.com/api/download)
to compile them in server-side, so **no Go toolchain or `xcaddy` is needed**.
Pass any package listed on the [Caddy download page](https://caddyserver.com/download)
as a `plugins` entry; `installCaddy` / `upgradeCaddy` pass each as a repeated
`p=` parameter. Pin a package to a version by appending `@<version>`
(`go get`-style); each package is pinned independently. After installing,
confirm the modules are present:

```sh
swamp model method run my-caddy installCaddy    # runs `caddy list-modules`
~/.local/bin/caddy list-modules | grep -E 'teapot|dns.providers'
```

Module *behaviour* (e.g. a `teapot` route) is configured through Caddy itself,
not through `plugins`; this extension exposes generic proxy/TLS methods, and
more bespoke config can be applied with the admin API.

### DNS ACME certificates (libdns drivers)

Caddy issues certificates automatically via ACME (Let's Encrypt / ZeroSSL). For
a normal domain, the HTTP-01 challenge works out of the box. For **wildcard
certificates** (`*.example.com`) or DNS-only validation, Caddy needs a **DNS
provider plugin** — built on the [libdns](https://github.com/libdns/libdns)
library, one module per provider (`github.com/caddy-dns/<provider>`).

1. **Download Caddy with the right libdns driver.** Add the provider package to
   `plugins` (see [Extra Caddy modules](#extra-caddy-modules-plugins)) and
   install — the API compiles it into the binary server-side. `configureTls`
   maps these provider names: `cloudflare`, `route53`, `digitalocean`,
   `duckdns`, `porkbun`, `namecheap`, `gandi`, `dreamhost`. Any module on the
   [Caddy download page](https://caddyserver.com/download) can be requested via
   `plugins` directly (append `@version` to pin). Remember to also add the
   `github.com/caddy-dns/<provider>` package to `plugins` so the driver is
   compiled in.

2. **Set the libdns provider credentials.** Each provider reads its credentials
   from **environment variables** (e.g. `CLOUDFLARE_API_TOKEN`,
   `AWS_ACCESS_KEY_ID`) and the field names differ per provider — most take a
   single `api_token`, but **Gandi** uses `bearer_token`, **Namecheap** needs
   `api_key`+`user`, and **DreamHost** uses `api_key`. Caddy references the
   values in the config as `{env.VAR}`. For a single `api_token` provider,
   `configureTls` renders `{env.CADDY_DNS_API_TOKEN}` by default (override with
   `dnsEnvVar`); for multi-field providers, pass `providerConfig` mapping each
   field to its environment variable. The Caddy process must have those
   variables in its environment — set the model's **`environmentFile`** global
   arg and `createService` renders `EnvironmentFile=-<path>` into the unit (do
   **not** hand-edit the unit; the next `createService` overwrites it).

3. **Configure the DNS ACME challenge.** Run `configureTls` with the provider
   and the subjects (wildcard + apex). This writes a `tls.automation` policy
   with an ACME issuer using the DNS challenge; Caddy then obtains and
   auto-renews certificates for those subjects using the provider's DNS API.
   Verify with `checkHealth` and by requesting a proxied domain over HTTPS.

### Wildcard certificates with a DNS provider (step by step)

The HTTP-01 challenge can't issue **wildcard** certs (`*.example.com`), so a
wildcard needs the ACME **DNS-01** challenge, which writes a `_acme-challenge`
TXT record through the provider's API. This walkthrough uses **Gandi**, whose
libdns driver reads a Personal Access Token from the `bearer_token` field.

**1. Get a Gandi Personal Access Token** with permission to manage the zone's
records (Gandi's old "API key" is not supported by the driver). Create it in
your Gandi account; it looks like a long opaque string.

**2. Create the model with the DNS plugin compiled in, an environment file, and
your ACME email.** The DNS driver is a Caddy module, so it must be in `plugins`:

```sh
# baseDomain is the zone; plugins compiles the Gandi driver into the binary;
# environmentFile is where the PAT will live; letsEncryptEmail is the ACME account.
swamp model create @svendowideit/caddy my-caddy \
  --global-arg baseDomain=example.com \
  --global-arg letsEncryptEmail=admin@example.com \
  --global-arg 'plugins:json=["github.com/caddy-dns/gandi"]' \
  --global-arg environmentFile=~/.config/caddy/dns.env
```

**3. Write the token into the environment file (chmod 600).** Use the model's
`environmentFile` path; the variable name must match the one you pass to
`providerConfig` in step 5:

```sh
# Create the env file with the Gandi PAT. Keep it out of version control.
install -d -m 700 ~/.config/caddy
printf 'GANDI_BEARER_TOKEN=%s\n' "$YOUR_GANDI_PAT" > ~/.config/caddy/dns.env
chmod 600 ~/.config/caddy/dns.env
```

(Alternatively, keep the token in a swamp vault and write it out at deploy time
from `vault.get(...)` rather than pasting it here.)

**4. Install the binary and (re)create the service so the unit loads the env
file.** `createService` renders `EnvironmentFile=-~/.config/caddy/dns.env`:

```sh
swamp model method run my-caddy installCaddy
swamp model method run my-caddy createService
swamp model method run my-caddy startService

# Confirm the unit now reads the env file:
grep EnvironmentFile ~/.config/systemd/user/caddy.service
# -> EnvironmentFile=-/home/you/.config/caddy/dns.env

# Confirm Caddy can actually see the variable (it must print the name, not the value):
systemctl --user show caddy -p Environment | grep -o GANDI_BEARER_TOKEN
```

**5. Configure the DNS-01 challenge.** Map the driver's credential field
(`bearer_token`) to the env var name (`GANDI_BEARER_TOKEN`) with
`providerConfig`, and list the subjects (wildcard + apex). This writes the
`tls.automation` ACME issuer with the DNS challenge:

```sh
swamp model method run my-caddy configureTls \
  --input dnsProvider=gandi \
  --input 'providerConfig:json={"bearer_token":"GANDI_BEARER_TOKEN"}' \
  --input 'subjects:json=["*.example.com","example.com"]'
```

The resulting TLS policy is equivalent to this Caddyfile, which is what Caddy
uses to create the `_acme-challenge` record and prove control of the zone:

```caddyfile
example.com {
  tls {
    dns gandi {env.GANDI_BEARER_TOKEN}
  }
}
```

**6. Verify.** Point a route at a backend under the wildcard, then request it
over HTTPS; Caddy issues the cert on first use:

```sh
swamp model method run my-caddy ensureDnsProxy \
  --input hostname=app.example.com --input upstream=127.0.0.1:8080

# First request triggers issuance (may take a few seconds); a valid cert means
# the DNS-01 challenge succeeded.
curl -sv https://app.example.com/ 2>&1 | grep -iE 'SSL certificate|subject:'
```

If issuance fails, Caddy logs the ACME error (`journalctl --user -u caddy`),
which usually names the provider problem directly — e.g. an unauthorized/expired
PAT, or a token without permission on the zone. The status page's
"Compiled-in plugins" line confirms `github.com/caddy-dns/gandi` is present.

### Privileged ports (80/443)

Caddy runs as an unprivileged systemd **user** service, so by default it cannot
bind ports 80/443. Grant the binary the `CAP_NET_BIND_SERVICE` capability as its
own workflow step — a caddy method cannot do it in-process because
`context.runModel` is unavailable under swamp worker remote execution:

```sh
# The caddy-setup workflow grants it (and caddy-upgrade re-grants it). To do it
# by hand, run the @svendowideit/sudo model's `run` with operation `setcap`
# (path must be absolute). setCapabilities only checks and reports.
swamp model @svendowideit/sudo method run run sudo-caddy \
  --input operation=setcap \
  --input 'allowedOperations:json=["setcap"]' \
  --input 'args:json={"path":"/home/you/.local/bin/caddy","capabilities":"cap_net_bind_service=+ep"}'
```

**A privileged-port bind failure is never hidden by moving Caddy to high ports.**
If the capability is not host-usable, the upgrade/setup workflow pauses at a
manual-approval gate and prints the **raw host command**
`sudo setcap cap_net_bind_service=+ep <path>`. Run it, then approve to resume. If the restarted process still cannot bind 80/443,
the workflow stops with the journal, the `getcap` state and the checks to run.
It never changes the service to `:8080`/`:8443`; an intentionally unprivileged
deployment is configured explicitly with `autoHttps=off` and high `listenAddrs`,
not chosen silently on failure.

Details:

- `setCapabilities` is read-only by default: it checks the binary, records the
  placed **`@svendowideit/sudo`** step (declared in this extension's
  `dependencies`, pulled automatically), and prints the **raw host**
  `sudo setcap cap_net_bind_service=+ep <path>` command as the fallback. Caddy
  never calls `sudo` itself. The `caddy-setup` and `caddy-upgrade` workflows run
  that placed step, passing the `allowedOperations=["setcap"]` method argument,
  so the elevation happens on the same host/worker and `setcap` (which is opt-in
  by default) is allowed without rewriting the sudo model's persistent
  allowlist. If the route cannot elevate, or it exits 0 but writes a namespaced
  capability (`rootid != 0`, e.g. a rootless `docker-run`), the raw command is
  the user-facing fallback. The target is the
  `sudo-<sudoInstanceKey>` model (global `sudoInstanceKey`, default `default`),
  auto-created if absent.
- **`getcap` is not proof that a process can bind 80/443.** A version-3
  `security.capability` xattr carries a `rootid`: the uid of root in the user
  namespace that wrote it. `setcap -n 1000` and a rootless container's
  `setcap` produce `rootid 1000`; `getcap` still prints
  `cap_net_bind_service=ep`, but the host kernel ignores the capability on
  exec. The process gets `CapEff 0000000000000000` and bind fails with
  `permission denied` even though the unit allows the cap and the filesystem is
  not `nosuid`. `setCapabilities` reads the xattr (via `getfattr`, falling back
  to `python3`), logs the rootid, and treats `rootid != 0` as **not applied**,
  so the workflow runs the host-root `setcap` step instead of saying "already
  satisfied". `upgradeCheck` reports
  `file capabilities: ... (IGNORED: security.capability rootid 1000 ...)`.

  Fix a host in that state by rewriting the xattr as host root, then re-running
  the upgrade:

  ```sh
  # Run on the host (not inside a rootless container). This rewrites the xattr
  # as version 2 / rootid 0, which the host kernel honours.
  sudo setcap cap_net_bind_service=+ep /home/you/.local/bin/caddy
  swamp workflow run @svendowideit/caddy-upgrade
  ```

  The test-factory test
  `user-namespace-capability-is-not-proof-of-a-host-binding` reproduces the
  exact t440s state (`setcap -n 1000`, `getcap` positive, direct `:443` bind
  with `permission denied`), proves `upgradeCheck` says the cap is IGNORED, and
  proves the workflow re-applies it as host root and serves on `:443`.
- **The workflow verifies the grant and pauses if it did not take.** The sudo
  step is allowed to fail. `grant-capability` calls the sudo `run` with
  `requireSuccess=true`, so the sudo extension verifies the effect on the host
  and fails if it is not there. The setcap verifier reads the
  `security.capability` xattr rootid, not just `getcap`: a route that exits 0
  but writes a namespaced capability (`rootid 1000`, e.g. the `docker-run`
  route on a rootless daemon) is reported as `needs-user-action`, because the
  host kernel ignores it. The run then suspends at
  `pause-if-capability-missing` with the **raw host command**, not another
  `swamp model` command. Run it, then approve and resume:

  ```sh
  # Printed by the failed grant and by the hard re-check. Run it on the host,
  # as a user who can elevate (sudo or doas):
  sudo setcap cap_net_bind_service=+ep /home/you/.local/bin/caddy

  # After running it, release the paused workflow:
  swamp workflow approve @svendowideit/caddy-upgrade pause-if-capability-missing
  swamp workflow resume @svendowideit/caddy-upgrade
  ```

  A hard `setCapabilities require=true` re-check follows; if it still fails, the
  workflow stops with that raw command. It never continues into a service that
  cannot bind 80/443, and it never moves the service to high ports. If no
  elevation route is granted at all, the sudo extension reports exactly what it
  tried and still records `userCommand`; run
  `swamp model @svendowideit/sudo method run probe sudo-<key>` to see the ladder.
- **The config apply and the running-service check are hard.** `status-page`
  applies the desired server/routes; if the running process cannot bind 80/443
  it stops there with the journal, the `getcap` state, and the running-process
  diagnosis (`CapEff`, unit `NoNewPrivileges`/`AmbientCapabilities`/
  `CapabilityBoundingSet`, autosave). `verify-serving` then measures the live
  config with `requireServing=true`; a non-serving result stops the run. The
  capability grant is the only manual-approval pause; the extension never moves
  the service to 8080/8443.
- **The unit uses `--resume` so admin-API-applied config survives a
  restart/reboot.** Routes, TLS and DNS are applied through the admin API and
  Caddy autosaves the running config; `--resume` reloads that copy. The autosave
  is the persistent copy of the last applied config, not a competing config; a
  successful config apply replaces it. After the restart the workflow checks the
  new process (`MainPID` changed, `/proc/<pid>/exe` equals `caddyBinPath`,
  `CapEff` has `CAP_NET_BIND_SERVICE`, and the unit does not forbid it). A file
  capability (`getcap`) and the running process capability are reported
  separately; the process check runs before the config is applied.
- **Replacing the binary drops the capability.** `upgradeCaddy` and
  `installCaddy force=true` re-grant it automatically after writing a new
  binary; if you download a new binary by other means, re-run `setCapabilities`.
- **The generated unit is kept out of a user namespace** (no `ProtectSystem` /
  `PrivateTmp`) and does not set `LimitNPROC`, because both would silently break
  privileged binding — see [Why the unit has no hardening](#why-the-unit-has-no-hardening).
  Re-run `createService` after upgrading from an older version to regenerate it.
- Alternatives if you cannot or will not use capabilities: run Caddy as a root
  system service, or keep it unprivileged on high ports (`listenAddrs=[":8080"]`,
  `autoHttps=off`) behind a separate TLS terminator.

### Local CA root trust and service recovery

Caddy's local CA normally installs its root certificate into the system trust
store with `sudo`. This extension runs Caddy as a systemd **user** service, where
that prompt cannot be answered, so Caddy would exit status 1 and crash-loop.
The managed Caddyfile sets the `skip_install_trust` global option, and the
applied JSON sets `apps.pki.certificate_authorities.local.install_trust=false`
(the `caddy adapt` equivalent), so the root is never installed automatically;
install it by hand if you want local CA certificates trusted.

`startService` and `restartService` wait for the service to stay active and the
admin API to answer. On the known root-certificate/sudo failure they
**automatically move the stale autosave aside and retry once** from the managed
config, so the default setup/upgrade is still just `swamp extension pull` +
`swamp workflow run @svendowideit/caddy-upgrade`. The stale autosave is why
`--resume` keeps replaying the old config even after `createService` wrote the
new `skip_install_trust` Caddyfile; the restart recovers it, then the workflow’s
TLS/DNS steps apply the desired config.

Only if automatic recovery cannot move the file or Caddy still fails does the
method throw with the last 50 journal lines and these manual steps:

```sh
mv ~/.config/caddy/autosave.json ~/.config/caddy/autosave.json.bak
swamp model method run caddy startService
swamp workflow run @svendowideit/caddy-upgrade
```

### Static DNS records

`@svendowideit/caddy` compiles `github.com/SvenDowideit/caddy-host-dns`
(the `dns_records` Caddy app) into every binary. Declare records as a global
argument; Caddy **owns** each `(name, type)` RRset and, on every reconcile,
replaces it with exactly the declared values (pruning extras — nothing else in
the zone is touched). The provider block reuses the TLS `dnsProvider` and its
credential, so one token in the `environmentFile` covers both DNS-01 and
record-writing.

If the running Caddy service was started before `environmentFile` was set, it
can't read the provider token — so any method that applies a config (adding a
record, configuring TLS, …) would get a cryptic Caddy `500`. `@svendowideit/caddy`
handles that itself: it detects the credential failure, reloads the service unit
so it renders the current `EnvironmentFile=`, restarts Caddy, and retries the
apply — so you don't have to run `createService`/`restartService` by hand. Only a
token that is genuinely absent stops it, with the exact command to add it.

```sh
# Create a model that owns one A record, using the Gandi provider.
swamp model create @svendowideit/caddy dns-caddy \
  --global-arg baseDomain=example.com \
  --global-arg 'plugins:json=["github.com/caddy-dns/gandi"]' \
  --global-arg environmentFile=~/.config/caddy/dns.env \
  --global-arg 'dnsRecords:json=[{"name":"otel.example.com","type":"A","value":["192.0.2.5"],"zone":"example.com"}]'

# Same provider + credential as the wildcard example; also sets the DNS provider
# that the dnsRecords are written through.
swamp model method run dns-caddy configureTls \
  --input dnsProvider=gandi \
  --input 'providerConfig:json={"bearer_token":"GANDI_TOKEN"}'

# compile caddy-host-dns into the binary, then create/start the service.
swamp model method run dns-caddy installCaddy
swamp model method run dns-caddy createService
swamp model method run dns-caddy startService

# Write the records (this is the one command to add/update them). Re-run it
# after editing the dnsRecords global — it reconciles desired against live.
swamp model method run dns-caddy applyDnsRecords
```

Notes:

- Record `type` is `A`, `AAAA`, or `CNAME` (`CNAME` takes exactly one hostname);
  `value` is an array of IPs for `A`/`AAAA`.
- **TTL defaults to 5 minutes** (`dnsTtl`), so a new or changed record becomes
  visible to public resolvers within minutes rather than hours. Set a record's
  own `ttl` to override it for that record.
- **`zone` is required for most providers** (including Gandi), because the
  provider does not implement `libdns.ZoneLister`; set it to the registered zone
  (e.g. `fi.gy`). It is only omittable when the provider can list zones, and can
  be given once for the whole model via the `zone` field of each record.
- **Editing an existing model:** `swamp model create` fails on a name that
  exists, so change records on a model you already have with `swamp model edit`
  (see [Change an existing model](#change-an-existing-model)), then run
  `applyDnsRecords`.
- **Deleting** a record requires `dnsRemovals` (dropping it from `dnsRecords`
  leaves it in DNS), e.g.
  `--global-arg 'dnsRemovals:json=[{"name":"old.example.com","type":"A","zone":"example.com"}]'`
  then `applyDnsRecords`.
- **Adding or changing one record:** use `addDnsRecord` — it writes the global
  for you, so no `swamp model edit` pipeline is needed (see [Publishing a
  DNS-only host](#publishing-a-dns-only-host-no-route-no-proxy)). The
  `jq` → `swamp model edit` pipeline is only for a bulk rewrite of the list.
- A model that declares records **and** `configureTls` for the same provider
  keeps TLS and DNS in one place; see [One command to see what's going on](#one-command-to-see-whats-going-on) — `audit` reports the desired DNS records.

#### Publishing a DNS-only host (no route, no proxy)

A name that must resolve and hold a certificate, but has nothing for Caddy to
serve — a NAS, a printer, a NanoKVM/GL.iNet-style device, a database, or an
appliance running its own HTTPS server. `addRoute` / `ensureDnsProxy` are the
wrong tools here: they create a **route**, so Caddy would proxy the name instead
of leaving the device alone.

One call declares both halves:

```sh
# Publish mk2s.example.com -> 192.0.2.53 (A record + DNS-01 certificate).
swamp model method run my-caddy addDnsRecord --input hostname=mk2s.example.com --input ip=192.0.2.53 --input zone=example.com

# A CNAME instead of an address (e.g. an app platform's own hostname).
swamp model method run my-caddy addDnsRecord --input hostname=blog.example.com --input type=CNAME --input target=myapp.pages.dev --input zone=example.com

# Read back what was published.
swamp data get my-caddy dnsHost --json
```

What it does, and why it is not a `swamp model edit`:

- **It writes the model's `dnsRecords` global for you.** The record has to live
  in that global argument: `applyDnsRecords` applies only what is declared
  there, and `dnsRecords` is re-read from the globals on every run, so a record
  kept only in stored state would be dropped by the next method. The method
  upserts it keyed on `(name, type)` — re-running is a no-op — and drops a
  conflicting `dnsRemovals` entry, because a record that is both declared and
  removed is a reconcile conflict.
- **It adds the hostname to the model's TLS subjects** (unless `tls=false`) so
  Caddy issues it a certificate. With a `dnsProvider` configured this already
  happens at render time (declared record names are folded into the DNS-01
  challenge policy), so the subject is often a no-op — but it makes the intent
  visible in `plan`/`audit`, and it is what makes an `issuer=internal` or
  wildcard setup predictable. A private LAN address is fine: DNS-01 does not
  need the name to be reachable.
- **It reconciles, so it is a whole-zone apply, not a surgical insert.**
  `reconcile` defaults to `true`: every record the merged models declare for
  this Caddy is applied again, and Caddy replaces each `(name, type)` RRset it
  owns with exactly the declared values. Nothing outside those RRsets is
  touched.
- **It never creates a route**, so the device keeps answering for itself.

From another workflow, call the packaged workflow rather than repeating the
method step:

```yaml
- name: add-host
  task:
    type: workflow
    workflowIdOrName: '@svendowideit/caddy-add-host'
    inputs:
      model: my-caddy
      hostname: mk2s.example.com
      ip: 192.0.2.53
```

or from the command line:

```sh
swamp workflow run @svendowideit/caddy-add-host --input model=my-caddy --input hostname=mk2s.example.com --input ip=192.0.2.53
```

The workflow discovers the model when `model` is empty (so a repo with one
Caddy needs no name), declares the record, then runs `plan` to print what Caddy
was told to own beside what it actually has.

#### Diagnosing a record (propagation vs. serving)

Setting a record has two independent halves: the **authoritative zone** (what
Gandi/your provider stores) and the **cached public resolvers** (what your laptop
sees). A record can be correct at the source yet invisible to your machine for
the zone's TTL. Check each half separately:

```sh
# 1. What did the provider actually store? Ask the ZONE's OWN nameservers.
#    This ignores cache and is the ground truth. Get them with:
dig +short NS fi.gy
# then, per nameserver:
dig +short @ns-147-a.gandi.net x1yoga.fi.gy A     # -> 192.0.2.10

# 2. What do public resolvers return? Empty here usually means "not propagated
#    yet" (or a negative answer cached for the old TTL), not "not set".
dig +short @192.0.2.53 x1yoga.fi.gy A
dig +short @198.51.100.53 x1yoga.fi.gy A

# 3. Is the RECORD right but DNS not yet usable? Skip DNS entirely and talk
#    straight to the host. --resolve maps the name:port to the IP for this one
#    request, so it works even before propagation:
curl -v --resolve x1yoga.fi.gy:80:192.0.2.10 http://x1yoga.fi.gy/

# For HTTPS the same trick pins the address while Caddy still needs a valid
# cert for the name (so this only succeeds once TLS/DNS-01 has issued):
curl -v --resolve x1yoga.fi.gy:443:192.0.2.10 https://x1yoga.fi.gy/

# 4. Confirm the model's desired state and what Caddy was told to own:
swamp model method run @svendowideit/caddy audit caddy-status
swamp data get caddy-status audit --json | jq '.content.cadies[].dns'
curl -s localhost:2019/config/apps/dns_records | jq
```

If step 1 shows the value but step 2 is empty, wait out the TTL (here `10800`s =
3h) or flush a cached NXDOMAIN. If step 3 works but step 2 stays empty, the
record is right and it is purely propagation. If step 1 is empty, the record was
never written — check `applyDnsRecords` output and the provider token in the
`environmentFile`.

### Health contract

On the **status/default hostnames** — loopback plus every hostname the models
name (TLS subjects + explicit status hostnames) minus any hostname with its own
route — Caddy serves a health contract so the three common cases are always
testable:

| Path | Response |
| ---- | -------- |
| `/` | 200 — the status page |
| `/teapot` | 418 — via `github.com/hairyhenderson/caddy-teapot-module` |
| anything else | 404 — an explicit fallback (Caddy otherwise answers 200 for unrouted paths) |

Verify after a reconcile:

```sh
curl -s -o /dev/null -w '%{http_code}\n' http://localhost/        # 200
curl -s -o /dev/null -w '%{http_code}\n' http://localhost/teapot  # 418
curl -s -o /dev/null -w '%{http_code}\n' http://localhost/nope    # 404
```

The status page route is path-constrained to `/` so the fallback can own the
other paths. Set `healthRoutes=false` to omit the contract; a hostname that has
its own route is unaffected either way (its app handles its own paths).

### Why the unit has no hardening

Two systemd options that look sensible actively prevent an unprivileged user
service from binding 80/443, so `createService` omits them:

- **`LimitNPROC`** is per-UID for a systemd *user* service, so it counts every
  process and thread you are already running. A low value (e.g. `512`) makes
  Caddy's Go runtime fail to spawn a thread with `EAGAIN` and exit `status=2`
  ("failed to create new OS thread … may need to increase ulimit -u"). The user
  manager's `TasksMax` already bounds the slice.
- **`ProtectSystem=full` / `PrivateTmp=true`** require a mount namespace, which
  an unprivileged user service can only create inside a **child user
  namespace**. A process in a child userns cannot bind host privileged ports
  even with `CAP_NET_BIND_SERVICE` set: the kernel's `ns_capable()` check tests
  the network namespace's owning (parent) userns, so the bind fails `EACCES`.

If you do not need privileged ports, you can add hardening back by editing the
unit after `createService` (swamp will rewrite it on the next `createService`).

### The default status page

A fresh Caddy has no routes, so it answers nothing useful. `installCaddy`
(default) and `startService` install a status page showing:

- the installed Caddy version, the `@svendowideit/caddy` extension version that
  generated the page (read from the bundled `manifest.yaml` at run time — not the
  model's schema version), base domain, and the **configured** ACME email,
- whether `CAP_NET_BIND_SERVICE` is set (i.e. whether 80/443 will work),
- the **third-party plugins compiled into the binary** (parsed from
  `caddy list-modules --json`), grouped by Go package with version and module
  names, each linking to its repo/README — or a note that the binary is stock,
- the addresses Caddy is **listening on**, and
- a **Routes & services** list: every managed proxy/file route, plus the generated
  services — the Caddy admin API, this status page's own hostnames, and the health
  contract (`/` → 200, `/teapot` → 418, other → 404).

**It answers on every hostname your models name, as a fallback.** The page's
hostnames are the loopback set (`localhost`, `127.0.0.1`, `[::1]`) **plus every
hostname any model names explicitly** — TLS subjects, explicit status hostnames,
and the names of declared static DNS records — **minus any hostname that already
has its own route**. The `baseDomain` is **never** added on its own: a domain that
many hosts share is not a hostname, so the apex appears only if a model names it
explicitly (as a TLS subject or a DNS record). So:

- a named hostname (a TLS subject or DNS-record name such as `x1yoga.fi.gy`) is
  never a blank 404 — it serves the status page until a real route claims it;
- an explicit route always wins (the status route is written last);
- crucially, because the hostname now appears in a route match, **Caddy requests a
  certificate for it**. Caddy only issues certs for names it sees in a route, so
  without this a "configured" hostname would get no cert and `dig` would fail.

It is a single Caddy `static_response` route — no file on disk. Manage it
directly:

```sh
# (Re)install it after changing routes or domains, or set a custom title.
swamp model method run my-caddy configureStatusPage
swamp model method run my-caddy configureStatusPage --input title="My Caddy"

# Add your own links (label + url objects).
swamp model method run my-caddy configureStatusPage \
  --input 'extraLinks:json=[{"label":"Grafana","url":"http://localhost:3000"}]'

# Remove it if you want localhost to be handled by a real site.
swamp model method run my-caddy configureStatusPage --input disabled=true
```

Because `installCaddy` runs before the service exists, the status page is
installed on a best-effort basis there (it needs the admin API) and is reliably
(re)installed by `startService`; the `caddy-setup` workflow also calls
`configureStatusPage` after `start`. A status page is wanted by default, so a
bare model always has something to serve (on localhost at minimum).

### Plain HTTP / unprivileged ports

To run Caddy as an unprivileged systemd user service (no
`CAP_NET_BIND_SERVICE`) serving plain HTTP on non-resolvable or mDNS hostnames,
set `listenAddrs` to unprivileged ports and `autoHttps=off`. `listenAddrs` is
the HTTP server listen addresses used for routes added via the admin API
(default `[":443", ":80"]`). `autoHttps=off` disables both certificate
automation and HTTP→HTTPS redirects; use `disable_redirects` to keep cert
automation but skip the redirect server, or `disable_certs` to keep redirects
but skip issuance. `createService` writes these into the generated Caddyfile,
and the admin API config keeps them when adding routes.

### One command to see what's going on

You do **not** need to know (or look up) any model names. This single command
finds every caddy model in the repo, groups them by the Caddy they manage, merges
what each wants, reads each Caddy's live config, and prints a table plus the
drift:

```sh
# `<anyname>` is just a scratch instance to run the method on; it is
# auto-created and can be any name. Nothing is changed.
swamp model method run @svendowideit/caddy audit caddy-status
```

It prints, per Caddy:

```
# Caddy status
## x1yoga · caddy — ✓ in sync
- Models: `otel-caddy`, `caddy-web`
- Admin API: localhost:2019
| URL (route)       | Kind  | Target         | Wanted by  |
| alpha.otel.fi.gy  | proxy | 127.0.0.1:8081 | otel-caddy |
| beta.otel.fi.gy   | proxy | 127.0.0.1:8082 | caddy-web  |
```

`✗ DRIFT` and "Wanted but not live" / "Live but not wanted" lines appear when the
merged desire and the running config disagree; `⚠ unreachable` when a Caddy's
admin API can't be read. The output also includes an **Unmerged** table — each
model's *own* desired state before merging — and a **Next commands** block with
the exact commands to inspect each layer, so you never have to guess or look
elsewhere. The same data is stored for scripting:

```sh
swamp data get caddy-status audit --json | jq '.content.cadies[] | {
  target, models, unmerged, desiredRoutes, onlyDesired, onlyActual, inSync,
  nextCommands }'
```

Three layers, each inspectable and each named in the Next commands output:

- **Unmerged** — one row per model (`unmerged` in the output, or
  `swamp data get <model> desired --json | jq .content`).
- **Merged** — `plan`'s `desiredConfig` (the whole config the extension would
  apply), or `swamp data get <runModel> plan --json | jq '.content.desiredConfig'`.
- **Actual** — the live config at the admin API.

A `TLS / DNS` section reports the certificate layer too, so a DNS-01 setup is not
hidden:

```
TLS / DNS:
- Desired (by `my-caddy`): provider `gandi`, email `admin@example.com`,
  subjects `*.example.com`, creds bearer_token
- Live: `*.example.com` (DNS-01 via `gandi`)
- Plugins wanted: github.com/caddy-dns/gandi — all compiled in
- Env file: `~/.config/caddy/dns.env` — present, keys: GANDI_BEARER_TOKEN
- TLS in sync: ✓
```

It compares the provider/email/subjects and credential fields your models want
against the running TLS config, checks each wanted plugin is compiled into the
binary (and names any missing ones — re-run `installCaddy`), and verifies the
`environmentFile` exists with the expected keys. If the driver and env file are
set up but no model has run `configureTls` yet, the section says so and tells you
to run it.

It also reports **certificates actually issued** (read from Caddy's data
directory) and lists any desired subject with no cert yet:

```
- Live config: `x1yoga.fi.gy` (DNS-01 via `gandi`)
- Certificates issued: NONE yet — still pending: `x1yoga.fi.gy`
```

That distinction matters: "config present" is not "certificate issued". When a
cert is pending, the ACME failure is in the Caddy log
(`journalctl --user -u caddy`) — e.g. a Gandi PAT without record-write
permission returns `LiveDNS returned a 403 (Access was denied to this resource)`.

To compare the **whole desired config** against the **live config** for one
Caddy, use `plan` (same merge, but stores both full configs):

```sh
swamp model method run @svendowideit/caddy plan caddy-status
swamp data get caddy-status plan --json \
  | jq '.content.desiredConfig' > /tmp/desired.json
swamp data get caddy-status plan --json \
  | jq '.content.actualConfig'  > /tmp/actual.json
diff -u /tmp/desired.json /tmp/actual.json
```

The three layers, if you want them separately:

| Layer | Meaning | Where |
| ----- | ------- | ----- |
| **Desired** | what the models want (one file each) | `swamp data get <model> desired --json` |
| **Merged/actions** | what reconcile computed & applied | `swamp data get <model> reconcile --json` |
| **Actual** | what the running Caddy serves | `curl -s http://localhost:2019/config/ \| jq` |

`onlyDesired` non-empty means a model wants a route that is **not** live (re-run
the mutating method; a reconcile normally does it). `onlyActual` non-empty means
a swamp-tagged route is live that no model wants (a leftover; the next reconcile
removes it). `foreignRoutes` are routes added through the admin API by hand —
swamp never removes these. Routes are tagged `swamp:<model>:<host>`, so you can
also list just ours from Caddy:

```sh
curl -s http://localhost:2019/config/apps/http/servers/srv0/routes \
  | jq '[.[] | select(."@id" | startswith("swamp:")) | {id: ."@id", hosts: [.match[].host[]]}]'
```

Checking one hostname end-to-end:

```sh
swamp model method run @svendowideit/caddy ensureDnsProxy caddy-web \
  --input hostname=shop.example.com --input upstream=127.0.0.1:8080

# desired: shop.example.com should be here
swamp data get caddy-web desired --json | jq '.content.routes[].hostname'
# actual: and the live config should agree
curl -s http://localhost:2019/config/apps/http/servers/srv0/routes | jq '[.[]."@id"]'
# 3. if they differ, plan tells you which side is missing what
swamp model method run otel-caddy plan
swamp data get otel-caddy plan --json | jq '.content | {onlyDesired, onlyActual, inSync}'
```

Note DNS is a separate system: a route existing in Caddy does not create a DNS
record (that is `@svendowideit/libdns` / your provider's API, §7.1 of the plan),
so `dig` failing while the route exists is expected until the record is added.

### Config persistence

Routes are applied live via the admin API, not written to the Caddyfile. Caddy
autosaves the running JSON config (to `~/.config/caddy/autosave.json`), and the
systemd unit runs with `--resume` so the service comes back with exactly the
config it had before a restart:

```
ExecStart=... run --resume --config <Caddyfile> --adapter caddyfile
```

Replacing the binary (upgrade) clears file capabilities, which is why
`upgradeCaddy` reapplies `CAP_NET_BIND_SERVICE` after the download — otherwise a
running 443 listener would fail to come back up.

On a fresh install there is no autosave file yet, so Caddy falls back to the
generated Caddyfile; on subsequent restarts it resumes the last admin-API
config, so proxy routes survive `stopService` / `restartService` and reboots.
There is no `ExecReload` pointing at the Caddyfile — doing so would discard the
admin-API config.

### Bad model rejection

Every model's desired state is validated before it joins the merged Caddy
config. A model with an invalid `baseDomain`, `listenAddrs`, `routeIp`, route
(hostname/upstream/root/rootPath), TLS subject/provider env name, DNS record
(type/value/zone) or `adminApiAddr` is **rejected by name** and excluded from
the merge; the valid models still apply. The rejection is logged at error level
and recorded in the `reconcile`/`plan` resources under `rejected`, so a test or
an operator can see exactly which model was ignored and why. This is how a bad
model is prevented from poisoning the whole Caddy config.

**The config file is owned by this extension.** Nothing else should write
`autosave.json`, a Caddyfile, or any other Caddy config directly, and nothing
else should run the `caddy` binary. Add routes with `addRoute` (or
`ensureDnsProxy` / `serveSettings`); the extension validates the merge and
applies it through the admin API, and Caddy keeps its working config if the new
one is rejected.

### Requirements

- Linux with systemd (user services enabled).
- `systemctl --user` works in the environment the model runs in.
- Network access to `caddyserver.com` to download the binary.
- Binding privileged ports (80/443) as a user service requires
  `CAP_NET_BIND_SERVICE`; the admin API port (2019) is unprivileged.

### Notes

- The admin API is powerful; Caddy recommends protecting it. Bind it to a
  permissioned Unix socket by setting `adminApiAddr: unix//path/to/socket`
  (the extension's client talks over it), or front it with an auth proxy and
  set `adminApiToken`.
- The admin endpoint is written to the Caddyfile's `admin` global option. Caddy
  v2.11+ removed the `caddy run --admin` CLI flag, so the systemd unit does not
  pass `--admin`.
- The bundled workflows `@svendowideit/caddy-setup` (fresh install, in order) and
  `@svendowideit/caddy-upgrade` (upgrade in place) ship with the extension; all
  their steps are idempotent. To point a hostname at a backend use the
  `ensureDnsProxy` method.

## Testing

This extension ships a black-box acceptance suite (`test-factory.yaml` +
`test/bind/`) that runs it inside containers, end to end, with no real DNS or
network access. `@svendowideit/test-factory` reads the file and stands up the
container system it declares:

- **`bind`** — an authoritative BIND for `example.com`, accepting RFC2136
  dynamic updates over TSIG (the same key Caddy's `dns.providers.rfc2136` writes
  with).
- **`harness`** — the swamp container, on **two networks** so it has two IP
  endpoints; Caddy is installed and run here as a systemd *user* service.

The tests form an ordered narrative that builds one running Caddy and exercises
it:

1. **Install + service + health contract** — the binary downloads with the
   `rfc2136` provider, the systemd user service starts and its admin API comes
   up, and each configured hostname serves `/` -> 200, `/teapot` -> 418, other ->
   404.
2. **Write A records** — `applyDnsRecords` writes the declared records into BIND;
   `dig @bind` proves `alpha` resolves to both endpoints, `beta` to the first,
   and `gamma` to the second.
3. **Edit and delete** — re-editing `dnsRecords` prunes/changes records (alpha
   drops an endpoint, beta moves, delta is added as a CNAME) and `dnsRemovals`
   deletes an RRset; `dig` confirms the result.

Run it on a systemd distro (the model drives a systemd user service):

```sh
# One scenario: Ubuntu + systemd, standalone.
swamp model @svendowideit/test-factory method run test tf \
  --input manifest=extensions/models/caddy/manifest.yaml \
  --input scenario=ubuntu-systemd-standalone

# Read the per-test breakdown (prose, assertions, and full step output).
swamp report get @svendowideit/test-factory-report --model tf --markdown
```

The suite needs a local container runtime and network access to the swamp
release download and `caddyserver.com`. The bind assets are in `test/bind/`
(`Dockerfile.txt`, `named.conf`, `db.example.com`, `tsig.key`; the Dockerfile is
`.txt` because swamp's `additionalFiles` allowlist only accepts text files).

## License

MIT — see LICENSE.txt.
