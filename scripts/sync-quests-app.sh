#!/usr/bin/env bash
# Copy the Obsidian quests app into the folder the dashboard serves it from, then
# build it there.
#
# The app's home is its extension (extensions/models/obsidian-quests/apps/quests-app)
# so it ships with the behaviours and workflows it belongs to. `swamp app dev` and
# the dashboard, however, only look at <repo>/extensions/apps/<name>. This script is
# the bridge: it mirrors the app there and runs the build, so a local dashboard shows
# the same bundle the extension would publish.
#
# The mirrored copy is gitignored and is never edited: change the source, re-run this.
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
src="$repo/extensions/models/obsidian-quests/apps/quests-app"
dst="$repo/extensions/apps/obsidian-quests-app"

if [ ! -d "$src" ]; then
  echo "missing app source: $src" >&2
  exit 1
fi

mkdir -p "$repo/extensions/apps"
# Keep the copied node_modules when it exists: reinstalling on every sync is slow
# and the lockfile has not changed.
rm -rf "$dst"
mkdir -p "$dst"
# Copy without dist/: Tailwind scans the project directory, so a stale bundle
# would be scanned and inflate the next build's CSS.
(cd "$src" && tar -cf - --exclude=./dist --exclude=./.swamp-platform .) | (cd "$dst" && tar -xf -)

cd "$repo"
SWAMP_REPO_DIR="$repo" swamp app build "$dst"

# Approval is separate from building and is what makes the app run: an
# unapproved app stays `pending` (or shows only via a running `swamp app dev`,
# which registers a dev URL that vanishes with the dev server).
SWAMP_REPO_DIR="$repo" swamp app approve @svendowideit/obsidian-quests-app -y

echo
echo "Serving from $dst"
echo "Open the dashboard and choose 'Obsidian quests':"
echo "  cd $repo && SWAMP_REPO_DIR=$repo swamp dashboard"
