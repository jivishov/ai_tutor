FROM node:22-bookworm-slim

WORKDIR /app

RUN corepack enable

COPY . .

RUN pnpm install --frozen-lockfile
RUN pnpm build

ENV NODE_ENV=production
ENV PORT=8080
ENV ATLAS_API_HOST=0.0.0.0
ENV ATLAS_DATA_DIRECTORY=/data

EXPOSE 8080

CMD ["pnpm", "--filter", "@atlas/server", "start"]
