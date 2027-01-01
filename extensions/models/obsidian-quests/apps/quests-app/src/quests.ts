/**
 * Shapes and pure helpers for the Obsidian quests app.
 *
 * The app is a view: every number here came from a `survey` resource written by
 * the behaviour. Nothing is recomputed, so the app cannot disagree with the
 * score the workflow published into the vault.
 *
 * The helpers are exported for `bun test`, which is why they are plain functions
 * rather than inline JSX.
 *
 * @module
 */

/** One scored deed, as `survey` writes it. */
export type Deed = {
  id: string;
  tier: number;
  title: string;
  teaches: string[];
  knowledge: string;
  docs: string;
  hint: string;
  check: string;
  done: boolean;
  count: number;
  threshold: number;
  comparator: string;
  percent: boolean;
  progress: number;
  xp: number;
  evidence: string[];
  evidenceTotal: number;
  evidenceTruncated: boolean;
};

/** One path (tier) of the quest line. */
export type QuestPath = {
  tier: number;
  title: string;
  description: string;
  knowledge: string;
  docs: string;
  xp: number;
  xpAvailable: number;
  deedsDone: number;
  deedsTotal: number;
  deeds: Deed[];
};

/** The `quests` resource: a whole survey. */
export type Survey = {
  generatedAt: string;
  vaultRoot: string;
  vaultRootSource: string;
  catalogueSource: string;
  deedsPath?: string;
  noteCount: number;
  fileCount: number;
  skipped: number;
  truncated: boolean;
  excludedReports: number;
  totals: {
    xp: number;
    xpAvailable: number;
    tier: number;
    tierTitle: string;
    tierCount: number;
    nextTier: number | null;
    nextTierAt: number | null;
    deedsDone: number;
    deedsTotal: number;
  };
  activity: {
    points: number;
    earnedThisRun: number;
    cumulative: boolean;
    lastSurveyAt: string | null;
    breakdown: Array<{ reason: string; count: number; points: number }>;
    counters: {
      notes: number;
      words: number;
      links: number;
      tags: number;
      headings: number;
      checkboxes: number;
      properties: number;
    };
  };
  paths: QuestPath[];
};

/** Validate the shape loosely, so an older resource cannot crash the view. */
export function isSurvey(value: unknown): value is Survey {
  const candidate = value as Survey | null;
  // `activity` is checked too: it arrived with the 15-path catalogue, and a
  // resource written before it would otherwise crash the view on `.points`.
  return Boolean(
    candidate &&
      typeof candidate === "object" &&
      candidate.totals &&
      candidate.activity &&
      typeof candidate.activity.points === "number" &&
      Array.isArray(candidate.paths),
  );
}

/** A survey plus the model that wrote it. */
export type PickedSurvey = { survey: Survey; modelName: string | null };

/**
 * Pick the newest survey out of a `data.query` reply.
 *
 * `results` carries every version the predicate matched; the highest version
 * wins, and anything that is not a survey is ignored rather than thrown. The
 * `modelName` comes from the same record that supplied the survey, so a
 * Re-survey acts on the model whose numbers are on screen rather than on
 * whichever model happened to be first in the reply.
 */
export function pickSurveyRecord(reply: unknown): PickedSurvey | null {
  const results = (reply as {
    data?: {
      results?: { content?: unknown; version?: number; modelName?: string }[];
    };
  })?.data?.results;
  if (!Array.isArray(results) || results.length === 0) return null;
  const sorted = [...results].sort(
    (a, b) => (b.version ?? 0) - (a.version ?? 0),
  );
  for (const result of sorted) {
    if (isSurvey(result.content)) {
      return {
        survey: result.content,
        modelName: typeof result.modelName === "string" ? result.modelName : null,
      };
    }
  }
  return null;
}

/** The survey alone, for callers that do not need its model. */
export function pickSurvey(reply: unknown): Survey | null {
  return pickSurveyRecord(reply)?.survey ?? null;
}

/** Which state a path is in, in the language of a battle pass. */
export type PathState = "complete" | "in-progress" | "untouched";

/** A path's state: every deed, some deeds, or none. */
export function pathState(path: QuestPath): PathState {
  if (path.deedsTotal > 0 && path.deedsDone === path.deedsTotal) return "complete";
  return path.deedsDone > 0 ? "in-progress" : "untouched";
}

/** The XP at which a path opens: its cumulative threshold. */
export function pathThreshold(survey: Survey, tier: number): number {
  let total = 0;
  for (const path of survey.paths) {
    if (path.tier >= tier) break;
    total += path.xpAvailable;
  }
  return total;
}

