# The Open Idiom server in a container: one bundled file on Node 22, run as the unprivileged node user.
#
# Build the bundle first, then the image, from the repo root:
#   node scripts/build-server.mjs
#   docker build -t openidiom-server packages/server
#
# No key or secret is baked in. Set ANTHROPIC_API_KEY (and OPENIDIOM_TOKEN_SECRET, if you run the free
# allowance) in your host's secret settings. Every setting is listed in docs/SERVER.md.
FROM node:22-slim

ENV NODE_ENV=production \
    OPENIDIOM_HOST=0.0.0.0 \
    OPENIDIOM_DATA_DIR=/data

WORKDIR /app
COPY --chown=node:node dist/openidiom-server.mjs /app/openidiom-server.mjs

# Counters and the generated token secret live here when the free allowance is on.
# Mount a volume at /data so they survive a redeploy.
RUN mkdir -p /data && chown node:node /data

USER node
EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.OPENIDIOM_PORT || process.env.PORT || 8787) + '/healthz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]

CMD ["node", "/app/openidiom-server.mjs"]
