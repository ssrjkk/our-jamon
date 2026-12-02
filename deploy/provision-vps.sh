#!/usr/bin/env bash
set -euo pipefail

if [[ "$(id -u)" -ne 0 ]]; then
  echo "run as root or with sudo" >&2
  exit 1
fi
DOMAIN="${DOMAIN:?DOMAIN is required}"
CADDY_EMAIL="${CADDY_EMAIL:?CADDY_EMAIL is required}"
DEPLOY_USER="${DEPLOY_USER:-nash-deploy}"
ROOT="/opt/nash-hamon"

if [[ ! "$DOMAIN" =~ ^[A-Za-z0-9.-]+$ ]]; then
  echo "DOMAIN must contain only letters, digits, dots and hyphens" >&2
  exit 1
fi
if [[ ! "$CADDY_EMAIL" =~ ^[^[:space:]@]+@[^[:space:]@]+$ ]]; then
  echo "CADDY_EMAIL must be a valid email address" >&2
  exit 1
fi

source "$(dirname "$0")/env-file.sh"

apt-get update
apt-get install -y ca-certificates curl gnupg git rsync rclone util-linux
if ! command -v docker >/dev/null 2>&1; then
  curl -fsSL https://get.docker.com | sh
fi
if ! id "$DEPLOY_USER" >/dev/null 2>&1; then
  useradd --create-home --shell /bin/bash "$DEPLOY_USER"
fi
usermod -aG docker "$DEPLOY_USER"
install -d -m 700 "$ROOT" /var/backups/nash-hamon
mkdir -p /etc/systemd/system
cp "$(dirname "$0")/docker-compose.yml" "$(dirname "$0")/Caddyfile" "$ROOT/"
cp "$(dirname "$0")/"*.sh "$ROOT/"
chmod 700 "$ROOT/"*.sh
if [[ ! -f "$ROOT/.env" ]]; then cp "$(dirname "$0")/.env.example" "$ROOT/.env"; fi
chmod 600 "$ROOT/.env"
set_env_value "$ROOT/.env" DOMAIN "$DOMAIN"
set_env_value "$ROOT/.env" CADDY_EMAIL "$CADDY_EMAIL"
chown -R "$DEPLOY_USER:$DEPLOY_USER" "$ROOT"
if [[ ! -f /etc/nash-hamon-backup.env ]]; then cp "$(dirname "$0")/backup.env.example" /etc/nash-hamon-backup.env; fi
if [[ ! -f /etc/nash-hamon-monitor.env ]]; then cp "$(dirname "$0")/monitor.env.example" /etc/nash-hamon-monitor.env; fi
chmod 600 /etc/nash-hamon-backup.env /etc/nash-hamon-monitor.env
cp "$(dirname "$0")/"*.service "$(dirname "$0")/"*.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now nash-hamon-backup.timer nash-hamon-monitor.timer

if grep -q '^ADMIN_PASSWORD=$' "$ROOT/.env"; then
  echo "prepared: fill ${ROOT}/.env, /etc/nash-hamon-backup.env (RCLONE_REMOTE is required) and /etc/nash-hamon-monitor.env"
  echo "deploy user: ${DEPLOY_USER}; add its public SSH key to ~/.ssh/authorized_keys"
  exit 0
fi
cd "$ROOT"
docker compose -p nash-hamon up -d
echo "prepared: ${DOMAIN}"
