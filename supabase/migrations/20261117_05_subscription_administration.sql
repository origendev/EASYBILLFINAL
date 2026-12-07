-- =====================================================================
-- EasyBILL  STAGE 5 / 5 : subscription administration (WRITE side, Super Admin only)
-- Requires stages 1-4. Every function: is_super_admin() check, a mandatory
-- reason (>= 3 chars), an audit row in super_admin_activity, and (where
-- relevant) a subscription_events / business_access_history row.
-- Nothing here turns enforcement on by itself, assigns trials automatically,
-- or touches create_business().
-- Rollback: supabase/rollback/20261117_05_rollback.sql
-- =====================================================================
do $$ begin
  if to_regprocedure('public._admin_audit(text,uuid,text,jsonb)') is null then raise exception 'Run stage 4 first'; end if;
end $$;

create or replace function public._admin_guard(p_reason text)
returns void language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_super_admin() then raise exception 'Super Admin access required' using errcode = '42501'; end if;
  if length(trim(coalesce(p_reason, ''))) < 3 then raise exception 'A reason (at least 3 characters) is required for this change'; end if;
end $$;
revoke all on function public._admin_guard(text) from public, anon, authenticated;

create or replace function public.admin_save_plan(p_plan_id uuid, p_name text, p_description text, p_duration_unit text, p_duration_days integer,
  p_price numeric, p_currency text, p_features jsonb, p_trial_eligible boolean, p_enabled boolean, p_reason text)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  perform public._admin_guard(p_reason);
  if p_plan_id is null then
    insert into public.subscription_plans (name, description, duration_unit, duration_days, price, currency, features, trial_eligible, enabled)
    values (trim(p_name), coalesce(p_description, ''), p_duration_unit, p_duration_days, p_price, coalesce(nullif(trim(p_currency), ''), 'INR'), coalesce(p_features, '[]'::jsonb), coalesce(p_trial_eligible, false), coalesce(p_enabled, true))
    returning id into v_id;
    perform public._admin_audit('plan_created', null, trim(p_reason), jsonb_build_object('plan_id', v_id, 'name', trim(p_name), 'price', p_price, 'duration_days', p_duration_days));
  else
    update public.subscription_plans set name = trim(p_name), description = coalesce(p_description, ''), duration_unit = p_duration_unit, duration_days = p_duration_days, price = p_price,
      currency = coalesce(nullif(trim(p_currency), ''), 'INR'), features = coalesce(p_features, '[]'::jsonb), trial_eligible = coalesce(p_trial_eligible, false), enabled = coalesce(p_enabled, true)
     where id = p_plan_id returning id into v_id;
    if v_id is null then raise exception 'Plan not found'; end if;
    perform public._admin_audit('plan_updated', null, trim(p_reason), jsonb_build_object('plan_id', v_id, 'name', trim(p_name), 'price', p_price, 'duration_days', p_duration_days, 'enabled', coalesce(p_enabled, true)));
  end if;
  return v_id;
end $$;

