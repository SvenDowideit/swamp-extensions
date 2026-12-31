# `@svendowideit/obsidian-quests` — implementation plan

> **Status:** revision 3 — **built, including the app, and tested against a copy of
> the real vault.** 52 behaviour tests + 13 app tests pass, the meta-factory scores
> 94/100 (A), and the first run against 444 real notes found four design bugs (§14).
> Nothing is pushed. §12 records the resolved decisions; §13 the build record; §14
> what the real vault changed.

---

## 1. What we're building

An extension that turns "learn to use your Obsidian vault better" into a countable score.

It **surveys** a vault, evaluates a catalogue of **deeds** — each a real Obsidian feature, detected
from real note content — and stores the result as swamp data. A **swamp app** in the same extension
renders the paths, tiers, XP and per-deed progress. A **workflow** writes the result back into the
vault as a quest log note, so progress is visible in Obsidian, on the phone, and in `git log`.

The design rule that makes it work: **the vault is the state.** There is no progress database, no
checkboxes to tick, no self-reporting. A deed is done when the notes say it is done. You cannot
game it, and it cannot drift out of sync with reality.

---

## 2. Why an extension, and why extend the vault model

The vault already has an owner: `@magistr/obsidian/vault`. It knows how to find a vault (registry,
`vaultRoot`, CLI vs filesystem backend), parse notes, read and set frontmatter properties, and write
notes. `@svendowideit/diary` is the precedent: it extends that type, adds methods, and calls the
vault's own methods through `context.runModel` so the vault stays **the only writer of note files**.

This extension follows the same rule:

- **Extend** `@magistr/obsidian/vault` — inherit `vault`, `vaultRoot`, `backend`, `blockDotObsidian`
  and every existing method, and add quest methods alongside them.
- **Read** the vault directly, in one pass (§5.3 explains why).
- **Never write** note content except through the vault model's `create`.

That gives a user one model, not two: `swamp model create @magistr/obsidian/vault my-vault` already
exists, and installing this extension simply adds `survey` to it.

---

## 3. Layout

```
extensions/models/obsidian-quests/
  manifest.yaml                  # the user manual (§9) — 94/100 as scored
  README.md                      # the extender doc (§9)
  LICENSE.txt
  deno.json                      # `deno task test` / `deno task check`
  obsidian_quests.ts             # the extension: 3 methods + 3 resources
  obsidian_quests_test.ts        # 21 tests: catalogue, scoring, render, methods
  obsidian_quests_shared.ts      # parsers, scan, 10 check primitives
  obsidian_quests_shared_test.ts # 29 tests: parsers, globs, checks, fixtures
  obsidian_quests_deeds.ts       # the built-in catalogue (12 deeds, 5 paths)
  deeds.example.yaml             # same catalogue as data; a test asserts they match
  workflows/
    obsidian-quests-log.yaml     # survey → publish, one step
  apps/                          # phase 4: quests-app/
```

App, behaviours and workflows in one directory, per the house rule. The app has no logic of its own
beyond rendering: everything it shows is a `survey` resource.

---

## 4. The data model

### 4.1 Deeds are data

Two representations, kept honest by a test:

- `obsidian_quests_deeds.ts` — the built-in catalogue as exported constants. It ships
  with the extension, is type-checked and is covered by tests.
- `deeds.example.yaml` — the identical catalogue as flat YAML. A test parses it and
  asserts every field matches the built-in, so the example can never drift into lies.

Passing `--input deedsPath=deeds.example.yaml` replaces the built-in catalogue
entirely. Adding a deed needs no code unless it needs a new primitive.

### 4.2 Check primitives (the only code a deed can invoke)

Ten primitives cover every deed planned, and are individually testable:

| Check | Answers | Params |
|---|---|---|
| `note.count` | how many notes | — |
| `frontmatter.key` | notes having a frontmatter key | `key`, optional `value` |
| `tag.nested` | notes with a `/` in a tag | — |
| `tag.distinct` | distinct tags in the vault | — |
| `body.regex` | notes matching a pattern | `pattern`, `flags` |
| `link.embed` | notes containing `![[` | — |
| `link.blockref` | notes linking to or defining a block id | `mode` |
| `link.orphan` | notes with no incoming link | — |
| `file.glob` | files matching a glob | `pattern` |
| `note.touchedSince` | notes modified within N days | `days` |

