/**
 * `@svendowideit/lastshelf` — install, update and serve The Last Shelf.
 *
 * The Last Shelf (https://thelastshelf.org) is a Docker server app: a web UI, a
 * libtorrent peer port, and a qBittorrent container it downloads through. The
 * vendor's install is `curl` two files, edit `.env`, `docker compose up -d`.
 * This model does the same thing — the same two images, the same two services,
 * the same private network — but from typed global arguments, idempotently, with
 * every byte the app writes on the data partition you name, and with both web
 * UIs published on loopback for Caddy to serve under their own hostnames.
 *
 * Deliberate design decisions:
 *
 * - **One workflow, install-or-update.** `@svendowideit/lastshelf-install` runs
 *   `resolve` → `install` → two Caddy proxies → DNS → `status` → `guidance`. It
 *   creates the model on first run and updates it on every later run, so there
 *   is no separate upgrade path and nothing to type but the workflow name.
 * - **Every knob is a global argument on the model**, not a workflow input. To
 *   change something: `swamp model edit lastshelf --global-arg key=value`, then
 *   re-run the workflow.
 * - **The host ports are not configuration.** Caddy terminates TLS and proxies
 *   by hostname, so which loopback port the container publishes is an
 *   implementation detail: `install` picks a free one on first run, records it
 *   in the generated compose file, and reuses it forever after. That also means
 *   a host where 8765/8080 are already taken needs no input at all.
 * - **Two web UIs, two hostnames, derived not asked for.** The app's UI and
 *   qBittorrent's WebUI are each proxied as `<label>.<hostFqdn>`, where
 *   `hostFqdn` is the machine's own A record in the Caddy model that owns this
 *   host (e.g. `xeon.fi.gy`), so the routes are `lastshelf.xeon.fi.gy` and
 *   `qtorrent.xeon.fi.gy`. Caddy derives their TLS subjects and A records from
 *   the routes; this extension never writes a Caddy config and no DNS is
 *   declared here.
 * - **The password is generated, not typed.** On first install the model makes
 *   a strong `LASTSHELF_PASSWORD`, stores it in `vaultName` (creating that vault
 *   if needed) and writes it only to a 0600 `.env`. `guidance` prints the exact
 *   command that reveals it.
 * - **Bind mounts are absolute.** The vendor's compose file uses `./data` and
 *   `./downloads`; a generated file that lives anywhere else would silently
 *   write to a different disk. Every host path is resolved from `dataRoot` and
 *   rendered absolute.
 *
 * All logic that can be pure is pure and exported for unit testing; the only
 * side effects are directory/file writes, `docker compose` calls, `swamp` CLI
 * calls (caddy discovery, vault), and HTTP probes.
 *
 * @module
 */

import { z } from "npm:zod@4";

// ---------------------------------------------------------------------------
// Constants: the vendor's fixed contract
// ---------------------------------------------------------------------------

/** Upstream image; the tag may be overridden by the `image` global arg. */
export const DEFAULT_IMAGE =
  "git.thelastshelf.org/thelastshelf/lastshelf:latest";

/** The bundled qBittorrent image the vendor composes alongside the app. */
export const DEFAULT_QBIT_IMAGE = "lscr.io/linuxserver/qbittorrent:latest";

/** Vendor catalog server, used when the vault has no LASTSHELF_SERVER_KEY. */
export const DEFAULT_CATALOG_SERVER = "https://catalog.thelastshelf.org";

/** Port the app's web UI listens on *inside* the container (fixed by image). */
export const APP_HTTP_PORT = 8765;

/** qBittorrent's web UI port inside the container. */
export const QBIT_WEBUI_PORT = 8080;

/** Port the vendor maps for the app's torrent peer traffic (TCP + UDP). */
export const APP_PEER_PORT = 6891;

/** Port the vendor maps for qBittorrent's peer traffic (TCP + UDP). */
export const QBIT_PEER_PORT = 6881;

/** Default host root for all persisted state. */
export const DEFAULT_DATA_ROOT = "/data/lastshelf";

/** Vault this model reads and stores its secrets in. */
export const DEFAULT_VAULT_NAME = "lastshelf";

/** Hostname label for the app's UI. */
export const APP_ROUTE_LABEL = "lastshelf";

/** Hostname label for qBittorrent's WebUI. */
export const QBIT_ROUTE_LABEL = "qtorrent";

/** The directories created under `dataRoot`. */
export const DATA_SUBDIRS = ["data", "downloads", "qbittorrent"] as const;

// ---------------------------------------------------------------------------
// Global arguments — the whole configuration surface
// ---------------------------------------------------------------------------

const RuntimeSchema = z.enum(["docker", "podman"]);

const GlobalArgsSchema = z.object({
  dataRoot: z.string().min(1).default(DEFAULT_DATA_ROOT).describe(
    "Host directory that holds ALL persisted state (app data, the book " +
      "downloads, qBittorrent config). Point this at the data partition.",
  ),
  bindAddress: z.string().min(1).default("127.0.0.1").describe(
    "Loopback address both web UIs are published on. Keep 127.0.0.1: the app's " +
      "own connection is not encrypted, and Caddy is the public door",
  ),
  appPort: z.number().int().min(0).max(65535).default(0).describe(
    "Loopback port for the app's web UI. 0 (the default) picks a free port on " +
      "first install and reuses the port recorded in the compose file after " +
      "that, so it is never something you have to choose",
  ),
  qbitPort: z.number().int().min(0).max(65535).default(0).describe(
    "Loopback port for qBittorrent's WebUI. 0 picks a free port, same as appPort",
  ),
  peerPort: z.number().int().min(0).max(65535).default(APP_PEER_PORT).describe(
    "Host port for the app's torrent peer traffic, published on TCP and UDP on " +
      "every interface so other people can download from you. 0 publishes none",
  ),
  qbitPeerPort: z.number().int().min(0).max(65535).default(QBIT_PEER_PORT)
    .describe(
      "Host port for qBittorrent's torrent peer traffic, TCP and UDP. 0 " +
        "publishes none",
    ),
  runtime: RuntimeSchema.default("docker").describe(
    "Container runtime to drive (docker or podman)",
  ),
  image: z.string().min(1).default(DEFAULT_IMAGE).describe(
    "The Last Shelf image. Pin a tag for a reproducible host; :latest makes " +
      "every workflow run an update",
  ),
  qbitImage: z.string().min(1).default(DEFAULT_QBIT_IMAGE).describe(
    "qBittorrent image composed beside the app",
  ),
  projectName: z.string().default("").describe(
    "Compose project (and container name prefix); empty derives it from the " +
      "model name",
  ),
  lastShelfUser: z.string().min(1).default("lastshelf").describe(
    "Web UI user name in .env (LASTSHELF_USER)",
  ),
  qbitUser: z.string().default("admin").describe(
    "qBittorrent WebUI user in .env (QBIT_USER)",
  ),
  puid: z.number().int().min(0).default(1000).describe(
    "UID that owns dataRoot and that both containers run as",
  ),
  pgid: z.number().int().min(0).default(1000).describe(
    "GID that owns dataRoot and that both containers run as",
  ),
  catalogServer: z.string().default(DEFAULT_CATALOG_SERVER).describe(
    "Catalog server written to .env as LASTSHELF_SERVER",
  ),
  vaultName: z.string().min(1).default(DEFAULT_VAULT_NAME).describe(
    "Vault holding LASTSHELF_PASSWORD (generated on first install, and " +
      "optionally QBIT_PASSWORD / LASTSHELF_SERVER_KEY). Auto-created if absent",
  ),
  caddyModelName: z.string().default("").describe(
    "The @svendowideit/caddy model that owns this host. Empty auto-selects it " +
      "when the repo defines exactly one",
  ),
  appHostname: z.string().default("").describe(
    "Override the app's hostname. Empty derives lastshelf.<host>.<domain> from " +
      "the caddy model",
  ),
  qbitHostname: z.string().default("").describe(
    "Override qBittorrent's hostname. Empty derives qtorrent.<host>.<domain> " +
      "from the caddy model",
  ),
  restartPolicy: z.string().default("unless-stopped").describe(
    "Container restart policy for both services",
  ),
  healthTimeoutMs: z.number().int().positive().default(180000).describe(
    "How long install waits for the app's web UI after a (re)start. The first " +
      "start downloads the catalog",
  ),
  extraEnv: z.record(z.string(), z.string()).default({}).describe(
    "Extra environment variables for the app container, merged over the " +
      "generated ones",
  ),
}).strict();

/** The parsed global arguments of one model instance. */
export type GlobalArgs = z.infer<typeof GlobalArgsSchema>;

const NoArgsSchema = z.object({}).describe("No arguments");

const StatusArgsSchema = z.object({
  measureDisk: z.boolean().default(false).describe(
    "Also walk the data and downloads directories (du) and read free space " +
      "(df); can be slow on a large library",
  ),
});
const LogsArgsSchema = z.object({
  service: z.string().default("").describe(
    "Service to show logs for (lastshelf, qbittorrent); empty shows both",
  ),
  lines: z.number().int().min(1).max(5000).default(200).describe(
    "Trailing lines per service",
  ),
});
const StopArgsSchema = z.object({
  remove: z.boolean().default(false).describe(
    "Delete the containers (compose down) instead of only stopping them. The " +
      "data partition is never touched",
  ),
});
const RemoveArgsSchema = z.object({
  purgeData: z.boolean().default(false).describe(
    "Also delete dataRoot — app state, the book library, qBittorrent's config " +
      "(destructive and irreversible)",
  ),
});

type StatusArgs = z.infer<typeof StatusArgsSchema>;
type LogsArgs = z.infer<typeof LogsArgsSchema>;
type StopArgs = z.infer<typeof StopArgsSchema>;
type RemoveArgs = z.infer<typeof RemoveArgsSchema>;

// ---------------------------------------------------------------------------
// Output schemas
// ---------------------------------------------------------------------------

const ServiceStateSchema = z.object({
  name: z.string(),
  service: z.string(),
  state: z.string(),
  health: z.string(),
  image: z.string(),
  status: z.string(),
});

const DiskSchema = z.object({
  measured: z.boolean(),
  dataBytes: z.number().int().nonnegative(),
  downloadsBytes: z.number().int().nonnegative(),
  availBytes: z.number().int().nonnegative(),
});

const TopologySchema = z.object({
  caddyModel: z.string(),
  baseDomain: z.string(),
  hostFqdn: z.string(),
  hostIp: z.string(),
  zone: z.string(),
  serviceName: z.string(),
  target: z.string(),
  appHostname: z.string(),
  qbitHostname: z.string(),
  reason: z.string(),
  resolvedAt: z.string(),
});

