// Geometry and the publish-state palette used by the diagram. The colours
// are the ones release-train's own Mermaid output uses, so the app and the
// .mmd file read the same way; each falls back when a theme is missing it.

export const BOX_W = 190;
export const BOX_H = 36;
export const GAP_X = 104;
export const GAP_Y = 10;
export const PAD = 20;

const COLOURS: Record<string, string> = {
  uptodate: 'var(--swamp-success, #39ff14)',
  promote: 'var(--swamp-info, #8fd14f)',
  needspublish: 'var(--swamp-warning, #ffb000)',
  blocked: 'var(--swamp-danger, #ff6b6b)',
  unknown: 'var(--swamp-running, #ff4dd2)',
  external: 'var(--swamp-cancelled, #7fa88a)',
};

export function stateKey(state: unknown): string {
  return String(state ?? '').replace(/[^a-zA-Z]/g, '').toLowerCase();
}

export function stateColour(state: unknown): string {
  return COLOURS[stateKey(state)] ?? COLOURS.external;
}

export function shortName(name: unknown): string {
  const text = String(name ?? '');
  const cut = text.lastIndexOf('/');
  return cut === -1 ? text : text.slice(cut + 1);
}

