import {
  assert,
  assertEquals,
  assertStringIncludes,
  assertThrows,
} from "jsr:@std/assert@1";

import type { GlobalArgs } from "./lastshelf.ts";
import {
  allRunning,
  APP_ROUTE_LABEL,
  basicAuthHeader,
  caddyGroupKey,
  changeSettingCommand,
  classifyProbe,
  DEFAULT_DATA_ROOT,
  expandHome,
  generatePassword,
  hasControlChars,
  hostnamesFor,
  layoutFor,
  machineHostname,
  model,
  parseCaddyFacts,
  parseComposeHostPort,
  parseComposePs,
  parseDfAvailBytes,
  parseDuBytes,
  parseEnvFile,
  pickCaddyModel,
  pickPort,
  portCandidates,
  projectNameFor,
  QBIT_ROUTE_LABEL,
  renderComposeFile,
  renderEnvFile,
  renderGuidance,
  renderQbitConfig,
  routeHostnameFor,
  validateConfig,
  validateDataRoot,
  validateEnvValue,
  vaultWriter,
} from "./lastshelf.ts";

/** Global args with every default applied. */
function defaults(overrides: Partial<GlobalArgs> = {}): GlobalArgs {
  const parsed = model.globalArguments.parse({});
  return { ...parsed, ...overrides };
}

/** The compose options the model renders for a typical install. */
function composeOptions(overrides: Record<string, unknown> = {}) {
  const layout = layoutFor("/data/lastshelf", "/home/eve");
  return {
    projectName: "lastshelf-home",
    image: "git.thelastshelf.org/thelastshelf/lastshelf:1.5.1",
    qbitImage: "lscr.io/linuxserver/qbittorrent:latest",
    envFilePath: layout.envPath,
    dataDir: layout.dataDir,
    downloadsDir: layout.downloadsDir,
    qbitConfigDir: layout.qbitConfigDir,
    bindAddress: "127.0.0.1",
    appPort: 8765,
    qbitPort: 8080,
    peerPort: 6891,
    qbitPeerPort: 6881,
    puid: 1000,
    pgid: 1000,
    restartPolicy: "unless-stopped",
    extraEnv: {},
    ...overrides,
  };
}

/** A caddy model payload shaped like `swamp model get <caddy> --json`. */
function caddyPayload(
  baseDomain: string,
  records: Array<
    { name: string; type: string; value: string[]; zone?: string }
  >,
  extra: Record<string, unknown> = {},
) {
  return {
    name: "caddy",
    type: "@svendowideit/caddy",
    globalArguments: {
      baseDomain,
      serviceName: "caddy",
      target: "",
      dnsRecords: records,
      ...extra,
    },
  };
}

// ---------------------------------------------------------------------------
// Model shape
// ---------------------------------------------------------------------------

Deno.test("model declares the lastshelf type and its methods", () => {
  assertEquals(model.type, "@svendowideit/lastshelf");
  assert(/^\d{4}\.\d{2}\.\d{2}\.\d+$/.test(model.version));
  assertEquals(Object.keys(model.methods).sort(), [
    "guidance",
    "install",
    "logs",
    "remove",
    "resolve",
    "status",
    "stop",
  ]);
  assertEquals(
    Object.keys(model.resources).sort(),
    [
      "guidance",
      "install",
      "logs",
      "remove",
      "status",
      "stop",
      "topology",
    ],
  );
});

Deno.test("model version matches its newest upgrade entry", () => {
  const versions = model.upgrades.map((u) => u.toVersion);
  assert(
    versions.includes(model.version),
    `${versions} includes ${model.version}`,
  );
});

Deno.test("the upgrade carries the old port forward and drops it", () => {
  const upgrade = model.upgrades[0];
  const migrated = upgrade.upgradeAttributes({
    port: 9000,
    dataRoot: "/data/x",
  });
  assertEquals(migrated.appPort, 9000);
  assertEquals(migrated.port, undefined);
  assertEquals(migrated.dataRoot, "/data/x");
});

Deno.test("the default port was the vendor's, so the upgrade lets it be re-picked", () => {
  const upgrade = model.upgrades[0];
  const migrated = upgrade.upgradeAttributes({ port: 8765 });
  assertEquals(migrated.appPort, 0);
});

Deno.test("default global args need no port input and put state on /data", () => {
  const g = defaults();
  assertEquals(g.dataRoot, DEFAULT_DATA_ROOT);
  assertEquals(g.bindAddress, "127.0.0.1");
  assertEquals(g.appPort, 0);
  assertEquals(g.qbitPort, 0);
  assertEquals(g.peerPort, 6891);
  assertEquals(g.qbitPeerPort, 6881);
  assertEquals(g.vaultName, "lastshelf");
  assertEquals(g.caddyModelName, "");
  assertEquals(g.appHostname, "");
  assertEquals(g.qbitHostname, "");
  assertEquals(g.runtime, "docker");
});

Deno.test("global args reject unknown keys", () => {
  assertThrows(() => model.globalArguments.parse({ bogus: 1 }));
});

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

Deno.test("expandHome expands a leading tilde only", () => {
  assertEquals(expandHome("~/data", "/home/eve"), "/home/eve/data");
  assertEquals(expandHome("~", "/home/eve"), "/home/eve");
  assertEquals(expandHome("/data", "/home/eve"), "/data");
  assertEquals(expandHome("~nope/x", "/home/eve"), "~nope/x");
});

Deno.test("layoutFor derives every path from the data root", () => {
  const layout = layoutFor("/data/lastshelf/", "/home/eve");
  assertEquals(layout.dataRoot, "/data/lastshelf");
  assertEquals(layout.dataDir, "/data/lastshelf/data");
  assertEquals(layout.downloadsDir, "/data/lastshelf/downloads");
  assertEquals(layout.qbitConfigDir, "/data/lastshelf/qbittorrent");
  assertEquals(layout.composePath, "/data/lastshelf/docker-compose.yml");
  assertEquals(layout.envPath, "/data/lastshelf/.env");
});

Deno.test("layoutFor refuses a relative root", () => {
  const err = assertThrows(() => layoutFor("lastshelf", "/home/eve")) as Error;
  assertStringIncludes(err.message, "absolute host path");
});

Deno.test("validateDataRoot accepts the data partition and home paths", () => {
  assertEquals(validateDataRoot("/data/lastshelf"), []);
  assertEquals(validateDataRoot("~/lastshelf"), []);
});

