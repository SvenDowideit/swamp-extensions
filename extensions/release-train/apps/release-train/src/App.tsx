import { useState } from 'react';
import { Badge, Button, Card, CardContent, CardHeader, CardTitle } from '@swamp-club/ui';
import { useSwamp, useWorkflowRun } from '@swamp-club/app-sdk/react';
import { WORKFLOW } from './rows.ts';
import { useReleaseTrain } from './useReleaseTrain.ts';
import { Nodes } from './Nodes.tsx';
import { Diagram } from './Diagram.tsx';
import { Plan } from './Plan.tsx';
import { Summary } from './Tiles.tsx';

export function App() {
  const { app, connected } = useSwamp();
  const train = useReleaseTrain();
  const run = useWorkflowRun();
  const summary = train.summary ?? {};
  const [actionOnly, setActionOnly] = useState(false);
  const running = run.run.status === 'running';
  const analyze = () => {
    if (!app.local) void run.start({ workflowIdOrName: WORKFLOW });
  };
  return (
    <main className="flex flex-col gap-4 p-4">
      <header className="flex items-start justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold">{app.title}</h1>
          <p className="text-xs text-muted-foreground">
            {summary.generatedAt
              ? 'Analyzed ' + summary.generatedAt
              : 'No release-train data yet'}
          </p>
          {train.error ? (
            <p className="text-xs text-[var(--swamp-danger)]">{train.error}</p>
          ) : null}
          {app.local ? (
            <p className="text-xs text-muted-foreground">
              Analyze runs on the dashboard under swamp serve.
            </p>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          <Badge>{connected ? train.mode : 'Reconnecting'}</Badge>
          <Button size="sm" onClick={analyze} disabled={running || app.local}>
            {running ? 'Analyzing' : 'Analyze now'}
          </Button>
        </div>
      </header>
      <Summary summary={summary} />
      <Card>
        <CardHeader>
          <CardTitle>Dependency graph</CardTitle>
          <p className="text-xs text-muted-foreground">
            Read left to right. An extension sits to the right of everything
            it depends on, so publishing left to right is always safe; arrows
            point at what must ship first.
          </p>
          <Button size="sm" onClick={() => setActionOnly(!actionOnly)}>
            {actionOnly ? 'Show every extension' : 'Only what needs action'}
          </Button>
        </CardHeader>
        <CardContent>
          <Diagram graph={train.graph} actionOnly={actionOnly} />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Extensions</CardTitle>
        </CardHeader>
        <CardContent>
          <Nodes rows={train.nodes} />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Publish plan</CardTitle>
        </CardHeader>
        <CardContent>
          <Plan plan={train.plan} />
        </CardContent>
      </Card>
    </main>
  );
}

