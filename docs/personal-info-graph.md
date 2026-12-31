# Personal information graph — research notes and a simplified plan

> **Status:** decision document, revision 2. Records what was researched, what was rejected and
> why, and the architecture that survived. Read §1 if you only have two minutes.
>
> **Revision 2 changes:** windows are read/write peers, not readers. The existing Obsidian vault
> and its formatting are the store — nothing is migrated. herdr is a window, not a clerk. The
> safety mechanism is *one copy + git*, not *one writer*.

---

## 1. The 60-second version

```
        ┌──────────────────────── one copy of the vault ────────────────────────┐
        │  obsidian folder · subfolders · obsidian formatting · git             │
        └───┬────────────┬────────────┬─────────────┬──────────────┬────────────┘
            │            │            │             │              │
        obsidian      herdr        phone         web app       terminal
        desktop       panes        /tablet       (swamp app)   + agent
            ▲            ▲            ▲             ▲              ▲
            └────────────┴── all read AND write ────┴──────────────┘
                              same copy, same bytes

                        one index, rebuilt from the vault
                        (throwaway · makes it queryable · owns nothing)
```

**Four nouns:**

| Noun | What it is | What it replaces |
|---|---|---|
| **The vault** | The Obsidian folder you already have, in the shape it already has | Every migration you were dreading |
| **The history** | `git`, already there | The clerk's authority; RCS revisions |
| **The index** | A disposable SQLite file rebuilt from the vault | Dataview/Bases as the only query engine |
| **The windows** | Obsidian, herdr panes, phone, tablet, a swamp web app, a terminal | The idea that one of them is special |

**Four verbs** — available from *any* window, owned by none:

`capture` (new file in) · `file` (give it a type and links) · `query` (ask the index) · `report`
(write an answer back into the vault as a file)

**Three rules:**

1. **One copy.** Not one writer — one *copy*. Concurrency inside a copy is last-write-wins and git
   catches it. Concurrency between copies is where pain lives.
2. **Nothing exists outside the vault.** If a window can't see it, it isn't part of the system.
3. **The index is disposable.** Delete it, rebuild it. Never the answer to anything.

**One first task:** give the vault a *schema* — additive, 6–8 types, no migration.
**One first tool:** a quest app that teaches you the Obsidian features you're not using, on your
own notes, with progress you can't fake. See §12.

---

## 2. Constraints that shaped the answer

1. **Not going back to browser-based wikis.** Browser UX is disappointing.
2. **Disappointed with Obsidian's UX** — possibly a learning problem, possibly a real limit.
3. **Lives in herdr-app** much of the day.
4. **Wants to use voice much more** over the coming months.
5. **Needs Android phone + tablet support.**
6. **Prior mental model from TWiki/Foswiki core contribution** — stable topics, typed fields,
   queries as content, revisions, an extension model. The instincts transfer; the wiki does not.
7. **Existing vault.** Already Markdown, already a git repo, already has folders.
8. **Windows are read/write.** Not a multi-user system. Conflicts are rare and tolerable given a
   changelog and decent UX.
9. **A web UI eventually** would be interesting — as a swamp app.
10. **May want a quest app** that leads toward exploring Obsidian's features — not a tutorial.

---

## 3. The landscape

### 3.1 Seven families

| Family | Truth lives in | Get it when | Cost |
|---|---|---|---|
| **A. Markdown / file-first** | Files on disk | You want zero lock-in and agent access | You build the structure |
| **B. Object-first apps** | Their own object DB | You want typed objects and relations out of the box | Your data is behind an API |
| **C. Capture inboxes** | Their own DB | You need a frictionless front door | It's a silo, not a system |
| **D. Graph engines** | A graph DB you run | You want real traversals and integrity | You own schema and ops |
| **E. Grid / relational** | Postgres / SQLite | Inventory, structured lists, formulas | Doesn't do prose or links |
| **F. Domain silos** | Their own DB | Media, consumables, todos — jobs nobody else does | Each is a separate island |
| **G. AI layer** | Whatever it indexes | You want "ask my stuff" | Another moving part |

