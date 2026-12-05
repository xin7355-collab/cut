-- 接力剪 Phase 1 地基：雲端專案、版本快照、單一編輯鎖。
--
-- 設計重點（為什麼這樣寫）：
-- 1. 版本內容存「原文 text」，不存 jsonb：jsonb 會重排欄位順序、吃掉排版，存回去就不是 Editkin 原本那份檔案了。
-- 2. 所有寫入都只能走下面的函式：在同一個交易裡檢查「編輯鎖」與「版本號」，
--    舊內容永遠蓋不掉新內容（VERSION_CONFLICT 時一個字都不寫）。
-- 3. 錯誤用 PostgREST 的 PTxyz 代碼回傳對應的 HTTP 狀態（409 衝突、423 鎖被拿走…），
--    message 是給程式判斷的代碼，hint 是給使用者看的「可以怎麼做」。
-- 4. 免費方案資料庫只有 500 MB：手機存的版本每個專案只留最近 50 版；第 1 版（電腦上傳的原檔）、
--    目前版本、30 天內從電腦上傳的版本一律保留（規格：重要版本至少留 30 天）。
--    每位使用者原文合計超過 300 MiB 就拒絕再存，避免整個資料庫被塞滿變成唯讀。
-- 5. 刪除專案分兩步：先進回收桶（30 天內可還原），再永久刪除；回收桶滿 30 天由排程清掉。

create schema if not exists private;
revoke all on schema private from public;

-- ───────────────────────── 資料表 ─────────────────────────

create table public.projects (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 200),
  -- Editkin 專案檔裡的 id：電腦再上傳同一個專案時用來對應。
  editkin_project_id text check (char_length(editkin_project_id) <= 200),
  head_version integer not null default 1 check (head_version >= 1),
  -- 不是 null 代表在回收桶裡（還原前不能編輯）。
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index projects_owner_updated_idx on public.projects (owner_id, updated_at desc);
create index projects_trash_idx on public.projects (deleted_at) where deleted_at is not null;

create table public.project_versions (
  project_id uuid not null references public.projects (id) on delete cascade,
  version integer not null check (version >= 1),
  -- 這一版是根據哪一版改的；斷線重送時用來判斷「其實已經存過了」。
  parent_version integer check (parent_version >= 1),
  body text not null check (octet_length(body) <= 67108864),
  body_sha256 text not null check (body_sha256 ~ '^[0-9a-f]{64}$'),
  body_bytes integer not null check (body_bytes >= 0),
  schema_version integer,
  editkin_revision integer,
  source text not null check (source in ('desktop', 'mobile', 'restore')),
  device_label text check (char_length(device_label) <= 80),
  message text check (char_length(message) <= 200),
  created_by uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (project_id, version)
);

-- 一個專案同時只有一台裝置能編輯。過期（90 秒沒心跳）後別台才能接手；也可以強制接手。
create table public.editor_locks (
  project_id uuid primary key references public.projects (id) on delete cascade,
  holder_id uuid not null references auth.users (id) on delete cascade,
  -- 每台裝置／每個分頁自己產生的 id：同一個帳號在電腦和手機上也算兩個編輯者。
  session_id uuid not null,
  device_label text check (char_length(device_label) <= 80),
  acquired_at timestamptz not null default now(),
  heartbeat_at timestamptz not null default now(),
  expires_at timestamptz not null
);

-- ───────────────────────── 權限 ─────────────────────────
-- Supabase 預設把 public 的表開放給 anon／authenticated，只靠 RLS 擋；這裡再明確撤掉寫入權，
-- 就算之後有人誤加了寬鬆的 policy，也只能透過函式寫入。

alter table public.projects enable row level security;
alter table public.project_versions enable row level security;
alter table public.editor_locks enable row level security;

revoke all on public.projects, public.project_versions, public.editor_locks from public, anon, authenticated;
grant select on public.projects to authenticated;
grant select on public.project_versions, public.editor_locks to authenticated;

create policy "擁有者可以看自己的專案" on public.projects
  for select to authenticated using (owner_id = (select auth.uid()));
create policy "擁有者可以看自己專案的版本" on public.project_versions
  for select to authenticated using (
    exists (select 1 from public.projects p where p.id = project_id and p.owner_id = (select auth.uid()))
  );
