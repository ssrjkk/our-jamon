#!/usr/bin/env bash
# Идемпотентно пишет KEY=VALUE в env-файл, не затирая уже заполненное значение.
# Placeholder-значения из deploy/.env.example заменяются переданными: иначе первый
# запуск provisioning оставил бы Caddy с shop.example.ru.

set_env_value() {
  local file="$1"
  local key="$2"
  local value="$3"

  if [[ -z "$value" ]]; then
    echo "empty value for ${key}" >&2
    return 1
  fi
  if [[ "$value" == *$'\n'* ]]; then
    echo "newline in ${key}" >&2
    return 1
  fi

  if [[ ! -f "$file" ]]; then
    : > "$file"
  fi

  local current
  current="$(awk -v key="$key" 'index($0, key "=") == 1 { sub("^" key "=", ""); print; exit }' "$file")"
  if [[ -n "$current" && "$current" != 'shop.example.ru' && "$current" != 'admin@example.ru' ]]; then
    return 0
  fi

  local tmp
  tmp="$(mktemp "${file}.XXXXXX")"
  if ! awk -v key="$key" -v value="$value" '
    BEGIN { replaced = 0 }
    index($0, key "=") == 1 {
      if (!replaced) { print key "=" value; replaced = 1 }
      next
    }
    { print }
    END { if (!replaced) print key "=" value }
  ' "$file" > "$tmp"; then
    rm -f "$tmp"
    return 1
  fi
  chmod 600 "$tmp"
  mv "$tmp" "$file"
}
