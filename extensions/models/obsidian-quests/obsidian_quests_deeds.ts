/**
 * Obsidian quests — the deed catalogue.
 *
 * The catalogue is the product: it decides what "using your vault well" means.
 * It lives in TypeScript so it ships with the extension and is covered by tests,
 * and it can be replaced at run time with `--input deedsPath=<file.yaml>` so a
 * person can argue with it without forking.
 *
 * Every deed names one of the primitives in `obsidian_quests_shared.ts`. No deed
 * carries code. Every deed and every path also carries a line of `knowledge` —
 * a fact about how Obsidian actually behaves — and a `docs` link, because a
 * quest that only scores you is a closed loop.
 *
 * @module
 */

import type {
  CheckId,
  Comparator,
  Deed,
  QuestPath,
} from "./obsidian_quests_shared.ts";
import {
  CHECK_IDS,
  COMPARATORS,
  parseSimpleYaml,
} from "./obsidian_quests_shared.ts";

/** The paths (tiers), roughly cheapest and most broadly useful first. */
export const PATHS: QuestPath[] = [
  {
    tier: 1,
    title: "Properties",
    description:
      "Notes carry typed fields instead of hiding their meaning in prose.",
    knowledge:
      "A property is just a YAML key, but Obsidian treats some keys specially: `tags`, `aliases` and `cssclasses` change behaviour, while every other key is yours. That is why the same note can be a database row in Bases and a page in reading view.",
    docs: "https://obsidian.md/help/plugins/properties",
  },
  {
    tier: 2,
    title: "Structure",
    description: "Stop rewriting the same shape by hand.",
    knowledge:
      "A template is only a note inserted into another note — Obsidian does not care where it lives, so `templates/` is a convention, not a rule. The plugin's `templates`/`daily-notes` settings are what decide which folder it searches.",
    docs: "https://obsidian.md/help/plugins/templates",
  },
  {
    tier: 3,
    title: "References",
    description: "Point at the paragraph you mean, not the page.",
    knowledge:
      "A block id is a `^name` at the end of a paragraph; Obsidian only keeps the id in the file, so a block reference is stable across edits above it, and breaks silently if someone deletes the id.",
    docs: "https://obsidian.md/help/links",
  },
  {
    tier: 4,
    title: "Hygiene",
    description: "A vault you can find things in.",
    knowledge:
      "An orphan is a note with no incoming link. Obsidian's graph can filter to orphans, but the count it shows is computed live from the index — nothing about it is stored in your notes.",
    docs: "https://obsidian.md/help/plugins/graph",
  },
  {
    tier: 5,
    title: "Rhythm",
    description: "The habits that keep a vault alive.",
    knowledge:
      "Daily notes are ordinary files with a date pattern; the `daily-notes` settings decide the folder, the date format and the template. Nothing magic ties a note to a day except its name.",
    docs: "https://obsidian.md/help/plugins/daily-notes",
  },
  {
    tier: 6,
    title: "Linking",
    description: "Notes are the nodes; the links are the value.",
    knowledge:
      "A wikilink resolves by exact path, then by filename anywhere in the vault. Two notes with the same name are ambiguous, and Obsidian will create a new note rather than guess wrong — which is how accidental duplicates start.",
    docs: "https://obsidian.md/help/link-notes",
  },
  {
    tier: 7,
    title: "Writing craft",
    description: "Markdown that reads well in both edit and reading view.",
    knowledge:
      "Obsidian renders maths with MathJax, tables with pipes, and footnotes with `[^1]`. All three are plain Markdown that survives export, which is why they are worth learning over plugin features.",
    docs: "https://obsidian.md/help/advanced-syntax",
  },
  {
    tier: 8,
    title: "Metadata depth",
    description: "A property vocabulary you can query.",
    knowledge:
      "Property *types* live in `.obsidian/types.json`, not in the note, so the same `rating: 4` can be a number in one vault and text in another. Keeping the vocabulary small is what makes a Base readable.",
    docs: "https://obsidian.md/help/properties",
  },
  {
    tier: 9,
    title: "Tags & taxonomy",
    description: "Tags are a second index, alongside links.",
    knowledge:
      "Nested tags are still one tag with a slash in it; `#food/recipe` is found by `tag:#food` because search treats the prefix as a path. Moving a tag renames it everywhere, which links cannot do.",
    docs: "https://obsidian.md/help/tags",
  },
  {
    tier: 10,
    title: "Media & attachments",
    description: "Pictures, PDFs and audio live in the vault too.",
    knowledge:
      "Embeds do not copy a file: `![[photo.png]]` points at the attachment in the vault, so moving or renaming it moves every embed. Obsidian rewrites the links when you drag in the file explorer.",
    docs: "https://obsidian.md/help/attachments",
  },
  {
    tier: 11,
    title: "Tasks",
    description: "Checkboxes that mean something.",
    knowledge:
      "`- [ ]` is Markdown, not a datatype: every task is a line in a note. Querying them needs Dataview, Tasks or a Base over note text, which is why the shape of the line matters more than the checkbox.",
    docs: "https://obsidian.md/help/plugins/outline",
  },
  {
    tier: 12,
    title: "Bases & tables",
    description: "Turn properties into a view you can scan.",
    knowledge:
      "A Base is a file, not a setting: `.base` holds the filters and views as YAML, so a board can be committed, diffed and reviewed like any other note.",
    docs: "https://obsidian.md/help/bases",
  },
  {
    tier: 13,
    title: "Canvas & visual",
    description: "Some structure is easier to see than to write.",
    knowledge:
      "A `.canvas` file is JSON holding nodes and edges, and every node can be a note, a card or a web page. The file lives in the vault, so it syncs and diffs like anything else.",
    docs: "https://obsidian.md/help/plugins/canvas",
  },
  {
    tier: 14,
    title: "Capture",
    description: "Get it out of your head and into the vault.",
    knowledge:
      "The Web Clipper and Quick Capture write ordinary notes with a `source` property, which is why clipped material is queryable later instead of becoming a folder you never open.",
    docs: "https://obsidian.md/help/quick-capture",
  },
  {
    tier: 15,
    title: "Findability",
    description: "Notes you can find again in six months.",
    knowledge:
      "Search is a query language: `path:`, `tag:`, `file:`, `line:`, and regex in `/slashes/`. Everything you do to a note's title, aliases and headings is really an investment in being able to find it later.",
    docs: "https://obsidian.md/help/plugins/search",
  },
];

