# One image, one Cloud Run service: the API serves the built web app too,
# so the session cookie and the API share an origin.

FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/agent/package.json apps/agent/
RUN npm ci
COPY . .
RUN npm run build

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/agent/package.json apps/agent/
RUN npm ci --omit=dev --workspace @openpocket/api && npm cache clean --force
COPY --from=build /app/apps/api/dist apps/api/dist
COPY --from=build /app/apps/web/dist apps/web/dist
COPY apps/agent/openpocket-agent.mjs apps/agent/
COPY --from=build /app/apps/agent/dist apps/agent/dist
COPY docs/guides docs/guides
COPY site/src site/src
COPY openpocket.config.json ./
ENV WEB_DIST=/app/apps/web/dist
USER node
CMD ["node", "apps/api/dist/index.js"]
