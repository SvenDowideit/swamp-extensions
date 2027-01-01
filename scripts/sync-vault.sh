#!/usr/bin/env bash
# Mirror the Obsidian vault from x1yoga so a survey scores the real thing.
#
# The extension has to read a local directory: it runs where swamp runs. If the
# vault lives on another machine, this keeps a mirror close to real time. It is
# read-only in both directions — nothing here writes to x1yoga — and it runs
# before a survey, so the score reflects what the person has actually done.
#
# Run it by hand, or on a timer (preferably as a systemd user unit managed by
# @svendowideit/systemd-service, not a hand-written one):
#
#     */10 * * * *  ~/src/swamp-extensions/scripts/sync-vault.sh
set -euo pipefail

host="${VAULT_HOST:-x1yoga}"
remote="${VAULT_REMOTE:-/home/sven/src/obsidian/obsidian/}"
local="${VAULT_MIRROR:-$HOME/vaults/x1yoga-obsidian/}"

mkdir -p "$local"
# --delete keeps the mirror honest when a note is removed or renamed. The report
# note and the activity test file are ours, not the vault's, so they stay.
rsync -a --delete \
  --exclude='.trash/' \
  --exclude='Quest log.md' \
  --exclude='activity-proof.md' \
  "$host:$remote" "$local"

notes=$(find "$local" -name '*.md' -not -path '*/.obsidian/*' -not -path '*/.trash/*' | wc -l)
echo "mirrored $notes notes from $host into $local"