create policy "擁有者可以看自己專案的編輯鎖" on public.editor_locks
  for select to authenticated using (
    exists (select 1 from public.projects p where p.id = project_id and p.owner_id = (select auth.uid()))
  );

-- ───────────────────────── 內部工具函式（不對外開放） ─────────────────────────

create function private.require_user() returns uuid
language plpgsql stable
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise sqlstate 'PT401' using message = 'NOT_SIGNED_IN', hint = '請先登入再使用雲端功能。';
  end if;
  return uid;
end;
$$;

create function private.check_source(p_source text) returns void
language plpgsql immutable
set search_path = ''
as $$
begin
  if p_source is null or p_source not in ('desktop', 'mobile', 'restore') then
    raise sqlstate 'PT400' using message = 'INVALID_INPUT', detail = 'source 必須是 desktop、mobile 或 restore。';
  end if;
end;
$$;

create function private.clean_label(p_label text) returns text
language sql immutable
set search_path = ''
as $$
  select nullif(left(btrim(p_label), 80), '');
$$;

-- 檢查內容並抽出摘要。用 json（不是 jsonb）驗證：只檢查語法、不轉換，較省 CPU，也接受 jsonb 不收的 \u0000。
create function private.inspect_body(p_body text)
returns table (sha256 text, bytes integer, schema_version integer, editkin_revision integer, editkin_id text, doc_name text)
language plpgsql immutable
set search_path = ''
as $$
declare
  doc json;
  v_schema integer;
  v_revision integer;
  v_id text;
  v_name text;
begin
  if p_body is null or octet_length(p_body) = 0 then
    raise sqlstate 'PT422' using message = 'INVALID_BODY', detail = '內容是空的。', hint = '請上傳 Editkin 存出的 .editkin.json 檔。';
  end if;
  if octet_length(p_body) > 67108864 then
    raise sqlstate 'PT413' using message = 'BODY_TOO_LARGE', detail = '超過 64 MiB（Editkin 專案檔的上限）。', hint = '請確認選的是 .editkin.json 專案檔，不是影片。';
  end if;
  begin
    -- 開頭的 BOM 只在檢查時略過；存進資料庫的仍是原文。
    doc := (case when left(p_body, 1) = chr(65279) then substr(p_body, 2) else p_body end)::json;
  exception when others then
    raise sqlstate 'PT422' using message = 'INVALID_BODY', detail = '內容不是有效的 JSON。', hint = '請上傳 Editkin 存出的 .editkin.json 檔。';
  end;
  if json_typeof(doc) is distinct from 'object' then
    raise sqlstate 'PT422' using message = 'INVALID_BODY', detail = '內容不是 Editkin 專案（最外層不是物件）。', hint = '請上傳 Editkin 存出的 .editkin.json 檔。';
  end if;
  -- 摘要欄位只是方便顯示與對應；抽不出來（例如字串裡有 \u0000，轉不成 text）就留空，內容照存，不拒收合法檔案。
  begin
    v_schema := case when json_typeof(doc -> 'schemaVersion') = 'number' and (doc ->> 'schemaVersion') ~ '^[0-9]{1,9}$'
      then (doc ->> 'schemaVersion')::integer end;
    v_revision := case when json_typeof(doc -> 'revision') = 'number' and (doc ->> 'revision') ~ '^[0-9]{1,9}$'
      then (doc ->> 'revision')::integer end;
    v_id := case when json_typeof(doc -> 'id') = 'string' then left(doc ->> 'id', 200) end;
    v_name := case when json_typeof(doc -> 'name') = 'string' then nullif(left(btrim(doc ->> 'name'), 200), '') end;
  exception when others then
    v_schema := null;
    v_revision := null;
    v_id := null;
    v_name := null;
  end;
  return query select encode(pg_catalog.sha256(convert_to(p_body, 'UTF8')), 'hex'), octet_length(p_body), v_schema, v_revision, v_id, v_name;
end;
$$;

-- 每位使用者原文合計上限（壓縮後實際占用更小）。
create function private.check_quota(p_user uuid, p_incoming integer) returns void
language plpgsql stable
set search_path = ''
as $$
declare
  used bigint;
begin
  select coalesce(sum(v.body_bytes), 0) into used
  from public.project_versions v
  join public.projects p on p.id = v.project_id
  where p.owner_id = p_user;
  if used + p_incoming > 314572800 then
    raise sqlstate 'PT507' using message = 'QUOTA_EXCEEDED',
      detail = format('已使用 %s MiB，上限 300 MiB。', round(used / 1048576.0, 1)),
      hint = '雲端空間快滿了：請刪掉不用的專案後再存。';
  end if;
