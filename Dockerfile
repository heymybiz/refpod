# RefPod 서버 모드 이미지 (Node 22.5+ / 단일 포트 / 비루트 실행)
# 빌드: docker build -t refpod-server .
# 실행 예: docker run -d --name refpod -p 127.0.0.1:4310:4310 \
#   -v refpod-data:/var/data/refpod --env-file refpod.env refpod-server
FROM node:22.23.4-bookworm-slim

ENV NODE_ENV=production \
    REFPOD_MODE=server \
    REFPOD_DATA_DIR=/var/data/refpod \
    REFPOD_HOST=0.0.0.0 \
    REFPOD_PORT=4310

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

COPY server ./server
COPY public ./public

RUN mkdir -p /var/data/refpod && chown -R node:node /var/data/refpod /app

USER node

VOLUME ["/var/data/refpod"]
EXPOSE 4310

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:4310/api/health').then(r=>r.json()).then(j=>{if(!j.ok||!j.ready)process.exit(1)}).catch(()=>process.exit(1))"

CMD ["node", "--disable-warning=ExperimentalWarning", "server/index.js"]
