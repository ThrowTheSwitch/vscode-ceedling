#!/usr/bin/env bash
# Stamps a Git tag's version into package.json and the package-lock.json beside it.
#
# Usage: stamp_extension_version.sh <tag> <package.json path>
#
#   <tag>               Git tag, e.g. v2.1.0 or v2.1.0-pre.1
#   <package.json path> Path to the package.json to stamp in place
#
# Exits 0 on success. Exits 1 if the tag isn't v followed by a semantic version, if package.json
# is missing, or if either file doesn't carry the version afterward.
#
# Modeled on Ceedling's stamp_gem_version.sh. package.json holds the next release's version with a
# -dev suffix, e.g. 2.2.0-dev, everywhere except here, so a published .vsix is the only build that
# reports a release's version. In semver order, 2.2.0-dev < 2.2.0-pre.1 < 2.2.0.
#
# Tag-to-version conversion keeps the prerelease suffix as semver writes it:
#   v2.1.0-pre.1  →  2.1.0-pre.1  (VS Code installs it from a .vsix; the Marketplace refuses it)
#   v2.1.0        →  2.1.0
#
# npm version rewrites both files, and reports an invalid version itself. Each file is still
# verified afterward, so a stamp that silently missed a file can't publish the -dev version.
#
# Local testing example, from the repository root:
#   bash .github/workflows/stamp_extension_version.sh v2.1.0-pre.1 package.json && git diff --stat && git checkout package.json package-lock.json
set -euo pipefail

TAG="${1:?usage: stamp_extension_version.sh <tag> <package.json path>}"
PACKAGE_JSON="${2:?usage: stamp_extension_version.sh <tag> <package.json path>}"

if [ ! -f "$PACKAGE_JSON" ]; then
    echo "error: package.json not found at '${PACKAGE_JSON}'." >&2
    exit 1
fi

if [[ ! "$TAG" =~ ^v[0-9] ]]; then
    echo "error: tag '${TAG}' isn't v followed by a version, e.g. v2.1.0 or v2.1.0-pre.1." >&2
    exit 1
fi
VERSION="${TAG#v}"

DIRECTORY="$(cd "$(dirname "$PACKAGE_JSON")" && pwd)"
(cd "$DIRECTORY" && npm version "$VERSION" --no-git-tag-version --allow-same-version >/dev/null)

for FILE in package.json package-lock.json; do
    STAMPED="$(node -p "const p = require(process.argv[1]); p.version + (p.packages ? ' ' + p.packages[''].version : '')" "${DIRECTORY}/${FILE}")"
    for FOUND in $STAMPED; do
        if [ "$FOUND" != "$VERSION" ]; then
            echo "error: ${FILE} carries version '${FOUND}' after stamping '${VERSION}'." >&2
            exit 1
        fi
    done
done

echo "Stamped extension version: ${VERSION}"