/**
 * The badge beside a deed, in the shape a battle pass uses: `complete +150`
 * when it is done, `2 / 5 · +150` while it is not.
 */
export function deedBadge(deed: Deed): { state: string; xp: string } {
  const unit = deed.percent ? "%" : "";
  const count = deed.percent
    ? Math.round(deed.count * 10) / 10
    : deed.count;
  return {
    state: deed.done ? "complete" : `${count}${unit} / ${deed.threshold}${unit}`,
    xp: `+${deed.xp}`,
  };
}

/** A short, stable label for the check a deed runs, shown as a chip. */
export function checkChip(deed: Deed): string {
  return deed.check;
}

/** Cut a string at a word boundary, for a one-line preview. */
export function ellipsis(text: string, max = 120): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** The doc URL, or null when it is not an http(s) link. */
export function docsLink(docs: string | undefined): string | null {
  if (!docs) return null;
  return /^https?:\/\//.test(docs) ? docs : null;
}

/** Thousands separators, so 2050 reads as 2,050. */
export function xpLabel(value: number): string {
  return value.toLocaleString("en-AU");
}

/** Whole-percent completeness of a deed, 0–100. */
export function deedPercent(deed: Deed): number {
  return Math.max(0, Math.min(100, Math.round(deed.progress * 100)));
}

/** Whole-percent completeness of a path, 0–100. */
export function pathPercent(path: QuestPath): number {
  return path.xpAvailable === 0
    ? 0
    : Math.round((path.xp / path.xpAvailable) * 100);
}

/** Whole-percent completeness of the whole quest line, 0–100. */
export function totalPercent(survey: Survey): number {
  const { xp, xpAvailable } = survey.totals;
  return xpAvailable === 0 ? 0 : Math.round((xp / xpAvailable) * 100);
}

/**
 * The count as it should read beside a threshold, with its comparator.
 *
 * A percentage deed's count is exact (10.43), because the comparison is; the
 * label rounds it, because a person reading 10.43% wants "10%".
 */
export function countLabel(deed: Deed): string {
  const unit = deed.percent ? "%" : "";
  // One decimal for a percentage: the comparison is exact, so rounding 10.43 to
  // "10%" beside an unticked box would make the app disagree with the score.
  const value = deed.percent
    ? Math.round(deed.count * 10) / 10
    : deed.count;
  return `${value}${unit} / ${deed.threshold}${unit}`;
}

/** One line describing what stands between here and the next path. */
export function milestoneLabel(survey: Survey): string {
  const { nextTier, nextTierAt, xp } = survey.totals;
  if (nextTier === null || nextTierAt === null) return "Every path reached.";
  const remaining = Math.max(0, nextTierAt - xp);
  return `Path ${nextTier} in ${xpLabel(remaining)} XP`;
}

/** Done deeds first, then in-progress, then untouched — each in catalogue order. */
export function orderDeeds(deeds: Deed[]): Deed[] {
  const rank = (deed: Deed) => (deed.done ? 0 : deed.count > 0 ? 1 : 2);
  return [...deeds].sort((a, b) => rank(a) - rank(b));
}

/** The next deed worth doing: the closest unfinished one, else the first. */
export function nextDeed(survey: Survey): Deed | null {
  const open = survey.paths
    .flatMap((path) => path.deeds)
    .filter((deed) => !deed.done);
  if (open.length === 0) return null;
  return [...open].sort((a, b) => b.progress - a.progress)[0];
}

/**
 * Cap an evidence list for display, reporting how many were held back.
 *
 * `total` is the deed's whole count, not the length of the shipped list: the
 * behaviour caps the list and reports the true total beside it.
 */
export function evidencePreview(
  deed: Pick<Deed, "evidence" | "evidenceTotal">,
  limit = 12,
): { shown: string[]; more: number } {
  const shown = deed.evidence.slice(0, limit);
  const total = Math.max(deed.evidenceTotal ?? deed.evidence.length, shown.length);
  return { shown, more: total - shown.length };
}

