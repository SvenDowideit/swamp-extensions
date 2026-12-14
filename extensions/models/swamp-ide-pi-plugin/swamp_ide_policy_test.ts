/** Tests for the swamp-ide capability policy. */
import { assert, assertEquals } from "jsr:@std/assert@1";
import type { Lease } from "./pi/swamp-ide-policy.ts";
import {
  activitySummary,
  activityTarget,
  activityVia,
  authorizationFromLease,
  blockedAuthorization,
  classifyCall,
  commandAlternatives,
  describeAttempt,
  formatActivityLine,
  formatActivitySummary,
  formatAuthorization,
  guardPlan,
  isBroadScope,
  isProtectedPath,
  isShellWrapper,
  leasableScope,
  LEASE_SIZE_LIMIT,
  leaseAllows,
  leaseScopes,
  lockDetailFromError,
  matchingFeature,
  misplacedInputKeys,
  missingReasonProblem,
  nativeToolRefusal,
  NO_HERDR_SPACE,
  normalizeLease,
  notRequiredAuthorization,
  pruneLease,
  scopeCovers,
  scopeIsSpecific,
  scopePlace,
  sessionInstanceName,
  vimEditInputs,
  vimWriteInputProblem,
  writeInputProblem,
  writeReceipt,
} from "./pi/swamp-ide-policy.ts";

const home = "/home/sven";
const cwd = "/home/sven/src/swamp-project";
const WHO = "sven@x1yoga:sp1";

Deno.test("a scope the panel could not render is refused, not stored", () => {
  // The invariant is enforced when writing, so an invisible grant can never
  // exist in the first place.
  assertEquals(leasableScope(""), false);
  assertEquals(leasableScope("   "), false);
  assertEquals(leasableScope("file:a@b:c:/tmp/x\u0000"), false);
  assertEquals(normalizeLease({ scopes: [""] }), null);
  assertEquals(normalizeLease({ features: { f: { scopes: ["  "] } } }), null);
  assertEquals(normalizeLease({ scopes: [`file:${WHO}:/tmp/x`] })?.scopes, [
    `file:${WHO}:/tmp/x`,
  ]);
});

Deno.test("normalizeLease makes every scope reachable from scopes[]", () => {
  // A scope hiding only in scopeExpiry or purposes is live but unrenderable.
  const lease = {
    session: "s1",
    expiresAt: "2099-01-01T00:00:00.000Z",
    features: { approval: { scopes: [`file:${WHO}:/a`], expiresAt: "2099" } },
    scopes: [],
    scopeExpiry: { [`exec:${WHO}:true`]: "2099-01-01T00:00:00.000Z" },
    purposes: { [`vim:${WHO}`]: { purpose: "edit" } },
  };
  const normalized = normalizeLease(lease);
  assert(normalized);
  assertEquals(leaseScopes(normalized).sort(), [
    `exec:${WHO}:true`,
    `file:${WHO}:/a`,
    `vim:${WHO}`,
  ]);
  assertEquals(
    normalized.scopes?.slice().sort(),
    leaseScopes(normalized).sort(),
  );
  // Every expiry key belongs to a scope the panel renders.
  for (const scope of Object.keys(normalized.scopeExpiry ?? {})) {
    assert(normalized.scopes?.includes(scope));
  }
  for (const scope of Object.keys(normalized.purposes ?? {})) {
    assert(normalized.scopes?.includes(scope));
  }
});

Deno.test("normalizeLease surfaces an expiry-only scope, never drops it", () => {
  const normalized = normalizeLease({
    scopes: [`file:${WHO}:/a`],
    scopeExpiry: {
      [`file:${WHO}:/a`]: "2099-01-01T00:00:00.000Z",
      [`file:${WHO}:/b`]: "2099-01-01T00:00:00.000Z",
    },
  });
  assert(normalized);
  // leaseAllows reads scopeExpiry, so a scope recorded only there is a live
  // grant: it must become visible rather than be pruned away unseen.
  assertEquals(normalized.scopes, [`file:${WHO}:/a`, `file:${WHO}:/b`]);
  // Once its expiry entry is removed (as a revoke does), it stays gone.
  const revoked = normalizeLease({
    scopes: [`file:${WHO}:/a`],
    scopeExpiry: { [`file:${WHO}:/a`]: "2099-01-01T00:00:00.000Z" },
  });
  assertEquals(revoked?.scopes, [`file:${WHO}:/a`]);
  assertEquals(Object.keys(revoked?.scopeExpiry ?? {}), [`file:${WHO}:/a`]);
});

Deno.test("an auto grant says so instead of claiming a dialog click", () => {
  const scope = `file:${WHO}:/tmp/x`;
  const lease = {
    scopes: [scope],
    features: {
      auto1: {
        scopes: [scope],
        expiresAt: "2099-01-01T00:00:00.000Z",
        auto: true,
      },
    },
  };
  const autoText = formatAuthorization(
    authorizationFromLease(lease, scope, "auto"),
  );
  assert(autoText.includes("allowed by auto mode (no dialog)"));
  assert(!autoText.includes("you approved the Herdr dialog"));
  // A human grant keeps its own wording.
  const manual = formatAuthorization(
    authorizationFromLease(
      { ...lease, features: { manual: { scopes: [scope], auto: false } } },
      scope,
      "dialog",
      "approve",
    ),
  );
  assert(manual.includes("you approved the Herdr dialog"));
});