### 3.2 The thirty, compactly

| # | Tool | Family | What it's actually for | Licence |
|---|---|---|---|---|
| 1 | Logseq | A | Outliner thinking; block refs; Datalog queries | AGPL-3.0 |
| 2 | SilverBullet | A | Markdown folder + **Lua** scripting + page objects | MIT (server) |
| 3 | Foam | A | PKM inside VS Code; wikilinks, graph, publish | MIT |
| 4 | Zettlr | A | Academic Markdown editing, citations | GPL-3.0 |
| 5 | Cosma | A | Visualise a `[[wiki-linked]]` folder as a network | GPL-3.0 / CeCILL |
| 6 | TiddlyWiki | A | One HTML file, tiddlers, transclusion, filters | BSD-2 |
| 7 | TriliumNext | A | Tree + typed relations + attributes + scripting | AGPL-3.0 |
| 8 | Anytype | B | Typed objects + relations + graph, local-first, E2E | source-available ⚠ |
| 9 | AppFlowy | B | Notion clone: pages + databases | AGPL-3.0 |
| 10 | AFFiNE | B | Docs + databases + infinite canvas | MIT core |
| 11 | SiYuan | B | Everything is a block; **SQL over your own notes** | AGPL-3.0 |
| 12 | Memos | B | Timeline micro-notes, single Go binary | MIT |
| 13 | Karakeep | C | Bookmark-everything + AI tagging + **MCP** | AGPL-3.0 |
| 14 | Linkwarden | C | Full-page archive (screenshot/PDF/HTML), highlights | AGPL-3.0 |
| 15 | Minne | C | Read-it-later on **SurrealDB** (graph is the store) | AGPL-3.0 |
| 16 | Neo4j CE | D | Property graph, Cypher, best ecosystem | GPLv3 |
| 17 | SurrealDB | D | Graph + doc + relational + vector, one engine | BSL 1.1 ⚠ |
| 18 | ArcadeDB | D | Multi-model, **embeddable**, SQL/Cypher/Gremlin | Apache-2.0 |
| 19 | TerminusDB | D | JSON-LD graph with **git-like commits and diffs** | Apache-2.0 |
| 20 | Oxigraph + RDF/SHACL | D | W3C standards; the only option that *enforces* a schema | MIT / Apache-2.0 |
| 21 | Apache AGE | D | Property graph inside PostgreSQL | Apache-2.0 |
| 22 | NocoDB | E | UI over an existing database | Sustainable Use ⚠ |
| 23 | Grist | E | Spreadsheet with **Python formulas** + SQL + API | Apache-2.0 |
| 24 | Baserow | E | Most Airtable-like editor | MIT core |
| 25 | Immich | F | Photos + video: EXIF, faces, CLIP, mobile backup | AGPL-3.0 |
| 26 | PhotoPrism | F | Photo browsing, AI labels, maps, WebDAV | AGPL-3.0 |
| 27 | Homebox | F | Things you own; locations, QR labels, warranties | AGPL-3.0 |
| 28 | Grocy | F | Things you consume; stock, barcodes, chores | MIT |
| 29 | Vikunja | F | Todos; projects, kanban, CalDAV, single binary | AGPL-3.0 |
| 30 | Cognee | G | Documents → knowledge graph for agents | Apache-2.0 |

⚠ = not OSI open source. Verify at the repo before depending on it; several moved recently.

### 3.3 Also considered

Piwigo (GPL-2.0), InvenTree (MIT), Plane (AGPL-3.0), BookStack (MIT), Docmost (AGPL-3.0),
Outline (BSL 1.1 ⚠), Wiki.js (AGPL-3.0), Joplin, Linkding (MIT), Teable (AGPL-3.0 core),
Dgraph (Apache-2.0, momentum unclear), JanusGraph, IWE, Nodum, nerve-graph,
Khoj (AGPL-3.0, maintenance mode), Graphiti (Apache-2.0), Mem0 (Apache-2.0).