Deno.test("validateDataRoot rejects relative, root, and interpolating paths", () => {
  assertStringIncludes(validateDataRoot("lastshelf")[0], "absolute path");
  assertStringIncludes(validateDataRoot("/")[0], "directory of its own");
  assertStringIncludes(validateDataRoot("/data/$HOME")[0], "$");
  assertStringIncludes(validateDataRoot("/data/\nlastshelf")[0], "control");
  assertStringIncludes(validateDataRoot("")[0], "empty");
});

Deno.test("projectNameFor slugs the model name and honours an override", () => {
  assertEquals(projectNameFor("my-shelf", ""), "lastshelf-my-shelf");
  assertEquals(projectNameFor("My Shelf!", ""), "lastshelf-my-shelf");
  assertEquals(projectNameFor("x", "Books"), "books");
  assertEquals(projectNameFor("", "----"), "lastshelf");
});

// ---------------------------------------------------------------------------
// Hostnames derived from the caddy model
// ---------------------------------------------------------------------------

Deno.test("routeHostnameFor puts the label in front of the host's FQDN", () => {
  assertEquals(
    routeHostnameFor("lastshelf", "xeon.fi.gy"),
    "lastshelf.xeon.fi.gy",
  );
  assertEquals(
    routeHostnameFor("qtorrent", "xeon.fi.gy"),
    "qtorrent.xeon.fi.gy",
  );
  // Already-prefixed input is left alone.
  assertEquals(
    routeHostnameFor("lastshelf", "lastshelf.xeon.fi.gy"),
    "lastshelf.xeon.fi.gy",
  );
  // A leading dot (as some zone APIs report) is stripped.
  assertEquals(routeHostnameFor("lastshelf", ".fi.gy"), "lastshelf.fi.gy");
  assertEquals(routeHostnameFor("lastshelf", "  "), "");
});

Deno.test("parseCaddyFacts picks the record named after this machine", () => {
  const facts = parseCaddyFacts(
    "caddy",
    caddyPayload("fi.gy", [
      { name: "fi.gy", type: "A", value: ["203.0.113.9"] },
      { name: "xeon.fi.gy", type: "A", value: ["10.10.10.123"] },
    ]),
    "xeon",
  );
  assertEquals(facts.baseDomain, "fi.gy");
  assertEquals(facts.hostFqdn, "xeon.fi.gy");
  assertEquals(facts.hostIp, "10.10.10.123");
  assertEquals(facts.zone, "fi.gy");
});

Deno.test("parseCaddyFacts falls back to the deepest record", () => {
  const facts = parseCaddyFacts(
    "caddy",
    caddyPayload("fi.gy", [
      { name: "fi.gy", type: "A", value: ["203.0.113.9"] },
      { name: "nas.fi.gy", type: "AAAA", value: ["2001:db8::1"] },
    ]),
    "somewhere-else",
  );
  assertEquals(facts.hostFqdn, "nas.fi.gy");
  assertEquals(facts.hostIp, "2001:db8::1");
});

Deno.test("parseCaddyFacts ignores records outside the base domain and non-A types", () => {
  const facts = parseCaddyFacts(
    "caddy",
    caddyPayload("fi.gy", [
      { name: "elsewhere.example.com", type: "A", value: ["203.0.113.9"] },
      { name: "mail.fi.gy", type: "CNAME", value: ["mx.example.com"] },
    ]),
    "xeon",
  );
  assertEquals(facts.hostIp, "");
  assertEquals(facts.hostFqdn, "fi.gy");
});

Deno.test("parseCaddyFacts reads the flat shape swamp also emits", () => {
  const facts = parseCaddyFacts(
    "caddy",
    {
      baseDomain: "fi.gy",
      dnsRecords: [{ name: "xeon.fi.gy", type: "A", value: ["10.0.0.5"] }],
    },
    "xeon",
  );
  assertEquals(facts.hostFqdn, "xeon.fi.gy");
  assertEquals(facts.hostIp, "10.0.0.5");
});

Deno.test("hostnamesFor derives both hostnames, and overrides win", () => {
  const facts = parseCaddyFacts(
    "caddy",
    caddyPayload("fi.gy", [{
      name: "xeon.fi.gy",
      type: "A",
      value: ["10.10.10.123"],
    }]),
    "xeon",
  );
  assertEquals(hostnamesFor(defaults(), facts), {
    appHostname: "lastshelf.xeon.fi.gy",
    qbitHostname: "qtorrent.xeon.fi.gy",
  });
  assertEquals(
    hostnamesFor(
      defaults({
        appHostname: "books.example.com",
        qbitHostname: "q.example.com",
      }),
      facts,
    ),
    { appHostname: "books.example.com", qbitHostname: "q.example.com" },
  );
});

Deno.test("hostnamesFor falls back to the base domain when no host record exists", () => {
  const facts = parseCaddyFacts("caddy", caddyPayload("fi.gy", []), "xeon");
  assertEquals(hostnamesFor(defaults(), facts).appHostname, "lastshelf.fi.gy");
});

Deno.test("pickCaddyModel auto-selects the only usable caddy model", () => {
  const facts = [
    parseCaddyFacts("caddy", caddyPayload("fi.gy", [])),
    parseCaddyFacts("half-configured", caddyPayload("", [])),
  ];
  const picked = pickCaddyModel(facts, "");
  assertEquals(picked.chosen?.modelName, "caddy");
  assertStringIncludes(picked.reason, "only");
});

Deno.test("pickCaddyModel treats several additive peer models as one Caddy", () => {
  // swim-club's shape: caddy + ebooks-caddy + news-caddy, all serviceName caddy.
  const facts = [
    parseCaddyFacts(
      "caddy",
      caddyPayload("fi.gy", [
        { name: "xeon.fi.gy", type: "A", value: ["10.10.10.123"] },
      ]),
    ),
    parseCaddyFacts("ebooks-caddy", caddyPayload("fi.gy", [])),
    parseCaddyFacts("news-caddy", caddyPayload("fi.gy", [])),
  ];
  assertEquals(new Set(facts.map(caddyGroupKey)).size, 1);
  const picked = pickCaddyModel(facts, "");
  assertEquals(picked.chosen?.modelName, "caddy");
  assertStringIncludes(picked.reason, "additive peers for one Caddy");
});