end;
$$;

-- 只留最近 50 版、合計不超過 128 MiB；第 1 版、目前版本、30 天內從電腦上傳的版本永遠保留。
create function private.prune_versions(p_project uuid) returns integer
language plpgsql
set search_path = ''
as $$
declare
  removed integer;
begin
  with ranked as (
    -- 名次與累計大小算「全部版本」：受保護的版本也佔名額，總量才有上限。
    select v.version, v.source, v.created_at,
           row_number() over (order by v.version desc) as newest_rank,
           sum(v.body_bytes) over (order by v.version desc) as running_bytes
    from public.project_versions v
    where v.project_id = p_project and v.version <> 1
  )
  delete from public.project_versions v
  using ranked r, public.projects p
  where v.project_id = p_project
    and v.version = r.version
    and p.id = p_project
    and v.version <> p.head_version
    and not (r.source = 'desktop' and r.created_at > now() - interval '30 days')
    and (r.newest_rank > 50 or r.running_bytes > 134217728);
  get diagnostics removed = row_count;
  return removed;
end;
$$;

create function private.ensure_not_trashed(p_deleted_at timestamptz) returns void
language plpgsql immutable
set search_path = ''
as $$
begin
  if p_deleted_at is not null then
    raise sqlstate 'PT410' using message = 'PROJECT_TRASHED', hint = '這個專案在回收桶裡，請先還原再編輯。';
  end if;
end;
$$;

-- 清掉在回收桶超過 30 天的專案。由排程呼叫（Supabase 的 pg_cron，設定方式見 docs/ARCHITECTURE.md），不對外開放。
create function private.purge_trashed_projects(p_older_than interval default interval '30 days') returns integer
language plpgsql
set search_path = ''
as $$
declare
  removed integer;
begin
  delete from public.projects p where p.deleted_at is not null and p.deleted_at < now() - p_older_than;
  get diagnostics removed = row_count;
  return removed;
end;
$$;

revoke all on all functions in schema private from public;

-- ───────────────────────── 對外函式（App 呼叫） ─────────────────────────

-- 電腦上傳一份 Editkin 專案檔，成為雲端專案的第 1 版。
create function public.create_project(p_body text, p_source text default 'desktop', p_device text default null, p_name text default null)
returns table (project_id uuid, version integer)
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_user();
  info record;
  new_id uuid;
begin
  perform private.check_source(p_source);
  select * into info from private.inspect_body(p_body);
  perform private.check_quota(uid, info.bytes);
  insert into public.projects (owner_id, name, editkin_project_id, head_version)
  values (uid, coalesce(nullif(left(btrim(p_name), 200), ''), info.doc_name, '未命名專案'), info.editkin_id, 1)
  returning id into new_id;
  insert into public.project_versions
    (project_id, version, parent_version, body, body_sha256, body_bytes, schema_version, editkin_revision, source, device_label, created_by)
  values
    (new_id, 1, null, p_body, info.sha256, info.bytes, info.schema_version, info.editkin_revision, p_source, private.clean_label(p_device), uid);
  return query select new_id, 1;
end;
$$;

-- 取得編輯鎖。拿不到時不丟錯，回傳 acquired=false 與目前是哪台裝置在編輯，讓畫面問使用者要不要強制接手。
create function public.acquire_editor_lock(p_project uuid, p_session uuid, p_device text default null, p_force boolean default false)
returns table (acquired boolean, holder_device text, expires_at timestamptz, head_version integer)
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_user();
  head integer;
  trashed_at timestamptz;
  label text := private.clean_label(p_device);
