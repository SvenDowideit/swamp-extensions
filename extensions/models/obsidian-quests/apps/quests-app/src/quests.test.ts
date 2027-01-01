import { describe, expect, test } from "bun:test";
import {
  countLabel,
  deedPercent,
  allDeeds,
  crossLinks,
  deedBadge,
  DEFAULT_VIEW,
  focusQueue,
  keyIntent,
  deedHash,
  focusFromHash,
  nextFocus,
  parseDeedHash,
  suggestionTooltip,
  suggestions,
  graphLayout,
  kanban,
  ladder,
  VIEWS,
  ellipsis,
  evidencePreview,
  pathState,
  pathThreshold,
  milestoneLabel,
  nextDeed,
  orderDeeds,
  pathPercent,
  pickSurvey,
  pickSurveyRecord,
  shortStamp,
  totalPercent,
  xpLabel,
  type Deed,
  type Survey,
} from "./quests.ts";

function deed(overrides: Partial<Deed> = {}): Deed {
  return {
    id: "d",
    tier: 1,
    title: "A deed",
    teaches: [],
    knowledge: "",
    docs: "https://obsidian.md/help/links",
    hint: "",
    check: "frontmatter.key",
    done: false,
    count: 0,
    threshold: 10,
    comparator: ">=",
    percent: false,
    progress: 0,
    xp: 100,
    evidence: [],
    evidenceTotal: 0,
    evidenceTruncated: false,
    ...overrides,
  };
}

const survey: Survey = {
  generatedAt: "2026-12-31T11:29:27.496Z",
  vaultRoot: "/vault",
  vaultRootSource: "argument",
  catalogueSource: "builtin",
  noteCount: 444,
  fileCount: 472,
  skipped: 1,
  truncated: false,
  excludedReports: 0,
  activity: {
    points: 640,
    earnedThisRun: 40,
    cumulative: true,
    lastSurveyAt: "2026-12-30T09:00:00.000Z",
    breakdown: [{ reason: "notes added", count: 4, points: 40 }],
    counters: {
      notes: 444,
      words: 120000,
      links: 1500,
      tags: 90,
      headings: 800,
      checkboxes: 40,
      properties: 18,
    },
  },
  totals: {
    xp: 700,
    xpAvailable: 2050,
    tier: 2,
    tierTitle: "Structure",
    tierCount: 5,
    nextTier: 3,
    nextTierAt: 900,
    deedsDone: 4,
    deedsTotal: 12,
  },
  paths: [
    {
      tier: 1,
      title: "Properties",
      description: "",
      knowledge: "A property is a YAML key.",
      docs: "https://obsidian.md/help/properties",
      xp: 150,
      xpAvailable: 400,
      deedsDone: 1,
      deedsTotal: 3,
      deeds: [deed({ id: "a", done: true, count: 31, progress: 1 })],
    },
  ],
};

describe("pickSurvey", () => {
  test("takes the newest version that is a survey", () => {
    const reply = {
      data: {
        results: [
          { version: 1, content: { bad: true } },
          { version: 3, content: survey },
          { version: 2, content: survey },
        ],
      },
    };
    expect(pickSurvey(reply)?.totals.xp).toBe(700);
  });

  test("the model comes from the record that supplied the survey", () => {
    const reply = {
      data: {
        results: [
          { version: 9, modelName: "other-vault", content: { nope: true } },
          { version: 2, modelName: "the-vault", content: survey },
        ],
      },
    };
    const picked = pickSurveyRecord(reply);
    expect(picked?.survey.totals.xp).toBe(700);
    expect(picked?.modelName).toBe("the-vault");
  });

  test("returns null when there is nothing usable", () => {
    expect(pickSurvey(undefined)).toBeNull();
    expect(pickSurvey({ data: { results: [] } })).toBeNull();
    expect(pickSurvey({ data: { results: [{ version: 1, content: {} }] } })).toBeNull();
  });
});

