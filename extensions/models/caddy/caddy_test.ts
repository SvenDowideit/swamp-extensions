import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
  assertThrows,
} from "jsr:@std/assert@1";

import {
  addRouteToConfig,
  addTlsSubject,
  adminApiUrlString,
  automaticHttpsConfig,
  autosavePathFor,
  baseConfig,
  buildCurlArgs,
  buildFileServerRoute,
  buildHealthRoutes,
  buildProxyHandle,
  buildReconciledConfig,
  buildRoute,
  buildStatusPageRoute,
  caddyArch,
  caddyDownloadUrl,
  caddyTargetKey,
  canBindPrivilegedPortsNow,
  capabilitiesSatisfied,
  computeHealth,
  configuredListens,
  DEFAULT_CADDY_PLUGINS,
  defaultStatusHostnames,
  deriveHostname,
  deriveRouteDnsTls,
  desiredServingSettings,
  detectSwampServeServices,
  diffRoutes,
  discoverCaddyModels,
  dnsProviderFromEnvKeys,
  dnsProviderFromPlugins,
  dnsProviderPlugin,
  type DnsRecord,
  type DnsRemoval,
  ensureFileServerRoute,
  ensureRoute,
  ensureServerDefaults,
  ensureStatusPageRoute,
  expandHome,
  extensionVersionOf,
  findManifestPath,
  findRouteByHost,
  hasNetBindService,
  isDnsCredentialFailure,
  isGeneratedRoute,
  isHealthRoute,
  isPrivilegedBindFailure,
  isRootTrustFailure,
  isStatusPageRoute,
  isSwampRoute,
  isUpToDate,
  listProxyServices,
  liveServeSummary,
  liveTlsInfo,
  localhostUrl,
  mergeDesired,
  mergeTlsConfig,
  missingPlugins,
  model,
  normaliseDnsName,
  parseAdminAddr,
  parseCaddyVersion,
  parseCapabilityRootId,
  parseGetcap,
  parseManifestVersion,
  parseModules,
  parseUpstream,
  privilegedBindError,
  processStateText,
  providerConfigFromEnvKeys,
  proxyRequestHeaders,
  reconcileProxyServices,
  removeRouteFromConfig,
  removeStatusPageRoute,
  renderAdminConfig,
  renderDomainConflictError,
  renderMinimalConfig,
  renderNextCommands,
  renderServiceUnit,
  renderSettingsGuidance,
  renderStatusPage,
  renderTlsAutomation,
  renderUpgradeConfirmation,
  requiredCaddyModules,
  rootTrustFailureHint,
  routeFileServerRoot,
  routeHostnames,
  routeId,
  routeUpstream,
  selectUpgradeTargets,
  stalenessOf,
  statusPageHostnames,
  statusPageLinks,
  subjectCovers,
  thirdPartyPlugins,
  upsertDnsRecord,
  validateBaseDomain,
  validateDesiredState,
  validateEmail,
  withDefaultPlugins,
  withoutBaseDomainApex,
  writeDnsRecords,
} from "./caddy.ts";

// Minimal global args for exercising the pre-flight checks.
function checkArgs(overrides: Record<string, unknown> = {}) {
  return {
    caddyBinPath: "~/.local/bin/caddy",
    adminApiAddr: "localhost:2019",
    configPath: "~/.config/caddy/Caddyfile",
    autoHttps: "on",
    listenAddrs: [":443", ":80"],
    serviceName: "caddy",
    plugins: [],
    ...overrides,
    // deno-lint-ignore no-explicit-any
  } as any;
}

Deno.test("valid-config check passes a well-formed config", () => {
  const result = model.checks["valid-config"].execute({
    globalArgs: checkArgs({
      baseDomain: "example.com",
      letsEncryptEmail: "admin@example.com",
    }),
    methodName: "installCaddy",
  });
  assertEquals(result.pass, true);
});

Deno.test("valid-config check rejects a malformed base domain and email", () => {
  const result = model.checks["valid-config"].execute({
    globalArgs: checkArgs({
      baseDomain: "https://example.com/path",
      letsEncryptEmail: "not-an-email",
    }),
    methodName: "installCaddy",
  });
  assertEquals(result.pass, false);
  assertEquals(result.errors?.length, 2);
});

Deno.test("valid-config check rejects empty listen addresses", () => {
  const result = model.checks["valid-config"].execute({
    globalArgs: checkArgs({ listenAddrs: [] }),
    methodName: "startService",
  });
  assertEquals(result.pass, false);
  assertStringIncludes(result.errors?.[0] ?? "", "listenAddrs");
});

Deno.test("platform-supported check passes on this Linux host", async () => {
  const result = await model.checks["platform-supported"].execute({
    globalArgs: checkArgs(),
    methodName: "installCaddy",
  });
  assertEquals(result.pass, true);
});

Deno.test("pre-flight checks declare labels and appliesTo", () => {
  for (const [name, check] of Object.entries(model.checks)) {
    assertEquals(Array.isArray(check.labels), true, `${name} needs labels`);
    assertEquals(
      Array.isArray(check.appliesTo) && check.appliesTo.length > 0,
      true,
      `${name} needs appliesTo`,
    );
  }
});

Deno.test("expandHome expands a leading ~ to the home directory", () => {
  assertEquals(expandHome("~", "/home/alice"), "/home/alice");
  assertEquals(
    expandHome("~/.local/bin/caddy", "/home/alice"),
    "/home/alice/.local/bin/caddy",
  );
  assertEquals(
    expandHome("/usr/local/bin/caddy", "/home/alice"),
    "/usr/local/bin/caddy",
  );
});

Deno.test("caddyArch maps Deno arch to Caddy download labels", () => {
  assertEquals(caddyArch("x86_64"), "amd64");
  assertEquals(caddyArch("aarch64"), "arm64");
});

Deno.test("caddyArch rejects unsupported architectures", () => {
  let threw = false;
  try {
    caddyArch("riscv64");
  } catch {
    threw = true;
  }
  assertEquals(threw, true);
});

Deno.test("parseCaddyVersion extracts the leading version token", () => {
  assertEquals(parseCaddyVersion("v2.8.4 h1:abc123"), "v2.8.4");
  assertEquals(parseCaddyVersion("v2.8.4"), "v2.8.4");
});

Deno.test("caddyDownloadUrl targets the download API with os/arch", () => {
  assertEquals(
    caddyDownloadUrl("amd64"),
    "https://caddyserver.com/api/download?os=linux&arch=amd64",
  );
});

Deno.test("caddyDownloadUrl adds a p param per module package", () => {
  const url = new URL(
    caddyDownloadUrl("amd64", [
      "github.com/caddy-dns/cloudflare",
      "github.com/caddy-dns/route53@v1.2.3",
    ]),
  );
  assertEquals(url.searchParams.getAll("p"), [
    "github.com/caddy-dns/cloudflare",
    "github.com/caddy-dns/route53@v1.2.3",
  ]);
  assertEquals(url.searchParams.get("os"), "linux");
  assertEquals(url.searchParams.get("arch"), "amd64");
});

Deno.test("parseCaddyVersion throws on empty output", () => {
  let threw = false;
  try {
    parseCaddyVersion("   ");
  } catch {
    threw = true;
  }
  assertEquals(threw, true);
});

Deno.test("renderServiceUnit includes binary, config, --resume, and no --admin flag", () => {
  const unit = renderServiceUnit({
    binPath: "/home/alice/.local/bin/caddy",
    configPath: "/home/alice/.config/caddy/Caddyfile",
  });
  assertStringIncludes(unit, "ExecStart=/home/alice/.local/bin/caddy run");
  assertStringIncludes(unit, "--config /home/alice/.config/caddy/Caddyfile");
  assertStringIncludes(unit, "--adapter caddyfile");
  assertStringIncludes(unit, "WantedBy=default.target");
  assertEquals(unit.includes("--resume"), true);
  assertStringIncludes(
    unit,
    "ExecStart=/home/alice/.local/bin/caddy run --resume --config",
  );
  // Caddy v2.11+ rejects `caddy run --admin`; the admin endpoint belongs in
  // the Caddyfile global options instead.
  const hasAdminFlag = unit
    .split("\n")
    .some((line) => /(^|\s)--admin(\s|$)/.test(line));
  assertEquals(hasAdminFlag, false);
  // The managed Caddyfile is the source of truth; the unit must not carry an
  // ExecReload that would apply a different config.
  const hasExecReload = unit
    .split("\n")
    .some((line) => line.startsWith("ExecReload="));
  assertEquals(hasExecReload, false);
  // LimitNPROC must NOT be set: for a systemd *user* service it is per-UID
  // across all the user's processes, so a low value makes Go fail to spawn a
  // thread (EAGAIN) and Caddy exits status=2.
  const hasLimitNPROC = unit
    .split("\n")
    .some((line) => line.startsWith("LimitNPROC="));
  assertEquals(hasLimitNPROC, false);
  // No EnvironmentFile unless one is configured.
  assertEquals(unit.includes("EnvironmentFile="), false);
});

Deno.test("renderServiceUnit adds a tolerant EnvironmentFile when configured", () => {
  const unit = renderServiceUnit({
    binPath: "/home/alice/.local/bin/caddy",
    configPath: "/home/alice/.config/caddy/Caddyfile",
    environmentFile: "/home/alice/.config/caddy/dns.env",
  });
  assertStringIncludes(
    unit,
    "EnvironmentFile=-/home/alice/.config/caddy/dns.env",
  );
});

Deno.test("renderMinimalConfig is a valid empty Caddyfile with defaults", () => {
  const cfg = renderMinimalConfig();
  assertStringIncludes(cfg, "Managed by @svendowideit/caddy");
  assertStringIncludes(cfg, "{");
  // A user service cannot answer sudo's root-cert install prompt; never try.
  assertStringIncludes(cfg, "skip_install_trust");
});

Deno.test("isPrivilegedBindFailure detects a :443 bind error and never degrades", () => {
  const message =
    "loading new config: http app module: start: listening on :443: listen tcp :443: bind: permission denied";
  assertEquals(isPrivilegedBindFailure(message), true);
  assertEquals(isPrivilegedBindFailure("some other error"), false);
  const err = privilegedBindError(
    "caddy",
    "caddy",
    "/home/me/.local/bin/caddy",
    ["cap_net_bind_service=ep"],
  );
  assertStringIncludes(err.message, "could not bind 80/443");
  assertStringIncludes(
    err.message,
    "swamp model method run caddy restartService",
  );
  assertStringIncludes(
    err.message,
    "will not move the service to unprivileged ports",
  );
  const diagnosed = privilegedBindError(
    "caddy",
    "caddy",
    "/home/me/.local/bin/caddy",
    ["cap_net_bind_service=ep"],
    "",
    "MainPID: 1234\nCapEff: 0 (CAP_NET_BIND_SERVICE absent)\nNoNewPrivileges=yes",
  );
  assertStringIncludes(diagnosed.message, "CapEff: 0");
  assertStringIncludes(diagnosed.message, "NoNewPrivileges=yes");
});

Deno.test("rootTrustFailureHint names the stale-autosave recovery command", () => {
  const hint = rootTrustFailureHint(
    "caddy: failed to install root certificate: failed to execute sudo: exit status 1\n" +
      "pam_unix(sudo:auth): auth could not identify password",
    "caddy",
  );
  assertStringIncludes(hint, "mv ~/.config/caddy/autosave.json");
  assertStringIncludes(hint, "swamp model method run caddy startService");
  assertEquals(rootTrustFailureHint("service is fine", "caddy"), "");
  assertEquals(
    isRootTrustFailure("failed to install root certificate"),
    true,
  );
  assertEquals(isRootTrustFailure("all good"), false);
  assertEquals(
    autosavePathFor("/home/alice/.config/caddy/Caddyfile"),
    "/home/alice/.config/caddy/autosave.json",
  );
});

Deno.test("renderMinimalConfig writes admin addr and auto_https when non-default", () => {
  const cfg = renderMinimalConfig({
    adminApiAddr: "unix//run/user/1000/caddy.sock",
    autoHttps: "off",
  });
  assertStringIncludes(cfg, "admin unix//run/user/1000/caddy.sock");
  assertStringIncludes(cfg, "auto_https off");
});

Deno.test("renderMinimalConfig omits default admin addr and auto_https on", () => {
  const cfg = renderMinimalConfig({
    adminApiAddr: "localhost:2019",
    autoHttps: "on",
  });
  const hasAdmin = cfg.split("\n").some((line) =>
    line.trim().startsWith("admin ")
  );
  const hasAutoHttps = cfg
    .split("\n")
    .some((line) => line.trim().startsWith("auto_https "));
  assertEquals(hasAdmin, false);
  assertEquals(hasAutoHttps, false);
});

Deno.test("baseConfig uses the provided listen addresses", () => {
  const config = baseConfig([":8888", ":8443"]);
  const apps = config.apps as Record<string, unknown>;
  const http = apps.http as Record<string, unknown>;
  const servers = http.servers as Record<string, unknown>;
  const srv0 = servers.srv0 as Record<string, unknown>;
  assertEquals(srv0.listen, [":8888", ":8443"]);
  // A user service cannot answer sudo's root-cert install prompt.
  const pki = apps.pki as Record<string, unknown>;
  const authorities = pki.certificate_authorities as Record<string, unknown>;
  const local = authorities.local as Record<string, unknown>;
  assertEquals(local.install_trust, false);
});

Deno.test("automaticHttpsConfig maps modes to JSON fields", () => {
  assertEquals(automaticHttpsConfig("on"), null);
  assertEquals(automaticHttpsConfig("off"), { disable: true });
  assertEquals(automaticHttpsConfig("disable_redirects"), {
    disable_redirects: true,
  });
  assertEquals(automaticHttpsConfig("disable_certs"), {
    disable_certificates: true,
  });
  assertEquals(automaticHttpsConfig("ignore_loaded_certs"), {
    ignore_loaded_certificates: true,
  });
});

Deno.test("baseConfig disables automatic HTTPS when requested", () => {
  const config = baseConfig([":8888"], "off");
  const apps = config.apps as Record<string, unknown>;
  const http = apps.http as Record<string, unknown>;
  const servers = http.servers as Record<string, unknown>;
  const srv0 = servers.srv0 as Record<string, unknown>;
  assertEquals(srv0.automatic_https, { disable: true });
});

Deno.test("ensureServerDefaults seeds a missing server with listen + auto_https", () => {
  const seeded = ensureServerDefaults({ apps: {} }, [":8888", ":8443"], "off");
  const apps = seeded.apps as Record<string, unknown>;
  const http = apps.http as Record<string, unknown>;
  const servers = http.servers as Record<string, unknown>;
  const srv0 = servers.srv0 as Record<string, unknown>;
  assertEquals(srv0.listen, [":8888", ":8443"]);
  assertEquals(srv0.automatic_https, { disable: true });
});

Deno.test("ensureServerDefaults leaves an existing server untouched", () => {
  const existing = baseConfig([":443"], "on");
  const withRoute = addRouteToConfig(
    existing,
    buildRoute("foo.example.com", { dial: "127.0.0.1:8080", https: false }),
  );
  const seeded = ensureServerDefaults(withRoute, [":8888"], "off");
  const apps = seeded.apps as Record<string, unknown>;
  const http = apps.http as Record<string, unknown>;
  const servers = http.servers as Record<string, unknown>;
  const srv0 = servers.srv0 as Record<string, unknown>;
  assertEquals(srv0.listen, [":443"]);
});

