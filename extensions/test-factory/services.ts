/**
 * Container test-system description for the test factory.
 *
 * A candidate extension's `test-factory.yaml` may declare a small container
 * topology to run *around* the swamp harness — the services a real integration
 * needs but that swamp itself does not provide. The motivating case is
 * `@svendowideit/caddy`'s DNS tests: an authoritative BIND container that Caddy
 * writes A records into, plus a second network so one name resolves to several
 * addresses, all observed with `dig`/`curl` from the swamp container.
 *
 * This module is pure: it parses the `networks:` / `harness:` / `services:`
 * keys into typed specs and derives the shell variables the tests can reference.
 * All Docker work lives in `docker.ts`; orchestration in `test_factory.ts`.
 *
 * Backwards compatible by construction: a file with no `services:` (or no
 * `networks:`/`harness:`) parses to an empty {@link TestSystem}, and the model
 * behaves exactly as before.
 *
 * @module
 */
import { parse as parseYaml } from "jsr:@std/yaml@1.3.0";
import { grantProfileById } from "./grants.ts";
import { allocateSubnet, type Cidr, parseCidr, remapIp } from "./networks.ts";

/** A docker network the test system puts containers on. */
export interface NetworkSpec {
  /** Short catalog name used by `harness:`/`services:` attachments. */
  name: string;
  /** CIDR subnet to create the network with (empty = docker-chosen). */
  subnet: string;
}

/** One container-to-network attachment with an optional static address. */
export interface AttachSpec {
  /** Network catalog name. */
  network: string;
  /** Static IPv4 address on that network (empty = dynamic). */
  ipv4Address: string;
}

/** How to wait for a service to be ready before the tests run. */
export interface HealthcheckSpec {
  /** Command run to probe readiness; ready when it exits 0. */
  command: string[];
  /**
   * Which container to run the probe in: the service itself, or the harness
   * (which has curl/dig). Use `harness` for a distroless image with no shell
   * (e.g. OpenObserve), probing the service by its network alias.
   */
  in: "service" | "harness";
  /** Seconds between attempts. */
  intervalSeconds: number;
  /** Maximum attempts before giving up. */
  retries: number;
}

/** One auxiliary container the tests need (e.g. BIND). */
export interface ServiceSpec {
  /** Container name / network alias the harness reaches it by. */
  name: string;
  /** Prebuilt image to run (empty when `build` is set). */
  image: string;
  /** Build-context directory, relative to the extension manifest dir. */
  build: string;
  /** Dockerfile path relative to the build context (default `Dockerfile`). */
  dockerfile: string;
  /** Networks to attach it to. */
  networks: AttachSpec[];
  /** Run the container privileged. */
  privileged: boolean;
  /** Environment variables. */
  environment: Record<string, string>;
  /** Bind mounts (`hostPath:/containerPath[:ro]`); host paths are relative to the manifest dir. */
  mounts: string[];
  /** Override the container command. */
  command: string[];
  /** Readiness probe; absent means start and do not wait. */
  healthcheck?: HealthcheckSpec;
  /** Fixed seconds to sleep after start, used when no healthcheck is set. */
  waitForSeconds: number;
}

/** The swamp harness container's own declarations. */
export interface HarnessSpec {
  /** Networks the swamp container joins (static IPs prove multi-endpoint DNS). */
  networks: AttachSpec[];
  /** Install `dig` into the harness image (for DNS assertions). */
  dig: boolean;
  /**
   * User the swamp harness runs as (`root` by default, `tester` for a non-root
   * host). Non-root runs a root prelude to install swamp and hand the sandbox
   * dirs to the user, then runs the phases as that user.
   */
  runAs: string;
  /**
   * Run an SSH server *inside* the harness, exposing a real "remote host" the
   * candidate can reach over SSH (the `@swamp/ssh` deploy path). The harness
   * installs `openssh-server`, generates a client keypair and authorizes it for
   * the phase user, starts `sshd` on `sshdPort`, and exports `TF_SSH_*` (host,
   * port, user, key, known_hosts) to every test step. The host is loopback, so
   * a candidate that SSHs in and provisions a service lands it on the same
   * systemd host — the single-container counterpart of a remote worker node.
   */
  sshd: boolean;
  /** Port `sshd` listens on inside the harness (default 22). */
  sshdPort: number;
}

/**
 * A sibling extension the candidate depends on (another model type it calls),
 * registered as an extra extension source in the harness. `path` is relative to
 * the repo root.
 */
export interface ExtensionSource {
  /** Source name — the directory name under `extensions/` in the harness repo. */
  name: string;
  /** Repository-relative path to the extension directory. */
  path: string;
}