describe("labels", () => {
  test("xpLabel groups thousands", () => {
    expect(xpLabel(2050)).toBe("2,050");
    expect(xpLabel(7)).toBe("7");
  });

  test("countLabel carries the unit for percent deeds", () => {
    expect(countLabel(deed({ count: 31, threshold: 10 }))).toBe("31 / 10");
    expect(countLabel(deed({ count: 98, threshold: 10, percent: true }))).toBe("98% / 10%");
  });

  test("milestoneLabel counts down to the next path", () => {
    expect(milestoneLabel(survey)).toBe("Path 3 in 200 XP");
    expect(
      milestoneLabel({ ...survey, totals: { ...survey.totals, nextTier: null, nextTierAt: null } }),
    ).toBe("Every path reached.");
  });

  test("shortStamp trims to the minute", () => {
    expect(shortStamp("2026-12-31T11:29:27.496Z")).toBe("2026-12-31 11:29");
    expect(shortStamp("")).toBe("");
  });
});

describe("percentages", () => {
  test("deed, path and total percentages", () => {
    expect(deedPercent(deed({ progress: 0.2 }))).toBe(20);
    expect(deedPercent(deed({ progress: 1.4 }))).toBe(100);
    expect(pathPercent(survey.paths[0])).toBe(38);
    expect(totalPercent(survey)).toBe(34);
  });

  test("a path with no XP available is zero, not NaN", () => {
    expect(pathPercent({ ...survey.paths[0], xp: 0, xpAvailable: 0 })).toBe(0);
  });
});

describe("ordering", () => {
  test("done deeds sort first, then started, then untouched", () => {
    const deeds = [
      deed({ id: "untouched", count: 0 }),
      deed({ id: "done", done: true, count: 10 }),
      deed({ id: "started", count: 3 }),
    ];
    expect(orderDeeds(deeds).map((d) => d.id)).toEqual(["done", "started", "untouched"]);
  });

  test("nextDeed is the closest unfinished one", () => {
    const paths = [
      {
        ...survey.paths[0],
        deeds: [
          deed({ id: "far", progress: 0.1 }),
          deed({ id: "near", progress: 0.9 }),
          deed({ id: "done", done: true, progress: 1 }),
        ],
      },
    ];
    expect(nextDeed({ ...survey, paths })?.id).toBe("near");
    expect(
      nextDeed({ ...survey, paths: [{ ...paths[0], deeds: [deed({ done: true })] }] }),
    ).toBeNull();
  });
});

test("evidencePreview caps and counts the remainder from the true total", () => {
  const evidence = Array.from({ length: 25 }, (_, i) => `n${i}.md`);
  const preview = evidencePreview(
    { evidence, evidenceTotal: 437 },
    12,
  );
  expect(preview.shown).toHaveLength(12);
  // 437 orphans, not 25 shipped entries.
  expect(preview.more).toBe(425);
  expect(evidencePreview({ evidence: ["a.md"], evidenceTotal: 1 }, 12))
    .toEqual({ shown: ["a.md"], more: 0 });
});

describe("battle-pass vocabulary", () => {
  test("pathState distinguishes complete, started and untouched", () => {
    expect(pathState({ ...survey.paths[0], deedsDone: 3, deedsTotal: 3 })).toBe(
      "complete",
    );
    expect(pathState({ ...survey.paths[0], deedsDone: 1, deedsTotal: 3 })).toBe(
      "in-progress",
    );
    expect(pathState({ ...survey.paths[0], deedsDone: 0, deedsTotal: 3 })).toBe(
      "untouched",
    );
  });

  test("deedBadge reads complete +XP or N / M", () => {
    expect(deedBadge(deed({ done: true, xp: 150 }))).toEqual({
      state: "complete",
      xp: "+150",
    });
    expect(deedBadge(deed({ count: 2, threshold: 5, xp: 150 }))).toEqual({
      state: "2 / 5",
      xp: "+150",
    });
    expect(
      deedBadge(deed({ count: 10.43, threshold: 10, percent: true, xp: 200 })),
    ).toEqual({ state: "10.4% / 10%", xp: "+200" });
  });

  test("ellipsis cuts at a word boundary and marks the cut", () => {
    expect(ellipsis("short text", 40)).toBe("short text");
    const long = "one two three four five six seven eight nine ten";
    const cut = ellipsis(long, 20);
    expect(cut.endsWith("…")).toBe(true);
    expect(cut.length).toBeLessThanOrEqual(21);
  });

  test("pathThreshold sums the paths before it", () => {
    expect(pathThreshold(survey, 1)).toBe(0);
    expect(pathThreshold(survey, 2)).toBe(400);
  });
});

