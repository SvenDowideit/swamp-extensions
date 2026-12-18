import { assertEquals } from "jsr:@std/assert@1";
import { conceptReport, humanise, parseNameStatus } from "./concept_history.ts";

Deno.test("parseNameStatus reads one record per commit with its files", () => {
  const record = "\u001e";
  const field = "\u001f";
  const text = record +
    ["abc123", "2026-12-01T10:00:00Z", "feat(serve): add a host console"].join(field) +
    "\nM\tsrc/domain/serve/host.ts\nA\tsrc/cli/commands/serve_host_console.ts\n" +
    record +
    ["def456", "2026-12-02T10:00:00Z", "fix: tidy"].join(field) +
    "\nM\tsrc/domain/models/model.ts\n";
  const records = parseNameStatus(text);
  assertEquals(records.length, 2);
  assertEquals(records[0].sha, "abc123");
  assertEquals(records[0].files.length, 2);
  assertEquals(records[0].files[1], {
    status: "A",
    path: "src/cli/commands/serve_host_console.ts",
  });
  assertEquals(records[1].files[0].status, "M");
});

Deno.test("humanise turns a claim into the words a person would use", () => {
  assertEquals(humanise("src/domain/models/lifecycle*"), "lifecycle");
  assertEquals(
    humanise("src/cli/commands/extension*"),
    "extension command",
  );
  assertEquals(humanise("packages/dashboard"), "dashboard package");
  assertEquals(humanise("design/primitives/serve.md"), "design: serve");
});

Deno.test("a card counts only the files that belong to its concept", () => {
  const records = parseNameStatus(
    "\u001e" + ["a", "2026-12-01T00:00:00Z", "feat: x"].join("\u001f") +
      "\nM\tsrc/domain/serve/a.ts\nM\tsrc/domain/serve/b.ts\nM\tsrc/domain/events/bus.ts\n",
  );
  records[0].kind = "feature";
  const report = conceptReport(records);
  assertEquals(report.cards.length, 1);
  const card = report.cards[0];
  assertEquals(card.id, "serve");
  assertEquals(card.commits, 1);
  assertEquals(card.features, 1);
  assertEquals(card.from, "2026-12");
  assertEquals(card.groups.map((g) => g.label), ["a", "b"]);
  assertEquals("partsMap" in card, false);
});

Deno.test("design documents are claimed but never shown as active parts", () => {
  const records = parseNameStatus(
    "\u001e" + ["b", "2026-12-01T00:00:00Z", "feat: y"].join("\u001f") +
      "\nM\tdesign/primitives/serve.md\nM\tsrc/domain/serve/a.ts\n",
  );
  const report = conceptReport(records);
  assertEquals(report.cards[0].groups.map((g) => g.label), ["a"]);
});

Deno.test("a commit that only touches internal paths is counted, not shown", () => {
  const records = parseNameStatus(
    "\u001e" + ["c", "2026-12-01T00:00:00Z", "refactor: z"].join("\u001f") +
      "\nM\tsrc/domain/events/bus.ts\n",
  );
  const report = conceptReport(records);
  assertEquals(report.cards.length, 0);
  assertEquals(report.internal.commits, 1);
  assertEquals(report.unclaimed.commits, 0);
});