Deno.test("renderSettingsGuidance lists base domain, email, and token", () => {
  const guidance = renderSettingsGuidance({
    baseDomain: "example.com",
    letsEncryptEmail: "admin@example.com",
    adminApiAddr: "localhost:2019",
  });
  assertStringIncludes(guidance, "base domain");
  assertStringIncludes(guidance, "example.com");
  assertStringIncludes(guidance, "admin@example.com");
  assertStringIncludes(guidance, "admin API token");
  assertStringIncludes(guidance, "localhost:2019");
});

Deno.test("renderSettingsGuidance marks unset values", () => {
  const guidance = renderSettingsGuidance({
    baseDomain: "",
    letsEncryptEmail: "",
    adminApiAddr: "localhost:2019",
  });
  assertStringIncludes(guidance, "<not set>");
});

// ---------------------------------------------------------------------------
// Iteration 1: proxy config helpers
// ---------------------------------------------------------------------------

Deno.test("deriveHostname sanitizes and joins service name + base domain", () => {
  assertEquals(
    deriveHostname("my-service", "example.com"),
    "my-service.example.com",
  );
  assertEquals(
    deriveHostname("My Service!", "example.com"),
    "my-service.example.com",
  );
  assertEquals(deriveHostname("foo_bar", "example.com"), "foo-bar.example.com");
});

Deno.test("deriveHostname rejects empty service name and missing base domain", () => {
  let threw = false;
  try {
    deriveHostname("!!!", "example.com");
  } catch {
    threw = true;
  }
  assertEquals(threw, true);

  threw = false;
  try {
    deriveHostname("foo", "");
  } catch {
    threw = true;
  }
  assertEquals(threw, true);
});

Deno.test("parseUpstream parses host:port and scheme://host:port", () => {
  assertEquals(parseUpstream("127.0.0.1:8080"), {
    dial: "127.0.0.1:8080",
    https: false,
  });
  assertEquals(parseUpstream("localhost:3000"), {
    dial: "localhost:3000",
    https: false,
  });
  assertEquals(
    parseUpstream("https://127.0.0.1:8443"),
    { dial: "127.0.0.1:8443", https: true },
  );
});

Deno.test("parseUpstream rejects invalid upstreams", () => {
  let threw = false;
  try {
    parseUpstream("not a valid upstream");
  } catch {
    threw = true;
  }
  assertEquals(threw, true);
});

Deno.test("buildRoute produces a reverse_proxy route with host match", () => {
  const route = buildRoute("foo.example.com", {
    dial: "127.0.0.1:8080",
    https: false,
  });
  assertEquals(route.match, [{ host: ["foo.example.com"] }]);
  const handle = route.handle as Array<Record<string, unknown>>;
  assertEquals(handle[0].handler, "reverse_proxy");
  assertEquals(handle[0].upstreams, [{ dial: "127.0.0.1:8080" }]);
  assertEquals(route.terminal, true);
});

Deno.test("buildRoute adds TLS transport for https upstreams", () => {
  const route = buildRoute("foo.example.com", {
    dial: "127.0.0.1:8443",
    https: true,
  });
  const handle = route.handle as Array<Record<string, unknown>>;
  assertEquals(handle[0].transport, { protocol: "http", tls: {} });
});

Deno.test("buildRoute without rootPath is a bare reverse_proxy", () => {
  const route = buildRoute("foo.example.com", {
    dial: "127.0.0.1:9090",
    https: false,
  });
  const handle = route.handle as Array<Record<string, unknown>>;
  assertEquals(handle.length, 1);
  assertEquals(handle[0].handler, "reverse_proxy");
});

Deno.test("buildRoute with rootPath rewrites only '/' via a subroute", () => {
  const route = buildRoute(
    "dashboard.example.com",
    { dial: "127.0.0.1:9090", https: false },
    "/dashboard",
  );
  const handle = route.handle as Array<Record<string, unknown>>;
  // Outer is a subroute so the rewrite can be scoped to the exact path.
  assertEquals(handle.length, 1);
  assertEquals(handle[0].handler, "subroute");
  const sub = handle[0].routes as Array<Record<string, unknown>>;
  // First: rewrite "/" -> "/dashboard", matched on path exactly "/".
  assertStringIncludes(JSON.stringify(sub[0].match), '"/"');
  const rewrite = (sub[0].handle as Array<Record<string, unknown>>)[0];
  assertEquals(rewrite.handler, "rewrite");
  assertEquals(rewrite.uri, "/dashboard");
  // Second: the un-modified proxy (assets/API paths pass through untouched).
  const proxy = (sub[1].handle as Array<Record<string, unknown>>)[0];
  assertEquals(proxy.handler, "reverse_proxy");
  assertEquals(proxy.upstreams, [{ dial: "127.0.0.1:9090" }]);
});

Deno.test("buildProxyHandle returns a plain proxy when rootPath is empty", () => {
  const handle = buildProxyHandle({ dial: "127.0.0.1:9090", https: false });
  assertEquals(handle.length, 1);
  assertEquals(handle[0].handler, "reverse_proxy");
});

Deno.test("buildProxyHandle forwards request headers upstream (header_up)", () => {
  const handle = buildProxyHandle(
    { dial: "127.0.0.1:9090", https: false },
    "",
    { Authorization: "Basic abc123", "X-Proxy": "yes" },
  );
  assertEquals(handle.length, 1);
  const proxy = handle[0] as Record<string, unknown>;
  assertEquals(proxy.handler, "reverse_proxy");
  assertEquals(proxy.headers, {
    request: {
      set: { Authorization: ["Basic abc123"], "X-Proxy": ["yes"] },
    },
  });
});

Deno.test("buildProxyHandle omits the headers object when there are none", () => {
  const plain = buildProxyHandle({ dial: "127.0.0.1:9090", https: false });
  assertEquals(plain[0].headers, undefined);
  const blank = buildProxyHandle({ dial: "127.0.0.1:9090", https: false }, "", {
    "": "ignored",
    "X-Empty": "",
  });
  assertEquals(blank[0].headers, undefined);
});

Deno.test("buildProxyHandle keeps request headers inside a rootPath subroute", () => {
  const handle = buildProxyHandle(
    { dial: "127.0.0.1:9090", https: false },
    "/dashboard",
    { Authorization: "Basic abc123" },
  );
  const sub = handle[0].routes as Array<Record<string, unknown>>;
  const proxy = (sub[1].handle as Array<Record<string, unknown>>)[0];
  assertEquals(proxy.headers, {
    request: { set: { Authorization: ["Basic abc123"] } },
  });
});

Deno.test("proxyRequestHeaders turns authUser/authPassword into a Basic header", () => {
  assertEquals(
    proxyRequestHeaders({ authUser: "lastshelf", authPassword: "pw" }),
    {
      Authorization: `Basic ${btoa("lastshelf:pw")}`,
    },
  );
  assertEquals(proxyRequestHeaders({}), {});
  // Half a login looks configured and fails every request: refuse it.
  let threw = false;
  try {
    proxyRequestHeaders({ authUser: "lastshelf" });
  } catch (err) {
    threw = true;
    assertStringIncludes(String(err), "go together");
  }
  assertEquals(threw, true);
});

Deno.test("proxyRequestHeaders merges literal headers and lets Basic win", () => {
  const headers = proxyRequestHeaders({
    requestHeaders: { "X-Proxy": "1", Authorization: "Basic stale" },
    authUser: "u",
    authPassword: "p",
  });
  assertEquals(headers["X-Proxy"], "1");
  assertEquals(headers.Authorization, `Basic ${btoa("u:p")}`);
});

Deno.test("buildRoute passes request headers through", () => {
  const route = buildRoute(
    "app.example.com",
    { dial: "127.0.0.1:8080", https: false },
    "",
    { Authorization: "Basic abc123" },
  );
  const handle = route.handle as Array<Record<string, unknown>>;
  assertEquals(handle[0].headers, {
    request: { set: { Authorization: ["Basic abc123"] } },
  });
});

Deno.test("addRouteToConfig adds a route and detects conflicts", () => {
  const config = baseConfig();
  const route = buildRoute("foo.example.com", {
    dial: "127.0.0.1:8080",
    https: false,
  });
  const next = addRouteToConfig(config, route);
  assertEquals(findRouteByHost(next, "foo.example.com")?.index, 0);

  // Adding the same hostname again must throw a descriptive conflict error.
  let threw = false;
  try {
    addRouteToConfig(
      next,
      buildRoute("foo.example.com", { dial: "127.0.0.1:9999", https: false }),
    );
  } catch (err) {
    threw = true;
    assertStringIncludes(String(err), "already in use");
    assertStringIncludes(String(err), "removeProxyService");
  }
  assertEquals(threw, true);
});

Deno.test("removeRouteFromConfig removes a route and is idempotent", () => {
  const config = baseConfig();
  const next = addRouteToConfig(
    config,
    buildRoute("foo.example.com", { dial: "127.0.0.1:8080", https: false }),
  );
  const removed = removeRouteFromConfig(next, "foo.example.com");
  assertEquals(removed.changed, true);
  assertEquals(findRouteByHost(removed.config, "foo.example.com"), null);

  // Removing an already-absent route is a no-op, not an error.
  const again = removeRouteFromConfig(removed.config, "foo.example.com");
  assertEquals(again.changed, false);
  assertEquals(again.config, removed.config);
});

Deno.test("renderDomainConflictError includes guidance", () => {
  const msg = renderDomainConflictError("foo.example.com", {
    handler: "reverse_proxy",
  });
  assertStringIncludes(msg, "foo.example.com");
  assertStringIncludes(msg, "already in use");
  assertStringIncludes(msg, "removeProxyService");
});

Deno.test("listProxyServices extracts services from config", () => {
  const config = baseConfig();
  const next = addRouteToConfig(
    config,
    buildRoute("foo.example.com", { dial: "127.0.0.1:8080", https: false }),
  );
  const services = listProxyServices(next, "example.com");
  assertEquals(services.length, 1);
  assertEquals(services[0].serviceName, "foo");
  assertEquals(services[0].hostname, "foo.example.com");
  assertEquals(services[0].upstream, "127.0.0.1:8080");
});

// ---------------------------------------------------------------------------
// Iteration 2: admin API address + vault config helpers
// ---------------------------------------------------------------------------

Deno.test("parseAdminAddr distinguishes http from unix socket", () => {
  assertEquals(parseAdminAddr("localhost:2019"), { kind: "http" });
  assertEquals(parseAdminAddr("unix//run/user/1000/caddy.sock"), {
    kind: "unix",
    socketPath: "/run/user/1000/caddy.sock",
  });
});

Deno.test("renderAdminConfig returns the listen address", () => {
  assertEquals(renderAdminConfig("localhost:2019"), {
    listen: "localhost:2019",
  });
  assertEquals(renderAdminConfig("unix//run/user/1000/caddy.sock"), {
    listen: "unix//run/user/1000/caddy.sock",
  });
});

Deno.test("validateBaseDomain accepts bare domains and rejects junk", () => {
  validateBaseDomain("example.com"); // no throw
  validateBaseDomain("sub.example.co.uk"); // no throw

  for (const bad of ["", "https://example.com", "example.com/path", "no dot"]) {
    let threw = false;
    try {
      validateBaseDomain(bad);
    } catch {
      threw = true;
    }
    assertEquals(threw, true, `expected '${bad}' to be rejected`);
  }
});

Deno.test("validateEmail accepts valid emails and rejects junk", () => {
  validateEmail("admin@example.com"); // no throw

  for (const bad of ["", "not-an-email", "a@b", "a b@c.com"]) {
    let threw = false;
    try {
      validateEmail(bad);
    } catch {
      threw = true;
    }
    assertEquals(threw, true, `expected '${bad}' to be rejected`);
  }
});

Deno.test("buildCurlArgs builds a unix-socket request with status capture", () => {
  const args = buildCurlArgs(
    "/run/user/1000/caddy.sock",
    "GET",
    "/config/",
  );
  assertEquals(args[0], "--unix-socket");
  assertEquals(args[1], "/run/user/1000/caddy.sock");
  assertStringIncludes(args.join(" "), "-w");
  assertStringIncludes(args.join(" "), "%{http_code}");
  assertStringIncludes(args.join(" "), "http://localhost/config/");
});

Deno.test("buildCurlArgs includes body and bearer token when provided", () => {
  const args = buildCurlArgs(
    "/run/user/1000/caddy.sock",
    "POST",
    "/config/",
    { apps: {} },
    "secret-token",
  );
  const joined = args.join(" ");
  assertStringIncludes(joined, "--data-binary");
  assertStringIncludes(joined, "Authorization: Bearer secret-token");
});

// ---------------------------------------------------------------------------
// Iteration 3: TLS + auto-proxy helpers
// ---------------------------------------------------------------------------

Deno.test("dnsProviderPlugin maps known providers and rejects unknown", () => {
  assertEquals(
    dnsProviderPlugin("cloudflare"),
    "github.com/caddy-dns/cloudflare",
  );
  assertEquals(dnsProviderPlugin("Route53"), "github.com/caddy-dns/route53");

  let threw = false;
  try {
    dnsProviderPlugin("not-a-provider");
  } catch {
    threw = true;
  }
  assertEquals(threw, true);
});

Deno.test("renderTlsAutomation includes email and DNS challenge", () => {
  const tls = renderTlsAutomation({
    email: "admin@example.com",
    dnsProvider: "cloudflare",
    dnsEnvVar: "CF_TOKEN",
    subjects: ["*.example.com", "example.com"],
  });
  const policies = (tls.apps as Record<string, unknown>).tls as Record<
    string,
    unknown
  >;
  const automation = policies.automation as Record<string, unknown>;
  const policyList = automation.policies as Array<Record<string, unknown>>;
  const issuer = (policyList[0].issuers as Array<Record<string, unknown>>)[0];
  assertEquals(issuer.module, "acme");
  assertEquals(issuer.email, "admin@example.com");
  assertEquals(policyList[0].subjects, ["*.example.com", "example.com"]);
  const challenges = issuer.challenges as Record<string, unknown>;
  const dns = challenges.dns as Record<string, unknown>;
  const provider = dns.provider as Record<string, unknown>;
  assertEquals(provider.name, "cloudflare");
  assertEquals(provider.api_token, "{env.CF_TOKEN}");
});

Deno.test("renderTlsAutomation supports Caddy's internal (local CA) issuer", () => {
  const tls = renderTlsAutomation({
    issuer: "internal",
    dnsProvider: "cloudflare",
    dnsEnvVar: "CF_TOKEN",
    subjects: ["alpha.example.com"],
  });
  const policies = (tls.apps as Record<string, unknown>).tls as Record<
    string,
    unknown
  >;
  const automation = policies.automation as Record<string, unknown>;
  const policyList = automation.policies as Array<Record<string, unknown>>;
  const issuer = (policyList[0].issuers as Array<Record<string, unknown>>)[0];
  assertEquals(issuer.module, "internal");
  // The internal issuer ignores ACME-only fields.
  assertEquals(issuer.email, undefined);
  assertEquals(issuer.challenges, undefined);
  assertEquals(policyList[0].subjects, ["alpha.example.com"]);
});

Deno.test("renderTlsAutomation omits DNS challenge when no provider", () => {
  const tls = renderTlsAutomation({ email: "admin@example.com" });
  const policies = (tls.apps as Record<string, unknown>).tls as Record<
    string,
    unknown
  >;
  const automation = policies.automation as Record<string, unknown>;
  const policyList = automation.policies as Array<Record<string, unknown>>;
  const issuer = (policyList[0].issuers as Array<Record<string, unknown>>)[0];
  assertEquals(issuer.challenges, undefined);
});

