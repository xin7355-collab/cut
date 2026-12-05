#!/usr/bin/env bash
# 併發測試：很多台裝置在同一瞬間搶編輯鎖、用同一個版本號存檔，結果都必須「剛好一個成功」。
# 由 run.sh 呼叫（PGHOST 等連線設定已經指向暫時的測試資料庫）。
set -euo pipefail

WORKERS="${WORKERS:-12}"
ALICE='aaaaaaaa-0000-4000-8000-000000000001'
PHONE='33333333-3333-4333-8333-333333333333'
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

fail() { echo "FAIL: $*" >&2; exit 1; }
sql() { psql -X -q -t -A -v ON_ERROR_STOP=1 "$@"; }

psql -X -q -v ON_ERROR_STOP=1 -c "insert into auth.users (id) values ('$ALICE') on conflict do nothing"
cat > "$TMP/as-alice.sql" <<SQL
set role authenticated;
set request.jwt.claims to '{"sub":"$ALICE"}';
SQL

pid="$(sql -f "$TMP/as-alice.sql" -c "select project_id from public.create_project('{\"name\":\"併發測試\"}', 'desktop')")"
[ -n "$pid" ] || fail "建立專案失敗"

# 所有連線先睡到同一個時間點再動作，讓請求真的同時抵達。
barrier() {
  local start="$1"
  printf "do \$\$ begin perform pg_sleep(greatest(0, extract(epoch from ('%s'::timestamptz - clock_timestamp())))); end \$\$;" "$start"
}

# ── 1. 同時搶鎖：只有一台拿到 ──
start="$(sql -c "select (clock_timestamp() + interval '1.5 seconds')::text")"
for i in $(seq 1 "$WORKERS"); do
  sql -f "$TMP/as-alice.sql" -c "$(barrier "$start")" \
    -c "select acquired from public.acquire_editor_lock('$pid', gen_random_uuid(), 'worker-$i')" >"$TMP/lock-$i.out" 2>&1 &
done
wait
granted="$(cat "$TMP"/lock-*.out | grep -c '^t$' || true)"
refused="$(cat "$TMP"/lock-*.out | grep -c '^f$' || true)"
[ "$granted" = 1 ] || fail "同時搶鎖應該剛好 1 台拿到，實際 $granted 台（拒絕 $refused 台）"
[ "$refused" = "$((WORKERS - 1))" ] || fail "其餘 $((WORKERS - 1)) 台應該被拒絕，實際 $refused 台"
echo "ok - $WORKERS 台同時搶編輯鎖：剛好 1 台拿到"

# ── 2. 同一個版本號同時存不同內容：只有一筆成功，其餘 VERSION_CONFLICT，不會互相蓋掉 ──
sql -f "$TMP/as-alice.sql" -c "select acquired from public.acquire_editor_lock('$pid', '$PHONE', 'iPhone', true)" | grep -q '^t$' \
  || fail "強制接手失敗"
start="$(sql -c "select (clock_timestamp() + interval '1.5 seconds')::text")"
for i in $(seq 1 "$WORKERS"); do
  sql -f "$TMP/as-alice.sql" -c "$(barrier "$start")" \
    -c "select version from public.save_version('$pid', '$PHONE', 1, '{\"worker\":$i}')" >"$TMP/save-$i.out" 2>&1 &
done
wait || true
saved="$(cat "$TMP"/save-*.out | grep -c '^2$' || true)"
conflicts="$(cat "$TMP"/save-*.out | grep -c 'VERSION_CONFLICT' || true)"
[ "$saved" = 1 ] || { cat "$TMP"/save-*.out >&2; fail "應該剛好 1 筆存成第 2 版，實際 $saved 筆"; }
[ "$conflicts" = "$((WORKERS - 1))" ] || { cat "$TMP"/save-*.out >&2; fail "其餘應該都是 VERSION_CONFLICT，實際 $conflicts 筆"; }
state="$(sql -c "select p.head_version || '/' || count(v.*) from public.projects p join public.project_versions v on v.project_id = p.id where p.id = '$pid' group by p.head_version")"
[ "$state" = "2/2" ] || fail "存完應該是第 2 版、共 2 版，實際 $state"
echo "ok - $WORKERS 台同時用第 1 版存檔：1 筆成功、$((WORKERS - 1)) 筆 VERSION_CONFLICT，沒有互相蓋掉"
