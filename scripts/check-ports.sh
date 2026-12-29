#!/usr/bin/env bash
set -euo pipefail

# Скрипт ТОЛЬКО для чтения: ничего не останавливает, не удаляет и не меняет на сервере.
# Использование:
#   ./scripts/check-ports.sh
#   ./scripts/check-ports.sh 80 443 3010

DEFAULT_APP_PORT="${APP_PORT:-3000}"
if [ "$#" -gt 0 ]; then
  PORTS=("$@")
else
  PORTS=(80 443 "$DEFAULT_APP_PORT")
fi

echo "=== Проверка окружения (только чтение, сервисы не затрагиваются) ==="
echo "Дата: $(date -u '+%Y-%m-%d %H:%M:%S UTC')"

if command -v docker >/dev/null 2>&1; then
  echo "Docker: $(docker --version)"
  if docker compose version >/dev/null 2>&1; then
    echo "Docker Compose: $(docker compose version)"
  else
    echo "Docker Compose: НЕ найден (установите плагин docker-compose-plugin)"
  fi
else
  echo "Docker: НЕ найден"
fi

echo "Свободное место на диске (.):"
df -h . | tail -n 1

echo ""
echo "=== Проверка занятых портов ==="

LISTEN_TCP=""
LISTEN_UDP=""
if command -v ss >/dev/null 2>&1; then
  LISTEN_TCP="$(ss -H -ltnp 2>/dev/null || ss -H -ltn 2>/dev/null || true)"
  LISTEN_UDP="$(ss -H -lunp 2>/dev/null || ss -H -lun 2>/dev/null || true)"
elif command -v netstat >/dev/null 2>&1; then
  LISTEN_TCP="$(netstat -ltnp 2>/dev/null || netstat -ltn 2>/dev/null || true)"
  LISTEN_UDP="$(netstat -lunp 2>/dev/null || netstat -lun 2>/dev/null || true)"
elif command -v lsof >/dev/null 2>&1; then
  LISTEN_TCP="$(lsof -nP -iTCP -sTCP:LISTEN 2>/dev/null || true)"
  LISTEN_UDP="$(lsof -nP -iUDP 2>/dev/null || true)"
else
  echo "Внимание: не найдены утилиты ss, netstat или lsof. Проверка портов невозможна."
  exit 1
fi

DOCKER_PS=""
if command -v docker >/dev/null 2>&1; then
  DOCKER_PS="$(docker ps --format '{{.Names}}\t{{.Ports}}' 2>/dev/null || true)"
fi

port_busy_tcp() {
  local p="$1"
  printf '%s\n' "$LISTEN_TCP" | grep -Eq "(:|\\.)${p}[[:space:]]"
}

port_busy_udp() {
  local p="$1"
  printf '%s\n' "$LISTEN_UDP" | grep -Eq "(:|\\.)${p}[[:space:]]"
}

show_owners() {
  local proto="$1"
  local p="$2"
  local dump="$3"
  local matches
  matches="$(printf '%s\n' "$dump" | grep -E "(:|\\.)${p}[[:space:]]" || true)"
  if [ -n "$matches" ]; then
    while IFS= read -r line; do
      echo "    [$proto] $line"
    done <<< "$matches"
  fi
  if [ -n "$DOCKER_PS" ]; then
    local dmatches
    dmatches="$(printf '%s\n' "$DOCKER_PS" | grep -E "(:${p}->|:${p}/)" || true)"
    if [ -n "$dmatches" ]; then
      while IFS= read -r dline; do
        echo "    [docker] $dline"
      done <<< "$dmatches"
    fi
  fi
}

ANY_BUSY=0
HTTP_HTTPS_BUSY=0
APP_PORT_BUSY=0
CHECKED_APP_PORT="${PORTS[${#PORTS[@]}-1]}"
if [ "$#" -eq 0 ]; then
  CHECKED_APP_PORT="$DEFAULT_APP_PORT"
fi

for port in "${PORTS[@]}"; do
  tcp_busy=0
  udp_busy=0

  if port_busy_tcp "$port"; then
    tcp_busy=1
  fi
  if [ "$port" = "443" ] && port_busy_udp "$port"; then
    udp_busy=1
  fi

  if [ "$tcp_busy" -eq 1 ] || [ "$udp_busy" -eq 1 ]; then
    echo "ЗАНЯТ  порт ${port}"
    [ "$tcp_busy" -eq 1 ] && show_owners "TCP" "$port" "$LISTEN_TCP"
    [ "$udp_busy" -eq 1 ] && show_owners "UDP" "$port" "$LISTEN_UDP"
    ANY_BUSY=1
    if [ "$port" = "80" ] || [ "$port" = "443" ]; then
      HTTP_HTTPS_BUSY=1
    fi
    if [ "$port" = "$CHECKED_APP_PORT" ] && [ "$port" != "80" ] && [ "$port" != "443" ]; then
      APP_PORT_BUSY=1
    fi
  else
    echo "СВОБОДЕН порт ${port}"
  fi
done

if [ -n "$DOCKER_PS" ]; then
  echo ""
  echo "=== Запущенные Docker-контейнеры (справочно) ==="
  printf '%s\n' "$DOCKER_PS"
fi

echo ""
echo "=== Итог и рекомендация ==="
if [ "$ANY_BUSY" -eq 0 ]; then
  echo "Все проверенные порты свободны."
  echo "Можно запускать Вариант А (приложение + Caddy с автоматическим HTTPS):"
  echo "  docker compose --profile https up -d --build"
  exit 0
fi

echo "Обнаружены занятые порты. НИЧЕГО не останавливайте, если там работают другие сервисы!"
if [ "$HTTP_HTTPS_BUSY" -eq 1 ]; then
  echo "- Порты 80/443 заняты: НЕ используйте --profile https (Caddy)."
  echo "  Используйте Вариант Б: запустите только контейнер приложения на свободном локальном порту"
  echo "    docker compose up -d --build"
  echo "  и добавьте reverse proxy (с WebSocket для /socket.io/) в ваш существующий Nginx или Caddy (см. README.md)."
fi
if [ "$APP_PORT_BUSY" -eq 1 ]; then
  echo "- Порт ${CHECKED_APP_PORT} занят: укажите свободный порт в .env (например, APP_PORT=3010)"
  echo "  и перепроверьте: ./scripts/check-ports.sh 80 443 3010"
fi
echo ""
echo "Код возврата: 2 (часть портов занята)."
exit 2