Deno.test("buildReconciledConfig writes the tls app for a desired TLS config", () => {
  // Regression: mergeTlsConfig returns a clone, so its result must be kept or
  // the tls app (DNS provider + subjects) is silently dropped from the config.
  const config = buildReconciledConfig(baseConfig(), {
    routes: [],
    listenAddrs: [":443", ":80"],
    autoHttps: "on",
    tls: {
      email: "a@b.com",
      dnsProvider: "gandi",
      dnsEnvVar: "",
      providerConfig: { bearer_token: "GANDI_TOKEN" },
      subjects: ["x1yoga.fi.gy"],
    },
    statusPage: null,
    statusPageModel: "",
    healthRoutes: false,
  });
  const tls = (config.apps as Record<string, unknown>).tls as Record<
    string,
    unknown
  >;
  assert(tls, "apps.tls must be present");
  const automation = tls.automation as Record<string, unknown>;
  const policy = (automation.policies as Array<Record<string, unknown>>)[0];
  assertEquals(policy.subjects, ["x1yoga.fi.gy"]);
  const issuer = (policy.issuers as Array<Record<string, unknown>>)[0];
  const dns = (issuer.challenges as Record<string, unknown>).dns as Record<
    string,
    unknown
  >;
  assertEquals((dns.provider as Record<string, unknown>).name, "gandi");
});

Deno.test("buildReconciledConfig gives every served host a DNS-01 subject", () => {
  // The status page's hostnames (the model's baseDomain / declared DNS-record
  // names) are served but were not in tls.subjects, so they fell back to
  // HTTP-01 — which ACME cannot validate for a name that resolves to a private
  // address. When a DNS provider is configured, every non-loopback served
  // hostname must be in the DNS-01 policy's subjects automatically.
  const config = buildReconciledConfig(baseConfig(), {
    routes: [{
      hostname: "kolibri.eieio.fi.gy",
      kind: "proxy",
      upstream: "127.0.0.1:8080",
      root: "",
      browse: false,
    }],
    listenAddrs: [":443", ":80"],
    autoHttps: "on",
    tls: {
      email: "a@b.com",
      dnsProvider: "gandi",
      dnsEnvVar: "",
      providerConfig: { bearer_token: "GANDI_TOKEN" },
      subjects: ["kolibri.eieio.fi.gy"],
    },
    statusPage: {
      enabled: true,
      title: "Caddy",
      hostnames: [],
      extraLinks: [],
      version: "",
      adminUrl: "localhost:2019",
      baseDomain: "eieio.fi.gy",
      email: "",
      capabilities: [],
      plugins: [],
      links: [],
    },
    statusPageModel: "eieio-caddy",
    dnsRecords: [{
      name: "eieio.fi.gy",
      type: "A",
      value: ["10.10.1.77"],
      zone: "fi.gy",
      ttl: "",
    }],
    healthRoutes: true,
  });
  const tls = (config.apps as Record<string, unknown>).tls as Record<
    string,
    unknown
  >;
  const policy = ((tls.automation as Record<string, unknown>)
    .policies as Array<Record<string, unknown>>)[0];
  const subjects = policy.subjects as string[];
  // The routed name and the status-page host (the declared DNS-record name).
  assert(subjects.includes("kolibri.eieio.fi.gy"));
  assert(subjects.includes("eieio.fi.gy"));
  // Loopback keeps the internal CA, so it must not be an ACME subject.
  assert(!subjects.includes("localhost"));
  assert(!subjects.includes("127.0.0.1"));
});

Deno.test("dnsProviderPlugin maps gandi and dreamhost", () => {
  assertEquals(dnsProviderPlugin("gandi"), "github.com/caddy-dns/gandi");
  assertEquals(
    dnsProviderPlugin("DreamHost"),
    "github.com/caddy-dns/dreamhost",
  );
});

Deno.test("renderTlsAutomation uses providerConfig field -> env mappings", () => {
  const tls = renderTlsAutomation({
    email: "admin@example.com",
    dnsProvider: "gandi",
    providerConfig: { bearer_token: "GANDI_TOKEN" },
  });
  const policyList =
    ((tls.apps as Record<string, unknown>).tls as Record<string, unknown>)
      .automation as Record<string, unknown>;
  const issuer = ((policyList.policies as Array<Record<string, unknown>>)[0]
    .issuers as Array<Record<string, unknown>>)[0];
  const provider =
    ((issuer.challenges as Record<string, unknown>).dns as Record<
      string,
      unknown
    >).provider as Record<string, unknown>;
  assertEquals(provider.name, "gandi");
  assertEquals(provider.bearer_token, "{env.GANDI_TOKEN}");
  assertEquals(provider.api_token, undefined);
});

Deno.test("renderTlsAutomation supports multi-field providers (namecheap)", () => {
  const tls = renderTlsAutomation({
    email: "admin@example.com",
    dnsProvider: "namecheap",
    providerConfig: { api_key: "NC_KEY", user: "NC_USER" },
  });
  const policyList =
    ((tls.apps as Record<string, unknown>).tls as Record<string, unknown>)
      .automation as Record<string, unknown>;
  const issuer = ((policyList.policies as Array<Record<string, unknown>>)[0]
    .issuers as Array<Record<string, unknown>>)[0];
  const provider =
    ((issuer.challenges as Record<string, unknown>).dns as Record<
      string,
      unknown
    >).provider as Record<string, unknown>;
  assertEquals(provider.api_key, "{env.NC_KEY}");
  assertEquals(provider.user, "{env.NC_USER}");
});

Deno.test("renderTlsAutomation defaults to api_token when no providerConfig", () => {
  const tls = renderTlsAutomation({
    email: "admin@example.com",
    dnsProvider: "dreamhost",
  });
  const policyList =
    ((tls.apps as Record<string, unknown>).tls as Record<string, unknown>)
      .automation as Record<string, unknown>;
  const issuer = ((policyList.policies as Array<Record<string, unknown>>)[0]
    .issuers as Array<Record<string, unknown>>)[0];
  const provider =
    ((issuer.challenges as Record<string, unknown>).dns as Record<
      string,
      unknown
    >).provider as Record<string, unknown>;
  assertEquals(provider.api_token, "{env.CADDY_DNS_API_TOKEN}");
});

Deno.test("ensureFileServerRoute adds, is idempotent, and updates root", () => {
  const config = baseConfig();
  const added = ensureFileServerRoute(
    config,
    "settings.otel.fi.gy",
    "/srv/otel/current",
  );
  assertEquals(added.changed, true);
  const route = findRouteByHost(added.config, "settings.otel.fi.gy");
  assertEquals(routeFileServerRoot(route!.route), "/srv/otel/current");

  const again = ensureFileServerRoute(
    added.config,
    "settings.otel.fi.gy",
    "/srv/otel/current",
  );
  assertEquals(again.changed, false);

  const moved = ensureFileServerRoute(
    added.config,
    "settings.otel.fi.gy",
    "/srv/otel/v2",
  );
  assertEquals(moved.changed, true);
  assertEquals(
    routeFileServerRoot(
      findRouteByHost(moved.config, "settings.otel.fi.gy")!.route,
    ),
    "/srv/otel/v2",
  );
});

Deno.test("buildFileServerRoute renders a terminal file_server handler", () => {
  const route = buildFileServerRoute("settings.otel.fi.gy", "/srv/otel", true);
  assertEquals(route.terminal, true);
  const handle = route.handle as Array<Record<string, unknown>>;
  assertEquals(handle[0].handler, "file_server");
  assertEquals(handle[0].root, "/srv/otel");
  // browse is an object in Caddy's config, not a bool.
  assertEquals(handle[0].browse, {});

  const noBrowse = buildFileServerRoute("settings.otel.fi.gy", "/srv/otel");
  const nb = noBrowse.handle as Array<Record<string, unknown>>;
  assertEquals(nb[0].browse, undefined);
});

Deno.test("parseGetcap extracts capabilities from getcap output", () => {
  assertEquals(
    parseGetcap("/home/u/.local/bin/caddy cap_net_bind_service=ep"),
    ["cap_net_bind_service=ep"],
  );
  assertEquals(parseGetcap(""), []);
  assertEquals(parseGetcap("/path/to/bin"), []);
});

Deno.test("hasNetBindService detects the capability in any form", () => {
  assertEquals(hasNetBindService(["cap_net_bind_service=ep"]), true);
  assertEquals(hasNetBindService(["cap_net_bind_service+eip"]), true);
  assertEquals(hasNetBindService(["cap_sys_admin=ep"]), false);
  assertEquals(hasNetBindService([]), false);
});

Deno.test("setCapabilities never elevates in-process (no runModel)", async () => {
  let captured: Record<string, unknown> = {};
  let runModelCalls = 0;
  const ctx = {
    globalArgs: {
      caddyBinPath: "/nonexistent/caddy",
      adminApiAddr: "localhost:2019",
      configPath: "~/.config/caddy/Caddyfile",
      autoHttps: "on",
      listenAddrs: [":443", ":80"],
      serviceName: "caddy",
      plugins: [],
      sudoInstanceKey: "default",
    },
    logger: { info: () => {}, warning: () => {} },
    runModel: () => {
      runModelCalls++;
      return Promise.resolve({ ok: true, resources: [{ name: "run" }] });
    },
    writeResource: (
      _spec: string,
      _name: string,
      data: Record<string, unknown>,
    ) => {
      captured = data;
      return Promise.resolve({ name: "capabilities" });
    },
    // deno-lint-ignore no-explicit-any
  } as any;
  await model.methods.setCapabilities.execute(
    { quiet: true, require: false },
    ctx,
  );

  // A caddy method must never call runModel: it is unavailable under swamp
  // worker remote execution. Elevation is a placed workflow step instead, so
  // the method reports the exact step to run and changes nothing.
  assertEquals(runModelCalls, 0);
  assertEquals(captured.applied, false);
  assertEquals(captured.requiresSudo, true);
  assertEquals(captured.sudoModel, "sudo-default");
  const command = String(captured.command);
  // The user-facing fallback is the raw host command, not another swamp model
  // command: a failed or namespaced capability grant must not loop the user
  // back through the same route.
  assert(command.includes("sudo setcap"));
  assert(command.includes("cap_net_bind_service=+ep"));
  assert(command.includes("/nonexistent/caddy"));
  assert(!command.includes("@svendowideit/sudo"));
  assert(!command.includes("swamp model"));
});

Deno.test("setCapabilities require fails with the exact command when not applied", async () => {
  const ctx = {
    globalArgs: {
      caddyBinPath: "/nonexistent/caddy",
      adminApiAddr: "localhost:2019",
      configPath: "~/.config/caddy/Caddyfile",
      autoHttps: "on",
      listenAddrs: [":443", ":80"],
      serviceName: "caddy",
      plugins: [],
      sudoInstanceKey: "default",
    },
    logger: { info: () => {}, warning: () => {} },
    writeResource: () => Promise.resolve({ name: "capability-command" }),
    // deno-lint-ignore no-explicit-any
  } as any;
  await assertRejects(
    () =>
      model.methods.setCapabilities.execute(
        { quiet: true, require: true },
        ctx,
      ),
    Error,
    "CAP_NET_BIND_SERVICE is not applied",
  );
});

Deno.test("defaultStatusHostnames is the default for configured names, minus routed", () => {
  const hosts = defaultStatusHostnames({
    tlsSubjects: ["x1yoga.fi.gy", "*.fi.gy"],
    explicit: [],
    routedHostnames: ["app.fi.gy"],
  });
  // Loopback always present; TLS subjects become defaults; a routed host is not.
  assert(hosts.includes("localhost"));
  assert(hosts.includes("127.0.0.1"));
  assert(hosts.includes("x1yoga.fi.gy"));
  assert(hosts.includes("*.fi.gy"));
  assertEquals(hosts.includes("app.fi.gy"), false);
});

Deno.test("defaultStatusHostnames excludes routed hosts even if a TLS subject", () => {
  const hosts = defaultStatusHostnames({
    tlsSubjects: ["app.fi.gy"],
    routedHostnames: ["app.fi.gy"],
  });
  assertEquals(hosts.includes("app.fi.gy"), false);
  assert(hosts.includes("localhost"));
});

Deno.test("defaultStatusHostnames includes DNS-record hostnames but never the base domain implicitly", () => {
  const hosts = defaultStatusHostnames({
    tlsSubjects: [],
    recordHostnames: ["xeon.fi.gy"],
  });
  // A hostname named only by a declared DNS record is served by default…
  assert(hosts.includes("xeon.fi.gy"));
  assert(hosts.includes("localhost"));
  // …but the base domain is NOT added unless a model names it explicitly.
  assertEquals(hosts.includes("fi.gy"), false);
});

Deno.test("defaultStatusHostnames excludes a routed DNS-record hostname", () => {
  const hosts = defaultStatusHostnames({
    recordHostnames: ["xeon.fi.gy"],
    routedHostnames: ["xeon.fi.gy"],
  });
  assertEquals(hosts.includes("xeon.fi.gy"), false);
});

Deno.test("statusPageHostnames covers localhost and loopback", () => {
  const hosts = statusPageHostnames();
  assertStringIncludes(hosts.join(","), "localhost");
  assertStringIncludes(hosts.join(","), "127.0.0.1");
});

Deno.test("buildStatusPageRoute is a terminal static_response on localhost", () => {
  const route = buildStatusPageRoute("<html>hi</html>");
  assertEquals(route.terminal, true);
  const match = route.match as Array<Record<string, unknown>>;
  assertEquals((match[0].host as string[]).includes("localhost"), true);
  const handle = route.handle as Array<Record<string, unknown>>;
  assertEquals(handle[0].handler, "static_response");
  assertEquals(handle[0].body, "<html>hi</html>");
  assertEquals(isStatusPageRoute(route), true);
});

Deno.test("ensureStatusPageRoute is idempotent and replaces on change", () => {
  const config = baseConfig();
  const first = ensureStatusPageRoute(config, "<html>v1</html>");
  assertEquals(first.changed, true);
  assertEquals(isStatusPageRoute(getRoutesHelper(first.config)[0]), true);

  const again = ensureStatusPageRoute(first.config, "<html>v1</html>");
  assertEquals(again.changed, false);

  const changed = ensureStatusPageRoute(first.config, "<html>v2</html>");
  assertEquals(changed.changed, true);
  const handle = getRoutesHelper(changed.config)[0].handle as Array<
    Record<string, unknown>
  >;
  assertEquals(handle[0].body, "<html>v2</html>");
});

Deno.test("removeStatusPageRoute removes it and is idempotent", () => {
  const config = ensureStatusPageRoute(baseConfig(), "<html>x</html>").config;
  const removed = removeStatusPageRoute(config);
  assertEquals(removed.changed, true);
  assertEquals(getRoutesHelper(removed.config).length, 0);
  const again = removeStatusPageRoute(removed.config);
  assertEquals(again.changed, false);
});

Deno.test("renderStatusPage includes install facts and links", () => {
  const html = renderStatusPage({
    title: "Caddy",
    version: "v2.11.4",
    adminUrl: "http://localhost:2019/config/",
    baseDomain: "otel.fi.gy",
    email: "admin@example.com",
    capabilities: ["cap_net_bind_service=ep"],
    links: [
      { label: "Admin API", url: "http://localhost:2019/config/" },
      {
        label: "app.otel.fi.gy",
        url: "https://app.otel.fi.gy",
        description: "→ 127.0.0.1:8080",
      },
    ],
  });
  assertStringIncludes(html, "v2.11.4");
  assertStringIncludes(html, "otel.fi.gy");
  assertStringIncludes(html, "admin@example.com");
  assertStringIncludes(html, "CAP_NET_BIND_SERVICE set");
  assertStringIncludes(html, "https://app.otel.fi.gy");
  assertStringIncludes(html, "localhost");
});

