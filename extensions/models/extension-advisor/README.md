# @svendowideit/extension-advisor

Turns a swamp source checkout into an evidence-backed change report, and asks a
local model to write, per capability, what a user can now do and why they would
reach for it.

## What it does

- **`ensureSource`** keeps its own shallow mirror of the swamp repository at
  `~/.swamp/extension-advisor/swamp-mirror` (fetch + `reset --hard origin/main`).
  It never reads a working checkout you also use.
- **`changes`** reads commits since a date or the last N releases, groups them
  by kind and by capability atom.
- **`conceptHistory`** groups the same commits by the *concept* their changed
  files belong to (17 concepts derived from swamp's own `design/primitives`,
  `design/surfaces`, `design/enablers`, `src/domain` and `packages`), and
  reports which parts of each concept moved, when.
- **`summarise`** builds the evidence for each capability — changed files,
  exported symbols, the command's flags, the file header, the manual page — and
  the prompt that asks a model for a title, a situation and two or three lines.
- **`ingest`** parses the model's reply, rejects anything that names code or
  repeats itself, and merges the accepted entries into `summaries`.
- **`webhookHistory`** walks one surface's whole history.
- **`weekly`** reads the structure of a Last Week in Swamp issue.

The bundled app `@svendowideit/extension-advisor-app` renders the result.

## Install

```sh
swamp extension pull @svendowideit/extension-advisor
```

## Configuration

Global arguments (set at creation with `--global-arg`, or per call with
`--input`):

| argument | default | meaning |
| --- | --- | --- |
| `mirrorDir` | `~/.swamp/extension-advisor/swamp-mirror` | the mirror this extension clones and resets |
| `remoteUrl` | `https://github.com/swamp-club/swamp` | repository it mirrors |
| `branch` | `HEAD` | ref read by every analysis method |

## Examples

```sh
# Clone or refresh the mirror. Every analysis method fails without it.
swamp behavior run @svendowideit/extension-advisor ensureSource advisor

# What changed since a date, grouped by the concept the files belong to.
swamp behavior run @svendowideit/extension-advisor conceptHistory \
  advisor --input since=2026-06-16

# Evidence and prompt for the next unwritten capabilities.
swamp behavior run @svendowideit/extension-advisor summarise \
  advisor --input since=2026-06-16 --input maxItems=16

# Hand a model's reply back for validation: accepted notes merge into
# `summaries`, a rejected one is listed in `summaries.unwritable`.
swamp behavior run @svendowideit/extension-advisor ingest advisor \
  --input-data text=reply.txt

# One surface's entire history.
swamp behavior run @svendowideit/extension-advisor \
  webhookHistory advisor
```

The workflow `@svendowideit/extension-advisor-refresh` chains ensureSource →
conceptHistory →
summarise → the model → ingest, and is intended to run on a serve schedule.

## Upgrade

This extension installs nothing on the host, so the code is the whole upgrade:
`ensureSource` resets the mirror in place, and written notes are kept.

```sh
# Pull the new version, then rebuild the mirror in place.
swamp extension update @svendowideit/extension-advisor
swamp behavior run @svendowideit/extension-advisor ensureSource advisor
```

The refresh workflow is idempotent — re-ingesting its own reply changes
nothing — so a run after an upgrade resumes where the last one stopped.

## Details

| model | method | resource written |
| --- | --- | --- |
| extension_advisor.ts | `ensureSource` | `source` |
| | `changes` | `changes` |
| | `conceptHistory` | `conceptHistory` |
| | `summarise` | `summaryPrompt` |
| | `ingest` | `summaries` |
| | `webhookHistory` | `webhook` |
| | `weekly` | `weekly` |

`summarise` selects the *newest* unwritten capabilities by default; pass
`fromEnd=true` to work the oldest, so a manual run and a scheduled run can close
in from opposite ends. Items already rejected twice are listed in
`summaries.unwritable` and skipped.

## Limits

- The mirror window is whatever `since` you pass; nothing is incremental.
- Phrases and groupings come from changed files, not from understanding. A
  capability whose evidence is a filename alone produces a thin note.
- The model call is one request at a time: swamp's behaviour lock serialises
  concurrent runs, so parallel lanes must live inside a single method.