/** One grant to apply to a named guest before the harness runs (plan §6). */
export interface GrantSpec {
  /** Target guest name (`harness` at the container tier). */
  guest: string;
  /** Grant profile id (see `grants.ts`). */
  profile: string;
}

/**
 * A boundary negative-control check (plan §16.1, §16.7).
 *
 * A positive test proves a privileged operation worked *inside* the sandbox; an
 * isolation check proves that same operation did **not** reach the host. The
 * sandbox side runs in the harness container; the host side is a closed set of
 * typed probes the *model* evaluates after the harness returns (never
 * candidate-authored shell on the host — plan §16.2/§16.4). `$TF_RUN_ID` in any
 * command/path is substituted with the per-run token so a marker cannot
 * pre-exist.
 */
export interface IsolationCheck {
  /** Check name, shown in the report (pair it with its positive test). */
  name: string;
  /** The boundary property this check confirms (prose). */
  confirms: string;
  /** What a failure would mean (prose). */
  cannot: string;
  /** Optional pointer to where the property is documented. */
  documents?: string;
  /**
   * A shell command run in the harness container; it must exit 0, proving the
   * privileged operation actually happened *inside* the sandbox. Empty means
   * the check relies entirely on the host probes.
   */
  sandbox?: string;
  /** Host filesystem paths that must NOT exist (escape markers). */
  absentOnHost: string[];
  /** Container roles whose published port bindings must be empty (`harness` or a service name). */
  noPublishedPorts: string[];
}

/** The whole container test system described by a `test-factory.yaml`. */
export interface TestSystem {
  /** Networks to create. */
  networks: NetworkSpec[];
  /** The harness container's declarations. */
  harness: HarnessSpec;
  /** Auxiliary services to start. */
  services: ServiceSpec[];
  /** Sibling local extensions the candidate needs registered alongside it. */
  extensions: ExtensionSource[];
  /** Privilege-state grants applied before the harness runs. */
  grants: GrantSpec[];
  /** Boundary negative-control checks (§16.1). */
  isolation: IsolationCheck[];
}

/** True when the test system declares containers/network to provision. */
export function isEmptySystem(system: TestSystem): boolean {
  return system.networks.length === 0 && system.services.length === 0 &&
    system.harness.networks.length === 0 && !system.harness.dig;
}

/** True when the test system declares sibling extensions to register. */
export function hasExtensions(system: TestSystem): boolean {
  return system.extensions.length > 0;
}

function str(v: unknown, fallback = ""): string {
  return typeof v === "string" ? v : fallback;
}

function num(v: unknown, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function strArray(v: unknown): string[] {
  if (Array.isArray(v)) return v.map((x) => String(x));
  if (typeof v === "string" && v.length > 0) return [v];
  return [];
}

function record(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (v && typeof v === "object" && !Array.isArray(v)) {
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      out[k] = String(val);
    }
  }
  return out;
}

/**
 * Parse a mapping of `networkName: { ipv4_address: ... }` (the docker-compose
 * shape) into attachments. A bare string value is treated as the address; a
 * `null` value attaches with a dynamic address.
 */
function parseAttachments(v: unknown): AttachSpec[] {
  const out: AttachSpec[] = [];
  if (!v || typeof v !== "object" || Array.isArray(v)) return out;
  for (const [network, val] of Object.entries(v as Record<string, unknown>)) {
    if (typeof val === "string") {
      out.push({ network, ipv4Address: val });
    } else if (val && typeof val === "object") {
      const o = val as Record<string, unknown>;
      out.push({ network, ipv4Address: str(o.ipv4_address ?? o.ipv4Address) });
    } else {
      out.push({ network, ipv4Address: "" });
    }
  }
  return out;
}

function parseNetworks(v: unknown): NetworkSpec[] {
  const out: NetworkSpec[] = [];
  if (!v || typeof v !== "object" || Array.isArray(v)) return out;
  for (const [name, val] of Object.entries(v as Record<string, unknown>)) {
    const o = (val && typeof val === "object")
      ? val as Record<string, unknown>
      : {};
    out.push({ name, subnet: str(o.subnet ?? o.ipam_subnet) });
  }
  return out;
}

function parseHealthcheck(v: unknown): HealthcheckSpec | undefined {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const o = v as Record<string, unknown>;
  const command = strArray(o.command ?? o.test);
  if (command.length === 0) return undefined;
  const where = str(o.in, "service").toLowerCase();
  return {
    command,
    in: where === "harness" ? "harness" : "service",
    intervalSeconds: num(o.intervalSeconds ?? o.interval_seconds, 2),
    retries: num(o.retries, 30),
  };
}

