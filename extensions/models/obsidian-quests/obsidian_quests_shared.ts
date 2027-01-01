/**
 * Obsidian quests — shared types, parsing, vault scanning and deed checks.
 *
 * Everything in this module is pure apart from {@link scanVault} and
 * {@link discoverVaultRoot}, which touch the filesystem only to read. No module
 * here writes to a vault: writes belong to the `@magistr/obsidian/vault` model,
 * which stays the single writer of note files.
 *
 * Design rule: a deed is data (`check` + flat parameters + threshold), and the
 * only code a deed can invoke is one of the primitives in {@link CHECKS}. A
 * catalogue therefore cannot do anything surprising, and every primitive is
 * tested directly.
 *
 * @module
 */

import { basename, join, relative, resolve } from "jsr:@std/path@1.1.6";

// ---------------------------------------------------------------------------
// Deeds
// ---------------------------------------------------------------------------

/** Comparison used to decide whether a deed's count satisfies its threshold. */
export const COMPARATORS = [">=", ">", "<=", "<", "=="] as const;
export type Comparator = typeof COMPARATORS[number];

/** The primitives a deed may name. Closed, so a typo cannot ship. */
export const CHECK_IDS = [
  "note.count",
  "frontmatter.key",
  "tag.nested",
  "tag.distinct",
  "body.regex",
  "link.embed",
  "link.blockref",
  "link.orphan",
  "file.glob",
  "note.touchedSince",
  "link.count",
  "link.unresolved",
  "note.outlinks",
  "body.checkbox",
  "body.heading",
  "body.footnote",
  "body.table",
  "body.math",
  "body.code",
  "body.wordcount",
  "file.extension",
  "frontmatter.keys",
  "note.written",
  "note.machineOnly",
  "config.value",
  "config.file",
  "core.enabled",
  "plugin.enabled",
  "plugin.count",
] as const;
export type CheckId = typeof CHECK_IDS[number];

/** One achievement in the catalogue. Flat on purpose: no nested parameters. */
export type Deed = {
  /** Stable id; never reuse one. */
  id: string;
  /** Path (tier) the deed belongs to, 1-based. */
  tier: number;
  /** XP awarded when the deed is satisfied. */
  xp: number;
  /** Short imperative title shown in lists. */
  title: string;
  /** Obsidian features this deed makes you use. */
  teaches: string[];
  /** A fact about how Obsidian actually behaves, worth knowing on its own. */
  knowledge: string;
  /** Documentation for the feature, so the deed can be understood. */
  docs: string;
  /** How to do it, in one or two sentences. */
  hint: string;
  /** One of {@link CHECK_IDS}. */
  check: CheckId;
  /** Count that satisfies the deed. Defaults to 1. */
  threshold?: number;
  /** How the count is compared. Defaults to `>=`. */
  comparator?: Comparator;
  /**
   * `frontmatter.key`: the property name.
   * `core.enabled` / `plugin.enabled`: the plugin id.
   */
  key?: string;
  /** `frontmatter.key`: require this value (string, case-insensitive). */
  value?: string;
  /** `body.regex` / `file.glob`: the pattern. */
  pattern?: string;
  /** `note.touchedSince`: number of days. */
  days?: number;
  /**
   * Minimum per-note count for `note.outlinks`, `body.heading` and
   * `body.wordcount`.
   */
  min?: number;
  /** `file.extension`: comma-separated extensions, with or without the dot. */
  extensions?: string;
  /** `config.*`: the settings file name, e.g. `app.json`. */
  file?: string;
  /** `config.value` / `config.file`: a dot path, or a glob inside `.obsidian`. */
  path?: string;
  /**
   * Compare against the percentage of notes rather than the raw count, so one
   * deed works on a 50-note vault and a 5,000-note one. `threshold` is then
   * 0-100.
   */
  percent?: boolean;
};

/** One path (tier) of the quest line. */
export type QuestPath = {
  tier: number;
  title: string;
  description: string;
  /** Why this path exists, in one idea worth remembering. */
  knowledge: string;
  /** Documentation for the path's theme. */
  docs: string;
};

/** Result of evaluating one deed. */
export type CheckResult = {
  /** Raw count the check produced. */
  count: number;
  /** Notes, tags or files that make the count true (capped). */
  evidence: string[];
  /**
   * Size of the set the evidence was drawn from, when it is not `count` — a
   * single summary string standing in for hundreds of links, for example.
   */
  total?: number;
};

/** A signature every check primitive implements. */
export type CheckFn = (scan: VaultScan, deed: Deed) => CheckResult;

// ---------------------------------------------------------------------------
// Notes and scans
// ---------------------------------------------------------------------------

/** One Markdown note, parsed. */
export type Note = {
  /** Path relative to the vault root, with `/` separators. */
  relPath: string;
  /** Parsed top-level frontmatter keys. */
  frontmatter: Record<string, unknown>;
  /** Body after the frontmatter block. */
  body: string;
  /** The whole file, normalised to `\n`. */
  text: string;
  /** Modification time, ms since epoch. */
  mtimeMs: number;
  /** Size in bytes. */
  size: number;
  /** Words outside any managed region: what a person wrote. */
  humanWords?: number;
  /**
   * True when this note's human text differs from the previous survey's
   * fingerprint. Only set when the scan was given one; `undefined` means
   * "unknown", not "unchanged".
   */
  humanChanged?: boolean;
};

/** The whole vault as the checks see it. */
export type VaultScan = {
  /** Absolute vault root. */
  root: string;
  /** Every scanned file, relative, `/` separators (Markdown and not). */
  files: string[];
  /** Every Markdown note, parsed. */
  notes: Note[];
  /** Files skipped by glob, directory rule, symlink or size limit. */
  skipped: number;
  /**
   * True when a cap cut the scan short (the file cap or `maxNotes`), so a
   * caller can say "scored 20,000 of 25,000 notes" instead of implying it read
   * everything.
   */
  truncated: boolean;
  /** Clock the scan started at, so checks that age notes stay deterministic. */
  now: number;
  /** Vault-wide counters, computed once and reused by checks and the score. */
  stats: VaultStats;
  /**
   * Obsidian's own settings, read from an allowlist of `.obsidian` files.
   *
   * Settings are how most features are turned on, so a quest that cannot see
   * them can only ever score the notes. Only these files are read, never a
   * plugin's own data file, which is where plugin credentials live.
   */
  config: VaultConfig;
};