Deno.test("renderStatusPage labels external DNS-only and DNS+TLS hosts with their DNS value", () => {
  const html = renderStatusPage({
    title: "Caddy",
    version: "v2",
    adminUrl: "",
    baseDomain: "fi.gy",
    email: "",
    capabilities: [],
    links: [],
    statusHostnames: [
      "localhost",
      "x1yoga.fi.gy",
      "blog.fi.gy",
      "nanokvm.fi.gy",
      "glkvm.fi.gy",
      "eieio.fi.gy",
    ],
    dnsRecords: [
      { name: "x1yoga.fi.gy", type: "A", value: ["10.10.13.208"] },
      { name: "blog.fi.gy", type: "CNAME", value: ["figy-blog.pages.dev"] },
      { name: "nanokvm.fi.gy", type: "A", value: ["10.10.12.230"] },
      { name: "glkvm.fi.gy", type: "A", value: ["10.10.6.150"] },
      { name: "eieio.fi.gy", type: "A", value: ["10.10.1.77"] },
    ],
    tlsSubjects: ["blog.fi.gy", "nanokvm.fi.gy", "glkvm.fi.gy"],
    ownIps: ["10.10.13.208"],
  });
  assertStringIncludes(
    html,
    'x1yoga.fi.gy</a> — <span class="muted">status page (this page)</span>',
  );
  assertStringIncludes(
    html,
    'blog.fi.gy</a> — <span class="muted">DNS only (CNAME figy-blog.pages.dev)</span>',
  );
  assertStringIncludes(
    html,
    'nanokvm.fi.gy</a> — <span class="muted">DNS + TLS (A 10.10.12.230)</span>',
  );
  assertStringIncludes(
    html,
    'glkvm.fi.gy</a> — <span class="muted">DNS + TLS (A 10.10.6.150)</span>',
  );
  assertStringIncludes(
    html,
    'eieio.fi.gy</a> — <span class="muted">DNS only (A 10.10.1.77)</span>',
  );
  const blogLine = html.split("\n").find((l) => l.includes("blog.fi.gy")) ?? "";
  assertEquals(blogLine.includes("status page (this page)"), false);
  assert(!html.includes("health contract on <code>blog.fi.gy</code>"));
});

Deno.test("renderStatusPage shows desired-vs-live drift", () => {
  const html = renderStatusPage({
    title: "Caddy",
    version: "v2",
    adminUrl: "",
    baseDomain: "fi.gy",
    email: "",
    capabilities: [],
    links: [],
    drift: {
      onlyDesired: ["missing.example.com"],
      onlyActual: ["extra.example.com"],
      foreignRoutes: ["hand.example.com"],
      inSync: false,
    },
  });
  assertStringIncludes(html, "Desired vs live");
  assertStringIncludes(html, "missing.example.com");
  assertStringIncludes(html, "extra.example.com");
  assertStringIncludes(html, "hand.example.com");
});

Deno.test("renderStatusPage says in sync when drift is empty", () => {
  const html = renderStatusPage({
    title: "Caddy",
    version: "v2",
    adminUrl: "",
    baseDomain: "fi.gy",
    email: "",
    capabilities: [],
    links: [],
    drift: {
      onlyDesired: [],
      onlyActual: [],
      foreignRoutes: [],
      inSync: true,
    },
  });
  assertStringIncludes(html, "In sync");
});

Deno.test("renderStatusPage warns when the capability is missing", () => {
  const html = renderStatusPage({
    title: "Caddy",
    version: "v2",
    adminUrl: "",
    baseDomain: "",
    email: "",
    capabilities: [],
    links: [],
  });
  assertStringIncludes(html, "capability not set");
  assertStringIncludes(html, "not set");
});

Deno.test("statusPageLinks derives from routes, excludes status hostnames", () => {
  const links = statusPageLinks({
    routes: [
      {
        hostname: "app.example.com",
        kind: "proxy",
        upstream: "127.0.0.1:8080",
      },
      // The status page's own hostnames must NOT appear as services.
      { hostname: "localhost", kind: "proxy", upstream: "127.0.0.1:1" },
    ],
    statusHostnames: ["localhost", "127.0.0.1", "[::1]"],
    extra: [{ label: "Docs", url: "https://example.com/docs" }],
  });
  const urls = links.map((l) => l.url);
  assertStringIncludes(urls.join(","), "https://app.example.com");
  assertStringIncludes(urls.join(","), "https://example.com/docs");
  assert(!urls.some((u) => u === "https://localhost"), "localhost excluded");
  assertEquals(links.length, 2);
});

Deno.test("adminApiUrlString yields a URL for http and none for unix", () => {
  assertEquals(
    adminApiUrlString("localhost:2019"),
    "http://localhost:2019/config/",
  );
  assertEquals(adminApiUrlString("unix//run/user/1000/caddy.sock"), "");
});

Deno.test("parseModules parses caddy list-modules --json", () => {
  const json = JSON.stringify([
    {
      module_name: "http.handlers.reverse_proxy",
      module_type: "standard",
      version: "v2.11.4",
      package_url: "github.com/caddyserver/caddy/v2",
    },
    {
      module_name: "dns.providers.gandi",
      module_type: "non-standard",
      version: "v1.0.0",
      package_url: "github.com/caddy-dns/gandi",
    },
  ]);
  const modules = parseModules(json);
  assertEquals(modules.length, 2);
  assertEquals(modules[1].name, "dns.providers.gandi");
  assertEquals(modules[1].type, "non-standard");
  assertEquals(modules[1].packagePath, "github.com/caddy-dns/gandi");
  // Invalid JSON / non-array yields [] rather than throwing.
  assertEquals(parseModules("not json"), []);
  assertEquals(parseModules("{}"), []);
});

Deno.test("thirdPartyPlugins groups non-standard modules by package", () => {
  const modules = parseModules(JSON.stringify([
    {
      module_name: "dns.providers.gandi",
      module_type: "non-standard",
      version: "v1.0.0",
      package_url: "github.com/caddy-dns/gandi",
    },
    {
      module_name: "dns.providers.gandi.sub",
      module_type: "non-standard",
      version: "v1.0.0",
      package_url: "github.com/caddy-dns/gandi",
    },
    {
      module_name: "http.handlers.file_server",
      module_type: "standard",
      version: "v2.11.4",
      package_url: "github.com/caddyserver/caddy/v2",
    },
  ]));
  const plugins = thirdPartyPlugins(modules);
  assertEquals(plugins.length, 1);
  assertEquals(plugins[0].packagePath, "github.com/caddy-dns/gandi");
  assertEquals(plugins[0].modules.sort(), [
    "dns.providers.gandi",
    "dns.providers.gandi.sub",
  ]);
  assertEquals(thirdPartyPlugins([]), []);
});

Deno.test("configuredListens extracts and dedupes server listen addresses", () => {
  const config = baseConfig([":443", ":80"]);
  assertEquals(configuredListens(config), [":443", ":80"]);
  assertEquals(configuredListens({}), []);
  // Multiple servers merge and dedupe.
  const multi = {
    apps: {
      http: {
        servers: {
          a: { listen: [":443", ":80"] },
          b: { listen: [":80", ":8080"] },
        },
      },
    },
  };
  assertEquals(configuredListens(multi), [":443", ":80", ":8080"]);
});

Deno.test("renderStatusPage shows what Caddy is listening on", () => {
  const html = renderStatusPage({
    title: "Caddy",
    version: "v2.11.4",
    adminUrl: "http://localhost:2019/config/",
    baseDomain: "otel.fi.gy",
    email: "admin@example.com",
    capabilities: ["cap_net_bind_service=ep"],
    links: [],
    modules: [],
    listens: [":443", ":80"],
  });
  assertStringIncludes(html, "Listening on");
  assertStringIncludes(html, "<code>:443</code>");
  assertStringIncludes(html, "<code>:80</code>");

  const none = renderStatusPage({
    title: "Caddy",
    version: "v2",
    adminUrl: "",
    baseDomain: "",
    email: "",
    capabilities: [],
    links: [],
    modules: [],
    listens: [],
  });
  assertStringIncludes(none, "Nothing — no server addresses are configured");
});

Deno.test("renderStatusPage always shows a Routes & services section", () => {
  const empty = renderStatusPage({
    title: "Caddy",
    version: "v2",
    adminUrl: "",
    baseDomain: "",
    email: "",
    capabilities: [],
    links: [],
    modules: [],
    listens: [],
  });
  // The section is present even with no managed routes, and lists the generated
  // services (the admin API) so it is always useful.
  assertStringIncludes(empty, "Routes &amp; services");
  assertStringIncludes(empty, "Caddy admin API");

  const withLinks = renderStatusPage({
    title: "Caddy",
    version: "v2",
    adminUrl: "",
    baseDomain: "",
    email: "",
    capabilities: [],
    links: [{ label: "app.example.com", url: "https://app.example.com" }],
    modules: [],
    listens: [":443"],
  });
  assertStringIncludes(withLinks, "https://app.example.com");
  assertStringIncludes(withLinks, "Caddy admin API");
});

Deno.test("renderStatusPage lists compiled-in plugins or says stock", () => {
  const withPlugins = renderStatusPage({
    title: "Caddy",
    version: "v2.11.4",
    adminUrl: "http://localhost:2019/config/",
    baseDomain: "",
    email: "",
    capabilities: [],
    links: [],
    modules: parseModules(JSON.stringify([
      {
        module_name: "dns.providers.gandi",
        module_type: "non-standard",
        version: "v1.0.0",
        package_url: "github.com/caddy-dns/gandi",
      },
    ])),
  });
  assertStringIncludes(withPlugins, "Compiled-in plugins");
  assertStringIncludes(withPlugins, "github.com/caddy-dns/gandi");
  assertStringIncludes(withPlugins, "dns.providers.gandi");

  const stock = renderStatusPage({
    title: "Caddy",
    version: "v2.11.4",
    adminUrl: "",
    baseDomain: "",
    email: "",
    capabilities: [],
    links: [],
    modules: parseModules(JSON.stringify([
      {
        module_name: "http.handlers.file_server",
        module_type: "standard",
        version: "v2.11.4",
        package_url: "github.com/caddyserver/caddy/v2",
      },
    ])),
  });
  assertStringIncludes(stock, "stock Caddy binary");
});

// Helper: read the routes array out of a config for assertions.
function getRoutesHelper(
  config: Record<string, unknown>,
): Array<Record<string, unknown>> {
  const apps = config.apps as Record<string, unknown>;
  const http = apps.http as Record<string, unknown>;
  const servers = http.servers as Record<string, unknown>;
  const srv0 = servers.srv0 as Record<string, unknown>;
  return (srv0.routes as Array<Record<string, unknown>>) ?? [];
}

Deno.test("mergeTlsConfig replaces the tls app in a config", () => {
  const config = baseConfig();
  const tls = renderTlsAutomation({ email: "admin@example.com" });
  const merged = mergeTlsConfig(config, tls);
  const apps = merged.apps as Record<string, unknown>;
  assertEquals(apps.tls, (tls.apps as Record<string, unknown>).tls);
  // http app is preserved
  assertEquals(apps.http, (config.apps as Record<string, unknown>).http);
});

Deno.test("detectSwampServeServices filters and strips the prefix", () => {
  const units = [
    "swamp-serve-news.service",
    "swamp-serve-blog.service",
    "caddy.service",
    "other.service",
  ];
  assertEquals(detectSwampServeServices(units, "swamp-serve-"), [
    "news",
    "blog",
  ]);
});

Deno.test("reconcileProxyServices computes ensure/remove diff", () => {
  const config = baseConfig();
  const existing = addRouteToConfig(
    config,
    buildRoute("old.example.com", { dial: "127.0.0.1:3080", https: false }),
  );
  const desired = [
    {
      serviceName: "news",
      hostname: "news.example.com",
      upstream: "127.0.0.1:3080",
    },
  ];
  const { toEnsure, toRemove } = reconcileProxyServices(
    desired,
    existing,
    "example.com",
  );
  assertEquals(toEnsure, [
    { hostname: "news.example.com", upstream: "127.0.0.1:3080" },
  ]);
  assertEquals(toRemove, ["old.example.com"]);
});

// ---------------------------------------------------------------------------
// Iteration 4: upgrade + health helpers
// ---------------------------------------------------------------------------

Deno.test("renderUpgradeConfirmation includes packages and confirm hint", () => {
  const msg = renderUpgradeConfirmation({
    plugins: ["github.com/caddy-dns/cloudflare"],
  });
  assertStringIncludes(msg, "confirm=upgrade");
  assertStringIncludes(msg, "github.com/caddy-dns/cloudflare");
  assertStringIncludes(msg, "preserved");
});

Deno.test("computeHealth reports healthy only when both checks pass", () => {
  assertEquals(computeHealth(true, true), { healthy: true, status: "healthy" });
  assertEquals(computeHealth(false, false), { healthy: false, status: "down" });
  assertEquals(computeHealth(false, true), {
    healthy: false,
    status: "service-not-active",
  });
  assertEquals(computeHealth(true, false), {
    healthy: false,
    status: "admin-api-unreachable",
  });
});

// ---------------------------------------------------------------------------
// Desired-state proxy helpers
// ---------------------------------------------------------------------------

Deno.test("routeUpstream extracts the dial address from a route", () => {
  const route = buildRoute("foo.example.com", {
    dial: "127.0.0.1:8080",
    https: false,
  });
  assertEquals(routeUpstream(route), "127.0.0.1:8080");
  assertEquals(routeUpstream({}), "");
});

/** Build a minimal DesiredState for merge tests. */
function desired(
  modelName: string,
  over: Partial<Record<string, unknown>> = {},
): Parameters<typeof mergeDesired>[0][number] {
  return {
    modelName,
    target: "host-a",
    serviceName: "caddy",
    baseDomain: "example.com",
    autoHttps: "on",
    listenAddrs: [":443", ":80"],
    routes: [],
    tls: null,
    statusPage: null,
    updatedAt: "now",
    ...over,
    // deno-lint-ignore no-explicit-any
  } as any;
}

Deno.test("caddyTargetKey merges same host+service and separates others", () => {
  assertEquals(
    caddyTargetKey("host-a", "caddy"),
    caddyTargetKey("host-a", "caddy"),
  );
  assert(
    caddyTargetKey("host-a", "caddy") !== caddyTargetKey("host-b", "caddy"),
  );
  assert(
    caddyTargetKey("host-a", "caddy") !== caddyTargetKey("host-a", "caddy-2"),
  );
});

Deno.test("selectUpgradeTargets treats same-target models as one additive Caddy", () => {
  const selection = selectUpgradeTargets(
    [
      { name: "caddy", target: "", serviceName: "caddy" },
      { name: "news-caddy", target: "", serviceName: "caddy" },
    ],
    "",
    true,
  );
  assertEquals(selection.targetCount, 1);
  assertEquals(selection.group.map((m) => m.name), ["caddy", "news-caddy"]);
  assertEquals(selection.upgradeModel, "caddy");
});

Deno.test("selectUpgradeTargets fails with commands for distinct Caddies", () => {
  const err = assertThrows(
    () =>
      selectUpgradeTargets(
        [
          { name: "caddy", target: "", serviceName: "caddy" },
          { name: "news-caddy", target: "", serviceName: "caddy" },
          { name: "lab", target: "", serviceName: "caddy-lab" },
        ],
        "",
        true,
      ),
    Error,
  );
  const message = err.message;
  assertStringIncludes(message, "2 distinct Caddy targets");
  assertStringIncludes(message, "caddy, news-caddy");
  assertStringIncludes(message, "--input model=caddy");
  assertStringIncludes(message, "--input model=lab");
});

Deno.test("selectUpgradeTargets fails instead of silently doing nothing", () => {
  const err = assertThrows(
    () => selectUpgradeTargets([], "", true),
    Error,
  );
  assertStringIncludes(err.message, "nothing to upgrade");
});

