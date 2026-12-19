import { Card, CardHeader, CardTitle } from '@swamp-club/ui';
import type { Row } from './rows.ts';

export function Tile(props: { label: string; value?: string | number }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="font-medium text-muted-foreground">
          {props.label}
        </CardTitle>
        <div className="text-2xl font-bold tabular-nums">
          {props.value ?? '-'}
        </div>
      </CardHeader>
    </Card>
  );
}

export function Summary({ summary }: { summary: Row }) {
  return (
    <section className="grid grid-cols-3 gap-3 md:grid-cols-6">
      <Tile label="Extensions" value={summary.count} />
      <Tile label="Up to date" value={summary.upToDateCount} />
      <Tile label="Needs publish" value={summary.needsPublishCount} />
      <Tile label="Blocked" value={summary.blockedCount} />
      <Tile label="External" value={summary.externalCount} />
      <Tile label="Hygiene" value={summary.hygieneFailureCount} />
    </section>
  );
}