/** The `.obsidian` view a scan exposes. */
export type VaultConfig = {
  /** Parsed allowlisted settings files, keyed by file name. */
  values: Record<string, unknown>;
  /** Allowlisted paths inside `.obsidian`, `/`-separated. */
  listing: string[];
  /** True when `.obsidian` was found at all. */
  present: boolean;
};

/** Settings files this extension will read. Nothing else. */
export const CONFIG_ALLOWLIST = [
  "app.json",
  "appearance.json",
  "backlink.json",
  "bookmarks.json",
  "canvas.json",
  "community-plugins.json",
  "core-plugins.json",
  "daily-notes.json",
  "graph.json",
  "hotkeys.json",
  "templates.json",
  "types.json",
  "workspaces.json",
  "zk-prefixer.json",
];

/** Vault-wide counters. */
export type VaultStats = {
  notes: number;
  /** Notes with human text left after managed regions are removed. */
  humanNotes: number;
  /** Notes whose entire body is machine-written (a diary page, for example). */
  machineOnly: number;
  /** Words a person wrote, across the vault. */
  words: number;
  links: number;
  unresolvedLinks: number;
  tags: number;
  headings: number;
  checkboxes: number;
  embeds: number;
  properties: number;
  files: number;
  media: number;
};

// ---------------------------------------------------------------------------
// Minimal YAML subset
// ---------------------------------------------------------------------------

/**
 * Strip one layer of quotes, honouring the escapes YAML actually defines.
 *
 * Double quotes process `\\`, `\"`, `\n`, `\r`, `\t` (and `\/`); single
 * quotes are literal, with `''` as the only escape — which is why a regex
 * pattern is written with single quotes when it must keep a backslash.
 */
