# Adversarial review — `@svendowideit/obsidian-quests`

**Reviewed:** 2026-12-31 · **Releases reviewed:** `2026.12.31.1`, `2026.12.31.2`
**Method:** a fresh-context reviewer agent (`pi -p`, separate context, read-only) was given
the extension, the 15 review dimensions and the author's claims, and told to argue the
extension should not be published. Findings were then fixed and re-verified.

The content-hash-bound report that `swamp extension push` checks is written per release under
`$TMPDIR/swamp-extension-review/`; this file is the durable record of the same review.

## Verdict

Published with **11 pass, 4 issue, 1 na**. The four issues are residual and documented below;
none of them risks silent data loss after the fixes.

## Blockers the review found (all fixed)

| # | Finding | Fix |
|---|---|---|
| 1 | **The bundled workflow did not pass `vaultModel`.** `log` fell back to a model named `obsidian-vault`, so a run with `--input vaultModel=my-vault` surveyed one vault and wrote into another. | The workflow passes it. |
| 2 | **`survey` scored the published log note.** Only `log` excluded it, so the app's Re-survey disagreed with the note: the log's own `![[…]]` and `^block` references inflated `structure-embed` and `refs-block-ref`. The headline invariant was false. | Any note carrying the managed marker is excluded in `evaluate`, so every method agrees. |
| 3 | **Three silent-empty read paths fed an `overwrite: true` write.** A read that succeeded but returned no resource, or no `readResource`, or non-string content returned `""` — which `log` then treated as "note absent" and wrote over, replacing the user's note with the managed block. | Each now throws; the extension refuses to write over content it could not read. |
| 4 | **`noteAbsentFromReadError` matched too much**, so "method 'read' not found" and "command not found" counted as an absent note. | Narrowed to note/file/path-not-found shapes. |
| 5 | **A lost end marker grew the note forever**: `mergeManagedSection` appended a new block whenever either marker was missing. | An unterminated block is replaced from its opening marker. |
| 6 | **Mechanical: truncation was silent.** The evidence cap was reported, but the file cap and `maxNotes` were not, and symlinks were dropped without being counted. | `truncated` and `excludedReports` are reported; symlinks and unreadable directories are counted in `skipped`; `survey` warns. |
| 7 | **Mechanical: `LogSchema.written` was a constant** (`true`), because the failure path throws. | Replaced with `changed` + `dryRun`. |
| 8 | **`catalogue` hid the parameters it exists to review** — no `pattern`, `key`, `value`, `days`, `percent`, and no `deedsPath`. | All exposed. |
| 9 | **Docs contradicted the code**: "thirty-odd deeds" for twelve; a "byte-for-byte" example whose drift test never compared hints; a documented `paths:` block that was never implemented; "50 tests" for 66; a `%SEARCH%` placeholder shipped into the user's note. | Corrected; the drift test now compares hints too. |
| 10 | **Deed titles contradicted thresholds** ("ten notes on a canvas" at threshold 1; "orphans down to twenty" as a percentage). | Renamed. |

## Hardening added

- **Percentages compare exactly** (10.4% fails a `≤10` bound) and a percentage deed can no
  longer be earned by an empty vault.
- **`link key` NFC normalisation**, so macOS's decomposed filenames match their own wikilinks.
- **Self-links no longer clear orphan status**; frontmatter wikilinks now count as links.
- **`__proto__`/`constructor`/`prototype` frontmatter keys are skipped**, so a note cannot
  retarget the parser's object.
- **A present-but-empty property is not a typed note** (`type:` alone does not satisfy
  "give ten notes a type").
- **`clean`** removes the managed block and keeps the prose — the way out after trying it.
- **`log --dryRun`** previews without writing, and `log` refuses any target that is not `.md`.
- **Closed vocabularies**: `check`, `comparator` and `vaultRootSource` are enums; the catalogue
  reader rejects an unknown check, comparator or non-numeric threshold instead of casting.
- **`evaluate` is deterministic**: `note.touchedSince` reads `scan.now` rather than `Date.now()`.
- **The app's Re-survey** targets the model that wrote the survey on screen, not the first
  record in the reply.

## Residual issues (accepted, documented)

1. **idempotency-resilience** — `log` is read-modify-write with no mtime guard, so an edit or a
   sync landing between the read and the write is lost. Accepted for a single-user vault.
2. **resource-management** — `log` replaces the target note with `overwrite: true` and keeps no
   backup, and does not require the note to be one it owns. Confinement comes from
   `@magistr/obsidian/vault`; a typo such as `--input file=Daily/2026-12-31.md` still injects the
   block into that note.
3. **preflight-checks** — `deedsPath` is read from wherever it is pointed. A deeds file is
   trusted input, in the same class as a shell script; documented rather than restricted,
   because pointing at your own file is the feature.
4. **data-access** — `body.regex` is an arbitrary pattern from the catalogue, so a
   catastrophic-backtracking pattern in your own deeds file can be slow. Documented.

## Test coverage added by the review

The published-log-never-scores-itself invariant, `log` refusing a non-`.md` target, `log`
refusing a resource-less read, a lost end marker not growing the note, `clean` keeping prose and
respecting `dryRun`, an empty property value, a self-link, frontmatter links, the `__proto__`
guard, and exact percentage comparison. 66 behaviour tests and 14 app tests.