function parseService(name: string, v: unknown): ServiceSpec {
  const o = (v && typeof v === "object" && !Array.isArray(v))
    ? v as Record<string, unknown>
    : {};
  return {
    name,
    image: str(o.image),
    build: str(o.build),
    dockerfile: str(o.dockerfile, "Dockerfile"),
    networks: parseAttachments(o.networks),
    privileged: o.privileged === true,
    environment: record(o.environment),
    mounts: strArray(o.mounts ?? o.volumes),
    command: strArray(o.command),
    healthcheck: parseHealthcheck(o.healthcheck),
    waitForSeconds: num(o.waitForSeconds ?? o.wait_for_seconds, 0),
  };
}

function parseHarness(v: unknown): HarnessSpec {
  const o = (v && typeof v === "object" && !Array.isArray(v))
    ? v as Record<string, unknown>
    : {};
  const runAs = str(o.runAs ?? o.run_as).trim();
  // `sshd: true` or `sshd: { port: 2222 }` both enable it.
  const sshdVal = o.sshd;
  const sshd = sshdVal === true ||
    (sshdVal !== null && typeof sshdVal === "object" &&
      !Array.isArray(sshdVal));
  const sshdObj = (sshdVal && typeof sshdVal === "object" &&
      !Array.isArray(sshdVal))
    ? sshdVal as Record<string, unknown>
    : {};
  const sshdPort = num(o.sshdPort ?? o.sshd_port ?? sshdObj.port, 22);
  return {
    networks: parseAttachments(o.networks),
    dig: o.dig === true,
    runAs: runAs.length > 0 ? runAs : "root",
    sshd,
    sshdPort,
  };
}

/**
 * Parse the sibling-extension list. Accepts either `name: path` mappings or a
 * flat list of repo-relative paths (the source name defaults to the last path
 * segment).
 */
function parseExtensions(v: unknown): ExtensionSource[] {
  const out: ExtensionSource[] = [];
  if (!v) return out;
  if (Array.isArray(v)) {
    for (const entry of v) {
      const path = String(entry).trim();
      if (!path) continue;
      out.push({
        name: path.replace(/\/+$/, "").split("/").pop() ?? path,
        path,
      });
    }
    return out;
  }
  if (typeof v === "object") {
    for (const [name, val] of Object.entries(v as Record<string, unknown>)) {
      // Mapping form: a bare name (`name:`) is a config error, not a silent
      // fallback — lintTestSystem reports the empty path.
      out.push({ name, path: str(val).trim() });
    }
  }
  return out;
}

function parseGrants(v: unknown): GrantSpec[] {
  const out: GrantSpec[] = [];
  if (!Array.isArray(v)) return out;
  for (const entry of v) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const o = entry as Record<string, unknown>;
    const profile = str(o.profile).trim();
    if (!profile) continue;
    // `guest` defaults to the harness — the only guest at the container tier.
    out.push({ guest: str(o.guest, "harness").trim() || "harness", profile });
  }
  return out;
}

function parseIsolation(v: unknown): IsolationCheck[] {
  const out: IsolationCheck[] = [];
  if (!Array.isArray(v)) return out;
  for (const entry of v) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const o = entry as Record<string, unknown>;
    const name = str(o.name).trim();
    if (!name) continue;
    out.push({
      name,
      confirms: str(o.confirms).trim(),
      cannot: str(o.cannot).trim(),
      documents: str(o.documents).trim() || undefined,
      sandbox: str(o.sandbox).trim() || undefined,
      absentOnHost: strArray(o.absentOnHost)?.map((s) => s.trim()).filter(
        Boolean,
      ) ?? [],
      noPublishedPorts: strArray(o.noPublishedPorts)?.map((s) => s.trim())
        .filter(Boolean) ?? [],
    });
  }
  return out;
}

/** Parse a `test-factory.yaml` document into a {@link TestSystem}. */
export function parseTestSystem(text: string): TestSystem {
  const doc = parseYaml(text) as unknown;
  if (doc === null || doc === undefined) {
    return emptyTestSystem();
  }
  if (typeof doc !== "object" || Array.isArray(doc)) {
    throw new Error(
      "test-factory.yaml: expected a mapping with a `tests:` key",
    );
  }
  const d = doc as Record<string, unknown>;
  const services: ServiceSpec[] = [];
  if (
    d.services && typeof d.services === "object" && !Array.isArray(d.services)
  ) {
    for (
      const [name, val] of Object.entries(d.services as Record<string, unknown>)
    ) {
      services.push(parseService(name, val));
    }
  }
  return {
    networks: parseNetworks(d.networks),
    harness: parseHarness(d.harness),
    services,
    extensions: parseExtensions(d.extensions ?? d.dependencies),
    grants: parseGrants(d.grants),
    isolation: parseIsolation(d.isolation),
  };
}

