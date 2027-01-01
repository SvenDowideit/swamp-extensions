# @svendowideit/obsidian-quests

A quest line for an Obsidian vault: deeds that each make you use one feature you are not using, scored against the notes you actually have.

The problem it solves is not a missing feature. It is that nobody can tell you *which* Obsidian features your vault needs. A tutorial teaches features you have no use for; a video teaches nothing you keep. This extension asks the vault instead, and answers with evidence: what is missing, why it matters, and which notes would satisfy it.

**The rule that makes it worth trusting: the vault is the state.** There is no progress file, no checkbox to tick, no self-reporting. A deed is done when the notes say it is done, so the score cannot drift from reality and cannot be gamed.

## What it does

- **Surveys** a vault in one read-only pass: frontmatter, tags, wikilinks, embeds, block ids, file names, modification times.
- **Scores** a catalogue of ninety-nine deeds across twenty-three paths — from Properties and Linking to Core plugins, Community plugins, Appearance, Dataview depth and Navigation — awarding XP for each satisfied deed.
- **Reports evidence**: an unfinished deed lists the notes behind its count, so "8 of 10" comes with the two that are missing.
- **Teaches as it scores**: every deed and path carries a `knowledge` line — a fact about how Obsidian actually behaves — and a `docs` link to the official documentation.
- **A second, separate score**: activity points accumulate from vault *events* (notes, words, links, tags, headings, checkboxes, new property keys) and never go down. Deed XP describes your vault; activity describes what you did to it.
- **Publishes** the score into the vault as a quest log note, between managed markers, leaving your own prose alone.
- **Never writes during a survey.** The log note is the only vault write, and it goes through the `@magistr/obsidian/vault` model, so the vault stays the single writer of note files.
- **Ships an app**, "Obsidian quests", that renders the score: XP, the path you are on, every deed with its count and the notes behind it, and a Re-survey button.

It extends `@magistr/obsidian/vault`: installing it adds four methods to the vault model you already use — `survey`, `catalogue`, `log` and `clean`. There is no second model to create.

## Install

```sh
swamp extension pull @svendowideit/obsidian-quests
```

That single command pulls `@magistr/obsidian-vault` too.

## Configuration

Every option is a per-call argument; the extension owns no configuration. `vaultRoot` and `vault` are read from the vault model, and `--input vaultRoot=` overrides them for one call.

### `survey` and `log`

| Argument | Type | Default | Meaning |
|---|---|---|---|
| `vaultRoot` | string | vault model's (`~` allowed) | Absolute path to the vault |
| `vaultName` | string | — | Registered vault, by folder name |
| `deedsPath` | string | built-in catalogue | A `deeds.yaml` that replaces it |
| `excludeDirs` | string[] | `.obsidian`, `.trash`, `.git`, `node_modules` | Directory names never walked |
| `excludeGlobs` | string[] | `**/templates/**` | Vault-relative globs never walked |
| `includeGlobs` | string[] | — | When set, only these paths are scanned |
| `maxNotes` | int | `20000` | Cap on notes parsed |
| `maxFileBytes` | int | `2000000` | Files larger than this are skipped |

`log` adds:

| Argument | Type | Default | Meaning |
|---|---|---|---|
| `vaultModel` | string | `obsidian-vault` | Vault model instance to write through |
| `file` | string | `Quest log.md` | Note to publish into, relative to the vault root |
| `allowDotObsidian` | bool | `false` | Permit a note path under `.obsidian` |

### `catalogue`

| Argument | Type | Default | Meaning |
|---|---|---|---|
| `deedsPath` | string | built-in catalogue | A `deeds.yaml` to describe instead |

Vault discovery: with no `vaultRoot`, the vault marked *open* in Obsidian's own registry is used; failing that a single registered vault; failing that, an error listing the candidates. It refuses to guess between several vaults.

## Examples

```sh
# Create the vault model once, pointed at your vault. The headless filesystem
# backend needs no Obsidian app running, so this works over SSH.
swamp model create @magistr/obsidian/vault obsidian-vault \
  --global-arg vaultRoot=$HOME/Obsidian/Main

# Score the catalogue. Read-only, so it is safe to run any time — run it before
# and after a session of tidying to see what actually moved.
swamp behavior run obsidian-vault survey

# Inspect the catalogue in force: every deed's check, threshold and XP. Run this
# before tuning, so you know what you are changing.
swamp behavior run obsidian-vault catalogue

# Publish the quest log into the vault. Run it when you want the note current —
# progress then shows up in Obsidian, on a phone, and in `git log`.
swamp workflow run @svendowideit/obsidian-quests-log

# Try a catalogue of your own. Copy deeds.example.yaml, change a threshold or
# drop a deed you disagree with, then describe it before scoring it.
cp deeds.example.yaml my-deeds.yaml
swamp behavior run obsidian-vault catalogue --input deedsPath=my-deeds.yaml
swamp behavior run obsidian-vault survey --input deedsPath=my-deeds.yaml

# Publish into a specific note instead of the default.
swamp workflow run @svendowideit/obsidian-quests-log \
  --input file=Review/Quests.md
```

