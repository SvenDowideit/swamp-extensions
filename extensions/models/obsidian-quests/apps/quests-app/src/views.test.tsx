import { describe, expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

// The dashboard serves the UI kit at runtime, so swap it for stubs first.
mock.module("@swamp-club/ui", () => import("./test-ui-shim.tsx"));

const {
  HeaderStrip, PathPanel, PathGrid, TreeView, LadderView, KanbanView,
  FocusView, GraphView, DeedBox, DeedLine,
} = await import("./layouts.tsx");
const { ViewSwitcher } = await import("./switcher.tsx");
const { focusQueue, VIEWS } = await import("./quests.ts");
type Survey = import("./quests.ts").Survey;
type Deed = import("./quests.ts").Deed;

/**
 * Every layout rendered to markup against a real-shaped survey.
 *
 * This catches what a screenshot catches and a type-check does not: a view that
 * throws on a deed with no evidence, a path with no deeds, or an activity block
 * with no breakdown.
 */
function deed(overrides: Partial<Deed> = {}): Deed {
  return {
    id: "d1",
    tier: 1,
    title: "Give ten notes a type",
    teaches: ["frontmatter"],
    knowledge: "A property is a YAML key, and Obsidian treats a few specially.",
    docs: "https://obsidian.md/help/properties",
    hint: "Add a type property.",
    check: "frontmatter.key",
    done: false,
    count: 3,
    threshold: 10,
    comparator: ">=",
    percent: false,
    progress: 0.3,
    xp: 120,
    evidence: ["a.md", "b.md"],
    evidenceTotal: 3,
    evidenceTruncated: false,
    ...overrides,
  };
}

const survey = {
  generatedAt: "2027-01-01T00:00:00.000Z",
  vaultRoot: "/vault",
  vaultRootSource: "argument",
  catalogueSource: "builtin",
  noteCount: 441,
  fileCount: 472,
  skipped: 1,
  truncated: false,
  excludedReports: 1,
  totals: {
    xp: 700,
    xpAvailable: 1000,
    tier: 2,
    tierTitle: "Structure",
    tierCount: 2,
    nextTier: 3,
    nextTierAt: 900,
    deedsDone: 1,
    deedsTotal: 3,
  },
  activity: {
    points: 40,
    earnedThisRun: 10,
    cumulative: true,
    lastSurveyAt: "2026-12-31T00:00:00.000Z",
    breakdown: [{ reason: "notes added", count: 1, points: 10 }],
    written: { notes: 1, words: 120 },
    machineOnlyNotes: 3,
    counters: {
      notes: 441,
      words: 1000,
      links: 20,
      tags: 5,
      headings: 30,
      checkboxes: 4,
      properties: 6,
    },
  },
  suggestions: [
    {
      id: "d2",
      title: "Give ten notes a type",
      kind: "new" as const,
      cost: "habit" as const,
      reason: "you have not used templates yet",
      xp: 120,
      hint: "Add a type property.",
      docs: "https://obsidian.md/help/properties",
      tier: 2,
      pathTitle: "Structure",
    },
    {
      id: "d3",
      title: "Reach 150 wikilinks",
      kind: "finish" as const,
      cost: "habit" as const,
      reason: "3 of 10 already",
      xp: 150,
      hint: "Link as you write.",
      docs: "https://obsidian.md/help/links",
      tier: 2,
      pathTitle: "Structure",
    },
  ],
  paths: [
    {
      tier: 1,
      title: "Properties",
      description: "Notes carry typed fields.",
      knowledge: "Properties are YAML.",
      docs: "https://obsidian.md/help/properties",
      xp: 120,
      xpAvailable: 400,
      deedsDone: 1,
      deedsTotal: 2,
      deeds: [deed({ done: true, count: 10, progress: 1 })],
    },
    {
      tier: 2,
      title: "Structure",
      description: "Stop rewriting the same shape.",
      knowledge: "Templates are notes.",
      docs: "https://obsidian.md/help/plugins/templates",
      xp: 0,
      xpAvailable: 600,
      deedsDone: 0,
      deedsTotal: 2,
      deeds: [
        deed({ id: "d2", tier: 2, teaches: ["templates"], count: 0, progress: 0 }),
        // A deed with no evidence at all, which is where a layout tends to throw.
        deed({ id: "d3", tier: 2, teaches: ["templates"], evidence: [], evidenceTotal: 0 }),
      ],
    },
  ],
} as unknown as Survey;

describe("every layout renders", () => {
  test("path panel and path grid", () => {
    const panel = renderToStaticMarkup(
      <PathPanel survey={survey} path={survey.paths[1]} />,
    );
    expect(panel).toContain("Structure");
    expect(panel).toContain("details");
    for (const columns of [2, 3, 4] as const) {
      const html = renderToStaticMarkup(
        <PathGrid survey={survey} path={survey.paths[1]} columns={columns} />,
      );
      expect(html).toContain("Templates are notes.");
    }
  });

  test("tree, ladder, kanban, focus and graph", () => {
    expect(renderToStaticMarkup(<TreeView survey={survey} />)).toContain("Tree");
    expect(renderToStaticMarkup(<LadderView survey={survey} />)).toContain("The rail");
    expect(renderToStaticMarkup(<KanbanView survey={survey} />)).toContain("Untouched");
    expect(
      renderToStaticMarkup(<FocusView survey={survey} queue={focusQueue(survey, 5)} />),
    ).toContain("Next up");
    expect(renderToStaticMarkup(<GraphView survey={survey} />)).toContain("<svg");
  });

  test("a deed box and a deed line both render their badge", () => {
    const box = renderToStaticMarkup(<DeedBox deed={deed()} />);
    expect(box).toContain("3 / 10");
    expect(box).toContain("+120");
    expect(renderToStaticMarkup(<DeedLine deed={deed({ done: true })} />)).toContain(
      "complete",
    );
  });

  test("the header shows score on both sides of every box", () => {
    const html = renderToStaticMarkup(<HeaderStrip survey={survey} />);
    // Position: the tier on the left, the track tally and the map on the right.
    expect(html).toContain("Position");
    expect(html).toContain("0 done · 1 started · 1 left");
    // One dot per path, each titled with its own state.
    expect(html.match(/rounded-full bg-/g)).toBeDefined();
    expect(html).toContain("1. Properties");
    // Deed XP: the total on the left, activity and the counters on the right.
    expect(html).toContain("Activity");
    expect(html).toContain("+10");
    // authorship, not activity: what the person wrote, not what a job rewrote
    expect(html).toContain("1 notes by you · 120 words");
    // Next up: the suggestions the behaviour sent, with why each is made.
    expect(html).toContain("Next up");
    expect(html).toContain("new");
    expect(html).toContain("Give ten notes a type");
    expect(html).toContain("Reach 150 wikilinks");
  });

  test("every header box and path card can shrink to its column", () => {
    const html = renderToStaticMarkup(<HeaderStrip survey={survey} />);
    // Three grid children; without min-w-0 a long truncate string widens the
    // track and the page scrolls sideways.
    const cards = html.match(/data-ui="card"/g) ?? [];
    expect(cards.length).toBe(3);
    expect((html.match(/min-w-0/g) ?? []).length).toBeGreaterThan(9);
    expect(html).toContain("overflow-hidden");
    const panel = renderToStaticMarkup(
      <PathPanel survey={survey} path={survey.paths[1]} />,
    );
    expect(panel).toContain("min-w-0");
  });

  test("a suggestion carries a link that opens the deed", () => {
    const opened: string[] = [];
    const html = renderToStaticMarkup(
      <HeaderStrip survey={survey} onOpenDeed={(id) => opened.push(id)} />,
    );
    // The deed title itself is the deep link: no separate "open" affordance.
    expect(html).toContain('href="#deed=d2"');
    expect(html).not.toContain(">open<");
    // The tooltip is multi-line and names the path, the cost and the docs.
    expect(html).toContain("Path 2: Structure");
    expect(html).toContain("Cost:");
    expect(html).toContain("Docs: obsidian.md");
  });

  test("documentation is attached to the feature chip, not its own line", () => {
    const html = renderToStaticMarkup(
      <PathPanel survey={survey} path={survey.paths[0]} focus={{ id: "d1", nonce: 1 }} />,
    );
    expect(html).toContain("Documentation for frontmatter");
    expect(html).not.toContain("Documentation →");
    // the chip itself carries the href
    expect(html).toContain('href="https://obsidian.md/help/properties"');
  });

  test("a focused deed opens in place, inside its own path", () => {
    const closed = renderToStaticMarkup(
      <PathPanel survey={survey} path={survey.paths[1]} defaultOpen={false} />,
    );
    // collapsed: no deed rows at all
    expect(closed).not.toContain("Evidence");

    const focused = renderToStaticMarkup(
      <PathPanel
        survey={survey}
        path={survey.paths[1]}
        defaultOpen={false}
        focus={{ id: "d2", nonce: 1 }}
      />,
    );
    // The path opens because the deed lives in it, the deed opens itself, and
    // the row carries the id the app scrolls to. No separate panel is rendered.
    expect(focused).toContain('id="deed-d2"');
    // the row is open (aria-expanded) and highlighted, and its detail is there
    expect(focused).toContain('aria-expanded="true"');
    expect(focused).toContain("bg-primary/5");
    expect(focused).toContain("A property is a YAML key");
    expect(focused).toContain(">hide<");
  });

  test("a focused deed opens in the box grid and the kanban too", () => {
    const grid = renderToStaticMarkup(
      <PathGrid survey={survey} path={survey.paths[1]} columns={2} focus={{ id: "d2", nonce: 1 }} />,
    );
    expect(grid).toContain('id="deed-d2"');
    const kanban = renderToStaticMarkup(
      <KanbanView survey={survey} focus={{ id: "d2", nonce: 1 }} />,
    );
    expect(kanban).toContain('id="deed-d2"');
  });

  test("the switcher lists every view and marks the current one", () => {
    const html = renderToStaticMarkup(
      <ViewSwitcher
        views={VIEWS}
        current={"graph" as never}
        onChange={() => {}}
        open
        setOpen={() => {}}
      />,
    );
    for (const view of VIEWS) expect(html).toContain(view.name);
    expect(VIEWS.length).toBe(11);
  });
});