Deno.test("protected paths cover the addin, guard, Herdr UI and state", () => {
  assert(isProtectedPath("/home/sven/.pi/agent/extensions/swamp-ide.ts", home));
  assert(
    isProtectedPath(
      "/home/sven/.config/herdr-app/mods/swamp-ide/main.js",
      home,
    ),
  );
  assert(
    isProtectedPath(
      "/home/sven/.config/herdr-app/layouts/swamp-ide.json",
      home,
    ),
  );
  assert(
    isProtectedPath("/home/sven/.local/state/swamp-agent-ide/lease.json", home),
  );
  // Extension source is inert until installed; the install writes into
  // ~/.pi/, which is protected. Editing the source of the running extension
  // inside the project the person works in must stay ordinary work.
  assert(
    !isProtectedPath(`${cwd}/extensions/models/swamp-ide/swamp_ide.ts`, home),
  );
  assert(!isProtectedPath(`${cwd}/src/app.ts`, home));
});

Deno.test("read-only calls do not require a lease", () => {
  assertEquals(
    classifyCall({ system: "herdr-core", method: "file-read", home }).mutating,
    false,
  );
  assertEquals(
    classifyCall({ system: "herdr-core", method: "search", home }).mutating,
    false,
  );
  assertEquals(
    classifyCall({ system: "vim", method: "read", home }).mutating,
    false,
  );
  assertEquals(
    classifyCall({ system: "swamp", model: "ide-pi", method: "status", home })
      .mutating,
    false,
  );
});

Deno.test("protected writes and lifecycle methods require exact scopes", () => {
  const who = {
    user: "sven",
    host: "x1yoga",
    space: "sp1",
    spaceName: "swamp-ide",
  };
  const write = classifyCall({
    system: "herdr-core",
    method: "file-write",
    input: { path: "/home/sven/.pi/agent/extensions/swamp-ide.ts" },
    canonicalPath: "/home/sven/.pi/agent/extensions/swamp-ide.ts",
    home,
    ...who,
  });
  assertEquals(write.mutating, true);
  assertEquals(
    write.scope,
    "protected:sven@x1yoga:sp1:/home/sven/.pi/agent/extensions/swamp-ide.ts",
  );

  const lifecycle = classifyCall({
    system: "swamp",
    model: "ide-pi",
    method: "set",
    home,
    ...who,
  });
  assertEquals(lifecycle.mutating, true);
  assertEquals(lifecycle.scope, "swamp:sven@x1yoga:sp1:ide-pi.set");

  const exec = classifyCall({
    system: "herdr-core",
    method: "exec",
    home,
    commandHash: "abc123",
    ...who,
  });
  assertEquals(exec.scope, "exec:sven@x1yoga:sp1:abc123");

  const vim = classifyCall({ system: "vim", method: "edit", home, ...who });
  assertEquals(vim.scope, "vim:sven@x1yoga:sp1:edit");

  const file = classifyCall({
    system: "herdr-core",
    method: "file-edit",
    input: { path: `${cwd}/AGENTS.md` },
    canonicalPath: `${cwd}/AGENTS.md`,
    home,
    ...who,
  });
  assertEquals(file.scope, `file:sven@x1yoga:sp1:${cwd}/AGENTS.md`);
});

Deno.test("a lease is specific to user, host, space and path", () => {
  const fileScope = `file:sven@x1yoga:sp1:${cwd}/README.md`;
  const lease = { scopes: [fileScope], expiresAt: "2099-01-01T00:00:00.000Z" };

  assertEquals(leaseAllows(lease, fileScope), true);
  assertEquals(
    leaseAllows(
      { scopes: [fileScope] },
      `file:sven@x1yoga:sp2:${cwd}/README.md`,
    ),
    false,
    "same file, different space is not covered",
  );
  assertEquals(
    leaseAllows(
      { scopes: [fileScope] },
      `file:sven@t440s-2:sp1:${cwd}/README.md`,
    ),
    false,
    "same file and space, different host is not covered",
  );
  assertEquals(
    leaseAllows(
      { scopes: [fileScope] },
      `file:marcy@x1yoga:sp1:${cwd}/README.md`,
    ),
    false,
    "same file, different user is not covered",
  );
  assertEquals(
    leaseAllows(lease, fileScope, "session-1"),
    true,
    "a sessionless caller is covered by an unrestricted-session approval",
  );
  assertEquals(scopeIsSpecific(fileScope), true);
  assertEquals(scopeIsSpecific(`file:${cwd}/AGENTS.md`), false);
  assertEquals(scopeIsSpecific("file:sven@x1yoga:-:/etc/passwd"), false);
});

