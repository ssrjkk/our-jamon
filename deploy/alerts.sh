#!/usr/bin/env bash

send_telegram() {
  local text="${1:?alert text is required}"
  local response
  : "${TELEGRAM_BOT_TOKEN:?TELEGRAM_BOT_TOKEN is required}"
  : "${TELEGRAM_CHAT_ID:?TELEGRAM_CHAT_ID is required}"
  response="$(printf 'url = "https://api.telegram.org/bot%s/sendMessage"\n' "$TELEGRAM_BOT_TOKEN" | \
    curl --config - -fsS --max-time 10 --retry 2 --retry-delay 1 --retry-all-errors \
    -X POST --data-urlencode "chat_id=${TELEGRAM_CHAT_ID}" \
    --data-urlencode "text=${text}")" || return 1
  grep -Eq '"ok"[[:space:]]*:[[:space:]]*true' <<<"$response"
}
