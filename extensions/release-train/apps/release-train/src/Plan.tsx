import type { Row } from './rows.ts';

export function Plan({ plan }: { plan?: Row }) {
  const steps: Row[] = plan?.steps ?? [];
  if (steps.length === 0) {
    return <p className="text-sm text-muted-foreground">No publish steps.</p>;
  }
  return (
    <table className="w-full text-sm">
      <thead className="text-left text-muted-foreground">
        <tr>
          <th>#</th><th>Extension</th><th>State</th><th>Channel</th>
          <th>Why</th><th>Command</th>
        </tr>
      </thead>
      <tbody>
        {steps.map((s) => (
          <tr key={String(s.name)} className="border-t border-border align-top">
            <td className="py-1 pr-2 tabular-nums">{s.order}</td>
            <td className="pr-2 font-medium">{s.name}</td>
            <td className="pr-2">{s.state}</td>
            <td className="pr-2">{s.targetChannel}</td>
            <td className="pr-2 text-muted-foreground">{s.channelReason}</td>
            <td className="font-mono text-xs">{s.command}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