/** `2026-12-31T11:29:27.496Z` → `2026-12-31 11:29`. */
export function shortStamp(iso: string): string {
  if (!iso || iso.length < 16) return iso ?? "";
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)}`;
}

// ---------------------------------------------------------------------------
// Layouts
// ---------------------------------------------------------------------------

/** Every way the app can draw the same survey. */
export type ViewId =
  | "linear"
  | "paths-2"
  | "paths-3"
  | "deeds-2"
  | "deeds-3"
  | "deeds-4"
  | "tree"
  | "graph"
  | "ladder"
  | "kanban"
  | "focus";

/** The switcher's catalogue, grouped so eleven options stay readable. */
export const VIEWS: Array<{ id: ViewId; name: string; group: string }> = [
  { id: "linear", name: "Linear", group: "paths" },
  { id: "paths-2", name: "2 paths", group: "paths" },
  { id: "paths-3", name: "3 paths", group: "paths" },
  { id: "deeds-2", name: "deeds ×2", group: "deeds" },
  { id: "deeds-3", name: "deeds ×3", group: "deeds" },
  { id: "deeds-4", name: "deeds ×4", group: "deeds" },
  { id: "tree", name: "Tree", group: "shape" },
  { id: "graph", name: "Graph", group: "shape" },
  { id: "ladder", name: "Ladder", group: "other" },
  { id: "kanban", name: "Kanban", group: "other" },
  { id: "focus", name: "Focus", group: "other" },
];

/** The layout the app opens with, before anyone has chosen one. */
export const DEFAULT_VIEW: ViewId = "paths-3";

/** Every deed in the survey, flattened. */
export function allDeeds(survey: Survey): Deed[] {
  return survey.paths.flatMap((path) => path.deeds);
}

/** An edge between two deeds that share something, for the graph view. */
export type DeedEdge = { a: string; b: string; token: string };

/**
 * Cross-path links: deeds that share a `teaches` token.
 *
 * A token shared by more than `max` deeds is dropped, because every deed
 * teaching "settings" would draw a hairball rather than a relationship.
 */
export function crossLinks(survey: Survey, max = 4): DeedEdge[] {
  const byToken = new Map<string, Deed[]>();
  for (const deed of allDeeds(survey)) {
    for (const token of deed.teaches) {
      const key = token.toLowerCase();
      if (!byToken.has(key)) byToken.set(key, []);
      byToken.get(key)!.push(deed);
    }
  }
  const edges: DeedEdge[] = [];
  const seen = new Set<string>();
  for (const [token, deeds] of byToken) {
    if (deeds.length < 2 || deeds.length > max) continue;
    for (let i = 0; i < deeds.length; i++) {
      for (let j = i + 1; j < deeds.length; j++) {
        const [a, b] = [deeds[i], deeds[j]].sort((x, y) => x.id.localeCompare(y.id));
        const key = `${a.id}|${b.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        edges.push({ a: a.id, b: b.id, token });
      }
    }
  }
  return edges;
}

/** Kanban columns: the deeds grouped by state. */
export function kanban(
  survey: Survey,
): { complete: Deed[]; inProgress: Deed[]; untouched: Deed[] } {
  const deeds = allDeeds(survey);
  return {
    complete: deeds.filter((deed) => deed.done),
    inProgress: deeds.filter((deed) => !deed.done && deed.count > 0),
    untouched: deeds.filter((deed) => !deed.done && deed.count === 0),
  };
}

/** The next deeds worth doing: closest to done first, then the biggest win. */
export function focusQueue(survey: Survey, limit = 12): Deed[] {
  return allDeeds(survey)
    .filter((deed) => !deed.done)
    .sort((a, b) => {
      if (b.progress !== a.progress) return b.progress - a.progress;
      return b.xp - a.xp;
    })
    .slice(0, limit);
}

/** Why a deed is being suggested. */
export type SuggestionKind = "new" | "related" | "finish";

/** One recommendation, with the reason it is being made. */
export type Suggestion = { deed: Deed; kind: SuggestionKind; reason: string };

/**
 * Recommend what to do next, deliberately mixing three different questions.
 *
 * "Closest to done" alone always surfaces the long slog (add more links), which
 * is a sensible reminder but a poor suggestion: it never teaches anything new.
 * So the mix is:
 *
 *   new      a deed whose features you have never touched — something the app
 *            can teach rather than nag about
 *   related  a deed that shares a feature with something you already finished —
 *            a trick adjacent to what you know
 *   finish   a deed you are close to completing — cheap XP
 *
 * One of each, `new` first, then the remainder by XP.
 */
export type SuggestionQuota = { new: number; related: number; finish: number };

/** Default mix: two fresh ideas, two adjacent tricks, one cheap finish. */
export const SUGGESTION_QUOTA: SuggestionQuota = { new: 2, related: 2, finish: 1 };

