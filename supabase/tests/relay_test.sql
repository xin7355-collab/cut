-- 資料庫功能測試：權限（RLS 與撤權）、編輯鎖、版本衝突保護、斷線重送、版本保留上限、空間上限。
-- 由 supabase/tests/run.sh 在暫時的 PostgreSQL 裡執行；任何一項失敗都會中止並回傳非 0。
\set ON_ERROR_STOP 1
\set QUIET 1
set client_min_messages = notice;
-- 查詢結果不印出來（只看 ok／FAIL 訊息）；\gset 取值不受影響。
\o /dev/null

-- ── 測試小工具 ──
create schema tests;

create function tests.ok(condition boolean, label text) returns void
language plpgsql as $$
begin
  if condition is not true then
    raise exception 'FAIL: %', label;
  end if;
  raise notice 'ok - %', label;
end;
$$;

-- 執行一段 SQL，預期它失敗，而且「SQLSTATE 訊息」符合 expected（可用 % 萬用字元）。
create function tests.throws(statement text, expected text, label text) returns void
language plpgsql as $$
declare
  got text;
begin
  begin
    execute statement;
  exception when others then
    got := sqlstate || ' ' || sqlerrm;
    if got like expected then
      raise notice 'ok - %', label;
      return;
    end if;
    raise exception 'FAIL: %（預期 %，實際 %）', label, expected, got;
  end;
  raise exception 'FAIL: %（預期失敗 %，結果卻成功了）', label, expected;
end;
$$;

create function tests.login(uid uuid) returns void
language sql as $$
  -- 沒登入時 Supabase 仍會帶 JWT 內容（例如 {"role":"anon"}），只是沒有 sub。
  select set_config('request.jwt.claims', case when uid is null then '{"role":"anon"}' else json_build_object('sub', uid)::text end, false);
$$;

grant usage on schema tests to anon, authenticated;
grant execute on all functions in schema tests to anon, authenticated;

\set alice '''aaaaaaaa-0000-4000-8000-000000000001'''
\set bob '''bbbbbbbb-0000-4000-8000-000000000002'''
\set phone '''11111111-1111-4111-8111-111111111111'''
\set desktop '''22222222-2222-4222-8222-222222222222'''
insert into auth.users (id) values (:alice), (:bob);

-- 範例專案原文（psql 讀檔會去掉結尾換行，這裡補回來：要驗證「一個位元組都不差」）。
\set fixture `cat tests/fixtures/penghu-trip.editkin.json`
select :'fixture' || E'\n' as fixture_text \gset

-- ── 1. 沒登入不能用 ──
set role anon;
select tests.throws($$select public.create_project('{}')$$, '42501 permission denied for function create_project', '匿名角色不能呼叫函式');
select tests.throws($$select count(*) from public.projects$$, '42501 permission denied for table projects', '匿名角色不能讀資料表');
reset role;
set role authenticated;
select tests.login(null);
select tests.throws($$select public.create_project('{}')$$, 'PT401 NOT_SIGNED_IN', '登入角色但沒有使用者 id：NOT_SIGNED_IN');

-- ── 2. 建立專案：原文一字不差 ──
select tests.login(:alice);
select project_id as pid, version as v from public.create_project(:'fixture_text', 'desktop', 'MacBook') \gset
select tests.ok(:v = 1, '建立專案得到第 1 版');
select tests.ok((select name from public.projects where id = :'pid') = '澎湖旅遊紀錄', '專案名稱取自檔案的 name');
select tests.ok((select body = :'fixture_text' from public.project_versions where project_id = :'pid' and version = 1), '存進去的原文一字不差（含排版與結尾換行）');
select tests.ok((select body_sha256 = encode(sha256(convert_to(:'fixture_text', 'UTF8')), 'hex') from public.project_versions where project_id = :'pid'), 'SHA-256 正確');
select tests.ok((select schema_version = 8 and editkin_revision = 3 and source = 'desktop' and device_label = 'MacBook'
                 from public.project_versions where project_id = :'pid'), '摘要欄位（schemaVersion、revision、來源、裝置）');

