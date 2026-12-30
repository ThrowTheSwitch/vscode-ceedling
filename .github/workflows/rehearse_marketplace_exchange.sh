#!/usr/bin/env bash
# Rehearses the Marketplace's trusted publishing exchange without publishing anything.
#
# Usage: rehearse_marketplace_exchange.sh <publisher>
#
# It makes the same two requests `vsce publish --oidc` makes before it uploads. It asks GitHub
# Actions for an OIDC token whose audience is the Marketplace, then trades that token at the
# Marketplace for a short-lived publishing credential. Both secrets are masked in the log before
# anything else prints, and the credential is discarded unused.
#
# Exits 0 when the Marketplace issues a credential. Exits 1 when a request fails, naming the
# request. A refusal also shows the Marketplace's reason. A response that should carry a secret
# but doesn't is never printed, in case it carries one under another name.
#
# The job needs `permissions: id-token: write`. It must also match a Trusted Publishing policy on
# the publisher, which names the repository, the workflow file, and the environment.
set -euo pipefail

PUBLISHER="${1:?usage: rehearse_marketplace_exchange.sh <publisher>}"

# The values vsce's src/oidc.ts uses (vsce 4.1.1).
AUDIENCE='marketplace.visualstudio.com'
EXCHANGE_URL='https://marketplace.visualstudio.com/_apis/gallery/token?api-version=7.2-preview.1'

if [ -z "${ACTIONS_ID_TOKEN_REQUEST_URL:-}" ] || [ -z "${ACTIONS_ID_TOKEN_REQUEST_TOKEN:-}" ]; then
    echo "error: GitHub Actions provided no OIDC token request. Add \`permissions: id-token: write\` to the job." >&2
    exit 1
fi

RESPONSE="$(mktemp)"
trap 'rm -f "$RESPONSE"' EXIT

# One field of the JSON response, or nothing when it is absent or the response isn't JSON.
field() {
    node -e 'try { const v = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))[process.argv[2]]; if (typeof v === "string") process.stdout.write(v); } catch {}' "$RESPONSE" "$1"
}

if ! STATUS="$(curl -sS --max-time 60 -o "$RESPONSE" -w '%{http_code}' \
    -H 'Accept: application/json' \
    -H "Authorization: Bearer ${ACTIONS_ID_TOKEN_REQUEST_TOKEN}" \
    "${ACTIONS_ID_TOKEN_REQUEST_URL}&audience=${AUDIENCE}")"; then
    echo "error: the GitHub Actions OIDC token request failed to connect." >&2
    exit 1
fi
OIDC_TOKEN="$(field value)"
if [ -n "$OIDC_TOKEN" ]; then
    echo "::add-mask::${OIDC_TOKEN}"
fi
if [ "$STATUS" != 200 ]; then
    echo "error: the GitHub Actions OIDC token request failed with HTTP ${STATUS}." >&2
    exit 1
fi
if [ -z "$OIDC_TOKEN" ]; then
    echo "error: the GitHub Actions OIDC token request returned no token." >&2
    exit 1
fi

if ! STATUS="$(curl -sS --max-time 60 -o "$RESPONSE" -w '%{http_code}' -X POST \
    -H 'Accept: application/json' \
    -H "Authorization: FederatedToken ${OIDC_TOKEN}" \
    -H 'Content-Type: application/json' \
    -H 'User-Agent: vsce' \
    --data "{\"publisherName\":\"${PUBLISHER}\"}" \
    "$EXCHANGE_URL")"; then
    echo "error: the Marketplace exchange failed to connect." >&2
    exit 1
fi
CREDENTIAL="$(field credential)"
if [ -n "$CREDENTIAL" ]; then
    echo "::add-mask::${CREDENTIAL}"
fi
if [ "$STATUS" != 200 ]; then
    echo "error: the Marketplace refused the exchange for publisher '${PUBLISHER}' with HTTP ${STATUS}:" >&2
    head -c 500 "$RESPONSE" >&2
    echo >&2
    exit 1
fi
if [ -z "$CREDENTIAL" ]; then
    echo "error: the Marketplace exchange for publisher '${PUBLISHER}' returned no credential." >&2
    exit 1
fi

echo "The Marketplace issued a publishing credential for '${PUBLISHER}'. It was discarded unused."