const InstallSchema = z.object({
  projectName: z.string(),
  image: z.string(),
  qbitImage: z.string(),
  dataRoot: z.string(),
  composePath: z.string(),
  envPath: z.string(),
  directories: z.array(z.string()),
  appPort: z.number().int(),
  qbitPort: z.number().int(),
  appUpstream: z.string(),
  qbitUpstream: z.string(),
  localAppUrl: z.string(),
  localQbitUrl: z.string(),
  lastShelfUser: z.string(),
  vaultName: z.string(),
  reachable: z.boolean(),
  qbitReachable: z.boolean(),
  authenticated: z.boolean(),
  statusCode: z.number().int(),
  qbitStatusCode: z.number().int(),
  filesWritten: z.array(z.string()),
  composeApplied: z.boolean(),
  pulled: z.boolean(),
  imageUpdated: z.boolean(),
  passwordSource: z.string(),
  services: z.array(ServiceStateSchema),
  warnings: z.array(z.string()),
  installedAt: z.string(),
});

const StatusSchema = z.object({
  projectName: z.string(),
  dataRoot: z.string(),
  composePath: z.string(),
  running: z.boolean(),
  serviceCount: z.number().int().nonnegative(),
  services: z.array(ServiceStateSchema),
  appPort: z.number().int(),
  qbitPort: z.number().int(),
  localAppUrl: z.string(),
  localQbitUrl: z.string(),
  lastShelfUser: z.string(),
  vaultName: z.string(),
  reachable: z.boolean(),
  qbitReachable: z.boolean(),
  authenticated: z.boolean(),
  statusCode: z.number().int(),
  disk: DiskSchema,
  checkedAt: z.string(),
});

const LogsSchema = z.object({
  projectName: z.string(),
  service: z.string(),
  lines: z.number().int().positive(),
  text: z.string(),
  truncated: z.boolean(),
  fetchedAt: z.string(),
});

const StopSchema = z.object({
  projectName: z.string(),
  removed: z.boolean(),
  services: z.array(ServiceStateSchema),
  stoppedAt: z.string(),
});

const RemoveSchema = z.object({
  projectName: z.string(),
  composePath: z.string(),
  dataRoot: z.string(),
  containersRemoved: z.boolean(),
  dataRemoved: z.boolean(),
  dataRemoveError: z.string().default(""),
  removedAt: z.string(),
});

const GuidanceSchema = z.object({
  appHostname: z.string(),
  qbitHostname: z.string(),
  localAppUrl: z.string(),
  localQbitUrl: z.string(),
  dataRoot: z.string(),
  vaultName: z.string(),
  revealCommand: z.string(),
  guidance: z.string(),
  generatedAt: z.string(),
});

// ---------------------------------------------------------------------------
// Pure helpers — paths and identity
// ---------------------------------------------------------------------------

/**
 * Expand a leading `~` to `$HOME` (Deno does not expand it in paths). The home
 * directory is injectable so the helper stays pure and unit-testable.
 */
export function expandHome(path: string, homeDir?: string): string {
  if (!path.startsWith("~")) return path;
  const home = homeDir ?? Deno.env.get("HOME") ?? "~";
  if (path === "~") return home;
  if (path.startsWith("~/")) return `${home}${path.slice(1)}`;
  return path;
}