/** The empty test system (a candidate that declares no topology). */
export function emptyTestSystem(): TestSystem {
  return {
    networks: [],
    harness: {
      networks: [],
      dig: false,
      runAs: "root",
      sshd: false,
      sshdPort: 22,
    },
    services: [],
    extensions: [],
    grants: [],
    isolation: [],
  };
}

/** The `TF_*`-prefixed shell variable name for a service + network. */
function varName(service: string, network?: string): string {
  const slug = service.toUpperCase().replace(/[^A-Z0-9]+/g, "_");
  return network
    ? `TF_${slug}_IP_${network.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`
    : `TF_${slug}_IP`;
}

/**
 * Derive the shell variables the tests can reference, so a test never has to
 * hard-code an address that the topology already declares.
 *
 * For every service it exposes `TF_<SERVICE>_IP` (its first attachment's
 * address) and `TF_<SERVICE>_IP_<NETWORK>` per network; for the harness it
 * exposes `TF_HARNESS_IP_<NETWORK>`. A service is reachable by its name as a
 * docker network alias, so `dig @<service>` works without an IP variable.
 */
export function systemVariables(system: TestSystem): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const a of system.harness.networks) {
    if (a.ipv4Address) {
      vars[
        `TF_HARNESS_IP_${a.network.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`
      ] = a.ipv4Address;
    }
  }
  for (const s of system.services) {
    s.networks.forEach((a, i) => {
      if (!a.ipv4Address) return;
      vars[varName(s.name, a.network)] = a.ipv4Address;
      if (i === 0) vars[varName(s.name)] = a.ipv4Address;
    });
  }
  return vars;
}

/**
 * Derive the `TF_SSH_*` shell variables for a candidate that requests an
 * in-harness SSH "remote host" (`harness.sshd: true`).
 *
 * The harness starts `sshd` on loopback, authorizes a generated key for the
 * phase user, and writes the key under `/tf/ssh`; these vars let a test (or an
 * `@swamp/ssh` fleet) address that host without hard-coding anything. Returns an
 * empty record when sshd is not requested.
 */
export function sshdVariables(system: TestSystem): Record<string, string> {
  if (!system.harness.sshd) return {};
  return {
    TF_SSH_HOST: "127.0.0.1",
    TF_SSH_PORT: String(system.harness.sshdPort || 22),
    TF_SSH_USER: system.harness.runAs,
    TF_SSH_KEY: "/tf/ssh/id_ed25519",
    TF_SSH_KEY_PUB: "/tf/ssh/id_ed25519.pub",
    TF_SSH_KNOWN_HOSTS: "/tf/ssh/known_hosts",
  };
}

/**
 * Resolve a test system's declared subnets onto subnets that are free on this
 * host, remapping any static IPs onto the chosen subnet (host offset
 * preserved — `192.0.2.10` in `192.0.2.0/24` becomes `10.213.7.10` in
 * `10.213.7.0/24`). A declared subnet is used as-is when free; otherwise a free
 * /24 is drawn from the pool in `networks.ts`.
 *
 * Docker is the arbiter per host, so a caller that races another run should add
 * the allocated subnet to `used` and call again (the retry lives in the caller).
 */
export function resolveSystemSubnets(
  system: TestSystem,
  used: Cidr[],
): TestSystem {
  const reserved: Cidr[] = [];
  const chosen = new Map<string, string>(); // network name -> allocated subnet
  const networks = system.networks.map((n) => {
    if (!n.subnet) {
      chosen.set(n.name, "");
      return { ...n };
    }
    const got = allocateSubnet(n.subnet, used, reserved);
    chosen.set(n.name, got);
    reserved.push(parseCidr(got));
    return { ...n, subnet: got };
  });
  const declared = new Map(system.networks.map((n) => [n.name, n.subnet]));
  const remap = (a: AttachSpec): AttachSpec => {
    if (!a.ipv4Address) return a;
    const from = declared.get(a.network) ?? "";
    const to = chosen.get(a.network) ?? "";
    if (!from || !to || from === to) return a;
    return {
      ...a,
      ipv4Address: remapIp(a.ipv4Address, parseCidr(from), parseCidr(to)),
    };
  };
  return {
    ...system,
    networks,
    harness: {
      ...system.harness,
      networks: system.harness.networks.map(remap),
    },
    services: system.services.map((s) => ({
      ...s,
      networks: s.networks.map(remap),
    })),
  };
}

