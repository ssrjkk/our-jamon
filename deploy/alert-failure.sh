#!/usr/bin/env bash
set -euo pipefail

if [[ -f /etc/nash-hamon-monitor.env ]]; then source /etc/nash-hamon-monitor.env; fi
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/alerts.sh"
UNIT="${1:?systemd unit is required}"
send_telegram "Наш Хамон: служебная проверка ${UNIT} завершилась ошибкой. Проверьте VPS, Docker и журналы systemd."