Deno.test("a remote call is approved by host and space, never a placeholder", () => {
  const who = {
    user: "sven",
    host: "xeon",
    space: "sp1",
    spaceName: "swamp-project",
    remote: true,
  };
  const exec = classifyCall({
    system: "herdr-core",
    method: "exec",
    input: { argv: ["uname", "-a"], machine: "xeon" },
    home,
    commandHash: "abc123",
    ...who,
  });
  assertEquals(exec.scope, "exec:sven@xeon:sp1:abc123");
  assertEquals(scopeIsSpecific(exec.scope), true);

  // The shape the approval mod writes: the granted scope is folded into the
  // top-level scopes[] (that is what authorises) and carried in a feature,
  // which names the session and the expiry.
  const lease = {
    session: "session-1",
    scopes: [exec.scope],
    features: {
      "approval:appr-1": {
        scopes: [exec.scope],
        session: "session-1",
        expiresAt: "2099-01-01T00:00:00.000Z",
      },
    },
  };
  // The approval the person granted is the approval the call is checked
  // against. Before this, a remote scope carried the placeholder '-' and
  // scopeIsSpecific() refused it, so an approved call failed as if the lease
  // had never been written.
  assertEquals(
    leaseAllows(lease, exec.scope, "session-1"),
    true,
    "a remote approval must authorise the call it was granted for",
  );

  // The placeholder form is still refused, so a grant that cannot say where
  // it applies never authorises anything.
  const placeholder = "exec:sven@xeon:-:abc123";
  assertEquals(scopeIsSpecific(placeholder), false);
  assertEquals(
    leaseAllows({ scopes: [placeholder] }, placeholder, "session-1"),
    false,
  );

  // A session with no Herdr space still produces a specific scope.
  const bare = scopePlace({ host: "xeon", space: "", spaceName: "" });
  assertEquals(bare.space, NO_HERDR_SPACE);
  assertEquals(
    scopeIsSpecific("exec:sven@xeon:" + bare.space + ":abc123"),
    true,
  );

  // A remote call from another space is a different grant.
  const otherSpace = classifyCall({
    system: "herdr-core",
    method: "exec",
    input: { argv: ["uname", "-a"], machine: "xeon" },
    home,
    commandHash: "abc123",
    ...who,
    space: "sp2",
  });
  assertEquals(leaseAllows(lease, otherSpace.scope, "session-1"), false);

  // What the person reads in the dialog: the machine and the space, never
  // 'space unknown' while the session knows its space.
  const receipt = writeReceipt(exec);
  assert(receipt.includes("REMOTE host xeon"));
  assert(receipt.includes("space swamp-project (sp1)"));
  assertEquals(receipt.includes("unknown"), false);
});

Deno.test("a write with no path says what arrived", () => {
  assertEquals(
    writeInputProblem("herdr-core", "file-edit", { path: "/x" }),
    "",
  );
  const msg = writeInputProblem("herdr-core", "file-edit", { edits: [] });
  assert(msg.includes("keys=[edits]"), msg);
  assert(msg.includes("bytes="), msg);
});

Deno.test("the path key is order-independent", () => {
  assertEquals(
    writeInputProblem("herdr-core", "file-edit", { path: "/x", edits: [] }),
    "",
  );
  assertEquals(
    writeInputProblem("herdr-core", "file-edit", { edits: [], path: "/x" }),
    "",
  );
});

Deno.test("a large write with a path is accepted", () => {
  const big = { path: "/x", content: "y".repeat(7000) };
  assertEquals(writeInputProblem("herdr-core", "file-write", big), "");
});

Deno.test("top-level keys sent inside input are named", () => {
  assertEquals(misplacedInputKeys({ path: "/x" }), "");
  const msg = misplacedInputKeys({
    system: "herdr-core",
    method: "file-write",
  });
  assert(msg.includes("system"));
  assert(msg.includes("method"));
  assert(msg.includes("top level"));
});

Deno.test("a bad path says which case it is", () => {
  const wrongType = writeInputProblem("herdr-core", "file-edit", { path: 5 });
  assert(wrongType.includes("path is number"), wrongType);
  const empty = writeInputProblem("herdr-core", "file-edit", { path: "  " });
  assert(empty.includes("path is empty"), empty);
  const none = writeInputProblem("herdr-core", "file-edit", {});
  assert(none.includes("received keys=[]"), none);
  const noInput = writeInputProblem("herdr-core", "file-edit", undefined);
  assert(noInput.includes("no input"), noInput);
});

Deno.test("a non-object input is named, not thrown on", () => {
  const msg = writeInputProblem(
    "herdr-core",
    "file-edit",
    "junk" as unknown as Record<string, unknown>,
  );
  assert(msg.includes("input is string"), msg);
});

Deno.test("a missing reason or goal is named", () => {
  assertEquals(missingReasonProblem("because", "to do it"), "");
  assert(missingReasonProblem("", "to do it").includes("reason"));
  assert(missingReasonProblem("because", "").includes("goal"));
  assert(
    missingReasonProblem(undefined, undefined).includes("reason and goal"),
  );
});

Deno.test("legacy path-only scopes never authorise after the identity upgrade", () => {
  const legacy = {
    scopes: ["/home/sven/.pi/agent/extensions/swamp-ide.ts"],
    scopeExpiry: {
      "/home/sven/.pi/agent/extensions/swamp-ide.ts":
        "2099-01-01T00:00:00.000Z",
    },
    features: {
      "swamp-ide-dialog": {
        scopes: ["protected:/home/sven/.pi/agent/extensions/swamp-ide.ts"],
        expiresAt: "2099-01-01T00:00:00.000Z",
      },
    },
    expiresAt: "2099-01-01T00:00:00.000Z",
  };
  // A lease with no user@host:space identity cannot be honoured, even when it
  // exactly matches the old string form, so the person is asked again.
  assertEquals(
    leaseAllows(
      legacy,
      "protected:/home/sven/.pi/agent/extensions/swamp-ide.ts",
    ),
    false,
  );
});

