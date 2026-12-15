# Evenbooks web app (packages/web) production image: a static Vite build served by nginx on port 80.
# Build from the repository root (the context needs the root manifests and shared/sdk-ts):
#   git archive HEAD | docker build -f packages/web/Dockerfile -t evenbooks/web:dev -
# Type checking is CI's job (typecheck.yml); this image runs `vite build` only, because the root .dockerignore
# drops tsconfig.app.json and test files, so `tsc -b` cannot run here.

# Stage 1: build
FROM node:22.12-alpine3.20 AS builder

WORKDIR /app

RUN npm install -g pnpm@9.0.5

# Build-time settings (see packages/web/README.md). Planned (mockup-only) features stay hidden by default.
# VITE_CLASSIC_HANDOFF=true copies the sign-in into classic's cookies, so /classic opens signed in
# (see docs/evenbooks/design/m8-web-image.md, decision 9). Build with false to turn the copy off.
ARG VITE_SHOW_PLANNED=false
ARG VITE_FEEDBACK_URL=
ARG VITE_DOCS_URL=
ARG VITE_CLASSIC_HANDOFF=true
ENV VITE_SHOW_PLANNED=$VITE_SHOW_PLANNED \
    VITE_FEEDBACK_URL=$VITE_FEEDBACK_URL \
    VITE_DOCS_URL=$VITE_DOCS_URL \
    VITE_CLASSIC_HANDOFF=$VITE_CLASSIC_HANDOFF

# Manifests first so the dependency layer is cached across source changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/web/package.json ./packages/web/
COPY shared/sdk-ts/package.json ./shared/sdk-ts/

# Only the web app and its workspace dependencies. Lifecycle scripts are skipped (the root one is husky).
RUN pnpm install --frozen-lockfile --ignore-scripts --filter "@evenbooks/web..."

COPY shared/sdk-ts ./shared/sdk-ts
COPY packages/web ./packages/web

RUN pnpm -C packages/web exec vite build

# Stage 2: nginx
# TODO: consider nginxinc/nginx-unprivileged (non-root, port 8080) once classic moves too; see the m8 design note.
FROM nginx:1.27-alpine

COPY packages/web/nginx/default.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/packages/web/dist /usr/share/nginx/html

EXPOSE 80
