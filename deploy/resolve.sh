#!/usr/bin/env bash
set -euo pipefail
repo=$(printf '%s' "$GITHUB_REPOSITORY" | tr '[:upper:]' '[:lower:]')
tag=${VERSION:-sha-$GITHUB_SHA}
tag=${tag#v}
[[ $repo =~ ^[a-z0-9_.-]+/[a-z0-9_.-]+$ ]] || exit 1
[[ $tag =~ ^([0-9]+\.[0-9]+\.[0-9]+|sha-[a-f0-9]{40})$ ]] || {
  echo "Expected a release version or sha-<40 hex>" >&2
  exit 1
}
token=$(curl -fsS --retry 3 --max-time 20 "https://ghcr.io/token?service=ghcr.io&scope=repository:$repo:pull" | jq -er .token)
headers=$(curl -fsSI --retry 3 --max-time 20 -H "Authorization: Bearer $token" \
  -H 'Accept: application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json' \
  "https://ghcr.io/v2/$repo/manifests/$tag")
digest=$(awk 'tolower($1)=="docker-content-digest:" {sub(/\r$/,"",$2); print $2}' <<< "$headers")
[[ $digest =~ ^sha256:[a-f0-9]{64}$ && $digest == "${EXPECTED:-$digest}" ]] || {
  echo "Missing or unexpected registry digest" >&2
  exit 1
}
echo "ghcr.io/$repo:$tag@$digest"