describe("layouts", () => {
  const twoPaths: Survey = {
    ...survey,
    paths: [
      survey.paths[0],
      {
        tier: 2,
        title: "Linking",
        description: "",
        knowledge: "",
        docs: "",
        xp: 0,
        xpAvailable: 500,
        deedsDone: 0,
        deedsTotal: 2,
        deeds: [
          deed({
            id: "b1",
            tier: 2,
            teaches: ["linking"],
            count: 3,
            threshold: 5,
            progress: 0.6,
            xp: 200,
          }),
          deed({
            id: "b2",
            tier: 2,
            teaches: ["linking", "graph"],
            count: 0,
            threshold: 1,
            xp: 300,
          }),
        ],
      },
    ],
  };

  test("every view is reachable by id and named once", () => {
    expect(new Set(VIEWS.map((v) => v.id)).size).toBe(VIEWS.length);
    expect(VIEWS.length).toBe(11);
  });

  test("kanban splits deeds by state", () => {
    const columns = kanban(twoPaths);
    expect(columns.complete.map((d) => d.id)).toEqual(["a"]);
    expect(columns.inProgress.map((d) => d.id)).toEqual(["b1"]);
    expect(columns.untouched.map((d) => d.id)).toEqual(["b2"]);
  });

  test("focusQueue orders by closeness, then by XP", () => {
    expect(focusQueue(twoPaths).map((d) => d.id)).toEqual(["b1", "b2"]);
    expect(focusQueue(twoPaths, 1).map((d) => d.id)).toEqual(["b1"]);
  });

  test("crossLinks joins deeds that share a teaches token", () => {
    const edges = crossLinks(twoPaths);
    expect(edges).toEqual([
      { a: "b1", b: "b2", token: "linking" },
    ]);
  });

  test("crossLinks drops a token shared by too many deeds", () => {
    const many = {
      ...twoPaths,
      paths: [{
        ...twoPaths.paths[1],
        deeds: Array.from({ length: 6 }, (_, i) =>
          deed({ id: `m${i}`, tier: 2, teaches: ["common"] })),
      }],
    };
    expect(crossLinks(many)).toEqual([]);
  });

  test("ladder marks reached, current and locked rungs", () => {
    const rungs = ladder(twoPaths);
    expect(rungs[0].threshold).toBe(0);
    expect(rungs[1].threshold).toBe(400);
    // 700 XP: path 1 is reached, path 2 is where the score sits.
    expect(rungs[0].state).toBe("reached");
    expect(rungs[1].state).toBe("current");
  });

  test("graphLayout puts every path and deed on the canvas, deterministically", () => {
    const first = graphLayout(twoPaths);
    const second = graphLayout(twoPaths);
    // two paths plus their three deeds
    expect(first.nodes.length).toBe(5);
    expect(first.nodes.filter((n) => n.kind === "path").length).toBe(2);
    expect(first.nodes.filter((n) => n.kind === "deed").length).toBe(3);
    expect(first.nodes[0]).toEqual(second.nodes[0]);
    expect(first.nodes.every((n) => Number.isFinite(n.x) && Number.isFinite(n.y)))
      .toBe(true);
  });

  test("allDeeds flattens every path", () => {
    expect(allDeeds(twoPaths).map((d) => d.id).sort()).toEqual(["a", "b1", "b2"]);
  });
});