Deno.test("pickCaddyModel refuses to guess between two distinct Caddies", () => {
  const facts = [
    parseCaddyFacts("a", {
      globalArguments: { baseDomain: "fi.gy", serviceName: "caddy" },
    }),
    parseCaddyFacts("b", {
      globalArguments: {
        baseDomain: "example.com",
        serviceName: "caddy-b",
        target: "remote",
      },
    }),
  ];
  const picked = pickCaddyModel(facts, "");
  assertEquals(picked.chosen, null);
  assertStringIncludes(picked.reason, "caddyModelName");
  assertStringIncludes(picked.reason, "distinct Caddies");
});

Deno.test("pickCaddyModel prefers the peer that knows the host's address", () => {
  const facts = [
    parseCaddyFacts("a-peer", caddyPayload("fi.gy", [])),
    parseCaddyFacts(
      "the-peer",
      caddyPayload("fi.gy", [
        { name: "xeon.fi.gy", type: "A", value: ["10.10.10.123"] },
      ]),
    ),
  ];
  assertEquals(pickCaddyModel(facts, "").chosen?.modelName, "the-peer");
});

Deno.test("pickCaddyModel honours caddyModelName and reports a miss", () => {
  const facts = [parseCaddyFacts("caddy", caddyPayload("fi.gy", []))];
  assertEquals(pickCaddyModel(facts, "caddy").chosen?.modelName, "caddy");
  const miss = pickCaddyModel(facts, "nope");
  assertEquals(miss.chosen, null);
  assertStringIncludes(miss.reason, "no such @svendowideit/caddy model");
});

Deno.test("pickCaddyModel explains the no-caddy case", () => {
  const picked = pickCaddyModel([], "");
  assertEquals(picked.chosen, null);
  assertStringIncludes(picked.reason, "no @svendowideit/caddy model exists");
});

// ---------------------------------------------------------------------------
// Generated files
// ---------------------------------------------------------------------------

Deno.test("renderComposeFile keeps the vendor's two services on absolute mounts", () => {
  const text = renderComposeFile(composeOptions());
  assertStringIncludes(text, "name: lastshelf-home");
  assertStringIncludes(text, "  lastshelf:");
  assertStringIncludes(text, "  qbittorrent:");
  assertStringIncludes(text, "- /data/lastshelf/data:/data");
  assertStringIncludes(text, "- /data/lastshelf/downloads:/downloads");
  assertStringIncludes(text, "- /data/lastshelf/qbittorrent:/config");
  assertStringIncludes(text, "env_file:");
  assertStringIncludes(text, "- /data/lastshelf/.env");
  assertStringIncludes(text, "QBIT_URL: http://qbittorrent:8080");
  assertStringIncludes(text, "LASTSHELF_FOLDER: /downloads");
});

Deno.test("renderComposeFile publishes both web UIs on loopback only", () => {
  const text = renderComposeFile(composeOptions());
  assertStringIncludes(text, '"127.0.0.1:8765:8765"');
  assertStringIncludes(text, '"127.0.0.1:8080:8080"');
  // Nothing binds a UI to every interface.
  assert(!text.includes('"0.0.0.0:'));
});

Deno.test("renderComposeFile publishes peer ports on every interface, TCP and UDP", () => {
  const text = renderComposeFile(composeOptions());
  assertStringIncludes(text, '"6891:6891"');
  assertStringIncludes(text, '"6891:6891/udp"');
  assertStringIncludes(text, '"6881:6881"');
  assertStringIncludes(text, '"6881:6881/udp"');
});

Deno.test("renderComposeFile omits peer ports set to 0", () => {
  const none = renderComposeFile(
    composeOptions({ peerPort: 0, qbitPeerPort: 0 }),
  );
  assert(!none.includes("6891"));
  assert(!none.includes("6881"));
});

Deno.test("renderComposeFile passes PUID, PGID and the restart policy through", () => {
  const text = renderComposeFile(
    composeOptions({ puid: 1001, pgid: 1002, restartPolicy: "always" }),
  );
  assertStringIncludes(text, 'PUID: "1001"');
  assertStringIncludes(text, 'PGID: "1002"');
  assertEquals(text.match(/restart: always/g)?.length, 2);
});

Deno.test("renderComposeFile merges extraEnv over the generated app env", () => {
  const text = renderComposeFile(
    composeOptions({ extraEnv: { LASTSHELF_FOLDER: "/books", KEEP: "yes" } }),
  );
  assertStringIncludes(text, "LASTSHELF_FOLDER: /books");
  assertStringIncludes(text, "KEEP: yes");
  assertEquals(text.match(/LASTSHELF_FOLDER:/g)?.length, 1);
});

Deno.test("renderComposeFile quotes a path with spaces", () => {
  const text = renderComposeFile(
    composeOptions({ dataDir: "/data/my shelf/data" }),
  );
  assertStringIncludes(text, '"/data/my shelf/data:/data"');
});

Deno.test("renderComposeFile is stable for the same options", () => {
  assertEquals(
    renderComposeFile(composeOptions()),
    renderComposeFile(composeOptions()),
  );
});

Deno.test("parseComposeHostPort reads back the ports the renderer chose", () => {
  const text = renderComposeFile(
    composeOptions({ appPort: 18765, qbitPort: 18080 }),
  );
  assertEquals(parseComposeHostPort(text, 8765), 18765);
  assertEquals(parseComposeHostPort(text, 8080), 18080);
});

Deno.test("parseComposeHostPort returns 0 for a port the file does not publish", () => {
  const text = renderComposeFile(composeOptions());
  assertEquals(parseComposeHostPort(text, 9999), 0);
  assertEquals(parseComposeHostPort("", 8765), 0);
  assertEquals(parseComposeHostPort("ports:\n  - not-a-mapping\n", 8765), 0);
});

Deno.test("parseComposeHostPort reads a three-part ip:host:container mapping", () => {
  const text = 'ports:\n  - "127.0.0.1:18765:8765"\n';
  assertEquals(parseComposeHostPort(text, 8765), 18765);
});

Deno.test("a rendered, re-parsed compose file is the port record", () => {
  const first = renderComposeFile(
    composeOptions({ appPort: 19000, qbitPort: 19001 }),
  );
  assertEquals(parseComposeHostPort(first, 8765), 19000);
  assertEquals(parseComposeHostPort(first, 8080), 19001);
});

Deno.test("portCandidates honours a preferred port, else scans from the base", () => {
  assertEquals(portCandidates(9000, 8765, 3), [9000]);
  assertEquals(portCandidates(0, 8765, 3), [8765, 8766, 8767]);
});

