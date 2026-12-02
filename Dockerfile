# MarketVerse + MERIDIAN — single-container build.
#   Stage 1 compiles the C++ matching engine with g++ and runs its tests.
#   Stage 2 installs Node dependencies, builds the web app and runs the server tests (incl. engine bridge tests).
#   Stage 3 is the slim runtime image. SQLite lives at /data (persistent disk or Turso snapshots).
# Same Debian base as the runtime image, so the binary links against the same C++ runtime (libstdc++).
FROM node:24-slim AS engine
RUN apt-get update && apt-get install -y --no-install-recommends g++ && rm -rf /var/lib/apt/lists/*
WORKDIR /engine
COPY engine/ ./
RUN sh build.sh && ./build/meridian_tests

FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci
COPY . .
COPY --from=engine /engine/build/meridian /app/engine/build/meridian
RUN npm run build && npm test

FROM node:24-slim
ENV NODE_ENV=production PORT=4000 DB_PATH=/data/marketverse.db MERIDIAN_ENGINE_PATH=/app/engine/build/meridian
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/server ./server
COPY --from=build /app/web/dist ./web/dist
COPY --from=engine /engine/build/meridian ./engine/build/meridian
RUN mkdir -p /data && chown -R node:node /data
USER node
VOLUME ["/data"]
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD node -e "fetch('http://localhost:'+(process.env.PORT||4000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "--import", "tsx", "server/src/index.ts"]