-- ── 3. 直接改資料表一律被擋：只能透過函式寫入 ──
select tests.throws(format('insert into public.projects (owner_id, name) values (%L, %L)', :alice, 'x'), '42501 permission denied%', '不能直接新增專案');
select tests.throws(format('update public.projects set head_version = 99 where id = %L', :'pid'), '42501 permission denied%', '不能直接改版本號');
select tests.throws(format('update public.project_versions set body = %L where project_id = %L', '{}', :'pid'), '42501 permission denied%', '不能直接改版本內容');
select tests.throws(format('delete from public.project_versions where project_id = %L', :'pid'), '42501 permission denied%', '不能直接刪版本');
select tests.throws(format('insert into public.editor_locks (project_id, holder_id, session_id, expires_at) values (%L, %L, %L, now())', :'pid', :alice, :phone), '42501 permission denied%', '不能直接寫編輯鎖');

-- ── 4. 別人看不到、碰不到 ──
select tests.login(:bob);
select tests.ok((select count(*) from public.projects where id = :'pid') = 0, '別人看不到這個專案');
select tests.ok((select count(*) from public.project_versions where project_id = :'pid') = 0, '別人看不到版本內容');
select tests.throws(format('select public.acquire_editor_lock(%L, %L)', :'pid', :desktop), 'PT404 NOT_FOUND', '別人拿不到編輯鎖');
select tests.throws(format('select public.save_version(%L, %L, 1, %L)', :'pid', :desktop, '{}'), 'PT404 NOT_FOUND', '別人存不了版本');
select tests.throws(format('select public.trash_project(%L)', :'pid'), 'PT404 NOT_FOUND', '別人不能把它移到回收桶');
select tests.throws(format('delete from public.projects where id = %L', :'pid'), '42501 permission denied%', '不能直接刪除專案（只能走回收桶）');

-- ── 5. 編輯鎖 ──
select tests.login(:alice);
select tests.ok((select acquired from public.acquire_editor_lock(:'pid', :phone, 'iPhone')), '手機拿到編輯鎖');
select tests.ok((select acquired from public.acquire_editor_lock(:'pid', :phone, 'iPhone')), '同一台再拿一次：續用');
select tests.ok((select not acquired and holder_device = 'iPhone' from public.acquire_editor_lock(:'pid', :desktop, 'MacBook')),
                '電腦拿不到，並且知道是 iPhone 在編輯');
select tests.ok((select acquired from public.acquire_editor_lock(:'pid', :desktop, 'MacBook', true)), '電腦可以強制接手');
select tests.throws(format('select public.heartbeat_editor_lock(%L, %L)', :'pid', :phone), 'PT423 LOCK_LOST', '被接手後手機的心跳得到 LOCK_LOST');
select tests.ok((select not acquired from public.acquire_editor_lock(:'pid', :phone, 'iPhone')), '電腦還在編輯時手機不能直接拿回');
reset role;
update public.editor_locks set expires_at = now() - interval '1 second' where project_id = :'pid';
set role authenticated;
select tests.ok((select acquired from public.acquire_editor_lock(:'pid', :phone, 'iPhone')), '電腦的鎖過期後手機可以拿');
reset role;
update public.editor_locks set expires_at = now() - interval '5 minutes' where project_id = :'pid';
set role authenticated;
select tests.ok((select public.heartbeat_editor_lock(:'pid', :phone) > now()), '自己的鎖過期但沒人接手（iPhone 在背景）：心跳直接續上');