/** Whether a string carries a control character (a newline, a NUL, a tab). */
export function hasControlChars(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/** The host paths one installation owns, all derived from `dataRoot`. */
export interface Layout {
  /** Absolute host root; also where the generated compose file and .env live. */
  dataRoot: string;
  /** The app's `/data` — lists, rules, settings, piece-engine state. */
  dataDir: string;
  /** The app's and qBittorrent's `/downloads` — the books. */
  downloadsDir: string;
  /** qBittorrent's `/config`. */
  qbitConfigDir: string;
  /** Generated compose file (owned by this model). */
  composePath: string;
  /** Generated `.env` (mode 0600; holds the app password). */
  envPath: string;
}

/** Resolve every host path from `dataRoot`. Throws on a relative root. */
export function layoutFor(dataRoot: string, homeDir?: string): Layout {
  const root = expandHome(dataRoot.trim(), homeDir).replace(/\/+$/, "");
  if (!root.startsWith("/")) {
    throw new Error(
      `dataRoot must be an absolute host path (got '${dataRoot}'); it is a ` +
        `bind-mount source handed to the container runtime`,
    );
  }
  return {
    dataRoot: root,
    dataDir: `${root}/data`,
    downloadsDir: `${root}/downloads`,
    qbitConfigDir: `${root}/qbittorrent`,
    composePath: `${root}/docker-compose.yml`,
    envPath: `${root}/.env`,
  };
}

/**
 * Reject a `dataRoot` that cannot work, or that would make the generated
 * compose file wrong: compose interpolates `$`, YAML needs no control
 * characters, and `/` would put the app's state at the filesystem root.
 */
export function validateDataRoot(dataRoot: string): string[] {
  const raw = dataRoot.trim();
  const errors: string[] = [];
  if (!raw) {
    errors.push("dataRoot must not be empty.");
    return errors;
  }
  if (!raw.startsWith("/") && !raw.startsWith("~/") && raw !== "~") {
    errors.push(
      `dataRoot must be an absolute path (got '${raw}'), because it is the ` +
        `bind-mount source in the generated compose file.`,
    );
  }
  if (raw === "/" || raw === "~" || raw === "~/") {
    errors.push(
      `dataRoot must be a directory of its own (got '${raw}'): the app's ` +
        `data, downloads and qBittorrent config are created inside it.`,
    );
  }
  if (hasControlChars(raw)) {
    errors.push("dataRoot must not contain control characters or newlines.");
  }
  if (/["'`$\\]/.test(raw)) {
    errors.push(
      "dataRoot must not contain quotes, backticks, backslashes or '$' — " +
        "compose interpolates '$' and YAML needs the rest unquoted.",
    );
  }
  return errors;
}

/** A compose-safe project name derived from a swamp model name. */
export function projectNameFor(modelName: string, override: string): string {
  const chosen = override.trim() || `lastshelf-${modelName.trim()}`;
  const slug = chosen.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(
    /^-+|-+$/g,
    "",
  );
  return slug || "lastshelf";
}

/** Config problems that must be fixed before any container work starts. */
export function validateConfig(g: GlobalArgs): string[] {
  const errors = validateDataRoot(g.dataRoot);
  if (g.appPort !== 0 && g.appPort === g.qbitPort) {
    errors.push(`appPort (${g.appPort}) and qbitPort (${g.qbitPort}) collide.`);
  }
  if (
    g.peerPort !== 0 && g.qbitPeerPort !== 0 && g.peerPort === g.qbitPeerPort
  ) {
    errors.push(
      `peerPort (${g.peerPort}) and qbitPeerPort (${g.qbitPeerPort}) collide.`,
    );
  }
  for (
    const [name, value] of [
      ["appPort", g.appPort],
      ["qbitPort", g.qbitPort],
      ["peerPort", g.peerPort],
      ["qbitPeerPort", g.qbitPeerPort],
    ] as const
  ) {
    if (value !== 0 && (value === APP_HTTP_PORT || value === QBIT_WEBUI_PORT)) {
      errors.push(
        `${name} (${value}) is a container-internal port; publishing it on the ` +
          `host would collide with the published UI. Leave it 0 to auto-pick.`,
      );
    }
  }
  if (!g.image.trim()) errors.push("image must not be empty.");
  if (!g.qbitImage.trim()) errors.push("qbitImage must not be empty.");
  if (!g.lastShelfUser.trim()) errors.push("lastShelfUser must not be empty.");
  if (!g.vaultName.trim()) errors.push("vaultName must not be empty.");
  for (
    const [name, value] of [["image", g.image], [
      "qbitImage",
      g.qbitImage,
    ]] as const
  ) {
    if (!/^[A-Za-z0-9_.:/-]+$/.test(value)) {
      errors.push(`${name} '${value}' has characters compose cannot use.`);
    }
  }
  return errors;
}

// ---------------------------------------------------------------------------
// Pure helpers — names, routes, facts
// ---------------------------------------------------------------------------

/**
 * `<label>.<hostFqdn>`, unless the label is already there. `hostFqdn` is the
 * machine's own record from the caddy model (`xeon.fi.gy`), so the route is
 * `lastshelf.xeon.fi.gy` — the same shape every other extension's route has.
 */
export function routeHostnameFor(label: string, hostFqdn: string): string {
  const host = hostFqdn.trim().replace(/^\.+/, "");
  if (!host) return "";
  const prefix = `${label}.`;
  return host.startsWith(prefix) ? host : `${prefix}${host}`;
}

/** The zone a record with `name` belongs to, given a fallback. */
export function deriveZone(name: string, zone: string): string {
  if (zone) return zone;
  const parts = name.split(".").filter(Boolean);
  return parts.length >= 2 ? parts.slice(-2).join(".") : name;
}

/** This machine's hostname (`Deno.hostname()`, minus any domain part). */
export function machineHostname(): string {
  try {
    return Deno.hostname().split(".")[0].toLowerCase();
  } catch {
    return (Deno.env.get("HOSTNAME") ?? "").split(".")[0].toLowerCase();
  }
}

/** What one `@svendowideit/caddy` model says about the host it owns. */
export interface CaddyFacts {
  modelName: string;
  baseDomain: string;
  /** The machine's own FQDN — the deepest A/AAAA record under baseDomain. */
  hostFqdn: string;
  hostIp: string;
  zone: string;
  serviceName: string;
  target: string;
}

/**
 * Read a caddy model's facts from its `swamp model get --json` payload.
 *
 * The host's own name is the A/AAAA record under the base domain whose leftmost
 * label is this machine's hostname; when none matches, the deepest record wins
 * (the host's own record rather than the zone apex). That is the same rule
 * `@svendowideit/swamp-serve` and `@svendowideit/network-status` use, so every
 * extension on a host lands under the same `<service>.<host>.<domain>`.
 */
export function parseCaddyFacts(
  modelName: string,
  payload: unknown,
  hostname = "",
): CaddyFacts {
  const raw = (payload ?? {}) as Record<string, unknown>;
  const globals = (raw.globalArguments ?? raw) as Record<string, unknown>;
  const baseDomain = typeof globals.baseDomain === "string"
    ? globals.baseDomain
    : "";
  const serviceName = typeof globals.serviceName === "string"
    ? globals.serviceName
    : "";
  const target = typeof globals.target === "string" ? globals.target : "";
  const records = Array.isArray(globals.dnsRecords)
    ? (globals.dnsRecords as Array<Record<string, unknown>>)
    : [];
  const base = baseDomain.toLowerCase().replace(/^\.+/, "");
  const shortHost = hostname.split(".")[0].toLowerCase();

  const candidates: Array<{ name: string; ip: string; zone: string }> = [];
  for (const record of records) {
    if (typeof record.name !== "string" || typeof record.type !== "string") {
      continue;
    }
    const type = record.type.toUpperCase();
    if (type !== "A" && type !== "AAAA") continue;
    const name = record.name.toLowerCase();
    if (base && name !== base && !name.endsWith(`.${base}`)) continue;
    const value = Array.isArray(record.value) ? record.value : [];
    const ip = value.find((v): v is string => typeof v === "string" && !!v);
    if (!ip) continue;
    candidates.push({
      name,
      ip,
      zone: typeof record.zone === "string" ? record.zone : "",
    });
  }
  const named = candidates.find(
    (c) => shortHost !== "" && c.name.split(".")[0] === shortHost,
  );
  const deepest = candidates.slice().sort(
    (a, b) => b.name.split(".").length - a.name.split(".").length,
  )[0];
  const chosen = named ?? deepest;
  const hostFqdn = chosen?.name ?? base;
  return {
    modelName,
    baseDomain,
    hostFqdn,
    hostIp: chosen?.ip ?? "",
    zone: deriveZone(hostFqdn, chosen?.zone ?? ""),
    serviceName,
    target,
  };
}

/** The two hostnames this installation is served on. */
export function hostnamesFor(
  g: Pick<GlobalArgs, "appHostname" | "qbitHostname">,
  facts: CaddyFacts,
): { appHostname: string; qbitHostname: string } {
  const anchor = facts.hostFqdn || facts.baseDomain;
  return {
    appHostname: g.appHostname.trim() ||
      routeHostnameFor(APP_ROUTE_LABEL, anchor),
    qbitHostname: g.qbitHostname.trim() ||
      routeHostnameFor(QBIT_ROUTE_LABEL, anchor),
  };
}

/**
 * The Caddy instance a model manages: peers are models with the same
 * (target, serviceName). Several models for one Caddy is normal and additive —
 * `@svendowideit/caddy` merges every peer's desired state — so the group, not
 * the model count, decides whether this repo has one Caddy or several.
 */
export function caddyGroupKey(facts: CaddyFacts): string {
  return `${facts.serviceName.trim() || "caddy"}|${facts.target.trim()}`;
}

/** The peer to read baseDomain/hostFqdn from: the most specific one wins. */
function representativeFor(peers: CaddyFacts[]): CaddyFacts {
  const rank = (facts: CaddyFacts): number =>
    (facts.hostIp ? 2 : 0) + (facts.hostFqdn.split(".").length);
  return peers.slice().sort((a, b) => {
    const diff = rank(b) - rank(a);
    return diff !== 0 ? diff : a.modelName.localeCompare(b.modelName);
  })[0];
}

/**
 * Pick the Caddy that owns this host: the model named by `caddyModelName`, or —
 * with one distinct Caddy in the repo, whatever the number of additive peer
 * models — its representative. Several distinct Caddies is a real ambiguity
 * (two hosts, two domains), so it says so instead of guessing.
 */
export function pickCaddyModel(
  facts: CaddyFacts[],
  explicit: string,
): { chosen: CaddyFacts | null; reason: string } {
  const wanted = explicit.trim();
  if (wanted) {
    const found = facts.find((f) => f.modelName === wanted) ?? null;
    return {
      chosen: found,
      reason: found
        ? `caddyModelName names '${wanted}'`
        : `caddyModelName names '${wanted}' but no such @svendowideit/caddy model exists`,
    };
  }
  const usable = facts.filter((f) => f.baseDomain);
  const groups = new Map<string, CaddyFacts[]>();
  for (const factsEntry of usable) {
    const key = caddyGroupKey(factsEntry);
    groups.set(key, [...(groups.get(key) ?? []), factsEntry]);
  }
  if (groups.size === 1) {
    const peers = [...groups.values()][0];
    const chosen = representativeFor(peers);
    return {
      chosen,
      reason: peers.length === 1
        ? `the only @svendowideit/caddy model with a baseDomain is '${chosen.modelName}'`
        : `the repo's ${peers.length} @svendowideit/caddy models (${
          peers.map((p) => p.modelName).sort().join(", ")
        }) are additive peers for one Caddy (service '${
          chosen.serviceName || "caddy"
        }'), read from '${chosen.modelName}'`,
    };
  }
  if (groups.size === 0) {
    return {
      chosen: null,
      reason: facts.length === 0
        ? "no @svendowideit/caddy model exists; run `swamp workflow run @svendowideit/caddy-setup` first, or accept `lastshelf` reachable on loopback only"
        : "@svendowideit/caddy models exist but none has a baseDomain",
    };
  }
  return {
    chosen: null,
    reason: `${groups.size} distinct Caddies are configured (${
      [...groups.values()].map((peers) =>
        `${peers.map((p) => p.modelName).sort().join("+")} [${
          caddyGroupKey(peers[0])
        }]`
      ).sort().join(", ")
    }); set caddyModelName on this model to choose one`,
  };
}

// ---------------------------------------------------------------------------
// Pure helpers — generated files
// ---------------------------------------------------------------------------

/**
 * A `.env` value the vendor's flow writes unquoted. Compose's env-file parser
 * takes the rest of the line literally, so the only values it cannot carry are
 * ones with a newline (a second line), a leading quote (read as a quoted value)
 * or surrounding whitespace (trimmed).
 */
export function validateEnvValue(name: string, value: string): string[] {
  if (hasControlChars(value)) {
    return [`${name} must not contain newlines or control characters.`];
  }
  if (/^["']/.test(value)) {
    return [
      `${name} must not start with a quote: the .env file is written unquoted ` +
      `and compose would read the quotes as syntax.`,
    ];
  }
  if (value !== value.trim()) {
    return [`${name} must not start or end with whitespace.`];
  }
  return [];
}

/** The `.env` contract the app's `env_file` reads. */
export interface EnvFileOptions {
  lastShelfUser: string;
  lastShelfPassword: string;
  catalogServer: string;
  catalogServerKey: string;
  qbitUser: string;
  qbitPassword: string;
}

/** Render the `.env` the app container loads (vendor keys, fixed order). */
export function renderEnvFile(opts: EnvFileOptions): string {
  const lines = [
    "# Managed by @svendowideit/lastshelf — generated from the model's global",
    "# arguments. Change those and re-run the install workflow; do not edit.",
    "",
    "# User and password to open The Last Shelf from the browser.",
    `LASTSHELF_USER=${opts.lastShelfUser}`,
    `LASTSHELF_PASSWORD=${opts.lastShelfPassword}`,
    "",
    "# Catalog server (and its key, if it has one).",
    `LASTSHELF_SERVER=${opts.catalogServer}`,
    `LASTSHELF_SERVER_KEY=${opts.catalogServerKey}`,
    "",
    "# qBittorrent WebUI user and password. Leave the password empty: the app",
    "# downloads by itself through QBIT_URL.",
    `QBIT_USER=${opts.qbitUser}`,
    `QBIT_PASSWORD=${opts.qbitPassword}`,
    "",
  ];
  return lines.join("\n");
}

/** Parse a `.env` into a plain map (used to read back the generated password). */
export function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1);
    if (
      value.length >= 2 && value.startsWith("'") && value.endsWith("'")
    ) {
      value = value.slice(1, -1);
    } else if (
      value.length >= 2 && value.startsWith('"') && value.endsWith('"')
    ) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

/**
 * A generated app password: 24 characters from an alphabet without look-alikes
 * or anything the unquoted `.env` cannot carry (no quotes, `#`, `$` or spaces).
 */
export function generatePassword(length = 24): string {
  const alphabet = "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let out = "";
  for (const byte of bytes) out += alphabet[byte % alphabet.length];
  return out;
}

/** Everything the generated compose file needs. */
export interface ComposeOptions {
  projectName: string;
  image: string;
  qbitImage: string;
  envFilePath: string;
  dataDir: string;
  downloadsDir: string;
  qbitConfigDir: string;
  bindAddress: string;
  appPort: number;
  qbitPort: number;
  peerPort: number;
  qbitPeerPort: number;
  puid: number;
  pgid: number;
  restartPolicy: string;
  extraEnv: Record<string, string>;
}

/** Quote a YAML scalar only when the value is not plain-safe. */
export function yamlScalar(value: string): string {
  if (/^[A-Za-z0-9_./:@+=-]+$/.test(value)) return value;
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/**
 * Render the compose file: the vendor's two-service topology, with absolute
 * bind mounts under `dataRoot` and *both* web UIs published on `bindAddress`
 * only, so Caddy can serve each on its own hostname.
 *
 * The one deviation from the vendor's file is qBittorrent's WebUI: it is not
 * published there at all, which leaves it unreachable from outside the stack.
 * Publishing it on loopback is what makes a second hostname (and a second TLS
 * certificate) possible without exposing it to the network.
 */
export function renderComposeFile(opts: ComposeOptions): string {
  const appPorts = [`"${opts.bindAddress}:${opts.appPort}:${APP_HTTP_PORT}"`];
  if (opts.peerPort > 0) {
    appPorts.push(`"${opts.peerPort}:${APP_PEER_PORT}"`);
    appPorts.push(`"${opts.peerPort}:${APP_PEER_PORT}/udp"`);
  }
  const qbitPorts = [
    `"${opts.bindAddress}:${opts.qbitPort}:${QBIT_WEBUI_PORT}"`,
  ];
  if (opts.qbitPeerPort > 0) {
    qbitPorts.push(`"${opts.qbitPeerPort}:${QBIT_PEER_PORT}"`);
    qbitPorts.push(`"${opts.qbitPeerPort}:${QBIT_PEER_PORT}/udp"`);
  }
  const appEnv: Record<string, string> = {
    LASTSHELF_FOLDER: "/downloads",
    QBIT_URL: `http://qbittorrent:${QBIT_WEBUI_PORT}`,
    ...opts.extraEnv,
  };
  const lines: string[] = [
    "# Managed by @svendowideit/lastshelf — generated from the model's global",
    "# arguments. Change those and re-run the install workflow; do not edit.",
    "#",
    "# Same two services as the vendor's docker-compose.yml. Both web UIs are",
    "# published on bindAddress only (Caddy serves them by hostname), the peer",
    "# ports are published on every interface so other people can download from",
    "# you, and every bind mount is absolute so nothing lands beside this file.",
    `name: ${yamlScalar(opts.projectName)}`,
    "services:",
    "  lastshelf:",
    `    image: ${yamlScalar(opts.image)}`,
    `    restart: ${yamlScalar(opts.restartPolicy)}`,
    "    env_file:",
    `      - ${yamlScalar(opts.envFilePath)}`,
    "    environment:",
    ...Object.keys(appEnv).sort().map((key) =>
      `      ${yamlScalar(key)}: ${yamlScalar(appEnv[key])}`
    ),
    "    volumes:",
    `      - ${yamlScalar(`${opts.dataDir}:/data`)}`,
    `      - ${yamlScalar(`${opts.downloadsDir}:/downloads`)}`,
    "    ports:",
    ...appPorts.map((entry) => `      - ${entry}`),
    "    depends_on:",
    "      - qbittorrent",
    "  qbittorrent:",
    `    image: ${yamlScalar(opts.qbitImage)}`,
    `    restart: ${yamlScalar(opts.restartPolicy)}`,
    "    environment:",
    `      PUID: "${opts.puid}"`,
    `      PGID: "${opts.pgid}"`,
    `      WEBUI_PORT: "${QBIT_WEBUI_PORT}"`,
    "    volumes:",
    `      - ${yamlScalar(`${opts.qbitConfigDir}:/config`)}`,
    `      - ${yamlScalar(`${opts.downloadsDir}:/downloads`)}`,
    "    ports:",
    ...qbitPorts.map((entry) => `      - ${entry}`),
    "",
  ];
  return lines.join("\n");
}

/**
 * The host port a generated compose file publishes for one container port.
 * The compose file is the record of the chosen ports, so this is how a second
 * run reuses them instead of picking again.
 */
export function parseComposeHostPort(
  text: string,
  containerPort: number,
): number {
  const wanted = String(containerPort);
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s*-\s*"([^"]+)"\s*$/);
    if (!match) continue;
    const parts = match[1].split(":");
    if (parts.length < 2) continue;
    const container = parts[parts.length - 1].split("/")[0];
    if (container !== wanted) continue;
    const host = Number.parseInt(parts[parts.length - 2], 10);
    if (Number.isFinite(host) && host > 0) return host;
  }
  return 0;
}

