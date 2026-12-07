-- =====================================================================
-- EasyBILL  STAGE 3 / 5 : Super Admin authorization
-- Creates super_admins + is_super_admin() + admin_list_super_admins().
-- Ordinary users can NEVER insert/update/delete super_admins: no table
-- privileges are granted, RLS has no write policy, and the only way in
-- is the SQL editor / service role (bootstrap below) or a Super Admin RPC (stage 5).
-- Not required for normal users to log in.
-- Rollback: supabase/rollback/20261117_03_rollback.sql
--
-- FIRST SUPER ADMIN BOOTSTRAP (run manually, once, in Supabase SQL Editor,
-- AFTER the person has signed up / been invited so an auth.users row exists):
--   insert into public.super_admins (user_id, note)
--   select id, 'bootstrap' from auth.users where email = '<the-admin-email>';
--   -- verify: select * from public.super_admins;
-- No email or password is stored anywhere in this project.
-- =====================================================================
do $$ begin
  if to_regclass('public.subscription_plans') is null then raise exception 'Run stage 1 first'; end if;
end $$;

create table if not exists public.super_admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  active boolean not null default true,
  note text,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
alter table public.super_admins enable row level security;
revoke all on public.super_admins from anon, authenticated, public;
grant select on public.super_admins to authenticated;          -- RLS limits this to the caller's own row
drop policy if exists super_admins_select_self on public.super_admins;
create policy super_admins_select_self on public.super_admins for select to authenticated using (user_id = auth.uid());

create or replace function public.is_super_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(auth.uid() is not null and exists (select 1 from public.super_admins a where a.user_id = auth.uid() and a.active), false);
$$;
revoke all on function public.is_super_admin() from public, anon;
grant execute on function public.is_super_admin() to authenticated;

-- Super Admins may also see disabled plans (owners only see enabled ones: stage 1 policy).
drop policy if exists plans_select_super_admin on public.subscription_plans;
create policy plans_select_super_admin on public.subscription_plans for select to authenticated using (public.is_super_admin());

create or replace function public.admin_list_super_admins()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_super_admin() then raise exception 'Super Admin access required' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('user_id', a.user_id, 'email', u.email, 'active', a.active, 'note', a.note, 'created_at', a.created_at) order by a.created_at)
                     from public.super_admins a left join auth.users u on u.id = a.user_id), '[]'::jsonb);
end $$;
revoke all on function public.admin_list_super_admins() from public, anon;
grant execute on function public.admin_list_super_admins() to authenticated;

notify pgrst, 'reload schema';

-- ---------------- verification (read-only) ----------------
-- select has_function_privilege('anon','public.is_super_admin()','execute');  -- expect false
-- select has_table_privilege('authenticated','public.super_admins','insert'); -- expect false
-- select count(*) from public.super_admins;                                   -- 0 until you bootstrap
