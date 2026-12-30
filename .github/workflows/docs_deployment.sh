#!/usr/bin/env bash
# Decides where a release or prerelease tag publishes the documentation site. Adapted from
# Ceedling's script of the same name.
#
# Usage: docs_deployment.sh <tag>
#
# It reads the repository's tags with `git tag`, or from the TAGS environment variable, one per
# line, when that is set.
#
# Prints key=value lines for $GITHUB_OUTPUT:
#   deploy   true or false
#   recipe   the just recipe that deploys, e.g. docs-deploy-latest, or nothing
#   version  the site version, always <major>.<minor>.0
#   reason   one line saying why, for the job's log
#
# The site keeps one version per minor release, which each patch release replaces.
#   - A release publishes its minor release's version. It takes `latest` unless a newer minor is
#     released, so a patch to an older line never does.
#   - An x.y.0 prerelease publishes with the prerelease banner until any x.y release exists. After
#     that, prereleases publish nothing, which keeps the release's documentation in place.
#
# Exits 0 with a decision, and 1 for a tag that is neither a release nor a prerelease.
set -euo pipefail

TAG="${1:?usage: docs_deployment.sh <tag>}"

if ! [[ "$TAG" =~ ^v([0-9]+)\.([0-9]+)\.([0-9]+)(-(pre|beta|alpha)\.[0-9]+)?$ ]]; then
    echo "error: '${TAG}' is neither a release tag (v2.1.0) nor a prerelease tag (v2.1.0-pre.1, -beta.1, -alpha.1)" >&2
    exit 1
fi
MAJOR="${BASH_REMATCH[1]}"
MINOR="${BASH_REMATCH[2]}"
PATCH="${BASH_REMATCH[3]}"
PRERELEASE="${BASH_REMATCH[4]:-}"

# Each release tag as "<major> <minor>". Prerelease tags don't count as releases.
RELEASED="$(printf '%s\n' "${TAGS-$(git tag --list 'v*')}" | sed -nE 's/^v([0-9]+)\.([0-9]+)\.[0-9]+$/\1 \2/p')"

decide() {
    echo "deploy=$1"
    echo "recipe=$2"
    echo "version=${MAJOR}.${MINOR}.0"
    echo "reason=$3"
}

if [ -n "$PRERELEASE" ]; then
    if grep -qx "${MAJOR} ${MINOR}" <<< "$RELEASED"; then
        decide false '' "${MAJOR}.${MINOR} is released, so its documentation stays the release's"
    elif [ "$PATCH" != 0 ]; then
        decide false '' "only an x.y.0 prerelease publishes documentation before its release"
    else
        decide true docs-deploy-prerelease "${TAG} is a prerelease of unreleased ${MAJOR}.${MINOR}"
    fi
    exit 0
fi

NEWER="$(awk -v major="$MAJOR" -v minor="$MINOR" '$1 > major || ($1 == major && $2 > minor)' <<< "$RELEASED")"
if [ -z "$NEWER" ]; then
    decide true docs-deploy-latest "${TAG} is a release of the newest minor"
else
    decide true docs-deploy "${TAG} is a release, and a newer minor is already released"
fi