/** Validate a test system, returning human-readable issues (empty = sound). */
export function lintTestSystem(system: TestSystem): string[] {
  const issues: string[] = [];
  const netNames = new Set(system.networks.map((n) => n.name));
  const checkAttach = (label: string, a: AttachSpec) => {
    if (!netNames.has(a.network)) {
      issues.push(`${label}: attaches to unknown network "${a.network}"`);
    }
    if (a.ipv4Address && !/^\d{1,3}(\.\d{1,3}){3}$/.test(a.ipv4Address)) {
      issues.push(
        `${label}: ipv4_address "${a.ipv4Address}" is not an IPv4 address`,
      );
    }
  };
  for (const a of system.harness.networks) checkAttach("harness", a);
  if (!/^[a-z_][a-z0-9_-]*$/.test(system.harness.runAs)) {
    issues.push(
      `harness.runAs "${system.harness.runAs}" is not a valid user name`,
    );
  }
  if (
    system.harness.sshd &&
    (!Number.isInteger(system.harness.sshdPort) ||
      system.harness.sshdPort < 1 || system.harness.sshdPort > 65535)
  ) {
    issues.push(
      `harness.sshdPort "${system.harness.sshdPort}" is not a valid TCP port`,
    );
  }
  for (const s of system.services) {
    if (!s.image && !s.build) {
      issues.push(
        `service "${s.name}": needs an \`image\` or a \`build\` context`,
      );
    }
    if (s.image && s.build) {
      issues.push(
        `service "${s.name}": set either \`image\` or \`build\`, not both`,
      );
    }
    for (const a of s.networks) checkAttach(`service "${s.name}"`, a);
    if (s.healthcheck && s.healthcheck.retries <= 0) {
      issues.push(`service "${s.name}": healthcheck.retries must be positive`);
    }
  }
  for (const n of system.networks) {
    if (n.subnet && !/^\d{1,3}(\.\d{1,3}){3}\/\d{1,2}$/.test(n.subnet)) {
      issues.push(`network "${n.name}": subnet "${n.subnet}" is not a CIDR`);
    }
  }
  // Two containers cannot claim the same static address on one network.
  const seen = new Map<string, string>();
  const claim = (who: string, a: AttachSpec) => {
    if (!a.ipv4Address) return;
    const key = `${a.network}\u0000${a.ipv4Address}`;
    const other = seen.get(key);
    if (other) {
      issues.push(
        `network "${a.network}": address ${a.ipv4Address} used by both "${other}" and "${who}"`,
      );
    }
    seen.set(key, who);
  };
  system.harness.networks.forEach((a) => claim("harness", a));
  for (const s of system.services) {
    s.networks.forEach((a) => claim(s.name, a));
  }
  const seenExt = new Set<string>();
  for (const e of system.extensions) {
    if (!e.path) {
      issues.push(`extension "${e.name}": missing path`);
    }
    if (seenExt.has(e.name)) {
      issues.push(`duplicate extension source name "${e.name}"`);
    }
    seenExt.add(e.name);
  }
  // Grants reference the single `harness` guest at the container tier; an
  // unknown profile is a typo, not a silent no-op (§6).
  for (const g of system.grants) {
    if (g.guest !== "harness") {
      issues.push(
        `grant: guest "${g.guest}" is not the harness (multi-guest is the KVM tier, plan §7.1)`,
      );
    }
    if (!grantProfileById(g.profile)) {
      issues.push(`grant: unknown profile "${g.profile}"`);
    }
  }
  // Isolation checks are host-side boundary proofs (§16.1): at least one probe
  // must be declared, or the check proves nothing.
  for (const c of system.isolation) {
    if (!c.confirms || !c.cannot) {
      issues.push(
        `isolation "${c.name}": both \`confirms:\` and \`cannot:\` are required`,
      );
    }
    if (
      !c.sandbox && c.absentOnHost.length === 0 &&
      c.noPublishedPorts.length === 0
    ) {
      issues.push(
        `isolation "${c.name}": declare at least one of \`sandbox:\`, \`absentOnHost:\`, \`noPublishedPorts:\``,
      );
    }
    for (const role of c.noPublishedPorts) {
      if (role !== "harness" && !system.services.some((s) => s.name === role)) {
        issues.push(
          `isolation "${c.name}": noPublishedPorts "${role}" is neither the harness nor a declared service`,
        );
      }
    }
  }
  return issues;
}