begin
  if p_session is null then
    raise sqlstate 'PT400' using message = 'INVALID_INPUT', detail = '缺少 session id。';
  end if;
  select p.head_version, p.deleted_at into head, trashed_at from public.projects p where p.id = p_project and p.owner_id = uid;
  if not found then
    raise sqlstate 'PT404' using message = 'NOT_FOUND', hint = '找不到這個專案（可能已被刪除）。';
  end if;
  perform private.ensure_not_trashed(trashed_at);
  -- ON CONFLICT 讓「同時搶鎖」只有一個會成功；條件不成立時不寫入任何東西。
  insert into public.editor_locks as l (project_id, holder_id, session_id, device_label, acquired_at, heartbeat_at, expires_at)
  values (p_project, uid, p_session, label, now(), now(), now() + interval '90 seconds')
  on conflict (project_id) do update
    set holder_id = excluded.holder_id,
        session_id = excluded.session_id,
        device_label = excluded.device_label,
        acquired_at = case when l.session_id = excluded.session_id then l.acquired_at else excluded.acquired_at end,
        heartbeat_at = excluded.heartbeat_at,
        expires_at = excluded.expires_at
    where l.session_id = excluded.session_id or l.expires_at <= now() or p_force;
  if found then
    return query select true, label, now() + interval '90 seconds', head;
    return;
  end if;
  return query select false, l.device_label, l.expires_at, head from public.editor_locks l where l.project_id = p_project;
  if not found then
    -- 剛好在這一瞬間被釋放：回報沒拿到，畫面重試即可。
    return query select false, null::text, null::timestamptz, head;
  end if;
end;
$$;

-- 每 30 秒呼叫一次。鎖已經被別台接手時丟 LOCK_LOST；
-- 自己的鎖過期但沒人接手（例如 iPhone 在背景被暫停），直接續上，不打擾使用者。
create function public.heartbeat_editor_lock(p_project uuid, p_session uuid)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_user();
  next_expiry timestamptz;
begin
  update public.editor_locks l
  set heartbeat_at = now(), expires_at = now() + interval '90 seconds'
  where l.project_id = p_project and l.session_id = p_session and l.holder_id = uid
  returning l.expires_at into next_expiry;
  if not found then
    raise sqlstate 'PT423' using message = 'LOCK_LOST',
      hint = '另一台裝置已經接手編輯這個專案。你的修改還在這台裝置上；請重新開啟專案再決定要不要接手。';
  end if;
  return next_expiry;
end;
$$;

