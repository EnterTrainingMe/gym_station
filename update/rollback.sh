#!/usr/bin/env bash
# Goes back to an older release, from the Pi's shell: works even when the station's own page or API is broken.
#   sudo ./update/rollback.sh            the release that ran before the last update (data/previous-version)
#   sudo ./update/rollback.sh v1.2.0     any release (its image is pulled, or reused if this Pi already ran it)
# The phone's "Other versions" menu does the same through the station.
set -euo pipefail
cd "$(dirname "$0")/.."
version=${1:-$(cat data/previous-version 2>/dev/null || true)}
[[ $version =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "usage: sudo ./update/rollback.sh vX.Y.Z (no previous version recorded yet)" >&2; exit 1; }
printf '%s' "$version" >data/update-request
# The path unit starts the updater by itself; starting it here makes it immediate and does not depend on the unit being active.
systemctl start gym-station-update.service
echo "Going back to $version, see data/update-state.json"
