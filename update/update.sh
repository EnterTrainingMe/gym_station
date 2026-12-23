#!/usr/bin/env bash
# Installs the release the station asked for (data/update-request). Run as root by gym-station-update.path, outside
# Docker. A release that does not answer /ping with its version is rolled back.
set -euo pipefail
cd "$(dirname "$0")/.."

IMAGE=ghcr.io/entertrainingme/gym-station
REQUEST=data/update-request
[ -f "$REQUEST" ] || exit 0
version=$(head -c 32 "$REQUEST" | tr -d '[:space:]')
rm -f "$REQUEST"
# The container wrote this file: accept a release number and nothing else.
[[ $version =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "refused: bad version" >&2; exit 1; }

port=$(sed -n 's/^PORT=//p' .env 2>/dev/null || true)

# mktemp + mv: never write through a link someone left in data/.
state() {
  local tmp
  tmp=$(mktemp data/.state.XXXXXX)
  printf '{"state":"%s","version":"%s","at":%s000}\n' "$1" "$version" "$(date +%s)" >"$tmp"
  chmod 644 "$tmp"
  mv "$tmp" data/update-state.json
}

answers() { # $1 = text /ping must contain
  for _ in $(seq "${PING_TRIES:-30}"); do
    curl -fsS -m 2 "http://localhost:${port:-8090}/ping" 2>/dev/null | grep -qF "$1" && return 0
    sleep "${PING_WAIT:-2}"
  done
  return 1
}

# A release is about 1 GB: only the one running, the one before and the one asked for stay on the card. A full card stops
# the sessions. The older ones can still be pulled.
prune() {
  local keep ref id
  keep=$(docker image inspect -f '{{.Id}}' "$IMAGE:current" "$IMAGE:previous" "$IMAGE:$version" 2>/dev/null || true)
  docker images --no-trunc --format '{{.Repository}}:{{.Tag}} {{.ID}}' "$IMAGE" | while read -r ref id; do
    grep -qxF "$id" <<<"$keep" || docker rmi "$ref" >/dev/null || true
  done
  docker image prune -f >/dev/null || true
}

run() { docker compose up -d --no-build station; }

# The release running now: rollback.sh goes back to it (a hand-built "dev" has no image to go back to).
before=$(curl -fsS -m 2 "http://localhost:${port:-8090}/ping" 2>/dev/null | sed -n 's/.*"version":"\([^"]*\)".*/\1/p' || true)

state installing
prune # before the download: a full card would refuse it
# Going back to the release before works offline: its image is still here.
docker pull "$IMAGE:$version" || docker image inspect "$IMAGE:$version" >/dev/null 2>&1 || { state failed; exit 1; }
docker tag "$IMAGE:current" "$IMAGE:previous"
docker tag "$IMAGE:$version" "$IMAGE:current"

if run && answers "\"version\":\"$version\""; then
  state ok
  if [[ $before =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ && $before != "$version" ]]; then echo "$before" >data/previous-version; fi
  prune
else
  echo "$version did not start, going back to the previous one" >&2
  docker tag "$IMAGE:previous" "$IMAGE:current"
  run
  answers '"gym-station"' || echo "the previous version does not answer either" >&2
  state failed
  exit 1
fi
