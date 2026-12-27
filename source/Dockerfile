# Open Idiom on one address: the landing page at /, the sample CRM at /crm/, the try page and the
# bookmarklet at /try/, the Open Idiom server at /v1/plan, and the Claude connector at /mcp. Built from the repo root:
#   docker build -t openidiom-host .
#
# No key or secret is baked in. The pages work without one: the sample CRM has its scripted demo
# and the bookmarklet has its keyword matcher. To let a model answer, set ANTHROPIC_API_KEY in the
# host's secret settings. docs/SERVER.md lists every setting and has a section on this image.
FROM node:22-slim AS build
WORKDIR /src
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
COPY . .
RUN npm ci --no-audit --no-fund && node scripts/build-host.mjs

FROM node:22-slim
# A public address, so the defaults are the careful ones: any page may call (the bookmarklet runs
# on other sites), but a model call needs a free allowance token, asks are capped per install and
# per network each day, and the whole service stops at 2 US dollars a day.
ENV NODE_ENV=production \
    OPENIDIOM_HOST=0.0.0.0 \
    OPENIDIOM_DATA_DIR=/data \
    OPENIDIOM_STATIC_DIR=/app/public \
    OPENIDIOM_CONNECTOR_DIR=/app/connector \
    OPENIDIOM_ALLOWED_ORIGINS=* \
    OPENIDIOM_ALLOWANCE_ENABLED=true \
    OPENIDIOM_DAILY_USD_CAP=2

WORKDIR /app
COPY --from=build --chown=node:node /src/dist/host/ /app/

# Counters and the generated token secret live here. Without a volume they start again on each deploy.
RUN mkdir -p /data && chown node:node /data

USER node
EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.OPENIDIOM_PORT || process.env.PORT || 8787) + '/healthz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]

CMD ["node", "/app/openidiom-server.mjs"]