describe("keyIntent", () => {
  test("a bare v toggles, digits pick, modifiers are left alone", () => {
    expect(keyIntent({ key: "v" }, 11)).toEqual({ kind: "toggle" });
    expect(keyIntent({ key: "V" }, 11)).toEqual({ kind: "toggle" });
    expect(keyIntent({ key: "3" }, 11)).toEqual({ kind: "pick", index: 3 });
    // Cmd-V is paste, not a layout menu.
    expect(keyIntent({ key: "v", metaKey: true }, 11)).toBeNull();
    expect(keyIntent({ key: "v", ctrlKey: true }, 11)).toBeNull();
    expect(keyIntent({ key: "v", altKey: true }, 11)).toBeNull();
  });

  test("a keypress aimed at a text field is never intercepted", () => {
    expect(keyIntent({ key: "v", target: { tagName: "INPUT" } }, 11)).toBeNull();
    expect(keyIntent({ key: "v", target: { tagName: "TEXTAREA" } }, 11)).toBeNull();
    expect(
      keyIntent({ key: "v", target: { tagName: "DIV", isContentEditable: true } }, 11),
    ).toBeNull();
  });

  test("digits beyond the view count and other keys do nothing", () => {
    expect(keyIntent({ key: "0" }, 11)).toBeNull();
    expect(keyIntent({ key: "9" }, 4)).toBeNull();
    expect(keyIntent({ key: "q" }, 11)).toBeNull();
  });
});

test("the app opens on three path columns", () => {
  expect(DEFAULT_VIEW).toBe("paths-3");
  expect(VIEWS.some((view) => view.id === DEFAULT_VIEW)).toBe(true);
});

describe("suggestions", () => {
  const base: Survey = { ...survey, paths: [] };

  function path(tier: number, deeds: Deed[]) {
    return {
      tier,
      title: `Path ${tier}`,
      description: "",
      knowledge: "",
      docs: "",
      xp: deeds.filter((d) => d.done).length * 100,
      xpAvailable: deeds.length * 100,
      deedsDone: deeds.filter((d) => d.done).length,
      deedsTotal: deeds.length,
      deeds,
    };
  }

  test("mixes a new feature, a related trick and a cheap finish", () => {
    const s: Survey = {
      ...base,
      paths: [
        path(1, [
          deed({ id: "done", done: true, teaches: ["wikilinks"], progress: 1 }),
          // Already has the shared feature: a trick next to it, not new.
          deed({ id: "near", teaches: ["wikilinks"], count: 2, threshold: 10, progress: 0.2 }),
          // Never touched: no token in common with anything done.
          deed({ id: "fresh", teaches: ["dataview"], xp: 300, progress: 0 }),
          // Close to done and part of the same feature.
          deed({ id: "close", teaches: ["wikilinks"], count: 9, threshold: 10, progress: 0.9 }),
        ]),
      ],
    };
    const picked = suggestions(s, { new: 1, related: 1, finish: 1 });
    const kinds = picked.map((entry) => entry.kind);
    // New first, then a related trick, then the cheap finish.
    expect(kinds).toEqual(["new", "related", "finish"]);
    expect(picked[0].deed.id).toBe("fresh");
    expect(picked[1].deed.id).toBe("close");
    // The cheap finish is then the next-closest, not a repeat.
    expect(picked[2].deed.id).toBe("near");
    expect(picked[0].reason).toContain("dataview");
  });

  test("never repeats a deed, and never suggests a finished one", () => {
    const s: Survey = {
      ...base,
      paths: [
        path(1, [
          deed({ id: "a", teaches: ["x"], count: 9, threshold: 10, progress: 0.9 }),
          deed({ id: "b", teaches: ["x"], count: 1, threshold: 10, progress: 0.1 }),
          deed({ id: "c", teaches: ["y"], progress: 0 }),
          deed({ id: "z", done: true, teaches: ["y"], progress: 1 }),
        ]),
      ],
    };
    const picked = suggestions(s, { new: 1, related: 1, finish: 1 });
    const ids = picked.map((entry) => entry.deed.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).not.toContain("z");
    expect(picked.every((entry) => !entry.deed.done)).toBe(true);
  });

  test("respects the limit and still fills it when the vault is sparse", () => {
    const s: Survey = {
      ...base,
      paths: [path(1, [deed({ id: "only", teaches: ["x"], progress: 0 })])],
    };
    expect(suggestions(s, { new: 1, related: 1, finish: 1 }).length).toBe(1);
    expect(suggestions(s, { new: 1, related: 0, finish: 0 }).length).toBe(1);
    expect(suggestions({ ...base, paths: [] }, { new: 2, related: 2, finish: 1 }).length).toBe(0);
  });
});

