import { useRequest, useSwamp } from '@swamp-club/app-sdk/react';
import { Badge, Card, CardContent, CardHeader, CardTitle } from '@swamp-club/ui';
import {
  compactTokens,
  communications,
  type CommsRow,
  emptyReason,
  formatAge,
  type HostRow,
  kindLabel,
  money,
  parseFleet,
  parseUsage,
  rec,
  str,
  summarise,
  type UsageSummary,
  verdictLabel,
} from './fleet.ts';

const SURVEY = 'modelType == "@figy/pi-agent"';
const USAGE = 'modelType == "@svendowideit/swamp-ide-pi-plugin" && specName == "usage"';

function age(iso: string): string {
  return formatAge(iso, Date.now()) || '-';
}

function Tile({ label, value }: { label: string; value: number | string }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="font-medium text-muted-foreground">{label}</CardTitle>
        <div className="text-2xl font-bold tabular-nums">{value}</div>
      </CardHeader>
    </Card>
  );
}

function tone(kind: string): string {
  if (kind === 'models') return 'text-emerald-500';
  if (kind === 'pi-no-models') return 'text-amber-500';
  if (kind === 'no-pi') return 'text-orange-500';
  return 'text-red-500';
}

function Hosts({ hosts }: { hosts: HostRow[] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Hosts</CardTitle>
        <p className="text-xs text-muted-foreground">
          What pi is installed as, and what it is configured with, on every machine
          the last survey reached.
        </p>
      </CardHeader>
      <CardContent>
        {hosts.length === 0 ? (
          <p className="text-sm text-muted-foreground">{emptyReason(hosts)}</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-muted-foreground">
                <th className="py-1">machine</th>
                <th>state</th>
                <th>pi</th>
                <th>endpoints</th>
                <th>models</th>
                <th>theme</th>
                <th>selected</th>
                <th>read</th>
              </tr>
            </thead>
            <tbody>
              {hosts.map((host) => (
                <tr key={host.machine} className="border-t border-border align-top">
                  <td className="py-1 font-mono">{host.machine}</td>
                  <td className={tone(host.kind)}>{kindLabel(host.kind)}</td>
                  <td className="font-mono">{host.piVersion || '-'}</td>
                  <td title={host.endpoints.map((point) => point.provider).join(', ')}>
                    {host.endpoints.length}
                  </td>
                  <td className="tabular-nums">{host.modelCount}</td>
                  <td>{host.theme || '-'}</td>
                  <td className="font-mono text-xs">{host.selectedModel || '-'}</td>
                  <td className="text-muted-foreground">{age(host.capturedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {hosts
          .filter((host) => host.error !== '')
          .map((host) => (
            <p key={host.machine} className="mt-2 text-xs text-muted-foreground">
              {host.machine}: {host.error}
            </p>
          ))}
      </CardContent>
    </Card>
  );
}

function Communications({
  rows,
  checkedAt,
}: {
  rows: CommsRow[];
  checkedAt: string;
}) {
  const unclaimed = rows.filter((row) => row.hosts.length === 0);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Communications</CardTitle>
        <p className="text-xs text-muted-foreground">
          Each provider and the address pi on each host actually sends requests
          to. "answers" means a real call came back, last checked {age(checkedAt)}.
        </p>
      </CardHeader>
      <CardContent>
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No provider is configured on any host in the last survey.
          </p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-muted-foreground">
                <th className="py-1">provider</th>
                <th>address</th>
                <th>on hosts</th>
                <th>last check</th>
                <th>model</th>
                <th>ms</th>
                <th>detail</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.provider} className="border-t border-border align-top">
                  <td className="py-1 font-mono">
                    {row.provider}
                    {row.diverged && (
                      <span className="ml-1 text-amber-500" title="one provider name, more than one address">
                        diverged
                      </span>
                    )}
                  </td>
                  <td className="font-mono text-xs">
                    {row.targets.length === 0
                      ? '-'
                      : row.targets.map((target) => (
                        <div key={target.baseUrl}>
                          {target.baseUrl}
                          <span className="text-muted-foreground">
                            {' '}
                            {target.hosts.join(', ')} ({target.api || 'api?'},{' '}
                            {target.models} models)
                          </span>
                        </div>
                      ))}
                  </td>
                  <td className="font-mono text-xs">
                    {row.hosts.length === 0 ? 'nowhere' : row.hosts.join(', ')}
                  </td>
                  <td
                    className={
                      row.probe === null
                        ? 'text-muted-foreground'
                        : row.probe.ok
                        ? 'text-emerald-500'
                        : 'text-red-500'
                    }
                  >
                    {verdictLabel(row.probe)}
                  </td>
                  <td className="font-mono text-xs">{row.probe === null ? '-' : row.probe.model}</td>
                  <td className="tabular-nums">{row.probe === null ? '-' : row.probe.ms}</td>
                  <td className="text-xs text-muted-foreground">
                    {row.probe === null ? '' : row.probe.error}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {unclaimed.length > 0 && (
          <p className="mt-2 text-xs text-amber-500">
            Checked but configured on no host: {unclaimed.map((row) => row.provider).join(', ')}
          </p>
        )}
      </CardContent>
    </Card>
  );
}

function Models({ usage }: { usage: UsageSummary | null }) {
  if (usage === null) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Models in use</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground">
            No usage recorded yet: run swamp behavior run ide-pi usage.
          </p>
        </CardContent>
      </Card>
    );
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>Models in use</CardTitle>
        <p className="text-xs text-muted-foreground">
          Counted by the pi addin per assistant turn: {usage.turns} turns over{' '}
          {usage.sessions.length} session(s) on this host, folded {age(usage.capturedAt)}.
        </p>
      </CardHeader>
      <CardContent>
        {usage.models.length === 0 ? (
          <p className="text-sm text-muted-foreground">No turn has been recorded yet.</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-muted-foreground">
                <th className="py-1">model</th>
                <th>turns</th>
                <th>tokens</th>
                <th>of which output</th>
                <th>cost</th>
                <th>sessions</th>
                <th>terminals</th>
                <th>last used</th>
              </tr>
            </thead>
            <tbody>
              {usage.models.map((row) => (
                <tr key={row.model} className="border-t border-border align-top">
                  <td className="py-1 font-mono">{row.model}</td>
                  <td className="tabular-nums">{row.turns}</td>
                  <td className="tabular-nums">{compactTokens(row.totalTokens)}</td>
                  <td className="tabular-nums">{compactTokens(row.outputTokens)}</td>
                  <td className="tabular-nums">{money(row.costUsd)}</td>
                  <td className="tabular-nums">{row.sessions}</td>
                  <td className="font-mono text-xs">{row.terminals.join(', ')}</td>
                  <td className="text-muted-foreground">{age(row.lastTurnAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {usage.turnsWithoutUsage > 0 && (
          <p className="mt-2 text-xs text-amber-500">
            {usage.turnsWithoutUsage} turn(s) carried no usage, so their tokens are not counted.
          </p>
        )}
        {usage.windowed && (
          <p className="mt-2 text-xs text-amber-500">
            This fold covers only the newest slice of the addin's event log, not the whole history.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

interface WorkerRow {
  name: string;
  status: string;
  platform: string;
}

function workersFrom(reply: unknown): WorkerRow[] {
  const outer = rec(reply);
  const inner = Object.keys(rec(outer.data)).length > 0 ? rec(outer.data) : outer;
  const list = Array.isArray(inner.workers)
    ? inner.workers
    : Array.isArray(inner.rows)
    ? inner.rows
    : [];
  const out: WorkerRow[] = [];
  for (const entry of list) {
    const record = rec(entry);
    const name = str(record.name) || str(record.id) || str(record.workerId);
    if (name === '') continue;
    out.push({
      name,
      status: str(record.status) || str(record.state),
      platform: str(record.platform),
    });
  }
  return out;
}

function Workers() {
  const { data, error } = useRequest('worker.list' as never, {} as never);
  if (error !== null && error !== undefined) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Workers</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground">{String(error)}</p>
        </CardContent>
      </Card>
    );
  }
  const workers = workersFrom(data);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Workers</CardTitle>
        <p className="text-xs text-muted-foreground">
          Hosts enrolled to run this repository's workflows.
        </p>
      </CardHeader>
      <CardContent>
        {workers.length === 0 ? (
          <p className="text-sm text-muted-foreground">No worker is enrolled.</p>
        ) : (
          <ul className="text-sm">
            {workers.map((worker) => (
              <li key={worker.name} className="flex justify-between border-t border-border py-1">
                <span className="font-mono">{worker.name}</span>
                <span className="text-muted-foreground">
                  {worker.status} {worker.platform}
                </span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

export function App() {
  const { app, connected } = useSwamp();
  const survey = useRequest('data.query' as never, {
    predicate: SURVEY,
  } as never);
  const usageReply = useRequest('data.query' as never, {
    predicate: USAGE,
  } as never);
  const fleet = parseFleet(survey.data);
  const rows = communications(fleet);
  const summary = summarise(fleet.hosts);
  const usage = parseUsage(usageReply.data);

  return (
    <main className="flex flex-col gap-4 p-4">
      <header className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-bold">{app.title}</h1>
          <p className="text-xs text-muted-foreground">
            Recorded by @figy/pi-agent, newest survey {age(fleet.capturedAt)}
          </p>
        </div>
        <Badge>{connected ? 'Connected' : 'Reconnecting'}</Badge>
      </header>
      <section className="grid grid-cols-2 gap-3 md:grid-cols-6">
        <Tile label="Hosts" value={summary.hosts} />
        <Tile label="pi installed" value={summary.installed} />
        <Tile label="no pi" value={summary.missing} />
        <Tile label="unreachable" value={summary.unreachable} />
        <Tile label="providers" value={summary.providers} />
        <Tile label="diverged" value={summary.diverged} />
      </section>
      {survey.error ? (
        <p className="text-sm text-red-500">
          Could not read recorded data: {String(survey.error)}
        </p>
      ) : null}
      <Hosts hosts={fleet.hosts} />
      <Communications rows={rows} checkedAt={fleet.probeCapturedAt} />
      <Models usage={usage} />
      <Workers />
    </main>
  );
}