create function public.release_editor_lock(p_project uuid, p_session uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_user();
begin
  delete from public.editor_locks l
  where l.project_id = p_project and l.session_id = p_session and l.holder_id = uid;
  return found;
end;
$$;

-- 存一個新版本。必須持有編輯鎖，而且 p_base_version 必須等於雲端目前的版本，
-- 否則丟 VERSION_CONFLICT、什麼都不寫（不會蓋掉別台裝置剛存的內容）。
-- created=false 代表沒有新增版本：內容和目前版本相同，或是斷線重送了已經存過的同一份內容。
create function public.save_version(
  p_project uuid,
  p_session uuid,
  p_base_version integer,
  p_body text,
  p_source text default 'mobile',
  p_device text default null,
  p_message text default null
)
returns table (version integer, body_sha256 text, created boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_user();
  head integer;
  trashed_at timestamptz;
  info record;
  head_sha text;
  head_parent integer;
  head_author uuid;
  next_version integer;
begin
  perform private.check_source(p_source);
  -- 先鎖住專案這一列：同一個專案的存檔排隊一個一個來，版本號不會撞號。
  select p.head_version, p.deleted_at into head, trashed_at from public.projects p where p.id = p_project and p.owner_id = uid for update;
  if not found then
    raise sqlstate 'PT404' using message = 'NOT_FOUND', hint = '找不到這個專案（可能已被刪除）。';
  end if;
  perform private.ensure_not_trashed(trashed_at);
  perform 1 from public.editor_locks l where l.project_id = p_project and l.session_id = p_session and l.holder_id = uid;
  if not found then
    raise sqlstate 'PT423' using message = 'LOCK_LOST',
      hint = '另一台裝置已經接手編輯這個專案，這次沒有存。你的修改還在這台裝置上，可以先存成檔案。';
  end if;
  select * into info from private.inspect_body(p_body);
  select v.body_sha256, v.parent_version, v.created_by into head_sha, head_parent, head_author
  from public.project_versions v where v.project_id = p_project and v.version = head;

  if p_base_version is distinct from head then
    -- 斷線重送：上一次其實已經存成功（同一個人、同樣內容、就在 base 的下一版），當作成功，不報衝突。
    if p_base_version is not null and head = p_base_version + 1 and head_parent = p_base_version
       and head_sha = info.sha256 and head_author = uid then
      return query select head, head_sha, false;
      return;
    end if;
    raise sqlstate 'PT409' using message = 'VERSION_CONFLICT',
      detail = json_build_object('head_version', head, 'base_version', p_base_version)::text,
      hint = '雲端已經有更新的版本（可能是另一台裝置存的）。為了不蓋掉它，這次沒有存；請先下載最新版，再把修改做一次。';
  end if;

  update public.editor_locks l set heartbeat_at = now(), expires_at = now() + interval '90 seconds'
  where l.project_id = p_project;

  -- 內容跟目前版本一模一樣就不新增版本：避免反覆按儲存造成版本洪水。
  if head_sha = info.sha256 then
    return query select head, head_sha, false;
    return;
  end if;

  perform private.check_quota(uid, info.bytes);
  next_version := head + 1;
  insert into public.project_versions
    (project_id, version, parent_version, body, body_sha256, body_bytes, schema_version, editkin_revision, source, device_label, message, created_by)
  values
    (p_project, next_version, head, p_body, info.sha256, info.bytes, info.schema_version, info.editkin_revision, p_source,
     private.clean_label(p_device), nullif(left(btrim(p_message), 200), ''), uid);
  update public.projects p
  set head_version = next_version, updated_at = now(), name = coalesce(info.doc_name, p.name)
  where p.id = p_project;
  perform private.prune_versions(p_project);
  return query select next_version, info.sha256, true;
end;
$$;

-- 刪除第一步：移到回收桶（可還原），同時放掉編輯鎖。重複呼叫不會改變原本進回收桶的時間。
create function public.trash_project(p_project uuid)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_user();
  trashed timestamptz;
begin
  update public.projects p set deleted_at = coalesce(p.deleted_at, now())
  where p.id = p_project and p.owner_id = uid
  returning p.deleted_at into trashed;
  if not found then
    raise sqlstate 'PT404' using message = 'NOT_FOUND', hint = '找不到這個專案（可能已被刪除）。';
  end if;
  delete from public.editor_locks l where l.project_id = p_project;
  return trashed;
end;
$$;

create function public.restore_project(p_project uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_user();
begin
  update public.projects p set deleted_at = null where p.id = p_project and p.owner_id = uid;
  if not found then
    raise sqlstate 'PT404' using message = 'NOT_FOUND', hint = '找不到這個專案（可能已超過 30 天被清掉）。';
  end if;
  return true;
end;
$$;

-- 刪除第二步：永久刪除（版本、鎖一起刪），只接受已經在回收桶裡的專案，避免一鍵誤刪。
create function public.purge_project(p_project uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := private.require_user();
  trashed_at timestamptz;
begin
  select p.deleted_at into trashed_at from public.projects p where p.id = p_project and p.owner_id = uid for update;
  if not found then
    raise sqlstate 'PT404' using message = 'NOT_FOUND', hint = '找不到這個專案（可能已被刪除）。';
  end if;
  if trashed_at is null then
    raise sqlstate 'PT409' using message = 'NOT_IN_TRASH', hint = '要先把專案移到回收桶，才能永久刪除。';
  end if;
  delete from public.projects p where p.id = p_project;
  return true;
end;
$$;

revoke execute on function public.create_project(text, text, text, text) from public, anon;
revoke execute on function public.acquire_editor_lock(uuid, uuid, text, boolean) from public, anon;
revoke execute on function public.heartbeat_editor_lock(uuid, uuid) from public, anon;
revoke execute on function public.release_editor_lock(uuid, uuid) from public, anon;
revoke execute on function public.save_version(uuid, uuid, integer, text, text, text, text) from public, anon;
grant execute on function public.create_project(text, text, text, text) to authenticated;
grant execute on function public.acquire_editor_lock(uuid, uuid, text, boolean) to authenticated;
grant execute on function public.heartbeat_editor_lock(uuid, uuid) to authenticated;
grant execute on function public.release_editor_lock(uuid, uuid) to authenticated;
grant execute on function public.save_version(uuid, uuid, integer, text, text, text, text) to authenticated;
revoke execute on function public.trash_project(uuid) from public, anon;
revoke execute on function public.restore_project(uuid) from public, anon;
revoke execute on function public.purge_project(uuid) from public, anon;
grant execute on function public.trash_project(uuid) to authenticated;
grant execute on function public.restore_project(uuid) to authenticated;
grant execute on function public.purge_project(uuid) to authenticated;
