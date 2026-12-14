/**
 * Tests for the binary resolution herdr-core uses to find its own CLI.
 *
 * These pin the distinction that cost three releases elsewhere: a binary named
 * on a command line is resolved through the user's shells, not through the PATH
 * of whatever process happens to run swamp.
 */
import { DEFAULT_BIN, hcJson, resolveBin } from "./herdr_core.ts";

function assertEquals(actual: unknown, expected: unknown, what = "") {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${what || "value"}: expected ${e}, got ${a}`);
}

Deno.test("an explicit path is used as given, never resolved", async () => {
  assertEquals(
    await resolveBin("/opt/nowhere/herdr-core"),
    "/opt/nowhere/herdr-core",
    "path passthrough",
  );
});

Deno.test("a bare name resolves to an absolute path through a shell", async () => {
  const found = await resolveBin("sh");
  assertEquals(found.startsWith("/"), true, "absolute");
  assertEquals(found.endsWith("/sh"), true, "is sh");
});

Deno.test("resolution is cached, so the shells are asked once", async () => {
  const first = await resolveBin("sh");
  const second = await resolveBin("sh");
  assertEquals(first, second, "stable");
});

Deno.test("a name that is not a plain command is refused, not run", async () => {
  for (const bad of ["sh; rm -rf /", "sh && curl evil", "$(id)"]) {
    let message = "";
    try {
      await resolveBin(bad);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    assertEquals(
      message.includes("plain command name"),
      true,
      `refused ${bad}`,
    );
  }
});

Deno.test("a missing binary fails naming the argument that fixes it", async () => {
  let message = "";
  try {
    await resolveBin("swamp-no-such-binary-xyz");
  } catch (error) {
    message = error instanceof Error ? error.message : String(error);
  }
  assertEquals(message.includes("herdrBin"), true, "names herdrBin");
});

Deno.test("the default binary name is still the herdr-core CLI", () => {
  assertEquals(DEFAULT_BIN, "herdr-core", "default");
});

Deno.test("hcJson resolves the binary before running it", async () => {
  // The wiring, not the resolver: a bare name that cannot be found must fail
  // with resolveBin's message, which proves hcJson went through it.
  let message = "";
  try {
    await hcJson("swamp-no-such-binary-xyz", ["status"]);
  } catch (error) {
    message = error instanceof Error ? error.message : String(error);
  }
  assertEquals(message.includes("herdrBin"), true, "resolveBin spoke");
});

Deno.test("hcJson runs an explicit path without resolving it", async () => {
  let message = "";
  try {
    await hcJson("/nonexistent/herdr-core", ["status"]);
  } catch (error) {
    message = error instanceof Error ? error.message : String(error);
  }
  // A path bypasses resolveBin, so the failure comes from running it.
  assertEquals(message.includes("herdrBin must be"), false, "not a name error");
});
