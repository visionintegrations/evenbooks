#!/usr/bin/env bash
# Build (or pick) the Evenbooks images on THIS machine and copy them to the server over SSH. Nothing is built on the
# server and no registry is needed. Run from a checkout of the version you want to deploy.
#
#   bash scripts/evenbooks/ship-images.sh --host deploy@vps.example.org [--remote-dir /srv/evenbooks] [--build]
#       [--server-image evenbooks/server:TAG] [--web-image ...] [--webapp-image ...] [--dry-run]
#
# Without --build it ships the images you name (or, by default, evenbooks/{server,web,webapp}:$TAG where TAG is
# `git rev-parse --short HEAD`, which must already exist locally). With --build it builds the three from
# `git archive HEAD`, one after the other. The small MariaDB and Redis images (docker/mariadb, docker/redis) are built
# here too, as evenbooks-mysql:1 and evenbooks-redis:1, because docker-compose.tunnel.yml uses them instead of building.
#
# Then: docker save | gzip | ssh ... docker load, and the EVENBOOKS_*_IMAGE lines in <remote-dir>/.env are pointed at
# what was loaded. It never starts or restarts anything and never starts the upstream auto-update service.
# Stock images (envoy, gotenberg, garage, cloudflared) are pulled by the server from Docker Hub: `docker compose pull`.
# Published GHCR images are the alternative once .github/workflows/release-images.yml has run for a tag and its
# packages are public (or you `docker login ghcr.io` on the server); see docs/evenbooks/DEPLOY_TUNNEL.md.
set -euo pipefail

HOST="" REMOTE_DIR=/srv/evenbooks BUILD=0 DRY=0
TAG="$(git rev-parse --short HEAD 2>/dev/null || echo dev)"
SERVER_IMAGE="" WEB_IMAGE="" WEBAPP_IMAGE=""
MYSQL_IMAGE=evenbooks-mysql:1 REDIS_IMAGE=evenbooks-redis:1

die() { echo "ERROR: $*" >&2; exit 1; }
while [ $# -gt 0 ]; do
  case "$1" in
    --host) HOST="$2"; shift 2 ;;
    --remote-dir) REMOTE_DIR="$2"; shift 2 ;;
    --build) BUILD=1; shift ;;
    --tag) TAG="$2"; shift 2 ;;
    --server-image) SERVER_IMAGE="$2"; shift 2 ;;
    --web-image) WEB_IMAGE="$2"; shift 2 ;;
    --webapp-image) WEBAPP_IMAGE="$2"; shift 2 ;;
    --dry-run) DRY=1; shift ;;
    -h|--help) sed -n 2,20p "$0"; exit 0 ;;
    *) die "unknown option $1" ;;
  esac
done
[ -n "$HOST" ] || die "--host user@server is required"
[[ "$REMOTE_DIR" =~ ^/[A-Za-z0-9_./-]+$ ]] || die "--remote-dir must be a simple absolute path"
SERVER_IMAGE="${SERVER_IMAGE:-evenbooks/server:$TAG}"
WEB_IMAGE="${WEB_IMAGE:-evenbooks/web:$TAG}"
WEBAPP_IMAGE="${WEBAPP_IMAGE:-evenbooks/webapp:$TAG}"
cd "$(git rev-parse --show-toplevel)"

if [ "$BUILD" = 1 ]; then
  [ -z "$(git status --porcelain --untracked-files=no)" ] || die "uncommitted changes: build from a clean commit"
  for spec in "server:packages/server/Dockerfile:$SERVER_IMAGE" "web:packages/web/Dockerfile:$WEB_IMAGE" "webapp:packages/webapp/Dockerfile:$WEBAPP_IMAGE"; do
    IFS=: read -r name dockerfile image <<<"$spec"
    echo "==> building $image (one build at a time)"
    [ "$DRY" = 1 ] || git archive HEAD | docker build -f "$dockerfile" -t "$image" -
  done
fi
for image in "$SERVER_IMAGE" "$WEB_IMAGE" "$WEBAPP_IMAGE"; do
  docker image inspect "$image" >/dev/null 2>&1 || die "image $image is not on this machine (use --build or --*-image)"
done
echo "==> building $MYSQL_IMAGE and $REDIS_IMAGE"
if [ "$DRY" = 0 ]; then
  docker image inspect "$MYSQL_IMAGE" >/dev/null 2>&1 || docker build -q -t "$MYSQL_IMAGE" docker/mariadb
  docker image inspect "$REDIS_IMAGE" >/dev/null 2>&1 || docker build -q -t "$REDIS_IMAGE" docker/redis
fi

IMAGES=("$SERVER_IMAGE" "$WEB_IMAGE" "$WEBAPP_IMAGE" "$MYSQL_IMAGE" "$REDIS_IMAGE")
echo "==> shipping: ${IMAGES[*]}"
if [ "$DRY" = 1 ]; then echo "[dry-run] docker save ... | gzip | ssh $HOST 'gunzip | docker load'"; exit 0; fi
docker save "${IMAGES[@]}" | gzip -1 | ssh "$HOST" 'gunzip | docker load'

echo "==> pointing $REMOTE_DIR/.env at them"
ssh "$HOST" bash -s -- "$REMOTE_DIR/.env" "$SERVER_IMAGE" "$WEB_IMAGE" "$WEBAPP_IMAGE" "$MYSQL_IMAGE" "$REDIS_IMAGE" <<'REMOTE'
set -euo pipefail
f="$1"; shift
[ -f "$f" ] || { echo "no $f yet: run init_env.py first, then re-run this script (images are already loaded)"; exit 0; }
vals=("$@")
i=0
for key in EVENBOOKS_SERVER_IMAGE EVENBOOKS_WEB_IMAGE EVENBOOKS_WEBAPP_IMAGE EVENBOOKS_MYSQL_IMAGE EVENBOOKS_REDIS_IMAGE; do
  val="${vals[$i]}"; i=$((i+1))
  if grep -q "^$key=" "$f"; then sed -i "s|^$key=.*|$key=$val|" "$f"; else echo "$key=$val" >> "$f"; fi
done
echo "done"
REMOTE
echo "Next on the server: cd $REMOTE_DIR && docker compose pull garage gotenberg proxy cloudflared && docker compose up -d <services>  (see DEPLOY_TUNNEL.md)"
