# The phone's VBT engine (vbt/, copied by vbt/sync.sh), compiled for the Pi: the station measures its own clips.
FROM --platform=$BUILDPLATFORM dart:stable AS vbt
ARG TARGETARCH
WORKDIR /vbt
COPY vbt/pubspec.yaml ./
RUN dart pub get
COPY vbt/ ./
RUN dart compile exe bin/station_vbt.dart --target-os linux --target-arch ${TARGETARCH:-arm64} -o /vbt/station_vbt && dart compile exe bin/station_engine.dart --target-os linux --target-arch ${TARGETARCH:-arm64} -o /vbt/station_engine

FROM node:22-slim
# iw: the Wi-Fi name the station shows next to its QR code
# wireplumber: wpctl, to put the Bluetooth speaker at full volume (it is separate from the stream volume)
# bluez: bluetoothctl (talks to the host's bluetoothd over the mounted D-Bus); pipewire-bin: pw-play (plays into the host's PipeWire)
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg bluez pipewire-bin curl ca-certificates python3 python3-venv iw wireplumber && rm -rf /var/lib/apt/lists/*
# Offline neural voices (piper, arm64). A voice = /opt/voices/<lang>.onnx(+.json); a custom one goes in data/voices/ and wins.
ARG PIPER_URL=https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_linux_aarch64.tar.gz
ARG VOICES=https://huggingface.co/rhasspy/piper-voices/resolve/main
RUN mkdir -p /opt/voices && curl -fsSL "$PIPER_URL" | tar -xz -C /opt \
 && for v in en/en_US/lessac/medium/en_US-lessac-medium:en fr/fr_FR/siwis/medium/fr_FR-siwis-medium:fr; do \
      curl -fsSL -o /opt/voices/${v##*:}.onnx "$VOICES/${v%%:*}.onnx" && curl -fsSL -o /opt/voices/${v##*:}.onnx.json "$VOICES/${v%%:*}.onnx.json"; done
# piper 2023.11.14 rejects multi-codepoint phoneme keys; the French voice's config has five English diphthongs (aɪ aʊ…) it never uses.
RUN node -e 'const fs=require("fs"),f="/opt/voices/fr.onnx.json",d=JSON.parse(fs.readFileSync(f));for(const k of Object.keys(d.phoneme_id_map))if([...k].length>1)delete d.phoneme_id_map[k];fs.writeFileSync(f,JSON.stringify(d))'
# Keypoints of the whole session (ml/station_pose.py): MoveNet Lightning on CPU. Optional at run time: without it a session is video-only.
RUN python3 -m venv /opt/pose && /opt/pose/bin/pip install --no-cache-dir ai-edge-litert numpy
COPY ml/extract.py ml/station_pose.py /app/ml/
COPY ml/models/ /app/ml/models/
COPY --from=vbt /vbt/station_vbt /vbt/station_engine /app/vbt/
WORKDIR /app/station
COPY station/package.json ./
RUN npm install --omit=dev
COPY station/ ./
COPY display/ ../display/
ARG VERSION=dev
ENV VERSION=$VERSION
CMD ["node", "src/index.mjs"]
