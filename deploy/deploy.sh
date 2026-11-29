#!/usr/bin/env bash
set -euo pipefail

ROOT="/opt/nash-hamon"
cd "$ROOT"
IMAGE="${1:?usage: deploy.sh <image> <public-url> <release-dir>}"
PUBLIC_URL="${2%/}"
RELEASE_DIR="${3:?release-dir is required}"
HEALTH_URL="${PUBLIC_URL}/api/health"
PREVIOUS_FILE="current-image"
PREVIOUS_COMPOSE=".previous-docker-compose.yml"
PREVIOUS_CADDY=".previous-Caddyfile"
previous=""
if [[ -s "$PREVIOUS_FILE" ]]; then previous="$(cat "$PREVIOUS_FILE")"; fi

for file in docker-compose.yml Caddyfile; do
  if [[ -f "$file" ]]; then cp "$file" ".previous-${file}"; fi
done
for unit in nash-hamon-alert@.service nash-hamon-backup.service nash-hamon-backup.timer nash-hamon-monitor.service nash-hamon-monitor.timer; do
  if [[ ! -f "/etc/systemd/system/$unit" ]] || ! cmp -s "$RELEASE_DIR/$unit" "/etc/systemd/system/$unit"; then
    echo "systemd units differ from release; run provision-vps.sh as root before deploy: $unit" >&2
    exit 1
  fi
done
cp -a "$RELEASE_DIR/." "$ROOT/"
chmod 700 "$ROOT/"*.sh

rollback() {
  if [[ -z "$previous" ]]; then
    echo "no previous image is recorded; rollback is unavailable" >&2
    return 1
  fi
  export SHOP_IMAGE="$previous"
  if [[ -f "$PREVIOUS_COMPOSE" ]]; then cp "$PREVIOUS_COMPOSE" docker-compose.yml; fi
  if [[ -f "$PREVIOUS_CADDY" ]]; then cp "$PREVIOUS_CADDY" Caddyfile; fi
  if ! docker compose -p nash-hamon up -d --force-recreate app caddy; then
    docker logs --tail 120 nash-hamon >&2 || true
    return 1
  fi
  for _ in $(seq 1 45); do
    if curl -fsS --max-time 5 "$HEALTH_URL" | grep -Eq '"status"[[:space:]]*:[[:space:]]*"ok"'; then return 0; fi
    sleep 2
  done
  echo "rollback healthcheck failed: $previous" >&2
  return 1
}

export SHOP_IMAGE="$IMAGE"
if ! docker compose -p nash-hamon pull app caddy; then
  rollback || true
  exit 1
fi
if ! docker compose -p nash-hamon up -d --force-recreate app caddy; then
  docker logs --tail 120 nash-hamon >&2 || true
  rollback || true
  exit 1
fi

healthy=false
for _ in $(seq 1 90); do
  if curl -fsS --max-time 5 "$HEALTH_URL" | grep -Eq '"status"[[:space:]]*:[[:space:]]*"ok"'; then
    healthy=true
    break
  fi
  sleep 2
done

if [[ "$healthy" != true ]]; then
  docker logs --tail 120 nash-hamon >&2 || true
  rollback || true
  echo "healthcheck failed after deploy: $IMAGE" >&2
  exit 1
fi

printf '%s\n' "$IMAGE" > "$PREVIOUS_FILE"
echo "deployed: $IMAGE"
