# The console and API (web/) as one image. Build it with `deploy/gcp.sh image`,
# which packs the MIST SDK into deploy/.build/ first.
FROM node:24-bookworm-slim AS build
WORKDIR /app/web
COPY deploy/.build/mistcash-sdk.tgz /app/vendor/mistcash-sdk.tgz
COPY web/package.json web/package-lock.json web/.npmrc ./
RUN npm pkg set "dependencies.@mistcash/sdk=file:../vendor/mistcash-sdk.tgz" && npm install --no-audit --no-fund
COPY web/ ./
RUN npm pkg set "dependencies.@mistcash/sdk=file:../vendor/mistcash-sdk.tgz" && npm run build

FROM node:24-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app/web
COPY --from=build --chown=node:node /app /app
USER node
EXPOSE 3000
CMD ["node_modules/.bin/next", "start", "-H", "0.0.0.0", "-p", "3000"]
