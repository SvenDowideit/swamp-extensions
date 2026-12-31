import { describe, expect, test } from "bun:test";
import {
  countLabel,
  deedPercent,
  deedBadge,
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