### 3.4 The structured-wiki descendants

| Tool | Why it's the descendant | Why it was rejected |
|---|---|---|
| **XWiki** (LGPL-2.1) | XClass/XObject is DataForms done properly; LiveData is SEARCH; XAR is contribs; full REST | Browser UI; Java/Tomcat ops |
| **Foswiki** (GPLv2, 2.1.11 Mar 2026) | The thing itself: DataForms, FormattedSearch, ACLs, attachments | Browser UI; Perl; one maintainer |
| **Semantic MediaWiki** (GPL-2.0, 7.5.x) | The wiki *is* the graph: annotations, `#ask`, RDF, SPARQL | Needs MediaWiki + Elasticsearch; browser UI |
| **Tiki** (LGPL-2.1) | Maximalist everything-app: Trackers (45 field types), file galleries, calendars | Browser UI; enormous surface area |
| **DokuWiki + struct** (GPL-2.0) | No database at all — flat files, ACLs, revisions, schemas | Weakest structured-data tooling |
| **Wikibase** (GPL-2.0+) | The purest "big interconnected graph" | Suite needs public DNS + TLS; wrong shape for one person |

**Conclusion:** the *functionality* is mature; the *interface paradigm* was rejected. Keep the
model, discard the presentation. That is what §5 does — and it's what Obsidian already half does.

---

## 4. What the research rules out

- **Not a wiki.** The paradigm, not the features, is the problem.
- **Not one unified database.** Nothing covers prose + inventory + media + todos without becoming a
  product you administer instead of a system you use.
- **Not a second brain app as system of record.** Anytype/AppFlowy/AFFiNE/SiYuan put your data
  behind their API and their UX; swapping windows then becomes a migration.
- **Not a graph database, yet.** Correct answer to a question not yet asked. Oxigraph is the
  exception worth keeping in the back pocket (it can *validate*, not just query).
- **Not a sync server.** See rule 1: keep one copy.
- **Not a migration.** The vault stays where it is, in the folders it already has.

---

## 5. The architecture

### 5.1 The vault (unchanged, on purpose)

The Obsidian folder as it is today. Subfolders as they are. Obsidian syntax as it is: `[[wikilinks]]`,
embeds, callouts, tags, YAML properties, whatever you already use.

**The only addition is frontmatter properties**, and only where they earn their keep. Nothing is
reorganised, renamed, or converted. If Obsidian formatting causes a problem, that problem gets
solved then — by which point you'll know which parts you actually rely on.

Why this is safe: Markdown + `[[links]]` + YAML is the most portable representation that exists.
Obsidian, SilverBullet, Logseq, Foam, `rg`, and any agent can all read it. The formatting you keep
buying is compatibility, not lock-in.

### 5.2 The history (git — already there)

Git is what makes many writers safe, and it is the thing you'd actually miss from RCS.

- Conflicts are file-level and, at one person's edit rate, rare. When they happen, you resolve
  them the same way you would in any editor.
- `git log`, `git diff`, `git log -p --follow -- note.md` is a better revision history than RCS
  gave you: whole-vault commits, meaningful messages, `git bisect`, branches for experiments.
- **The only rule that matters:** commit often, and let the verbs commit for you. A changelog is
  what makes "given enough changelog and UX" true rather than aspirational.

### 5.3 The index (the card catalogue)

A SQLite file built by walking the vault: frontmatter, links, backlinks, tags, mtimes.

- **Disposable.** Gitignored. Delete and rebuild.
- **Purpose:** it gives you SEARCH back without any window owning the query engine. "Everything in
  the shed", "warranties expiring", "notes untouched in six months", "orphans" become SQL — and
  therefore become *reports*, which become files in the vault, which appear in every window.