/** Candidate host ports to try, in order: the preferred one, then a scan. */
export function portCandidates(
  preferred: number,
  base: number,
  tries = 40,
): number[] {
  if (preferred > 0) return [preferred];
  const out: number[] = [];
  for (let i = 0; i < tries; i++) out.push(base + i);
  return out;
}

/** The first candidate not already known to be taken. */
export function pickPort(
  candidates: number[],
  free: ReadonlySet<number>,
): number {
  for (const port of candidates) {
    if (free.has(port)) return port;
  }
  return 0;
}

// ---------------------------------------------------------------------------
// Pure helpers — runtime output and probes
// ---------------------------------------------------------------------------

/** One service as `docker compose ps` reports it. */
export interface ServiceState {
  name: string;
  service: string;
  state: string;
  health: string;
  image: string;
  status: string;
}

/**
 * Parse `compose ps --format json`. Compose emits one JSON object per line
 * (older releases emit a single JSON array), with capitalised keys; accept
 * both so a runtime upgrade cannot quietly report "nothing running".
 */
export function parseComposePs(text: string): ServiceState[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  let rows: Record<string, unknown>[] = [];
  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) rows = parsed as Record<string, unknown>[];
    } catch {
      rows = [];
    }
  } else {
    for (const line of trimmed.split(/\r?\n/)) {
      const candidate = line.trim();
      if (!candidate) continue;
      try {
        const parsed = JSON.parse(candidate);
        if (parsed && typeof parsed === "object") {
          rows.push(parsed as Record<string, unknown>);
        }
      } catch {
        // A stray log line is not a service record.
      }
    }
  }
  const pick = (row: Record<string, unknown>, ...keys: string[]): string => {
    for (const key of keys) {
      const value = row[key];
      if (typeof value === "string" && value) return value;
    }
    return "";
  };
  return rows.map((row) => ({
    name: pick(row, "Name", "name"),
    service: pick(row, "Service", "service"),
    state: pick(row, "State", "state"),
    health: pick(row, "Health", "health"),
    image: pick(row, "Image", "image"),
    status: pick(row, "Status", "status"),
  }));
}

/** Whether a compose ps report shows every service of the stack running. */
export function allRunning(services: ServiceState[], expected = 2): boolean {
  if (services.length < expected) return false;
  return services.every((s) => s.state.toLowerCase() === "running");
}

/** `Basic` authorization header for the app's login. */
export function basicAuthHeader(user: string, password: string): string {
  const raw = `${user}:${password}`;
  const bytes = new TextEncoder().encode(raw);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `Basic ${btoa(binary)}`;
}

/** The result of probing one web UI. */
export interface Probe {
  /** The UI answered with any HTTP status. */
  reachable: boolean;
  /** The status was 2xx/3xx, i.e. the login page answered. */
  authenticated: boolean;
  statusCode: number;
  /** How many times it was asked (1 for a single probe, more for a poll). */
  attempts?: number;
}

/**
 * Classify one probe response. The app answers 401 without credentials, which
 * proves it is up but says nothing about the password, so the two are reported
 * separately rather than collapsed into a single "healthy".
 */
export function classifyProbe(statusCode: number): {
  reachable: boolean;
  authenticated: boolean;
} {
  return {
    reachable: statusCode > 0,
    authenticated: statusCode >= 200 && statusCode < 400,
  };
}