Deno.test("selectUpgradeTargets honours an explicit model and its additive peers", () => {
  const selection = selectUpgradeTargets(
    [
      { name: "caddy", target: "", serviceName: "caddy" },
      { name: "news-caddy", target: "", serviceName: "caddy" },
      { name: "lab", target: "", serviceName: "caddy-lab" },
    ],
    "news-caddy",
    true,
  );
  assertEquals(selection.targetCount, 2);
  assertEquals(selection.group.map((m) => m.name), ["caddy", "news-caddy"]);
  assertEquals(selection.upgradeModel, "news-caddy");
});

Deno.test("selectUpgradeTargets rejects an unknown explicit model", () => {
  const err = assertThrows(
    () =>
      selectUpgradeTargets(
        [
          { name: "caddy", target: "", serviceName: "caddy" },
        ],
        "typo",
        true,
      ),
    Error,
  );
  assertStringIncludes(
    err.message,
    'No @svendowideit/caddy model named "typo"',
  );
  assertStringIncludes(err.message, "caddy");
});

Deno.test("mergeDesired unions routes from several models", () => {
  const { merged, errors } = mergeDesired([
    desired("a", {
      routes: [{
        hostname: "a.example.com",
        kind: "proxy",
        upstream: "127.0.0.1:8080",
        root: "",
        browse: false,
      }],
    }),
    desired("b", {
      routes: [{
        hostname: "b.example.com",
        kind: "proxy",
        upstream: "127.0.0.1:9090",
        root: "",
        browse: false,
      }],
    }),
  ]);
  assertEquals(errors, []);
  assertEquals(merged.routes.map((r) => r.hostname), [
    "a.example.com",
    "b.example.com",
  ]);
  assertEquals(merged.models.sort(), ["a", "b"]);
});

Deno.test("mergeDesired errors on a real route conflict", () => {
  const { errors } = mergeDesired([
    desired("a", {
      routes: [{
        hostname: "x.example.com",
        kind: "proxy",
        upstream: "127.0.0.1:1",
        root: "",
        browse: false,
      }],
    }),
    desired("b", {
      routes: [{
        hostname: "x.example.com",
        kind: "proxy",
        upstream: "127.0.0.1:2",
        root: "",
        browse: false,
      }],
    }),
  ]);
  assert(
    errors.some((e) =>
      e.includes("route conflict") && e.includes("x.example.com")
    ),
  );
});

Deno.test("mergeDesired errors on differing TLS email or provider", () => {
  const { errors } = mergeDesired([
    desired("a", {
      tls: {
        email: "a@x.com",
        dnsProvider: "gandi",
        dnsEnvVar: "",
        providerConfig: {},
        subjects: ["*.example.com"],
      },
    }),
    desired("b", {
      tls: {
        email: "b@x.com",
        dnsProvider: "gandi",
        dnsEnvVar: "",
        providerConfig: {},
        subjects: ["example.com"],
      },
    }),
  ]);
  assert(errors.some((e) => e.includes("TLS email conflict")));
});

Deno.test("mergeDesired unions TLS subjects and picks one status page", () => {
  const { merged, errors } = mergeDesired([
    desired("a", {
      tls: {
        email: "x@e.com",
        dnsProvider: "gandi",
        dnsEnvVar: "G",
        providerConfig: {},
        subjects: ["*.example.com"],
      },
    }),
    desired("b", {
      tls: {
        email: "x@e.com",
        dnsProvider: "gandi",
        dnsEnvVar: "G",
        providerConfig: {},
        subjects: ["example.com"],
      },
    }),
    desired("a", {
      statusPage: {
        enabled: true,
        title: "A",
        html: "<h1>A</h1>",
        hostnames: ["localhost"],
        links: [],
      },
    }),
    desired("b", {
      statusPage: {
        enabled: true,
        title: "B",
        html: "<h1>B</h1>",
        hostnames: ["localhost"],
        links: [],
      },
    }),
  ]);
  assertEquals(errors, []);
  assertEquals(merged.tls!.subjects, ["*.example.com", "example.com"]);
  assertEquals(merged.statusPage!.title, "A");
});

Deno.test("buildReconciledConfig tags swamp routes and preserves foreign ones", () => {
  // A hand-added (untagged) route must survive reconcile.
  const current = addRouteToConfig(
    baseConfig(),
    buildRoute("manual.example.com", { dial: "127.0.0.1:1", https: false }),
  );
  const config = buildReconciledConfig(current, {
    routes: [{
      hostname: "app.example.com",
      kind: "proxy",
      upstream: "127.0.0.1:8080",
      root: "",
      browse: false,
      model: "a",
    }],
    listenAddrs: [":443", ":80"],
    autoHttps: "on",
    tls: null,
    statusPage: null,
    statusPageModel: "",
  });
  const hosts = getRoutesHelper(config).flatMap((r) =>
    (r.match as Array<{ host: string[] }>).flatMap((m) => m.host)
  );
  assert(hosts.includes("manual.example.com"));
  assert(hosts.includes("app.example.com"));
  const swampRoute = getRoutesHelper(config).find((r) => isSwampRoute(r))!;
  assertEquals(swampRoute["@id"], routeId("a", "app.example.com"));
});

Deno.test("buildReconciledConfig replaces prior swamp routes, keeps foreign", () => {
  // First reconcile wrote a swamp route; second reconcile must not duplicate it.
  const first = buildReconciledConfig(baseConfig(), {
    routes: [{
      hostname: "app.example.com",
      kind: "proxy",
      upstream: "127.0.0.1:8080",
      root: "",
      browse: false,
      model: "a",
    }],
    listenAddrs: [":443", ":80"],
    autoHttps: "on",
    tls: null,
    statusPage: null,
    statusPageModel: "",
  });
  const withManual = addRouteToConfig(
    first,
    buildRoute("manual.example.com", { dial: "127.0.0.1:1", https: false }),
  );
  const second = buildReconciledConfig(withManual, {
    routes: [{
      hostname: "new.example.com",
      kind: "proxy",
      upstream: "127.0.0.1:9090",
      root: "",
      browse: false,
      model: "b",
    }],
    listenAddrs: [":443", ":80"],
    autoHttps: "on",
    tls: null,
    statusPage: null,
    statusPageModel: "",
    healthRoutes: false,
  });
  const ids = getRoutesHelper(second).map((r) => r["@id"]).filter(Boolean);
  assertEquals(ids, [routeId("b", "new.example.com")]);
  const hosts = getRoutesHelper(second).flatMap((r) =>
    (r.match as Array<{ host: string[] }>).flatMap((m) => m.host)
  );
  assert(hosts.includes("manual.example.com"));
});

Deno.test("diffRoutes reports drift between desired and actual", () => {
  // Build an actual config with one swamp route + one foreign route.
  let actual = buildReconciledConfig(baseConfig(), {
    routes: [{
      hostname: "a.example.com",
      kind: "proxy",
      upstream: "127.0.0.1:8080",
      root: "",
      browse: false,
      model: "m",
    }],
    listenAddrs: [":443", ":80"],
    autoHttps: "on",
    tls: null,
    statusPage: null,
    statusPageModel: "",
  });
  actual = addRouteToConfig(
    actual,
    buildRoute("manual.example.com", { dial: "127.0.0.1:1", https: false }),
  );

  // Desired has a different route (b), missing the actual a.
  const diff = diffRoutes(
    [{
      hostname: "b.example.com",
      kind: "proxy",
      upstream: "127.0.0.1:9090",
      root: "",
      model: "m",
    }],
    actual,
  );
  assertEquals(diff.onlyDesired, ["b.example.com"]);
  assertEquals(diff.onlyActual, ["a.example.com"]);
  assertEquals(diff.foreignRoutes, ["manual.example.com"]);
  assertEquals(diff.inSync, false);
});

Deno.test("diffRoutes reports in-sync when desired matches actual", () => {
  const actual = buildReconciledConfig(baseConfig(), {
    routes: [{
      hostname: "a.example.com",
      kind: "proxy",
      upstream: "127.0.0.1:8080",
      root: "",
      browse: false,
      model: "m",
    }],
    listenAddrs: [":443", ":80"],
    autoHttps: "on",
    tls: null,
    statusPage: null,
    statusPageModel: "",
  });
  const diff = diffRoutes(
    [{
      hostname: "a.example.com",
      kind: "proxy",
      upstream: "127.0.0.1:8080",
      root: "",
      model: "m",
    }],
    actual,
  );
  assertEquals(diff.onlyDesired, []);
  assertEquals(diff.onlyActual, []);
  assertEquals(diff.inSync, true);
});

Deno.test("liveTlsInfo reads subjects and DNS challenge from a caddy config", () => {
  const empty = liveTlsInfo(baseConfig());
  assertEquals(empty.subjects, []);
  assertEquals(empty.hasDnsChallenge, false);
  assertEquals(empty.dnsProvider, "");

  const withTls = liveTlsInfo(
    mergeTlsConfig(
      baseConfig(),
      renderTlsAutomation({
        email: "a@b.com",
        dnsProvider: "gandi",
        providerConfig: { bearer_token: "GANDI_BEARER_TOKEN" },
        subjects: ["*.example.com", "example.com"],
      }),
    ),
  );
  assertEquals(withTls.subjects, ["*.example.com", "example.com"]);
  assertEquals(withTls.hasDnsChallenge, true);
  assertEquals(withTls.dnsProvider, "gandi");
});

Deno.test("renderNextCommands tells the user the unmerged/merged/actual steps", () => {
  const cmds = renderNextCommands({
    runModel: "scratch",
    models: ["otel-caddy", "caddy-web"],
    adminApiAddr: "localhost:2019",
    listenAddrs: [":443", ":80"],
  });
  assertStringIncludes(cmds, "swamp data get otel-caddy desired");
  assertStringIncludes(cmds, "swamp data get caddy-web desired");
  assertStringIncludes(cmds, "swamp data get scratch plan");
  assertStringIncludes(cmds, "curl -s localhost:2019/config/");
  assertStringIncludes(cmds, "diff -u");
});

Deno.test("routeHostnames extracts match hosts", () => {
  assertEquals(
    routeHostnames(
      buildRoute("x.example.com", { dial: "127.0.0.1:1", https: false }),
    ),
    ["x.example.com"],
  );
});

Deno.test("ensureRoute adds a missing route", () => {
  const config = baseConfig();
  const { config: next, changed } = ensureRoute(
    config,
    "foo.example.com",
    { dial: "127.0.0.1:8080", https: false },
  );
  assertEquals(changed, true);
  assertEquals(findRouteByHost(next, "foo.example.com")?.index, 0);
});

Deno.test("ensureRoute is a no-op when the upstream already matches", () => {
  const config = baseConfig();
  const added = addRouteToConfig(
    config,
    buildRoute("foo.example.com", { dial: "127.0.0.1:8080", https: false }),
  );
  const { config: next, changed } = ensureRoute(
    added,
    "foo.example.com",
    { dial: "127.0.0.1:8080", https: false },
  );
  assertEquals(changed, false);
  assertEquals(next, added);
});

Deno.test("ensureRoute updates the route when the upstream changed", () => {
  const config = baseConfig();
  const added = addRouteToConfig(
    config,
    buildRoute("foo.example.com", { dial: "127.0.0.1:8080", https: false }),
  );
  const { config: next, changed } = ensureRoute(
    added,
    "foo.example.com",
    { dial: "127.0.0.1:9999", https: false },
  );
  assertEquals(changed, true);
  const route = findRouteByHost(next, "foo.example.com")?.route;
  assertEquals(routeUpstream(route ?? {}), "127.0.0.1:9999");
});

function desiredState(overrides: Record<string, unknown> = {}) {
  return {
    modelName: "good",
    target: "host",
    serviceName: "caddy",
    adminApiAddr: "localhost:2019",
    baseDomain: "example.com",
    autoHttps: "off",
    listenAddrs: [":80"],
    plugins: [],
    environmentFile: "",
    caddyBinPath: "/caddy",
    routes: [],
    tls: null,
    statusPage: null,
    dnsRecords: [],
    dnsRemovals: [],
    dnsTtl: "5m",
    dnsSoa: {},
    healthRoutes: true,
    autoRouteTls: true,
    autoRouteDns: true,
    routeIp: "",
    updatedAt: "2026-10-25T00:00:00Z",
    ...overrides,
  } as never;
}

Deno.test("validateDesiredState accepts a valid state and a non-dotted CNAME", () => {
  assertEquals(validateDesiredState(desiredState()), []);
  assertEquals(
    validateDesiredState(desiredState({
      dnsRecords: [{
        name: "blog.example.com",
        type: "CNAME",
        value: ["figy-blog.pages.dev"],
        zone: "example.com",
        ttl: "",
      }],
    })),
    [],
  );
});

Deno.test("validateDesiredState rejects an invalid baseDomain", () => {
  const errors = validateDesiredState(
    desiredState({ baseDomain: "https://bad.example.com" }),
  );
  assert(errors.some((e: string) => e.includes("baseDomain")));
});

Deno.test("validateDesiredState rejects an invalid listen address", () => {
  const errors = validateDesiredState(
    desiredState({ listenAddrs: ["not-a-port"] }),
  );
  assert(errors.some((e: string) => e.includes("listenAddr")));
});

Deno.test("validateDesiredState rejects an invalid routeIp", () => {
  const errors = validateDesiredState(
    desiredState({ routeIp: "999.999.999.999" }),
  );
  assert(errors.some((e: string) => e.includes("routeIp")));
});

Deno.test("validateDesiredState rejects an invalid route hostname", () => {
  const errors = validateDesiredState(
    desiredState({
      routes: [{
        hostname: "https://bad.example.com/x",
        kind: "proxy",
        upstream: "127.0.0.1:8080",
        root: "",
        browse: false,
        rootPath: "",
      }],
    }),
  );
  assert(errors.some((e: string) => e.includes("hostname")));
});

Deno.test("validateDesiredState rejects a malformed proxy upstream", () => {
  const errors = validateDesiredState(
    desiredState({
      routes: [{
        hostname: "bad.example.com",
        kind: "proxy",
        upstream: "not a host",
        root: "",
        browse: false,
        rootPath: "",
      }],
    }),
  );
  assert(errors.some((e: string) => e.includes("upstream")));
});

Deno.test("validateDesiredState rejects a relative file_server root", () => {
  const errors = validateDesiredState(
    desiredState({
      routes: [{
        hostname: "bad.example.com",
        kind: "file_server",
        upstream: "",
        root: "relative/site",
        browse: false,
        rootPath: "",
      }],
    }),
  );
  assert(errors.some((e: string) => e.includes("root")));
});

Deno.test("validateDesiredState rejects an invalid A record value", () => {
  const errors = validateDesiredState(
    desiredState({
      dnsRecords: [{
        name: "bad.example.com",
        type: "A",
        value: ["999.999.999.999"],
        zone: "example.com",
        ttl: "",
      }],
    }),
  );
  assert(errors.some((e: string) => e.includes("A record")));
});

Deno.test("validateDesiredState rejects a CNAME with multiple targets", () => {
  const errors = validateDesiredState(
    desiredState({
      dnsRecords: [{
        name: "bad.example.com",
        type: "CNAME",
        value: ["a.example.com", "b.example.com"],
        zone: "example.com",
        ttl: "",
      }],
    }),
  );
  assert(errors.some((e: string) => e.includes("CNAME")));
});

Deno.test("validateDesiredState rejects a record outside its zone", () => {
  const errors = validateDesiredState(
    desiredState({
      dnsRecords: [{
        name: "outside.example.net",
        type: "A",
        value: ["192.0.2.10"],
        zone: "example.com",
        ttl: "",
      }],
    }),
  );
  assert(errors.some((e: string) => e.includes("outside zone")));
});