- **Why not Dataview/Bases:** those only work inside Obsidian and only while the plugin works.
  The index works from herdr, from a report, from the web app, from an agent.
- **Status:** defer it. `rg` and Obsidian search are fine until they aren't.

### 5.4 The windows (all equal, all read/write)

| Window | Its natural job | Notes |
|---|---|---|
| **herdr panes + agent** | Thinking, bulk work, asking questions, running verbs | One window among several |
| **Obsidian desktop** | Writing prose, graph view, Canvas | The current home |
| **Obsidian mobile / Markor** | Reading, light capture | The only window with a *second copy* — see §5.5 |
| **Web app (swamp app)** | Browse, query, dashboards, occasional capture | §11 |
| **Quest app (swamp app)** | Learn Obsidian features on your own vault | §12 |
| **Terminal** | `rg`, `fzf`, `glow`, git | Zero install |

No window is privileged. Any of them may edit any note. The clerk is not a thing — *filing is a
verb*, and any window that can run a behavior can do it.

### 5.5 The one place to be careful: copies

The distinction that actually matters is not writers, it's **copies**:

| Situation | Risk | Handling |
|---|---|---|
| Two windows, one copy (Obsidian + herdr + web app on the same box) | Last-write-wins on one file | Nothing. Git has it |
| Phone/tablet editing via sync (Obsidian Sync, Syncthing) | Two copies → conflict files, duplicated edits | Prefer capture-on-phone, edit-on-desktop. Never edit the same note on both within a sync window |
| Agent editing while you edit | Surprising diffs | Commit before agent runs; `git diff` after |

So the rule simplifies to: **do editing in one copy; use the mobile copy for reading and capture.**
That's a habit, not an architecture.

---

## 6. Daily use: four verbs

| Verb | What it does | Where you invoke it |
|---|---|---|
| **capture** | New file in, from voice/text/photo/link | Any window: herdr, phone, web app |
| **file** | Assign type, fill properties, add links, commit | Any window that can run a behavior, or just you in Obsidian |
| **query** | Ask the index a question | Any window; answers are ephemeral until |
| **report** | An answer *written back into the vault* as a note | Runs on a schedule or on demand |

Everything else is a variation.

---

## 7. Install now / later / never

**Now:** nothing new. The vault, its folders, its formatting, and `git` are already the system.
Add only `.quests/` (or wherever the quest state lives) and a schema file when you get to it.

**Later, when it hurts:** the index; reports; a web app; Immich for media; Oxigraph if you want
schema *enforcement*.

**Never:** a wiki; a browser-based editing surface as your primary surface; a graph database as
source of truth; a sync server *for writing*.

---

## 8. The schema (additive, optional, the only real work)

Not a reorganisation. A convention for *new or touched* notes.

```yaml
# .vault/schema.yaml (excerpt) — describes, it does not impose
types:
  item:
    required: [name, kind, where, added]
    properties:
      name:   {type: string}
      kind:   {type: enum, values: [tool, consumable, device, part, other]}
      where:  {type: link}
      added:  {type: date}
      warranty_until: {type: date, optional: true}
      receipt: {type: asset, optional: true}
  idea:
    required: [title, captured]
    properties:
      title:    {type: string}
      status:   {type: enum, values: [seed, exploring, parked, done]}
      captured: {type: date}
```

A conforming note, in Obsidian's own dialect:

```markdown
---
type: item
name: Cordless drill
kind: tool
where: "[[Shed]]"
added: 2024-03-11
warranty_until: 2028-03-11
receipt: "[[assets/2024-03-11-receipt.jpg]]"
---

Bought at the hardware place on the corner. Spare batteries in the top drawer.
```

**Six to ten types is enough.** The temptation is twenty. Don't.

---

## 9. Voice and mobile

Herdr mobile already provides on-device dictation (Whisper/Parakeet, downloaded once) and photo
attach that types the path for the agent, over SSH to your machine. That is a capture pipeline
that already exists.

