import { assertEquals } from "jsr:@std/assert@1";
import { CONCEPTS, conceptForPath, coverageReport } from "./concepts.ts";

function mirrorDir(): string | null {
  try {
    return (Deno.env.get("HOME") ?? "") +
      "/.swamp/extension-advisor/swamp-mirror";
  } catch {
    return null;
  }
}

const MIRROR = mirrorDir();

function exists(path: string): boolean {
  try {
    Deno.statSync(path);
    return true;
  } catch {
    return false;
  }
}

function mirrorUnits(mirror: string): string[] {
  const dirs = [
    "src/domain",
    "src/cli/commands",
    "packages",
    "design/primitives",
    "design/surfaces",
    "design/enablers",
  ];
  const out: string[] = [];
  for (const dir of dirs) {
    for (const entry of Deno.readDirSync(mirror + "/" + dir)) {
      // R1: a loose file is never a unit, so only directories are units here.
      if (dir === "src/domain" && !entry.isDirectory) continue;
      out.push(dir + "/" + entry.name);
    }
  }
  for (const entry of Deno.readDirSync(mirror + "/design")) {
    if (entry.isFile) out.push("design/" + entry.name);
  }
  return out;
}

Deno.test("a specific claim beats the directory that encloses it", () => {
  assertEquals(
    conceptForPath("src/domain/models/lifecycle_timer.ts").id,
    "lifecycle",
  );
  assertEquals(conceptForPath("src/domain/models/model.ts").id, "behaviors");
  assertEquals(
    conceptForPath("src/cli/commands/workflow_run.ts").id,
    "workflows",
  );
  assertEquals(conceptForPath("src/cli/commands/help.ts").id, "cli");
  assertEquals(conceptForPath("src/domain/datastore_v3").id, "storage");
  assertEquals(conceptForPath("README.md").id, null);
});

Deno.test("every concept states a user question and claims something", () => {
  for (const concept of CONCEPTS) {
    if (concept.paths.length === 0 && concept.design.length === 0) {
      throw new Error(concept.id + " claims nothing");
    }
    if (concept.user_asks.length < 20) {
      throw new Error(concept.id + " has no user question");
    }
    if (concept.manuals.length === 0) {
      assertEquals(concept.id, "apps");
    }
  }
});

Deno.test({
  name: "coverage: every swamp unit is claimed or declared internal",
  ignore: MIRROR === null || !exists(MIRROR),
  fn() {
    const report = coverageReport(mirrorUnits(MIRROR as string));
    assertEquals(report.unclaimed, []);
    assertEquals(report.ties, []);
    assertEquals(Object.keys(report.perConcept).length, CONCEPTS.length);
  },
});

