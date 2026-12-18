import { useEffect, useState } from "react";
import { useRequest, useSwamp } from "@swamp-club/app-sdk/react";
import { Badge, Card, CardContent, CardHeader, CardTitle } from "@swamp-club/ui";

type Bucket = {
  date: string;
  commits: number;
  feature: number;
  fix: number;
  added: number;
  removed: number;
};
type Commit = {
  sha: string;
  date: string;
  subject: string;
  kind: string;
  atoms: string[];
};
type Atom = {
  id: string;
  title: string;
  covers: string[];
  limits: string[];
  ask: string[];
  commits: number;
  features: number;
  fixes: number;
  added: number;
  removed: number;
  minor: number;
  minorShare: number;
  daysSince: number;
  stability: string;
  saturated: boolean;
  scopes?: {
    name: string;
    commits: number;
    features: number;
    fixes: number;
    timeline: Bucket[];
  }[];
  recent?: string[];
  first: Commit;
  last: Commit;
  timeline: Bucket[];
};
type Changes = {
  repoDir: string;
  window: {
    mode: string;
    since: string | null;
    from: string | null;
    to: string | null;
  };
  timeline: Bucket[];
  head: Commit | null;
  totals: { commits: number; byKind: Record<string, number> };
  atoms: Atom[];
  commits: Commit[];
};
type Webhook = { count: number; firstSeen: Commit | null; lastChange: Commit | null };

/** Plain-English meaning, in swamp terms, for each capability atom. */
const MEANING: Record<string, [string, string]> = {
  "surface.app": [
    "A dashboard app: a page the local dashboard serves, with data access and no static file behind a proxy.",
    "Replaces a generated HTML page plus a caddy route, and the hand-rolled server that fed it.",
  ],
  "trigger.webhook": [
    "An extension-defined webhook: an outside event calls a workflow instead of a poll finding the change.",
    "Replaces a scheduled polling loop when the upstream publishes events.",
  ],
  "trigger.schedule": [
    "A workflow schedule trigger that swamp itself runs under serve, not an external cron.",
    "Keep it when the upstream has no events; it is already the right answer.",
  ],
  "primitive.vault": [
    "Secrets read from a vault at run time rather than env vars or committed files.",
    "Replaces plaintext config and per-host .env files.",
  ],
  "primitive.data-lookup": [
    "The data model: typed resources, versioned writes and CEL lookups between steps.",
    "Replaces ad-hoc JSON files and re-fetching data a previous step already wrote.",
  ],
  "primitive.report": [
    "A method-scope report rendered from data, run after a method or workflow.",
    "Replaces text munging inside the method when the output is meant for a human.",
  ],
  "primitive.serve": [
    "swamp serve: an orchestrator that hosts workflows, schedules, webhooks and workspace routing.",
    "Replaces a hand-managed daemon and its reverse proxy.",
  ],
  "surface.local-dashboard": [
    "The local dashboard: pages, runs, data and apps served on this machine.",
    "Replaces a bespoke README-plus-browser workflow.",
  ],
  "surface.audit": [
    "The audit log: what the coding agent actually ran, next to what a workflow ran.",
    "Replaces guessing why a run did what it did.",
  ],
  "enabler.worker-placement": [
    "Worker placement: a workflow step can run on another enrolled machine.",
    "Replaces SSH-from-the-method to reach another host.",
  ],
  "enabler.datastore": [
    "A pluggable datastore backend for a team or shared repo, with locking.",
    "Replaces committing run state or sharing a single machine.",
  ],
  "surface.agent-sessions": [
    "Agent sessions: recorded agent turns that can be assessed and turned into swamp work.",
    "Replaces repeating the same chore by hand.",
  ],
  "lifecycle.upgrade-chain": [
    "A declared upgrade chain so old model definitions migrate instead of failing.",
    "Replaces telling users to delete and recreate state.",
  ],
  "lifecycle.preflight-check": [
    "Pre-flight checks that fail a run before it half-acts.",
    "Replaces discovering a missing dependency after the destructive step.",
  ],
};