describe("the default suggestion quota", () => {
  const base: Survey = { ...survey, paths: [] };
  const p = (deeds: Deed[]) => ({
    tier: 1,
    title: "Path 1",
    description: "",
    knowledge: "",
    docs: "",
    xp: 0,
    xpAvailable: deeds.length * 100,
    deedsDone: deeds.filter((d) => d.done).length,
    deedsTotal: deeds.length,
    deeds,
  });

  test("two new, two tricks, one close — five in all", () => {
    const s: Survey = {
      ...base,
      paths: [
        p([
          deed({ id: "done", done: true, teaches: ["base"] }),
          deed({ id: "n1", teaches: ["one"], xp: 300 }),
          deed({ id: "n2", teaches: ["two"], xp: 200 }),
          deed({ id: "t1", teaches: ["base"], xp: 200, progress: 0.5 }),
          deed({ id: "t2", teaches: ["base"], xp: 100, progress: 0.2 }),
          deed({ id: "c1", teaches: ["base"], count: 9, threshold: 10, progress: 0.9 }),
        ]),
      ],
    };
    const picked = suggestions(s);
    expect(picked.length).toBe(5);
    expect(picked.filter((entry) => entry.kind === "new").length).toBe(2);
    expect(picked.filter((entry) => entry.kind === "related").length).toBe(2);
    expect(picked.filter((entry) => entry.kind === "finish").length).toBe(1);
  });

  test("the tooltip explains the suggestion in more than one line", () => {
    const s: Survey = {
      ...base,
      paths: [p([deed({ id: "only", teaches: ["dataview"], xp: 250 })])],
    };
    const [suggestion] = suggestions(s);
    const tip = suggestionTooltip(s, suggestion);
    expect(tip).toContain("+250 XP");
    expect(tip).toContain("Path 1: Path 1");
    expect(tip).toContain("Progress 0 / 10");
    expect(tip).toContain("Teaches: dataview");
    expect(tip).toContain("Docs: obsidian.md");
    expect(tip.split("\n").length).toBeGreaterThan(5);
  });

  test("a deed hash round-trips", () => {
    expect(deedHash("properties-type")).toBe("#deed=properties-type");
    expect(parseDeedHash("#deed=properties-type")).toBe("properties-type");
    expect(parseDeedHash("#deed=a%20b")).toBe("a b");
    expect(parseDeedHash("#other=1")).toBeNull();
    expect(parseDeedHash("")).toBeNull();
  });
});

describe("focus requests", () => {
  test("the same deed twice is two different requests", () => {
    const first = nextFocus(null, "properties-type");
    const second = nextFocus(first, "properties-type");
    const third = nextFocus(second, "properties-type");
    expect(first).toEqual({ id: "properties-type", nonce: 1 });
    expect(second.nonce).toBe(2);
    expect(third.nonce).toBe(3);
    // The id is unchanged, which is exactly why the nonce has to exist.
    expect(second.id).toBe(first.id);
  });

  test("a different deed continues the count rather than restarting it", () => {
    const a = nextFocus(null, "a");
    const b = nextFocus(a, "b");
    expect(b).toEqual({ id: "b", nonce: 2 });
  });

  test("a hash produces a request, and a non-deed hash does not", () => {
    expect(focusFromHash("#deed=d3")).toEqual({ id: "d3", nonce: 1 });
    expect(focusFromHash("#other=1")).toBeNull();
    expect(focusFromHash("")).toBeNull();
  });
});
