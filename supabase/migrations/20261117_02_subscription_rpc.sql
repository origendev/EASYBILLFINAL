-- =====================================================================
-- EasyBILL  STAGE 2 / 5 : subscription RPC functions  (LOGIN FIX, part 2)
-- Requires stage 1. Creates: _subscription_snapshot (internal),
--   current_subscription(p_business_id), owner_subscription_status(p_business_id).
-- Does NOT replace is_business_member / has_business_role or any policy.
--
-- POLICY DECISIONS (documented, change here if you disagree):
--   * Grace period = 3 days after expires_at (matches js/subscription-domain.js).
--   * Current subscription = among is_active rows: the one covering now() with the
--     latest expiry; else the latest already-started one; a future-dated-only row
--     counts as "unsubscribed" until it starts. Ties: newest created_at.
--   * Enforcement OFF (default, or no access-control row): access_mode is 'normal'
--     whatever the subscription status is. Status is still reported.
--   * Enforcement ON:  active/grace -> normal; expired -> read_only; unsubscribed -> blocked.
--   * A Super Admin 'blocked' mode always wins (status 'suspended'); 'read_only' always applies.
-- Rollback: supabase/rollback/20261117_02_rollback.sql
-- =====================================================================
do $$ begin
  if to_regclass('public.business_subscriptions') is null or to_regclass('public.business_access_controls') is null then
    raise exception 'Run stage 1 (20261117_01_subscription_schema.sql) first';
  end if;
  if to_regclass('public.business_members') is null then raise exception 'Dependency missing: public.business_members'; end if;
end $$;

-- Internal: never callable by API roles. Callers below perform the authorization check.
create or replace function public._subscription_snapshot(p_business_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  sub public.business_subscriptions%rowtype;
  ctl public.business_access_controls%rowtype;
  v_found boolean;
  v_status text; v_mode text; v_admin_mode text; v_enforced boolean; v_days integer;
begin
  select * into ctl from public.business_access_controls where business_id = p_business_id;
  v_admin_mode := coalesce(ctl.mode, 'normal');
  v_enforced := coalesce(ctl.enforcement_enabled, false);

  select * into sub from public.business_subscriptions s
   where s.business_id = p_business_id and s.is_active
   order by (s.starts_at <= now() and s.expires_at >= now()) desc, (s.starts_at <= now()) desc, s.expires_at desc, s.created_at desc
   limit 1;
  v_found := found;

  if not v_found or sub.starts_at > now() then v_status := 'unsubscribed';
  elsif sub.expires_at >= now() then v_status := 'active';
  elsif sub.expires_at + interval '3 days' >= now() then v_status := 'grace';
  else v_status := 'expired';
  end if;

  if v_admin_mode = 'blocked' then v_mode := 'blocked'; v_status := 'suspended';
  elsif v_admin_mode = 'read_only' then v_mode := 'read_only';
  elsif v_enforced then
    v_mode := case v_status when 'expired' then 'read_only' when 'unsubscribed' then 'blocked' else 'normal' end;
  else v_mode := 'normal';
  end if;

  v_days := case when v_found and sub.starts_at <= now() then greatest(0, ceil(extract(epoch from (sub.expires_at - now())) / 86400)::integer) else null end;

  return jsonb_build_object(
    'subscription_id', case when v_found then sub.id end,
    'plan_id', case when v_found then sub.plan_id end,
    'starts_at', case when v_found then sub.starts_at end,
    'expires_at', case when v_found then sub.expires_at end,
    'access_mode', v_mode,
    'admin_access_mode', v_admin_mode,
    'enforced', v_enforced,
    'complimentary', coalesce(case when v_found then sub.complimentary end, false),
    'is_trial', coalesce(case when v_found then sub.is_trial end, false),
    'reason', coalesce(ctl.reason, case when v_found then sub.reason end),
    'days_remaining', v_days,
    'status', v_status
  );
end $$;
revoke all on function public._subscription_snapshot(uuid) from public, anon, authenticated;

-- Any ACTIVE member (owner/manager/cashier) of the business. No rows for non-members / inactive members.
create or replace function public.current_subscription(p_business_id uuid)
returns table (subscription_id uuid, plan_id uuid, starts_at timestamptz, expires_at timestamptz, access_mode text,
               complimentary boolean, reason text, days_remaining integer, status text, enforced boolean, is_trial boolean)
language plpgsql stable security definer set search_path = public as $$
declare j jsonb;
begin
  if auth.uid() is null then raise exception 'Authentication required' using errcode = '28000'; end if;
  if not exists (select 1 from public.business_members m
                  where m.business_id = p_business_id and m.user_id = auth.uid() and coalesce(m.is_active, true)) then
    return;
  end if;
  j := public._subscription_snapshot(p_business_id);
  return query select (j->>'subscription_id')::uuid, (j->>'plan_id')::uuid, (j->>'starts_at')::timestamptz, (j->>'expires_at')::timestamptz,
    j->>'access_mode', (j->>'complimentary')::boolean, j->>'reason', (j->>'days_remaining')::integer, j->>'status',
    (j->>'enforced')::boolean, (j->>'is_trial')::boolean;
end $$;

-- Active OWNER of the business only (matches the frontend, which calls this for owners).
create or replace function public.owner_subscription_status(p_business_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Authentication required' using errcode = '28000'; end if;
  if not exists (select 1 from public.business_members m
                  where m.business_id = p_business_id and m.user_id = auth.uid() and m.role = 'owner' and coalesce(m.is_active, true)) then
    raise exception 'Owner access required' using errcode = '42501';
  end if;
  return public._subscription_snapshot(p_business_id);
end $$;

revoke all on function public.current_subscription(uuid) from public, anon;
revoke all on function public.owner_subscription_status(uuid) from public, anon;
grant execute on function public.current_subscription(uuid) to authenticated;
grant execute on function public.owner_subscription_status(uuid) to authenticated;

notify pgrst, 'reload schema';

-- ---------------- verification (read-only; run as a signed-in user via the app, or in SQL editor with a simulated claim) ----------------
-- select proname, pg_get_function_identity_arguments(oid), prosecdef from pg_proc where proname in ('current_subscription','owner_subscription_status','_subscription_snapshot');
-- select has_function_privilege('anon','public.current_subscription(uuid)','execute');          -- expect false
-- select has_function_privilege('authenticated','public.current_subscription(uuid)','execute');  -- expect true
-- select has_function_privilege('authenticated','public._subscription_snapshot(uuid)','execute');-- expect false
-- select public._subscription_snapshot(id) from public.businesses limit 3;  -- no subscription rows => status 'unsubscribed', access_mode 'normal', enforced false