Deno.test("validateDesiredState rejects a mismatched admin API address", () => {
  const errors = validateDesiredState(
    desiredState({ adminApiAddr: "localhost:2021" }),
  );
  assertEquals(errors, []);
  const merged = mergeDesired([
    desiredState({ modelName: "good" }),
    desiredState({ modelName: "bad", adminApiAddr: "localhost:2021" }),
  ]);
  assertEquals(merged.rejected.map((r) => r.model), ["bad"]);
  assertEquals(merged.merged.models, ["good"]);
});

Deno.test("mergeDesired ignores a bad model and keeps the good model's route", () => {
  const good = desiredState({
    modelName: "good",
    routes: [{
      hostname: "good.example.com",
      kind: "file_server",
      upstream: "",
      root: "/tmp",
      browse: false,
      rootPath: "",
    }],
  });
  const bad = desiredState({
    modelName: "bad",
    baseDomain: "https://bad.example.com",
    routes: [{
      hostname: "bad.example.com",
      kind: "file_server",
      upstream: "",
      root: "relative",
      browse: false,
      rootPath: "",
    }],
  });
  const merged = mergeDesired([good, bad]);
  assertEquals(merged.rejected.map((r) => r.model), ["bad"]);
  assertEquals(merged.merged.models, ["good"]);
  assertEquals(merged.merged.routes.map((r) => r.hostname), [
    "good.example.com",
  ]);
});

// ---------------------------------------------------------------------------
// Method-level tests (execute functions, with mocked fetch/command)
// ---------------------------------------------------------------------------

import {
  createModelTestContext,
  withMockedCommand,
  withMockedFetch,
} from "jsr:@swamp-club/swamp-testing@^0.3.0";

// deno-lint-ignore no-explicit-any
async function runMethod(name: string, opts: any = {}) {
  const ctx = createModelTestContext({
    globalArgs: checkArgs(opts.globalArgs ?? {}),
    methodName: name,
    storedResources: opts.storedResources ?? {},
  });
  // deno-lint-ignore no-explicit-any
  const result = await (model.methods as any)[name].execute(
    opts.args ?? {},
    // deno-lint-ignore no-explicit-any
    ctx.context as any,
  );
  return { result, ctx };
}

Deno.test("settingsGuidance writes the guidance resource", async () => {
  const { ctx } = await runMethod("settingsGuidance", {
    globalArgs: {
      baseDomain: "example.com",
      letsEncryptEmail: "admin@example.com",
    },
  });
  const written = ctx.getWrittenResources();
  assertEquals(written.length, 1);
  assertEquals(written[0].specName, "guidance");
  assertEquals(written[0].data.baseDomain, "example.com");
  assertStringIncludes(String(written[0].data.guidance), "example.com");
});

Deno.test("syncConfig snapshots global args into the config resource", async () => {
  const { ctx } = await runMethod("syncConfig", {
    globalArgs: {
      baseDomain: "example.com",
      letsEncryptEmail: "admin@example.com",
      vaultName: "caddy-secrets",
    },
  });
  const written = ctx.getWrittenResources();
  assertEquals(written[0].specName, "config");
  assertEquals(written[0].data.baseDomain, "example.com");
  assertEquals(written[0].data.vaultName, "caddy-secrets");
});

Deno.test("getConfig throws when no config has been stored", async () => {
  let threw = false;
  try {
    await runMethod("getConfig");
  } catch (err) {
    threw = true;
    assertStringIncludes(String(err), "No stored config");
  }
  assertEquals(threw, true);
});

Deno.test("getConfig reads back the stored config", async () => {
  const { ctx } = await runMethod("getConfig", {
    storedResources: {
      config: {
        baseDomain: "example.com",
        letsEncryptEmail: "admin@example.com",
        adminApiAddr: "localhost:2019",
        adminApiTokenSet: true,
        vaultName: "caddy-secrets",
      },
    },
  });
  const written = ctx.getWrittenResources();
  assertEquals(written[0].specName, "config");
  assertEquals(written[0].data.baseDomain, "example.com");
  assertEquals(written[0].data.adminApiTokenSet, true);
});

Deno.test("storeConfig throws when no vault name is configured", async () => {
  let threw = false;
  try {
    await runMethod("storeConfig", {
      args: { baseDomain: "example.com" },
    });
  } catch (err) {
    threw = true;
    assertStringIncludes(String(err), "vaultName is required");
  }
  assertEquals(threw, true);
});

Deno.test("storeConfig rejects a too-short admin API token", async () => {
  let threw = false;
  try {
    await runMethod("storeConfig", {
      globalArgs: { vaultName: "caddy-secrets" },
      args: { adminApiToken: "short" },
    });
  } catch (err) {
    threw = true;
    assertStringIncludes(String(err), "at least 8 characters");
  }
  assertEquals(threw, true);
});

Deno.test("storeConfig rejects an empty request", async () => {
  let threw = false;
  try {
    await runMethod("storeConfig", {
      globalArgs: { vaultName: "caddy-secrets" },
    });
  } catch (err) {
    threw = true;
    assertStringIncludes(String(err), "Nothing to store");
  }
  assertEquals(threw, true);
});

Deno.test("ensureDnsProxy adds a route via the admin API", async () => {
  const { result } = await withMockedFetch((req) => {
    if (req.method === "GET") {
      return new Response("not found", { status: 404 });
    }
    return new Response("{}", { status: 200 });
  }, () =>
    runMethod("ensureDnsProxy", {
      args: { hostname: "foo.example.com", upstream: "127.0.0.1:8080" },
    }));
  const written = result.ctx.getWrittenResources();
  const ensure = written.find((w) => w.specName === "ensureProxy")!;
  assertEquals(ensure.data.changed, true);
  assertEquals(ensure.data.upstream, "127.0.0.1:8080");
  // It also records desired state and applies the merged config.
  assert(written.some((w) => w.specName === "desired"));
  assert(written.some((w) => w.specName === "reconcile"));
});

Deno.test("removeProxyService is a no-op when the route is already gone", async () => {
  const { result } = await withMockedCommand([
    { stdout: "inactive", stderr: "", code: 3 },
  ], () =>
    withMockedFetch((req) => {
      if (req.method === "GET") {
        // Empty base config — the route to remove does not exist.
        return Response.json({ apps: { http: { servers: { srv0: {} } } } });
      }
      return new Response("{}", { status: 200 });
    }, () =>
      runMethod("removeProxyService", {
        globalArgs: { baseDomain: "example.com" },
        args: { serviceName: "my-app" },
      })));
  const written = result.result.ctx.getWrittenResources();
  const services = written.find((w) => w.specName === "proxyServices")!;
  // No route was present, so nothing was removed.
  // deno-lint-ignore no-explicit-any
  assertEquals((services.data.services as any[]).length, 0);
});

// ---------------------------------------------------------------------------
// Default plugins
// ---------------------------------------------------------------------------

Deno.test("withDefaultPlugins always adds caddy-host-dns and teapot", () => {
  const merged = withDefaultPlugins(["github.com/caddy-dns/gandi"]);
  assert(merged.includes("github.com/SvenDowideit/caddy-host-dns"));
  assert(merged.includes("github.com/hairyhenderson/caddy-teapot-module"));
  assert(merged.includes("github.com/caddy-dns/gandi"));
  assertEquals(DEFAULT_CADDY_PLUGINS.length, 2);
});

Deno.test("withDefaultPlugins lets a pinned user entry win over the default", () => {
  const merged = withDefaultPlugins([
    "github.com/hairyhenderson/caddy-teapot-module@v0.0.2",
  ]);
  const hits = merged.filter((p) =>
    p.startsWith("github.com/hairyhenderson/caddy-teapot-module")
  );
  assertEquals(hits, ["github.com/hairyhenderson/caddy-teapot-module@v0.0.2"]);
});

Deno.test("withDefaultPlugins does not duplicate a user-provided default", () => {
  const merged = withDefaultPlugins(["github.com/SvenDowideit/caddy-host-dns"]);
  assertEquals(
    merged.filter((p) => p === "github.com/SvenDowideit/caddy-host-dns").length,
    1,
  );
});

// ---------------------------------------------------------------------------
// Health contract: / -> status page, /teapot -> 418, other -> 404
// ---------------------------------------------------------------------------

Deno.test("buildStatusPageRoute matches only the root path", () => {
  const route = buildStatusPageRoute("<html></html>", ["localhost"]);
  assertEquals((route.match as Array<{ path: string[] }>)[0].path, ["/"]);
});

Deno.test("buildHealthRoutes yields teapot then notfound", () => {
  const routes = buildHealthRoutes(["localhost", "app.example.com"], "m");
  assertEquals(routes.length, 2);
  const [teapot, notfound] = routes;
  assertEquals(
    (teapot.match as Array<{ path: string[] }>)[0].path,
    ["/teapot"],
  );
  assertEquals(
    (teapot.handle as Array<{ handler: string }>)[0].handler,
    "teapot",
  );
  // The fallback matches the host with no path constraint and returns 404.
  assertEquals(
    (notfound.handle as Array<{ status_code: number }>)[0].status_code,
    404,
  );
  assertEquals(
    (notfound.match as Array<Record<string, unknown>>)[0].path,
    undefined,
  );
  assert(isHealthRoute(teapot));
  assert(isHealthRoute(notfound));
  assert(isGeneratedRoute(teapot));
});

Deno.test("buildHealthRoutes is empty when there are no hostnames", () => {
  assertEquals(buildHealthRoutes([], "m"), []);
});

Deno.test("buildReconciledConfig orders status page before health routes", () => {
  const config = buildReconciledConfig(baseConfig(), {
    routes: [],
    listenAddrs: [":443", ":80"],
    autoHttps: "on",
    tls: null,
    statusPage: {
      enabled: true,
      title: "Caddy",
      hostnames: [],
      extraLinks: [],
      version: "",
      adminUrl: "",
      baseDomain: "",
      email: "",
      capabilities: [],
      plugins: [],
      links: [],
    },
    statusPageModel: "m",
    healthRoutes: true,
  });
  const handlers = getRoutesHelper(config).map(
    (r) => (r.handle as Array<{ handler: string }>)[0].handler,
  );
  // static_response (status page) must come before teapot and the 404 fallback.
  const status = handlers.indexOf("static_response");
  const teapot = handlers.indexOf("teapot");
  const notfound = handlers.lastIndexOf("static_response");
  assert(status >= 0 && teapot > status && notfound > teapot);
});

Deno.test("isGeneratedRoute excludes status and health routes from the diff", () => {
  const route = buildStatusPageRoute("<html></html>", ["localhost"]);
  route["@id"] = routeId("m", "status");
  assert(isGeneratedRoute(route));
  for (const r of buildHealthRoutes(["localhost"], "m")) {
    assert(isGeneratedRoute(r));
  }
  assert(
    !isGeneratedRoute(buildRoute("h", { dial: "127.0.0.1:1", https: false })),
  );
});

// ---------------------------------------------------------------------------
// Static DNS records (dns_records)
// ---------------------------------------------------------------------------

const exampleTls = {
  email: "a@b.com",
  dnsProvider: "gandi",
  dnsEnvVar: "",
  providerConfig: { bearer_token: "GANDI_TOKEN" },
  subjects: [],
};

Deno.test("writeDnsRecords emits the dns_records app with a provider block", () => {
  const config = baseConfig();
  writeDnsRecords(
    config,
    exampleTls,
    [{
      name: "otel.fi.gy",
      type: "A",
      value: ["10.10.0.5"],
      zone: "fi.gy",
      ttl: "5m",
    }],
    [{ name: "old.fi.gy", type: "A", value: [], zone: "" }],
  );
  // deno-lint-ignore no-explicit-any
  const dr = (config.apps as any).dns_records;
  assertEquals(dr.providers.length, 1);
  assertEquals(dr.providers[0].dns_provider, {
    name: "gandi",
    bearer_token: "{env.GANDI_TOKEN}",
  });
  assertEquals(dr.providers[0].records, [{
    name: "otel.fi.gy",
    type: "A",
    value: ["10.10.0.5"],
    zone: "fi.gy",
    ttl: "5m",
  }]);
  assertEquals(dr.providers[0].remove, [{ name: "old.fi.gy", type: "A" }]);
});

Deno.test("writeDnsRecords emits the SOA negative-cache block when configured", () => {
  const config = baseConfig();
  writeDnsRecords(
    config,
    exampleTls,
    [{
      name: "eieio.fi.gy",
      type: "A",
      value: ["10.10.1.77"],
      zone: "fi.gy",
      ttl: "5m",
    }],
    [],
    "5m",
    { minimum: "300s", min_ttl: "300s" },
  );
  // deno-lint-ignore no-explicit-any
  const dr = (config.apps as any).dns_records;
  // caddy-host-dns reconciles the zone SOA from this block: minimum is the
  // RFC 2308 negative-cache TTL, min_ttl clamps every timer to the provider floor.
  assertEquals(dr.providers[0].soa, { minimum: "300s", min_ttl: "300s" });
});

Deno.test("writeDnsRecords omits the SOA block by default", () => {
  const config = baseConfig();
  writeDnsRecords(config, exampleTls, [], [], "5m");
  // deno-lint-ignore no-explicit-any
  const dr = (config.apps as any).dns_records;
  assertEquals("soa" in dr.providers[0], false);
});

Deno.test("writeDnsRecords emits a default TTL when given one", () => {
  const config = baseConfig();
  writeDnsRecords(
    config,
    exampleTls,
    [{
      name: "a.fi.gy",
      type: "A",
      value: ["10.0.0.1"],
      zone: "fi.gy",
      ttl: "",
    }],
    [],
    "5m",
  );
  // deno-lint-ignore no-explicit-any
  const dr = (config.apps as any).dns_records;
  assertEquals(dr.ttl, "5m");
  // A per-record ttl still takes precedence (the module applies record ttl first).
  assertEquals(dr.providers[0].records[0].ttl, undefined);
});

Deno.test("buildReconciledConfig defaults dnsRecords TTL to 5m", () => {
  const config = buildReconciledConfig(baseConfig(), {
    routes: [],
    listenAddrs: [":443", ":80"],
    autoHttps: "on",
    tls: exampleTls,
    statusPage: null,
    statusPageModel: "",
    dnsRecords: [{
      name: "otel.fi.gy",
      type: "A",
      value: ["10.10.0.5"],
      zone: "fi.gy",
      ttl: "",
    }],
    dnsRemovals: [],
    dnsTtl: "5m",
    healthRoutes: false,
  });
  // deno-lint-ignore no-explicit-any
  assertEquals((config.apps as any).dns_records.ttl, "5m");
});

Deno.test("writeDnsRecords skips (never rejects) when there is no DNS provider", () => {
  const config = baseConfig();
  writeDnsRecords(config, null, [{
    name: "a.fi.gy",
    type: "A",
    value: ["10.0.0.1"],
    zone: "",
    ttl: "",
  }], []);
  // No dns_records app is written, but the call does not throw — the records
  // stay wanted and apply once a provider is configured.
  const apps = config.apps as Record<string, unknown>;
  assertEquals("dns_records" in apps, false);
});