-- ── 6. 存檔與版本衝突保護 ──
\set body2 '{"schemaVersion":8,"revision":4,"id":"project-penghu","name":"澎湖旅遊紀錄 v2"}'
\set body3 '{"schemaVersion":8,"revision":4,"id":"project-penghu","name":"別台裝置的修改"}'
select tests.ok((select version = 2 and created from public.save_version(:'pid', :phone, 1, :'body2', 'mobile', 'iPhone', '改字幕')), '根據第 1 版存檔 → 第 2 版');
select tests.ok((select head_version = 2 and name = '澎湖旅遊紀錄 v2' from public.projects where id = :'pid'), '專案指向第 2 版、名稱跟著檔案更新');
select tests.ok((select version = 2 and not created from public.save_version(:'pid', :phone, 2, :'body2')), '內容沒變再存一次：不新增版本');
select tests.ok((select version = 2 and not created from public.save_version(:'pid', :phone, 1, :'body2')), '斷線重送（同內容、同 base）：當作已經存好，不報衝突');
select tests.throws(format('select public.save_version(%L, %L, 1, %L)', :'pid', :phone, :'body3'), 'PT409 VERSION_CONFLICT', '用舊版本號存不同內容：VERSION_CONFLICT');
select tests.ok((select count(*) = 2 from public.project_versions where project_id = :'pid'), '衝突時沒有新增任何版本');
select tests.ok((select body = :'body2' from public.project_versions where project_id = :'pid' and version = 2), '衝突時第 2 版內容沒被蓋掉');
select tests.throws(format('select public.save_version(%L, %L, 2, %L)', :'pid', :desktop, :'body3'), 'PT423 LOCK_LOST', '沒有編輯鎖不能存');
select tests.throws(format('select public.save_version(%L, %L, 2, %L)', :'pid', :phone, 'not json'), 'PT422 INVALID_BODY', '不是 JSON：INVALID_BODY');
select tests.throws(format('select public.save_version(%L, %L, 2, %L)', :'pid', :phone, '[1,2]'), 'PT422 INVALID_BODY', '最外層不是物件：INVALID_BODY');
select tests.throws(format('select public.save_version(%L, %L, 2, %L)', :'pid', :phone, ''), 'PT422 INVALID_BODY', '空內容：INVALID_BODY');
select tests.throws(format('select public.save_version(%L, %L, 2, %L, %L)', :'pid', :phone, :'body3', 'hacker'), 'PT400 INVALID_INPUT', '來源不在清單：INVALID_INPUT');
select tests.ok((select version = 3 from public.save_version(:'pid', :phone, 2, E'﻿{"name":"有 BOM"}')), '開頭有 BOM 的檔案可以存');
select tests.ok((select left(body, 1) = chr(65279) from public.project_versions where project_id = :'pid' and version = 3), 'BOM 原樣保留');
select tests.ok((select version = 4 from public.save_version(:'pid', :phone, 3, '{"text":"\u0000"}')), 'jsonb 不收的 \u0000 也能存（用 json 驗證）');

-- ── 7. 版本保留上限：第 1 版＋最近 50 版 ──
select project_id as pid2 from public.create_project('{"name":"保留測試"}', 'desktop') \gset
select tests.ok((select acquired from public.acquire_editor_lock(:'pid2', :phone)), '第二個專案拿到鎖');
select count(*) as saved from generate_series(1, 55) as n, lateral public.save_version(:'pid2', :phone, n, format('{"n":%s}', n)) \gset
select tests.ok(:saved = 55, '連續存 55 版');
select tests.ok((select count(*) = 51 from public.project_versions where project_id = :'pid2'), '只留 51 版（第 1 版＋最近 50 版）');
select tests.ok((select min(version) = 7 from public.project_versions where project_id = :'pid2' and version <> 1), '最舊的第 2～6 版被清掉');
select tests.ok((select head_version = 56 from public.projects where id = :'pid2'), '目前版本是第 56 版');

