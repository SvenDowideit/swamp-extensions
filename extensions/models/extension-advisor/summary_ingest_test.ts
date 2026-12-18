import { assertEquals } from "jsr:@std/assert@1";
import { looksLikeCode, parseSummaries, rejectReason } from "./summary_ingest.ts";

Deno.test("rejectReason wants a title, a detail, and no code talk", () => {
  assertEquals(rejectReason({ id: "a" }), "no title");
  assertEquals(
    rejectReason({
      id: "a",
      title: "The v3 commit log datastore",
      detail: [
        "Keeps every change in one append-only log.",
        "swamp datastore setup --format 3 writes it.",
      ],
    }),
    null,
  );
  assertEquals(
    rejectReason({
      id: "a",
      title: "A module for reading rows",
      detail: ["Reads the rows a behavior wrote.", "Nothing else here at all."],
    }),
    "mentions module",
  );
  assertEquals(
    rejectReason({ id: "a", title: "Only a title here", detail: [] }),
    "needs two lines",
  );
});

Deno.test("rejectReason drops a detail that only restates the title", () => {
  assertEquals(
    rejectReason({
      id: "a",
      title: "The v3 commit log datastore",
      detail: ["Commit log datastore here.", "Commit log datastore again."],
    }),
    "title repeats detail",
  );
  // a long detail may legitimately reuse the subject words
  assertEquals(
    rejectReason({
      id: "a",
      title: "The v3 commit log datastore",
      detail: [
        "The datastore keeps every change as one append-only commit log, so a",
        "crash cannot tear a record, and two machines can share the history.",
      ],
    }),
    null,
  );
});

Deno.test("looksLikeCode spots identifiers, not flags", () => {
  assertEquals(looksLikeCode("serve hostStopTimeout"), true);
  assertEquals(looksLikeCode("swamp serve host --stop-timeout 10"), false);
});

Deno.test("parseSummaries survives fences, prose and truncation", () => {
  const one = JSON.stringify([{
    id: "a",
    title: "Recover an interrupted run",
    when: "the nightly run died and three steps had passed.",
    detail: [
      "Restores a run from its last checkpoint, keeping finished output.",
      "swamp workflow recover prints the run id and the step it resumes.",
    ],
  }]);
  const fenced = "Here you go:\n```json\n" + one + "\n```";
  const parsed = parseSummaries(fenced);
  assertEquals(parsed.items.length, 1);
  assertEquals(parsed.items[0].title, "Recover an interrupted run");
  assertEquals(parsed.items[0].points.length, 2);
  assertEquals(parsed.rejected.length, 0);

  const truncated = one.slice(0, one.length - 30);
  const half = parseSummaries(truncated);
  assertEquals(half.items.length, 0);
});

Deno.test("parseSummaries keeps a missing when empty and drops duplicates", () => {
  const text = JSON.stringify([
    {
      id: "a",
      title: "The v3 commit log datastore",
      detail: [
        "Keeps every change in one append-only log on disk or a bucket.",
        "swamp datastore setup --format 3 writes that format.",
      ],
    },
    {
      id: "a",
      title: "The v3 commit log datastore",
      detail: [
        "Keeps every change in one append-only log on disk or a bucket.",
        "swamp datastore setup --format 3 writes that format.",
      ],
    },
  ]);
  const parsed = parseSummaries(text);
  assertEquals(parsed.items.length, 1);
  assertEquals(parsed.items[0].when, "");
});