## The app

`apps/quests-app` is a swamp app that renders the `quests` resource and nothing
else: no score is recomputed here. Its Re-survey button runs `survey` with the
built-in catalogue, so a survey made with `--input deedsPath=` will show that
catalogue until you re-run the CLI with the same input.

| Screen | Shows |
|---|---|
| Header | XP against the total, which path you are on, deeds done, notes surveyed, the path's expiry |
| Path cards | One per path: XP, a bar, and the deeds — done first, then started, then untouched |
| Deed detail | What it teaches, how to do it, its check and comparator, and the evidence notes |
| Re-survey | Runs `survey` on the same vault model through a named method |

It asks for `data:read` and one method (`survey`); it writes nothing.

### The app's shape

The app follows the layout of a battle pass: a header strip with **position**,
**deed XP** and **activity**; a **track** of every path with its XP threshold and
state; and deeds grouped under their path with a `complete +150` or `2 / 5 · +150`
badge and the check it runs as a chip.

Every path and every deed opens. Three affordances say so on purpose — a rotating
chevron, a one-line preview of the knowledge text truncated with an ellipsis, and
a `details` / `open` label — because the first version gave no hint at all.
Completed paths are drawn exactly like unfinished ones, so finishing one reads as
a reward rather than as the row vanishing.

### Working on the app

The app ships from `apps/quests-app` inside this extension, next to the
behaviours and workflows it belongs to. The dashboard only serves
`<repo>/extensions/apps/<name>`, so the repository script mirrors it there and
rebuilds:

```sh
./scripts/sync-quests-app.sh          # mirror + build
swamp app dev extensions/apps/obsidian-quests-app   # hot reload against the dashboard
swamp app build extensions/models/obsidian-quests/apps/quests-app  # rebuild the shipped bundle
```

`extensions/apps/obsidian-quests-app` is gitignored: edit the source in the
extension, never the mirror.

**Approval is a separate step from building, and it is the one that makes the app
run.** An unapproved app stays `pending` and the dashboard launches nothing —
`swamp app list` is where you see that. A running `swamp app dev` registers its
own dev URL (`.swamp/app-dev/*.json`), which makes the app look enabled and
working until that process exits; then it is pending again. `scripts/sync-quests-app.sh`
runs `swamp app approve` for this reason.

```sh
swamp app list                                           # state: pending | enabled
swamp app approve @svendowideit/obsidian-quests-app -y   # enable it
swamp app revoke @svendowideit/obsidian-quests-app       # and take it back
```

Swamp resolves the app directory's real path, so a symlink into the extension is
not enough for the dashboard: the mirror has to be a real directory.

## Details

### Settings, and what is read

Most of Obsidian's features are turned on in `.obsidian/*.json`, not in a note, so a
quest that only reads notes can only ever score notes. The scan reads:

`app.json`, `appearance.json`, `backlink.json`, `bookmarks.json`, `canvas.json`,
`community-plugins.json`, `core-plugins.json`, `daily-notes.json`, `graph.json`,
`hotkeys.json`, `templates.json`, `types.json`, `workspaces.json`, `zk-prefixer.json`

plus the **names** of files under `snippets/`, `themes/` and `plugins/`. It never
opens a plugin's own data file, which is where plugin credentials live, and it
never writes to `.obsidian`. A vault with no `.obsidian` still scores everything
that depends on notes; the settings deeds simply stay untouched.

### Writing, and who did it

Anything between `<!-- swamp:<name>:begin -->` and `<!-- swamp:<name>:end -->` is
owned by the extension that wrote it. That matters because a vault is full of
machine writing: `@svendowideit/diary` rewrites `daily/<date>.md` hourly, so a
modification time says nothing about whether a person was involved.

So the scan strips every managed region before it counts anything — words, links,
tags, headings, checkboxes — and the ledger keeps a fingerprint (FNV-1a over the
normalised human text) per note between surveys. That is what makes two things
possible:

