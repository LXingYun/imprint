FROM node:24-slim AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable && corepack prepare pnpm@12.6.0 --activate

FROM base AS build
WORKDIR /app
COPY package.json pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/design/package.json packages/design/
COPY apps/desk/server/package.json apps/desk/server/
COPY apps/desk/web/package.json apps/desk/web/
RUN pnpm install --no-frozen-lockfile

COPY packages ./packages
COPY apps/desk ./apps/desk
RUN pnpm --filter @imprint/desk-web build && pnpm --filter @imprint/desk-server build
RUN pnpm --filter @imprint/desk-server --prod deploy --legacy /app/deploy

FROM node:24-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3100
ENV BIND_HOST=0.0.0.0
ENV DATA_DIR=/app/data
ENV WEB_DIST_DIR=/app/web-dist

COPY --from=build /app/deploy/node_modules ./node_modules
COPY --from=build /app/deploy/package.json ./package.json
COPY --from=build /app/apps/desk/server/dist ./dist
COPY --from=build /app/apps/desk/web/dist ./web-dist

EXPOSE 3100
HEALTHCHECK --interval=30s --timeout=4s --retries=3 CMD node -e "fetch('http://127.0.0.1:3100/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/index.js"]