Deno.test("a missing tracker degrades to the baseline tools, never to none", () => {
  const plan = guardPlan(["read", "bash", "edit"]);
  assertEquals(plan.hasSwampIde, false);
  assertEquals(plan.enforcing, false);
  assertEquals(plan.activeTools, ["read", "bash", "edit"]);
  assert(plan.reason.includes("tracking off"));

  const empty = guardPlan([]);
  assertEquals(empty.enforcing, false);
  assertEquals(empty.activeTools, [], "caller must leave the tool set alone");
});

Deno.test("a registered tracker is enforced alone", () => {
  const plan = guardPlan(["read", "bash", "swamp_ide"]);
  assertEquals(plan.hasSwampIde, true);
  assertEquals(plan.enforcing, true);
  assertEquals(plan.activeTools, ["swamp_ide"]);
});

const protectedScope =
  "protected:sven@x1yoga:sp1:/home/sven/.pi/agent/extensions/swamp-ide.ts";
Deno.test("authorization records and text are stable", () => {
  const lease = {
    session: "s1",
    scopes: [protectedScope],
    scopeExpiry: {
      [protectedScope]: "2099-01-01T00:00:00.000Z",
    },
    features: {
      "swamp-ide-dialog": {
        scopes: [protectedScope],
        expiresAt: "2099-01-01T00:00:00.000Z",
        purpose: "Edit the gate",
      },
    },
    expiresAt: "2099-01-01T00:00:00.000Z",
  };
  assertEquals(
    matchingFeature(
      lease,
      protectedScope,
    )
      ?.name,
    "swamp-ide-dialog",
  );
  assertEquals(
    formatAuthorization(
      authorizationFromLease(
        lease,
        protectedScope,
        "lease",
      ),
    ),
    "Authorization: allowed by existing lease `swamp-ide-dialog` (until revoked); this exact scope was already covered.",
  );
  assertEquals(
    formatAuthorization(
      authorizationFromLease(
        lease,
        protectedScope,
        "dialog",
        "approve",
      ),
    ),
    "Authorization: allowed because you approved the Herdr dialog; a lease now covers this exact scope `swamp-ide-dialog` (until revoked).",
  );
  assertEquals(
    formatAuthorization(notRequiredAuthorization("read-only herdr-core call")),
    "Authorization: not required; read-only herdr-core call.",
  );
  assertEquals(
    formatAuthorization(
      blockedAuthorization(
        "exec:abc",
        "timeout",
        "the Herdr dialog was not answered before the 120s timeout",
      ),
    ),
    "Authorization: blocked; the Herdr dialog was not answered before the 120s timeout.",
  );
});

Deno.test("the latest matching feature wins over an expired one", () => {
  const now = Date.now();
  const scope = `protected:${WHO}:/home/sven/.pi/agent/extensions/swamp-ide.ts`;
  const lease = {
    session: "s1",
    scopes: [scope],
    features: {
      old: {
        scopes: [scope],
        expiresAt: new Date(now - 60_000).toISOString(),
      },
      fresh: {
        scopes: [scope],
        expiresAt: new Date(now + 60_000).toISOString(),
      },
    },
    expiresAt: new Date(now + 60_000).toISOString(),
  };
  assert(leaseAllows(lease, scope, "s1", now));
  assertEquals(matchingFeature(lease, scope)?.name, "fresh");
});

Deno.test("features are bound to their requesting session", () => {
  const now = Date.now();
  const scope = `file:${WHO}:/tmp/shared`;
  const lease = {
    session: "session-a",
    scopes: [scope],
    scopeExpiry: { [scope]: "2099-01-01T00:00:00.000Z" },
    features: {
      a: {
        scopes: [scope],
        session: "session-a",
        expiresAt: "2099-01-01T00:00:00.000Z",
      },
      b: {
        scopes: [scope],
        session: "session-b",
        expiresAt: "2099-01-01T00:00:00.000Z",
      },
    },
    expiresAt: "2099-01-01T00:00:00.000Z",
  };
  assert(leaseAllows(lease, scope, "session-a", now));
  assert(leaseAllows(lease, scope, "session-b", now));
  assert(!leaseAllows(lease, scope, "session-c", now));
});

Deno.test("write methods require path, not paths", () => {
  assertEquals(
    writeInputProblem("herdr-core", "file-edit", { path: "/tmp/a" }),
    "",
  );
  assert(
    writeInputProblem("herdr-core", "file-edit", { paths: ["/tmp/a"] })
      .includes("single `path`"),
  );
  assert(
    writeInputProblem("herdr-core", "file-write", {
      path: "/tmp/a",
      paths: ["/tmp/a"],
    }).includes("both"),
  );
  assertEquals(
    writeInputProblem("herdr-core", "file-read", { paths: ["/tmp/a"] }),
    "",
  );
});