Deno.test("buildReconciledConfig writes dns_records only when records exist", () => {
  const withRecords = buildReconciledConfig(baseConfig(), {
    routes: [],
    listenAddrs: [":443", ":80"],
    autoHttps: "on",
    tls: exampleTls,
    statusPage: null,
    statusPageModel: "",
    dnsRecords: [{
      name: "otel.fi.gy",
      type: "A",
      value: ["10.10.0.5"],
      zone: "",
      ttl: "",
    }],
    dnsRemovals: [],
    healthRoutes: false,
  });
  // deno-lint-ignore no-explicit-any
  assert((withRecords.apps as any).dns_records);

  // A config that previously had dns_records but no longer declares any is
  // cleaned up, so Caddy does not keep reconciling stale records.
  const cleaned = buildReconciledConfig(withRecords, {
    routes: [],
    listenAddrs: [":443", ":80"],
    autoHttps: "on",
    tls: exampleTls,
    statusPage: null,
    statusPageModel: "",
    dnsRecords: [],
    dnsRemovals: [],
    healthRoutes: false,
  });
  // deno-lint-ignore no-explicit-any
  assertEquals((cleaned.apps as any).dns_records, undefined);
});

Deno.test("mergeDesired unions DNS records and errors on value conflicts", () => {
  const base = {
    target: "h",
    serviceName: "caddy",
    adminApiAddr: "localhost:2019",
    baseDomain: "",
    autoHttps: "on",
    listenAddrs: [":443"],
    plugins: [],
    environmentFile: "",
    caddyBinPath: "~/.local/bin/caddy",
    routes: [],
    tls: null,
    statusPage: null,
    dnsRecords: [],
    dnsRemovals: [],
    dnsTtl: "5m",
    healthRoutes: true,
    updatedAt: "",
  };
  const rec = (value: string) => ({
    name: "otel.fi.gy",
    type: "A" as const,
    value: [value],
    zone: "",
    ttl: "",
  });
  // Identical records from two models dedupe.
  const same = mergeDesired([
    { ...base, modelName: "a", dnsRecords: [rec("10.0.0.1")] },
    { ...base, modelName: "b", dnsRecords: [rec("10.0.0.1")] },
  ]);
  assertEquals(same.errors, []);
  assertEquals(same.merged.dnsRecords.length, 1);

  // Different values for the same (name, type) is a conflict naming both models.
  const diff = mergeDesired([
    { ...base, modelName: "a", dnsRecords: [rec("10.0.0.1")] },
    { ...base, modelName: "b", dnsRecords: [rec("10.0.0.2")] },
  ]);
  assertEquals(diff.errors.length, 1);
  assertStringIncludes(diff.errors[0], "a");
  assertStringIncludes(diff.errors[0], "b");
});

Deno.test("deriveRouteDnsTls adds subjects and records for in-scope routes", () => {
  const r = deriveRouteDnsTls({
    baseDomains: ["example.com"],
    tls: {
      email: "a@example.com",
      dnsProvider: "gandi",
      dnsEnvVar: "",
      providerConfig: { bearer_token: "GANDI_TOKEN" },
      subjects: ["example.com"],
      issuer: "",
    },
    dnsRecords: [{
      name: "example.com",
      type: "A",
      value: ["192.0.2.10"],
      zone: "example.com",
      ttl: "",
    }],
    dnsRemovals: [],
    autoRouteTls: true,
    autoRouteDns: true,
    routeIp: "",
    routes: [
      {
        hostname: "app.example.com",
        kind: "proxy",
        upstream: "127.0.0.1:1",
        root: "",
        browse: false,
      },
      {
        hostname: "example.com",
        kind: "proxy",
        upstream: "127.0.0.1:2",
        root: "",
        browse: false,
      },
      {
        hostname: "elsewhere.net",
        kind: "proxy",
        upstream: "127.0.0.1:3",
        root: "",
        browse: false,
      },
    ],
  });
  // In-scope route hostnames get a TLS subject; example.com already has one.
  assertEquals(r.tls?.subjects, ["app.example.com", "example.com"]);
  assertEquals(r.derivedSubjects, ["app.example.com"]);
  // A record inferred from the existing A record's IP, only for the new host.
  const names = r.dnsRecords.map((x) => x.name);
  assert(names.includes("app.example.com"));
  assert(!names.includes("elsewhere.net"));
  const app = r.dnsRecords.find((x) => x.name === "app.example.com")!;
  assertEquals(app.value, ["192.0.2.10"]);
  assertEquals(app.zone, "example.com");
});

Deno.test("deriveRouteDnsTls honours routeIp and never conflicts with a removal", () => {
  const withIp = deriveRouteDnsTls({
    baseDomains: ["example.com"],
    tls: {
      email: "",
      dnsProvider: "gandi",
      dnsEnvVar: "",
      providerConfig: { bearer_token: "T" },
      subjects: [],
      issuer: "",
    },
    dnsRecords: [],
    dnsRemovals: [{ name: "skip.example.com", type: "A", value: [], zone: "" }],
    autoRouteTls: false,
    autoRouteDns: true,
    routeIp: "198.51.100.5, 198.51.100.6",
    routes: [
      {
        hostname: "new.example.com",
        kind: "proxy",
        upstream: "127.0.0.1:1",
        root: "",
        browse: false,
      },
      {
        hostname: "skip.example.com",
        kind: "proxy",
        upstream: "127.0.0.1:2",
        root: "",
        browse: false,
      },
    ],
  });
  const n = withIp.dnsRecords.find((x) => x.name === "new.example.com")!;
  assertEquals(n.value, ["198.51.100.5", "198.51.100.6"]);
  assert(!withIp.dnsRecords.some((x) => x.name === "skip.example.com"));
});

Deno.test("deriveRouteDnsTls leaves a wildcard-covered hostname alone", () => {
  const r = deriveRouteDnsTls({
    baseDomains: ["example.com"],
    tls: {
      email: "",
      dnsProvider: "",
      dnsEnvVar: "",
      providerConfig: {},
      subjects: ["*.example.com"],
      issuer: "",
    },
    dnsRecords: [],
    dnsRemovals: [],
    autoRouteTls: true,
    autoRouteDns: true,
    routeIp: "192.0.2.1",
    routes: [
      {
        hostname: "covered.example.com",
        kind: "proxy",
        upstream: "127.0.0.1:1",
        root: "",
        browse: false,
      },
    ],
  });
  // The wildcard already covers it, so no explicit subject is added.
  assertEquals(r.tls?.subjects, ["*.example.com"]);
  assertEquals(r.derivedSubjects, []);
});

Deno.test("deriveRouteDnsTls adds no records without a DNS provider", () => {
  const r = deriveRouteDnsTls({
    baseDomains: ["example.com"],
    tls: null,
    dnsRecords: [],
    dnsRemovals: [],
    autoRouteTls: true,
    autoRouteDns: true,
    routeIp: "192.0.2.1",
    routes: [
      {
        hostname: "app.example.com",
        kind: "proxy",
        upstream: "127.0.0.1:1",
        root: "",
        browse: false,
      },
    ],
  });
  assertEquals(r.dnsRecords.length, 0);
  // TLS still derives (no provider needed for HTTP-01).
  assertEquals(r.tls?.subjects, ["app.example.com"]);
});

Deno.test("mergeDesired errors when a record is both declared and removed", () => {
  const base = {
    target: "h",
    serviceName: "caddy",
    adminApiAddr: "localhost:2019",
    baseDomain: "",
    autoHttps: "on",
    listenAddrs: [":443"],
    plugins: [],
    environmentFile: "",
    caddyBinPath: "~/.local/bin/caddy",
    routes: [],
    tls: null,
    statusPage: null,
    dnsRecords: [{
      name: "otel.fi.gy",
      type: "A" as const,
      value: ["10.0.0.1"],
      zone: "",
      ttl: "",
    }],
    dnsRemovals: [],
    dnsTtl: "5m",
    healthRoutes: true,
    updatedAt: "",
  };
  const { errors } = mergeDesired([
    { ...base, modelName: "a" },
    {
      ...base,
      modelName: "b",
      dnsRecords: [],
      dnsRemovals: [{
        name: "otel.fi.gy",
        type: "A" as const,
        value: [],
        zone: "",
      }],
    },
  ]);
  assertEquals(errors.length, 1);
  assertStringIncludes(errors[0], "otel.fi.gy");
});

// ---------------------------------------------------------------------------
// Stale-binary detection (installCaddy must rebuild when modules are missing)
// ---------------------------------------------------------------------------

Deno.test("missingPlugins reports wanted packages not compiled in", () => {
  const compiled = [
    "github.com/caddyserver/caddy/v2",
    "github.com/caddy-dns/gandi",
  ];
  assertEquals(missingPlugins(["github.com/caddy-dns/gandi"], compiled), []);
  // The two built-in defaults are absent from this binary.
  assertEquals(
    missingPlugins([
      "github.com/SvenDowideit/caddy-host-dns",
      "github.com/hairyhenderson/caddy-teapot-module",
      "github.com/caddy-dns/gandi",
    ], compiled),
    [
      "github.com/SvenDowideit/caddy-host-dns",
      "github.com/hairyhenderson/caddy-teapot-module",
    ],
  );
});

Deno.test("missingPlugins matches a pinned entry on its bare package path", () => {
  const compiled = ["github.com/caddy-dns/gandi"];
  assertEquals(
    missingPlugins(["github.com/caddy-dns/gandi@v0.2.4"], compiled),
    [],
  );
});

Deno.test("missingPlugins treats a subpackage as present", () => {
  // caddy-host-dns registers from its dnsrec subpackage; a prefix match counts.
  assertEquals(
    missingPlugins(
      ["github.com/SvenDowideit/caddy-host-dns"],
      ["github.com/SvenDowideit/caddy-host-dns/dnsrec"],
    ),
    [],
  );
});

Deno.test("requiredCaddyModules lists handler modules used by a config", () => {
  const config: Record<string, unknown> = {
    apps: {
      http: {
        servers: {
          srv0: {
            routes: [
              {
                match: [{ host: ["localhost"], path: ["/teapot"] }],
                handle: [{ handler: "teapot" }],
              },
              {
                match: [{ host: ["localhost"] }],
                handle: [{ handler: "static_response", status_code: 404 }],
              },
            ],
          },
        },
      },
    },
  };
  assertEquals(requiredCaddyModules(config), [
    "http.handlers.static_response",
    "http.handlers.teapot",
  ]);
});

Deno.test("requiredCaddyModules includes the dns_records app", () => {
  const config = baseConfig();
  (config.apps as Record<string, unknown>).dns_records = { providers: [] };
  assert(
    requiredCaddyModules(config).includes("dns_records"),
  );
});

Deno.test("discoverCaddyModels finds real definitions and ignores scratch/non-caddy", async () => {
  const root = await Deno.makeTempDir();
  const mk = async (rel: string, body: string) => {
    const p = `${root}/${rel}`;
    await Deno.mkdir(p.slice(0, p.lastIndexOf("/")), { recursive: true });
    await Deno.writeTextFile(p, body);
  };
  // A real caddy model definition (has id + name + type).
  await mk(
    "models/@me/caddy/homelab.yaml",
    `type: "@svendowideit/caddy"\ntypeVersion: "2026.01.01.1"\nid: 11111111-1111-1111-1111-111111111111\nname: homelab\nglobalArguments:\n  baseDomain: example.com\n  serviceName: caddy\n`,
  );
  // The scratch instance swamp auto-creates — under .swamp/, must be ignored.
  await mk(
    ".swamp/auto-definitions/@svendowideit/caddy/scan.yaml",
    `type: "@svendowideit/caddy"\nid: 22222222-2222-2222-2222-222222222222\nname: caddy-upgrade-scan\nglobalArguments: {}\n`,
  );
  // A different model type that mentions the string in a comment.
  await mk(
    "models/@me/other/thing.yaml",
    `type: "@me/other"\nid: 33333333-3333-3333-3333-333333333333\nname: thing\n# not @svendowideit/caddy\n`,
  );
  const found = await discoverCaddyModels(root);
  assertEquals(found.map((f) => f.name), ["homelab"]);
  assertEquals(found[0].baseDomain, "example.com");
  assertEquals(found[0].serviceName, "caddy");
});

Deno.test("stalenessOf classifies typeVersions", () => {
  assertEquals(stalenessOf("2026.10.10.2", "2026.10.10.2"), "current");
  assertEquals(stalenessOf("2025.01.01.1", "2026.10.10.2"), "upgradable");
  assertEquals(stalenessOf("", "2026.10.10.2"), "unknown");
});

Deno.test("dnsProviderFromPlugins extracts the provider name", () => {
  assertEquals(
    dnsProviderFromPlugins(["github.com/caddy-dns/gandi"]),
    "gandi",
  );
  assertEquals(
    dnsProviderFromPlugins(["github.com/caddy-dns/cloudflare@v1.2.3"]),
    "cloudflare",
  );
  assertEquals(dnsProviderFromPlugins(["github.com/other/thing"]), "");
  assertEquals(dnsProviderFromPlugins([]), "");
});

Deno.test("dnsProviderFromEnvKeys infers the provider from env var names", () => {
  assertEquals(dnsProviderFromEnvKeys(["GANDI_BEARER_TOKEN"]), "gandi");
  assertEquals(
    dnsProviderFromEnvKeys(["PATH", "CLOUDFLARE_API_TOKEN", "X"]),
    "cloudflare",
  );
  assertEquals(dnsProviderFromEnvKeys(["NAMECHEAP_API_KEY"]), "namecheap");
  assertEquals(dnsProviderFromEnvKeys(["CADDY_DNS_API_TOKEN"]), "");
  assertEquals(dnsProviderFromEnvKeys([]), "");
});

Deno.test("isDnsCredentialFailure recognises the Gandi/LiveDNS credential error", () => {
  assertEquals(
    isDnsCredentialFailure(
      'Failed to apply Caddy config (500): {"error":"...dns_records app module... LiveDNS returned a 0 (You must provide an access token or an API Key...)"}',
    ),
    true,
  );
  assertEquals(
    isDnsCredentialFailure(
      "Failed to apply Caddy config (500): unknown module",
    ),
    false,
  );
});

Deno.test("buildReconciledConfig gives a DNS-record hostname a default route when it has none", () => {
  const config = buildReconciledConfig(baseConfig(), {
    routes: [],
    listenAddrs: [":443", ":80"],
    autoHttps: "on",
    tls: exampleTls,
    statusPage: {
      enabled: true,
      title: "Caddy",
      hostnames: [],
      extraLinks: [],
      version: "",
      adminUrl: "",
      baseDomain: "fi.gy",
      email: "a@b.c",
      capabilities: [],
      plugins: [],
      links: [],
    },
    statusPageModel: "m",
    healthRoutes: true,
    dnsRecords: [{
      name: "xeon.fi.gy",
      type: "A",
      value: ["10.0.0.1"],
      zone: "fi.gy",
      ttl: "",
    }],
    dnsRemovals: [],
    dnsTtl: "5m",
  });
  const apps = (config.apps ?? {}) as Record<string, unknown>;
  const servers = ((apps.http ?? {}) as Record<string, unknown>).servers as
    | Record<string, unknown>
    | undefined ?? {};
  const hosts = new Set<string>();
  for (const s of Object.values(servers)) {
    const routes = ((s as Record<string, unknown>).routes ?? []) as Array<
      Record<string, unknown>
    >;
    for (const r of routes) {
      for (const m of (r.match ?? []) as Array<Record<string, unknown>>) {
        for (const h of (m.host ?? []) as string[]) hosts.add(h);
      }
    }
  }
  // The DNS-record hostname gets a default route; the base domain apex does not
  // (it is only served when a model names it explicitly).
  assert(hosts.has("xeon.fi.gy"));
  assertEquals(hosts.has("fi.gy"), false);
});

Deno.test("desiredServingSettings leaves the unprivileged preset once 80/443 can be bound", () => {
  // Public-HTTPS intent (domain + email) and the binary can bind 80/443: the
  // high-port / HTTPS-off preset is no longer needed, so it is corrected.
  const want = desiredServingSettings({
    baseDomain: "fi.gy",
    acmeEmail: "a@b.c",
    canBindPrivilegedPorts: true,
    autoHttps: "off",
    listenAddrs: [":8888", ":8443"],
  });
  assertEquals(want, { autoHttps: "on", listenAddrs: [":443", ":80"] });
});