Deno.test("pickPort takes the first free candidate and reports 0 when none", () => {
  assertEquals(pickPort([8765, 8766, 8767], new Set([8766, 8767])), 8766);
  assertEquals(pickPort([8765], new Set()), 0);
});

// ---------------------------------------------------------------------------
// env file and password
// ---------------------------------------------------------------------------

Deno.test("renderEnvFile carries the vendor keys in order", () => {
  const text = renderEnvFile({
    lastShelfUser: "lastshelf",
    lastShelfPassword: "s3cret-pass",
    catalogServer: "https://catalog.thelastshelf.org",
    catalogServerKey: "",
    qbitUser: "admin",
    qbitPassword: "",
  });
  assertStringIncludes(text, "LASTSHELF_USER=lastshelf");
  assertStringIncludes(text, "LASTSHELF_PASSWORD=s3cret-pass");
  assertStringIncludes(text, "LASTSHELF_SERVER_KEY=\n");
  assertStringIncludes(text, "QBIT_PASSWORD=\n");
  assert(text.indexOf("LASTSHELF_PASSWORD") < text.indexOf("LASTSHELF_SERVER"));
});

Deno.test("parseEnvFile round-trips renderEnvFile", () => {
  const text = renderEnvFile({
    lastShelfUser: "lastshelf",
    lastShelfPassword: "p@ss=word#1",
    catalogServer: "https://catalog.example.test",
    catalogServerKey: "key-1",
    qbitUser: "admin",
    qbitPassword: "qbit-pass",
  });
  const parsed = parseEnvFile(text);
  assertEquals(parsed.LASTSHELF_PASSWORD, "p@ss=word#1");
  assertEquals(parsed.QBIT_PASSWORD, "qbit-pass");
  assertEquals(parsed.LASTSHELF_SERVER_KEY, "key-1");
});

Deno.test("parseEnvFile keeps an unquoted '#' inside a value and skips comments", () => {
  const parsed = parseEnvFile("# c\nA='one'\nB=\"two\"\nC=a#b\n\njunk\n");
  assertEquals(parsed, { A: "one", B: "two", C: "a#b" });
});

Deno.test("validateEnvValue rejects what an unquoted .env cannot carry", () => {
  assertEquals(validateEnvValue("P", "fine-value"), []);
  assertStringIncludes(validateEnvValue("P", "a\nb")[0], "newlines");
  assertStringIncludes(validateEnvValue("P", "'quoted")[0], "quote");
  assertStringIncludes(validateEnvValue("P", " padded")[0], "whitespace");
});

Deno.test("generatePassword makes a long password the .env can carry", () => {
  const password = generatePassword();
  assertEquals(password.length, 24);
  assertEquals(validateEnvValue("LASTSHELF_PASSWORD", password), []);
  assert(/^[A-Za-z0-9]+$/.test(password));
  assert(
    generatePassword() !== generatePassword(),
    "passwords differ per call",
  );
});

Deno.test("hasControlChars sees newlines, tabs and NUL", () => {
  assertEquals(hasControlChars("plain"), false);
  assertEquals(hasControlChars("a\nb"), true);
  assertEquals(hasControlChars("a\tb"), true);
});

// ---------------------------------------------------------------------------
// Config checks
// ---------------------------------------------------------------------------

Deno.test("validateConfig accepts the defaults", () => {
  assertEquals(validateConfig(defaults()), []);
});

Deno.test("validateConfig rejects two UIs on one port", () => {
  assertStringIncludes(
    validateConfig(defaults({ appPort: 9000, qbitPort: 9000 }))[0],
    "collide",
  );
});

Deno.test("validateConfig rejects publishing a container-internal port", () => {
  assertStringIncludes(
    validateConfig(defaults({ appPort: 8765 })).join(" "),
    "container-internal",
  );
  assertStringIncludes(
    validateConfig(defaults({ qbitPort: 8080 })).join(" "),
    "container-internal",
  );
});

Deno.test("validateConfig rejects colliding peer ports", () => {
  assertStringIncludes(
    validateConfig(defaults({ peerPort: 6881, qbitPeerPort: 6881 }))[0],
    "collide",
  );
});

Deno.test("validateConfig allows closing both peer ports", () => {
  assertEquals(validateConfig(defaults({ peerPort: 0, qbitPeerPort: 0 })), []);
});

Deno.test("validateConfig rejects a relative dataRoot, empty image and empty vault", () => {
  const errors = validateConfig(
    defaults({ dataRoot: "data", image: " ", vaultName: "" }),
  ).join(" ");
  assertStringIncludes(errors, "absolute path");
  assertStringIncludes(errors, "image must not be empty");
  assertStringIncludes(errors, "vaultName must not be empty");
});

Deno.test("validateConfig rejects an image with shell-ish characters", () => {
  assertStringIncludes(
    validateConfig(defaults({ image: "repo/img:tag;rm -rf /" })).join(" "),
    "characters compose cannot use",
  );
});

Deno.test("the model check mirrors validateConfig", () => {
  const check = model.checks["valid-config"];
  assertEquals(check.execute({ globalArgs: defaults() }).pass, true);
  const bad = check.execute({
    globalArgs: defaults({ dataRoot: "relative/path" }),
  });
  assertEquals(bad.pass, false);
  assert((bad.errors ?? []).length > 0);
});

// ---------------------------------------------------------------------------
// Runtime output, probes, guidance
// ---------------------------------------------------------------------------

Deno.test("parseComposePs reads compose v2 NDJSON records", () => {
  const text = [
    '{"Name":"l-lastshelf-1","Service":"lastshelf","State":"running","Image":"img:1","Status":"Up 2 minutes"}',
    '{"Name":"l-qbit-1","Service":"qbittorrent","State":"exited","Image":"qbit:1","Status":"Exited (0)"}',
  ].join("\n");
  const services = parseComposePs(text);
  assertEquals(services.length, 2);
  assertEquals(services[0].state, "running");
  assertEquals(services[1].state, "exited");
});

Deno.test("parseComposePs reads a JSON array and lowercase keys", () => {
  assertEquals(
    parseComposePs('[{"name":"a","service":"lastshelf","state":"running"}]'),
    [
      {
        name: "a",
        service: "lastshelf",
        state: "running",
        health: "",
        image: "",
        status: "",
      },
    ],
  );
});

Deno.test("parseComposePs tolerates empty output and stray lines", () => {
  assertEquals(parseComposePs(""), []);
  assertEquals(parseComposePs("not json\n"), []);
});

