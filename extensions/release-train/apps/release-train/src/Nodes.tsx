import { channels, type Row } from './rows.ts';

export function Nodes({ rows }: { rows: Row[] }) {
  const list = [...rows].sort((a, b) =>
    String(a.name).localeCompare(String(b.name))
  );
  return (
    <table className="w-full text-sm">
      <thead className="text-left text-muted-foreground">
        <tr>
          <th>Extension</th><th>Disk</th><th>Published</th><th>State</th>
          <th>Advice</th><th>Docs</th><th>Issues</th>
        </tr>
      </thead>
      <tbody>
        {list.map((n) => (
          <tr key={String(n.name)} className="border-t border-border align-top">
            <td className="py-1 pr-2 font-medium">{n.name}</td>
            <td className="pr-2 tabular-nums">{n.onDiskVersion ?? '-'}</td>
            <td className="pr-2">
              {channels(n.published).map((c) => c.join(' ')).join(', ') || '-'}
            </td>
            <td className="pr-2">{n.publishState ?? '-'}</td>
            <td className="pr-2">{n.channelAdvice?.channel ?? '-'}</td>
            <td className="pr-2">
              {[n.hygiene?.docsGrade, n.hygiene?.docsScore]
                .filter((v) => v !== undefined && v !== null)
                .join(' ')}
            </td>
            <td className="pr-2">{n.hygiene?.issues?.length ?? 0}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