A deed is `check + params + threshold + comparator`. No arbitrary code, no expressions to evaluate,
no way for the catalogue to do something surprising. Anything that needs more than this becomes a
new primitive with its own test, which is the right amount of friction.

### 4.3 Paths, tiers and XP

Mirrors `swamp quest` so it already feels familiar: **paths** group deeds by tier, deeds award XP,
XP accumulates into a tier threshold, and there is a `--full`-equivalent view of everything
including not-yet-started.

| Path | Tier | Theme | Seed deeds |
|---|---|---|---|
| Properties | 1 | typed notes | `type:` on notes · aliases · nested tags |
| Structure | 2 | reusable form | a template used 3× · one real query (Bases/Dataview) · block transclusion |
| References | 3 | addressing | link to a block · callouts · one Canvas linking 10 notes |
| Hygiene | 4 | findability | fix 5 orphans · save one search |
| Rhythm | 5 | habit | daily note for 7 days |

---

## 5. Methods

### 5.1 `survey`

Evaluates the whole catalogue against the vault in one pass.

| | |
|---|---|
| **Arguments** | `deedsPath` (optional override), `includeGlobs` (default true), `contentLimit` (bytes per note, default 200 KB), `maxNotes` (default 20000) |
| **Writes** | `quests` resource — `{ generatedAt, vaultRoot, totals: {xp, tier, nextTier, deedsDone}, paths: [{tier, title, xp, deedsDone, deeds: [{id, title, done, progress, threshold, xp, evidence: [note], hint}]}] }` |
| **Side effects** | none. Never writes the vault |
| **Determinism** | same vault → same result, apart from `generatedAt` |

`evidence` is the point: each deed reports the actual notes that make it true (or the gap), so the
app can say *"8 of 10 — these are the two that are missing"* rather than a bare number.

### 5.2 `catalogue`

Returns the deeds without surveying — for the app's "everything, including not started" view, and
for docs generation. Cheap, no vault access.

### 5.3 Why `survey` reads the vault itself

`@magistr/obsidian/vault` exposes `digest`, but its `corpus` resource is a **keyword-signal digest**
(files, word counts, date range, keyword rollups), not a per-note structural index. It cannot answer
"does this note have `type:` in frontmatter", which is the whole game.

Composing `list` + `read` through `context.runModel` would mean one runtime round trip and one data
record per note — tens of seconds and thousands of records on a 2,000-note vault. So:

- **`survey` reads files directly** from the inherited `vaultRoot`, read-only, honouring
  `blockDotObsidian` and skipping `.trash`, `.obsidian`, and (by default) `templates/`.
- **Writes still go through `runModel`** to the vault model's `create`.

Net effect: the invariant that matters — *one writer of note files* — is preserved; the invariant
that doesn't (one reader) is dropped for a 100× speed win. **This is decision 1 in §12.**

### 5.4 `log`

Writes the survey result into the vault as a managed note (`Quest log.md` by default), between
`<!-- swamp:quests:begin -->` / `<!-- swamp:quests:end -->` markers — the same technique as
`@svendowideit/diary`. Calls the vault's `create`. Idempotent: an unchanged result writes nothing.

---

## 6. The app

`@svendowideit/obsidian-quests-app` — served at `/apps/quests-app` by `swamp dashboard`.

```yaml
name: "@svendowideit/obsidian-quests-app"
title: Obsidian quests
entry: dist/index.html
bridge: 1
platform: "1.12"
capabilities: [data:read]
run:
  - "@svendowideit/obsidian-quests-log"     # optional log-note button
methods:
  - type: "@magistr/obsidian/vault"
    methods: [survey]                        # the Re-survey button
```

Screens:

1. **Paths** — XP total, tier progress bar, one card per path with deeds done. This is the
   swamp-club shape, deliberately.
2. **Deed list** — grouped by path; done / in-progress / not started; progress bar; the hint.
3. **Deed detail** — what it teaches, why it matters, the evidence notes, and the exact steps.
4. **All deeds** — the `--full` view.
5. **Re-survey** — runs `survey`, shows what changed since the last run.