Deno.test("allRunning needs both services running", () => {
  const base = { health: "", image: "", status: "", name: "" };
  const running = { ...base, service: "lastshelf", state: "running" };
  const other = { ...base, service: "qbittorrent", state: "running" };
  const exited = { ...base, service: "qbittorrent", state: "exited" };
  assertEquals(allRunning([running]), false);
  assertEquals(allRunning([running, other]), true);
  assertEquals(allRunning([running, exited]), false);
});

Deno.test("basicAuthHeader encodes user and password", () => {
  assertEquals(basicAuthHeader("lastshelf", "pw"), "Basic bGFzdHNoZWxmOnB3");
});

Deno.test("classifyProbe separates reachable from authenticated", () => {
  assertEquals(classifyProbe(0), { reachable: false, authenticated: false });
  assertEquals(classifyProbe(200), { reachable: true, authenticated: true });
  assertEquals(classifyProbe(302), { reachable: true, authenticated: true });
  assertEquals(classifyProbe(401), { reachable: true, authenticated: false });
  assertEquals(classifyProbe(502), { reachable: true, authenticated: false });
});

Deno.test("parseDuBytes and parseDfAvailBytes read one number", () => {
  assertEquals(parseDuBytes("1234\t/data/lastshelf/data\n"), 1234);
  assertEquals(parseDuBytes(""), 0);
  assertEquals(parseDfAvailBytes("Avail\n2576980377\n"), 2576980377);
  assertEquals(parseDfAvailBytes(""), 0);
});

Deno.test("machineHostname is a bare label", () => {
  const host = machineHostname();
  assert(!host.includes("."), `'${host}' should have no dot`);
});

Deno.test("changeSettingCommand is the pipeline model edit actually accepts", () => {
  const cmd = changeSettingCommand("lastshelf", "peerPort", "16891");
  assertStringIncludes(cmd, "swamp model get lastshelf --json");
  assertStringIncludes(cmd, "--arg v '16891'");
  assertStringIncludes(cmd, ".globalArguments.peerPort = $v");
  assertStringIncludes(cmd, "swamp model edit lastshelf --json");
  // `model edit` has no --global-arg flag; the docs must not promise one.
  assert(!cmd.includes("--global-arg"));
});

Deno.test("renderGuidance names both URLs, the password command and the edit command", () => {
  const text = renderGuidance({
    appUrl: "https://lastshelf.xeon.fi.gy",
    qbitUrl: "https://qtorrent.xeon.fi.gy",
    localAppUrl: "http://127.0.0.1:8765",
    localQbitUrl: "http://127.0.0.1:8080",
    dataRoot: "/data/lastshelf",
    vaultName: "lastshelf",
    caddyModel: "caddy",
    caddyReason: "the only model with a baseDomain",
    passwordCommand: "swamp vault read-secret lastshelf LASTSHELF_PASSWORD",
    passwordSource: "vault lastshelf",
    modelName: "lastshelf",
  });
  assertStringIncludes(text, "https://lastshelf.xeon.fi.gy");
  assertStringIncludes(text, "https://qtorrent.xeon.fi.gy");
  assertStringIncludes(
    text,
    "swamp vault read-secret lastshelf LASTSHELF_PASSWORD",
  );
  assertStringIncludes(
    text,
    "swamp model get lastshelf --json",
    ".globalArguments.dataRoot = $v",
  );
  assertStringIncludes(
    text,
    "swamp workflow run @svendowideit/lastshelf-install",
  );
  assertStringIncludes(text, "caddy model 'caddy'");
});

Deno.test("renderGuidance says what to do when no caddy route was declared", () => {
  const text = renderGuidance({
    appUrl: "",
    qbitUrl: "",
    localAppUrl: "http://127.0.0.1:8765",
    localQbitUrl: "http://127.0.0.1:8080",
    dataRoot: "/data/lastshelf",
    vaultName: "lastshelf",
    caddyModel: "",
    caddyReason: "no @svendowideit/caddy model exists",
    passwordCommand: "cmd",
    passwordSource: "vault lastshelf",
    modelName: "lastshelf",
  });
  assertStringIncludes(text, "No Caddy route was declared");
  assertStringIncludes(text, "loopback only");
});

// ---------------------------------------------------------------------------
// Method-level tests: the execute functions against a temp dataRoot, with the
// container runtime, the swamp CLI and both UIs mocked. Nothing here touches a
// real Docker daemon, a real vault or a real caddy model.
// ---------------------------------------------------------------------------

import {
  createModelTestContext,
  withMockedCommand,
  withMockedFetch,
} from "jsr:@swamp-club/swamp-testing@0.3.0";
import type { CommandHandler } from "jsr:@swamp-club/swamp-testing@0.3.0";

const RUNNING_STACK = [
  '{"Name":"lastshelf-e2e-lastshelf-1","Service":"lastshelf","State":"running","Image":"img:1","Status":"Up 1 minute"}',
  '{"Name":"lastshelf-e2e-qbittorrent-1","Service":"qbittorrent","State":"running","Image":"qbit:1","Status":"Up 1 minute"}',
].join("\n");

/** A fake environment: runtime, swamp CLI, du/df. */
function fakeEnvironment(opts: {
  ps?: string;
  caddy?: Record<string, unknown> | null;
  vaultExists?: boolean;
  pullCode?: number;
  composeAvailable?: boolean;
  imageId?: string;
  /** Consumed one per `image inspect`, so a pull can move the id mid-run. */
  imageIds?: string[];
}): CommandHandler {
  const ps = opts.ps ?? RUNNING_STACK;
  let imageReads = 0;
  return (cmd, args) => {
    if (args[0] === "version") return { stdout: "28.1.1\n", code: 0 };
    if (cmd === "chown" || cmd === "du" || cmd === "df") {
      return { stdout: "", code: 0 };
    }
    if (cmd === "swamp") {
      const sub = args[0];
      if (sub === "vault" && args[1] === "list") {
        return {
          stdout: JSON.stringify({
            results: opts.vaultExists ? [{ name: "lastshelf" }] : [],
          }),
          code: 0,
        };
      }
      if (sub === "vault") return { stdout: "{}", code: 0 };
      if (sub === "model" && args[1] === "list") {
        return {
          stdout: JSON.stringify({
            results: opts.caddy
              ? [{
                name: String((opts.caddy as { name?: string }).name ?? "caddy"),
                type: "@svendowideit/caddy",
              }]
              : [],
          }),
          code: 0,
        };
      }
      if (sub === "model" && args[1] === "get") {
        return opts.caddy
          ? { stdout: JSON.stringify(opts.caddy), stderr: "", code: 0 }
          : { stdout: "", stderr: "not found", code: 1 };
      }
      return { stdout: "{}", code: 0 };
    }
    if (args[0] === "image" && args[1] === "inspect") {
      const sequence = opts.imageIds ?? [];
      const id = sequence.length > 0
        ? sequence[Math.min(imageReads, sequence.length - 1)]
        : (opts.imageId ?? "sha256:aaaa");
      imageReads++;
      return { stdout: `${id}\n`, code: 0 };
    }
    if (args[0] === "compose" && args[1] === "version") {
      return {
        stdout: "2.35.1\n",
        code: opts.composeAvailable === false ? 1 : 0,
      };
    }
    if (args[0] === "compose") {
      if (args.includes("pull")) {
        return { stdout: "", code: opts.pullCode ?? 0 };
      }
      if (args.includes("ps")) return { stdout: ps, code: 0 };
      return { stdout: "", code: 0 };
    }
    return {
      stdout: "",
      stderr: `unexpected ${cmd} ${args.join(" ")}`,
      code: 1,
    };
  };
}

