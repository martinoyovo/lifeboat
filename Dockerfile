# The Lifeboat escrow with its public pages. State (database, bundles, the
# escrow's signing key) lives in /data, so mount a persistent volume there.
FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages ./packages
RUN npm ci && npm run build && npm prune --omit=dev

FROM node:24-slim
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8080 LIFEBOAT_ESCROW_DATA=/data
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages/core/package.json packages/core/package.json
COPY --from=build /app/packages/core/dist packages/core/dist
COPY --from=build /app/packages/escrow/package.json packages/escrow/package.json
COPY --from=build /app/packages/escrow/dist packages/escrow/dist
COPY --from=build /app/packages/escrow/web packages/escrow/web
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8080
CMD ["node", "--no-warnings=ExperimentalWarning", "packages/escrow/dist/main.js"]