Deno.test("a directory grant covers files below it, not prefixes", () => {
  assert(scopeCovers(`dir:${WHO}:${cwd}`, `file:${WHO}:${cwd}/AGENTS.md`));
  assert(
    scopeCovers(
      `dir:${WHO}:${cwd}/src`,
      `file:${WHO}:/home/sven/src/swamp-project/src/nested/app.ts`,
    ),
  );
  assert(
    !scopeCovers(
      `dir:${WHO}:${cwd}`,
      `file:${WHO}:/home/sven/src/swamp-project-other/x`,
    ),
  );
  assert(
    scopeCovers(
      `dir:${WHO}:${cwd}/extensions`,
      `protected:${WHO}:${cwd}/extensions/models/swamp-ide/swamp_ide.ts`,
    ),
  );
  assert(
    !scopeCovers(
      `dir:${WHO}:${cwd}/extensions`,
      "protected:sven@x1yoga:sp9:/home/sven/.pi/agent/extensions/swamp-ide.ts",
    ),
  );
  assert(!scopeCovers(`dir:${WHO}:/`, `file:${WHO}:${cwd}/AGENTS.md`));
  assert(!scopeCovers(`dir:${WHO}:${cwd}`, `file:${WHO}:${cwd}`));
  assert(
    !scopeCovers(
      `dir:${WHO}:${cwd}`,
      "protected:sven@x1yoga:sp1:/home/sven/.pi/x",
    ),
  );
});

Deno.test("a directory feature authorizes an exact file scope", () => {
  const now = Date.now();
  const scope = `file:${WHO}:${cwd}/AGENTS.md`;
  const directory = `dir:${WHO}:${cwd}`;
  const lease = {
    session: "s1",
    scopes: [directory],
    scopeExpiry: { [directory]: new Date(now + 60_000).toISOString() },
    features: {
      "approval:directory": {
        scopes: [directory],
        session: "s1",
        expiresAt: new Date(now + 60_000).toISOString(),
      },
    },
    expiresAt: new Date(now + 60_000).toISOString(),
  };
  assert(leaseAllows(lease, scope, "s1", now));
  assertEquals(matchingFeature(lease, scope)?.name, "approval:directory");
  assertEquals(
    authorizationFromLease(lease, scope, "lease").feature,
    "approval:directory",
  );
  assert(!leaseAllows(lease, `file:${WHO}:/tmp/elsewhere`, "s1", now));
});

Deno.test("broad scopes are rejected as too broad", () => {
  assert(isBroadScope("file-edit"));
  assert(isBroadScope("protected"));
  assert(isBroadScope("all"));
  assert(isBroadScope("exec"));
  assert(isBroadScope("dir:/"));
  assert(!isBroadScope("file:/home/sven/src/swamp-project/AGENTS.md"));
  assert(
    !isBroadScope("protected:/home/sven/.pi/agent/extensions/swamp-ide.ts"),
  );
  assert(!isBroadScope("exec:abc123"));
});

Deno.test("known shell programs map to internal swamp_ide methods", () => {
  assertEquals(commandAlternatives(["rg", "pattern"])[0]?.method, "search");
  assertEquals(commandAlternatives(["cat", "file"])[0]?.method, "file-read");
  assertEquals(
    commandAlternatives(["sed", "-i", "s/a/b/", "file"])[0]?.method,
    "file-edit",
  );
  assertEquals(commandAlternatives(["git", "status"]).length, 0);
});

Deno.test("shell wrappers cannot hide commands", () => {
  assert(isShellWrapper(["sh", "-c", "echo hi"]));
  assert(isShellWrapper(["/bin/bash", "-c", "echo hi"]));
  assert(!isShellWrapper(["sh", "-x"]));
  assert(!isShellWrapper(["echo", "-c", "hi"]));
});

Deno.test("leases are scoped, session-bound and expiring", () => {
  const now = Date.now();
  const lease = {
    session: "s1",
    scope: `exec:${WHO}:abc`,
    expiresAt: new Date(now + 60_000).toISOString(),
  };
  assert(leaseAllows(lease, `exec:${WHO}:abc`, "s1", now));
  assert(!leaseAllows(lease, `exec:${WHO}:abc`, "s2", now));
  assert(!leaseAllows(lease, `exec:${WHO}:abd`, "s1", now));
  assert(!leaseAllows(lease, `exec:${WHO}:abc`, "s1", now + 61_000));

  const broad = {
    session: "s1",
    scopes: ["protected"],
    expiresAt: new Date(now + 60_000).toISOString(),
  };
  assert(
    !leaseAllows(
      {
        session: "s1",
        scopes: ["protected"],
        expiresAt: new Date(now + 60_000).toISOString(),
      },
      "protected:/home/sven/.pi/agent/extensions/swamp-ide.ts",
      "s1",
      now,
    ),
  );
  assert(
    leaseAllows(
      {
        session: "s1",
        scopes: [`file:${WHO}:${cwd}/AGENTS.md`],
        expiresAt: new Date(now + 60_000).toISOString(),
      },
      `file:${WHO}:${cwd}/AGENTS.md`,
      "s1",
      now,
    ),
  );
  assert(!leaseAllows(broad, `exec:${WHO}:abc`, "s1", now));
});

Deno.test("activityVia tells the socket from the spawned process", () => {
  assertEquals(activityVia({ via: "ws" }), "ws");
  assertEquals(activityVia({ via: "cli" }), "cli");
  // Events written before `via` existed fall back to their route, and a swamp
  // route without `via` cannot be trusted either way.
  assertEquals(activityVia({ route: "herdr-core" }), "herdr-core");
  assertEquals(activityVia({ route: "vim" }), "vim");
  assertEquals(activityVia({ route: "swamp" }), "none");
  assertEquals(activityVia({}), "none");
});

Deno.test("activityTarget names what was called", () => {
  assertEquals(
    activityTarget({ model: "ide-pi", method: "set", name: "swamp_ide" }),
    "ide-pi.set",
  );
  assertEquals(
    activityTarget({ model: "pi", method: "exec", name: "swamp_ide" }),
    "swamp_ide exec",
  );
  assertEquals(
    activityTarget({ name: "herdr-core.exec", model: "herdr-core" }),
    "herdr-core.exec",
  );
  assertEquals(activityTarget({ target: "t3g" }), "t3g");
  assertEquals(activityTarget({}), "?");
});