const CADDY = caddyPayload("fi.gy", [
  { name: "xeon.fi.gy", type: "A", value: ["10.10.10.123"] },
]);

/** A temp dataRoot that the test removes afterwards. */
async function withTempRoot(
  fn: (dataRoot: string) => Promise<void>,
): Promise<void> {
  const dir = await Deno.makeTempDir({ prefix: "lastshelf-test-" });
  try {
    await fn(`${dir}/lastshelf`);
  } finally {
    await Deno.remove(dir, { recursive: true }).catch(() => {});
  }
}

/** The model's methods, widened so a test can call one by name. */
const methods = model.methods as unknown as Record<
  string,
  {
    arguments?: { parse: (value: unknown) => unknown };
    execute: (args: unknown, context: unknown) => Promise<unknown>;
  }
>;

/** Run one method with a temp dataRoot and the environment mocked. */
async function runMethod(
  name: string,
  opts: {
    dataRoot: string;
    args?: Record<string, unknown>;
    environment?: Parameters<typeof fakeEnvironment>[0];
    status?: number;
    qbitStatus?: number;
    /** Fail (connection refused) the first N app-UI probes. */
    failAppProbes?: number;
  },
) {
  const ctx = createModelTestContext({
    globalArgs: defaults({ dataRoot: opts.dataRoot }),
    methodName: name,
    definition: { name: "e2e" },
  });
  // The generated-password write needs a piped stdin, which the command mock
  // cannot drive, so it is observed through the model's own seam.
  const vaultWrites: Array<{ vault: string; key: string; value: string }> = [];
  const originalPut = vaultWriter.put;
  vaultWriter.put = (vault, key, value) => {
    vaultWrites.push({ vault, key, value });
    return Promise.resolve();
  };
  let call = 0;
  const mocked = await withMockedCommand(
    fakeEnvironment(opts.environment ?? {}),
    () => {
      let appProbesFailed = 0;
      return withMockedFetch(
        () => {
          call++;
          const isAppProbe = call % 2 === 1;
          if (
            isAppProbe && appProbesFailed < (opts.failAppProbes ?? 0)
          ) {
            appProbesFailed++;
            call--; // a failed probe is retried: keep the app/qbit alternation
            throw new TypeError("connection refused");
          }
          // The app's UI answers first, qBittorrent's second, in every method
          // that probes both.
          const status = call % 2 === 1
            ? opts.status ?? 200
            : opts.qbitStatus ?? 200;
          return new Response("ok", { status });
        },
        () =>
          methods[name].execute(
            methods[name].arguments?.parse(opts.args ?? {}) ?? opts.args ?? {},
            ctx.context,
          ),
      );
    },
  );
  vaultWriter.put = originalPut;
  return { ...mocked, ctx, vaultWrites };
}

/** The one written resource for a spec. */
function writtenFor(
  ctx: {
    getWrittenResources: () => Array<
      { specName: string; data: Record<string, unknown> }
    >;
  },
  specName: string,
) {
  const record = ctx.getWrittenResources().find((w) => w.specName === specName);
  assert(record, `${specName} resource written`);
  return record!.data;
}

Deno.test("resolve derives both hostnames from the caddy model", async () => {
  await withTempRoot(async (dataRoot) => {
    const { ctx } = await runMethod("resolve", {
      dataRoot,
      environment: { caddy: CADDY },
    });
    const topology = writtenFor(ctx, "topology");
    assertEquals(topology.caddyModel, "caddy");
    assertEquals(topology.hostFqdn, "xeon.fi.gy");
    assertEquals(topology.appHostname, "lastshelf.xeon.fi.gy");
    assertEquals(topology.qbitHostname, "qtorrent.xeon.fi.gy");
  });
});

Deno.test("resolve succeeds with no caddy model, leaving the app on loopback", async () => {
  await withTempRoot(async (dataRoot) => {
    const { ctx } = await runMethod("resolve", {
      dataRoot,
      environment: { caddy: null },
    });
    const topology = writtenFor(ctx, "topology");
    assertEquals(topology.caddyModel, "");
    assertEquals(topology.appHostname, "");
    assertStringIncludes(
      String(topology.reason),
      "no @svendowideit/caddy model",
    );
  });
});

