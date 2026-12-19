FROM node:22.16.0-bookworm-slim
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@10.11.0 --activate
COPY --chown=node:node . .
RUN chown node:node /app
USER node
# Fail closed until the transitive lockfile is generated and reviewed.
RUN pnpm install --frozen-lockfile && pnpm build
EXPOSE 3000
CMD ["pnpm","dev"]
