// Parse and police what the model returned. A sentence is accepted only when
// it is short, speaks about the product rather than the code, and has an id we
// asked for. Everything else is rejected with a reason, never shown.

export type Summary = {
  id: string;
  title: string;
  when: string;
  points: string[];
};
export type Rejected = { id: string; reason: string };

export type Ingest = {
  items: Summary[];
  rejected: Rejected[];
};

/** One loose entry as it arrived, before the rules narrow it. */
export type RawSummary = {
  id?: unknown;
  title?: unknown;
  when?: unknown;
  detail?: unknown;
};

const BANNED = [
  "src/",
  ".ts",
  "module",
  "modules",
  "codebase",
  "refactor",
  "refactored",
];

function words(text: string): number {
  return text.trim().split(/\s+/).filter((w) => w.length > 0).length;
}

// Type names and config keys leak in as camelCase or snake_case; flags the user
// types are kebab-case, so those are allowed.
export function looksLikeCode(text: string): boolean {
  return /\b[a-z]+[A-Z][A-Za-z]*\b/.test(text) ||
    /\b[a-z]+_[a-z0-9_]+\b/.test(text);
}

export function rejectReason(
  item: { id?: unknown; title?: unknown; detail?: unknown },
): string | null {
  if (typeof item.id !== "string" || item.id.length === 0) return "no id";
  if (typeof item.title !== "string" || words(item.title) < 3) {
    return "no title";
  }
  if (words(item.title) > 9) return "title too long";
  const points = Array.isArray(item.detail)
    ? item.detail
    : typeof item.detail === "string"
    ? item.detail.split(/(?<=[.!?])\s+/)
    : [];
  if (points.length < 2) return "needs two lines";
  for (const p of points) {
    if (typeof p !== "string") return "line is not text";
    if (words(p) < 4) return "line too thin";
    if (words(p) > 32) return "line too long";
  }
  const text = String(item.title) + " " + points.join(" ");
  const lower = text.toLowerCase();
  for (const word of BANNED) {
    if (lower.includes(word)) return "mentions " + word;
  }
  // the title must label, not restate: too much overlap means the detail is
  // saying the same thing again
  const titleWords = String(item.title).toLowerCase().split(/\s+/)
    .filter((w) => w.length > 3);
  const detailWords = words(points.join(" "));
  if (titleWords.length > 0 && detailWords < 18) {
    const inDetail = titleWords.filter((w) =>
      points.join(" ")
        .toLowerCase().includes(w)
    ).length;
    if (inDetail / titleWords.length >= 0.8) return "title repeats detail";
  }
  return null;
}

// The model may wrap JSON in prose or fences, and may stop early. Take every
// complete object it produced and report what it did not answer.
export function stripYou(text: string): string {
  const trimmed = text.trim().replace(
    /^You\s+(?:can\s+|now\s+|no longer\s+)?/i,
    "",
  );
  return trimmed.replace(/^./, (c) => c.toUpperCase());
}

export function parseSummaries(text: string): Ingest {
  const start = text.indexOf("[");
  const end = text.lastIndexOf("]");
  const body = start >= 0 && end > start ? text.slice(start, end + 1) : "";
  let raw: RawSummary[] = [];
  try {
    const parsed = JSON.parse(body);
    if (Array.isArray(parsed)) raw = parsed;
  } catch {
    // fall back to scanning complete objects, so truncation loses one item
    for (const m of text.matchAll(/\{[^{}]*\}/g)) {
      try {
        raw.push(JSON.parse(m[0]));
      } catch {
        // not an object we can use
      }
    }
  }
  const items: Summary[] = [];
  const rejected: Rejected[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    const reason = rejectReason(entry);
    const id = typeof entry?.id === "string" ? entry.id : "";
    if (reason !== null) {
      rejected.push({ id, reason });
      continue;
    }
    if (seen.has(id)) continue;
    seen.add(id);
    const points = Array.isArray(entry.detail)
      ? entry.detail.map((p: unknown) => String(p).trim())
      : String(entry.detail).split(/(?<=[.!?])\s+/).map((p) => p.trim());
    items.push({
      id,
      title: String(entry.title).trim(),
      when: typeof entry.when === "string" ? entry.when.trim() : "",
      points: points.filter((p: string) => p.length > 0),
    });
  }
  return { items, rejected };
}