No editing, no schema, no writes beyond the two named actions.

---

## 7. Workflows

| Workflow | Steps | Why |
|---|---|---|
| `@svendowideit/obsidian-quests-log` | `survey` → `log` | One command to refresh the note in the vault; safe to run on a timer |

Deliberately one workflow. The diary/factory precedent is available if we later want a scheduled
tick, but a single idempotent workflow is enough to start.

---

## 8. Reuse decisions

| Dependency | Use it for | Don't use it for |
|---|---|---|
| `@magistr/obsidian/vault` | Finding the vault, globals, `create` for the log note, property helpers if a deed needs them | Surveying (see §5.3) |
| `@svendowideit/diary` | The **pattern** — extension shape, markers, `runModel`, test style | Anything at runtime |
| `@svendowideit/obsidian-factory` | The **conventions** — how a vault board is documented and shipped | Its board, its stages, `@swamp/stagecraft` |
| `@svendowideit/obsidian-theme` | Nothing at runtime | — (but it is the house style for vault-path discovery in docs) |
| `@svendowideit/markdown2html` | Possibly, if the app needs rendered note previews | v1 does not |

Declared as `dependencies: ["@magistr/obsidian-vault"]` so the single `swamp extension pull`
installs it.

---

## 9. Documentation contract

**Manifest `description:`** — WHAT IT DOES (short pitch: the problem is that you own a vault you
don't know how to use, and a tutorial can't tell you which features *your* notes need), INSTALL,
DEPENDENCIES, RUN, CONFIGURE, THE APP, WHAT IT INSTALLS (last). No METHODS section — generated at
publish.

**README** — `## What it does`, `## Install`, `## Configuration` (argument table), `## Examples`
(≥3 runnable `swamp …` commands, each explained), `## Details` (every method + resource + check
primitive + app screen named), plus how to add a deed.

Both need ≥3 real, non-placeholder commands with a sentence saying when to run each.

---

## 10. Tests and verification

- Pure helpers (`parseFrontmatter`, `parseTags`, `parseLinks`, `matchesGlob`) tested directly.
- Each of the ten check primitives tested against a temp fixture tree.
- `survey` tested against a fixture vault with a known expected score — including the "evidence is
  the two missing notes" case.
- `log` tested with a fake `runModel` (unchanged → no write; changed → one write; marker merge).
- No swamp runtime and no real vault needed, exactly as `diary_test.ts` does it.

Gate before release:

```sh
~/.swamp/deno/deno test extensions/models/obsidian-quests/
~/.swamp/deno/deno check extensions/models/obsidian-quests/obsidian_quests.ts
swamp extension fmt extensions/models/obsidian-quests/manifest.yaml --check
swamp app build extensions/models/obsidian-quests/apps/quests-app
swamp workflow validate
swamp workflow run @svendowideit/meta-factory \
  --input manifest=extensions/models/obsidian-quests/manifest.yaml
```

---

## 11. Release

- New extension → version from `swamp extension version --manifest …`.
- `contentTypes: [models, workflows, apps]`.
- Adversarial review recorded for the content hash.
- Report the exact `swamp extension push` command; do not push unless asked.

---

## 12. Decisions, resolved

| # | Decision | Resolution |
|---|---|---|
| 1 | Survey reads the vault directly | **Yes.** One read-only pass; writes still go through `runModel` to the vault's `create`. Documented in the module header and the README, with the reason (`digest` is keyword-only; per-note `read` would cost a round trip and a data record per note). |
| 2 | Name | **`@svendowideit/obsidian-quests`** — leaves room for a second one. |
| 3 | Detect only, or fix? | **Detect only in v1.** "Fix" is expanded below, with the shape it would take. |
| 4 | Catalogue scope | **Both** — paths 1–3 are Obsidian features, paths 4–5 are hygiene and rhythm. Tuning is by `deedsPath` (§4.1) plus `catalogue` to inspect before scoring. |
| 5 | Quest log note | **On demand via the workflow**, not on every survey. |
| 6 | App location | `extensions/models/obsidian-quests/apps/quests-app/`, declared as `apps: [apps/quests-app]` — phase 4. |
| 7 | Templates excluded | **Yes**, default `**/templates/**`, overridable. |