Deno.test("formatActivityLine is one line, with the cli reason on it", () => {
  const line = formatActivityLine({
    ts: "2026-11-26T12:47:40.123Z",
    via: "cli",
    reason: "no ws message",
    name: "swamp_ide",
    method: "fmt",
    outcome: "success",
    durationMs: 1400,
  });
  assert(!line.includes("\n"), "must be a single line");
  assert(line.startsWith("12:47:40"));
  assert(line.includes("cli"));
  assert(line.includes("swamp_ide fmt"));
  assert(line.includes("1.4s"));
  assert(line.includes("no ws message"));
});

Deno.test("formatActivityLine reports an error instead of a reason", () => {
  const line = formatActivityLine({
    ts: "2026-11-26T12:48:02.000Z",
    via: "ws",
    outcome: "error",
    name: "data.query",
    error: "model not found\nsecond line",
  });
  assertEquals(line.includes("error"), true);
  assertEquals(line.includes("model not found"), true);
  assertEquals(line.includes("second line"), false);
});

Deno.test("formatActivitySummary counts ws against cli and names the reasons", () => {
  const events = [
    { via: "ws" },
    { via: "ws" },
    { via: "cli", reason: "no ws message" },
    { via: "cli", reason: "serve unavailable" },
    { via: "herdr-core" },
  ];
  const summary = activitySummary(events);
  assertEquals(summary.total, 5);
  assertEquals(summary.ws, 2);
  assertEquals(summary.cli, 2);
  assertEquals(summary.other, 1);
  assertEquals(summary.reasons, ["no ws message", "serve unavailable"]);
  assertEquals(
    formatActivitySummary(events),
    "activity 5 · ws 2 · cli 2 (no ws message, serve unavailable)",
  );
  assertEquals(formatActivitySummary([]), "activity 0 · ws 0 · cli 0");
});

Deno.test("vimEditInputs leaves a write whose folder is missing on herdr-core", () => {
  const routed = vimEditInputs(
    "herdr-core",
    "file-write",
    {
      path: "/repo/extensions/models/esphome/esphome.ts",
      content: "export {};\n",
    },
    "/repo",
    "",
    () => false,
  );
  assertEquals(routed?.fallback, "parent directory missing");
  assertEquals(routed?.inputs, {});

  // A folder that exists still goes through the buffer, which is the point of
  // routing text writes there in the first place.
  const inPlace = vimEditInputs(
    "herdr-core",
    "file-write",
    { path: "/repo/esphome.ts", content: "export {};\n" },
    "/repo",
    "",
    () => true,
  );
  assertEquals(inPlace?.fallback, "");
  assertEquals(
    Array.isArray(inPlace?.inputs.edits),
    true,
  );
});

Deno.test("vimEditInputs maps a whole-file write to one editFile call", () => {
  const mapped = vimEditInputs("herdr-core", "file-write", {
    path: "src/a.ts",
    content: "one\ntwo",
  }, "/repo");
  assertEquals(mapped?.inputs.file, "src/a.ts");
  assertEquals(mapped?.inputs.cwd, "/repo");
  assertEquals(mapped?.inputs.force, true);
  assertEquals(mapped?.inputs.edits, [{ setLines: ["one", "two"] }]);
});

Deno.test("vimEditInputs keeps exact-text and line preconditions", () => {
  const text = vimEditInputs("herdr-core", "file-edit", {
    path: "/repo/a.ts",
    edits: [{ old: "a", new: "b" }],
  }, "/repo");
  assertEquals(text?.inputs.edits, [{ old: "a", new: "b" }]);
  assertEquals(text?.inputs.file, "/repo/a.ts");

  const lines = vimEditInputs("herdr-core", "file-edit-lines", {
    path: "a.ts",
    expectedHash: "abc",
    edits: [{ startLine: 2, endLine: 2, lines: ["B"], expectedLines: ["b"] }],
  }, "/repo");
  assertEquals(lines?.inputs.expectedHash, "abc");
  assertEquals(lines?.inputs.edits, [
    { startLine: 2, endLine: 2, lines: ["B"], expectedLines: ["b"] },
  ]);
});

Deno.test("vimEditInputs leaves binary, remote and non-edit calls on herdr-core", () => {
  // A remote machine's file cannot be written through this host's editor.
  assert(
    vimEditInputs("herdr-core", "file-edit", {
      path: "a.ts",
      machine: "xeon",
      edits: [{ old: "a", new: "b" }],
    }, "/repo") === null,
  );
  // Binary content and binary file types stay off the buffer.
  assertEquals(
    vimEditInputs("herdr-core", "file-write", {
      path: "a.txt",
      content: "a\u0000b",
    }, "/repo")?.fallback,
    "binary content",
  );
  assertEquals(
    vimEditInputs("herdr-core", "file-write", {
      path: "logo.png",
      content: "x",
    }, "/repo")?.fallback,
    "binary file type",
  );
  // Reads, searches and exec are not writes.
  for (const method of ["file-read", "search", "exec", "run", "file-write"]) {
    if (method === "file-write") continue;
    assertEquals(
      vimEditInputs("herdr-core", method, { path: "a.ts" }, "/r"),
      null,
    );
  }
  assertEquals(vimEditInputs("vim", "edit", { path: "a.ts" }, "/r"), null);
});

