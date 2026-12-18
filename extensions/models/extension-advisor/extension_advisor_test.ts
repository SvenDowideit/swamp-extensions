import { assertEquals } from "jsr:@std/assert@1";
import { atomsOf, classifyKind, parseLog, statsOf, timelineOf } from "./extension_advisor.ts";

Deno.test("classifyKind reads a conventional prefix first", () => {
  assertEquals(classifyKind("feat(serve): add a thing"), "feature");
  assertEquals(classifyKind("fix(serve): stop the thing"), "fix");
  assertEquals(classifyKind("docs: explain the thing"), "docs");
  assertEquals(classifyKind("refactor: move the thing"), "refactor");
});

Deno.test("classifyKind falls back to the words used", () => {
  assertEquals(classifyKind("A regression that broke runs"), "fix");
  assertEquals(classifyKind("Support a new trigger kind"), "feature");
  assertEquals(classifyKind("Rename the field"), "refactor");
  assertEquals(classifyKind("Release 2026.12.16.1"), "other");
});

Deno.test("atomsOf only matches atoms whose words are present", () => {
  assertEquals(atomsOf("feat(app): ship app.yaml support"), ["surface.app"]);
  assertEquals(
    atomsOf("fix(webhook): a held delivery retries once"),
    ["trigger.webhook"],
  );
  assertEquals(atomsOf("chore: bump the lockfile"), []);
});

Deno.test("statsOf reads a shortstat line", () => {
  assertEquals(statsOf(" 3 files changed, 12 insertions(+), 5 deletions(-)"), {
    files: 3,
    added: 12,
    removed: 5,
  });
  assertEquals(statsOf("1 file changed, 4 insertions(+)"), {
    files: 1,
    added: 4,
    removed: 0,
  });
  assertEquals(statsOf(""), { files: 0, added: 0, removed: 0 });
});

Deno.test("timelineOf buckets a day and sorts oldest first", () => {
  const base = { sha: "x", subject: "s", atoms: [], files: 1 };
  const series = timelineOf([
    { ...base, date: "2026-11-02T09:00:00Z", kind: "fix", added: 2, removed: 9 },
    { ...base, date: "2026-11-01T09:00:00Z", kind: "feature", added: 10, removed: 0 },
    { ...base, date: "2026-11-02T18:00:00Z", kind: "feature", added: 6, removed: 1 },
  ]);
  assertEquals(series.length, 2);
  assertEquals(series[0].date, "2026-11-01");
  assertEquals(series[1].commits, 2);
  assertEquals(series[1].feature, 1);
  assertEquals(series[1].fix, 1);
  assertEquals(series[1].added, 8);
  assertEquals(series[1].removed, 10);
});

Deno.test("parseLog reads records, churn and kinds", () => {
  const f = "\u001f";
  const r = "\u001e";
  const s1 = "a".repeat(40);
  const s2 = "b".repeat(40);
  const stdout = r + s1 + f + "2026-11-01T10:00:00Z" + f + "fix(serve): hold" +
    f + "body\n 3 files changed, 12 insertions(+), 5 deletions(-)\n" +
    r + s2 + f + "2026-11-02T10:00:00Z" + f + "feat(app): ship" + f + "" +
    "\n 1 file changed, 4 insertions(+)\n";
  const commits = parseLog(stdout);
  assertEquals(commits.length, 2);
  assertEquals(commits[0].sha, s1);
  assertEquals(commits[0].kind, "fix");
  assertEquals(commits[0].added, 12);
  assertEquals(commits[0].removed, 5);
  assertEquals(commits[1].kind, "feature");
  assertEquals(commits[1].date, "2026-11-02T10:00:00Z");
  assertEquals(commits[1].added, 4);
});

