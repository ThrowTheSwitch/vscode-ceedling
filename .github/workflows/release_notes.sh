#!/usr/bin/env bash
# Writes a tag's release notes from CHANGELOG.md, choosing the section by the kind of tag.
#
# Usage: release_notes.sh <tag> <changelog_path> <output_path>
#
#   <tag>            Git tag, e.g. v2.1.0 or v2.1.0-pre.1
#   <changelog_path> Path to the CHANGELOG.md file
#   <output_path>    Path to write the release notes into
#
# A release's notes are its version's section. A release tag without one exits 2, before anything
# is published: the version is untouched in package.json, so this section is what ties a tag to
# the release prepared for it.
#
# A prerelease's notes are its version's section when the release is prepared already. Otherwise,
# they are the [Unreleased] section, where its changes still sit. Without either, it exits 1, and
# the workflow publishes GitHub's generated notes instead.
#
# Exits 0 with the notes written to <output_path>.
set -euo pipefail

TAG="${1:?usage: release_notes.sh <tag> <changelog_path> <output_path>}"
CHANGELOG="${2:?usage: release_notes.sh <tag> <changelog_path> <output_path>}"
OUTPUT_FILE="${3:?usage: release_notes.sh <tag> <changelog_path> <output_path>}"

EXTRACT="$(dirname "$0")/extract_changelog.sh"

# Strips the leading v and any prerelease suffix, e.g. v2.1.0-pre.1 → 2.1.0.
SEMVER="${TAG#v}"
SEMVER="${SEMVER%%-*}"

if bash "$EXTRACT" "$SEMVER" "$CHANGELOG" "$OUTPUT_FILE"; then
    exit 0
fi

if [[ "$TAG" != *-* ]]; then
    echo "error: release ${TAG} has no '# [${SEMVER}]' section in ${CHANGELOG}." >&2
    echo "Rename its [Unreleased] section to '# [${SEMVER}] — <date>', then tag that commit." >&2
    exit 2
fi

if bash "$EXTRACT" Unreleased "$CHANGELOG" "$OUTPUT_FILE"; then
    exit 0
fi

exit 1