function unquote(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if (first === '"' && last === '"') {
      return trimmed.slice(1, -1).replace(
        /\\(["\\/nrt])/g,
        (_match, char: string) => {
          if (char === "n") return "\n";
          if (char === "r") return "\r";
          if (char === "t") return "\t";
          return char;
        },
      );
    }
    if (first === "'" && last === "'") {
      return trimmed.slice(1, -1).replace(/''/g, "'");
    }
  }
  return trimmed;
}

/** Parse one scalar, including inline `[a, b]` arrays. */
export function parseScalar(raw: string): unknown {
  const value = raw.trim();
  if (!value) return "";
  if (value.startsWith("[") && value.endsWith("]")) {
    const inner = value.slice(1, -1).trim();
    if (!inner) return [];
    return inner.split(",").map((part) => parseScalar(part));
  }
  if (value === "true") return true;
  if (value === "false") return false;
  if (value === "null" || value === "~") return null;
  if (/^-?\d+(\.\d+)?$/.test(value)) return Number(value);
  return unquote(value);
}

/**
 * Parse the small YAML subset Obsidian writes into frontmatter and that this
 * extension writes into `deeds.yaml`.
 *
 * Supported: `key: value`, `key: [a, b]`, quoted scalars, `key:` followed by
 * `- item` lines, and `#` comments. **Nested mappings are ignored** — a top-level
 * key whose value is a nested map parses as `null`. That is a deliberate limit:
 * nothing in a deed or a property check needs a nested value, and a full YAML
 * parser would add a dependency and a class of surprises.
 */
export function parseSimpleYaml(src: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const lines = src.replace(/\r\n/g, "\n").split("\n");
  let i = 0;
  while (i < lines.length) {
    const raw = lines[i];
    i++;
    const line = raw.trimEnd();
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    // Indented lines belong to the previous key; they are consumed below or
    // ignored here.
    if (raw.startsWith(" ") || raw.startsWith("\t")) continue;
    const match = /^([^:#][^:]*):(?:[ \t]+(.*))?$/.exec(line);
    if (!match) continue;
    const key = unquote(match[1]);
    // Frontmatter is untrusted text. Assigning `__proto__` would retarget the
    // object's prototype instead of creating a key, so those three names are
    // read as ordinary data by being skipped rather than by being dangerous.
    if (key === "__proto__" || key === "constructor" || key === "prototype") {
      continue;
    }
    const inline = (match[2] ?? "").trim();
    if (inline) {
      out[key] = parseScalar(inline);
      continue;
    }
    const items: unknown[] = [];
    let j = i;
    while (j < lines.length) {
      const next = lines[j];
      if (!next.trim()) {
        j++;
        continue;
      }
      if (!(next.startsWith(" ") || next.startsWith("\t"))) break;
      const item = /^\s*-\s+(.*)$/.exec(next);
      if (!item) break;
      items.push(parseScalar(item[1].trim()));
      j++;
    }
    out[key] = items.length ? items : null;
    i = j;
  }
  return out;
}

/** Result of splitting a note into frontmatter and body. */
export type FrontmatterSplit = {
  frontmatter: Record<string, unknown>;
  body: string;
  hasFrontmatter: boolean;
};

/**
 * Split a note into frontmatter and body.
 *
 * Frontmatter is recognised only when the file starts with `---` on its own
 * line and a later line is exactly `---` or `...`. A `---` later in the body
 * (a horizontal rule, a table separator) is never mistaken for frontmatter
 * because the block must open on line 1.
 */
export function splitFrontmatter(text: string): FrontmatterSplit {
  const normalised = text.replace(/\r\n/g, "\n").replace(/^\uFEFF/, "");
  if (!normalised.startsWith("---\n")) {
    return { frontmatter: {}, body: normalised, hasFrontmatter: false };
  }
  const lines = normalised.split("\n");
  let end = -1;
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trimEnd();
    if (line === "---" || line === "...") {
      end = i;
      break;
    }
  }
  if (end === -1) {
    return { frontmatter: {}, body: normalised, hasFrontmatter: false };
  }
  const yaml = lines.slice(1, end).join("\n");
  const body = lines.slice(end + 1).join("\n");
  return { frontmatter: parseSimpleYaml(yaml), body, hasFrontmatter: true };
}

// ---------------------------------------------------------------------------
// Markdown extraction
// ---------------------------------------------------------------------------

/** Remove fenced code blocks and inline code so tags inside them are ignored. */
export function stripCode(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/~~~[\s\S]*?~~~/g, " ")
    .replace(/`[^`\n]*`/g, " ");
}

/**
 * Inline `#tags`, including nested `#area/topic`.
 *
 * A `#` only starts a tag at the start of a line or after whitespace or a
 * bracket, so `https://x/#anchor` and `#1` heading markers do not count, and a
 * tag must contain a non-digit character.
 */
export function extractTags(text: string): string[] {
  const found: string[] = [];
  const source = stripCode(text);
  const re = /(^|[\s([{])#([A-Za-z0-9_][A-Za-z0-9_/-]*)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(source)) !== null) {
    const tag = match[2].replace(/[-/]+$/, "");
    if (!tag || /^\d+$/.test(tag)) continue;
    found.push(tag);
  }
  return found;
}

/** Frontmatter `tags`, from a string, a comma string or a list. */
export function frontmatterTags(
  frontmatter: Record<string, unknown>,
): string[] {
  const raw = frontmatter.tags ?? frontmatter.tag;
  if (typeof raw === "string") {
    return raw
      .split(/[,\s]+/)
      .map((tag) => tag.replace(/^#/, "").trim())
      .filter(Boolean);
  }
  if (Array.isArray(raw)) {
    return raw
      .map((tag) => String(tag).replace(/^#/, "").trim())
      .filter(Boolean);
  }
  return [];
}

/** Every tag on a note: frontmatter plus inline. */
export function noteTags(note: Note): string[] {
  return [...frontmatterTags(note.frontmatter), ...extractTags(note.body)];
}

/** Wikilink targets in a note, without aliases or anchors. */
export function extractWikilinks(text: string): string[] {
  const targets: string[] = [];
  const re = /(!?)\[\[([^\]]+)\]\]/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const body = match[2];
    const target = body.split("|")[0].split("#")[0].trim();
    if (target) targets.push(target);
  }
  return targets;
}

/** True when the note embeds another note or file (`![[…]]`). */
export function hasEmbed(text: string): boolean {
  return /!\[\[[^\]]+\]\]/.test(text);
}

/** Block ids this note defines (`^id` at the end of a line). */
export function extractBlockIds(text: string): string[] {
  const ids: string[] = [];
  for (const line of text.split("\n")) {
    const match = /\s\^([A-Za-z0-9-]+)\s*$/.exec(line);
    if (match) ids.push(match[1]);
  }
  return ids;
}

/** Block ids this note references (`[[…#^id]]` or `[[^id]]`). */
export function extractBlockRefs(text: string): string[] {
  const ids: string[] = [];
  const re = /\[\[[^\]]*#\^([A-Za-z0-9-]+)\]\]/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) ids.push(match[1]);
  const bare = /\[\[\^([A-Za-z0-9-]+)\]\]/g;
  while ((match = bare.exec(text)) !== null) ids.push(match[1]);
  return ids;
}

/** Convert a glob to a regular expression over `/`-separated relative paths. */
export function globToRegExp(pattern: string): RegExp {
  let out = "^";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        i++;
        if (pattern[i + 1] === "/") {
          i++;
          out += "(?:.*/)?";
        } else {
          out += ".*";
        }
      } else {
        out += "[^/]*";
      }
    } else if (ch === "?") {
      out += "[^/]";
    } else if (ch === "[") {
      // A character class is copied through untouched; `[0-9]` must stay a
      // class, not become a literal.
      const close = pattern.indexOf("]", i + 1);
      if (close === -1) {
        out += "\\[";
        continue;
      }
      const body = pattern.slice(i + 1, close).replace(/\\/g, "\\\\");
      out += `[${body}]`;
      i = close;
    } else {
      out += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  // Vaults are routinely case-insensitive on macOS and Windows, and folders
  // named "Templates" or "Daily" are common, so globs match case-insensitively
  // everywhere rather than only on those platforms.
  return new RegExp(out + "$", "i");
}

/** True when `path` matches any glob in `patterns`. */
export function matchesAnyGlob(path: string, patterns: string[]): boolean {
  return patterns.some((pattern) => globToRegExp(pattern).test(path));
}

/**
 * A region a swamp extension owns, between its markers.
 *
 * The diary extension rewrites `<!-- swamp:diary:begin -->…<!-- swamp:diary:end -->`
 * every hour. Anything inside belongs to the machine, so it must not count as
 * the person writing, or a vault's score moves while nobody is at the keyboard.
 */
export const MANAGED_REGION_RE =
  /<!--\s*swamp:([A-Za-z0-9_-]+):begin\s*-->[\s\S]*?<!--\s*swamp:\1:end\s*-->/g;

/** The text of a note a person can actually edit: managed regions removed. */
export function humanText(note: Note | string): string {
  const text = typeof note === "string" ? note : note.body;
  return text.replace(MANAGED_REGION_RE, "").trim();
}

/**
 * A note with a managed region is machine-managed.
 *
 * The diary leaves a short constant remnant outside its markers — a heading or a
 * template line — and treating that as authorship made every daily page look
 * six-words human-written.
 */
export function hasManagedRegion(text: string): boolean {
  MANAGED_REGION_RE.lastIndex = 0;
  return MANAGED_REGION_RE.test(text);
}

/** Below this, a remnant left outside a managed region is template, not writing. */
export const TRIVIAL_HUMAN_CHARS = 20;

/** Words a person wrote in a note, ignoring whatever automation wrote. */
export function humanWords(note: Note): number {
  const authored = humanText(note);
  if (hasManagedRegion(note.text) && authored.length < TRIVIAL_HUMAN_CHARS) {
    return 0;
  }
  return countWords(authored);
}

/** True when the note is machine output only: no human text worth counting. */
export function isMachineOnly(note: Note): boolean {
  return humanWords(note) === 0 && note.body.length > 0;
}

/**
 * A cheap, stable fingerprint of a note's human text.
 *
 * Whitespace is normalised first, so re-wrapping a paragraph is not "writing"
 * while a single changed word is. FNV-1a: 32 bits is plenty for "did this
 * change", and a whole vault's hashes fit in one small ledger.
 */
export function humanHash(note: Note): number {
  const text = humanText(note).replace(/\s+/g, " ");
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

/**
 * Count words the way a person would: runs of non-space characters, plus one
 * per CJK character.
 *
 * A 5,000-character Chinese note is one "word" to a whitespace split, which
 * would make every word-count deed unreachable in that vault.
 */
export function countWords(text: string): number {
  const trimmed = stripCode(text).trim();
  if (!trimmed) return 0;
  const spaced = trimmed.split(/\s+/).length;
  const cjk =
    (trimmed.match(/[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/g) ??
      [])
      .length;
  return spaced + cjk;
}

/**
 * ATX headings (`#` at the start of a line, up to six).
 *
 * Fenced code is stripped first: `# comment` inside a bash block is not a
 * heading, and without this a vault of code samples earns every heading deed.
 */
export function countHeadings(body: string): number {
  let count = 0;
  for (const line of stripCode(body).split("\n")) {
    if (/^#{1,6}\s+\S/.test(line)) count++;
  }
  return count;
}

/** True when the body holds a markdown table (header row plus delimiter row). */
export function hasTable(body: string): boolean {
  // A table inside a code fence is an example, not a table.
  const lines = stripCode(body).split("\n");
  for (let i = 0; i < lines.length - 1; i++) {
    if (
      /^\s*\|.*\|\s*$/.test(lines[i]) &&
      /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1])
    ) {
      return true;
    }
  }
  return false;
}

/** True when the body holds inline (`$x$`) or block (`$$`) maths. */
export function hasMath(body: string): boolean {
  const source = stripCode(body);
  return /\$\$[\s\S]+?\$\$/.test(source) ||
    /(^|[^\\$])\$[^$\n]+\$/.test(source);
}

/** True when the body holds a footnote reference (`[^name]`). */
export function hasFootnote(body: string): boolean {
  // `[^abc]` in a regex inside a code fence is not a footnote.
  return /\[\^[^\]\s]+\]/.test(stripCode(body));
}

/** True when the body holds a fenced code block that names a language. */
export function hasLanguageCodeBlock(body: string): boolean {
  return /^\s*```[A-Za-z0-9_+-]+\s*$/m.test(body);
}

/** Lower-case extension of a path, including the dot, or `""`. */
export function extensionOf(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? "" : name.slice(dot).toLowerCase();
}

/** Extensions treated as media (images, audio, video). */
export const MEDIA_EXTENSIONS = [
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".svg",
  ".avif",
  ".bmp",
  ".mp3",
  ".m4a",
  ".wav",
  ".ogg",
  ".opus",
  ".flac",
  ".mp4",
  ".mov",
  ".webm",
  ".mkv",
  ".pdf",
];

/** Count every stat a scan reports. */
export function computeStats(
  notes: Note[],
  files: string[],
): VaultStats {
  let words = 0;
  let links = 0;
  let tags = 0;
  let headings = 0;
  let checkboxes = 0;
  let embeds = 0;
  const properties = new Set<string>();
  let humanNotes = 0;
  let machineOnly = 0;
  for (const note of notes) {
    // Everything is measured on the human text: a diary entry the machine
    // rewrote must not look like the person writing.
    const authored = humanText(note);
    const authoredWords = humanWords(note);
    if (authoredWords > 0) humanNotes++;
    else if (note.body.length > 0) machineOnly++;
    words += authoredWords;
    links += noteLinks(note).length;
    tags += noteTags(note).length;
    headings += countHeadings(authored);
    checkboxes += (authored.match(/^\s*[-*] \[[ xX]\]/gm) ?? []).length;
    if (hasEmbed(note.text)) embeds++;
    for (const key of Object.keys(note.frontmatter)) {
      properties.add(key.toLowerCase());
    }
  }
  const existing = new Set<string>();
  for (const note of notes) {
    existing.add(linkKey(note.relPath));
    existing.add(linkKey(basename(note.relPath)));
  }
  let unresolved = 0;
  for (const note of notes) {
    for (const link of noteLinks(note)) {
      if (
        !existing.has(linkKey(link)) && !existing.has(linkKey(basename(link)))
      ) {
        unresolved++;
      }
    }
  }
  return {
    notes: notes.length,
    humanNotes,
    machineOnly,
    words,
    links,
    unresolvedLinks: unresolved,
    tags,
    headings,
    checkboxes,
    embeds,
    properties: properties.size,
    files: files.length,
    media: files.filter((file) => MEDIA_EXTENSIONS.includes(extensionOf(file)))
      .length,
  };
}

// ---------------------------------------------------------------------------
// Vault discovery and scanning
// ---------------------------------------------------------------------------

/** Directories never walked. */
export const DEFAULT_EXCLUDE_DIRS = [
  ".obsidian",
  ".trash",
  ".git",
  "node_modules",
];

/** Paths never walked, as globs over vault-relative paths. */
export const DEFAULT_EXCLUDE_GLOBS = ["**/templates/**"];

/** Markdown extensions treated as notes. */
const NOTE_EXTENSIONS = [".md", ".markdown"];

/** True when a relative path is a note this extension parses. */
export function isNote(path: string): boolean {
  const lower = path.toLowerCase();
  return NOTE_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

/** Expand a leading `~` and resolve to an absolute path. */
export function expandPath(path: string): string {
  const home = Deno.env.get("HOME") ?? Deno.env.get("USERPROFILE") ?? "";
  if (path === "~") return resolve(home);
  if (path.startsWith("~/") || path.startsWith("~\\")) {
    return resolve(join(home, path.slice(2)));
  }
  return resolve(path);
}

/** Obsidian's own vault registry path, per platform. */
export function obsidianRegistryPath(
  options: {
    platform?: string;
    env?: Record<string, string | undefined>;
    home?: string;
  } = {},
): string {
  const env = options.env ?? Deno.env.toObject();
  const platform = options.platform ?? Deno.build.os;
  const home = options.home ??
    (platform === "windows"
      ? (env.USERPROFILE ?? env.HOME ?? "")
      : (env.HOME ?? env.USERPROFILE ?? ""));
  if (platform === "windows") {
    const appData = env.APPDATA ?? (home ? `${home}\\AppData\\Roaming` : "");
    return appData ? `${appData}\\obsidian\\obsidian.json` : "obsidian.json";
  }
  if (platform === "darwin") {
    return `${home}/Library/Application Support/obsidian/obsidian.json`;
  }
  const xdg = env.XDG_CONFIG_HOME;
  return xdg
    ? `${xdg}/obsidian/obsidian.json`
    : `${home}/.config/obsidian/obsidian.json`;
}

/** One vault from Obsidian's registry. */
export type RegisteredVault = {
  id: string;
  name: string;
  path: string;
  open: boolean;
  ts: number;
};

/** Read every vault Obsidian has registered. Returns `[]` when absent. */
export async function readVaultRegistry(
  registryPath: string,
): Promise<RegisteredVault[]> {
  let raw: string;
  try {
    raw = await Deno.readTextFile(registryPath);
  } catch {
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  const vaults = (parsed as { vaults?: Record<string, unknown> }).vaults;
  if (!vaults || typeof vaults !== "object") return [];
  const out: RegisteredVault[] = [];
  for (const [id, value] of Object.entries(vaults)) {
    if (!value || typeof value !== "object") continue;
    const entry = value as { path?: unknown; open?: unknown; ts?: unknown };
    if (typeof entry.path !== "string" || !entry.path) continue;
    out.push({
      id,
      name: basename(entry.path),
      path: entry.path,
      open: entry.open === true,
      ts: typeof entry.ts === "number" ? entry.ts : 0,
    });
  }
  return out;
}

/** How the vault root was chosen. */
export type VaultRootSource =
  | "argument"
  | "registry-open"
  | "registry-name"
  | "registry-only";

/** A resolved vault root plus how it was found. */
export type ResolvedVault = {
  root: string;
  source: VaultRootSource;
  registryPath: string;
  available: RegisteredVault[];
};

/**
 * Resolve the vault root.
 *
 * `vaultRoot` wins. Otherwise Obsidian's registry is consulted: the vault marked
 * open, else the one matching `vaultName` by folder name, else the only
 * registered vault. A missing or ambiguous registry throws with the list of
 * candidates, because guessing which vault a person means is worse than asking.
 */
export async function discoverVaultRoot(
  options: { vaultRoot?: string; vaultName?: string } = {},
): Promise<ResolvedVault> {
  const registryPath = obsidianRegistryPath();
  const available = await readVaultRegistry(registryPath);
  if (options.vaultRoot) {
    return {
      root: expandPath(options.vaultRoot),
      source: "argument",
      registryPath,
      available,
    };
  }
  if (options.vaultName) {
    const named = available.find((vault) => vault.name === options.vaultName);
    if (!named) {
      throw new Error(
        `No vault named "${options.vaultName}" is registered at ${registryPath}. ` +
          `Registered: ${available.map((v) => v.name).join(", ") || "none"}.`,
      );
    }
    return {
      root: named.path,
      source: "registry-name",
      registryPath,
      available,
    };
  }
  const open = available.find((vault) => vault.open);
  if (open) {
    return {
      root: open.path,
      source: "registry-open",
      registryPath,
      available,
    };
  }
  if (available.length === 1) {
    return {
      root: available[0].path,
      source: "registry-only",
      registryPath,
      available,
    };
  }
  if (!available.length) {
    throw new Error(
      `No Obsidian vault found. Obsidian's registry at ${registryPath} is ` +
        `missing or empty, so pass vaultRoot explicitly.`,
    );
  }
  throw new Error(
    `Several vaults are registered and none is open: ` +
      `${
        available.map((v) => v.name).join(", ")
      }. Pass vaultRoot or vaultName.`,
  );
}

/** Options for {@link scanVault}. */
export type ScanOptions = {
  maxNotes?: number;
  maxFileBytes?: number;
  excludeDirs?: string[];
  excludeGlobs?: string[];
  /** Only these globs, when given. */
  includeGlobs?: string[];
  /**
   * Human-text fingerprints from the previous survey, keyed by path.
   *
   * With these, a scan can say which notes a person actually edited, which no
   * modification time can: an hourly diary run rewrites a file whether or not
   * anyone touched it.
   */
  previousHashes?: Record<string, number>;
};

/**
 * Walk a vault and parse its notes.
 *
 * Read-only. Skips the configured directories and globs, ignores anything that
 * is not Markdown for note parsing, and caps both the number of notes and the
 * size of any single file so one stray artefact cannot stall a survey.
 */
export async function scanVault(
  root: string,
  options: ScanOptions = {},
): Promise<VaultScan> {
  const maxNotes = options.maxNotes ?? 20000;
  const maxFileBytes = options.maxFileBytes ?? 2_000_000;
  const excludeDirs = new Set(
    options.excludeDirs ?? DEFAULT_EXCLUDE_DIRS,
  );
  const excludeGlobs = options.excludeGlobs ?? DEFAULT_EXCLUDE_GLOBS;
  const includeGlobs = options.includeGlobs ?? [];

  const files: string[] = [];
  const notes: Note[] = [];
  let skipped = 0;
  let truncated = false;
  const now = Date.now();

  const walk = async (dir: string): Promise<void> => {
    if (files.length >= maxNotes * 4) {
      truncated = true;
      return;
    }
    let entries: Deno.DirEntry[];
    try {
      entries = [];
      for await (const entry of Deno.readDir(dir)) entries.push(entry);
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const abs = join(dir, entry.name);
      const rel = relative(root, abs).split("\\").join("/");
      if (entry.isDirectory) {
        if (excludeDirs.has(entry.name)) {
          skipped++;
          continue;
        }
        await walk(abs);
        continue;
      }
      if (!entry.isFile) {
        // A symlinked note or directory is not followed. Count it so a vault
        // kept behind a symlink is visibly empty rather than silently empty.
        skipped++;
        continue;
      }
      // An excluded glob means "not a note", not "not a file": a deed may count
      // template files (`file.glob **/templates/*.md`) while note-scoped checks
      // ignore them, so template bodies cannot inflate a score.
      if (includeGlobs.length && !matchesAnyGlob(rel, includeGlobs)) {
        skipped++;
        continue;
      }
      files.push(rel);
      if (!isNote(rel)) continue;
      if (matchesAnyGlob(rel, excludeGlobs)) {
        skipped++;
        continue;
      }
      if (notes.length >= maxNotes) {
        truncated = true;
        skipped++;
        continue;
      }
      let stat: Deno.FileInfo;
      try {
        stat = await Deno.stat(abs);
      } catch {
        skipped++;
        continue;
      }
      if (stat.size > maxFileBytes) {
        // One huge file is a skip, not a truncated vault: saying "truncated"
        // here would understate a complete scan.
        skipped++;
        continue;
      }
      let text: string;
      try {
        text = await Deno.readTextFile(abs);
      } catch {
        skipped++;
        continue;
      }
      const split = splitFrontmatter(text);
      const normalised = text.replace(/\r\n/g, "\n");
      const note: Note = {
        relPath: rel,
        frontmatter: split.frontmatter,
        body: split.body,
        text: normalised,
        mtimeMs: stat.mtime ? stat.mtime.getTime() : 0,
        size: stat.size,
      };
      note.humanWords = humanWords(note);
      if (options.previousHashes) {
        note.humanChanged = options.previousHashes[rel] !== humanHash(note);
      }
      notes.push(note);
    }
  };

  await walk(root);
  const config = await readVaultConfig(root);
  return {
    root,
    files,
    notes,
    skipped,
    truncated,
    now,
    stats: computeStats(notes, files),
    config,
  };
}

// ---------------------------------------------------------------------------
// Activity ledger
// ---------------------------------------------------------------------------

/**
 * Weight of each kind of vault event, in activity points.
 *
 * These are deliberately round numbers with a stated reason, so a person can
 * argue with them: writing is worth more than linking because it is harder,
 * and a new property key is worth a little because a vocabulary only grows
 * once.
 */
export const ACTIVITY_WEIGHTS = {
  notes: 10,
  wordsPer: 100,
  links: 3,
  tags: 1,
  headings: 1,
  checkboxes: 1,
  properties: 5,
} as const;

/** What changed between two scans. Never negative: deleting earns nothing. */
export type VaultDelta = {
  notes: number;
  words: number;
  links: number;
  tags: number;
  headings: number;
  checkboxes: number;
  properties: number;
};

/** Difference between two stat blocks, floored at zero. */
export function diffStats(
  prev: VaultStats | null,
  next: VaultStats,
): VaultDelta {
  const before = prev ?? {
    notes: 0,
    humanNotes: 0,
    machineOnly: 0,
    words: 0,
    links: 0,
    tags: 0,
    headings: 0,
    checkboxes: 0,
    properties: 0,
    files: 0,
    media: 0,
    unresolvedLinks: 0,
  };
  const gap = (a: number, b: number) => Math.max(0, b - a);
  return {
    notes: gap(before.notes, next.notes),
    words: gap(before.words, next.words),
    links: gap(before.links, next.links),
    tags: gap(before.tags, next.tags),
    headings: gap(before.headings, next.headings),
    checkboxes: gap(before.checkboxes, next.checkboxes),
    properties: gap(before.properties, next.properties),
  };
}

/** Points earned by a delta, with the breakdown that earned them. */
export function activityFromDelta(delta: VaultDelta): {
  points: number;
  breakdown: Array<{ reason: string; count: number; points: number }>;
} {
  const { ACTIVITY_WEIGHTS: w } = { ACTIVITY_WEIGHTS };
  const words = Math.floor(delta.words / w.wordsPer);
  const breakdown = [
    {
      reason: "notes added",
      count: delta.notes,
      points: delta.notes * w.notes,
    },
    {
      reason: `words written (per ${w.wordsPer})`,
      count: delta.words,
      points: words,
    },
    {
      reason: "links added",
      count: delta.links,
      points: delta.links * w.links,
    },
    { reason: "tags added", count: delta.tags, points: delta.tags * w.tags },
    {
      reason: "headings added",
      count: delta.headings,
      points: delta.headings * w.headings,
    },
    {
      reason: "checkboxes added",
      count: delta.checkboxes,
      points: delta.checkboxes * w.checkboxes,
    },
    {
      reason: "new property keys",
      count: delta.properties,
      points: delta.properties * w.properties,
    },
  ].filter((entry) => entry.points > 0);
  return {
    points: breakdown.reduce((sum, entry) => sum + entry.points, 0),
    breakdown,
  };
}

// ---------------------------------------------------------------------------
// Obsidian settings
// ---------------------------------------------------------------------------

/**
 * Read the allowlisted settings files under `<root>/.obsidian`.
 *
 * A missing or unreadable file is normal (a fresh vault has almost none), so
 * this reports what it found rather than failing. `plugins/` is listed by
 * directory name only: a plugin's `data.json` can hold credentials and is never
 * opened.
 */
export async function readVaultConfig(
  root: string,
  configDir = ".obsidian",
): Promise<VaultConfig> {
  const dir = join(root, configDir);
  const values: Record<string, unknown> = {};
  const listing: string[] = [];
  let present = false;
  try {
    const stat = await Deno.stat(dir);
    present = stat.isDirectory;
  } catch {
    return { values, listing, present: false };
  }
  for (const name of CONFIG_ALLOWLIST) {
    try {
      const text = await Deno.readTextFile(join(dir, name));
      values[name] = JSON.parse(text);
      listing.push(name);
    } catch {
      // absent or unparseable: not an error, just not set
    }
  }
  // Snippets, themes and plugin folder names, without opening anything inside.
  for (
    const [sub, pattern] of [
      ["snippets", /^([^/]+)\.css$/],
      ["themes", /^([^/]+)$/],
      ["plugins", /^([^/]+)$/],
    ] as const
  ) {
    try {
      for await (const entry of Deno.readDir(join(dir, sub))) {
        if (pattern.test(entry.name)) listing.push(`${sub}/${entry.name}`);
      }
    } catch {
      // no such folder
    }
  }
  return { values, listing, present };
}

/** Read a dot path out of one allowlisted settings file. */
export function configPath(
  config: VaultConfig,
  file: string,
  path?: string,
): unknown {
  const root = config.values[file];
  if (path === undefined || path === "") return root;
  let cursor: unknown = root;
  for (const part of path.split(".")) {
    if (cursor === null || typeof cursor !== "object") return undefined;
    cursor = (cursor as Record<string, unknown>)[part];
  }
  return cursor;
}

// ---------------------------------------------------------------------------
// Check primitives
// ---------------------------------------------------------------------------

/** Cap on evidence entries per deed, so a payload stays readable. */
const EVIDENCE_CAP = 25;

/** Case-insensitive lookup of a frontmatter key. */
function propertyValue(
  note: Note,
  key: string,
): { present: boolean; value: unknown } {
  if (Object.hasOwn(note.frontmatter, key)) {
    return { present: true, value: note.frontmatter[key] };
  }
  const lower = key.toLowerCase();
  for (const [name, value] of Object.entries(note.frontmatter)) {
    if (name.toLowerCase() === lower) return { present: true, value };
  }
  return { present: false, value: undefined };
}

/** Flatten a frontmatter value to comparable strings. */
function valueStrings(value: unknown): string[] {
  if (value === null || value === undefined) return [];
  if (Array.isArray(value)) return value.map((item) => String(item));
  return [String(value)];
}

/** Key under which a wikilink target is indexed: path without extension. */
function linkKey(target: string): string {
  // NFC first: macOS stores filenames decomposed, and a composed wikilink would
  // otherwise never match its own note.
  return target.trim().normalize("NFC").replace(/\.md$/i, "").toLowerCase();
}

/** Build the set of notes that receive at least one wikilink. */
function incomingLinkTargets(notes: Note[]): Set<string> {
  const targets = new Set<string>();
  for (const note of notes) {
    const own = linkKey(note.relPath);
    const ownBase = linkKey(basename(note.relPath));
    for (const link of noteLinks(note)) {
      const key = linkKey(link);
      const bare = linkKey(basename(link));
      // A note linking to itself is not a link between notes.
      if (key === own || bare === ownBase) continue;
      targets.add(key);
      // A bare filename link resolves to any note with that basename.
      targets.add(bare);
    }
  }
  return targets;
}

/**
 * Every wikilink on a note: the body **and** the frontmatter values.
 *
 * Obsidian resolves `related: "[[Shed]]"` exactly like an inline link, so
 * ignoring frontmatter would report a linked note as an orphan.
 */
export function noteLinks(note: Note): string[] {
  const links = extractWikilinks(note.body);
  for (const value of Object.values(note.frontmatter)) {
    for (const text of valueStrings(value)) {
      links.push(...extractWikilinks(text));
    }
  }
  return links;
}

/** Notes with no wikilink pointing at them. */
export function findOrphans(scan: VaultScan): string[] {
  const targeted = incomingLinkTargets(scan.notes);
  return scan.notes
    .filter((note) => {
      const withoutExt = linkKey(note.relPath);
      return !targeted.has(withoutExt) &&
        !targeted.has(linkKey(basename(note.relPath)));
    })
    .map((note) => note.relPath);
}

/** Take the first `cap` entries. */
function cap(list: string[], cap = EVIDENCE_CAP): string[] {
  return list.slice(0, cap);
}

/**
 * The check primitives a deed may name.
 *
 * Each returns a raw count and the evidence behind it. Nothing here writes,
 * spawns a process, or reaches the network.
 */
export const CHECKS: Record<CheckId, CheckFn> = {
  "note.count": (scan) => ({
    count: scan.notes.length,
    evidence: cap(scan.notes.map((note) => note.relPath)),
  }),

  "frontmatter.key": (scan, deed) => {
    const key = deed.key;
    if (!key) throw new Error(`deed ${deed.id}: frontmatter.key needs "key"`);
    const want = deed.value?.toLowerCase();
    const hits: string[] = [];
    for (const note of scan.notes) {
      const found = propertyValue(note, key);
      if (!found.present) continue;
      const values = valueStrings(found.value).map((v) => v.trim());
      if (want === undefined) {
        // `type:` with nothing after it is not a typed note; Obsidian writes
        // the key the moment you add the property.
        if (values.some((value) => value !== "")) hits.push(note.relPath);
        continue;
      }
      if (values.map((value) => value.toLowerCase()).includes(want)) {
        hits.push(note.relPath);
      }
    }
    return { count: hits.length, evidence: cap(hits) };
  },

  "tag.nested": (scan) => {
    const hits = scan.notes
      .filter((note) => noteTags(note).some((tag) => tag.includes("/")))
      .map((note) => note.relPath);
    return { count: hits.length, evidence: cap(hits) };
  },

  "tag.distinct": (scan) => {
    const tags = new Set<string>();
    for (const note of scan.notes) {
      for (const tag of noteTags(note)) tags.add(tag.toLowerCase());
    }
    const sorted = [...tags].sort();
    return { count: sorted.length, evidence: cap(sorted) };
  },

  "body.regex": (scan, deed) => {
    if (!deed.pattern) {
      throw new Error(`deed ${deed.id}: body.regex needs "pattern"`);
    }
    let re: RegExp;
    try {
      re = new RegExp(deed.pattern, "m");
    } catch (error) {
      throw new Error(
        `deed ${deed.id}: invalid pattern ${deed.pattern} (${
          error instanceof Error ? error.message : error
        })`,
      );
    }
    const hits = scan.notes
      .filter((note) => re.test(note.body))
      .map((note) => note.relPath);
    return { count: hits.length, evidence: cap(hits) };
  },

  "link.embed": (scan) => {
    const hits = scan.notes
      .filter((note) => hasEmbed(note.text))
      .map((note) => note.relPath);
    return { count: hits.length, evidence: cap(hits) };
  },

  "link.blockref": (scan) => {
    const hits = scan.notes
      .filter((note) =>
        extractBlockIds(note.body).length > 0 ||
        extractBlockRefs(note.text).length > 0
      )
      .map((note) => note.relPath);
    return { count: hits.length, evidence: cap(hits) };
  },

  "link.orphan": (scan) => {
    const orphans = findOrphans(scan);
    return { count: orphans.length, evidence: cap(orphans) };
  },

  "file.glob": (scan, deed) => {
    if (!deed.pattern) {
      throw new Error(`deed ${deed.id}: file.glob needs "pattern"`);
    }
    const hits = scan.files.filter((file) =>
      globToRegExp(deed.pattern!).test(file)
    );
    return { count: hits.length, evidence: cap(hits) };
  },

  "link.count": (scan) => {
    // The same definition of a link that `link.unresolved` and orphan detection
    // use, so the three numbers cannot disagree.
    const links = scan.notes.flatMap((note) => noteLinks(note));
    return {
      count: links.length,
      evidence: [`${links.length} links across ${scan.notes.length} notes`],
      total: 1,
    };
  },

  "link.unresolved": (scan) => {
    // A link to a note that does not exist is a promise the vault has not kept.
    // It has to be measured against the notes that exist, not against the set of
    // link targets, or every link would look resolved by being a target.
    const existing = new Set<string>();
    for (const note of scan.notes) {
      existing.add(linkKey(note.relPath));
      existing.add(linkKey(basename(note.relPath)));
    }
    const unresolved: string[] = [];
    for (const note of scan.notes) {
      for (const link of noteLinks(note)) {
        if (
          !existing.has(linkKey(link)) && !existing.has(linkKey(basename(link)))
        ) {
          unresolved.push(`${note.relPath} → [[${link}]]`);
        }
      }
    }
    return { count: unresolved.length, evidence: cap(unresolved) };
  },

  "note.outlinks": (scan, deed) => {
    const min = deed.min ?? 1;
    const hits = scan.notes
      .filter((note) => extractWikilinks(note.text).length >= min)
      .map((note) => note.relPath);
    return { count: hits.length, evidence: cap(hits) };
  },

  "body.checkbox": (scan) => {
    const hits = scan.notes
      .filter((note) => /^\s*[-*] \[[ xX]\]/m.test(note.body))
      .map((note) => note.relPath);
    return { count: hits.length, evidence: cap(hits) };
  },

  "body.heading": (scan, deed) => {
    const min = deed.min ?? 1;
    const hits = scan.notes
      .filter((note) => countHeadings(note.body) >= min)
      .map((note) => note.relPath);
    return { count: hits.length, evidence: cap(hits) };
  },

  "body.footnote": (scan) => {
    const hits = scan.notes
      .filter((note) => hasFootnote(note.body))
      .map((note) => note.relPath);
    return { count: hits.length, evidence: cap(hits) };
  },

  "body.table": (scan) => {
    const hits = scan.notes
      .filter((note) => hasTable(note.body))
      .map((note) => note.relPath);
    return { count: hits.length, evidence: cap(hits) };
  },

  "body.math": (scan) => {
    const hits = scan.notes
      .filter((note) => hasMath(note.body))
      .map((note) => note.relPath);
    return { count: hits.length, evidence: cap(hits) };
  },

  "body.code": (scan) => {
    const hits = scan.notes
      .filter((note) => hasLanguageCodeBlock(note.body))
      .map((note) => note.relPath);
    return { count: hits.length, evidence: cap(hits) };
  },

  "body.wordcount": (scan, deed) => {
    const min = deed.min ?? 300;
    const hits = scan.notes
      .filter((note) => countWords(note.body) >= min)
      .map((note) => note.relPath);
    return { count: hits.length, evidence: cap(hits) };
  },

  "file.extension": (scan, deed) => {
    const wanted = (deed.extensions ?? "")
      .split(",")
      .map((ext) => ext.trim().toLowerCase())
      .filter(Boolean)
      .map((ext) => (ext.startsWith(".") ? ext : `.${ext}`));
    if (wanted.length === 0) {
      throw new Error(`deed ${deed.id}: file.extension needs "extensions"`);
    }
    const hits = scan.files.filter((file) =>
      wanted.includes(extensionOf(file))
    );
    return { count: hits.length, evidence: cap(hits) };
  },

  "frontmatter.keys": (scan) => {
    const keys = new Set<string>();
    for (const note of scan.notes) {
      for (const key of Object.keys(note.frontmatter)) {
        keys.add(key.toLowerCase());
      }
    }
    return { count: keys.size, evidence: cap([...keys].sort()) };
  },

  "note.written": (scan) => {
    // Notes whose human text changed since the previous survey. This is the only
    // honest answer to "did you write": modification times belong to whatever
    // last saved the file, and an hourly diary job saves it for you.
    const hits = scan.notes
      .filter((note) =>
        note.humanChanged === true && (note.humanWords ?? 0) > 0
      )
      .map((note) => note.relPath);
    return { count: hits.length, evidence: cap(hits) };
  },

  "note.machineOnly": (scan) => {
    const hits = scan.notes
      .filter((note) =>
        (note.body?.length ?? 0) > 0 && (note.humanWords ?? 0) === 0
      )
      .map((note) => note.relPath);
    return { count: hits.length, evidence: cap(hits), total: hits.length };
  },

  "config.value": (scan, deed) => {
    if (!deed.file) {
      throw new Error(`deed ${deed.id}: config.value needs "file"`);
    }
    const value = configPath(scan.config, deed.file, deed.path);
    if (value === undefined) return { count: 0, evidence: [] };
    const want = deed.value;
    const matches = want === undefined
      ? true
      : String(Array.isArray(value) ? value.join(",") : value) === String(want);
    return {
      count: matches ? 1 : 0,
      evidence: matches
        ? [`${deed.file}${deed.path ? `.${deed.path}` : ""}`]
        : [],
    };
  },

  "config.file": (scan, deed) => {
    if (!deed.path) {
      throw new Error(`deed ${deed.id}: config.file needs "path"`);
    }
    const pattern = globToRegExp(deed.path);
    const hits = scan.config.listing.filter((entry) => pattern.test(entry));
    return { count: hits.length, evidence: cap(hits) };
  },

  "core.enabled": (scan, deed) => {
    if (!deed.key) throw new Error(`deed ${deed.id}: core.enabled needs "key"`);
    const plugins = configPath(scan.config, "core-plugins.json");
    const on = Array.isArray(plugins)
      // Older Obsidian wrote a list; newer writes an object of booleans.
      ? plugins.includes(deed.key)
      : Boolean(
        plugins && typeof plugins === "object" &&
          (plugins as Record<string, unknown>)[deed.key],
      );
    return { count: on ? 1 : 0, evidence: on ? [deed.key] : [] };
  },

  "plugin.enabled": (scan, deed) => {
    if (!deed.key) {
      throw new Error(`deed ${deed.id}: plugin.enabled needs "key"`);
    }
    const plugins = configPath(scan.config, "community-plugins.json");
    const list = Array.isArray(plugins) ? plugins.map(String) : [];
    const on = list.includes(deed.key);
    return { count: on ? 1 : 0, evidence: on ? [deed.key] : [] };
  },

  "plugin.count": (scan) => {
    const plugins = configPath(scan.config, "community-plugins.json");
    const list = Array.isArray(plugins) ? plugins.map(String) : [];
    return { count: list.length, evidence: cap(list.sort()) };
  },

  "note.touchedSince": (scan, deed) => {
    const days = deed.days ?? 7;
    const cutoff = scan.now - days * 86_400_000;
    const hits = scan.notes
      .filter((note) => note.mtimeMs >= cutoff)
      .map((note) => note.relPath);
    return { count: hits.length, evidence: cap(hits) };
  },
};

/** Compare a count against a deed's threshold. */
export function satisfies(deed: Deed, count: number): boolean {
  const threshold = deed.threshold ?? 1;
  switch (deed.comparator ?? ">=") {
    case ">":
      return count > threshold;
    case "<=":
      return count <= threshold;
    case "<":
      return count < threshold;
    case "==":
      return count === threshold;
    case ">=":
    default:
      return count >= threshold;
  }
}

/** Fraction of a deed that is complete, 0–1. */
export function progress(deed: Deed, count: number): number {
  const threshold = deed.threshold ?? 1;
  if (threshold <= 0) return 1;
  if ((deed.comparator ?? ">=") === "<=" || deed.comparator === "<") {
    if (count <= threshold) return 1;
    return threshold / count;
  }
  return Math.min(1, count / threshold);
}
