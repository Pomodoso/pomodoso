FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY mcp/package.json mcp/package.json
COPY shared/types/package.json shared/types/package.json
RUN npm install --global pnpm@9.14.2 \
    && pnpm --filter @pomodoso/mcp... install --frozen-lockfile
COPY mcp/tsconfig.json mcp/tsconfig.json
COPY mcp/src mcp/src
COPY shared/types/src shared/types/src
RUN pnpm --filter @pomodoso/mcp build:remote

FROM node:22-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8081
COPY --from=build --chown=node:node /app/mcp/dist/remote.cjs ./remote.cjs
USER node
EXPOSE 8081
HEALTHCHECK --interval=30s --timeout=4s --start-period=5s \
  CMD node -e 'fetch(`http://127.0.0.1:${process.env.PORT}/health`,{signal:AbortSignal.timeout(2500)}).then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))'
CMD ["node", "remote.cjs"]
