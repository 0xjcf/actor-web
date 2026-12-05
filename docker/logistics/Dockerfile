# syntax=docker/dockerfile:1.4

FROM node:22-bookworm-slim

ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"

RUN corepack enable && corepack prepare pnpm@10.15.1 --activate

WORKDIR /workspace

COPY . /workspace/actor-web

WORKDIR /workspace/actor-web

RUN pnpm install --frozen-lockfile

EXPOSE 4100 4101 4102 4173

CMD ["pnpm", "examples:logistics:server"]
