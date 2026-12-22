# New release (tag)

A tag `vX.Y.Z` pushed to GitHub runs the tests, builds the arm64 image, publishes it on ghcr.io and creates the GitHub Release.
Stations then offer the update. Work goes straight to `master`, no pull requests.

Version: new feature = minor (`v1.9.0` -> `v1.10.0`), fix = patch (`v1.9.0` -> `v1.9.1`).

## Commands

Run from `gym_station/`.

```sh
# 1. Be on an up-to-date master
git switch master
git pull --ff-only

# 2. Test
(cd station && npm install && npm test)

# 3. Commit what you want to release (skip if already committed)
git status
git add -A          # check git status first: this takes everything
git commit -m "What changed"
git push origin master

# 4. See the latest version
git fetch --tags
git tag --sort=-v:refname | head -n 3

# 5. Tag and push: set the new number here
VERSION=v1.10.0
git tag "$VERSION"
git push origin "$VERSION"

# 6. Follow the build (wait a few seconds for the run to appear)
gh run list --workflow=release.yml --limit 1
gh run watch "$(gh run list --workflow=release.yml --limit 1 --json databaseId -q '.[0].databaseId')" --exit-status

# 7. Check the release
gh release view "$VERSION"
```

## Install it on the station

The station checks every 6 h and at start. Then press **Update to vX.Y.Z** on the screen (move the mouse) or in the ETM app's station remote.

Changes to `docker-compose.yml` or `update/` are not carried by an update: see [README.md](README.md#updates).

## If something goes wrong

**The build failed** (nothing was released): fix, commit, push `master`, then release with the next patch number.

**The release is bad**: never delete or move a published tag. Release a fix with a new tag. To get one station back meanwhile:

```sh
# on the Pi, from ~/gym_station
sudo ./update/rollback.sh            # the release before the last update
sudo ./update/rollback.sh v1.9.0     # or a given one
```