### What "fix" would mean (decision 3)

"Fix" = a deed that can *do the thing* rather than detect it. That splits into three
very different bars, and they should be taken in this order:

1. **Apply to a note you name.** `apply --input deed=properties-type --input note=items/drill.md`
   sets `type: item` on that one note and shows the diff first. The note is named, so
   nothing is guessed. Low risk, useful.
2. **Apply across notes you confirm.** The same, over the evidence list, with a diff and
   a dry-run default. This is where it becomes genuinely useful for the boring deeds and
   genuinely dangerous for the interesting ones.
3. **Repair a body, not just frontmatter.** "Turn five asides into callouts" or "nest these
   tags" rewrites prose. That is a different product with a different review story, and it
   needs the whole-vault diff, not a one-note diff.

Why v1 detects only: the moment it edits, it must be *right* about someone's notes, and
being wrong is invisible until much later — the vault still looks fine. Detection has no
such failure mode. The natural v2 is bar 1 (name a note, see the diff, apply), which
covers frontmatter deeds and needs no prose rewriting.

## 13. Build record

| Phase | State | Evidence |
|---|---|---|
| 1. Parsers, scan, 10 check primitives, catalogue | **done** | 31 tests in `obsidian_quests_shared_test.ts` |
| 2. `survey` + `catalogue`, resource schemas | **done** | 22 tests; `evaluate()` is pure and asserted field by field |
| 3. `log` method + workflow | **done** | idempotent merge test; keeps prose outside the markers; aborts on a real read failure rather than truncating |
| 4. App: paths, deeds, detail, re-survey | **done** | builds identically in the extension and in the dashboard mirror; 13 bun tests incl. a mock-host bridge test |
| 4b. `log` self-exclusion | **done** | the log note is never counted in its own score; two runs on the real copy both read 441 notes |
| 5. Manifest + README to contract | **done** | meta-factory 94/100, grade A, threshold 75 |
| 6. Release prep | **pending** | version `2026.12.31.1`; adversarial review needed before push |

## 14. What the real vault changed

A read-only copy of `/home/sven/src/obsidian/obsidian` from x1yoga (444 files, 441 notes once
`.obsidian`, `.trash` and the templates folder are excluded) scored itself in 415 ms and exposed four bugs
that no fixture would have found:

| # | Symptom | Cause | Fix |
|---|---|---|---|
| 1 | "Make one template" read 0 | Templates lived in `Factory/Templates`; the glob was case-sensitive | Globs match case-insensitively |
| 2 | …and would still have read 0 | `excludeGlobs` dropped template files from `files` as well as from `notes`, so the deed that counts template files could never see them | An excluded glob now means "not a note", not "not a file" |
| 3 | "Get orphans down to twenty" read 437/20 — unreachable | A fixed count is meaningless across vault sizes; this vault is a blog archive where almost nothing links | Deeds may declare `percent: true`; orphans are now ≤10% of the vault |
| 4 | "Keep a dated note for a week" read 316 for someone with seven | `2008-02-12-twiki-420-released.md` matched `YYYY-MM-DD*.md` | The basename must be exactly the date |

Corrected score on that vault: **700 / 2,050 XP, path 2 of 5 (Structure), 4 of 12
deeds**, with real evidence — 31 notes carry `type:`, three templates under
`Factory/Templates`, 121 notes use the `tags` property, 197 daily notes under
`daily/`. The orphan path is still unreachable there (98%), which is honest: a
link-free blog archive has nothing to tidy.

**Build finding.** The same app produced 12 kB of CSS in its extension folder and
160 kB in `extensions/apps/`, because Tailwind discovered content by walking up
from the stylesheet. The bundle is now pinned with `source(none)` plus explicit
`@source` lines, so both locations produce byte-identical output.

**Dashboard finding.** `swamp app dev` and the dashboard only read
`<repo>/extensions/apps/<name>`, while the manifest packages
`apps/<name>` inside the extension. `scripts/sync-quests-app.sh` mirrors one to
the other, and the mirror is gitignored. Once the extension is pushed, `apps:`
in the manifest makes the app appear with no copy at all.
