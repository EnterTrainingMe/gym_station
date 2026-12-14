#!/usr/bin/env bash
# Once per Pi: sudo ./update/install.sh  (needs a published release). Afterwards updates come from the station screen.
set -euo pipefail
cd "$(dirname "$0")/.."
dir=$PWD
[ "$(id -u)" = 0 ] || { echo "run with sudo" >&2; exit 1; }

cat >/etc/systemd/system/gym-station-update.service <<UNIT
[Unit]
Description=Install the gym station release asked for on its screen
After=docker.service network-online.target
[Service]
Type=oneshot
ExecStart=$dir/update/update.sh
UNIT
cat >/etc/systemd/system/gym-station-update.path <<UNIT
[Unit]
Description=Watch for gym station update requests
[Path]
PathExists=$dir/data/update-request
[Install]
WantedBy=multi-user.target
UNIT

docker pull ghcr.io/entertrainingme/gym-station:latest
docker tag ghcr.io/entertrainingme/gym-station:latest ghcr.io/entertrainingme/gym-station:current
mkdir -p data
touch data/updater-installed
systemctl daemon-reload
systemctl enable --now gym-station-update.path
docker compose up -d --no-build
echo "Updater installed."
