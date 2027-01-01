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
  ViewSwitcher,
  type SwitcherProps,
} from "./switcher.tsx";
import {
  Bar,
  FocusView,
  GraphView,
  KanbanView,
  LadderView,
  PathGrid,
  PathPanel,
  Stat,
  TreeView,
} from "./layouts.tsx";
import {
  ellipsis,
  focusQueue,
  keyIntent,
  DEFAULT_VIEW,
  milestoneLabel,
  nextDeed,
  pickSurveyRecord,
  shortStamp,
  totalPercent,
  xpLabel,
  VIEWS,
  type Survey,
  type ViewId,
} from "./quests.ts";

const STORAGE_KEY = "obsidian-quests:view";

/** The remembered layout, falling back to the default (three path columns). */
function rememberedView(): ViewId {
  try {
    const stored = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (stored && VIEWS.some((view) => view.id === stored)) return stored as ViewId;
  } catch {
    // no storage in a sandboxed frame: the default is fine
  }
  return DEFAULT_VIEW;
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

/**
 * The header strip: three compact columns.
 *
 * Position, XP and Next up sit side by side instead of stacking, so the top of
 * the page costs one row rather than four.
 */
function Header({ survey }: { survey: Survey }) {
  const next = nextDeed(survey);
  const remaining = survey.totals.deedsTotal - survey.totals.deedsDone;
  return (
    <section className="grid gap-3 md:grid-cols-3">
      <Card>
        <CardHeader className="gap-1 pb-2">
          <span className="text-[10px] uppercase tracking-wide text-muted-foreground">
            Position
          </span>
          <CardTitle className="flex items-baseline gap-1 text-xl font-bold tabular-nums leading-none">
            {survey.totals.tier}
            <span className="text-xs font-normal text-muted-foreground">
              / {survey.totals.tierCount} · {survey.totals.tierTitle}
            </span>
          </CardTitle>
          <Bar percent={totalPercent(survey)} />
          <span className="text-[11px] text-muted-foreground">
            {milestoneLabel(survey)}
          </span>
        </CardHeader>
      </Card>

      <Card>
        <CardHeader className="gap-1 pb-2">
          <span className="text-[10px] uppercase tracking-wide text-muted-foreground">
            Deed XP
          </span>
          <CardTitle className="flex items-baseline gap-1 text-xl font-bold tabular-nums leading-none">
            {xpLabel(survey.totals.xp)}
            <span className="text-xs font-normal text-muted-foreground">
              / {xpLabel(survey.totals.xpAvailable)}
            </span>
          </CardTitle>
          <Bar percent={totalPercent(survey)} />
          <span className="flex flex-wrap items-baseline gap-x-2 text-[11px] text-muted-foreground">
            <span>{survey.totals.deedsDone}/{survey.totals.deedsTotal} deeds</span>
            <span>
              activity{" "}
              <span className="font-semibold text-foreground">
                {xpLabel(survey.activity.points)}
              </span>
              {survey.activity.earnedThisRun > 0
                ? ` (+${xpLabel(survey.activity.earnedThisRun)})`
                : ""}
            </span>
          </span>
        </CardHeader>
      </Card>

      <Card>
        <CardHeader className="gap-1 pb-2">
          <span className="text-[10px] uppercase tracking-wide text-muted-foreground">
            Next up
          </span>
          {next ? (
            <>
              <CardTitle className="truncate text-sm leading-tight">
                {next.title}
                <span className="pl-2 text-[11px] font-normal tabular-nums text-muted-foreground">
                  +{next.xp} XP
                </span>
              </CardTitle>
              <span className="truncate text-[11px] text-muted-foreground">
                {ellipsis(next.knowledge || next.hint, 110)}
              </span>
            </>
          ) : (
            <CardTitle className="text-sm leading-tight">
              Every deed is done.
            </CardTitle>
          )}
          <span className="text-[11px] text-muted-foreground">
            {remaining} left · {xpLabel(survey.noteCount)} notes ·{" "}
            {xpLabel(survey.activity.counters.words)} words ·{" "}
            {xpLabel(survey.activity.counters.links)} links ·{" "}
            {shortStamp(survey.generatedAt)}
          </span>
        </CardHeader>
      </Card>
    </section>
  );
}

/** The path grid: N columns of path cards. */
function PathColumns({
  survey,
  columns,
}: {
  survey: Survey;
  columns: 2 | 3;
}) {
  const grid = columns === 2
    ? "md:grid-cols-2"
    : "md:grid-cols-2 xl:grid-cols-3";
  return (
    <div className={`grid gap-3 ${grid}`}>
      {survey.paths.map((path) => (
        <PathPanel key={path.tier} survey={survey} path={path} />
      ))}
    </div>
  );
}

/** Deeds in boxes, N to a row, under a single column of paths. */
function DeedColumns({
  survey,
  columns,
}: {
  survey: Survey;
  columns: 2 | 3 | 4;
}) {
  return (
    <div className="grid gap-3">
      {survey.paths.map((path) => (
        <PathGrid
          key={path.tier}
          survey={survey}
          path={path}
          columns={columns}
        />
      ))}
    </div>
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
  const [view, setView] = useState<ViewId>(rememberedView);
  const [switcherOpen, setSwitcherOpen] = useState(false);

  useEffect(() => {
    try {
      globalThis.localStorage?.setItem(STORAGE_KEY, view);
    } catch {
      // ignore: the choice then lasts as long as the page
    }
  }, [view]);

  // `v` and the digits work anywhere inside the app. They cannot reach the
  // parent page: keys in an iframe only arrive once the frame has focus, which a
  // click anywhere in the app gives it.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const intent = keyIntent(event, VIEWS.length);
      if (!intent) return;
      if (intent.kind === "toggle") {
        setSwitcherOpen((value) => !value);
        return;
      }
      const next = VIEWS[intent.index - 1];
      if (next) setView(next.id);
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, []);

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

  // The switcher lives outside the scroller, so `v` and the pill are always in the
  // same place no matter how far the page is scrolled.
  const switcher: SwitcherProps = {
    views: VIEWS,
    current: view,
    onChange: setView,
    open: switcherOpen,
    setOpen: setSwitcherOpen,
  };

  const queue = survey ? focusQueue(survey, 14) : [];

  return (
    <div className="flex h-screen flex-col bg-background">
      <main className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4 pb-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-lg font-bold">{app.title}</h1>
          <Badge variant="secondary">tier {survey?.totals.tier ?? "–"}</Badge>
          <Badge>{connected ? "connected" : "reconnecting"}</Badge>
          <span className="text-[11px] text-muted-foreground">
            {VIEWS.find((v) => v.id === view)?.name}
          </span>
        </div>
        <div className="flex items-center gap-2">
          {survey ? (
            <Button
              size="sm"
              variant="outline"
              onClick={rescan}
              disabled={busy || method.running}
            >
              {busy || method.running ? "Surveying…" : "Re-survey"}
            </Button>
          ) : null}
        </div>
      </header>

      {!survey ? <Empty /> : (
        <>
          <Header survey={survey} />
          <p className="px-1 font-mono text-[11px] text-muted-foreground">
            {survey.vaultRoot}
          </p>

          {view === "linear" ? (
            <div className="grid gap-3">
              {survey.paths.map((path) => (
                <PathPanel key={path.tier} survey={survey} path={path} />
              ))}
            </div>
          ) : null}
          {view === "paths-2" ? <PathColumns survey={survey} columns={2} /> : null}
          {view === "paths-3" ? <PathColumns survey={survey} columns={3} /> : null}
          {view === "deeds-2" ? <DeedColumns survey={survey} columns={2} /> : null}
          {view === "deeds-3" ? <DeedColumns survey={survey} columns={3} /> : null}
          {view === "deeds-4" ? <DeedColumns survey={survey} columns={4} /> : null}
          {view === "tree" ? <TreeView survey={survey} /> : null}
          {view === "graph" ? <GraphView survey={survey} /> : null}
          {view === "ladder" ? <LadderView survey={survey} /> : null}
          {view === "kanban" ? <KanbanView survey={survey} /> : null}
          {view === "focus" ? <FocusView survey={survey} queue={queue} /> : null}

          <p className="px-1 text-[11px] text-muted-foreground">
            A deed is done when the notes say it is: there is no progress file and
            nothing to tick. Every row opens — a chevron, a truncated preview and a
            <span className="text-foreground"> details</span> label all say so — to
            show what Obsidian actually does, how to do it, the notes behind the
            count, and the documentation.{" "}
            <span className="text-foreground">Activity</span> is a second score that
            only grows, from vault events between surveys.
          </p>
        </>
      )}

      </main>
      <div className="shrink-0 border-t border-border/60 bg-background/80 px-2 py-1.5">
        <ViewSwitcher {...switcher} />
      </div>
    </div>
  );
}
