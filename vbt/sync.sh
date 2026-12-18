#!/bin/sh
# Copies the phone's VBT engine (enter_training_me/packages/etm_video_metrics, pure Dart) here, so the station image
# compiles the very same code without access to the app repo. Run it after changing the engine, then commit vbt/.
#   vbt/sync.sh [path to etm_video_metrics]
set -eu
src=${1:-../enter_training_me/packages/etm_video_metrics}
here=$(cd "$(dirname "$0")" && pwd)
rm -rf "$here/lib" "$here/bin"
cp -R "$src/lib" "$here/lib"
mkdir -p "$here/bin" && cp "$src/bin/station_vbt.dart" "$src/bin/station_engine.dart" "$here/bin/"
# the package's own pubspec names flutter (for its tests); the engine itself only needs these two
cat > "$here/pubspec.yaml" <<YAML
name: etm_video_metrics
publish_to: none
environment:
  sdk: ">=3.8.0 <4.0.0"
dependencies:
  collection: $(sed -n 's/^  collection: *//p' "$src/pubspec.yaml")
  meta: $(sed -n 's/^  meta: *//p' "$src/pubspec.yaml")
YAML
echo "synced from $(git -C "$src" rev-parse --short HEAD 2>/dev/null || echo "$src")$(git -C "$src" diff --quiet -- . 2>/dev/null || echo ' (+ uncommitted changes)')" > "$here/SOURCE"
cat "$here/SOURCE"