- `note.written` counts notes whose **human** text changed since the previous
  survey. An hourly diary run changes a fingerprint of nothing.
- `note.machineOnly` counts notes with no human text left — the pages automation
  owns outright.

The note says it plainly: *"You have not edited a note since the last survey. 12
notes changed because an extension rewrote them."*

### What to do next

`survey` proposes three deeds and writes the same three into the note:

| Kind | Chosen for |
|---|---|
| `quick` | a settings toggle — about thirty seconds, so a session can always succeed |
| `new` | a feature whose `teaches` overlap with your finished deeds is empty |
| `related` | a deed next to something you finished |
| `finish` | the deed nearest its threshold |

Cost is derived from the check: `config.*`/`core.enabled`/`plugin.enabled` are
`quick`, `file.*` are `file`, everything else is a `habit`. A quest that only ever
suggests habits has no first-minute reward, which is why the quick one goes first.

### The two scores

| | Deed XP | Activity points |
|---|---|---|
| Measures | the state of the vault | what changed between surveys |
| Awarded for | satisfying a deed | new notes, words, links, tags, headings, checkboxes, property keys |
| Can it go down | yes — a deed that stops being true stops paying | never |
| Stored in | the `quests` resource | the `progress` ledger, carried between runs |

The first survey is a baseline and earns nothing: it records the counters the next
run diffs against. After that, each run adds
`10 × new notes + 1 per 100 new words + 3 × new links + 1 × new tags + 1 × new headings + 1 × new checkboxes + 5 × new property keys`
(see `ACTIVITY_WEIGHTS` in `obsidian_quests_shared.ts`). Deleting earns nothing, so
the number only ever grows.

### Behaviours

`obsidian_quests.ts` exports an `extension` attached to the type `@magistr/obsidian/vault`.

**Methods**

| Method | Writes | Reads the vault | Purpose |
|---|---|---|---|
| `survey` | `quests`, `progress` | yes, read-only | Score the catalogue |
| `catalogue` | `deeds` | no | Describe the catalogue |
| `log` | `quests`, `progress`, `log` | yes, read-only | Survey, render, publish into the vault (or `dryRun`) |
| `clean` | `log` | yes, read-only | Remove the managed block, keeping the prose |

**Resources**

- `quests` — `generatedAt`, `vaultRoot`, `vaultRootSource`, `catalogueSource`, `deedsPath`, `noteCount`, `fileCount`, `skipped`, `truncated`, `excludedReports`, `suggestions`, `activity.written`, `activity.machineOnlyNotes`, `totals` (`xp`, `xpAvailable`, `tier`, `tierTitle`, `tierCount`, `nextTier`, `nextTierAt`, `deedsDone`, `deedsTotal`), and `paths[]` each with its `deeds[]`, where every deed carries `id`, `tier`, `title`, `teaches`, `hint`, `check`, `done`, `count`, `threshold`, `comparator`, `progress`, `xp` and `evidence[]`.
- `deeds` — the catalogue without a vault: `source`, `xpAvailable`, `tierCount`, `deeds[]`.
- `progress` — the ledger carried between runs: `schemaVersion`, `vaultRoot`, `updatedAt`, `activityPoints`, `lastSurveyAt`, `counters`, `earnedThisRun`, `breakdown`, and `humanHashes` (the per-note fingerprints that make authorship detectable).
- `log` — `generatedAt`, `file`, `vaultModel`, `changed`, `dryRun`, `reason`, `xp`, `tier`, `deedsDone`.

### Workflows

`@svendowideit/obsidian-quests-log` — one step, `log`, on the vault model. One step is deliberate: a workflow run reads a run-start data snapshot, so a separate `survey` step followed by a `log` step would render the previous run's score. Inputs: `vaultModel`, `file`, `deedsPath`.

### The catalogue is trusted input

A deed's `body.regex` is an arbitrary regular expression run over every note, and
`deedsPath` is read from wherever you point it. A deeds file is configuration you
wrote, in the same trust class as a shell script: do not point `deedsPath` at a
file you did not write, and keep patterns away from nested quantifiers
(`(a+)+$`), which can take arbitrarily long on a long line.

### The catalogue is data

`deeds.example.yaml` is a byte-for-byte copy of the built-in catalogue, and a test asserts they stay identical. Pass it back with `--input deedsPath=` and it *replaces* the built-in deeds entirely.

A deed is a flat mapping — no nested parameters, on purpose:

