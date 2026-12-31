import { useEffect, useState } from "react";
import {
  useDataChanges,
  useMethodRun,
  useRequest,
  useSwamp,
} from "@swamp-club/app-sdk/react";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  toast,
} from "@swamp-club/ui";
import {
  deedBadge,
  deedPercent,
  docsLink,
  ellipsis,
  evidencePreview,
  milestoneLabel,
  nextDeed,
  orderDeeds,
  pathPercent,
  pathState,
  pathThreshold,
  pickSurveyRecord,
  shortStamp,
  totalPercent,
  xpLabel,
  type Deed,
  type QuestPath,
  type Survey,
} from "./quests.ts";

/**
 * A chevron that says "this opens".
 *
 * Two affordances on purpose — the icon rotates and the label changes — because
 * the first version of this page gave no hint at all that a row was clickable.
 */
function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      className={`h-3.5 w-3.5 shrink-0 transition-transform duration-150 ${
        open ? "rotate-90" : ""
      }`}
    >
      <path
        d="M6 3.5 10.5 8 6 12.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** A thin bar; the width is the only thing that changes. */
function Bar({ percent, className = "" }: { percent: number; className?: string }) {
  return (
    <div className={`h-1.5 w-full overflow-hidden rounded-full bg-muted ${className}`}>
      <div
        className="h-full rounded-full bg-primary transition-[width]"
        style={{ width: `${percent}%` }}
      />
    </div>
  );
}

/** One stat in the header strip, in the shape of a battle pass header. */
function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="flex min-w-24 flex-col gap-0.5">
      <span className="text-[11px] uppercase tracking-wide text-muted-foreground">
        {label}
      </span>
      <span className="text-xl font-bold tabular-nums leading-none">{value}</span>
      {hint ? <span className="text-[11px] text-muted-foreground">{hint}</span> : null}
    </div>
  );
}

/** A badge whose meaning matches the state, not just the colour. */
function StateBadge({ state }: { state: "complete" | "in-progress" | "untouched" }) {
  if (state === "complete") return <Badge>complete</Badge>;
  if (state === "in-progress") return <Badge variant="secondary">in progress</Badge>;
  return <Badge variant="outline">untouched</Badge>;
}

/**
 * One deed row.
 *
 * Collapsed it shows the title, a one-line preview of what Obsidian actually
 * does (truncated with an ellipsis), the check it runs as a chip — the way a
 * battle pass shows the command — and the XP badge. It is a button, it has a
 * chevron, and it says "details" so three different people notice the same
 * thing.
 */
