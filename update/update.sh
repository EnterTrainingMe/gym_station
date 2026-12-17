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

run() { docker compose up -d --no-build station; }

# The release running now: rollback.sh goes back to it (a hand-built "dev" has no image to go back to).
before=$(curl -fsS -m 2 "http://localhost:${port:-8090}/ping" 2>/dev/null | sed -n 's/.*"version":"\([^"]*\)".*/\1/p' || true)

state installing
# Going back to a release this Pi already ran works offline: its image is still here (only dangling layers are pruned).
docker pull "$IMAGE:$version" || docker image inspect "$IMAGE:$version" >/dev/null 2>&1 || { state failed; exit 1; }
docker tag "$IMAGE:current" "$IMAGE:previous"
docker tag "$IMAGE:$version" "$IMAGE:current"

if run && answers "\"version\":\"$version\""; then
  state ok
  if [[ $before =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ && $before != "$version" ]]; then echo "$before" >data/previous-version; fi
  docker image prune -f >/dev/null || true
else
  echo "$version did not start, going back to the previous one" >&2
  docker tag "$IMAGE:previous" "$IMAGE:current"
  run
  answers '"gym-station"' || echo "the previous version does not answer either" >&2
  state failed
  exit 1
fi
