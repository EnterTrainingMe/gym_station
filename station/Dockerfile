FROM node:22-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
WORKDIR /app/station
COPY station/package.json ./
RUN npm install --omit=dev
COPY station/ ./
COPY display/ ../display/
ARG VERSION=dev
ENV VERSION=$VERSION
CMD ["node", "src/index.mjs"]
