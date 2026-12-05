#!/usr/bin/env bash
# 資料庫測試（本機與 CI 共用）：開一個暫時的 PostgreSQL（只用 Unix socket，不開網路埠、不碰任何正式資料庫），
# 套用模擬的 Supabase 環境與正式 migrations，再跑功能測試與併發測試。跑完自動關掉並刪除。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"

PG_BIN="${PG_BIN:-$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -n 1)}"
if [ -z "$PG_BIN" ] || [ ! -x "$PG_BIN/initdb" ]; then
  echo "找不到 PostgreSQL（initdb）。Ubuntu 請安裝：sudo apt-get install -y postgresql；或用 PG_BIN 指定 bin 資料夾。" >&2
  exit 1
fi

WORK="$(mktemp -d)"
RUN_AS=()
# initdb 不能用 root 跑（容器裡常見）：改用 postgres 使用者。
if [ "$(id -u)" = "0" ]; then
  id postgres >/dev/null 2>&1 || { echo "用 root 執行時需要系統上有 postgres 使用者。" >&2; exit 1; }
  RUN_AS=(runuser -u postgres --)
  chown postgres "$WORK"
fi

cleanup() {
  "${RUN_AS[@]}" "$PG_BIN/pg_ctl" -D "$WORK/data" -m immediate stop >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT

"${RUN_AS[@]}" "$PG_BIN/initdb" -D "$WORK/data" -U postgres -A trust -E UTF8 --locale=C.UTF-8 >/dev/null
"${RUN_AS[@]}" "$PG_BIN/pg_ctl" -D "$WORK/data" -l "$WORK/postgres.log" -w \
  -o "-c listen_addresses='' -k $WORK -p 54329 -c max_connections=60" start >/dev/null

export PGHOST="$WORK" PGPORT=54329 PGUSER=postgres PGDATABASE=postgres

psql -X -q -v ON_ERROR_STOP=1 -f supabase/tests/stub_supabase.sql
for migration in supabase/migrations/*.sql; do
  echo "套用 $migration"
  psql -X -q -v ON_ERROR_STOP=1 -f "$migration"
done

psql -X -q -v ON_ERROR_STOP=1 -f supabase/tests/relay_test.sql 2>&1 | sed 's/^psql:[^:]*:[0-9]*: NOTICE:  //'
bash supabase/tests/concurrency_test.sh
echo "資料庫測試全部通過"