/**
 * The default catalogue.
 *
 * Thresholds are deliberately low. A quest line you finish teaches more than a
 * quest line you abandon, and the last few deeds of a path are the ones that
 * become habit. Raise them with a `deedsPath` override if they feel cheap.
 */
export const DEEDS: Deed[] = [
  // --- Path 1: Properties ------------------------------
  {
    id: "properties-type",
    tier: 1,
    xp: 120,
    title: "Give ten notes a type",
    teaches: ["frontmatter", "properties panel", "typed notes"],
    knowledge:
      "`type` is not a reserved word in Obsidian — it works because every tool that reads the vault can agree on it. Pick five or six values and stop.",
    docs: "https://obsidian.md/help/properties",
    hint:
      'Cmd-P → "Add file property", then add `type`. Ten notes is enough to see the pattern.',
    check: "frontmatter.key",
    key: "type",
    threshold: 10,
  },
  {
    id: "properties-aliases",
    tier: 1,
    xp: 100,
    title: "Add aliases to five notes",
    teaches: ["aliases", "quick switcher", "link suggestions"],
    knowledge:
      "An alias is searched by the quick switcher and offered in `[[` autocomplete, so you can keep a tidy filename and still find the note by the name you actually remember.",
    docs: "https://obsidian.md/help/aliases",
    hint:
      "Add an `aliases` property with the other names you would search for.",
    check: "frontmatter.key",
    key: "aliases",
    threshold: 5,
  },
  {
    id: "properties-tags-property",
    tier: 1,
    xp: 100,
    title: "Use the tags property on ten notes",
    teaches: ["tags property", "frontmatter over inline tags"],
    knowledge:
      "The `tags` property and inline `#tags` end up in the same tag pane, but only the property survives a rename by link-aware tooling. Frontmatter is the safer home.",
    docs: "https://obsidian.md/help/tags",
    hint:
      "Move inline tags into each note's `tags` property. An empty `tags: []` does not count.",
    check: "frontmatter.key",
    key: "tags",
    threshold: 10,
  },
  {
    id: "properties-vocabulary",
    tier: 1,
    xp: 120,
    title: "Use twelve different properties",
    teaches: ["property vocabulary", "metadata design"],
    knowledge:
      "Every distinct key is a column you have to understand later. Twelve is enough to be useful and few enough to remember.",
    docs: "https://obsidian.md/help/plugins/properties",
    hint:
      "Add properties as you need them: `status`, `source`, `author`, `rating`, `due`.",
    check: "frontmatter.keys",
    threshold: 12,
  },
  {
    id: "properties-vocabulary-tight",
    tier: 1,
    xp: 150,
    title: "Keep your property vocabulary under forty keys",
    teaches: ["schema discipline", "metadata hygiene"],
    knowledge:
      "A vault with 200 keys is a vault with no schema. Pruning synonyms (`tag` vs `tags`, `date` vs `created`) is the cheapest metadata work there is.",
    docs: "https://obsidian.md/help/properties",
    hint:
      "Look for near-duplicate keys and rename one into the other across your notes.",
    check: "frontmatter.keys",
    comparator: "<=",
    threshold: 40,
  },

  // --- Path 2: Structure -------------------------------
  {
    id: "structure-template",
    tier: 2,
    xp: 150,
    title: "Make one template",
    teaches: ["templates", "repeated note shape"],
    knowledge:
      "The core Templates plugin only does `{{date}}`, `{{time}}` and `{{title}}`. Anything cleverer needs Templater, because a template is inserted as text, not executed.",
    docs: "https://obsidian.md/help/plugins/templates",
    hint:
      "Put a note in `templates/` with the frontmatter and headings you always write, then insert it.",
    check: "file.glob",
    pattern: "**/templates/*.md",
    threshold: 1,
  },
  {
    id: "structure-query",
    tier: 2,
    xp: 200,
    title: "Write one query that answers a real question",
    teaches: ["Bases", "Dataview", "querying properties"],
    knowledge:
      "A Base is a view over properties: nothing is copied, so the table cannot go stale. Dataview does the same in a code block, with more power and more ways to be slow.",
    docs: "https://obsidian.md/help/bases",
    hint:
      "A Base or a Dataview block that lists notes by a property you care about.",
    check: "body.regex",
    pattern: "```(base|dataview)",
    threshold: 1,
  },
  {
    id: "structure-embed",
    tier: 2,
    xp: 150,
    title: "Embed a note in five places",
    teaches: ["embeds", "transclusion"],
    knowledge:
      "`![[note]]` renders the note inside another one; `![[note#heading]]` renders just that section. The content is not copied, so fixing the source fixes every embed.",
    docs: "https://obsidian.md/help/embeds",
    hint: "Write it once and reference it from five other notes.",
    check: "link.embed",
    threshold: 5,
  },
  {
    id: "structure-hub",
    tier: 2,
    xp: 150,
    title: "Make one hub note",
    teaches: ["outgoing links", "maps of content"],
    knowledge:
      "A hub note is the cheapest navigation you can build: one note that links everything in an area. It is also the note that makes graph view readable.",
    docs: "https://obsidian.md/help/links",
    hint:
      "Create a note that links five related notes, and link back to it from them.",
    check: "note.outlinks",
    min: 5,
    threshold: 1,
  },
  {
    id: "structure-long-note",
    tier: 2,
    xp: 150,
    title: "Write three notes of 500 words or more",
    teaches: ["long-form writing", "word count"],
    knowledge:
      "Word count is per note, not per vault. A vault of 400 stubs reads differently from one with ten essays, and only you can decide which you wanted.",
    docs: "https://obsidian.md/help/plugins/word-count",
    hint: "Pick three notes that deserve depth and finish them.",
    check: "body.wordcount",
    min: 500,
    threshold: 3,
  },

  // --- Path 3: References ------------------------------
  {
    id: "refs-block-ref",
    tier: 3,
    xp: 200,
    title: "Link to a block, not a page",
    teaches: ["block ids", "block references"],
    knowledge:
      "A block id only has to be unique within its note, so `^summary` in ten notes is fine — the link carries the file.",
    docs: "https://obsidian.md/help/links",
    hint:
      "Add `^summary` to the end of a paragraph, then link it with `[[note#^summary]]`.",
    check: "link.blockref",
    threshold: 3,
  },
  {
    id: "refs-callout",
    tier: 3,
    xp: 150,
    title: "Turn five asides into callouts",
    teaches: ["callouts", "foldable sections"],
    knowledge:
      "Callouts are a Markdown blockquote with a type: `> [!warning]`. Adding a `-` after the type makes it fold, which is how an aside stops interrupting the note.",
    docs: "https://obsidian.md/help/callouts",
    hint: 'Convert paragraphs that start with "Note:" into `> [!note]` blocks.',
    check: "body.regex",
    pattern: "^> \\[!",
    threshold: 5,
  },
  {
    id: "refs-footnote",
    tier: 3,
    xp: 150,
    title: "Use a footnote",
    teaches: ["footnotes", "reading view"],
    knowledge:
      "Footnotes keep the aside out of the sentence. They render at the bottom in reading view and export cleanly to PDF, unlike parentheticals.",
    docs: "https://obsidian.md/help/plugins/footnotes",
    hint:
      "Add `[^1]` where the aside belongs and `[^1]: the detail` at the bottom.",
    check: "body.footnote",
    threshold: 1,
  },
  {
    id: "refs-heading-link",
    tier: 3,
    xp: 150,
    title: "Link to a heading, not a whole note",
    teaches: ["heading links", "deep links"],
    knowledge:
      "`[[note#Heading]]` scrolls to that heading on open. If the heading is renamed the link breaks, which is why block ids are the sturdier choice for prose.",
    docs: "https://obsidian.md/help/links",
    hint: "Link to a specific section with `[[note#Heading]]`.",
    check: "body.regex",
    pattern: "\\[\\[[^\\]]*#",
    threshold: 1,
  },
  {
    id: "refs-canvas",
    tier: 3,
    xp: 200,
    title: "Make a canvas of related notes",
    teaches: ["canvas", "spatial thinking"],
    knowledge:
      "Nodes on a canvas can be notes, cards or web pages, and an edge is just a line you drew — nothing enforces it. That freedom is why a canvas can show structure your notes do not have.",
    docs: "https://obsidian.md/help/plugins/canvas",
    hint:
      "Create a `.canvas`, drag related notes in, and draw the edges you keep re-explaining.",
    check: "file.glob",
    pattern: "**/*.canvas",
    threshold: 1,
  },

  // --- Path 4: Hygiene ---------------------------------
  {
    id: "hygiene-orphans",
    tier: 4,
    xp: 200,
    title: "Get orphans under one in ten notes",
    teaches: ["orphans", "backlinks"],
    knowledge:
      "A percentage, not a count: twenty orphans in a 5,000-note vault is nothing, and twenty in fifty is a mess.",
    docs: "https://obsidian.md/help/plugins/backlinks",
    hint:
      "Link each orphan from a note that should have mentioned it, or delete it.",
    check: "link.orphan",
    comparator: "<=",
    percent: true,
    threshold: 10,
  },
  {
    id: "hygiene-unresolved",
    tier: 4,
    xp: 200,
    title: "Fix broken links until five remain",
    teaches: ["unresolved links", "link integrity"],
    knowledge:
      "An unresolved link is a note you meant to write. Obsidian shows them in a distinct colour in edit view and lists them in the outgoing-links pane.",
    docs: "https://obsidian.md/help/plugins/outgoing-links",
    hint:
      "Open the outgoing links pane and either write the note or fix the name.",
    check: "link.unresolved",
    comparator: "<=",
    threshold: 5,
  },
  {
    id: "hygiene-vocabulary",
    tier: 4,
    xp: 150,
    title: "Keep property keys under sixty",
    teaches: ["schema discipline"],
    knowledge:
      "Fewer keys means more notes share them, which is what makes a Base or a Dataview query worth writing.",
    docs: "https://obsidian.md/help/properties",
    hint: "Merge near-duplicate property names.",
    check: "frontmatter.keys",
    comparator: "<=",
    threshold: 60,
  },
  {
    id: "hygiene-recent",
    tier: 4,
    xp: 150,
    title: "Touch ten notes this week",
    teaches: ["editing habit", "maintenance"],
    knowledge:
      "A vault decays by neglect, not by size. Ten edits a week keeps the index, the backlinks and your memory of it warm.",
    docs: "https://obsidian.md/help/plugins/file-recovery",
    hint: "Open, fix a typo, add a link — anything that saves the file counts.",
    check: "note.touchedSince",
    days: 7,
    threshold: 10,
  },

  // --- Path 5: Rhythm ----------------------------------
  {
    id: "rhythm-daily-note",
    tier: 5,
    xp: 250,
    title: "Keep a dated note for a week",
    teaches: ["daily notes", "periodic notes"],
    knowledge:
      "The date format is a filename pattern, so `2026-12-31` sorts correctly and is searchable. A daily note is only special because you keep opening it.",
    docs: "https://obsidian.md/help/plugins/daily-notes",
    hint:
      "Seven notes named `YYYY-MM-DD`, wherever you will actually write in them.",
    check: "file.glob",
    pattern: "**/[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9].md",
    threshold: 7,
  },
  {
    id: "rhythm-monthly",
    tier: 5,
    xp: 150,
    title: "Keep a monthly note",
    teaches: ["monthly notes", "periodic notes"],
    knowledge:
      "Monthly notes are where a daily practice becomes a review: twelve of them is a year you can read back.",
    docs: "https://obsidian.md/help/plugins/daily-notes",
    hint:
      "A note named `YYYY-MM`, with the periodic-notes format set to match.",
    check: "file.glob",
    pattern: "**/[0-9][0-9][0-9][0-9]-[0-9][0-9].md",
    threshold: 1,
  },
  {
    id: "rhythm-long-form",
    tier: 5,
    xp: 200,
    title: "Write one note of 800 words",
    teaches: ["long-form", "word count"],
    knowledge:
      "Long notes are where thinking happens; short notes are where it is stored. A vault needs both, and most have only the second.",
    docs: "https://obsidian.md/help/plugins/word-count",
    hint: "Pick a topic you keep circling and write it out properly.",
    check: "body.wordcount",
    min: 800,
    threshold: 1,
  },
  {
    id: "rhythm-this-week",
    tier: 5,
    xp: 150,
    title: "Edit five notes in three days",
    teaches: ["short-cycle editing"],
    knowledge:
      "Short cycles beat long ones: editing a note three days after writing it is when you still remember why it mattered.",
    docs: "https://obsidian.md/help/plugins/file-recovery",
    hint: "Revisit notes you wrote this week and tighten them.",
    check: "note.touchedSince",
    days: 3,
    threshold: 5,
  },

  // --- Path 6: Linking ---------------------------------
  {
    id: "link-total",
    tier: 6,
    xp: 150,
    title: "Reach 150 wikilinks",
    teaches: ["linking", "graph density"],
    knowledge:
      "Links are the only structure Obsidian understands natively. A hundred and fifty is roughly the point where graph view stops looking like confetti.",
    docs: "https://obsidian.md/help/links",
    hint: "Link as you write; do not plan the graph.",
    check: "link.count",
    threshold: 150,
  },
  {
    id: "link-outlinks",
    tier: 6,
    xp: 150,
    title: "Give ten notes three outgoing links",
    teaches: ["outgoing links", "note depth"],
    knowledge:
      "Outgoing links are a promise to a future reader. Three per note is enough to escape any page without a search.",
    docs: "https://obsidian.md/help/plugins/outgoing-links",
    hint: "When you finish a note, add three links to what it depends on.",
    check: "note.outlinks",
    min: 3,
    threshold: 10,
  },
  {
    id: "link-hubs",
    tier: 6,
    xp: 200,
    title: "Build three hub notes",
    teaches: ["maps of content", "navigation"],
    knowledge:
      "Hub notes are how you avoid a folder hierarchy: everything is linked from somewhere, so nothing is only reachable by path.",
    docs: "https://obsidian.md/help/link-notes",
    hint: "Three notes that each link eight or more others.",
    check: "note.outlinks",
    min: 8,
    threshold: 3,
  },
  {
    id: "link-web-sources",
    tier: 6,
    xp: 150,
    title: "Link twenty notes to the web",
    teaches: ["external links", "sources"],
    knowledge:
      "External links are the one kind of source that survives you forgetting. Obsidian does not fetch them, which is also why they never go stale in your vault.",
    docs: "https://obsidian.md/help/obsidian-flavored-markdown",
    hint: "Twenty notes containing a URL, in the body or a `source` property.",
    check: "body.regex",
    pattern: "https?://",
    threshold: 20,
  },
  {
    id: "link-embeds-anywhere",
    tier: 6,
    xp: 150,
    title: "Embed something in ten notes",
    teaches: ["embeds", "transclusion"],
    knowledge:
      "Embeds work for notes, images, PDFs and audio alike. The same syntax with a `!` in front is the whole feature.",
    docs: "https://obsidian.md/help/embeds",
    hint: "Ten notes that embed something.",
    check: "link.embed",
    threshold: 10,
  },

  // --- Path 7: Writing craft ---------------------------
  {
    id: "write-headings",
    tier: 7,
    xp: 150,
    title: "Structure twenty notes with headings",
    teaches: ["headings", "folding", "outline"],
    knowledge:
      "Headings are what the outline pane and folding work from. A note with three headings can be collapsed and skimmed; a wall of prose cannot.",
    docs: "https://obsidian.md/help/plugins/outline",
    hint: "Twenty notes with at least three headings each.",
    check: "body.heading",
    min: 3,
    threshold: 20,
  },
  {
    id: "write-table",
    tier: 7,
    xp: 150,
    title: "Put a real table in a note",
    teaches: ["tables", "advanced syntax"],
    knowledge:
      "A Markdown table needs a delimiter row (`| --- |`). Without it Obsidian renders pipes as text, which is the single most common table mistake.",
    docs: "https://obsidian.md/help/advanced-syntax",
    hint: "One note with a header row and a delimiter row.",
    check: "body.table",
    threshold: 1,
  },
  {
    id: "write-math",
    tier: 7,
    xp: 150,
    title: "Write real maths",
    teaches: ["math", "latex"],
    knowledge:
      "Obsidian renders LaTeX in Live Preview as well as reading view, so `$x^2$` is maths as you type it. Block maths with `$$` is centred by your theme, not by Obsidian.",
    docs: "https://obsidian.md/help/advanced-syntax",
    hint: "One note with inline `$x$` or block `$$ ... $$` maths.",
    check: "body.math",
    threshold: 1,
  },
  {
    id: "write-code",
    tier: 7,
    xp: 150,
    title: "Use a language on a code fence",
    teaches: ["code blocks", "syntax highlighting"],
    knowledge:
      "A fence with a language (```ts) gets highlighting in both views and is what makes a snippet copyable rather than decorative.",
    docs: "https://obsidian.md/help/obsidian-flavored-markdown",
    hint: "One note with a fenced block that names a language.",
    check: "body.code",
    threshold: 1,
  },

  // --- Path 8: Metadata depth --------------------------
  {
    id: "meta-fifteen-keys",
    tier: 8,
    xp: 200,
    title: "Use fifteen different properties",
    teaches: ["metadata depth"],
    knowledge:
      "Fifteen keys is the point where a few good Bases become possible: one table per area, all sharing a vocabulary.",
    docs: "https://obsidian.md/help/properties",
    hint: "Add properties as the need appears, and reuse the ones you have.",
    check: "frontmatter.keys",
    threshold: 15,
  },
  {
    id: "meta-source-property",
    tier: 8,
    xp: 150,
    title: "Record where things came from",
    teaches: ["provenance", "source property"],
    knowledge:
      "A `source` property is the cheapest provenance there is, and it is what makes a note findable by where it came from rather than what it says.",
    docs: "https://obsidian.md/help/web-clipper",
    hint: "Ten notes with a `source` property.",
    check: "frontmatter.key",
    key: "source",
    threshold: 10,
  },
  {
    id: "meta-status-property",
    tier: 8,
    xp: 150,
    title: "Give notes a status",
    teaches: ["status", "workflow"],
    knowledge:
      "A `status` property turns a pile of notes into a queue. It is the property Bases and Dataview boards are usually built on.",
    docs: "https://obsidian.md/help/bases",
    hint: "Ten notes with a `status` property.",
    check: "frontmatter.key",
    key: "status",
    threshold: 10,
  },
  {
    id: "meta-created",
    tier: 8,
    xp: 150,
    title: "Date ten notes",
    teaches: ["dates", "property types"],
    knowledge:
      "A date must be written `YYYY-MM-DD` to be typed as a date; anything else is text, sorts alphabetically, and is the quiet reason a date column looks wrong.",
    docs: "https://obsidian.md/help/properties",
    hint:
      "Ten notes with a `created` property. The date format is what makes it sortable.",
    check: "frontmatter.key",
    key: "created",
    threshold: 10,
  },

  // --- Path 9: Tags & taxonomy -------------------------
  {
    id: "tags-nested",
    tier: 9,
    xp: 150,
    title: "Nest five tags under a parent",
    teaches: ["nested tags", "tag hierarchy"],
    knowledge:
      "Nesting is a naming convention: `#food/recipe` is one tag whose name contains a slash, and searching `tag:#food` matches by prefix.",
    docs: "https://obsidian.md/help/tags",
    hint: "Rename a flat tag like `#recipe` to `#food/recipe`.",
    check: "tag.nested",
    threshold: 5,
  },
  {
    id: "tags-variety",
    tier: 9,
    xp: 150,
    title: "Keep at least twenty tags in play",
    teaches: ["tag vocabulary"],
    knowledge:
      "A tag you use once is a keyword, not a taxonomy. Twenty in regular rotation is enough to browse and few enough to remember.",
    docs: "https://obsidian.md/help/tags",
    hint: "Twenty distinct tags across the vault.",
    check: "tag.distinct",
    threshold: 20,
  },
  {
    id: "tags-not-soup",
    tier: 9,
    xp: 200,
    title: "Keep the tag list under 150",
    teaches: ["tag hygiene", "taxonomy"],
    knowledge:
      "Tag lists grow by accident. Once a tag has been used once and never again, it is a search term you have forgotten, not a category.",
    docs: "https://obsidian.md/help/plugins/tags",
    hint: "Merge or delete tags you have used once.",
    check: "tag.distinct",
    comparator: "<=",
    threshold: 150,
  },
  {
    id: "tags-in-frontmatter",
    tier: 9,
    xp: 150,
    title: "Put tags in the property, not the prose",
    teaches: ["tags property"],
    knowledge:
      "Frontmatter tags and inline tags land in the same pane, but only the property is safe from a find-and-replace on the body.",
    docs: "https://obsidian.md/help/tags",
    hint: "Ten notes whose `tags` property is not empty.",
    check: "frontmatter.key",
    key: "tags",
    threshold: 10,
  },

  // --- Path 10: Media & attachments ---------------------
  {
    id: "media-images",
    tier: 10,
    xp: 150,
    title: "Keep ten images in the vault",
    teaches: ["attachments", "images"],
    knowledge:
      "Images belong in the vault, not a sibling folder: embeds resolve by path inside it, so a file outside is invisible to the app.",
    docs: "https://obsidian.md/help/attachments",
    hint: "Ten image files under the vault root.",
    check: "file.extension",
    extensions: "png,jpg,jpeg,gif,webp,svg",
    threshold: 10,
  },
  {
    id: "media-pdf",
    tier: 10,
    xp: 150,
    title: "Keep a PDF in the vault",
    teaches: ["pdf", "annotations"],
    knowledge:
      "Obsidian renders PDFs in reading view, and annotations can be copied out as links back into the PDF page.",
    docs: "https://obsidian.md/help/pdf",
    hint: "One `.pdf` file inside the vault.",
    check: "file.extension",
    extensions: "pdf",
    threshold: 1,
  },
  {
    id: "media-audio",
    tier: 10,
    xp: 150,
    title: "Record or store audio",
    teaches: ["audio", "voice notes"],
    knowledge:
      "The audio recorder writes an attachment and embeds it in the note in one go, which makes it the fastest capture path on a desktop.",
    docs: "https://obsidian.md/help/plugins/audio-recorder",
    hint: "One audio file in the vault — a recording, a memo, anything.",
    check: "file.extension",
    extensions: "mp3,m4a,wav,ogg,opus,flac",
    threshold: 1,
  },
  {
    id: "media-embedded",
    tier: 10,
    xp: 150,
    title: "Embed media in eight notes",
    teaches: ["embeds", "media"],
    knowledge:
      "An embed of an image is a link, not a copy: moving the image rewrites every embed, deleting it breaks them. That is the trade for having one copy.",
    docs: "https://obsidian.md/help/embeds",
    hint: "Five notes that embed an image, PDF or audio file.",
    check: "link.embed",
    threshold: 8,
  },

  // --- Path 11: Tasks -----------------------------------
  {
    id: "tasks-first",
    tier: 11,
    xp: 120,
    title: "Write a checkbox",
    teaches: ["tasks", "markdown checkboxes"],
    knowledge:
      "`- [ ]` is just a list item with a bracket; nothing queries it unless you add Dataview, Tasks or a Base. The line's shape is the data model.",
    docs: "https://obsidian.md/help/plugins/outline",
    hint: "One note with a `- [ ]` task.",
    check: "body.checkbox",
    threshold: 1,
  },
  {
    id: "tasks-ten-notes",
    tier: 11,
    xp: 200,
    title: "Keep tasks in ten notes",
    teaches: ["tasks across notes"],
    knowledge:
      "Tasks spread across notes are how you avoid a second system: the task lives next to the thing it is about.",
    docs: "https://publish.obsidian.md/tasks/",
    hint: "Ten notes containing checkboxes.",
    check: "body.checkbox",
    threshold: 10,
  },
  {
    id: "tasks-ticked",
    tier: 11,
    xp: 150,
    title: "Tick a task off",
    teaches: ["completing tasks", "checkbox states"],
    knowledge:
      "`- [x]` and `- [ ]` are different characters in a Markdown file, so a finished task is still a line of text you can read back. That is why dated task notes work as a log.",
    docs: "https://publish.obsidian.md/tasks/",
    hint: "One note with a ticked checkbox.",
    check: "body.regex",
    pattern: "^\\s*[-*] \\[[xX]\\]",
    threshold: 1,
  },

  // --- Path 12: Bases & tables --------------------------
  {
    id: "bases-file",
    tier: 12,
    xp: 250,
    title: "Create a Base",
    teaches: ["Bases", "database views"],
    knowledge:
      "A Base is a `.base` file: YAML describing filters and views. Because it is a file, it can be committed and reviewed like anything else.",
    docs: "https://obsidian.md/help/bases",
    hint: "Create a Base from the command palette and save it in the vault.",
    check: "file.glob",
    pattern: "**/*.base",
    threshold: 1,
  },
  {
    id: "bases-two",
    tier: 12,
    xp: 200,
    title: "Keep two Bases",
    teaches: ["Bases", "one view per question"],
    knowledge:
      'A table answers "what do I have"; a board answers "what is next". Same data, different question — which is why a second Base is cheap and a second copy of the data is not.',
    docs: "https://obsidian.md/help/bases/views",
    hint: "A second `.base` file in the vault.",
    check: "file.glob",
    pattern: "**/*.base",
    threshold: 2,
  },
  {
    id: "bases-query-block",
    tier: 12,
    xp: 200,
    title: "Put a Base or Dataview query in a note",
    teaches: ["Bases syntax", "Dataview"],
    knowledge:
      "A query in a note is live at read time; nothing is copied. That is why it can never go stale — and why it is slow on a huge vault.",
    docs: "https://obsidian.md/help/bases/syntax",
    hint: "A fenced ```base or ```dataview block in a note.",
    check: "body.regex",
    pattern: "```(base|dataview)",
    threshold: 2,
  },
  {
    id: "tables-any",
    tier: 12,
    xp: 150,
    title: "Put a table in three notes",
    teaches: ["tables"],
    knowledge:
      "Tables are the one structure that survives export to every other tool unchanged. A Base cannot leave Obsidian; a Markdown table can.",
    docs: "https://obsidian.md/help/advanced-syntax",
    hint: "One note with a delimiter row.",
    check: "body.table",
    threshold: 3,
  },

  // --- Path 13: Canvas & visual -------------------------
  {
    id: "canvas-first",
    tier: 13,
    xp: 200,
    title: "Keep two canvases",
    teaches: ["canvas"],
    knowledge:
      "Canvas nodes can be notes, cards or web pages; edges are drawn, not derived. It is the only view where you can show a relationship that no link encodes.",
    docs: "https://obsidian.md/help/plugins/canvas",
    hint: "One `.canvas` file in the vault.",
    check: "file.glob",
    pattern: "**/*.canvas",
    threshold: 2,
  },
  {
    id: "canvas-cards",
    tier: 13,
    xp: 200,
    title: "Use cards, not just notes",
    teaches: ["canvas cards", "free text"],
    knowledge:
      "A card on a canvas is text with no note behind it — useful for the thought that is not ready to be a file.",
    docs: "https://obsidian.md/help/plugins/canvas",
    hint: "Add a plain card next to your note nodes.",
    check: "file.glob",
    pattern: "**/*.canvas",
    threshold: 2,
  },
  {
    id: "graph-look",
    tier: 13,
    xp: 150,
    title: "Open graph view and filter it",
    teaches: ["graph view", "orphans"],
    knowledge:
      "Graph view draws from the index at open time; the orphan filter is the fastest audit your vault has.",
    docs: "https://obsidian.md/help/plugins/graph",
    hint: "Open graph view, filter to orphans, then link one.",
    check: "link.orphan",
    comparator: "<=",
    percent: true,
    threshold: 20,
  },

  // --- Path 14: Capture ---------------------------------
  {
    id: "capture-recent",
    tier: 14,
    xp: 150,
    title: "Create five notes in two days",
    teaches: ["capture habit"],
    knowledge:
      "Capture beats organisation. A note you wrote badly today can be fixed; a thought you did not write down is gone.",
    docs: "https://obsidian.md/help/create-note",
    hint: "Ten notes with a modification time in the last seven days.",
    check: "note.touchedSince",
    days: 2,
    threshold: 5,
  },
  {
    id: "capture-quick",
    tier: 14,
    xp: 150,
    title: "Clip something from the web",
    teaches: ["web clipper", "sources"],
    knowledge:
      "The Web Clipper writes a note with `source`, `author` and `published` properties already filled, which is why clipped material is queryable and pasted material is not.",
    docs: "https://obsidian.md/help/web-clipper",
    hint: "Clip one page into the vault.",
    check: "frontmatter.key",
    key: "source",
    threshold: 1,
  },
  {
    id: "capture-today",
    tier: 14,
    xp: 150,
    title: "Capture three notes in a day",
    teaches: ["capture habit", "daily writing"],
    knowledge:
      "Capture beats organisation. A note you wrote badly today can be fixed; a thought you did not write down is gone.",
    docs: "https://obsidian.md/help/create-note",
    hint: "Three notes whose modification time is within a day.",
    check: "note.touchedSince",
    days: 1,
    threshold: 3,
  },
  {
    id: "capture-audio",
    tier: 14,
    xp: 200,
    title: "Record a voice note",
    teaches: ["audio recorder", "thinking out loud"],
    knowledge:
      "Talking is faster than typing for the first draft. The recorder stores the file and embeds it, so the transcript can be added later without losing the source.",
    docs: "https://obsidian.md/help/plugins/audio-recorder",
    hint: "Record one memo and leave it embedded in a note.",
    check: "file.extension",
    extensions: "mp3,m4a,wav,ogg,opus,flac",
    threshold: 1,
  },

  // --- Path 15: Findability -----------------------------
  {
    id: "find-aliases",
    tier: 15,
    xp: 150,
    title: "Give ten notes aliases",
    teaches: ["aliases", "search"],
    knowledge:
      "Aliases are matched by the quick switcher, so a note called `2026-03-11 meeting` is findable as `budget review` without renaming the file.",
    docs: "https://obsidian.md/help/aliases",
    hint: "Ten notes with an `aliases` property.",
    check: "frontmatter.key",
    key: "aliases",
    threshold: 10,
  },
  {
    id: "find-headings",
    tier: 15,
    xp: 150,
    title: "Give fifty notes searchable headings",
    teaches: ["headings", "search"],
    knowledge:
      "Search matches headings, so a well-named heading is a keyword you did not have to tag.",
    docs: "https://obsidian.md/help/plugins/search",
    hint: "Twenty notes with three or more headings.",
    check: "body.heading",
    min: 3,
    threshold: 20,
  },
  {
    id: "find-deep-headings",
    tier: 15,
    xp: 200,
    title: "Give five notes a deep outline",
    teaches: ["headings", "structure"],
    knowledge:
      "A note with five headings can be collapsed, linked into and skimmed. A note with one is a wall you scroll.",
    docs: "https://obsidian.md/help/folding",
    hint: "Five notes with at least five headings each.",
    check: "body.heading",
    min: 5,
    threshold: 5,
  },
  {
    id: "find-linked-from",
    tier: 15,
    xp: 200,
    title: "Be linked from somewhere",
    teaches: ["backlinks", "graph"],
    knowledge:
      "A note nothing links to is only findable by search. Backlinks are the vault's memory of why a note exists.",
    docs: "https://obsidian.md/help/plugins/backlinks",
    hint: "Link orphans from the note that should have mentioned them.",
    check: "link.orphan",
    comparator: "<=",
    percent: true,
    threshold: 5,
  },
];

