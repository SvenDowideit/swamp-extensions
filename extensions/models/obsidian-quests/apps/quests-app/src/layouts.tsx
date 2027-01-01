import { useState } from "react";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@swamp-club/ui";
import {
  deedBadge,
  deedPercent,
  docsLink,
  ellipsis,
  evidencePreview,
  graphLayout,
  kanban,
  ladder,
  milestoneLabel,
  nextDeed,
  orderDeeds,
  pathPercent,
  pathState,
  pathThreshold,
  shortStamp,
  deedHash,
  suggestionTooltip,
  suggestions,
  totalPercent,
  xpLabel,
  type Deed,
  type QuestPath,
  type SuggestionKind,
  type Survey,
} from "./quests.ts";

/** A rotating chevron: one of the three "this opens" affordances. */
export function Chevron({ open }: { open: boolean }) {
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
export function Bar({
  percent,
  className = "",
}: {
  percent: number;
  className?: string;
}) {
  return (
    <div className={`h-1.5 w-full overflow-hidden rounded-full bg-muted ${className}`}>
      <div
        className="h-full rounded-full bg-primary transition-[width]"
        style={{ width: `${percent}%` }}
      />
    </div>
  );
}

/** One stat in the header strip. */
export function Stat({
  label,
  value,
  hint,
}: {
  label: string;
  value: string;
  hint?: string;
}) {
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

/** A badge whose meaning matches the state. */
export function StateBadge({
  state,
}: {
  state: "complete" | "in-progress" | "untouched";
}) {
  if (state === "complete") return <Badge>complete</Badge>;
  if (state === "in-progress") return <Badge variant="secondary">in progress</Badge>;
  return <Badge variant="outline">untouched</Badge>;
}

/**
 * The expanded body of a deed: knowledge, hint, docs, evidence.
 *
 * Shared by every layout so the information is identical wherever you open it.
 */
export function DeedDetail({ deed }: { deed: Deed }) {
  const { shown, more } = evidencePreview(deed);
  return (
    <div className="pb-2 text-xs text-muted-foreground">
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
          {shown.map((item) => <li key={item} className="truncate">{item}</li>)}
          {more > 0 ? (
            <li className="text-muted-foreground">… and {more} more</li>
          ) : null}
        </ul>
      ) : null}
    </div>
  );
}

/**
 * A deed as a row inside a path.
 *
 * Completed deeds are demoted on purpose — muted, thinner, smaller — so the eye
 * goes to what is left rather than to what is done.
 */