| Need | Tool | Notes |
|---|---|---|
| Voice capture, phone | herdr mobile compose | On-device STT, no cloud, no new app |
| Voice capture, desktop | local faster-whisper dictation (`whisper-local`, MIT) | Hotkey → text at cursor, into any pane |
| Long recordings | faster-whisper in a behavior | Watch an inbox folder, write `transcript.md` |
| Reading on phone/tablet | Obsidian mobile, or Markor (F-Droid) | The "second copy" window — read and capture |
| Photos from phone | herdr mobile photo attach | Agent moves file to assets, updates the note |

**The shift that matters:** voice produces *intent*, not structure. You talk; a verb fills the
form. A wiki form could never do that, and it's the main reason this system is worth having.

---

## 10. Risks, one line each

1. **Two copies** (phone sync) → read/capture on mobile, edit on desktop.
2. **Window lock-in** → keep the format plain; the moment a window needs a proprietary format, drop it.
3. **Schema rot** → additive schema + a drift report; don't reorganise to fix it.
4. **Over-engineering** → every new moving part must remove a repeated manual act.
5. **Learning debt** → this is the real risk, and it has its own tool (§12).

---

## 11. The web UI (eventually, as a swamp app)

swamp already has this: `swamp app init @you/vault` scaffolds a React app served by the local
dashboard at `/apps/<name>`, behind the dashboard's sign-in, in a sandboxed iframe. It reaches
swamp only through declared capabilities.

```yaml
# app.yaml
name: "@you/vault-browser"
title: Vault
entry: dist/index.html
bridge: 1
platform: "1.12"
capabilities: [data:read, files:read]   # read data + repo files; no write
run: []                                  # or workflows it may start
methods:
  - type: "@you/vault"                   # a vault behavior
    methods: [capture, file, reindex]    # only these may run
```

Why this fits the architecture rather than violating it:

- It is **local**, not a hosted site: `swamp dashboard`. Not a browser-based wiki, an app on your own
  machine.
- **React is bundled by swamp**, along with the SDK, a UI kit and **d3** — graph views come cheap.
- **`files:read` + `useRepoFile`** means it can read vault files directly.
- **`microphone` + `useAudioRecorder`** (platform 1.7) means voice capture works in the web app too.
- Writes go through **named behavior methods only** — so the app can't invent its own data model,
  and every write is a versioned, tested behavior rather than an untracked edit.

Good first app: a **query/browse view** — recent notes, orphans, warranty report, a link graph, and
"ask the index". Bad first app: a Markdown editor. You already have three better ones.

## 12. The quest app (the answer to "using Obsidian poorly")

`swamp quest` already exists and is a good model: tiers, XP, progress bars, "what treasures are
there yet to discover?". Swap in *Obsidian features* as the treasures.

**What it is:** a swamp app plus one behavior. The behavior scans the vault and emits data; the app
renders tiers and XP; each deed names the Obsidian feature it teaches and the exact steps.

**Deed shape:**

```yaml
id: properties-1
title: Give ten notes a type
teaches: [YAML frontmatter, properties panel, typed notes]
xp: 150
tier: 1
detect: frontmatter has a `type:` key          # a real query over the vault
verify: count >= 10                            # progress you cannot self-report
hint: Cmd-P → "properties" → add, or edit the frontmatter directly
```

**Why this works where a tutorial doesn't:** the tutorial teaches features you never use; the quest
only fires on work you already have. Detection is verification, so progress can't be faked and the
app can't lie to you. And it converts "learn Obsidian" from a vague intention into a countable
number.

**Seed deeds** (all detectable from files, all real features):