-- p_kind: 'paid' (offline payment recorded), 'trial', or 'complimentary'.
create or replace function public.admin_assign_subscription(p_business_id uuid, p_plan_id uuid, p_starts_at timestamptz, p_expires_at timestamptz,
  p_kind text, p_amount numeric default 0, p_method text default null, p_reference text default null, p_reason text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_plan public.subscription_plans%rowtype; v_sub uuid; v_prior boolean; v_pay uuid;
begin
  perform public._admin_guard(p_reason);
  if not exists (select 1 from public.businesses where id = p_business_id) then raise exception 'Business not found'; end if;
  if p_kind not in ('paid','trial','complimentary') then raise exception 'Invalid subscription kind'; end if;
  if p_starts_at is null or p_expires_at is null or p_expires_at <= p_starts_at then raise exception 'Invalid subscription period'; end if;
  if p_plan_id is not null then select * into v_plan from public.subscription_plans where id = p_plan_id; if not found then raise exception 'Plan not found'; end if; end if;
  if p_kind = 'trial' then
    if p_plan_id is null or not v_plan.trial_eligible then raise exception 'Choose a trial-eligible plan'; end if;
    if exists (select 1 from public.business_subscriptions where business_id = p_business_id and is_trial) then raise exception 'This business has already used its free trial'; end if;
  elsif p_kind = 'paid' then
    if coalesce(p_amount, 0) <= 0 then raise exception 'Paid subscriptions need a positive amount; use complimentary for free access'; end if;
    if p_method is null or p_method not in ('cash','bank_transfer','upi','cheque','other') then raise exception 'Invalid offline payment method'; end if;
  end if;
  select exists (select 1 from public.business_subscriptions where business_id = p_business_id) into v_prior;
  insert into public.business_subscriptions (business_id, plan_id, starts_at, expires_at, complimentary, is_trial, reason, created_by)
  values (p_business_id, p_plan_id, p_starts_at, p_expires_at, p_kind = 'complimentary', p_kind = 'trial', trim(p_reason), auth.uid()) returning id into v_sub;
  if p_kind in ('paid','complimentary') then
    insert into public.subscription_payments (business_id, subscription_id, plan_id, amount, method, status, reference, paid_at, recorded_by, notes)
    values (p_business_id, v_sub, p_plan_id, case when p_kind = 'paid' then p_amount else 0 end, case when p_kind = 'paid' then p_method else 'complimentary' end, 'verified', nullif(trim(p_reference), ''), now(), auth.uid(), trim(p_reason))
    returning id into v_pay;
  end if;
  insert into public.subscription_events (business_id, subscription_id, actor_id, event_type, reason, details)
  values (p_business_id, v_sub, auth.uid(), case p_kind when 'trial' then 'trial_started' when 'complimentary' then 'complimentary' when 'paid' then case when v_prior then 'renewed' else 'activated' end end, trim(p_reason), jsonb_build_object('payment_id', v_pay, 'expires_at', p_expires_at));
  perform public._admin_audit('subscription_assigned_' || p_kind, p_business_id, trim(p_reason), jsonb_build_object('subscription_id', v_sub, 'plan_id', p_plan_id, 'starts_at', p_starts_at, 'expires_at', p_expires_at, 'amount', case when p_kind = 'paid' then p_amount else 0 end));
  return v_sub;
end $$;

create or replace function public.admin_extend_subscription(p_subscription_id uuid, p_new_expires_at timestamptz, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare s public.business_subscriptions%rowtype;
begin
  perform public._admin_guard(p_reason);
  select * into s from public.business_subscriptions where id = p_subscription_id for update;
  if not found then raise exception 'Subscription not found'; end if;
  if p_new_expires_at is null or p_new_expires_at <= s.starts_at then raise exception 'New expiry must be after the start date'; end if;
  update public.business_subscriptions set expires_at = p_new_expires_at where id = s.id;
  insert into public.subscription_events (business_id, subscription_id, actor_id, event_type, reason, details)
  values (s.business_id, s.id, auth.uid(), 'extended', trim(p_reason), jsonb_build_object('old_expires_at', s.expires_at, 'new_expires_at', p_new_expires_at));
  perform public._admin_audit('subscription_extended', s.business_id, trim(p_reason), jsonb_build_object('subscription_id', s.id, 'old_expires_at', s.expires_at, 'new_expires_at', p_new_expires_at));
end $$;

create or replace function public.admin_set_subscription_active(p_subscription_id uuid, p_active boolean, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare s public.business_subscriptions%rowtype;
begin
  perform public._admin_guard(p_reason);
  select * into s from public.business_subscriptions where id = p_subscription_id for update;
  if not found then raise exception 'Subscription not found'; end if;
  update public.business_subscriptions set is_active = coalesce(p_active, true) where id = s.id;
  insert into public.subscription_events (business_id, subscription_id, actor_id, event_type, reason, details)
  values (s.business_id, s.id, auth.uid(), case when coalesce(p_active, true) then 'activated' else 'deactivated' end, trim(p_reason), '{}'::jsonb);
  perform public._admin_audit(case when coalesce(p_active, true) then 'subscription_activated' else 'subscription_deactivated' end, s.business_id, trim(p_reason), jsonb_build_object('subscription_id', s.id));
end $$;

create or replace function public.admin_set_access(p_business_id uuid, p_mode text, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare v_enf boolean;
begin
  perform public._admin_guard(p_reason);
  if p_mode not in ('normal','read_only','blocked') then raise exception 'Invalid access mode'; end if;
  if not exists (select 1 from public.businesses where id = p_business_id) then raise exception 'Business not found'; end if;
  insert into public.business_access_controls (business_id, mode, reason, changed_by, changed_at) values (p_business_id, p_mode, trim(p_reason), auth.uid(), now())
  on conflict (business_id) do update set mode = excluded.mode, reason = excluded.reason, changed_by = excluded.changed_by, changed_at = excluded.changed_at;
  select enforcement_enabled into v_enf from public.business_access_controls where business_id = p_business_id;
  insert into public.business_access_history (business_id, actor_id, mode, enforcement_enabled, reason) values (p_business_id, auth.uid(), p_mode, v_enf, trim(p_reason));
  insert into public.subscription_events (business_id, actor_id, event_type, reason, details)
  values (p_business_id, auth.uid(), case p_mode when 'normal' then 'access_restored' when 'read_only' then 'set_read_only' else 'suspended' end, trim(p_reason), jsonb_build_object('mode', p_mode));
  perform public._admin_audit('access_mode_' || p_mode, p_business_id, trim(p_reason), jsonb_build_object('mode', p_mode));
end $$;

create or replace function public.admin_set_enforcement(p_business_id uuid, p_enabled boolean, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare v_mode text;
begin
  perform public._admin_guard(p_reason);
  if p_enabled is null then raise exception 'Choose enable or disable'; end if;
  if not exists (select 1 from public.businesses where id = p_business_id) then raise exception 'Business not found'; end if;
  insert into public.business_access_controls (business_id, enforcement_enabled, changed_by, changed_at) values (p_business_id, p_enabled, auth.uid(), now())
  on conflict (business_id) do update set enforcement_enabled = excluded.enforcement_enabled, changed_by = excluded.changed_by, changed_at = excluded.changed_at;
  select mode into v_mode from public.business_access_controls where business_id = p_business_id;
  insert into public.business_access_history (business_id, actor_id, mode, enforcement_enabled, reason) values (p_business_id, auth.uid(), v_mode, p_enabled, trim(p_reason));
  perform public._admin_audit(case when p_enabled then 'enforcement_enabled' else 'enforcement_disabled' end, p_business_id, trim(p_reason), jsonb_build_object('enforcement_enabled', p_enabled));
end $$;

create or replace function public.admin_grant_super_admin(p_user_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public._admin_guard(p_reason);
  if not exists (select 1 from auth.users where id = p_user_id) then raise exception 'User not found'; end if;
  insert into public.super_admins (user_id, active, created_by, note) values (p_user_id, true, auth.uid(), trim(p_reason))
  on conflict (user_id) do update set active = true;
  perform public._admin_audit('super_admin_granted', null, trim(p_reason), jsonb_build_object('user_id', p_user_id));
end $$;

create or replace function public.admin_set_super_admin_active(p_user_id uuid, p_active boolean, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public._admin_guard(p_reason);
  if not exists (select 1 from public.super_admins where user_id = p_user_id) then raise exception 'Not a Super Admin'; end if;
  if not coalesce(p_active, true) and (select count(*) from public.super_admins where active and user_id <> p_user_id) = 0 then
    raise exception 'At least one active Super Admin must remain';
  end if;
  update public.super_admins set active = coalesce(p_active, true) where user_id = p_user_id;
  perform public._admin_audit(case when coalesce(p_active, true) then 'super_admin_reactivated' else 'super_admin_deactivated' end, null, trim(p_reason), jsonb_build_object('user_id', p_user_id));
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'admin_save_plan(uuid,text,text,text,integer,numeric,text,jsonb,boolean,boolean,text)',
    'admin_assign_subscription(uuid,uuid,timestamptz,timestamptz,text,numeric,text,text,text)',
    'admin_extend_subscription(uuid,timestamptz,text)',
    'admin_set_subscription_active(uuid,boolean,text)',
    'admin_set_access(uuid,text,text)',
    'admin_set_enforcement(uuid,boolean,text)',
    'admin_grant_super_admin(uuid,text)',
    'admin_set_super_admin_active(uuid,boolean,text)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;

notify pgrst, 'reload schema';

-- ---------------- verification (read-only) ----------------
-- select p.proname, has_function_privilege('anon', p.oid, 'execute') as anon_can, has_function_privilege('authenticated', p.oid, 'execute') as auth_can
--   from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'admin\_%' order by 1;  -- anon_can must be false everywhere
