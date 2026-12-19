// The rows are untyped swamp resources, read as loose records.
// deno-lint-ignore no-explicit-any
export type Row = Record<string, any>;

/** The channels an extension is published to, with a real version on each. */
export function channels(published?: Record<string, string>) {
  return Object.entries(published ?? {}).filter(([, v]) => v && v !== "none");
}
