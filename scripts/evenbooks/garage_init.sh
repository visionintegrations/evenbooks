#!/usr/bin/env bash
# One-time Garage (uploaded-files storage) setup for a running stack, then write the S3 keys into .env. Idempotent.
# Run from the deployment directory:  bash scripts/evenbooks/garage_init.sh [--env .env] [--capacity 10G]
# The Garage image has no shell, so this calls its CLI through `docker compose exec`. After it, recreate the server:
#   docker compose up -d server
set -euo pipefail
ENV_FILE=.env CAPACITY=10G BUCKET=bigcapital
while [ $# -gt 0 ]; do
  case "$1" in --env) ENV_FILE="$2"; shift 2 ;; --capacity) CAPACITY="$2"; shift 2 ;; *) echo "unknown option $1" >&2; exit 1 ;; esac
done
G() { docker compose exec -T garage /garage "$@"; }

for _ in $(seq 1 30); do G status >/dev/null 2>&1 && break; sleep 2; done
G status >/dev/null 2>&1 || { echo "ERROR: garage does not answer; is it running?" >&2; exit 1; }

if G layout show 2>/dev/null | grep -qE "^[0-9a-f]{16}\s"; then
  echo "layout already applied"
else
  NODE="$(G status | awk '/^[0-9a-f]{16}/{print $1; exit}')"
  [ -n "$NODE" ] || { echo "ERROR: cannot find the node id" >&2; exit 1; }
  G layout assign "$NODE" -z dc1 -c "$CAPACITY"
  G layout apply --version 1
fi
G bucket list | grep -qw "$BUCKET" || G bucket create "$BUCKET"

have() { grep -q "^S3_ACCESS_KEY_ID=." "$ENV_FILE" && grep -q "^S3_SECRET_ACCESS_KEY=." "$ENV_FILE"; }
if have; then
  echo "S3 keys already in $ENV_FILE; keeping them"
else
  if G key list | grep -qw bigcapital; then
    echo "ERROR: key 'bigcapital' exists in Garage but $ENV_FILE has no keys; delete it (garage key delete --yes bigcapital) and re-run" >&2
    exit 1
  fi
  OUT="$(G key create bigcapital)"
  KEY_ID="$(printf '%s\n' "$OUT" | awk '/Key ID/{print $NF; exit}')"
  SECRET="$(printf '%s\n' "$OUT" | awk '/Secret key/{print $NF; exit}')"
  [ -n "$KEY_ID" ] && [ -n "$SECRET" ] || { echo "ERROR: could not read the new key" >&2; exit 1; }
  for kv in "S3_ACCESS_KEY_ID=$KEY_ID" "S3_SECRET_ACCESS_KEY=$SECRET" "S3_ENDPOINT=http://garage:3900" "S3_BUCKET=$BUCKET" "S3_FORCE_PATH_STYLE=true" "S3_REGION=garage"; do
    k="${kv%%=*}"
    if grep -q "^$k=" "$ENV_FILE"; then sed -i "s|^$k=.*|$kv|" "$ENV_FILE"; else echo "$kv" >> "$ENV_FILE"; fi
  done
  echo "wrote S3 keys to $ENV_FILE"
fi
G bucket allow --read --write --owner --key bigcapital "$BUCKET" >/dev/null
echo "garage ready; now: docker compose up -d server"
