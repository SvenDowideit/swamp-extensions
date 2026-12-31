import { useEffect, useState } from "react";
import {
  useDataChanges,
  useMethodRun,
  useRequest,
  useSwamp,
} from "@swamp-club/app-sdk/react";
import { Badge, Button, Card, CardContent, CardHeader, CardTitle } from "@swamp-club/ui";
import { toast } from "@swamp-club/ui";
import {
  countLabel,
  deedPercent,
  docsLink,
  evidencePreview,
  milestoneLabel,
  nextDeed,
  orderDeeds,
  pathPercent,
  pickSurveyRecord,
  shortStamp,
  totalPercent,
  xpLabel,
  type Deed,
  type QuestPath,
  type Survey,
} from "./quests.ts";

/** A thin progress bar; the width is the only thing that changes. */
function Bar({ percent, tone = "bg-primary" }: { percent: number; tone?: string }) {
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
      <div
        className={`h-full rounded-full ${tone}`}
        style={{ width: `${percent}%` }}
      />
    </div>
  );
}

/** A small stat block used in the header. */
function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="text-xl font-bold tabular-nums">{value}</span>
      {hint ? <span className="text-xs text-muted-foreground">{hint}</span> : null}
    </div>
  );
}

/** One deed row, expandable to its reasoning and evidence. */
function DeedRow({ deed }: { deed: Deed }) {
  const [open, setOpen] = useState(false);
  const { shown, more } = evidencePreview(deed);
  return (
    <li className="border-t border-border/60 first:border-t-0">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-start gap-3 px-1 py-2 text-left hover:bg-muted/40"
      >
        <span
          className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border text-[10px] font-bold ${
            deed.done
              ? "border-primary bg-primary text-primary-foreground"
              : "border-muted-foreground/40 text-transparent"
          }`}
        >
          x
        </span>
        <span className="min-w-0 flex-1">
          <span
            className={`block text-sm ${deed.done ? "text-muted-foreground line-through" : ""}`}
          >
            {deed.title}
          </span>
          <span className="mt-1 flex items-center gap-2">
            <Bar percent={deedPercent(deed)} />
            <span className="w-24 shrink-0 text-right text-[11px] tabular-nums text-muted-foreground">
              {countLabel(deed)}
            </span>
          </span>
        </span>
        <span
          className={`w-14 shrink-0 text-right text-xs tabular-nums ${
            deed.done ? "text-muted-foreground" : "text-foreground"
          }`}
        >
          {deed.xp} XP
        </span>
      </button>
      {open ? (
        <div className="px-1 pb-3 pl-8 text-xs text-muted-foreground">
          <div className="flex flex-wrap gap-1 pb-2">
            {deed.teaches.map((feature) => (
              <Badge key={feature} variant="secondary">{feature}</Badge>
            ))}
          </div>
          {deed.knowledge ? (
            <p className="pb-2 leading-relaxed text-foreground/80">
              {deed.knowledge}
            </p>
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
                {new URL(deed.docs).hostname}
                <span className="text-muted-foreground">/help</span> →
              </a>
            </p>
          ) : null}
          <p className="pb-1 font-mono text-[10px] uppercase tracking-wide">
            {deed.check}
            {deed.percent ? " · percent" : ""} · {deed.comparator}
          </p>
          {shown.length > 0 ? (
            <ul className="max-h-40 overflow-auto rounded border border-border/60 bg-muted/30 p-2 font-mono text-[11px] leading-relaxed">
              {shown.map((item) => <li key={item} className="truncate">{item}</li>)}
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

/** One path card. */
function PathCard({ path }: { path: QuestPath }) {
  const [open, setOpen] = useState(path.deeds.some((deed) => !deed.done));
  return (
    <Card>
      <CardHeader className="gap-1 pb-2">
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          className="flex w-full items-baseline justify-between gap-3 text-left"
        >
          <CardTitle className="text-sm">
            <span className="pr-2 text-muted-foreground tabular-nums">{path.tier}</span>
            {path.title}
          </CardTitle>
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
            {xpLabel(path.xp)} / {xpLabel(path.xpAvailable)} XP
          </span>
        </button>
        <Bar percent={pathPercent(path)} />
        {path.description ? (
          <p className="pt-1 text-xs leading-relaxed text-muted-foreground">
            {path.description}
          </p>
        ) : null}
        {open && path.knowledge ? (
          <p className="pt-1 text-xs leading-relaxed text-foreground/70">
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
                  docs
                </a>
              </>
            ) : null}
          </p>
        ) : null}
      </CardHeader>
      {open ? (
        <CardContent className="pt-0">
          <ul>{orderDeeds(path.deeds).map((deed) => <DeedRow key={deed.id} deed={deed} />)}</ul>
        </CardContent>
      ) : null}
    </Card>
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

  // The model that wrote the survey on screen, not the first in the reply.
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
        <div className="flex items-center gap-2">
          <h1 className="text-lg font-bold">{app.title}</h1>
          <Badge>{connected ? "Connected" : "Reconnecting"}</Badge>
        </div>
        <div className="flex items-center gap-2">
          {survey ? (
            <Button size="sm" variant="outline" onClick={rescan} disabled={busy || method.running}>
              {busy || method.running ? "Surveying…" : "Re-survey"}
            </Button>
          ) : null}
        </div>
      </header>

      {!survey ? <Empty /> : (
        <>
          <Card>
            <CardHeader className="gap-3 pb-2">
              <div className="flex flex-wrap items-end justify-between gap-4">
                <Stat
                  label="XP"
                  value={`${xpLabel(survey.totals.xp)} / ${xpLabel(survey.totals.xpAvailable)}`}
                  hint={milestoneLabel(survey)}
                />
                <Stat
                  label="Path"
                  value={`${survey.totals.tier} of ${survey.totals.tierCount}`}
                  hint={survey.totals.tierTitle}
                />
                <Stat
                  label="Deeds"
                  value={`${survey.totals.deedsDone} / ${survey.totals.deedsTotal}`}
                  hint={`${xpLabel(survey.noteCount)} notes surveyed`}
                />
                <Stat
                  label="Activity"
                  value={xpLabel(survey.activity.points)}
                  hint={survey.activity.earnedThisRun > 0
                    ? `+${xpLabel(survey.activity.earnedThisRun)} since last survey`
                    : `${xpLabel(survey.activity.counters.words)} words in the vault`}
                />
                <div className="flex-1" />
                <span className="text-xs text-muted-foreground">
                  {shortStamp(survey.generatedAt)} · {survey.catalogueSource}
                  {survey.deedsPath ? ` · ${survey.deedsPath}` : ""}
                </span>
              </div>
              <Bar percent={totalPercent(survey)} />
            </CardHeader>
            {next ? (
              <CardContent className="pt-1 text-xs text-muted-foreground">
                <span className="font-medium text-foreground">Next up: {next.title}</span>
                {" — "}
                {next.hint}
              </CardContent>
            ) : null}
          </Card>

          <p className="px-1 font-mono text-[11px] text-muted-foreground">
            {survey.vaultRoot}
          </p>

          <div className="grid gap-3">
            {survey.paths.map((path) => <PathCard key={path.tier} path={path} />)}
          </div>

          <p className="px-1 text-[11px] text-muted-foreground">
            A deed is done when the notes say it is: there is no progress file and
            nothing to tick. Expand a deed to see the notes behind its count, what
            Obsidian actually does, and a link to the documentation.
          </p>
          <p className="px-1 text-[11px] text-muted-foreground">
            <span className="text-foreground">Activity</span> is a second score
            that only grows: it counts vault events between surveys (notes,
            words, links, tags, headings, checkboxes, new property keys) at{" "}
            {survey.activity.breakdown.length > 0
              ? survey.activity.breakdown
                .map((entry) => `${entry.reason} +${entry.points}`)
                .join(", ")
              : "10 per note, 3 per link, 1 per 100 words"}
            . Deed XP can go down; activity cannot.
          </p>
        </>
      )}
    </main>
  );
}