Deno.test("vimEditInputs carries the caller's terminal to the model", () => {
  // The method runs inside swamp serve, which has no HC_TERMINAL_ID, so the
  // terminal has to travel as an argument.
  const mapped = vimEditInputs(
    "herdr-core",
    "file-edit",
    { path: "a.ts", edits: [{ old: "a", new: "b" }] },
    "/repo",
    "t2g",
  );
  assertEquals(mapped?.inputs.terminal, "t2g");
  // An empty terminal is simply absent, never an empty string argument.
  const bare = vimEditInputs(
    "herdr-core",
    "file-edit",
    { path: "a.ts", edits: [{ old: "a", new: "b" }] },
    "/repo",
    "",
  );
  assertEquals("terminal" in (bare?.inputs ?? {}), false);
});

Deno.test("nativeToolRefusal names the native call, arguments filled in", () => {
  assertEquals(
    nativeToolRefusal(["grep", "-n", "Objective", "context.md"])?.instead,
    'swamp_ide system=herdr-core method=search input={"pattern":"Objective","paths":["context.md"]}',
  );
  // A flag with a value must not swallow the pattern.
  assertEquals(
    nativeToolRefusal(["rg", "-g", "*.md", "TODO", "src"])?.instead,
    'swamp_ide system=herdr-core method=search input={"pattern":"TODO","paths":["src"]}',
  );
  assertEquals(
    nativeToolRefusal(["cat", "README.md"])?.instead,
    'swamp_ide system=herdr-core method=file-read input={"path":"README.md"}',
  );
  // Commands without a native method are left to the approval path.
  assertEquals(nativeToolRefusal(["ls", "-l"]), null);
  assertEquals(nativeToolRefusal([]), null);
  assertEquals(nativeToolRefusal(undefined), null);
});

Deno.test("vimWriteInputProblem asks for the path a vim write needs", () => {
  assert(vimWriteInputProblem("vim", "edit", {}).includes("input.path"));
  assert(
    vimWriteInputProblem("vim", "write", { server: "S" }).includes(
      "input.path",
    ),
  );
  assertEquals(vimWriteInputProblem("vim", "edit", { path: "a.ts" }), "");
  // Reads and other systems are untouched.
  assertEquals(vimWriteInputProblem("vim", "read", {}), "");
  assertEquals(vimWriteInputProblem("herdr-core", "file-edit", {}), "");
});

Deno.test("sessionInstanceName says which pane and session owns an instance", () => {
  assertEquals(
    sessionInstanceName("herdr-core", "t2g", "01a20665-38d8-757a-9c82"),
    "herdr-core-pi-t2g-01a20665",
  );
  assertEquals(
    sessionInstanceName("vim-controller", "T2G", "01A2"),
    "vim-controller-pi-t2g-01a2",
  );
  // A session with no terminal or id still gets a stable, readable name.
  assertEquals(
    sessionInstanceName("herdr-core", "", ""),
    "herdr-core-pi-local-anon",
  );
  // Names stay shell- and path-safe and bounded.
  const long = sessionInstanceName(
    "herdr-core",
    "t2g extra/stuff",
    "../weird id",
  );
  assert(/^[a-z0-9-]+$/.test(long), long);
  assert(long.length <= 60, String(long.length));
});

Deno.test("describeAttempt says what the call was trying to do", () => {
  assertEquals(
    describeAttempt("herdr-core", "exec", {
      argv: ["grep", "-n", "x", "a.md"],
    }),
    "exec grep -n x a.md",
  );
  assertEquals(
    describeAttempt("herdr-core", "file-edit", { path: "src/a.ts" }),
    "file-edit src/a.ts",
  );
  assertEquals(
    describeAttempt("vim", "edit", { path: "a.ts", server: "S1" }),
    "edit a.ts on S1",
  );
  assertEquals(
    describeAttempt("swamp", "set", { model: "ide-pi" }),
    "ide-pi.set",
  );
  assertEquals(describeAttempt("herdr-core", "status", {}), "status");
});

Deno.test("lockDetailFromError names what was contended and who held it", () => {
  assertEquals(
    lockDetailFromError(
      "lock_timeout: another invocation holds the model lock (pid 3864156)",
      "herdr-core-pi-t2g-01a20665",
    ),
    {
      waiting: "herdr-core-pi-t2g-01a20665",
      holderPid: "3864156",
      code: "lock_timeout",
    },
  );
  // A non-lock failure is not dressed up as one.
  assertEquals(lockDetailFromError("old text not found"), null);
  assertEquals(lockDetailFromError(""), null);
});

