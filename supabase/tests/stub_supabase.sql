-- 只給本機／CI 測試用：在一般 PostgreSQL 裡模擬 Supabase 提供的角色、auth schema 與 auth.uid()。
-- 正式環境由 Supabase 提供這些東西，不要把這個檔案套用到正式資料庫。

create role anon nologin noinherit;
create role authenticated nologin noinherit;
create role service_role nologin noinherit bypassrls;

create schema auth;
create table auth.users (
  id uuid primary key,
  email text
);

-- 與 Supabase Auth 的定義相同：先讀舊的 request.jwt.claim.sub，再讀 request.jwt.claims 裡的 sub。
create function auth.uid() returns uuid
language sql stable
as $$
  select nullif(
    coalesce(
      current_setting('request.jwt.claim.sub', true),
      (current_setting('request.jwt.claims', true)::jsonb ->> 'sub')
    ),
    ''
  )::uuid
$$;

grant usage on schema auth to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;

-- 模擬 Supabase 的寬鬆預設：public 裡新建的表與函式自動開放給 anon／authenticated。
-- 測試要在這個前提下證明 migration 自己有把權限收緊，而不是剛好沒開。
grant usage on schema public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