export function DeedLine({ deed }: { deed: Deed }) {
  const [open, setOpen] = useState(false);
  const badge = deedBadge(deed);
  return (
    <li className="border-t border-border/60 first:border-t-0">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className={`group flex w-full items-start gap-3 px-2 text-left transition-colors hover:bg-muted/50 ${
          deed.done ? "py-1.5 opacity-60" : "py-2.5"
        }`}
      >
        <Chevron open={open} />
        <span
          className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border text-[10px] font-bold ${
            deed.done
              ? "border-primary/60 bg-primary/60 text-primary-foreground"
              : "border-muted-foreground/40 text-transparent"
          }`}
          aria-hidden="true"
        >
          x
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <span
              className={`font-medium ${deed.done ? "text-xs text-muted-foreground" : "text-sm"}`}
            >
              {deed.title}
            </span>
            {!deed.done ? (
              <code className="rounded bg-muted px-1 py-0.5 font-mono text-[10px] text-muted-foreground">
                {deed.check}
              </code>
            ) : null}
          </span>
          {!open && !deed.done && deed.knowledge ? (
            <span className="mt-1 block truncate text-xs text-muted-foreground">
              {ellipsis(deed.knowledge, 140)}
            </span>
          ) : null}
          {!deed.done ? (
            <span className="mt-1.5 flex items-center gap-2">
              <Bar percent={deedPercent(deed)} />
              <span className="w-28 shrink-0 text-right text-[11px] tabular-nums text-muted-foreground">
                {badge.state}
              </span>
            </span>
          ) : null}
        </span>
        <span className="flex shrink-0 items-center gap-2">
          {deed.done ? (
            <span className="text-[10px] uppercase tracking-wide text-primary/70">
              complete
            </span>
          ) : null}
          <span
            className={`text-xs font-semibold tabular-nums ${
              deed.done ? "text-primary/70" : "text-foreground"
            }`}
          >
            {badge.xp}
          </span>
          <span className="hidden text-[10px] uppercase tracking-wide text-muted-foreground group-hover:text-foreground sm:inline">
            {open ? "hide" : "details"}
          </span>
        </span>
      </button>
      {open ? <div className="pl-11">{<DeedDetail deed={deed} />}</div> : null}
    </li>
  );
}

/**
 * A deed as a card, for the grid layouts.
 *
 * Same information, different shape; completed cards lose their border weight
 * and their colour so a full grid reads as "these are done, look here".
 */
export function DeedBox({ deed }: { deed: Deed }) {
  const [open, setOpen] = useState(false);
  const badge = deedBadge(deed);
  return (
    <div
      className={`min-w-0 overflow-hidden rounded-lg border ${
        deed.done
          ? "border-border/40 bg-muted/20 opacity-70"
          : "border-border bg-card"
      }`}
    >
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="group flex w-full flex-col gap-2 p-3 text-left"
      >
        <span className="flex items-start gap-2">
          <Chevron open={open} />
          <span
            className={`min-w-0 flex-1 font-medium ${
              deed.done ? "text-xs text-muted-foreground" : "text-sm"
            }`}
          >
            {deed.title}
          </span>
          <span
            className={`shrink-0 text-xs font-semibold tabular-nums ${
              deed.done ? "text-primary/70" : "text-foreground"
            }`}
          >
            {badge.xp}
          </span>
        </span>
        {!open && !deed.done && deed.knowledge ? (
          <span className="block text-[11px] leading-relaxed text-muted-foreground">
            {ellipsis(deed.knowledge, 90)}
          </span>
        ) : null}
        <span className="flex items-center gap-2">
          <Bar percent={deedPercent(deed)} />
          <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">
            {badge.state}
          </span>
        </span>
        <span className="flex items-center justify-between">
          <code className="rounded bg-muted px-1 py-0.5 font-mono text-[10px] text-muted-foreground">
            {deed.check}
          </code>
          <span className="flex items-center gap-2">
            {deed.done ? (
              <span className="text-[10px] uppercase tracking-wide text-primary/70">
                complete
              </span>
            ) : null}
            <span className="text-[10px] uppercase tracking-wide text-muted-foreground group-hover:text-foreground">
              {open ? "hide" : "details"}
            </span>
          </span>
        </span>
      </button>
      {open ? <div className="px-3">{<DeedDetail deed={deed} />}</div> : null}
    </div>
  );
}

/** A path card holding its deeds in a row list. */
export function PathPanel({
  survey,
  path,
  defaultOpen = true,
}: {
  survey: Survey;
  path: QuestPath;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const state = pathState(path);
  return (
    <Card className={`min-w-0 overflow-hidden ${state === "complete" ? "opacity-80" : ""}`}>
      <CardHeader className="gap-1 pb-2">
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          className="group flex w-full items-center gap-2 text-left"
        >
          <Chevron open={open} />
          <CardTitle className="min-w-0 flex-1 text-sm">
            <span className="pr-2 tabular-nums text-muted-foreground">{path.tier}</span>
            {path.title}
            <span className="pl-2 text-[11px] font-normal text-muted-foreground">
              reached at {survey.totals.xp >= pathThreshold(survey, path.tier)
                ? `${pathThreshold(survey, path.tier)}`
                : `${pathThreshold(survey, path.tier)}`} XP
            </span>
          </CardTitle>
          <StateBadge state={state} />
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
            {path.xp}/{path.xpAvailable}
          </span>
          <span className="hidden text-[10px] uppercase tracking-wide text-muted-foreground group-hover:text-foreground sm:inline">
            {open ? "hide" : "open"}
          </span>
        </button>
        <Bar percent={pathPercent(path)} />
      </CardHeader>
      {open ? (
        <CardContent className="pt-0">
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
            {orderDeeds(path.deeds).map((deed) => <DeedLine key={deed.id} deed={deed} />)}
          </ul>
        </CardContent>
      ) : null}
    </Card>
  );
}

/** A path card whose deeds are boxes in an N-column grid. */
export function PathGrid({
  survey,
  path,
  columns,
}: {
  survey: Survey;
  path: QuestPath;
  columns: 2 | 3 | 4;
}) {
  const [open, setOpen] = useState(true);
  const state = pathState(path);
  const grid = {
    2: "sm:grid-cols-2",
    3: "sm:grid-cols-2 lg:grid-cols-3",
    4: "sm:grid-cols-2 lg:grid-cols-4",
  }[columns];
  return (
    <Card className={`min-w-0 overflow-hidden ${state === "complete" ? "opacity-80" : ""}`}>
      <CardHeader className="gap-1 pb-2">
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          className="group flex w-full items-center gap-2 text-left"
        >
          <Chevron open={open} />
          <CardTitle className="min-w-0 flex-1 text-sm">
            <span className="pr-2 tabular-nums text-muted-foreground">{path.tier}</span>
            {path.title}
          </CardTitle>
          <StateBadge state={state} />
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
            {path.deedsDone}/{path.deedsTotal} · {path.xp}
          </span>
          <span className="hidden text-[10px] uppercase tracking-wide text-muted-foreground group-hover:text-foreground sm:inline">
            {open ? "hide" : "open"}
          </span>
        </button>
        <Bar percent={pathPercent(path)} />
      </CardHeader>
      {open ? (
        <CardContent className="pt-0">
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
          <div className={`grid min-w-0 gap-2 ${grid}`}>
            {orderDeeds(path.deeds).map((deed) => (
              <DeedBox key={deed.id} deed={deed} />
            ))}
          </div>
        </CardContent>
      ) : null}
    </Card>
  );
}

/** The graph view: paths on an outer ring, deeds inside, cross-links drawn. */
export function GraphView({ survey }: { survey: Survey }) {
  const { nodes, edges } = graphLayout(survey);
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const [hover, setHover] = useState<string | null>(null);
  const size = 900;
  const c = size / 2;
  return (
    <div className="overflow-auto rounded-lg border border-border bg-card">
      <svg
        viewBox={`${-c} ${-c} ${size} ${size}`}
        className="h-[720px] w-full"
        role="img"
        aria-label="Paths and deeds, with deeds linked across paths"
      >
        {edges.map((edge) => {
          const a = byId.get(edge.a);
          const b = byId.get(edge.b);
          if (!a || !b) return null;
          const active = hover === edge.a || hover === edge.b;
          return (
            <line
              key={`${edge.a}-${edge.b}`}
              x1={a.x}
              y1={a.y}
              x2={b.x}
              y2={b.y}
              stroke="currentColor"
              className={active ? "text-primary" : "text-border"}
              strokeWidth={active ? 1.2 : 0.5}
              opacity={active ? 0.9 : 0.35}
            />
          );
        })}
        {nodes.filter((n) => n.kind === "path").map((node) => (
          <g key={node.id}>
            <circle cx={node.x} cy={node.y} r={9} className="fill-primary" />
            <text
              x={node.x}
              y={node.y - 14}
              textAnchor="middle"
              className="fill-foreground text-[11px] font-semibold"
            >
              {node.label}
            </text>
          </g>
        ))}
        {nodes.filter((n) => n.kind === "deed").map((node) => (
          <g
            key={node.id}
            onMouseEnter={() => setHover(node.id)}
            onMouseLeave={() => setHover(null)}
          >
            <circle
              cx={node.x}
              cy={node.y}
              r={node.done ? 3 : 5}
              className={node.done ? "fill-muted-foreground/40" : "fill-foreground"}
            />
            {hover === node.id ? (
              <text
                x={node.x}
                y={node.y + 14}
                textAnchor="middle"
                className="fill-foreground text-[10px]"
              >
                {ellipsis(node.label, 34)}
              </text>
            ) : null}
          </g>
        ))}
      </svg>
      <p className="px-3 pb-2 text-[11px] text-muted-foreground">
        Faint lines join deeds that teach the same thing across paths. Hover a deed
        for its name; completed deeds are the smaller, fainter dots.
      </p>
    </div>
  );
}

/** The ladder: the XP rail, one rung per path. */
export function LadderView({ survey }: { survey: Survey }) {
  const rungs = ladder(survey);
  return (
    <Card>
      <CardHeader className="pb-1">
        <CardTitle className="text-sm">
          The rail<span className="pl-2 text-[11px] font-normal text-muted-foreground">
            {survey.totals.xp} of {survey.totals.xpAvailable} XP
          </span>
        </CardTitle>
      </CardHeader>
      <CardContent className="pt-0">
        <ol className="relative ml-2 border-l border-border pl-4">
          {rungs.map((rung) => (
            <li key={rung.tier} className="relative py-2">
              <span
                className={`absolute -left-[21px] top-3 h-2.5 w-2.5 rounded-full border ${
                  rung.state === "reached"
                    ? "border-primary bg-primary"
                    : rung.state === "current"
                    ? "border-primary bg-background ring-2 ring-primary/30"
                    : "border-muted-foreground/40 bg-background"
                }`}
              />
              <div className="flex flex-wrap items-baseline gap-2">
                <span className="text-xs tabular-nums text-muted-foreground">
                  {rung.tier}
                </span>
                <span
                  className={`text-sm font-semibold ${
                    rung.state === "locked" ? "text-muted-foreground" : ""
                  }`}
                >
                  {rung.title}
                </span>
                <span className="text-[11px] text-muted-foreground">
                  reached at {rung.threshold} XP
                </span>
                <span className="flex-1" />
                <span className="text-[11px] tabular-nums text-muted-foreground">
                  {rung.deedsDone}/{rung.deedsTotal} · {rung.xp}/{rung.xpAvailable}
                </span>
              </div>
              <Bar percent={pathPercent({
                tier: rung.tier,
                title: rung.title,
                description: "",
                knowledge: "",
                docs: "",
                xp: rung.xp,
                xpAvailable: rung.xpAvailable,
                deedsDone: rung.deedsDone,
                deedsTotal: rung.deedsTotal,
                deeds: [],
              })} className="mt-1.5" />
            </li>
          ))}
        </ol>
      </CardContent>
    </Card>
  );
}

/** Kanban: the deeds grouped by state, across every path. */
export function KanbanView({ survey }: { survey: Survey }) {
  const columns = kanban(survey);
  const lanes = [
    { key: "untouched", title: "Untouched", deeds: columns.untouched },
    { key: "inProgress", title: "In progress", deeds: columns.inProgress },
    { key: "complete", title: "Complete", deeds: columns.complete },
  ] as const;
  return (
    <div className="grid gap-3 lg:grid-cols-3">
      {lanes.map((lane) => (
        <div key={lane.key} className="rounded-lg border border-border bg-card">
          <div className="flex items-baseline justify-between px-3 py-2">
            <span className="text-sm font-semibold">{lane.title}</span>
            <span className="text-xs tabular-nums text-muted-foreground">
              {lane.deeds.length}
            </span>
          </div>
          <div className="flex flex-col gap-2 px-2 pb-2">
            {lane.deeds.map((deed) => <DeedBox key={deed.id} deed={deed} />)}
          </div>
        </div>
      ))}
    </div>
  );
}

/** Focus: the next dozen deeds, and nothing else. */
export function FocusView({ survey, queue }: { survey: Survey; queue: Deed[] }) {
  return (
    <Card>
      <CardHeader className="pb-1">
        <CardTitle className="text-sm">
          Next up
          <span className="pl-2 text-[11px] font-normal text-muted-foreground">
            closest to done first, then the biggest win
          </span>
        </CardTitle>
      </CardHeader>
      <CardContent className="pt-0">
        <ul className="-mx-2">
          {queue.map((deed) => <DeedLine key={deed.id} deed={deed} />)}
        </ul>
        <p className="px-2 pt-2 text-[11px] text-muted-foreground">
          {survey.totals.deedsTotal - survey.totals.deedsDone} deeds left across{" "}
          {survey.totals.tierCount} paths.
        </p>
      </CardContent>
    </Card>
  );
}


/** A 23-cell map of the track: one dot per path, coloured by its state. */
function TrackMap({ survey }: { survey: Survey }) {
  return (
    <div
      className="flex max-w-24 flex-wrap justify-end gap-1"
      title={`${survey.totals.tierCount} paths`}
    >
      {survey.paths.map((path) => {
        const state = pathState(path);
        return (
          <span
            key={path.tier}
            title={`${path.tier}. ${path.title} — ${
              state === "complete"
                ? "complete"
                : state === "in-progress"
                ? `${path.deedsDone}/${path.deedsTotal}`
                : "untouched"
            }`}
            className={`h-1.5 w-1.5 rounded-full ${
              state === "complete"
                ? "bg-primary"
                : state === "in-progress"
                ? "bg-primary/40"
                : "bg-muted-foreground/25"
            }`}
          />
        );
      })}
    </div>
  );
}

/** The little word that says why a deed is being suggested. */
function SuggestionChip({ kind }: { kind: SuggestionKind }) {
  const label = kind === "new" ? "new" : kind === "related" ? "trick" : "close";
  const tone = kind === "new"
    ? "bg-primary/15 text-primary"
    : kind === "related"
    ? "bg-muted text-foreground"
    : "bg-muted/60 text-muted-foreground";
  return (
    <span
      className={`shrink-0 rounded px-1 py-0.5 text-[9px] uppercase tracking-wide ${tone}`}
    >
      {label}
    </span>
  );
}

/** How many paths are finished, started and untouched. */
function pathTally(survey: Survey): { done: number; started: number; left: number } {
  let done = 0;
  let started = 0;
  for (const path of survey.paths) {
    const state = pathState(path);
    if (state === "complete") done++;
    else if (state === "in-progress") started++;
  }
  return { done, started, left: survey.paths.length - done - started };
}

/**
 * The header strip: three compact columns, each with a left and a right side.
 *
 * Every box carries a primary number on the left and the secondary evidence on
 * the right — the track map, the activity breakdown, the counters — so the row
 * reads as balanced instead of leaving the right half of each box empty.
 */
export function HeaderStrip({
  survey,
  onOpenDeed,
}: {
  survey: Survey;
  onOpenDeed?: (id: string) => void;
}) {
  const picked = suggestions(survey);
  const tally = pathTally(survey);
  const remaining = survey.totals.deedsTotal - survey.totals.deedsDone;
  const counters = survey.activity.counters;
  return (
    <section className="grid min-w-0 gap-3 md:grid-cols-3">
      <Card className="min-w-0 overflow-hidden">
        <CardHeader className="gap-1.5 pb-2">
          <div className="flex min-w-0 items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <span className="text-[10px] uppercase tracking-wide text-muted-foreground">
                Position
              </span>
              <CardTitle className="flex flex-wrap items-baseline gap-1 text-xl font-bold tabular-nums leading-none">
                {survey.totals.tier}
                <span className="text-xs font-normal text-muted-foreground">
                  / {survey.totals.tierCount}
                </span>
                <span className="truncate text-xs font-normal text-muted-foreground">
                  {survey.totals.tierTitle}
                </span>
              </CardTitle>
            </div>
            <div className="flex shrink-0 flex-col items-end gap-1">
              <TrackMap survey={survey} />
              <span className="text-[10px] tabular-nums text-muted-foreground">
                {tally.done} done · {tally.started} started · {tally.left} left
              </span>
            </div>
          </div>
          <Bar percent={totalPercent(survey)} />
          <div className="flex min-w-0 items-baseline justify-between gap-2 text-[11px] text-muted-foreground">
            <span className="min-w-0 truncate">{milestoneLabel(survey)}</span>
            <span className="shrink-0 tabular-nums">
              {survey.totals.nextTierAt === null
                ? "summit"
                : `${xpLabel(survey.totals.nextTierAt - survey.totals.xp)} to go`}
            </span>
          </div>
        </CardHeader>
      </Card>

      <Card className="min-w-0 overflow-hidden">
        <CardHeader className="gap-1.5 pb-2">
          <div className="flex min-w-0 items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <span className="text-[10px] uppercase tracking-wide text-muted-foreground">
                Deed XP
              </span>
              <CardTitle className="flex flex-wrap items-baseline gap-1 text-xl font-bold tabular-nums leading-none">
                {xpLabel(survey.totals.xp)}
                <span className="text-xs font-normal text-muted-foreground">
                  / {xpLabel(survey.totals.xpAvailable)}
                </span>
              </CardTitle>
            </div>
            <div className="flex shrink-0 flex-col items-end gap-0.5">
              <span className="text-[10px] uppercase tracking-wide text-muted-foreground">
                Activity
              </span>
              <span className="text-base font-bold tabular-nums leading-none">
                {xpLabel(survey.activity.points)}
                {survey.activity.earnedThisRun > 0 ? (
                  <span className="pl-1 text-[10px] font-normal text-primary">
                    +{xpLabel(survey.activity.earnedThisRun)}
                  </span>
                ) : null}
              </span>
            </div>
          </div>
          <Bar percent={totalPercent(survey)} />
          <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-2 text-[11px] text-muted-foreground">
            <span className="tabular-nums">
              {survey.totals.deedsDone}/{survey.totals.deedsTotal} deeds
            </span>
            <span className="min-w-0 truncate tabular-nums">
              {xpLabel(counters.words)} words · {counters.links} links ·{" "}
              {counters.properties} props
            </span>
          </div>
        </CardHeader>
      </Card>

      <Card className="min-w-0 overflow-hidden">
        <CardHeader className="gap-1.5 pb-2">
          <span className="text-[10px] uppercase tracking-wide text-muted-foreground">
            Next up
          </span>
          <ul className="min-w-0">
            {picked.length === 0 ? (
              <li className="truncate text-sm leading-tight">
                Every deed is done.
              </li>
            ) : null}
            {picked.map((suggestion) => (
              <li
                key={suggestion.deed.id}
                className="group flex min-w-0 items-baseline gap-1.5 py-0.5"
                title={suggestionTooltip(survey, suggestion)}
              >
                <SuggestionChip kind={suggestion.kind} />
                <span className="min-w-0 flex-1 truncate text-xs leading-tight">
                  {suggestion.deed.title}
                </span>
                <span className="shrink-0 text-[11px] font-semibold tabular-nums text-primary">
                  +{suggestion.deed.xp}
                </span>
                {onOpenDeed ? (
                  <a
                    href={deedHash(suggestion.deed.id)}
                    onClick={(event) => {
                      event.preventDefault();
                      onOpenDeed(suggestion.deed.id);
                    }}
                    className="shrink-0 rounded px-1 text-[9px] uppercase tracking-wide text-muted-foreground underline decoration-dotted underline-offset-2 hover:text-foreground"
                    title={`Open ${suggestion.deed.title}`}
                  >
                    open
                  </a>
                ) : null}
              </li>
            ))}
          </ul>
          <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-2 text-[11px] text-muted-foreground">
            <span className="tabular-nums">
              {remaining} left · {survey.totals.deedsDone}/{survey.totals.deedsTotal}
            </span>
            <span className="min-w-0 truncate tabular-nums">
              {xpLabel(survey.noteCount)} notes · {shortStamp(survey.generatedAt)}
            </span>
          </div>
        </CardHeader>
      </Card>
    </section>
  );
}


/**
 * One deed, opened on its own.
 *
 * This is where a suggestion's `open` link lands: the deed with its full
 * context — path, progress, the knowledge line, how to do it, the documentation
 * and the notes behind the count — and a way back.
 */
export function DeedFocus({
  survey,
  id,
  onClose,
}: {
  survey: Survey;
  id: string;
  onClose: () => void;
}) {
  const path = survey.paths.find((entry) =>
    entry.deeds.some((deed) => deed.id === id)
  );
  const deed = path?.deeds.find((entry) => entry.id === id);
  if (!path || !deed) {
    return (
      <Card className="min-w-0">
        <CardHeader className="gap-1 pb-2">
          <CardTitle className="text-sm">Deed not found</CardTitle>
          <span className="text-[11px] text-muted-foreground">
            No deed called {id} in this survey.
          </span>
          <Button size="sm" variant="outline" onClick={onClose}>Close</Button>
        </CardHeader>
      </Card>
    );
  }
  const badge = deedBadge(deed);
  return (
    <Card className="min-w-0 overflow-hidden border-primary/40">
      <CardHeader className="gap-1 pb-2">
        <div className="flex min-w-0 items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <span className="text-[10px] uppercase tracking-wide text-muted-foreground">
              Path {path.tier} · {path.title} · {path.deedsDone}/{path.deedsTotal}
            </span>
            <CardTitle className="block max-w-full truncate text-base">
              {deed.title}
            </CardTitle>
            <span className="flex flex-wrap items-baseline gap-2 text-[11px] text-muted-foreground">
              <code className="rounded bg-muted px-1 py-0.5 font-mono text-[10px]">
                {deed.check}
              </code>
              <span className="tabular-nums">{badge.state}</span>
              <span className="tabular-nums">+{deed.xp} XP</span>
              {deed.done ? (
                <span className="text-primary">complete</span>
              ) : null}
            </span>
          </div>
          <div className="flex shrink-0 flex-col items-end gap-1">
            <Button size="sm" variant="outline" onClick={onClose}>
              Close
            </Button>
            {docsLink(deed.docs) ? (
              <a
                className="text-[10px] text-muted-foreground underline decoration-dotted underline-offset-2 hover:text-foreground"
                href={docsLink(deed.docs)!}
                target="_blank"
                rel="noreferrer noopener"
              >
                documentation →
              </a>
            ) : null}
          </div>
        </div>
        <Bar percent={deedPercent(deed)} />
      </CardHeader>
      <CardContent className="pt-0">
        <DeedDetail deed={deed} />
        {path.knowledge ? (
          <p className="border-t border-border/60 pt-2 text-[11px] leading-relaxed text-muted-foreground">
            <span className="text-foreground">About {path.title}:</span>{" "}
            {path.knowledge}
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}

/** The tree: paths as branches, deeds as leaves, joined by rails. */
export function TreeView({ survey }: { survey: Survey }) {
  const [closed, setClosed] = useState<Record<number, boolean>>({});
  return (
    <Card>
      <CardHeader className="pb-1">
        <CardTitle className="text-sm">
          Tree
          <span className="pl-2 text-[11px] font-normal text-muted-foreground">
            {survey.totals.tierCount} branches · {survey.totals.deedsTotal} leaves
          </span>
        </CardTitle>
      </CardHeader>
      <CardContent className="pt-0">
        <ul className="ml-1">
          {survey.paths.map((path) => {
            const state = pathState(path);
            const open = !closed[path.tier];
            return (
              <li key={path.tier} className="relative pl-4">
                <span className="absolute left-0 top-0 h-full border-l border-border" />
                <span className="absolute left-0 top-[18px] w-3 border-t border-border" />
                <button
                  type="button"
                  onClick={() =>
                    setClosed((value) => ({ ...value, [path.tier]: open }))}
                  aria-expanded={open}
                  className={`group flex w-full items-center gap-2 py-2 text-left ${
                    state === "complete" ? "opacity-70" : ""
                  }`}
                >
                  <Chevron open={open} />
                  <span className="text-xs tabular-nums text-muted-foreground">
                    {path.tier}
                  </span>
                  <span
                    className={`text-sm font-semibold ${
                      state === "complete" ? "text-muted-foreground" : ""
                    }`}
                  >
                    {path.title}
                  </span>
                  <StateBadge state={state} />
                  <span className="flex-1" />
                  <span className="text-[11px] tabular-nums text-muted-foreground">
                    {path.deedsDone}/{path.deedsTotal} · {path.xp}/{path.xpAvailable}
                  </span>
                  <span className="hidden text-[10px] uppercase tracking-wide text-muted-foreground group-hover:text-foreground sm:inline">
                    {open ? "hide" : "open"}
                  </span>
                </button>
                {open ? (
                  <ul className="ml-2">
                    {orderDeeds(path.deeds).map((deed) => (
                      <li key={deed.id} className="relative pl-4">
                        <span className="absolute left-0 top-0 h-full border-l border-border/60" />
                        <span className="absolute left-0 top-[14px] w-3 border-t border-border/60" />
                        <ul>
                          <DeedLine deed={deed} />
                        </ul>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}