function content<T>(reply: unknown): T | null {
  const results = (reply as {
    data?: { results?: { content?: T; version?: number }[] };
  })?.data?.results;
  if (!results || results.length === 0) return null;
  const sorted = [...results].sort(
    (a, b) => (b.version ?? 0) - (a.version ?? 0),
  );
  return sorted[0]?.content ?? null;
}

function shortDate(iso: string | null | undefined): string {
  return iso ? iso.slice(0, 10) : "unknown";
}

/** Monday of the ISO week a date falls in. */
function weekStart(day: string): string {
  const t = new Date(day + "T00:00:00Z");
  const dow = (t.getUTCDay() + 6) % 7;
  t.setUTCDate(t.getUTCDate() - dow);
  return t.toISOString().slice(0, 10);
}

/** A change that can break a user: migration, rename, removal, deprecation. */
function isBreaking(subject: string): boolean {
  return /\b(break|breaking|migrat|renam|deprecat|incompat|drop)\w*/i.test(subject);
}

/** A day series as a polyline; no axes, because the shape is the message. */
function Spark({
  values,
  width = 92,
  height = 26,
}: {
  values: number[];
  width?: number;
  height?: number;
}) {
  const max = Math.max(1, ...values);
  const step = values.length > 1 ? width / (values.length - 1) : 0;
  const points = values
    .map((v, i) => {
      const x = values.length > 1 ? i * step : width / 2;
      const y = height - 1 - (v / max) * (height - 2);
      return x.toFixed(1) + "," + y.toFixed(1);
    })
    .join(" ");
  return (
    <svg
      width={width}
      height={height}
      className="text-primary"
      aria-hidden="true"
    >
      <polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

const TONE = ["bg-muted", "bg-primary/25", "bg-primary/55", "bg-primary"];

/** One cell per week across the whole window: 0 none, 3 significant. */
function band(timeline: Bucket[], from: string | null, to: string | null): number[] {
  if (!from || !to) return [];
  const start = Date.parse(from + "T00:00:00Z");
  const end = Date.parse(to + "T00:00:00Z");
  const weeks = Math.max(1, Math.ceil((end - start) / (7 * 86400000)));
  const levels = new Array<number>(weeks).fill(0);
  for (const b of timeline) {
    const i = Math.floor(
      (Date.parse(b.date + "T00:00:00Z") - start) / (7 * 86400000),
    );
    if (i < 0 || i >= weeks) continue;
    const lvl = b.feature >= 3 || (b.feature >= 1 && b.added > 2000)
      ? 3
      : b.feature >= 1
      ? 2
      : b.commits > 0
      ? 1
      : 0;
    if (lvl > levels[i]) levels[i] = lvl;
  }
  return levels;
}

function Step({ done, label }: { done: boolean; label: string }) {
  return (
    <div className="flex items-center gap-2">
      <span
        className={"inline-block h-2 w-2 rounded-full " +
          (done ? "bg-primary" : "bg-muted")}
      />
      <span className={done ? "" : "text-muted-foreground"}>{label}</span>
    </div>
  );
}

function Tile({
  label,
  value,
  note,
  values,
}: {
  label: string;
  value: string | number;
  note?: string;
  values?: number[];
}) {
  return (
    <Card>
      <CardHeader className="gap-1">
        <CardTitle className="font-medium text-muted-foreground">{label}</CardTitle>
        <div className="flex items-end justify-between gap-2">
          <span className="text-2xl font-bold tabular-nums">{value}</span>
          {values ? <Spark values={values} /> : null}
        </div>
        {note ? <span className="text-xs text-muted-foreground">{note}</span> : null}
      </CardHeader>
    </Card>
  );
}

export function App() {
  const { app, connected } = useSwamp();
  const changes = content<Changes>(
    useRequest("data.query", { predicate: 'name == "changes"' }).data,
  );
  const webhook = content<Webhook>(
    useRequest("data.query", { predicate: 'name == "webhook"' }).data,
  );
  const [open, setOpen] = useState<string | null>(null);
  const replied = Boolean(changesReply.data);
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    if (replied) return;
    const t = setInterval(() => setElapsed((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [replied]);
  const kinds = changes?.totals?.byKind ?? {};
  const series = changes?.timeline ?? [];
  const from = changes?.window?.from ?? null;
  const to = changes?.window?.to ?? null;
  const days = from && to
    ? Math.max(1, (Date.parse(to) - Date.parse(from)) / 86400000 + 1)
    : 0;
  const sum = (f: (b: Bucket) => number) =>
    series.reduce((n, b) => n + f(b), 0);
  const churn = sum((b) => b.added + b.removed);
  const perDay = Math.round(churn / Math.max(1, days));
  return (
    <main className="flex flex-col gap-4 p-4">
      <header className="flex items-center justify-between">
        <h1 className="text-lg font-bold">{app.title}</h1>
        <Badge>{connected ? "Connected" : "Reconnecting"}</Badge>
      </header>
      {!replied ? (
        <Card>
          <CardHeader className="gap-1">
            <CardTitle>Reading the change report</CardTitle>
            <p className="text-xs text-muted-foreground">
              This page is only a view over swamp data - nothing is computed
              here. Elapsed {elapsed}s.
            </p>
          </CardHeader>
          <CardContent className="grid gap-2 text-xs">
            <Step done label="Dashboard bridge connected" />
            <Step done={replied} label="Queried the latest changes resource" />
            <Step done={Boolean(changes)} label="Parsed the report" />
            <p className="text-muted-foreground">
              If this stays here, the resource is missing or the reply shape
              changed. Run the advisor's changes method, then reload.
            </p>
          </CardContent>
        </Card>
      ) : null}
      {replied && !changes ? (
        <Card>
          <CardContent className="py-6 text-sm">
            The dashboard replied, but no changes resource was found. Run the
            advisor's changes method, then reload this page.
          </CardContent>
        </Card>
      ) : null}
      <p className="text-xs text-muted-foreground">
        {changes
          ? "Analysing " + changes.repoDir + " · " + shortDate(from) + " to " +
            shortDate(to) + " · " + changes.totals.commits + " commits · " +
            changes.atoms.length + " capabilities"
          : "No change report yet - run the changes method on the advisor."}
      </p>
      <section className="grid grid-cols-4 gap-3">
        <Tile
          label="Feature commits"
          value={kinds.feature ?? 0}
          note={"of " + (changes?.totals.commits ?? 0) + " commits"}
          values={series.map((b) => b.feature)}
        />
        <Tile
          label="Fix commits"
          value={kinds.fix ?? 0}
          note={"of " + (changes?.totals.commits ?? 0) + " commits"}
          values={series.map((b) => b.fix)}
        />
        <Tile
          label="Churn (lines)"
          value={churn.toLocaleString()}
          note={"total · about " + perDay.toLocaleString() + " per day"}
          values={series.map((b) => b.added + b.removed)}
        />
        <Tile
          label="History analysed"
          value={days + " days"}
          note={shortDate(from) + " to " + shortDate(to)}
        />
      </section>

      <Card>
        <CardHeader className="gap-1">
          <CardTitle>Capabilities touched</CardTitle>
          <p className="text-xs text-muted-foreground">
            A capability is a swamp surface, primitive or enabler an author
            chooses to use - not a commit. Each bar spans the whole analysis
            window, one cell per week: pale is some change, mid is a week a
            feature landed, solid is a significant week (three or more feature
            commits, or a feature with heavy churn). F and X are feature and fix
            commits across the window. Click a row for what it covers, where its
            edges are, and what is worth checking.
          </p>
        </CardHeader>
        <CardContent>
          {(changes?.atoms ?? []).map((a) => {
            const m = MEANING[a.id];
            const expanded = open === a.id;
            return (
              <div key={a.id} className="border-b py-2 last:border-0">
                <button
                  type="button"
                  title={m ? m[0] + " " + m[1] : a.id}
                  onClick={() => setOpen(expanded ? null : a.id)}
                  className="flex w-full items-center gap-3 text-left"
                >
                  <span className="flex-1">
                    <span className="block text-xs font-medium">{a.title}</span>
                    <span className="block font-mono text-[11px] text-muted-foreground">
                      {a.id} · {a.stability} · last changed {a.daysSince}d ago
                      {a.saturated ? " · saturated" : ""}
                    </span>
                  </span>
                  <span className="w-28 text-right text-xs tabular-nums text-muted-foreground">
                    {a.features}F {a.fixes}X
                  </span>
                </button>
                <div
                  className="mt-1 flex gap-px"
                  title={"weekly change intensity, " + shortDate(from) + " to " + shortDate(to)}
                >
                  {band(a.timeline ?? [], from, to).map((lvl, i) => (
                    <span key={i} className={"h-1.5 flex-1 " + TONE[lvl]} />
                  ))}
                </div>
                <div className="flex justify-between text-[10px] text-muted-foreground">
                  <span>{shortDate(from)}</span>
                  <span>{shortDate(to)}</span>
                </div>
                {(a.scopes ?? []).length > 1 ? (
                  <div className="mt-1 grid gap-1 pl-3">
                    {(a.scopes ?? []).slice(0, 8).map((s) => (
                      <div
                        key={s.name}
                        className="grid grid-cols-[6rem_1fr_auto] items-center gap-2"
                        title={s.name + ": " + s.commits + " commits"}
                      >
                        <span className="truncate font-mono text-[10px]">{s.name}</span>
                        <span className="flex gap-px">
                          {band(s.timeline, from, to).map((lvl, i) => (
                            <span key={i} className={"h-1 flex-1 " + TONE[lvl]} />
                          ))}
                        </span>
                        <span className="w-16 text-right text-[10px] tabular-nums text-muted-foreground">
                          {s.features}F {s.fixes}X
                        </span>
                      </div>
                    ))}
                  </div>
                ) : null}
                {expanded ? (
                  <div className="grid gap-2 pb-3 text-xs">
                    {a.covers.length ? (
                      <p>
                        <span className="font-medium">Covers:</span>{" "}
                        {a.covers.join("; ")}
                      </p>
                    ) : (
                      <p>{m ? m[1] : ""}</p>
                    )}
                    {a.limits.length ? (
                      <p>
                        <span className="font-medium">Edges and limits:</span>{" "}
                        {a.limits.join("; ")}
                      </p>
                    ) : null}
                    {a.ask.length ? (
                      <p>
                        <span className="font-medium">Worth checking:</span>{" "}
                        {a.ask.join("; ")}
                      </p>
                    ) : null}
                    <p className="text-muted-foreground">
                      {a.commits} commits · {a.added.toLocaleString()} lines added ·{" "}
                      {a.removed.toLocaleString()} removed · first {shortDate(a.first.date)},
                      last {shortDate(a.last.date)}
                    </p>
                    <div className="flex flex-wrap gap-1">
                      {(a.recent ?? []).map((line) => (
                        <span key={line} className="rounded border px-1 py-0.5 text-[11px]">
                          {line}
                        </span>
                      ))}
                    </div>
                    <p className="text-muted-foreground">
                      Fuller note for this capability: its features.yaml entry,
                      with the shipped/documented/settled clocks (phase 1 of the
                      plan).
                    </p>
                  </div>
                ) : null}
              </div>
            );
          })}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="gap-1">
          <CardTitle>Webhook trigger - one capability's whole life</CardTitle>
          <p className="text-xs text-muted-foreground">
            The window above is what changed lately. This is the full history of
            a single capability, which is how "did not know" and "was not
            available yet" get told apart.
          </p>
        </CardHeader>
        <CardContent className="grid gap-1 text-xs">
          <p>
            First commit {shortDate(webhook?.firstSeen?.date)}:{" "}
            {webhook?.firstSeen?.subject}
          </p>
          <p className="text-muted-foreground">
            {webhook?.count ?? 0} commits mention it; last change{" "}
            {shortDate(webhook?.lastChange?.date)} - {webhook?.lastChange?.subject}
          </p>
          <p className="text-muted-foreground">
            {webhook?.firstSeen?.date && from
              ? webhook.firstSeen.date.slice(0, 10) < from
                ? "It predates every extension in this window, so an extension not using it is a knowledge gap, not a timing problem."
                : "It landed inside this window; check an extension's own date before calling its absence a gap."
              : ""}
          </p>
        </CardContent>
      </Card>
    </main>
  );
}