Deno.test("install generates a password, stores it, and records both upstreams", async () => {
  await withTempRoot(async (dataRoot) => {
    const { ctx, calls, vaultWrites } = await runMethod("install", {
      dataRoot,
    });
    const install = writtenFor(ctx, "install");
    assertEquals(install.projectName, "lastshelf-e2e");
    assertEquals(install.passwordSource, "generated");
    assertEquals(install.appUpstream, `127.0.0.1:${install.appPort}`);
    assertEquals(install.qbitUpstream, `127.0.0.1:${install.qbitPort}`);
    assertEquals(install.reachable, true);
    assertEquals(install.qbitReachable, true);
    assertEquals(install.authenticated, true);
    assertEquals(install.composeApplied, true);
    assertEquals(install.filesWritten, [
      `${dataRoot}/docker-compose.yml`,
      `${dataRoot}/.env`,
    ]);

    // The password was put in the vault, once, and never on a command line.
    assertEquals(vaultWrites.length, 1);
    assertEquals(vaultWrites[0].vault, "lastshelf");
    assertEquals(vaultWrites[0].key, "LASTSHELF_PASSWORD");
    assertEquals(vaultWrites[0].value.length, 24);
    const putArgvs = calls.filter((c) =>
      c.command === "swamp" && c.args[0] === "vault" && c.args[1] === "put"
    );
    assertEquals(
      putArgvs.flatMap((c) => c.args).filter((a) => a.length >= 24),
      [],
      "the secret value must never be an argv",
    );

    // The .env is 0600 and carries a password the UI accepted.
    const env = await Deno.readTextFile(`${dataRoot}/.env`);
    const password = parseEnvFile(env).LASTSHELF_PASSWORD;
    assertEquals(password.length, 24);
    assertEquals((await Deno.stat(`${dataRoot}/.env`)).mode! & 0o777, 0o600);

    // Both UIs are published on loopback, and the mounts are absolute.
    const compose = await Deno.readTextFile(`${dataRoot}/docker-compose.yml`);
    assertStringIncludes(compose, `"127.0.0.1:${install.appPort}:8765"`);
    assertStringIncludes(compose, `"127.0.0.1:${install.qbitPort}:8080"`);
    assertStringIncludes(compose, `${dataRoot}/data:/data`);
    assertStringIncludes(compose, `${dataRoot}/downloads:/downloads`);

    for (const sub of ["data", "downloads", "qbittorrent"]) {
      assertEquals((await Deno.stat(`${dataRoot}/${sub}`)).isDirectory, true);
    }
  });
});

Deno.test("renderQbitConfig trusts the local proxy instead of asking for a login", () => {
  const text = renderQbitConfig();
  assertStringIncludes(text, "[Preferences]");
  assertStringIncludes(text, "WebUI\\AuthSubnetWhitelistEnabled=true");
  assertStringIncludes(text, "WebUI\\AuthSubnetWhitelist=172.16.0.0/12");
  assertStringIncludes(text, "[LegalNotice]\nAccepted=true");
  assertStringIncludes(text, "Session\\Port=6881");
});

Deno.test("install seeds qBittorrent's config on first run and never rewrites it", async () => {
  await withTempRoot(async (dataRoot) => {
    await runMethod("install", { dataRoot });
    const confPath = `${dataRoot}/qbittorrent/qBittorrent/qBittorrent.conf`;
    assertStringIncludes(
      await Deno.readTextFile(confPath),
      "AuthSubnetWhitelist",
    );
    // qBittorrent's own file from here on: a later install leaves it alone.
    await Deno.writeTextFile(confPath, "# edited by the operator\n");
    const second = await runMethod("install", {
      dataRoot,
      environment: { vaultExists: true },
    });
    assertEquals(
      await Deno.readTextFile(confPath),
      "# edited by the operator\n",
    );
    assertEquals(
      (writtenFor(second.ctx, "install").warnings as string[])
        .some((w) => w.includes("seeded")),
      false,
    );
  });
});

Deno.test("install exposes the login and vault the proxy step needs", async () => {
  await withTempRoot(async (dataRoot) => {
    const { ctx } = await runMethod("install", { dataRoot });
    const install = writtenFor(ctx, "install");
    assertEquals(install.lastShelfUser, "lastshelf");
    assertEquals(install.vaultName, "lastshelf");
    assertEquals(install.passwordSource, "generated");
  });
});

Deno.test("install names the compose-plugin fix when the plugin is missing", async () => {
  await withTempRoot(async (dataRoot) => {
    const err = await runMethod("install", {
      dataRoot,
      environment: { composeAvailable: false },
    }).then(() => null).catch((e: Error) => e);
    assert(err, "install must refuse without the compose plugin");
    assertStringIncludes(err!.message, "compose v2 plugin");
    assertStringIncludes(err!.message, "docker-compose-v2");
  });
});

Deno.test("install reuses the recorded ports and is a no-op on the second run", async () => {
  await withTempRoot(async (dataRoot) => {
    const first = await runMethod("install", { dataRoot });
    const firstInstall = writtenFor(first.ctx, "install");
    const second = await runMethod("install", {
      dataRoot,
      environment: { vaultExists: true },
    });
    const install = writtenFor(second.ctx, "install");
    assertEquals(install.appPort, firstInstall.appPort);
    assertEquals(install.qbitPort, firstInstall.qbitPort);
    assertEquals(install.filesWritten, []);
    assertEquals(install.composeApplied, false);
    assertEquals(install.imageUpdated, false);
    assertEquals(install.passwordSource, "env-file");
    assertEquals(
      second.calls.filter((c) => c.args.includes("up")).length,
      0,
      "the second run must not recreate the stack",
    );
  });
});

Deno.test("install recreates the stack when the pull moved the image", async () => {
  await withTempRoot(async (dataRoot) => {
    const first = await runMethod("install", {
      dataRoot,
      environment: { imageIds: ["sha256:old"] },
    });
    assertEquals(writtenFor(first.ctx, "install").composeApplied, true);
    // Second run: both images are read before and after the pull, and the pull
    // moved them, so the stack must be recreated even though no file changed.
    const second = await runMethod("install", {
      dataRoot,
      environment: {
        vaultExists: true,
        imageIds: ["sha256:old", "sha256:new"],
      },
    });
    const install = writtenFor(second.ctx, "install");
    assertEquals(install.imageUpdated, true);
    assertEquals(install.composeApplied, true);
    assertEquals(install.filesWritten, []);
    assert(second.calls.some((c) => c.args.includes("pull")));
  });
});

Deno.test("install keeps going when the registry is unreachable", async () => {
  await withTempRoot(async (dataRoot) => {
    const { ctx } = await runMethod("install", {
      dataRoot,
      environment: { pullCode: 1 },
    });
    const install = writtenFor(ctx, "install");
    assertEquals(install.pulled, false);
    assert(
      (install.warnings as string[]).some((w) => w.includes("pull")),
      "the failed pull is reported, not thrown",
    );
    assertEquals(install.reachable, true);
  });
});

Deno.test("install polls a running stack instead of probing once", async () => {
  await withTempRoot(async (dataRoot) => {
    const first = await runMethod("install", { dataRoot });
    assertEquals(writtenFor(first.ctx, "install").reachable, true);
    // Second run: the stack is already up, so install takes the short path —
    // but it must still retry a busy app rather than report it down.
    const second = await runMethod("install", {
      dataRoot,
      environment: { vaultExists: true },
      failAppProbes: 2,
    });
    const install = writtenFor(second.ctx, "install");
    assertEquals(install.reachable, true);
    assertEquals((install.warnings as string[]).length, 0);
  });
});

