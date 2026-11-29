#!/usr/bin/env bash
set -euo pipefail
umask 077

if [[ -f /etc/nash-hamon-backup.env ]]; then source /etc/nash-hamon-backup.env; fi
BACKUP_DIR="${BACKUP_DIR:-/var/backups/nash-hamon}"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-14}"
REMOTE_RETENTION_DAYS="${RCLONE_REMOTE_RETENTION_DAYS:-90}"
RCLONE_REMOTE="${RCLONE_REMOTE:?RCLONE_REMOTE is required for offsite backups}"
CONTAINER="nash-hamon"
ROOT="/opt/nash-hamon"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
NAME="orders-${STAMP}.sqlite"
BACKUP_FILE="${BACKUP_DIR}/${NAME}"
STAGING_DIR="${BACKUP_DIR}/.staging-${STAMP}-$$"
STAGED_FILE="${STAGING_DIR}/${NAME}"
REMOTE_TMP="/app/data/.${NAME}"

[[ "$RETENTION_DAYS" =~ ^[1-9][0-9]*$ ]] || { echo "BACKUP_RETENTION_DAYS must be a positive integer" >&2; exit 1; }
[[ "$REMOTE_RETENTION_DAYS" =~ ^[1-9][0-9]*$ ]] || { echo "RCLONE_REMOTE_RETENTION_DAYS must be a positive integer" >&2; exit 1; }
[[ "$RCLONE_REMOTE" != */ ]] || RCLONE_REMOTE="${RCLONE_REMOTE%/}"
[[ -n "$RCLONE_REMOTE" ]] || { echo "RCLONE_REMOTE must name an rclone remote" >&2; exit 1; }
export RCLONE_CONFIG="${RCLONE_CONFIG:-/root/.config/rclone/rclone.conf}"
[[ -f "$RCLONE_CONFIG" ]] || { echo "rclone config not found: ${RCLONE_CONFIG}; run sudo -H rclone config" >&2; exit 1; }

install -d -m 700 "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"
exec 9>"${BACKUP_DIR}/.backup.lock"
chmod 600 "${BACKUP_DIR}/.backup.lock"
flock -n 9 || exit 0

cleanup() {
  rm -f "$STAGED_FILE"
  rmdir "$STAGING_DIR" 2>/dev/null || true
  docker exec "$CONTAINER" rm -f "$REMOTE_TMP" >/dev/null 2>&1 || true
}
trap cleanup EXIT

install -d -m 700 "$STAGING_DIR"
docker exec "$CONTAINER" node scripts/backup-orders.mjs "$REMOTE_TMP"
docker cp "${CONTAINER}:${REMOTE_TMP}" "$STAGED_FILE"
chmod 600 "$STAGED_FILE"
test -s "$STAGED_FILE"

if [[ -s "${ROOT}/current-image" ]]; then
  IMAGE="$(cat "${ROOT}/current-image")"
elif [[ -n "${SHOP_IMAGE:-}" ]]; then
  IMAGE="$SHOP_IMAGE"
else
  IMAGE="$(docker inspect --format '{{.Config.Image}}' "$CONTAINER")"
fi
bash "$SCRIPT_DIR/restore-test.sh" "$STAGED_FILE" "$IMAGE"

REMOTE_DIR="${RCLONE_REMOTE}/nash-hamon"
rclone copyto "$STAGED_FILE" "${REMOTE_DIR}/${NAME}"
rclone check "$STAGING_DIR" "$REMOTE_DIR" --include "$NAME" --one-way
rclone delete --min-age "${REMOTE_RETENTION_DAYS}d" --include 'orders-*.sqlite' "$REMOTE_DIR/"
mv "$STAGED_FILE" "$BACKUP_FILE"
chmod 600 "$BACKUP_FILE"
rmdir "$STAGING_DIR"
find "$BACKUP_DIR" -maxdepth 1 -type f -name 'orders-*.sqlite' -mtime +"$RETENTION_DAYS" -delete
echo "backup verified and uploaded: ${BACKUP_FILE}"