```yaml
- id: properties-type
  tier: 1
  xp: 150
  title: Give ten notes a type
  teaches: [frontmatter, properties panel]
  hint: Cmd-P → "Add file property", and add `type`.
  check: frontmatter.key
  key: type
  threshold: 10
```

### Check primitives

A deed names one `check`; the remaining fields are that check's parameters. This is the *entire* vocabulary — a catalogue cannot run code, and a mistyped check is an error rather than a silent zero.

| Check | Parameters | Counts |
|---|---|---|
| `note.count` | `threshold` | notes in the vault |
| `frontmatter.key` | `key`, `value`, `threshold` | notes carrying a property (optionally with a value) |
| `tag.nested` | `threshold` | notes with a `/` in any tag |
| `tag.distinct` | `threshold` | distinct tags |
| `body.regex` | `pattern`, `threshold` | notes whose body matches |
| `link.embed` | `threshold` | notes with `![[…]]` |
| `link.blockref` | `threshold` | notes defining or referencing a block id |
| `link.orphan` | `threshold` | notes with no incoming wikilink |
| `file.glob` | `pattern`, `threshold` | files matching a glob (any extension) |
| `note.touchedSince` | `days`, `threshold` | notes modified recently |
| `link.count` | `threshold` | wikilinks in the vault |
| `link.unresolved` | `threshold` | links pointing at a note that does not exist |
| `note.outlinks` | `min`, `threshold` | notes with at least `min` outgoing links |
| `body.checkbox` | `threshold` | notes containing a task checkbox |
| `body.heading` | `min`, `threshold` | notes with at least `min` headings |
| `body.footnote` | `threshold` | notes with a footnote |
| `body.table` | `threshold` | notes with a markdown table |
| `body.math` | `threshold` | notes with maths |
| `body.code` | `threshold` | notes with a fenced block that names a language |
| `body.wordcount` | `min`, `threshold` | notes of at least `min` words |
| `file.extension` | `extensions`, `threshold` | files by extension (`png,pdf,…`) |
| `frontmatter.keys` | `threshold` | distinct property keys in the vault |
| `note.written` | `threshold` | notes whose human text changed since the previous survey |
| `note.machineOnly` | `threshold` | notes written entirely by an extension |
| `config.value` | `file`, `path`, `value` | an allowlisted `.obsidian` setting, optionally equal to a value |
| `config.file` | `path` | files under `.obsidian` matching a glob (snippets, themes, bookmarks) |
| `core.enabled` | `key` | a core plugin enabled by id |
| `plugin.enabled` | `key` | a community plugin installed by id |
| `plugin.count` | `threshold` | community plugins installed |

A reduction (`<=`, `<`) or percentage deed needs a non-empty vault: tidying nothing
is not an achievement, so an empty vault scores nothing at all.

Every deed also takes `comparator` (`>=` default, `>`, `<=`, `<`, `==`), which is how an upper-bound deed like "orphans down to twenty" is expressed.

### Adding a deed

1. Add a primitive to `obsidian_quests_shared.ts` only if nothing above expresses it; each one is a function `(scan, deed) => { count, evidence }`.
2. Add the deed to `DEEDS` in `obsidian_quests_deeds.ts`.
3. Mirror it in `deeds.example.yaml` — the drift test fails otherwise.
4. Run `deno task test` in this directory.

### Where the score comes from

`evaluate()` is pure: it takes a scan, a catalogue and a timestamp. XP is the sum of satisfied deeds; a path is reached when its cumulative XP, plus every earlier path's, is met. Tiers are derived from the catalogue, so adding a deed redistributes thresholds rather than leaving stale magic numbers.

### Reading versus writing

`survey` walks the vault itself rather than composing the vault model's `list`/`read`. The vault's `digest` is a keyword-signal digest and cannot answer "does this note carry a `type:` property", and one `read` per note would cost a runtime round trip and a data record per note. Writing is the opposite: every write goes through `runModel` to the vault's `create`, and a read failure that is not "not found" aborts rather than treating the note as empty — otherwise a permissions error would truncate an existing log.

### Tests

```sh
cd extensions/models/obsidian-quests
deno task test     # 79 tests, fixture vaults in temp dirs, no swamp runtime
# in a pulled copy, where deno.json is stripped from the archive:
~/.swamp/deno/deno test -A obsidian_quests_test.ts obsidian_quests_shared_test.ts
deno task check    # type-check the three modules
```

## License

MIT. See `LICENSE.txt`.