export function suggestions(
  survey: Survey,
  quota: SuggestionQuota = SUGGESTION_QUOTA,
): Suggestion[] {
  const limit = quota.new + quota.related + quota.finish;
  const all = allDeeds(survey);
  const done = all.filter((deed) => deed.done);
  const doneTokens = new Set(
    done.flatMap((deed) => deed.teaches.map((token) => token.toLowerCase())),
  );
  // A token most deeds carry says nothing about adjacency.
  const tokenCounts = new Map<string, number>();
  for (const deed of all) {
    for (const token of deed.teaches) {
      const key = token.toLowerCase();
      tokenCounts.set(key, (tokenCounts.get(key) ?? 0) + 1);
    }
  }
  const sharedTokens = (deed: Deed) =>
    deed.teaches
      .map((token) => token.toLowerCase())
      .filter((token) => doneTokens.has(token) && (tokenCounts.get(token) ?? 0) <= 4);

  const open = all.filter((deed) => !deed.done);
  const picked: Suggestion[] = [];
  const taken = new Set<string>();

  /** Take up to `want` candidates not already suggested. */
  const take = (
    candidates: Deed[],
    kind: SuggestionKind,
    want: number,
    reason: (deed: Deed) => string,
  ): void => {
    let got = 0;
    for (const deed of candidates) {
      if (got >= want || picked.length >= limit) return;
      if (taken.has(deed.id)) continue;
      taken.add(deed.id);
      picked.push({ deed, kind, reason: reason(deed) });
      got++;
    }
  };

  // 1. Something never touched: no feature in common with anything finished.
  take(
    open
      .filter((deed) => sharedTokens(deed).length === 0)
      .sort((a, b) => b.xp - a.xp || a.tier - b.tier),
    "new",
    quota.new,
    (deed) => `you have not used ${deed.teaches[0] ?? deed.check} yet`,
  );

  // 2. Tricks adjacent to something finished.
  take(
    open
      .filter((deed) => sharedTokens(deed).length > 0)
      // Among equally adjacent deeds, prefer the one already under way: a trick
      // you are part-way into is a better next step than one you have not started.
      .sort((a, b) =>
        sharedTokens(b).length - sharedTokens(a).length ||
        b.progress - a.progress ||
        b.xp - a.xp
      ),
    "related",
    quota.related,
    (deed) => {
      const token = sharedTokens(deed)[0];
      const source = done.find((entry) =>
        entry.teaches.some((teaches) => teaches.toLowerCase() === token)
      );
      return `builds on ${source?.title ?? token}`;
    },
  );

  // 3. The cheap win: nearest to its threshold.
  take(
    open
      .filter((deed) => deed.progress > 0)
      .sort((a, b) => b.progress - a.progress || b.xp - a.xp),
    "finish",
    quota.finish,
    (deed) => `${
      deed.percent ? `${Math.round(deed.count * 10) / 10}%` : deed.count
    } of ${deed.threshold}${deed.percent ? "%" : ""} already`,
  );

  // Fill any shortfall by XP, so a narrow vault still gets a full box.
  take(
    [...open].sort((a, b) => b.xp - a.xp || a.tier - b.tier),
    "new",
    limit,
    () => "the biggest win left",
  );

  return picked;
}

/**
 * The full story behind a suggestion, for its tooltip.
 *
 * A tooltip is the only place a one-line row can afford detail, so it carries
 * everything that decided the suggestion: the path, the numbers, what it
 * teaches, and the documentation host.
 */
export function suggestionTooltip(
  survey: Survey,
  suggestion: Suggestion,
): string {
  const { deed, reason } = suggestion;
  const path = survey.paths.find((entry) => entry.tier === deed.tier);
  const count = deed.percent
    ? `${Math.round(deed.count * 10) / 10}% / ${deed.threshold}%`
    : `${deed.count} / ${deed.threshold}`;
  const host = (() => {
    try {
      return new URL(deed.docs).hostname;
    } catch {
      return "documentation";
    }
  })();
  return [
    `${deed.title} (+${deed.xp} XP)`,
    reason,
    `Path ${deed.tier}: ${path?.title ?? "?"} — ${path?.deedsDone ?? 0}/${path?.deedsTotal ?? 0} done`,
    `Progress ${count} · check ${deed.check}${deed.percent ? " (percent)" : ""}`,
    deed.teaches.length ? `Teaches: ${deed.teaches.join(", ")}` : "",
    deed.knowledge,
    `Docs: ${host}`,
  ].filter(Boolean).join("\n");
}

/**
 * A request to open one deed.
 *
 * It carries a nonce as well as the id, so clicking the same link twice is two
 * requests: state that only holds the id would not change, and the second click
 * would do nothing at all.
 */
export type FocusRequest = { id: string; nonce: number };

