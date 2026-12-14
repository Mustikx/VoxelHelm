FROM node:24-bookworm-slim

ENV NODE_ENV=production \
    VOXELHELM_DATA_DIR=/data \
    VOXELHELM_PORT=48721

RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates \
      openjdk-21-jre-headless \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --system --create-home --home-dir /home/voxelhelm --shell /usr/sbin/nologin voxelhelm \
    && mkdir -p /app /data /servers \
    && chown -R voxelhelm:voxelhelm /app /data /servers

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY src ./src
COPY LICENSE ./LICENSE

USER voxelhelm
VOLUME ["/data", "/servers"]
EXPOSE 48721

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "src/cli.js", "health-check", "http://127.0.0.1:48721/healthz"]

CMD ["node", "src/desktop.js", "--headless", "--port=48721", "--data-dir=/data"]