/** `du -sb` output → bytes (0 when it could not be measured). */
export function parseDuBytes(text: string): number {
  const first = text.trim().split(/\s+/)[0] ?? "";
  const parsed = Number.parseInt(first, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

/** `df -B1 --output=avail` output → available bytes (0 when unmeasurable). */
export function parseDfAvailBytes(text: string): number {
  const lines = text.trim().split(/\r?\n/).map((line) => line.trim()).filter(
    Boolean,
  );
  const value = lines.reverse().find((line) => /^\d+$/.test(line));
  return value ? Number.parseInt(value, 10) : 0;
}

/**
 * The exact command that changes one global argument and keeps the rest.
 *
 * `swamp model edit` takes a definition on stdin (it has no `--global-arg`
 * flag), so the documented form is the pipeline the rest of this repo uses:
 * read the definition, set one global, write it back.
 */
export function changeSettingCommand(
  modelName: string,
  key: string,
  value: string,
): string {
  return `swamp model get ${modelName} --json \\\n` +
    `  | jq --arg v '${value}' '{name, version, tags, globalArguments} ` +
    `| .globalArguments.${key} = $v' \\\n` +
    `  | swamp model edit ${modelName} --json`;
}

/** The markdown `guidance` prints: where it is, how to log in, what to change. */
export function renderGuidance(input: {
  appUrl: string;
  qbitUrl: string;
  localAppUrl: string;
  localQbitUrl: string;
  dataRoot: string;
  vaultName: string;
  caddyModel: string;
  caddyReason: string;
  passwordCommand: string;
  passwordSource: string;
  modelName: string;
}): string {
  const route = (url: string, local: string) =>
    url ? `${url} (locally ${local})` : `${local} (loopback only)`;
  return [
    "# The Last Shelf",
    "",
    `- App:         ${route(input.appUrl, input.localAppUrl)}`,
    `- qBittorrent: ${route(input.qbitUrl, input.localQbitUrl)}`,
    `- Data:       ${input.dataRoot} (app data, downloads and qBittorrent config)`,
    `- Password:   ${input.passwordSource} — ${input.passwordCommand}`,
    "",
    "## Caddy",
    "",
    input.caddyModel
      ? `Routes are declared on the caddy model '${input.caddyModel}' (${input.caddyReason}). Caddy derives their TLS subjects and A records from the routes.`
      : `No Caddy route was declared: ${input.caddyReason}`,
    "",
    "## Changing a setting",
    "",
    "Every option is a global argument on the model. Change one, then re-run the",
    "install workflow — it is install-or-update, so the stack converges:",
    "",
    `    ${
      changeSettingCommand(input.modelName, "dataRoot", "/data/lastshelf")
    }`,
    "    swamp workflow run @svendowideit/lastshelf-install",
    "",
    "Useful knobs: dataRoot, appPort/qbitPort (0 = pick a free loopback port),",
    "peerPort/qbitPeerPort (torrent peers, 0 = close), image/qbitImage,",
    "caddyModelName, appHostname/qbitHostname, lastShelfUser, puid/pgid, vaultName.",
    "",
  ].join("\n");
}

// ---------------------------------------------------------------------------
// Effects: process, filesystem, HTTP, swamp CLI
// ---------------------------------------------------------------------------

interface CmdResult {
  code: number;
  stdout: string;
  stderr: string;
}

/**
 * Spawn one argv; never a shell string.
 *
 * Driving the container runtime's own CLI is this model's job — no swamp
 * primitive owns a compose project — so every argument is built from typed
 * model arguments and the model's own resolved paths, never from user text
 * interpolated into a command line. The `swamp` calls are the documented
 * caddy-discovery and vault entry points (`swamp model get`, `swamp vault`).
 */
export async function runCmd(
  binary: string,
  args: string[],
): Promise<CmdResult> {
  try {
    // swamp-quality-ignore deno-command
    const proc = new Deno.Command(binary, {
      args,
      stdin: "null",
      stdout: "piped",
      stderr: "piped",
    });
    const out = await proc.output();
    return {
      stdout: new TextDecoder().decode(out.stdout),
      stderr: new TextDecoder().decode(out.stderr),
      code: out.code,
    };
  } catch (err) {
    return {
      stdout: "",
      stderr: err instanceof Error ? err.message : String(err),
      code: 127,
    };
  }
}

/** Spawn one argv, writing `input` to its stdin (used for `swamp vault put`). */
async function runCmdWithInput(
  binary: string,
  args: string[],
  input: string,
): Promise<CmdResult> {
  try {
    // swamp-quality-ignore deno-command
    const proc = new Deno.Command(binary, {
      args,
      stdin: "piped",
      stdout: "piped",
      stderr: "piped",
    });
    const child = proc.spawn();
    const writer = child.stdin.getWriter();
    await writer.write(new TextEncoder().encode(input));
    await writer.close();
    const out = await child.output();
    return {
      stdout: new TextDecoder().decode(out.stdout),
      stderr: new TextDecoder().decode(out.stderr),
      code: out.code,
    };
  } catch (err) {
    return {
      stdout: "",
      stderr: err instanceof Error ? err.message : String(err),
      code: 127,
    };
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await Deno.stat(path);
    return true;
  } catch {
    return false;
  }
}

async function readTextOr(path: string, fallback: string): Promise<string> {
  try {
    return await Deno.readTextFile(path);
  } catch {
    return fallback;
  }
}

// ---------------------------------------------------------------------------
// Method context (the subset of the swamp method API this model uses)
// ---------------------------------------------------------------------------

interface MethodLogger {
  info: (msg: string, props?: Record<string, unknown>) => void;
  warn: (msg: string, props?: Record<string, unknown>) => void;
}

interface MethodContext {
  globalArgs: GlobalArgs;
  definition?: { id: string; name: string; version: string };
  logger?: MethodLogger;
  writeResource: (
    specName: string,
    name: string,
    data: Record<string, unknown>,
  ) => Promise<{ name: string }>;
  vaultService?: {
    get(vaultName: string, secretKey: string, caller?: string): Promise<string>;
  };
}

/** Read a secret from the configured vault, returning "" when absent. */
async function readVaultSecret(
  ctx: MethodContext,
  key: string,
): Promise<string> {
  if (!ctx.vaultService || !ctx.globalArgs.vaultName) return "";
  try {
    return await ctx.vaultService.get(
      ctx.globalArgs.vaultName,
      key,
      "model:lastshelf",
    );
  } catch {
    return "";
  }
}

/** Where the app password came from, for the `install` record. */
type PasswordSource = "vault" | "env-file" | "generated" | "none";

/**
 * The app's login, in the order this model prefers it: the vault, then the
 * `.env` already on disk (so a re-install needs no secret source), then
 * nothing — install generates one. There is deliberately no global argument
 * for it: a password on the model would be a literal in the definition, and
 * swamp refuses to persist a sensitive value that way.
 */
async function resolvePassword(
  ctx: MethodContext,
  envPath: string,
): Promise<{ password: string; source: PasswordSource }> {
  const fromVault = await readVaultSecret(ctx, "LASTSHELF_PASSWORD");
  if (fromVault) return { password: fromVault, source: "vault" };
  const fromEnv =
    parseEnvFile(await readTextOr(envPath, "")).LASTSHELF_PASSWORD ??
      "";
  if (fromEnv) return { password: fromEnv, source: "env-file" };
  return { password: "", source: "none" };
}

// ---------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------

/** A fully resolved installation: identity, paths, and the generated content. */
interface Resolved {
  modelName: string;
  projectName: string;
  layout: Layout;
  image: string;
  qbitImage: string;
}

function resolve(g: GlobalArgs, modelName: string): Resolved {
  return {
    modelName,
    projectName: projectNameFor(modelName || "lastshelf", g.projectName),
    layout: layoutFor(g.dataRoot),
    image: g.image.trim(),
    qbitImage: g.qbitImage.trim(),
  };
}

/** The compose file for this model, as text, for the given host ports. */
function composeText(
  g: GlobalArgs,
  resolved: Resolved,
  ports: { appPort: number; qbitPort: number },
): string {
  return renderComposeFile({
    projectName: resolved.projectName,
    image: resolved.image,
    qbitImage: resolved.qbitImage,
    envFilePath: resolved.layout.envPath,
    dataDir: resolved.layout.dataDir,
    downloadsDir: resolved.layout.downloadsDir,
    qbitConfigDir: resolved.layout.qbitConfigDir,
    bindAddress: g.bindAddress,
    appPort: ports.appPort,
    qbitPort: ports.qbitPort,
    peerPort: g.peerPort,
    qbitPeerPort: g.qbitPeerPort,
    puid: g.puid,
    pgid: g.pgid,
    restartPolicy: g.restartPolicy,
    extraEnv: g.extraEnv,
  });
}

/** Everything install needs to know about the ports it will publish. */
interface PublishedPorts {
  appPort: number;
  qbitPort: number;
  /** True when a port came from the existing compose file (a reuse). */
  reused: boolean;
}

/** Probe one loopback port by binding it, then letting go. */
function isPortFree(host: string, port: number): boolean {
  try {
    const listener = Deno.listen({ hostname: host, port });
    listener.close();
    return true;
  } catch {
    return false;
  }
}

/** Probe a candidate list, returning only the ports that can be bound. */
function freePorts(host: string, candidates: number[]): Set<number> {
  const free = new Set<number>();
  for (const port of candidates) {
    if (isPortFree(host, port)) free.add(port);
  }
  return free;
}

/**
 * Choose the two loopback ports. A port already recorded in the generated
 * compose file always wins (re-rendering must not move a live stack); a global
 * override wins when set; otherwise the first free port from the vendor's
 * default upward, so a host where 8765/8080 are taken needs no input.
 */
function resolvePublishedPorts(
  g: GlobalArgs,
  existingCompose: string,
): PublishedPorts {
  const recordedApp = parseComposeHostPort(existingCompose, APP_HTTP_PORT);
  const recordedQbit = parseComposeHostPort(existingCompose, QBIT_WEBUI_PORT);
  if (recordedApp > 0 && recordedQbit > 0) {
    return { appPort: recordedApp, qbitPort: recordedQbit, reused: true };
  }
  const appCandidates = portCandidates(g.appPort || recordedApp, APP_HTTP_PORT);
  const appFree = freePorts(g.bindAddress, appCandidates);
  const appPort = pickPort(appCandidates, appFree);
  if (!appPort) {
    throw new Error(
      `no free loopback port in ${appCandidates[0]}..${
        appCandidates[appCandidates.length - 1]
      } for the app's web UI on ${g.bindAddress}. Set appPort on the model to ` +
        `a port you know is free: swamp model edit <name> --global-arg appPort=<port>`,
    );
  }
  const qbitCandidates = portCandidates(
    g.qbitPort || recordedQbit,
    QBIT_WEBUI_PORT,
  )
    .filter((port) => port !== appPort);
  const qbitFree = freePorts(g.bindAddress, qbitCandidates);
  const qbitPort = pickPort(qbitCandidates, qbitFree);
  if (!qbitPort) {
    throw new Error(
      `no free loopback port in ${qbitCandidates[0]}..${
        qbitCandidates[qbitCandidates.length - 1]
      } for qBittorrent's WebUI on ${g.bindAddress}. Set qbitPort on the model.`,
    );
  }
  return { appPort, qbitPort, reused: false };
}

// ---------------------------------------------------------------------------
// Effects: runtime
// ---------------------------------------------------------------------------

async function runtimeVersion(
  g: GlobalArgs,
): Promise<{ available: boolean; version: string }> {
  const res = await runCmd(g.runtime, [
    "version",
    "--format",
    "{{.Server.Version}}",
  ]);
  const version = res.stdout.trim();
  return { available: res.code === 0 && Boolean(version), version };
}

/**
 * The compose v2 plugin, which is a separate package on every distro. Without
 * it `docker compose` answers "unknown shorthand flag: 'f'", which tells a user
 * nothing; this turns it into the command that fixes it.
 */
async function composePlugin(
  g: GlobalArgs,
): Promise<{ available: boolean; version: string; detail: string }> {
  const res = await runCmd(g.runtime, ["compose", "version", "--short"]);
  const out = (res.stdout || res.stderr).trim();
  if (res.code === 0) return { available: true, version: out, detail: "" };
  return {
    available: false,
    version: "",
    detail: out || `exit ${res.code}`,
  };
}

function composeArgs(resolved: Resolved, rest: string[]): string[] {
  return [
    "compose",
    "-f",
    resolved.layout.composePath,
    "-p",
    resolved.projectName,
    ...rest,
  ];
}

async function compose(
  g: GlobalArgs,
  resolved: Resolved,
  rest: string[],
): Promise<CmdResult> {
  return await runCmd(g.runtime, composeArgs(resolved, rest));
}

async function stackServices(
  g: GlobalArgs,
  resolved: Resolved,
): Promise<ServiceState[]> {
  if (!(await exists(resolved.layout.composePath))) return [];
  const res = await compose(g, resolved, ["ps", "--all", "--format", "json"]);
  if (res.code !== 0) return [];
  return parseComposePs(res.stdout);
}

/** The local image id, so an update can be distinguished from a no-op. */
async function imageId(g: GlobalArgs, image: string): Promise<string> {
  const res = await runCmd(g.runtime, [
    "image",
    "inspect",
    "--format",
    "{{.Id}}",
    image,
  ]);
  return res.code === 0 ? res.stdout.trim() : "";
}

/** Probe one web UI, with a login when a password is known. */
async function probeUi(
  url: string,
  user: string,
  password: string,
  timeoutMs = 5000,
): Promise<Probe> {
  const headers: Record<string, string> = {};
  if (password) headers.Authorization = basicAuthHeader(user, password);
  try {
    const res = await fetch(url, {
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
    const verdict = classifyProbe(res.status);
    await res.body?.cancel();
    return { ...verdict, statusCode: res.status };
  } catch {
    return { reachable: false, authenticated: false, statusCode: 0 };
  }
}

/** Poll a web UI until it answers (or the deadline passes). */
async function waitForUi(
  url: string,
  user: string,
  password: string,
  timeoutMs: number,
  intervalMs = 2000,
): Promise<Probe> {
  const deadline = Date.now() + timeoutMs;
  let attempts = 0;
  let last: Probe = { reachable: false, authenticated: false, statusCode: 0 };
  do {
    attempts++;
    last = await probeUi(url, user, password);
    if (last.reachable) return { ...last, attempts };
    if (Date.now() + intervalMs >= deadline) break;
    await new Promise((r) => setTimeout(r, intervalMs));
  } while (Date.now() < deadline);
  return { ...last, attempts };
}

/** Create the directories, then report any ownership the app user is missing. */
async function ensureDirectories(
  g: GlobalArgs,
  resolved: Resolved,
): Promise<string[]> {
  const warnings: string[] = [];
  const dirs = [
    resolved.layout.dataDir,
    resolved.layout.downloadsDir,
    resolved.layout.qbitConfigDir,
  ];
  await Deno.mkdir(resolved.layout.dataRoot, { recursive: true });
  for (const dir of dirs) {
    await Deno.mkdir(dir, { recursive: true, mode: 0o755 });
  }
  const mismatched: string[] = [];
  for (const dir of [resolved.layout.dataRoot, ...dirs]) {
    try {
      const info = await Deno.stat(dir);
      if (info.uid !== g.puid || info.gid !== g.pgid) mismatched.push(dir);
    } catch {
      mismatched.push(dir);
    }
  }
  if (!mismatched.length) return warnings;
  const chown = await runCmd("chown", [
    "-R",
    `${g.puid}:${g.pgid}`,
    resolved.layout.dataRoot,
  ]);
  if (chown.code === 0) return warnings;
  warnings.push(
    `This process cannot hand ${resolved.layout.dataRoot} to ${g.puid}:${g.pgid} ` +
      `(${
        chown.stderr.trim() || `exit ${chown.code}`
      }). The containers run as ` +
      `that UID/GID and will fail to write until it is fixed. Grant it as its ` +
      `own @svendowideit/sudo step, or run: ` +
      `sudo chown -R ${g.puid}:${g.pgid} ${resolved.layout.dataRoot}`,
  );
  return warnings;
}

/** Write a file only when its content or mode differs. */
async function writeIfChanged(
  path: string,
  content: string,
  mode: number,
): Promise<boolean> {
  const current = await readTextOr(path, "");
  const currentMode = await Deno.stat(path).then((s) => (s.mode ?? 0) & 0o777)
    .catch(() => -1);
  if (current === content && currentMode === mode) return false;
  await Deno.writeTextFile(path, content);
  await Deno.chmod(path, mode);
  return true;
}

/**
 * First-run qBittorrent settings, written ONLY when the file does not exist.
 *
 * qBittorrent's own WebUI has its own login (admin + a temporary password in
 * the log), which would make the qtorrent.<host> door ask for something nobody
 * knows. These settings trust the proxies that can reach it — the Docker
 * bridge, i.e. the published loopback port Caddy proxies — and accept any Host
 * header, so the UI opens like the app's does. The file is qBittorrent's from
 * then on: this model never rewrites it.
 */
export function renderQbitConfig(
  trustedSubnet = "172.16.0.0/12",
  peerPort = QBIT_PEER_PORT,
): string {
  return [
    "[BitTorrent]",
    `Session\\Port=${peerPort}`,
    "",
    "[LegalNotice]",
    "Accepted=true",
    "",
    "[Preferences]",
    `WebUI\\AuthSubnetWhitelist=${trustedSubnet}`,
    "WebUI\\AuthSubnetWhitelistEnabled=true",
    "",
  ].join("\n");
}

/** Seed qBittorrent's config on first install; returns a note or "". */
async function seedQbitConfig(resolved: Resolved): Promise<string> {
  const confPath =
    `${resolved.layout.qbitConfigDir}/qBittorrent/qBittorrent.conf`;
  if (await exists(confPath)) return "";
  await Deno.mkdir(`${resolved.layout.qbitConfigDir}/qBittorrent`, {
    recursive: true,
  });
  await Deno.writeTextFile(confPath, renderQbitConfig());
  return `seeded ${confPath}: qBittorrent's WebUI trusts the local proxy ` +
    `(subnet 172.16.0.0/12) instead of asking for its own password, and its ` +
    `peer port is pinned to ${QBIT_PEER_PORT} to match the published port. It ` +
    `is qBittorrent's file from now on`;
}

async function measureDir(path: string): Promise<number> {
  if (!(await exists(path))) return 0;
  const res = await runCmd("du", ["-sb", "--", path]);
  return res.code === 0 ? parseDuBytes(res.stdout) : 0;
}

async function measureAvail(path: string): Promise<number> {
  if (!(await exists(path))) return 0;
  const res = await runCmd("df", ["-B1", "--output=avail", "--", path]);
  return res.code === 0 ? parseDfAvailBytes(res.stdout) : 0;
}

// ---------------------------------------------------------------------------
// Effects: vault and caddy discovery through the swamp CLI
// ---------------------------------------------------------------------------

/** Whether a vault of this name exists (read-only; never prints a secret). */
async function vaultExists(name: string): Promise<boolean> {
  const res = await runCmd("swamp", ["vault", "list", "--json"]);
  if (res.code !== 0) return false;
  try {
    const parsed = JSON.parse(res.stdout) as {
      results?: Array<{ name?: string }>;
    };
    return (parsed.results ?? []).some((v) => v.name === name);
  } catch {
    return false;
  }
}

/**
 * Create the vault if it is missing. `systemd-creds` is this fleet's default;
 * `local_encryption` covers hosts without systemd v256+ (macOS, older Linux).
 */
async function ensureVault(name: string): Promise<string> {
  if (await vaultExists(name)) return "";
  for (
    const type of ["@svendowideit/systemd-creds", "local_encryption"]
  ) {
    const res = await runCmd("swamp", [
      "vault",
      "create",
      type,
      name,
      "--json",
    ]);
    if (res.code === 0) {
      return `created vault '${name}' (${type}) because it did not exist`;
    }
  }
  throw new Error(
    `could not create vault '${name}'. Create one by hand and re-run:\n` +
      `  swamp vault create @svendowideit/systemd-creds ${name}`,
  );
}

/** Store a secret. The value goes in on stdin, never on the command line. */
async function putVaultSecret(
  name: string,
  key: string,
  value: string,
): Promise<void> {
  const res = await runCmdWithInput(
    "swamp",
    ["vault", "put", name, key, "--json"],
    value,
  );
  if (res.code !== 0) {
    throw new Error(
      `swamp vault put ${name} ${key} failed (${res.code}): ${res.stderr.trim()}`,
    );
  }
}

/**
 * Where `install` writes the generated password. Exported as a seam only
 * because the write needs a piped stdin, which the command mock used by the
 * tests cannot drive — production code always uses the subprocess above, and
 * nothing else in this model writes a secret anywhere.
 */
export const vaultWriter: {
  put: (vault: string, key: string, value: string) => Promise<void>;
} = { put: putVaultSecret };

/** Every `@svendowideit/caddy` model in this repo, with its host facts. */
async function discoverCaddyFacts(): Promise<CaddyFacts[]> {
  const list = await runCmd("swamp", ["model", "list", "--json"]);
  if (list.code !== 0) return [];
  let names: string[] = [];
  try {
    const parsed = JSON.parse(list.stdout) as {
      results?: Array<{ name?: string; type?: string }>;
    };
    names = (parsed.results ?? [])
      .filter((r) => (r.type ?? "") === "@svendowideit/caddy" && r.name)
      .map((r) => r.name as string);
  } catch {
    return [];
  }
  const host = machineHostname();
  const facts: CaddyFacts[] = [];
  for (const name of names.sort()) {
    const got = await runCmd("swamp", ["model", "get", name, "--json"]);
    if (got.code !== 0) continue;
    try {
      facts.push(parseCaddyFacts(name, JSON.parse(got.stdout), host));
    } catch {
      // A model whose JSON we cannot read is simply not a candidate.
    }
  }
  return facts;
}

/**
 * The resolved topology: which caddy model owns this host and the two
 * hostnames that follow from it. Written by `resolve`; read by the workflow so
 * the Caddy steps never need a hostname or domain as input.
 */
async function buildTopology(
  ctx: MethodContext,
  g: GlobalArgs,
): Promise<{
  caddyModel: string;
  baseDomain: string;
  hostFqdn: string;
  hostIp: string;
  zone: string;
  serviceName: string;
  target: string;
  appHostname: string;
  qbitHostname: string;
  reason: string;
}> {
  const facts = await discoverCaddyFacts();
  const { chosen, reason } = pickCaddyModel(facts, g.caddyModelName);
  if (!chosen) {
    return {
      caddyModel: "",
      baseDomain: "",
      hostFqdn: "",
      hostIp: "",
      zone: "",
      serviceName: "",
      target: "",
      appHostname: "",
      qbitHostname: "",
      reason,
    };
  }
  const hosts = hostnamesFor(g, chosen);
  ctx.logger?.info("Resolved {app} and {qbit} from caddy '{caddy}'", {
    app: hosts.appHostname || "(none)",
    qbit: hosts.qbitHostname || "(none)",
    caddy: chosen.modelName,
  });
  return {
    caddyModel: chosen.modelName,
    baseDomain: chosen.baseDomain,
    hostFqdn: chosen.hostFqdn,
    hostIp: chosen.hostIp,
    zone: chosen.zone,
    serviceName: chosen.serviceName,
    target: chosen.target,
    appHostname: hosts.appHostname,
    qbitHostname: hosts.qbitHostname,
    reason,
  };
}

// ---------------------------------------------------------------------------
// Model definition
// ---------------------------------------------------------------------------

/** The Last Shelf + qBittorrent, served by Caddy on two hostnames. */
export const model = {
  type: "@svendowideit/lastshelf",
  version: "2027.01.01.5",
  globalArguments: GlobalArgsSchema,

  checks: {
    "valid-config": {
      description:
        "Reject a config that cannot produce a working stack (bad dataRoot, " +
        "colliding or container-internal ports) before any container work starts",
      labels: ["policy"],
      appliesTo: [
        "resolve",
        "install",
        "status",
        "logs",
        "stop",
        "remove",
        "guidance",
      ],
      execute: (context: { globalArgs: GlobalArgs }): {
        pass: boolean;
        errors?: string[];
      } => {
        const errors = validateConfig(context.globalArgs);
        return errors.length ? { pass: false, errors } : { pass: true };
      },
    },
  },

  upgrades: [
    {
      toVersion: "2027.01.01.2",
      description:
        "One install-or-update workflow instead of a setup workflow that " +
        "asked for a hostname, a caddy model, a port and a route toggle. " +
        "Global args: appPort/qbitPort replace port (0 = pick a free loopback " +
        "port on first install and reuse it), caddyModelName/appHostname/" +
        "qbitHostname replace the workflow inputs, and the app password is " +
        "generated and stored in vaultName on first install instead of being " +
        "typed. qBittorrent's WebUI is now published on loopback and proxied " +
        "as qtorrent.<host>.<domain> beside lastshelf.<host>.<domain>. " +
        "Methods: resolve, install, status, logs, stop, remove, guidance. " +
        "`dataRoot`/`puid`/`pgid`/`vaultName`/`image` keep their meaning, and " +
        "the new ports default to 0 so nothing has to be re-declared.",
      upgradeAttributes: (old: Record<string, unknown>) => {
        const next = { ...old };
        // port -> appPort: the old host port becomes the new loopback hint.
        if (typeof next.port === "number" && next.appPort === undefined) {
          next.appPort = next.port === APP_HTTP_PORT ? 0 : next.port;
        }
        delete next.port;
        return next;
      },
    },
    {
      toVersion: "2027.01.01.3",
      description:
        "The reverse proxy holds the app's login. Caddy now sends the Basic " +
        "credential to the app (the caddy extension's new authUser/" +
        "authPassword on ensureDnsProxy), so lastshelf.<host>.<domain> opens " +
        "the app with nothing to type. Records passwordSource/lastShelfUser/" +
        "vaultName on the install resource, and " +
        "seeds qBittorrent's config on first install so its WebUI trusts the " +
        "local proxy and its peer port matches the published one. Schema is " +
        "additive — existing models upgrade with no changes.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2027.01.01.4",
      description:
        "Release hygiene after the acceptance suite: `install` now verifies the " +
        "compose v2 plugin and names the package that provides it (the sandbox " +
        "run found `docker compose` answering 'unknown shorthand flag: f'), the " +
        "documented way to change a global argument is the verified " +
        "`model get | jq | model edit` pipeline (model edit has no " +
        "--global-arg flag), and lastShelfPassword is gone: swamp refuses to " +
        "persist a sensitive global as a literal, so the vault is the only " +
        "password source (the proxy holds it, so nobody types it). Ships " +
        "test-factory.yaml: five acceptance tests plus an isolation check, " +
        "all passing on ubuntu-systemd-standalone with a nested Docker engine.",
      upgradeAttributes: (old: Record<string, unknown>) => {
        const next = { ...old };
        delete next.lastShelfPassword;
        return next;
      },
    },
    {
      toVersion: "2027.01.01.5",
      description:
        "install polls an already-running stack for up to 30s instead of " +
        "probing once, and its warning names the budget it actually used. A " +
        "live host reported a healthy app as unreachable because a single " +
        "5-second probe landed while the app was busy, while the same install " +
        "claimed it had waited healthTimeoutMs. No schema change.",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
  ],

  resources: {
    topology: {
      description:
        "Which caddy model owns this host, and the two hostnames derived from it",
      schema: TopologySchema,
      lifetime: "infinite" as const,
      garbageCollection: 5,
    },
    install: {
      description:
        "Last install/update result: generated files, published loopback ports " +
        "and upstreams for Caddy, health, and whether the image moved",
      schema: InstallSchema,
      lifetime: "infinite" as const,
      garbageCollection: 10,
    },
    status: {
      description: "Live state of both services, both UIs, and disk usage",
      schema: StatusSchema,
      lifetime: "infinite" as const,
      garbageCollection: 10,
    },
    logs: {
      description: "A tail of the stack's logs",
      schema: LogsSchema,
      lifetime: "infinite" as const,
      garbageCollection: 5,
    },
    stop: {
      description: "Last stop/teardown result",
      schema: StopSchema,
      lifetime: "infinite" as const,
      garbageCollection: 5,
    },
    remove: {
      description: "Last remove result, including whether data was purged",
      schema: RemoveSchema,
      lifetime: "infinite" as const,
      garbageCollection: 5,
    },
    guidance: {
      description:
        "Where the two UIs are, how to read the generated password, and the " +
        "exact command that changes any setting",
      schema: GuidanceSchema,
      lifetime: "infinite" as const,
      garbageCollection: 10,
    },
  },

  methods: {
    resolve: {
      description:
        "Find the @svendowideit/caddy model that owns this host and derive " +
        "lastshelf.<host>.<domain> and qtorrent.<host>.<domain> from it; writes " +
        "only the topology resource",
      arguments: NoArgsSchema,
      execute: async (
        _args: z.infer<typeof NoArgsSchema>,
        context: MethodContext,
      ): Promise<{ dataHandles: [{ name: string }] }> => {
        const g = context.globalArgs;
        context.logger?.info("resolve: finding the caddy model for this host", {
          caddyModelName: g.caddyModelName || "(auto)",
        });
        const topology = await buildTopology(context, g);
        const handle = await context.writeResource("topology", "topology", {
          ...topology,
          resolvedAt: new Date().toISOString(),
        });
        if (!topology.caddyModel) {
          context.logger?.warn("resolve: no caddy route will be declared", {
            reason: topology.reason,
          });
        }
        return { dataHandles: [handle] };
      },
    },

    install: {
      description:
        "Install or update the stack: pick/reuse the loopback ports, generate " +
        "the password into the vault, render docker-compose.yml and .env, pull " +
        "the images, start or recreate both services, and wait for both UIs",
      arguments: NoArgsSchema,
      execute: async (
        _args: z.infer<typeof NoArgsSchema>,
        context: MethodContext,
      ): Promise<{ dataHandles: [{ name: string }] }> => {
        const g = context.globalArgs;
        const resolved = resolve(g, context.definition?.name ?? "lastshelf");
        const warnings: string[] = [];
        context.logger?.info("install: converging the stack", {
          projectName: resolved.projectName,
          dataRoot: resolved.layout.dataRoot,
          image: resolved.image,
        });

        const runtime = await runtimeVersion(g);
        if (!runtime.available) {
          throw new Error(
            `'${g.runtime} version' did not answer. Install the runtime and ` +
              `start its daemon, or point the model's runtime global arg at ` +
              `one that is running.`,
          );
        }
        const composeOk = await composePlugin(g);
        if (!composeOk.available) {
          const fix = g.runtime === "podman"
            ? "podman ships compose as part of the package since 4.x; check " +
              "`podman compose version`"
            : "install the compose v2 plugin: apt-get install " +
              "docker-compose-v2 (Debian/Ubuntu), or dnf install " +
              "docker-compose-plugin (Fedora/RHEL)";
          throw new Error(
            `'${g.runtime} compose' is not available (${composeOk.detail}). ` +
              `This model drives a compose project, so the plugin is required — ` +
              fix,
          );
        }

        // The app refuses to run in Docker without a password: it binds
        // 0.0.0.0 and exits otherwise. So there is always one — set on the
        // model, in the vault, or generated here on first install.
        const vaultNotes: string[] = [];
        const resolvedPassword = await resolvePassword(
          context,
          resolved.layout.envPath,
        );
        let password = resolvedPassword.password;
        let passwordSource: PasswordSource = resolvedPassword.source;
        if (!password) {
          password = generatePassword();
          passwordSource = "generated";
        }
        const qbitPassword = await readVaultSecret(context, "QBIT_PASSWORD");
        const catalogServerKey = await readVaultSecret(
          context,
          "LASTSHELF_SERVER_KEY",
        );
        for (
          const [name, value] of [
            ["LASTSHELF_PASSWORD", password],
            ["QBIT_PASSWORD", qbitPassword],
            ["LASTSHELF_SERVER_KEY", catalogServerKey],
          ] as const
        ) {
          const errors = validateEnvValue(name, value);
          if (errors.length) {
            throw new Error(
              `A secret cannot be written to .env: ${errors.join(" ")}`,
            );
          }
        }
        if (passwordSource === "generated") {
          const note = await ensureVault(g.vaultName);
          if (note) vaultNotes.push(note);
          await vaultWriter.put(g.vaultName, "LASTSHELF_PASSWORD", password);
          context.logger?.info(
            "install: generated LASTSHELF_PASSWORD and stored it in vault {vault}",
            { vault: g.vaultName },
          );
        }
        warnings.push(...vaultNotes);

        warnings.push(...await ensureDirectories(g, resolved));
        const qbitConfigNote = await seedQbitConfig(resolved);
        if (qbitConfigNote) warnings.push(qbitConfigNote);

        const existingCompose = await readTextOr(
          resolved.layout.composePath,
          "",
        );
        const ports = resolvePublishedPorts(g, existingCompose);
        const filesWritten: string[] = [];
        if (
          await writeIfChanged(
            resolved.layout.composePath,
            composeText(g, resolved, ports),
            0o644,
          )
        ) {
          filesWritten.push(resolved.layout.composePath);
        }
        if (
          await writeIfChanged(
            resolved.layout.envPath,
            renderEnvFile({
              lastShelfUser: g.lastShelfUser,
              lastShelfPassword: password,
              catalogServer: g.catalogServer,
              catalogServerKey,
              qbitUser: g.qbitUser,
              qbitPassword,
            }),
            0o600,
          )
        ) {
          filesWritten.push(resolved.layout.envPath);
        }

        // Install-or-update: pull first so a floating tag converges, and report
        // whether the image actually moved.
        const beforeIds = `${await imageId(g, resolved.image)}|${await imageId(
          g,
          resolved.qbitImage,
        )}`;
        const pull = await compose(g, resolved, ["pull", "--quiet"]);
        const pulled = pull.code === 0;
        if (!pulled) {
          warnings.push(
            `\`${g.runtime} compose pull\` failed (${pull.code}); continuing with the images already present: ${
              pull.stderr.trim() || pull.stdout.trim()
            }`,
          );
        }
        const afterIds = `${await imageId(g, resolved.image)}|${await imageId(
          g,
          resolved.qbitImage,
        )}`;
        const imageUpdated = beforeIds !== "|" && beforeIds !== afterIds;

        const before = await stackServices(g, resolved);
        const needsUp = filesWritten.length > 0 || !allRunning(before) ||
          imageUpdated;
        if (needsUp) {
          const up = await compose(g, resolved, [
            "up",
            "-d",
            "--remove-orphans",
          ]);
          if (up.code !== 0) {
            throw new Error(
              `\`${g.runtime} compose up -d\` failed (${up.code}): ${
                up.stderr.trim() || up.stdout.trim()
              }\n` +
                `Compose file: ${resolved.layout.composePath}\n` +
                `Logs: ${g.runtime} compose -f ${resolved.layout.composePath} logs`,
            );
          }
        }

        const localAppUrl = `http://${g.bindAddress}:${ports.appPort}`;
        const localQbitUrl = `http://${g.bindAddress}:${ports.qbitPort}`;
        // Poll even when the stack was already up: an app that is mid-import
        // or serving a slow page is not a down app, and a single probe would
        // report a healthy stack as unreachable.
        const appBudgetMs = needsUp
          ? g.healthTimeoutMs
          : Math.min(30000, g.healthTimeoutMs);
        const appProbe = await waitForUi(
          localAppUrl,
          g.lastShelfUser,
          password,
          appBudgetMs,
        );
        const qbitProbe = await probeUi(localQbitUrl, g.qbitUser, "");
        if (!appProbe.reachable) {
          warnings.push(
            `The stack is up but ${localAppUrl} did not answer within ` +
              `${appBudgetMs}ms (${appProbe.attempts} attempt(s)). The first ` +
              `start downloads the catalog; check ` +
              `\`swamp model method run <name> logs\`.`,
          );
        } else if (password && !appProbe.authenticated) {
          warnings.push(
            `${localAppUrl} answered HTTP ${appProbe.statusCode} with the ` +
              `configured credentials; check LASTSHELF_USER/LASTSHELF_PASSWORD ` +
              `in ${resolved.layout.envPath}.`,
          );
        }

        const services = await stackServices(g, resolved);
        const handle = await context.writeResource("install", "install", {
          projectName: resolved.projectName,
          image: resolved.image,
          qbitImage: resolved.qbitImage,
          dataRoot: resolved.layout.dataRoot,
          composePath: resolved.layout.composePath,
          envPath: resolved.layout.envPath,
          directories: [
            resolved.layout.dataDir,
            resolved.layout.downloadsDir,
            resolved.layout.qbitConfigDir,
          ],
          appPort: ports.appPort,
          qbitPort: ports.qbitPort,
          appUpstream: `${g.bindAddress}:${ports.appPort}`,
          qbitUpstream: `${g.bindAddress}:${ports.qbitPort}`,
          localAppUrl,
          localQbitUrl,
          lastShelfUser: g.lastShelfUser,
          vaultName: g.vaultName,
          reachable: appProbe.reachable,
          qbitReachable: qbitProbe.reachable,
          authenticated: appProbe.authenticated,
          statusCode: appProbe.statusCode,
          qbitStatusCode: qbitProbe.statusCode,
          filesWritten,
          composeApplied: needsUp,
          pulled,
          imageUpdated,
          passwordSource,
          services,
          warnings,
          installedAt: new Date().toISOString(),
        });
        context.logger?.info("install: stack is {state}", {
          state: appProbe.reachable ? "serving" : "started but not answering",
        });
        return { dataHandles: [handle] };
      },
    },

    status: {
      description:
        "Report both services' state, whether both UIs answer locally, and how " +
        "much the data partition holds",
      arguments: StatusArgsSchema,
      execute: async (
        args: StatusArgs,
        context: MethodContext,
      ): Promise<{ dataHandles: [{ name: string }] }> => {
        const g = context.globalArgs;
        const resolved = resolve(g, context.definition?.name ?? "lastshelf");
        context.logger?.info("status: reading the stack", {
          projectName: resolved.projectName,
        });
        const composeFile = await readTextOr(resolved.layout.composePath, "");
        const appPort = parseComposeHostPort(composeFile, APP_HTTP_PORT) ||
          g.appPort;
        const qbitPort = parseComposeHostPort(composeFile, QBIT_WEBUI_PORT) ||
          g.qbitPort;
        const password =
          (await resolvePassword(context, resolved.layout.envPath))
            .password;
        const localAppUrl = appPort ? `http://${g.bindAddress}:${appPort}` : "";
        const localQbitUrl = qbitPort
          ? `http://${g.bindAddress}:${qbitPort}`
          : "";
        const appProbe = localAppUrl
          ? await probeUi(localAppUrl, g.lastShelfUser, password)
          : { reachable: false, authenticated: false, statusCode: 0 };
        const qbitProbe = localQbitUrl
          ? await probeUi(localQbitUrl, g.qbitUser, "")
          : { reachable: false, authenticated: false, statusCode: 0 };
        const services = await stackServices(g, resolved);
        const disk = args.measureDisk
          ? {
            measured: true,
            dataBytes: await measureDir(resolved.layout.dataDir),
            downloadsBytes: await measureDir(resolved.layout.downloadsDir),
            availBytes: await measureAvail(resolved.layout.dataRoot),
          }
          : {
            measured: false,
            dataBytes: 0,
            downloadsBytes: 0,
            availBytes: 0,
          };
        const handle = await context.writeResource("status", "status", {
          projectName: resolved.projectName,
          dataRoot: resolved.layout.dataRoot,
          composePath: resolved.layout.composePath,
          running: allRunning(services),
          serviceCount: services.length,
          services,
          appPort,
          qbitPort,
          localAppUrl,
          localQbitUrl,
          lastShelfUser: g.lastShelfUser,
          vaultName: g.vaultName,
          reachable: appProbe.reachable,
          qbitReachable: qbitProbe.reachable,
          authenticated: appProbe.authenticated,
          statusCode: appProbe.statusCode,
          disk,
          checkedAt: new Date().toISOString(),
        });
        return { dataHandles: [handle] };
      },
    },

    logs: {
      description: "Show the tail of the stack's logs",
      arguments: LogsArgsSchema,
      execute: async (
        args: LogsArgs,
        context: MethodContext,
      ): Promise<{ dataHandles: [{ name: string }] }> => {
        const g = context.globalArgs;
        const resolved = resolve(g, context.definition?.name ?? "lastshelf");
        context.logger?.info("logs: reading the stack's log tail", {
          projectName: resolved.projectName,
          service: args.service.trim(),
          lines: args.lines,
        });
        if (!(await exists(resolved.layout.composePath))) {
          throw new Error(
            `No compose file at ${resolved.layout.composePath}: run the ` +
              `install workflow for this model first.`,
          );
        }
        const logs = await compose(g, resolved, [
          "logs",
          "--no-color",
          "--tail",
          String(args.lines),
          ...(args.service.trim() ? [args.service.trim()] : []),
        ]);
        const full = logs.stdout + logs.stderr;
        const truncated = full.length > 100000;
        const handle = await context.writeResource("logs", "logs", {
          projectName: resolved.projectName,
          service: args.service.trim(),
          lines: args.lines,
          text: truncated ? full.slice(-100000) : full,
          truncated,
          fetchedAt: new Date().toISOString(),
        });
        return { dataHandles: [handle] };
      },
    },

    stop: {
      description:
        "Stop the stack (the data stays on disk), or delete the containers",
      arguments: StopArgsSchema,
      execute: async (
        args: StopArgs,
        context: MethodContext,
      ): Promise<{ dataHandles: [{ name: string }] }> => {
        const g = context.globalArgs;
        const resolved = resolve(g, context.definition?.name ?? "lastshelf");
        context.logger?.info(
          args.remove
            ? "stop: removing the containers"
            : "stop: stopping the stack",
          { projectName: resolved.projectName },
        );
        if (!(await exists(resolved.layout.composePath))) {
          // Nothing to stop is the desired end state, not a failure.
          context.logger?.warn("stop: no compose file, nothing to stop", {
            composePath: resolved.layout.composePath,
          });
          const idle = await context.writeResource("stop", "stop", {
            projectName: resolved.projectName,
            removed: false,
            services: [],
            stoppedAt: new Date().toISOString(),
          });
          return { dataHandles: [idle] };
        }
        const res = await compose(
          g,
          resolved,
          args.remove ? ["down", "--remove-orphans"] : ["stop"],
        );
        if (res.code !== 0) {
          throw new Error(
            `\`${g.runtime} compose ${
              args.remove ? "down" : "stop"
            }\` failed (${res.code}): ${
              res.stderr.trim() || res.stdout.trim()
            }`,
          );
        }
        const handle = await context.writeResource("stop", "stop", {
          projectName: resolved.projectName,
          removed: args.remove,
          services: await stackServices(g, resolved),
          stoppedAt: new Date().toISOString(),
        });
        return { dataHandles: [handle] };
      },
    },

    remove: {
      description:
        "Delete the containers, and with purgeData also the whole dataRoot " +
        "(destructive)",
      arguments: RemoveArgsSchema,
      execute: async (
        args: RemoveArgs,
        context: MethodContext,
      ): Promise<{ dataHandles: [{ name: string }] }> => {
        const g = context.globalArgs;
        const resolved = resolve(g, context.definition?.name ?? "lastshelf");
        context.logger?.info("remove: deleting the stack", {
          projectName: resolved.projectName,
          purgeData: args.purgeData,
        });
        let containersRemoved = false;
        if (await exists(resolved.layout.composePath)) {
          const res = await compose(g, resolved, ["down", "--remove-orphans"]);
          if (res.code !== 0) {
            throw new Error(
              `\`${g.runtime} compose down\` failed (${res.code}): ${
                res.stderr.trim() || res.stdout.trim()
              }`,
            );
          }
          containersRemoved = true;
        }
        let dataRemoved = false;
        let dataRemoveError = "";
        if (args.purgeData) {
          try {
            await Deno.remove(resolved.layout.dataRoot, { recursive: true });
            dataRemoved = true;
          } catch (err) {
            if (err instanceof Deno.errors.NotFound) {
              dataRemoved = true;
            } else {
              dataRemoveError = err instanceof Error
                ? err.message
                : String(err);
            }
          }
        }
        const handle = await context.writeResource("remove", "remove", {
          projectName: resolved.projectName,
          composePath: resolved.layout.composePath,
          dataRoot: resolved.layout.dataRoot,
          containersRemoved,
          dataRemoved,
          dataRemoveError,
          removedAt: new Date().toISOString(),
        });
        if (dataRemoveError) {
          context.logger?.warn("remove", { dataRemoveError });
        }
        return { dataHandles: [handle] };
      },
    },

    guidance: {
      description:
        "Print both URLs, the command that reveals the generated password, the " +
        "Caddy facts, and the exact command that changes any setting",
      arguments: NoArgsSchema,
      execute: async (
        _args: z.infer<typeof NoArgsSchema>,
        context: MethodContext,
      ): Promise<{ dataHandles: [{ name: string }] }> => {
        const g = context.globalArgs;
        const modelName = context.definition?.name ?? "lastshelf";
        const resolved = resolve(g, modelName);
        const composeFile = await readTextOr(resolved.layout.composePath, "");
        const appPort = parseComposeHostPort(composeFile, APP_HTTP_PORT) ||
          g.appPort;
        const qbitPort = parseComposeHostPort(composeFile, QBIT_WEBUI_PORT) ||
          g.qbitPort;
        const topology = await buildTopology(context, g);
        const localAppUrl = appPort ? `http://${g.bindAddress}:${appPort}` : "";
        const localQbitUrl = qbitPort
          ? `http://${g.bindAddress}:${qbitPort}`
          : "";
        const passwordSource = `vault ${g.vaultName}`;
        const passwordCommand =
          `swamp vault read-secret ${g.vaultName} LASTSHELF_PASSWORD`;
        const guidance = renderGuidance({
          appUrl: topology.appHostname ? `https://${topology.appHostname}` : "",
          qbitUrl: topology.qbitHostname
            ? `https://${topology.qbitHostname}`
            : "",
          localAppUrl,
          localQbitUrl,
          dataRoot: resolved.layout.dataRoot,
          vaultName: g.vaultName,
          caddyModel: topology.caddyModel,
          caddyReason: topology.reason,
          passwordCommand,
          passwordSource,
          modelName,
        });
        const handle = await context.writeResource("guidance", "guidance", {
          appHostname: topology.appHostname,
          qbitHostname: topology.qbitHostname,
          localAppUrl,
          localQbitUrl,
          dataRoot: resolved.layout.dataRoot,
          vaultName: g.vaultName,
          revealCommand: passwordCommand,
          guidance,
          generatedAt: new Date().toISOString(),
        });
        context.logger?.info("guidance written", {
          app: topology.appHostname || localAppUrl,
          qbit: topology.qbitHostname || localQbitUrl,
        });
        return { dataHandles: [handle] };
      },
    },
  },
};