Deno.test("normalizeLease drops expired grants so a lease cannot grow forever", () => {
  // The regression: every approval appended a feature and a scope that nothing
  // ever removed. At 1048501 bytes the approval dialog refused every write with
  // "Text file exceeds 1 MiB", so no approve, revoke or auto grant could land.
  const now = Date.parse("2026-12-14T12:00:00.000Z");
  const features: NonNullable<Lease["features"]> = {};
  const scopes: string[] = [];
  const scopeExpiry: Record<string, string> = {};
  for (let i = 0; i < 1500; i++) {
    const scope = `exec:${WHO}:dead${i}`;
    features[`approval:dead${i}`] = {
      scopes: [scope],
      expiresAt: "2026-12-02T04:43:03.426Z",
      session: "s1",
      purpose: "an approval that has long since lapsed",
    };
    scopes.push(scope);
    scopeExpiry[scope] = "2026-12-02T04:43:03.426Z";
  }
  const live = `file:${WHO}:/tmp/keep`;
  features["approval:live"] = {
    scopes: [live],
    expiresAt: "2026-12-14T12:10:00.000Z",
    session: "s1",
  };
  scopeExpiry[live] = "2026-12-14T12:10:00.000Z";
  scopes.push(live);
  const normalized = normalizeLease(
    { session: "s1", features, scopes, scopeExpiry },
    now,
  );
  assert(normalized);
  assertEquals(Object.keys(normalized.features ?? {}), ["approval:live"]);
  assertEquals(normalized.scopes, [live]);
  assertEquals(leaseScopes(normalized), [live]);
  assert(
    JSON.stringify(normalized, null, 2).length < LEASE_SIZE_LIMIT,
    "a pruned lease must stay well inside the 1 MiB text-file limit",
  );
  // The surviving grant still authorises the call it was made for.
  assertEquals(leaseAllows(normalized, live, "s1", now), true);
});

Deno.test("pruneLease never drops a live or until-revoked grant", () => {
  const now = Date.parse("2026-12-14T12:00:00.000Z");
  const untilRevoked = `vim:${WHO}`;
  const lease = {
    features: {
      forever: { scopes: [untilRevoked], untilRevoked: true },
      future: {
        scopes: [`dir:${WHO}:/tmp/a`],
        expiresAt: "2026-12-14T12:30:00.000Z",
      },
      past: {
        scopes: [`dir:${WHO}:/tmp/b`],
        expiresAt: "2026-12-14T11:30:00.000Z",
      },
    },
    scopes: [untilRevoked, `dir:${WHO}:/tmp/a`, `dir:${WHO}:/tmp/b`],
    scopeExpiry: {
      [untilRevoked]: "2099-01-01T00:00:00.000Z",
      [`dir:${WHO}:/tmp/a`]: "2026-12-14T12:30:00.000Z",
      [`dir:${WHO}:/tmp/b`]: "2026-12-14T11:30:00.000Z",
    },
  };
  const pruned = pruneLease(lease, now);
  assertEquals(Object.keys(pruned.features ?? {}), ["forever", "future"]);
  assertEquals(pruned.scopes, [untilRevoked, `dir:${WHO}:/tmp/a`]);
  assertEquals(
    Object.keys(pruned.scopeExpiry ?? {}).sort(),
    [
      untilRevoked,
      `dir:${WHO}:/tmp/a`,
    ].sort(),
  );
});

Deno.test("pruneLease keeps a lease with no expiries at all", () => {
  // An older lease may carry no expiry; it must never be pruned by accident.
  const lease = { scopes: [`file:${WHO}:/tmp/x`] };
  assertEquals(pruneLease(lease, Date.now()).scopes, [
    `file:${WHO}:/tmp/x`,
  ]);
});

Deno.test("a lease of hundreds of live grants is trimmed under the write limit", () => {
  const now = Date.parse("2026-12-14T12:00:00.000Z");
  const features: NonNullable<Lease["features"]> = {};
  const scopes: string[] = [];
  const scopeExpiry: Record<string, string> = {};
  for (let i = 0; i < 2000; i++) {
    const scope = `exec:${WHO}:live${i}`;
    const expiresAt = new Date(now + (i + 1) * 60_000).toISOString();
    features[`approval:live${i}`] = { scopes: [scope], expiresAt };
    scopes.push(scope);
    scopeExpiry[scope] = expiresAt;
  }
  const normalized = normalizeLease(
    { session: "s1", features, scopes, scopeExpiry },
    now,
  );
  assert(normalized);
  const bytes = JSON.stringify(normalized, null, 2).length;
  assert(
    bytes < LEASE_SIZE_LIMIT,
    `a lease Herdr could not write authorises nothing (${bytes} bytes)`,
  );
  // The latest-expiring grants are the ones kept.
  assert(leaseAllows(normalized, `exec:${WHO}:live1999`, "s1", now));
});

Deno.test("the Herdr lease writers cap and prune the lease like the policy", async () => {
  // The mods cannot import this module, so pruneLease/trimLease and the size
  // cap are copied into both main.js files. Three copies drifted apart before:
  // none of them pruned, and every writer failed once the lease passed 1 MiB.
  const herdr = new URL("../swamp-ide/herdr/", import.meta.url);
  const expected = `const LEASE_SIZE_LIMIT = ${
    LEASE_SIZE_LIMIT / 1024
  } * 1024;`;
  // The sibling extension only exists in this repo; a pulled copy has none.
  try {
    await Deno.stat(herdr);
  } catch {
    return;
  }
  for (const file of ["swamp-ide-approval/main.js", "swamp-ide/main.js"]) {
    const source = await Deno.readTextFile(new URL(file, herdr));
    assert(
      source.includes("function pruneLease("),
      `${file} must prune expired grants before writing the lease`,
    );
    assert(
      source.includes("function trimLease("),
      `${file} must keep the lease inside the write limit`,
    );
    assert(
      source.includes(expected),
      `${file} must cap the lease at ${LEASE_SIZE_LIMIT} bytes`,
    );
  }
});