-- 30 天內從電腦上傳的版本是重要版本：超過 50 版也不清；超過 30 天的就照一般規則清。
select project_id as pid3 from public.create_project('{"name":"電腦版本保留"}', 'desktop') \gset
select tests.ok((select acquired from public.acquire_editor_lock(:'pid3', :desktop)), '第三個專案拿到鎖');
select count(*) as saved from generate_series(1, 55) as n, lateral public.save_version(:'pid3', :desktop, n, format('{"n":%s}', n), 'desktop') \gset
select tests.ok((select count(*) = 56 from public.project_versions where project_id = :'pid3'), '30 天內的 55 個電腦版本全部保留');
reset role;
update public.project_versions set created_at = now() - interval '31 days' where project_id = :'pid3' and version between 2 and 10;
set role authenticated;
select tests.ok((select version = 57 from public.save_version(:'pid3', :desktop, 56, '{"n":"new"}', 'desktop')), '再存一版');
select tests.ok((select count(*) = 0 from public.project_versions where project_id = :'pid3' and version between 2 and 7), '超過 30 天又排在 50 版之外的舊版本被清掉');
select tests.ok((select count(*) = 3 from public.project_versions where project_id = :'pid3' and version between 8 and 10), '超過 30 天但還在最近 50 版內的保留');

-- ── 8. 空間上限 ──
reset role;
-- 模擬已經用掉 300 MiB（直接寫一筆假的大小紀錄；只有測試用的超級使用者能這樣做）。
insert into public.project_versions (project_id, version, body, body_sha256, body_bytes, source, created_by)
values (:'pid2', 1000, '{}', repeat('0', 64), 314572800, 'desktop', :alice);
set role authenticated;
select tests.throws(format('select public.save_version(%L, %L, 56, %L)', :'pid2', :phone, '{"n":"full"}'), 'PT507 QUOTA_EXCEEDED', '超過空間上限：QUOTA_EXCEEDED');
select tests.throws($$select public.create_project('{"name":"再一個"}')$$, 'PT507 QUOTA_EXCEEDED', '超過上限也不能建新專案');

-- ── 9. 釋放鎖、回收桶、永久刪除 ──
select tests.ok((select not public.release_editor_lock(:'pid', :desktop)), '別台裝置釋放不了不是自己的鎖');
select tests.ok((select public.release_editor_lock(:'pid', :phone)), '持有者可以釋放');
select tests.ok((select count(*) = 0 from public.editor_locks where project_id = :'pid'), '鎖已移除');

select tests.throws(format('select public.purge_project(%L)', :'pid2'), 'PT409 NOT_IN_TRASH', '還沒進回收桶不能永久刪除');
select tests.ok((select public.trash_project(:'pid2') is not null), '移到回收桶');
select tests.ok((select count(*) = 0 from public.editor_locks where project_id = :'pid2'), '進回收桶時放掉編輯鎖');
select tests.throws(format('select public.acquire_editor_lock(%L, %L)', :'pid2', :phone), 'PT410 PROJECT_TRASHED', '回收桶裡的專案不能編輯');
select tests.ok((select public.restore_project(:'pid2')), '從回收桶還原');
select tests.ok((select acquired from public.acquire_editor_lock(:'pid2', :phone)), '還原後可以再編輯');
select tests.ok((select public.trash_project(:'pid2') is not null and public.purge_project(:'pid2')), '回收桶裡的專案可以永久刪除');
reset role;
select tests.ok((select count(*) = 0 from public.project_versions where project_id = :'pid2'), '永久刪除時版本一起刪掉');
select tests.ok((select count(*) = 0 from public.editor_locks where project_id = :'pid2'), '永久刪除時鎖一起刪掉');

-- 排程清理：回收桶超過 30 天的才清掉。
insert into public.projects (id, owner_id, name, deleted_at) values
  ('cccccccc-0000-4000-8000-000000000031', :alice, '回收 31 天', now() - interval '31 days'),
  ('cccccccc-0000-4000-8000-000000000029', :alice, '回收 29 天', now() - interval '29 days');
select tests.ok((select private.purge_trashed_projects() = 1), '排程清理只清掉超過 30 天的 1 個');
select tests.ok((select count(*) = 1 from public.projects where id = 'cccccccc-0000-4000-8000-000000000029'), '未滿 30 天的還在回收桶');
set role authenticated;
select tests.throws($$select private.purge_trashed_projects()$$, '42501 permission denied%', 'App 不能呼叫內部清理函式');

\o
\echo 'relay_test.sql：全部通過'
