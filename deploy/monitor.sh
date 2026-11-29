#!/usr/bin/env bash
set -euo pipefail
umask 077

if [[ -f /etc/nash-hamon-monitor.env ]]; then source /etc/nash-hamon-monitor.env; fi
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/alerts.sh"
MONITOR_URL="${MONITOR_URL:?MONITOR_URL is required}"
: "${TELEGRAM_BOT_TOKEN:?TELEGRAM_BOT_TOKEN is required}"
: "${TELEGRAM_CHAT_ID:?TELEGRAM_CHAT_ID is required}"
STATE_FILE="${STATE_FILE:-/var/lib/nash-hamon-monitor.state}"
BACKUP_STATE_FILE="${BACKUP_STATE_FILE:-${STATE_FILE}.backup}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/nash-hamon}"
BACKUP_MAX_AGE_HOURS="${BACKUP_MAX_AGE_HOURS:-30}"
DOWN_ALERT_INTERVAL_MINUTES="${DOWN_ALERT_INTERVAL_MINUTES:-30}"

[[ "$MONITOR_URL" == https://* ]] || { echo "MONITOR_URL must use HTTPS" >&2; exit 1; }
[[ "$BACKUP_MAX_AGE_HOURS" =~ ^[1-9][0-9]*$ ]] || { echo "BACKUP_MAX_AGE_HOURS must be a positive integer" >&2; exit 1; }
[[ "$DOWN_ALERT_INTERVAL_MINUTES" =~ ^[1-9][0-9]*$ ]] || { echo "DOWN_ALERT_INTERVAL_MINUTES must be a positive integer" >&2; exit 1; }
mkdir -p "$(dirname "$STATE_FILE")" "$(dirname "$BACKUP_STATE_FILE")"

STATE_VALUE="down"
STATE_ALERT=0
STATE_EXISTS=false
read_state() {
  local file="$1" value="" alerted=""
  STATE_VALUE="down"
  STATE_ALERT=0
  STATE_EXISTS=false
  if [[ -f "$file" ]]; then
    read -r value alerted < "$file" || true
    if [[ "$value" == up || "$value" == down ]]; then STATE_VALUE="$value"; fi
    if [[ "$alerted" =~ ^[0-9]+$ ]]; then STATE_ALERT="$alerted"; fi
    STATE_EXISTS=true
  fi
}

write_state() {
  local file="$1" value="$2" alerted="$3" temporary="${1}.tmp.$$"
  printf '%s %s\n' "$value" "$alerted" > "$temporary"
  chmod 600 "$temporary"
  mv "$temporary" "$file"
}

report_state() {
  local file="$1" value="$2" message="$3" now interval elapsed
  now="$(date +%s)"
  interval=$((DOWN_ALERT_INTERVAL_MINUTES * 60))
  read_state "$file"
  if [[ "$value" == up ]]; then
    if [[ "$STATE_EXISTS" == true && "$STATE_VALUE" != up ]]; then send_telegram "$message"; fi
    write_state "$file" up 0
    return 0
  fi
  elapsed=$((now - STATE_ALERT))
  if [[ "$STATE_VALUE" != down || "$STATE_EXISTS" != true ]] || (( elapsed >= interval )); then
    send_telegram "$message"
    write_state "$file" down "$now"
  fi
}

site_state="down"
if curl -fsS --max-time 15 "$MONITOR_URL" | grep -Eq '"status"[[:space:]]*:[[:space:]]*"ok"'; then
  site_state="up"
fi
if [[ "$site_state" == up ]]; then
  report_state "$STATE_FILE" up "Наш Хамон: сайт снова отвечает OK (${MONITOR_URL})."
else
  report_state "$STATE_FILE" down "Наш Хамон: сайт не отвечает OK (${MONITOR_URL}). Проверьте VPS, Docker и Caddy."
fi

latest_backup=""
for candidate in "$BACKUP_DIR"/orders-*.sqlite; do
  [[ -f "$candidate" ]] || continue
  if [[ -z "$latest_backup" || "$candidate" -nt "$latest_backup" ]]; then latest_backup="$candidate"; fi
done
backup_state="down"
backup_detail="нет проверенных копий"
if [[ -n "$latest_backup" ]]; then
  backup_mtime="$(stat -c %Y "$latest_backup" 2>/dev/null || true)"
  if [[ "$backup_mtime" =~ ^[0-9]+$ ]]; then
    backup_age=$(( $(date +%s) - backup_mtime ))
    if (( backup_age <= BACKUP_MAX_AGE_HOURS * 3600 )); then backup_state="up"; fi
    backup_detail="последняя копия $(basename "$latest_backup"), возраст $((backup_age / 3600)) ч."
  fi
fi
if [[ "$backup_state" == up ]]; then
  report_state "$BACKUP_STATE_FILE" up "Наш Хамон: резервное копирование снова работает (${backup_detail})."
else
  report_state "$BACKUP_STATE_FILE" down "Наш Хамон: резервное копирование не отвечает требованиям (${backup_detail}; лимит ${BACKUP_MAX_AGE_HOURS} ч.)."
fi