| Tier | Deed | Teaches |
|---|---|---|
| 1 | Give ten notes a `type:` property | Frontmatter properties |
| 1 | Add aliases to five notes | Aliases / search by alternate name |
| 1 | Convert five flat tags to nested tags | Tag hierarchy |
| 2 | Make a template, use it three times | Templates |
| 2 | One query that answers a question you actually have (Dataview or Bases) | Querying |
| 2 | Embed one note's block in a second note | `![[ ]]` transclusion |
| 3 | Link to a specific block, not a page | `^block-ids` |
| 3 | Convert three "Note:" paragraphs to callouts | Callouts |
| 3 | One Canvas linking ten notes | Canvas |
| 4 | Find and fix five orphans | Graph view, backlinks |
| 4 | One search you save as a bookmark | Saved searches |
| 5 | A daily note that runs for a week | Periodic notes, streaks |

Add a `--full`-style view (all deeds, including unfinished), the same as `swamp quest`, and the
same XP/tier feeling — because that model is already proven on you.

**Scope discipline:** the quest app is v1 of the whole project. It needs no schema, no index, no
migration — only a behavior that reads the vault and an app that renders it. Everything else in
this document can wait.

---

## 13. First week

| Day | Do | Done when |
|---|---|---|
| 1 | `swamp behavior type search` / `swamp extension search` for a file/vault behavior | You know what exists |
| 1 | Write the scan behavior: walk the vault, emit per-note facts | `swamp behavior run` prints them |
| 2 | Turn 6 facts into 6 deeds with `detect`/`verify` | You can see your own gaps |
| 3 | `swamp app init @you/vault-quests`, render tiers + XP | Running locally in the dashboard |
| 4 | Use it. Fix the deed that fires wrongly | The numbers feel honest |
| 5 | Add the `report` verb: write a weekly file into the vault | A note appears you didn't write |
| 6–7 | Use it. Write down friction | You know what to build next |

Deferred until the quest app is boring: schema, index, Immich, web browse app, graph databases.

---

## Appendix A — TWiki/Foswiki concept mapping

| Old concept | Modern equivalent | Where it lives here |
|---|---|---|
| `Web.Topic` | Note with a stable path | existing folder layout |
| TWikiForms / DataForms | YAML frontmatter (+ optional schema) | §8 |
| `%SEARCH{}%` / FormattedSearch | Index SQL / Dataview / Basis / agent | §5.3 |
| RCS revisions | `git log`, `git diff` | §5.2 |
| Attachments | assets folder + a property pointing at it | note convention |
| Plugins | swamp behaviors (external, versioned, tested) | `extensions/` |
| ACLs | Filesystem + repo permissions | not solved; accepted |
| Macros in page | An agent, or a report generator | §6 |

## Appendix B — What was rejected, and the one-line reason

| Rejected | Reason |
|---|---|
| XWiki / Foswiki / Tiki / SMW / Wikibase | Right features, wrong paradigm (browser pages) |
| Anytype / AppFlowy / AFFiNE / SiYuan | Store behind an API + a UX you'd have to like |
| Karakeep / Linkwarden as primary | Excellent inboxes, but silos |
| Neo4j / SurrealDB / TerminusDB / ArcadeDB | Answers a question not yet asked; ops cost now |
| NocoDB / Baserow / Teable | Fine for inventory; wrong for prose and links |
| Immich / PhotoPrism | Keep for media only — deferred, not rejected |
| Homebox / Grocy / Vikunja | Separate islands; properties on notes cover this at this scale |
| Khoj / Cognee / Graphiti | Premature; revisit once the vault is queryable |
| A single-writer "clerk" | Unnecessary at one person's edit rate; git is the real safety net |

## Appendix C — Where this connects to work in this repo

- Verbs are swamp extensions: one method, one purpose, tested, versioned.
- `swamp extension search` and `swamp behavior type search` **first** — an existing behavior may
  cover it, making the integration configuration rather than code.
- Apps and quests are `app.yaml` + React, served by `swamp dashboard`, writes only through named
  methods.
- The same pattern appears in herdr-app: plain files as truth, a small core, agents taught by an
  `AGENTS.md`, thin clients over SSH. Vault behaviors should feel like herdr mods.