function DeedRow({ deed }: { deed: Deed }) {
  const [open, setOpen] = useState(false);
  const { shown, more } = evidencePreview(deed);
  const badge = deedBadge(deed);
  return (
    <li className="border-t border-border/60 first:border-t-0">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="group flex w-full items-start gap-3 px-2 py-2.5 text-left transition-colors hover:bg-muted/50"
      >
        <Chevron open={open} />
        <span
          className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border text-[10px] font-bold ${
            deed.done
              ? "border-primary bg-primary text-primary-foreground"
              : "border-muted-foreground/40 text-transparent"
          }`}
          aria-hidden="true"
        >
          x
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <span
              className={`text-sm font-medium ${
                deed.done ? "text-muted-foreground line-through" : ""
              }`}
            >
              {deed.title}
            </span>
            <code className="rounded bg-muted px-1 py-0.5 font-mono text-[10px] text-muted-foreground">
              {deed.check}
            </code>
          </span>
          {!open && deed.knowledge ? (
            <span className="mt-1 block truncate text-xs text-muted-foreground">
              {ellipsis(deed.knowledge, 140)}
            </span>
          ) : null}
          <span className="mt-1.5 flex items-center gap-2">
            <Bar percent={deedPercent(deed)} />
            <span className="w-28 shrink-0 text-right text-[11px] tabular-nums text-muted-foreground">
              {badge.state}
            </span>
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-2">
          <span
            className={`text-xs font-semibold tabular-nums ${
              deed.done ? "text-primary" : "text-foreground"
            }`}
          >
            {badge.xp}
          </span>
          <span className="hidden text-[10px] uppercase tracking-wide text-muted-foreground group-hover:text-foreground sm:inline">
            {open ? "hide" : "details"}
          </span>
        </span>
      </button>
      {open ? (
        <div className="px-2 pb-3 pl-11 text-xs text-muted-foreground">
          <div className="flex flex-wrap gap-1 pb-2">
            {deed.teaches.map((feature) => (
              <Badge key={feature} variant="secondary">{feature}</Badge>
            ))}
          </div>
          {deed.knowledge ? (
            <p className="pb-2 leading-relaxed text-foreground/80">{deed.knowledge}</p>
          ) : null}
          <p className="pb-2 leading-relaxed">{deed.hint}</p>
          {docsLink(deed.docs) ? (
            <p className="pb-2">
              <a
                className="underline decoration-dotted underline-offset-2 hover:text-foreground"
                href={docsLink(deed.docs)!}
                target="_blank"
                rel="noreferrer noopener"
              >
                Documentation →
              </a>
            </p>
          ) : null}
          <p className="pb-1 font-mono text-[10px] uppercase tracking-wide">
            {deed.check} · {deed.comparator}
            {deed.percent ? " · percent" : ""} · {deed.xp} XP
          </p>
          {shown.length > 0 ? (
            <ul className="max-h-40 overflow-auto rounded border border-border/60 bg-muted/30 p-2 font-mono text-[11px] leading-relaxed">
              {shown.map((item) => (
                <li key={item} className="truncate">{item}</li>
              ))}
              {more > 0 ? (
                <li className="text-muted-foreground">… and {more} more</li>
              ) : null}
            </ul>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

/**
 * One track entry: a path, its threshold, its state, and its deeds.
 *
 * Completed paths are drawn exactly like unfinished ones — same size, same
 * border, same chevron — so finishing one reads as an achievement rather than
 * as the row disappearing. Only the badge changes.
 */
function TrackRow({ survey, path }: { survey: Survey; path: QuestPath }) {
  const state = pathState(path);
  const [open, setOpen] = useState(state !== "complete");
  const threshold = pathThreshold(survey, path.tier);
  return (
    <li className="border-t border-border/60 first:border-t-0">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="group flex w-full items-center gap-3 px-2 py-3 text-left transition-colors hover:bg-muted/50"
      >
        <Chevron open={open} />
        <span className="w-6 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
          {path.tier}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <span className="text-sm font-semibold">{path.title}</span>
            <span className="text-[11px] text-muted-foreground">
              reached at {xpLabel(threshold)} XP
            </span>
          </span>
          <span className="mt-1 block truncate text-xs text-muted-foreground">
            {ellipsis(path.description, 120)}
          </span>
          <span className="mt-1.5 flex items-center gap-2">
            <Bar percent={pathPercent(path)} />
            <span className="w-28 shrink-0 text-right text-[11px] tabular-nums text-muted-foreground">
              {path.deedsDone} / {path.deedsTotal}
            </span>
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-2">
          <StateBadge state={state} />
          <span className="text-xs font-semibold tabular-nums">
            {xpLabel(path.xp)}
            <span className="font-normal text-muted-foreground">
              /{xpLabel(path.xpAvailable)}
            </span>
          </span>
          <span className="hidden text-[10px] uppercase tracking-wide text-muted-foreground group-hover:text-foreground md:inline">
            {open ? "hide" : "open"}
          </span>
        </span>
      </button>
      {open ? (
        <div className="px-2 pb-2 pl-11">
          {path.knowledge ? (
            <p className="pb-2 text-xs leading-relaxed text-foreground/70">
              {path.knowledge}
              {docsLink(path.docs) ? (
                <>
                  {" "}
                  <a
                    className="underline decoration-dotted underline-offset-2"
                    href={docsLink(path.docs)!}
                    target="_blank"
                    rel="noreferrer noopener"
                  >
                    docs →
                  </a>
                </>
              ) : null}
            </p>
          ) : null}
          <ul className="-mx-2">
            {orderDeeds(path.deeds).map((deed) => <DeedRow key={deed.id} deed={deed} />)}
          </ul>
        </div>
      ) : null}
    </li>
  );
}

/** Shown when no survey has been written yet. */
function Empty() {
  return (
    <Card>
      <CardHeader className="gap-1">
        <CardTitle>No survey yet</CardTitle>
        <p className="text-xs text-muted-foreground">
          This page renders a <code>quests</code> resource. Nothing is computed here,
          so it needs one run first.
        </p>
      </CardHeader>
      <CardContent className="grid gap-2 text-xs">
        <pre className="overflow-auto rounded bg-muted p-2 font-mono">
          swamp behavior run obsidian-vault survey
        </pre>
        <p className="text-muted-foreground">
          Then reload. To publish the same score into the vault as a note:
        </p>
        <pre className="overflow-auto rounded bg-muted p-2 font-mono">
          swamp workflow run @svendowideit/obsidian-quests-log
        </pre>
      </CardContent>
    </Card>
  );
}

export function App() {
  const { app, connected } = useSwamp();
  const { data, refetch } = useRequest("data.query", {
    predicate: 'name == "survey"',
    limit: 5,
  });
  const { version } = useDataChanges({ types: ["@magistr/obsidian/vault"] });
  useEffect(() => {
    if (version > 0) refetch();
  }, [version, refetch]);

  const picked = pickSurveyRecord(data);
  const survey = picked?.survey ?? null;
  const method = useMethodRun();
  const [busy, setBusy] = useState(false);
  const [allOpen, setAllOpen] = useState(false);

  const surveyModel = picked?.modelName ?? undefined;

  async function rescan() {
    if (!surveyModel) {
      toast.error("No vault model found; run survey from the CLI first.");
      return;
    }
    setBusy(true);
    try {
      await method.run({
        modelIdOrName: surveyModel,
        methodName: "survey",
        inputs: {},
      });
      toast.success(`Surveyed ${surveyModel} with the built-in catalogue`);
      refetch();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  const next = survey ? nextDeed(survey) : null;

  return (
    <main className="flex flex-col gap-4 p-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-lg font-bold">{app.title}</h1>
          <Badge variant="secondary">tier {survey?.totals.tier ?? "–"}</Badge>
          <Badge>{connected ? "connected" : "reconnecting"}</Badge>
        </div>
        <div className="flex items-center gap-2">
          {survey ? (
            <>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setAllOpen((value) => !value)}
                title="Open or close every path"
              >
                {allOpen ? "Close all" : "Open all"}
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={rescan}
                disabled={busy || method.running}
              >
                {busy || method.running ? "Surveying…" : "Re-survey"}
              </Button>
            </>
          ) : null}
        </div>
      </header>

      {!survey ? <Empty /> : (
        <>
          <Card>
            <CardHeader className="gap-3 pb-2">
              <div className="flex flex-wrap items-end gap-6">
                <Stat
                  label="Position"
                  value={`${survey.totals.tier} / ${survey.totals.tierCount}`}
                  hint={survey.totals.tierTitle}
                />
                <Stat
                  label="Deed XP"
                  value={xpLabel(survey.totals.xp)}
                  hint={`of ${xpLabel(survey.totals.xpAvailable)} · ${survey.totals.deedsDone}/${survey.totals.deedsTotal} deeds`}
                />
                <Stat
                  label="Activity"
                  value={xpLabel(survey.activity.points)}
                  hint={survey.activity.earnedThisRun > 0
                    ? `+${xpLabel(survey.activity.earnedThisRun)} since last survey`
                    : "from vault events · never falls"}
                />
                <div className="flex-1" />
                <span className="text-[11px] text-muted-foreground">
                  {shortStamp(survey.generatedAt)} · {survey.catalogueSource}
                  {survey.deedsPath ? ` · ${survey.deedsPath}` : ""}
                </span>
              </div>
              <Bar percent={totalPercent(survey)} />
              <p className="text-[11px] text-muted-foreground">
                {milestoneLabel(survey)} · {xpLabel(survey.noteCount)} notes ·{" "}
                {xpLabel(survey.activity.counters.words)} words ·{" "}
                {xpLabel(survey.activity.counters.links)} links
              </p>
            </CardHeader>
            {next ? (
              <CardContent className="pt-1 text-xs">
                <span className="font-medium">Next up: {next.title}</span>
                <span className="text-muted-foreground"> — {ellipsis(next.knowledge, 160)}</span>
              </CardContent>
            ) : null}
          </Card>

          <p className="px-1 font-mono text-[11px] text-muted-foreground">
            {survey.vaultRoot}
          </p>

          <Card>
            <CardHeader className="pb-1">
              <CardTitle className="flex flex-wrap items-baseline gap-2 text-sm">
                The track
                <span className="text-[11px] font-normal text-muted-foreground">
                  {survey.totals.tierCount} paths · {survey.totals.deedsDone} of{" "}
                  {survey.totals.deedsTotal} deeds
                </span>
              </CardTitle>
            </CardHeader>
            <CardContent className="pt-0">
              <ul>
                {survey.paths.map((path) => (
                  <TrackRow
                    key={`${path.tier}-${allOpen}`}
                    survey={survey}
                    path={path}
                  />
                ))}
              </ul>
            </CardContent>
          </Card>

          <p className="px-1 text-[11px] text-muted-foreground">
            A deed is done when the notes say it is: there is no progress file and
            nothing to tick. Every row opens — click one, or use{" "}
            <span className="text-foreground">Open all</span> — to see what Obsidian
            actually does, how to do it, the notes behind the count, and the
            documentation. <span className="text-foreground">Activity</span> is a
            second score that only grows, from vault events between surveys.
          </p>
        </>
      )}
    </main>
  );
}
