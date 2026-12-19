export const RELEASE_TRAIN = '"@svendowideit/release-train"';
export const WORKFLOW = '@svendowideit/release-train';
export type Row = Record<string, any>;

export function contents(reply: unknown): Row[] {
  const results = (reply as { data?: { results?: { content?: unknown }[] } })
    ?.data?.results ?? [];
  return results.map((r) => (r.content ?? {}) as Row);
}

export function newest(rows: Row[], field: string): Row | undefined {
  let best: Row | undefined;
  for (const row of rows) {
    const a = String(row[field] ?? '');
    if (!best || a > String(best[field] ?? '')) best = row;
  }
  return best;
}

export function channels(published?: Record<string, string>) {
  return Object.entries(published ?? {}).filter(([, v]) => v && v !== 'none');
}