/** The next request, one nonce on from the last. */
export function nextFocus(
  previous: FocusRequest | null,
  id: string,
): FocusRequest {
  return { id, nonce: (previous?.nonce ?? 0) + 1 };
}

/** A focus request read from a URL fragment. */
export function focusFromHash(hash: string): FocusRequest | null {
  const id = parseDeedHash(hash);
  return id ? { id, nonce: 1 } : null;
}

/** The URL fragment for one deed. */
export function deedHash(id: string): string {
  return `#deed=${encodeURIComponent(id)}`;
}

/** Read a deed id out of a URL fragment, or null. */
export function parseDeedHash(hash: string): string | null {
  const match = /(?:^#|&)deed=([^&]+)/.exec(hash);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}

/** One rung of the ladder view: a path and the XP at which it opens. */
export type Rung = {
  tier: number;
  title: string;
  threshold: number;
  xp: number;
  xpAvailable: number;
  state: "reached" | "current" | "locked";
  deedsDone: number;
  deedsTotal: number;
};

/** The track as rungs, marking which one the score sits on. */
export function ladder(survey: Survey): Rung[] {
  let cumulative = 0;
  return survey.paths.map((path) => {
    const threshold = cumulative;
    cumulative += path.xpAvailable;
    const state = survey.totals.xp >= cumulative
      ? "reached"
      : survey.totals.xp >= threshold
      ? "current"
      : "locked";
    return {
      tier: path.tier,
      title: path.title,
      threshold,
      xp: path.xp,
      xpAvailable: path.xpAvailable,
      state,
      deedsDone: path.deedsDone,
      deedsTotal: path.deedsTotal,
    };
  });
}

/** What a keypress means to the layout switcher. */
export type KeyIntent =
  | { kind: "toggle" }
  | { kind: "pick"; index: number }
  | null;

/**
 * Decide whether a keypress is for the switcher.
 *
 * Deliberately strict: a bare `v` toggles and a bare digit picks, but anything
 * with a modifier is left alone — Cmd-V must paste, not open a layout menu — and
 * a keypress aimed at a text field is never intercepted.
 */
export function keyIntent(
  event: {
    key: string;
    metaKey?: boolean;
    ctrlKey?: boolean;
    altKey?: boolean;
    target?: unknown;
  },
  viewCount: number,
): KeyIntent {
  if (event.metaKey || event.ctrlKey || event.altKey) return null;
  const target = event.target as
    | { tagName?: string; isContentEditable?: boolean }
    | null
    | undefined;
  const tag = target?.tagName?.toLowerCase() ?? "";
  if (tag === "input" || tag === "textarea" || tag === "select") return null;
  if (target?.isContentEditable) return null;
  if (event.key.toLowerCase() === "v") return { kind: "toggle" };
  const index = Number(event.key);
  if (!Number.isInteger(index) || index < 1 || index > Math.min(9, viewCount)) {
    return null;
  }
  return { kind: "pick", index };
}

/** A node in the graph view. */
export type GraphNode = {
  id: string;
  kind: "path" | "deed";
  label: string;
  x: number;
  y: number;
  tier: number;
  done?: boolean;
  progress?: number;
};

/**
 * A deterministic two-ring layout: paths around the outside, their deeds in an
 * arc beside them.
 *
 * Deterministic rather than force-directed so the same survey always draws the
 * same picture — a graph that rearranges on every render is a graph you cannot
 * learn.
 */
export function graphLayout(
  survey: Survey,
  radius = 380,
  inner = 190,
): { nodes: GraphNode[]; edges: DeedEdge[] } {
  const nodes: GraphNode[] = [];
  const paths = survey.paths;
  const step = (Math.PI * 2) / Math.max(1, paths.length);
  paths.forEach((path, index) => {
    const angle = index * step - Math.PI / 2;
    const px = Math.cos(angle) * radius;
    const py = Math.sin(angle) * radius;
    nodes.push({
      id: `path-${path.tier}`,
      kind: "path",
      label: path.title,
      x: px,
      y: py,
      tier: path.tier,
    });
    const deeds = path.deeds;
    const spread = Math.min(step * 0.85, Math.PI / 3);
    deeds.forEach((deed, i) => {
      const offset = deeds.length === 1
        ? 0
        : (i / (deeds.length - 1) - 0.5) * spread;
      const da = angle + offset;
      nodes.push({
        id: deed.id,
        kind: "deed",
        label: deed.title,
        x: px - Math.cos(da) * inner,
        y: py - Math.sin(da) * inner,
        tier: path.tier,
        done: deed.done,
        progress: deed.progress,
      });
    });
  });
  return { nodes, edges: crossLinks(survey) };
}