/** Total XP available in a catalogue. */
export function totalXp(deeds: Deed[]): number {
  return deeds.reduce((sum, deed) => sum + deed.xp, 0);
}

/** XP available in each tier, keyed by tier. */
export function xpByTier(deeds: Deed[]): Map<number, number> {
  const out = new Map<number, number>();
  for (const deed of deeds) {
    out.set(deed.tier, (out.get(deed.tier) ?? 0) + deed.xp);
  }
  return out;
}

/** A catalogue: deeds plus the path descriptions. */
export type Catalogue = {
  deeds: Deed[];
  paths: QuestPath[];
  source: "builtin" | "file";
  sourcePath?: string;
};

/**
 * Parse a `deeds.yaml` override.
 *
 * The file is a YAML sequence of flat mappings — the same shape as {@link DEEDS},
 * with `teaches` written as `[a, b]` and every other field a scalar. Path titles
 * are **not** settable from the file: the built-in titles describe the tier the
 * deed's `tier` number falls in, and a tier with no built-in title is named
 * `Path <n>`.
 *
 * Throws with the offending deed's id when a required field is missing or a
 * closed vocabulary (`check`, `comparator`) does not match, so a typo in a
 * hand-edited catalogue is a clear error rather than a silent zero.
 */
export function parseDeedCatalogue(
  src: string,
  sourcePath?: string,
): Catalogue {
  const deeds: Deed[] = [];
  let current: Record<string, unknown> | null = null;
  const lines = src.replace(/\r\n/g, "\n").split("\n").map((line) =>
    line.trimEnd()
  );

  const flush = () => {
    if (!current) return;
    const deed = current as unknown as Deed;
    for (const field of ["id", "title", "check"] as const) {
      if (!deed[field]) {
        throw new Error(
          `deeds file${
            sourcePath ? ` ${sourcePath}` : ""
          }: a deed is missing "${field}"`,
        );
      }
    }
    if (!CHECK_IDS.includes(deed.check as CheckId)) {
      throw new Error(
        `deeds file${sourcePath ? ` ${sourcePath}` : ""}: deed "${deed.id}" ` +
          `names unknown check "${deed.check}". Known checks: ${
            CHECK_IDS.join(", ")
          }`,
      );
    }
    if (
      deed.comparator !== undefined &&
      !COMPARATORS.includes(deed.comparator as Comparator)
    ) {
      throw new Error(
        `deeds file${sourcePath ? ` ${sourcePath}` : ""}: deed "${deed.id}" ` +
          `names unknown comparator "${deed.comparator}". Known: ${
            COMPARATORS.join(" ")
          }`,
      );
    }
    if (deed.threshold !== undefined && !Number.isFinite(deed.threshold)) {
      throw new Error(
        `deeds file${sourcePath ? ` ${sourcePath}` : ""}: deed "${deed.id}" ` +
          `has a non-numeric threshold`,
      );
    }
    if (typeof deed.tier !== "number") deed.tier = 1;
    if (typeof deed.xp !== "number") deed.xp = 100;
    if (!Array.isArray(deed.teaches)) {
      deed.teaches = deed.teaches ? [String(deed.teaches)] : [];
    }
    if (!deed.hint) deed.hint = "";
    if (!deed.knowledge) deed.knowledge = "";
    if (!deed.docs) deed.docs = "";
    deeds.push(deed);
    current = null;
  };

  for (const line of lines) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const item = /^\s*-\s+(.*)$/.exec(line);
    if (item) {
      flush();
      current = parseSimpleYaml(item[1]);
      continue;
    }
    const field = /^\s+([A-Za-z0-9_]+):(?:[ \t]+(.*))?$/.exec(line);
    if (field && current) {
      const [, key, raw] = field;
      const value = (raw ?? "").trim();
      (current as Record<string, unknown>)[key] = value
        ? parseSimpleYaml(`value: ${value}`).value
        : null;
    }
  }
  flush();

  if (!deeds.length) {
    throw new Error(
      `deeds file${sourcePath ? ` ${sourcePath}` : ""} contains no deeds`,
    );
  }
  const tiers = [...new Set(deeds.map((deed) => deed.tier))].sort((a, b) =>
    a - b
  );
  const paths: QuestPath[] = tiers.map((tier) => {
    const known = PATHS.find((path) => path.tier === tier);
    return known ??
      { tier, title: `Path ${tier}`, description: "", knowledge: "", docs: "" };
  });
  return { deeds, paths, source: "file", sourcePath };
}

/** The built-in catalogue. */
export const CATALOGUE: Catalogue = {
  deeds: DEEDS,
  paths: PATHS,
  source: "builtin",
};