Deno.test("install warns with the budget it actually used", async () => {
  await withTempRoot(async (dataRoot) => {
    await runMethod("install", { dataRoot });
    const failing = await runMethod("install", {
      dataRoot,
      environment: { vaultExists: true },
      failAppProbes: 1000,
    }).catch(() => null);
    // The mocked probe throws, so the method still returns a resource whose
    // warning names the short budget rather than the full health timeout.
    if (failing) {
      const warnings = writtenFor(failing.ctx, "install").warnings as string[];
      assert(
        warnings.some((w) => w.includes("30000ms")),
        `expected the 30s budget in ${JSON.stringify(warnings)}`,
      );
    }
  });
});

Deno.test("install creates the vault when it is missing", async () => {
  await withTempRoot(async (dataRoot) => {
    const { ctx, calls, vaultWrites } = await runMethod("install", {
      dataRoot,
      environment: { vaultExists: false },
    });
    assertEquals(vaultWrites.length, 1);
    assert(
      calls.some((c) =>
        c.command === "swamp" && c.args[0] === "vault" && c.args[1] === "create"
      ),
      "the vault is created on first install",
    );
    assert(
      (writtenFor(ctx, "install").warnings as string[]).some((w) =>
        w.includes("created vault")
      ),
    );
  });
});

Deno.test("status reports both UIs and the recorded ports", async () => {
  await withTempRoot(async (dataRoot) => {
    const first = await runMethod("install", { dataRoot });
    const ports = writtenFor(first.ctx, "install");
    const { ctx } = await runMethod("status", {
      dataRoot,
      environment: { vaultExists: true },
      status: 401,
      qbitStatus: 200,
    });
    const status = writtenFor(ctx, "status");
    assertEquals(status.running, true);
    assertEquals(status.appPort, ports.appPort);
    assertEquals(status.qbitPort, ports.qbitPort);
    assertEquals(status.reachable, true);
    assertEquals(status.qbitReachable, true);
    assertEquals(status.authenticated, false);
    assertEquals(status.statusCode, 401);
    assertEquals((status.disk as { measured: boolean }).measured, false);
  });
});

Deno.test("guidance names the derived hostnames and the password command", async () => {
  await withTempRoot(async (dataRoot) => {
    await runMethod("install", { dataRoot });
    const { ctx } = await runMethod("guidance", {
      dataRoot,
      environment: { caddy: CADDY, vaultExists: true },
    });
    const guidance = writtenFor(ctx, "guidance");
    assertEquals(guidance.appHostname, "lastshelf.xeon.fi.gy");
    assertEquals(guidance.qbitHostname, "qtorrent.xeon.fi.gy");
    assertStringIncludes(
      String(guidance.guidance),
      "https://lastshelf.xeon.fi.gy",
    );
    assertEquals(
      guidance.revealCommand,
      "swamp vault read-secret lastshelf LASTSHELF_PASSWORD",
    );
  });
});

Deno.test("stop with no compose file succeeds and says there was nothing to stop", async () => {
  await withTempRoot(async (dataRoot) => {
    const { ctx, calls } = await runMethod("stop", { dataRoot });
    const stop = writtenFor(ctx, "stop");
    assertEquals(stop.removed, false);
    assertEquals(stop.services, []);
    assertEquals(calls.filter((c) => c.args[0] === "compose").length, 0);
    assert(ctx.getLogsByLevel("warning").length > 0);
  });
});

Deno.test("remove purges the whole dataRoot when asked", async () => {
  await withTempRoot(async (dataRoot) => {
    await runMethod("install", { dataRoot });
    assert((await Deno.stat(dataRoot)).isDirectory);
    const { ctx } = await runMethod("remove", {
      dataRoot,
      args: { purgeData: true },
    });
    const remove = writtenFor(ctx, "remove");
    assertEquals(remove.containersRemoved, true);
    assertEquals(remove.dataRemoved, true);
    assertEquals(remove.dataRemoveError, "");
    assertEquals(
      await Deno.stat(dataRoot).then(() => "exists").catch(() => "absent"),
      "absent",
    );
  });
});

Deno.test("remove without purgeData keeps the library", async () => {
  await withTempRoot(async (dataRoot) => {
    await runMethod("install", { dataRoot });
    const { ctx } = await runMethod("remove", { dataRoot });
    assertEquals(writtenFor(ctx, "remove").dataRemoved, false);
    assert((await Deno.stat(`${dataRoot}/downloads`)).isDirectory);
  });
});

Deno.test("logs refuses before install, so a typo'd dataRoot is not silently empty", async () => {
  await withTempRoot(async (dataRoot) => {
    const err = await runMethod("logs", { dataRoot, args: { lines: 10 } })
      .then(() => null)
      .catch((e: Error) => e);
    assert(err);
    assertStringIncludes(err!.message, "install workflow");
  });
});

Deno.test("every resource a method writes conforms to its declared schema", async () => {
  // The mechanical schema-write check, made repeatable: run each method and
  // parse what it wrote with the spec's own schema, so a field added to a write
  // without its schema (or the reverse) fails here instead of at read time.
  const schemas = model.resources as unknown as Record<
    string,
    { schema: { parse: (value: unknown) => unknown } }
  >;
  const runs: Array<{ name: string; args: Record<string, unknown> }> = [
    { name: "resolve", args: {} },
    { name: "install", args: {} },
    { name: "status", args: { measureDisk: true } },
    { name: "logs", args: { service: "", lines: 20 } },
    { name: "guidance", args: {} },
    { name: "stop", args: {} },
    { name: "remove", args: {} },
  ];
  await withTempRoot(async (dataRoot) => {
    for (const run of runs) {
      const { ctx } = await runMethod(run.name, {
        dataRoot,
        args: run.args,
        environment: { caddy: CADDY, vaultExists: true },
      });
      const written = ctx.getWrittenResources();
      assert(written.length > 0, `${run.name} wrote no resource`);
      for (const record of written) {
        const schema = schemas[record.specName];
        assert(schema, `${run.name} wrote unknown spec '${record.specName}'`);
        schema.schema.parse(record.data);
      }
    }
  });
});

Deno.test("the route labels are the ones the user asked for", () => {
  assertEquals(APP_ROUTE_LABEL, "lastshelf");
  assertEquals(QBIT_ROUTE_LABEL, "qtorrent");
});
