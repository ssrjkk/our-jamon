#!/usr/bin/env bash
set -euo pipefail

BACKUP_FILE="${1:?usage: restore-test.sh <sqlite-backup> <image>}"
IMAGE="${2:?image is required}"
[[ -s "$BACKUP_FILE" ]] || { echo "backup file is missing or empty: $BACKUP_FILE" >&2; exit 1; }
BACKUP_FILE="$(cd "$(dirname "$BACKUP_FILE")" && pwd)/$(basename "$BACKUP_FILE")"
CONTAINER="nash-hamon-restore-$(date +%s)-$$"
cleanup() { docker rm -f "$CONTAINER" >/dev/null 2>&1 || true; }
trap cleanup EXIT
trap 'exit 143' TERM INT

set +e
docker run --rm --name "$CONTAINER" --pull=never --network none --cap-drop=ALL --cap-add=CHOWN --cap-add=SETUID --cap-add=SETGID --security-opt no-new-privileges=true \
  --user 0 -v "$BACKUP_FILE:/backup.sqlite:ro" "$IMAGE" \
  node scripts/verify-orders-backup.mjs /backup.sqlite
status=$?
set -e
exit "$status"