Deno.test("desiredServingSettings is a no-op when already correct", () => {
  assertEquals(
    desiredServingSettings({
      baseDomain: "fi.gy",
      acmeEmail: "a@b.c",
      canBindPrivilegedPorts: true,
      autoHttps: "on",
      listenAddrs: [":443", ":80"],
    }),
    null,
  );
});

Deno.test("desiredServingSettings keeps the preset when 80/443 cannot be bound", () => {
  assertEquals(
    desiredServingSettings({
      baseDomain: "fi.gy",
      acmeEmail: "a@b.c",
      canBindPrivilegedPorts: false,
      autoHttps: "off",
      listenAddrs: [":8888", ":8443"],
    }),
    null,
  );
});

Deno.test("desiredServingSettings does not touch a model with no public-HTTPS intent", () => {
  assertEquals(
    desiredServingSettings({
      baseDomain: "",
      acmeEmail: "",
      canBindPrivilegedPorts: true,
      autoHttps: "off",
      listenAddrs: [":8888"],
    }),
    null,
  );
});

Deno.test("renderStatusPage links plugins, shows the extension version and status hostnames", () => {
  const html = renderStatusPage({
    title: "Caddy",
    version: "v2.11.7",
    adminUrl: "http://localhost:2019/config/",
    baseDomain: "example.com",
    email: "a@b.c",
    capabilities: [],
    links: [],
    modules: [],
    plugins: [{
      packagePath: "github.com/caddy-dns/gandi",
      version: "v1.1.0",
      modules: ["dns.providers.gandi"],
    }],
    extensionVersion: "2026.10.10.2",
    statusHostnames: ["localhost", "example.com"],
    scheme: "https",
  });
  // The extension version that generated the page.
  assertStringIncludes(html, "@svendowideit/caddy");
  assertStringIncludes(html, "2026.10.10.2");
  // Each compiled-in plugin links to its repo (README).
  assertStringIncludes(html, 'href="https://github.com/caddy-dns/gandi"');
  // The status page's own hostnames are listed, and the ACME email is shown.
  assertStringIncludes(html, "https://example.com/");
  assertStringIncludes(html, "a@b.c");
});

Deno.test("withoutBaseDomainApex drops the apex but keeps wildcards and subdomains", () => {
  assertEquals(
    withoutBaseDomainApex(
      ["*.fi.gy", "fi.gy", "xeon.fi.gy", "other.example"],
      "fi.gy",
    ),
    ["*.fi.gy", "xeon.fi.gy", "other.example"],
  );
  // No base domain: unchanged.
  assertEquals(withoutBaseDomainApex(["fi.gy"], ""), ["fi.gy"]);
  // Only an exact apex match is removed.
  assertEquals(withoutBaseDomainApex(["fi.gy"], "example.com"), ["fi.gy"]);
});

Deno.test("isUpToDate requires every proven condition", () => {
  const base = {
    typeVersionCurrent: true,
    configInSync: true,
    serviceActive: true,
    canBindPrivilegedPorts: true,
    missingModules: 0,
    servingSettingsOk: true,
  };
  assertEquals(isUpToDate(base), true);
  // Any single unmet condition means not done.
  assertEquals(isUpToDate({ ...base, typeVersionCurrent: false }), false);
  assertEquals(isUpToDate({ ...base, configInSync: false }), false);
  assertEquals(isUpToDate({ ...base, serviceActive: false }), false);
  assertEquals(isUpToDate({ ...base, canBindPrivilegedPorts: false }), false);
  assertEquals(isUpToDate({ ...base, missingModules: 1 }), false);
  assertEquals(isUpToDate({ ...base, servingSettingsOk: false }), false);
});

// ---------------------------------------------------------------------------
// Extension version from manifest.yaml (not the model schema version)
// ---------------------------------------------------------------------------

/** A `ctx.extensionFile` look-alike: join, and throw when the path is absent. */
function extResolver(root: string) {
  return (relPath: string): string => {
    const path = `${root.replace(/\/+$/, "")}/${relPath}`;
    try {
      Deno.statSync(path);
    } catch {
      throw new Error(`Extension file not found: ${relPath}`);
    }
    return path;
  };
}

const MANIFEST_TEXT =
  `manifestVersion: 1\nname: "@x/y"\nversion: "2099.01.01.9"\n`;

Deno.test("parseManifestVersion reads the manifest version line", () => {
  assertEquals(parseManifestVersion(MANIFEST_TEXT), "2099.01.01.9");
  assertEquals(parseManifestVersion("name: x\n"), "");
});

Deno.test("findManifestPath resolves the source layout", () => {
  const ext = Deno.makeTempDirSync();
  Deno.writeTextFileSync(`${ext}/manifest.yaml`, MANIFEST_TEXT);
  Deno.writeTextFileSync(`${ext}/README.md`, "readme");
  assertEquals(findManifestPath(extResolver(ext)), `${ext}/manifest.yaml`);
});

Deno.test("findManifestPath resolves the pulled layout (manifest above files/)", () => {
  const ext = Deno.makeTempDirSync();
  Deno.mkdirSync(`${ext}/files`, { recursive: true });
  Deno.writeTextFileSync(`${ext}/manifest.yaml`, MANIFEST_TEXT);
  Deno.writeTextFileSync(`${ext}/files/README.md`, "readme");
  assertEquals(
    findManifestPath(extResolver(`${ext}/files`)),
    `${ext}/manifest.yaml`,
  );
});

Deno.test("findManifestPath returns empty when no manifest is reachable", () => {
  const ext = Deno.makeTempDirSync();
  assertEquals(findManifestPath(extResolver(ext)), "");
});

Deno.test("extensionVersionOf reads the version from the bundled manifest", () => {
  const ext = Deno.makeTempDirSync();
  Deno.writeTextFileSync(`${ext}/manifest.yaml`, MANIFEST_TEXT);
  assertEquals(extensionVersionOf(extResolver(ext)), "2099.01.01.9");
  assertEquals(extensionVersionOf(undefined), "");
});

Deno.test("buildReconciledConfig puts the manifest extension version on the status page", () => {
  const config = buildReconciledConfig(baseConfig(), {
    routes: [],
    listenAddrs: [":443", ":80"],
    autoHttps: "off",
    tls: null,
    statusPage: {
      enabled: true,
      title: "Caddy",
      hostnames: ["localhost"],
      extraLinks: [],
      version: "2.8.4",
      adminUrl: "http://localhost:2019",
      baseDomain: "",
      email: "",
      capabilities: [],
      plugins: [],
      links: [],
    },
    statusPageModel: "a",
    healthRoutes: false,
  }, "2099.01.01.9");
  const json = JSON.stringify(config);
  assert(json.includes("2099.01.01.9"));
  // The model's own schema version must not leak onto the status page.
  assert(!json.includes(model.version));
});

// ---------------------------------------------------------------------------
// Never reject: degrade to bindable ports so the config always loads
// ---------------------------------------------------------------------------

Deno.test("providerConfigFromEnvKeys maps a provider's field to the declared env var", () => {
  assertEquals(providerConfigFromEnvKeys("gandi", ["GANDI_BEARER_TOKEN"]), {
    bearer_token: "GANDI_BEARER_TOKEN",
  });
});

Deno.test("providerConfigFromEnvKeys maps only the field(s) actually declared", () => {
  assertEquals(
    providerConfigFromEnvKeys("namecheap", ["NAMECHEAP_API_KEY"]),
    { api_key: "NAMECHEAP_API_KEY" },
  );
});

Deno.test("providerConfigFromEnvKeys is empty for an unknown provider or no match", () => {
  assertEquals(providerConfigFromEnvKeys("nope", ["X"]), {});
  assertEquals(providerConfigFromEnvKeys("gandi", ["UNRELATED"]), {});
});

Deno.test("liveServeSummary measures https only when :443 is actually bound", () => {
  const https = liveServeSummary(baseConfig([":443", ":80"], "on"));
  assertEquals(https.reachable, true);
  assertEquals(https.httpsReady, true);
  assertEquals(https.scheme, "https");

  const degraded = liveServeSummary(baseConfig([":8443", ":8080"], "off"));
  assertEquals(degraded.reachable, true);
  assertEquals(degraded.httpsReady, false);
  assertEquals(degraded.scheme, "http");

  // Unmeasured when the admin API could not be read.
  assertEquals(liveServeSummary(null).reachable, false);
});

Deno.test("localhostUrl uses the measured scheme and listen addresses", () => {
  assertEquals(localhostUrl("https", [":443", ":80"]), "https://localhost/");
  assertEquals(localhostUrl("http", [":80"]), "http://localhost/");
  assertEquals(
    localhostUrl("http", [":8443", ":8080"]),
    "http://localhost:8443/",
  );
});

Deno.test("processStateText separates the running process from the binary", () => {
  const present = processStateText({
    mainPid: "1234",
    exe: "/home/alice/.local/bin/caddy",
    capEff: "0000000000000400",
    netBind: true,
    unit: { NoNewPrivileges: "no", AmbientCapabilities: "" },
    startTime: "now",
  }, "/home/alice/.local/bin/caddy");
  assertStringIncludes(present, "CAP_NET_BIND_SERVICE present");
  assertStringIncludes(present, "NoNewPrivileges=no");
  const absent = processStateText({
    mainPid: "1234",
    exe: "/tmp/caddy-nocap",
    capEff: "0000000000000000",
    netBind: false,
    unit: {},
    startTime: "now",
  }, "/home/alice/.local/bin/caddy");
  assertStringIncludes(absent, "CAP_NET_BIND_SERVICE absent");
  assertStringIncludes(absent, "does not match the configured binary");
  const unknown = processStateText({
    mainPid: "1234",
    exe: "",
    capEff: "",
    netBind: null,
    unit: {},
    startTime: "now",
  }, "/home/alice/.local/bin/caddy");
  assertStringIncludes(unknown, "unreadable");
});

Deno.test("parseCapabilityRootId reads the t440s user-namespace rootid", () => {
  // This is the actual xattr from t440s: v3, CAP_NET_BIND_SERVICE in the
  // permitted+effective sets, and rootid 1000. getcap prints the capability,
  // but the host kernel ignores it, so Caddy gets CapEff 0 and cannot bind
  // :443. The workflow must not call this "already satisfied".
  assertEquals(
    parseCapabilityRootId(
      "0100000300040000000000000000000000000000e8030000",
    ),
    1000,
  );
  // v3 written by host root: rootid 0, usable.
  assertEquals(
    parseCapabilityRootId(
      "010000030004000000000000000000000000000000000000",
    ),
    0,
  );
  // v2 has no rootid field; it is host-usable.
  assertEquals(
    parseCapabilityRootId("0100000200040000000000000000000000000000"),
    0,
  );
  assertEquals(parseCapabilityRootId(""), null);
  assertEquals(parseCapabilityRootId("deadbeef"), null);
});

Deno.test("capabilitiesSatisfied treats getcap =ep as satisfying =+ep", () => {
  // getcap renders cap_net_bind_service=+ep as cap_net_bind_service=ep.
  // Comparing the raw requested string said "not applied", printed a grant
  // command and skipped the grant later. This is the regression test.
  assertEquals(
    capabilitiesSatisfied(
      ["cap_net_bind_service=ep"],
      ["cap_net_bind_service=+ep"],
    ),
    true,
  );
});

Deno.test("canBindPrivilegedPortsNow is true with the capability or as root", () => {
  assertEquals(canBindPrivilegedPortsNow(["cap_net_bind_service=+ep"]), true);
  // A root process can bind 80/443 with no capability; a non-root process cannot.
  let root = false;
  try {
    root = Deno.uid() === 0;
  } catch {
    root = false;
  }
  assertEquals(canBindPrivilegedPortsNow([]), root);
});

Deno.test("normaliseDnsName lower-cases and drops the trailing dot", () => {
  assertEquals(normaliseDnsName(" NAS.Example.COM. "), "nas.example.com");
  assertEquals(normaliseDnsName("a.b"), "a.b");
});

Deno.test("subjectCovers matches a name and its wildcard subtree only", () => {
  assertEquals(subjectCovers("app.example.com", "app.example.com"), true);
  assertEquals(subjectCovers("*.example.com", "app.example.com"), true);
  assertEquals(subjectCovers("*.example.com", "a.b.example.com"), true);
  // The apex is not inside its own wildcard, and another zone never matches.
  assertEquals(subjectCovers("*.example.com", "example.com"), false);
  assertEquals(subjectCovers("*.example.com", "example.com.evil.net"), false);
  assertEquals(subjectCovers("other.example.com", "app.example.com"), false);
});

Deno.test("addTlsSubject adds a name once and lets a wildcard cover it", () => {
  const first = addTlsSubject([], "mk2s.example.com");
  assertEquals(first, { subjects: ["mk2s.example.com"], added: true });
  // Idempotent: the same name is never added twice.
  const second = addTlsSubject(first.subjects, "mk2s.example.com");
  assertEquals(second.added, false);
  assertEquals(second.subjects, ["mk2s.example.com"]);
  // A wildcard subject already covers the name, so nothing is added.
  assertEquals(addTlsSubject(["*.example.com"], "nas.example.com"), {
    subjects: ["*.example.com"],
    added: false,
  });
  // The list stays sorted so a reconcile is stable.
  assertEquals(addTlsSubject(["z.example.com"], "a.example.com").subjects, [
    "a.example.com",
    "z.example.com",
  ]);
});

Deno.test(
  "upsertDnsRecord replaces the (name,type) RRset and clears a matching removal",
  () => {
    const app: DnsRecord = {
      name: "app.example.com",
      type: "A",
      value: ["192.0.2.1"],
      zone: "example.com",
      ttl: "",
    };
    const removals: DnsRemoval[] = [
      { name: "NAS.example.com.", type: "A", value: [], zone: "example.com" },
      { name: "old.example.com", type: "A", value: [], zone: "example.com" },
    ];
    const record: DnsRecord = {
      name: "nas.example.com",
      type: "A",
      value: ["192.0.2.53"],
      zone: "example.com",
      ttl: "5m",
    };
    const out = upsertDnsRecord([app], removals, record);
    assertEquals(out.added, true);
    // Keyed case-insensitively on (name, type), and sorted by name.
    assertEquals(out.records, [app, record]);
    // The removal for the same RRset is dropped (declared + removed is a
    // reconcile conflict); the unrelated removal is kept.
    assertEquals(out.removals, [removals[1]]);
    // Idempotent: re-declaring the same record changes nothing.
    const again = upsertDnsRecord(out.records, out.removals, record);
    assertEquals(again.added, false);
    assertEquals(again.records, out.records);
  },
);

Deno.test("addDnsRecord is a one-call DNS-only host method", () => {
  assertStringIncludes(
    model.methods.addDnsRecord.description,
    "DNS-only host",
  );
  // hostname is the only required input; ip/type/zone/tls have defaults.
  const parsed = model.methods.addDnsRecord.arguments.safeParse({
    hostname: "mk2s.example.com",
    ip: "192.0.2.53",
  });
  assertEquals(parsed.success, true);
  assertEquals(
    model.methods.addDnsRecord.arguments.safeParse({}).success,
    false,
  );
  // It declares its own output, so a caller can read what was published.
  assertStringIncludes(model.resources.dnsHost.description, "DNS-only");
  // And it is covered by the existing pre-flight config validation.
  assert(model.checks["valid-config"].appliesTo.includes("addDnsRecord"));
});
