#!/usr/bin/env bash
# Private MySQL + Redis for local development and tests.
# Data lives in ./.dev (gitignored). Does not touch any system MySQL/Redis instance.
#   MySQL: 127.0.0.1:3307  user root (no password), database xrpl_tools (+ xrpl_tools_test)
#   Redis: 127.0.0.1:6391  no password
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEV="$ROOT/.dev"
MY_PORT="${DEV_MYSQL_PORT:-3307}"
RD_PORT="${DEV_REDIS_PORT:-6391}"
# AppArmor's mysqld profile may block data dirs outside /var/lib/mysql and /tmp;
# set DEV_MYSQL_DATADIR (e.g. /tmp/xrpl-tools-mysql) if initialization fails.
MY_DATA="${DEV_MYSQL_DATADIR:-$DEV/mysql-data}"
MY_RUN="$(dirname "$MY_DATA")/mysql-run"   # socket/pid/log next to the data dir (same AppArmor rules)
mkdir -p "$MY_DATA" "$MY_RUN" "$DEV/redis" "$DEV/run"

mysql_cli() { mysql --protocol=TCP -h127.0.0.1 -P"$MY_PORT" -uroot "$@"; }

start_mysql() {
  if mysql_cli -e 'SELECT 1' >/dev/null 2>&1; then echo "mysql: already running on $MY_PORT"; return; fi
  if [ ! -d "$MY_DATA/mysql" ]; then
    echo "mysql: initializing data dir"
    mysqld --no-defaults --initialize-insecure --datadir="$MY_DATA" >"$DEV/run/mysql-init.log" 2>&1 \
      || { echo "mysql: init failed, see $DEV/run/mysql-init.log (try DEV_MYSQL_DATADIR=/tmp/xrpl-tools-mysql)"; exit 1; }
  fi
  nohup mysqld --no-defaults --datadir="$MY_DATA" --port="$MY_PORT" --bind-address=127.0.0.1 \
    --socket="$MY_RUN/mysql.sock" --mysqlx=OFF --pid-file="$MY_RUN/mysql.pid" \
    --log-error="$MY_RUN/mysql.err" </dev/null >/dev/null 2>&1 &
  for _ in $(seq 1 60); do mysql_cli -e 'SELECT 1' >/dev/null 2>&1 && break; sleep 0.5; done
  mysql_cli -e "CREATE DATABASE IF NOT EXISTS xrpl_tools CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
                CREATE DATABASE IF NOT EXISTS xrpl_tools_test CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;"
  echo "mysql: running on 127.0.0.1:$MY_PORT"
}

start_redis() {
  if redis-cli -p "$RD_PORT" ping >/dev/null 2>&1; then echo "redis: already running on $RD_PORT"; return; fi
  redis-server --port "$RD_PORT" --bind 127.0.0.1 --dir "$DEV/redis" --daemonize yes \
    --pidfile "$DEV/run/redis.pid" --logfile "$DEV/run/redis.log" --save "" --appendonly no
  for _ in $(seq 1 20); do redis-cli -p "$RD_PORT" ping >/dev/null 2>&1 && break; sleep 0.25; done
  echo "redis: running on 127.0.0.1:$RD_PORT"
}

stop_all() {
  [ -f "$MY_RUN/mysql.pid" ] && kill "$(cat "$MY_RUN/mysql.pid")" 2>/dev/null && echo "mysql: stopped" || true
  [ -f "$DEV/run/redis.pid" ] && kill "$(cat "$DEV/run/redis.pid")" 2>/dev/null && echo "redis: stopped" || true
}

case "${1:-start}" in
  start) start_mysql; start_redis ;;
  stop) stop_all ;;
  *) echo "usage: $0 start|stop"; exit 1 ;;
esac
