-- =====================================================================
-- EasyBILL  PHASE 1 : Business Owner online subscription payments (Razorpay)
-- Requires stages 1-5 (20261117_01 ... 20261117_05).  Run MANUALLY in the
-- Supabase SQL Editor, after reviewing.  Nothing here deletes or rewrites
-- existing data.  Safe to re-run (create or replace / if not exists).
--
-- Why this file exists: public.owner_create_razorpay_order and
-- public.apply_verified_razorpay_payment were only defined in
-- supabase/archive/20261116_subscription_management.SUPERSEDED_DO_NOT_RUN.sql,
-- so the subscription-payments Edge Function had nothing to call. This
-- file re-creates them (hardened, idempotent, no notification inserts -
-- notifications are Phase 2) and adds three small helpers.
--
-- Schema change: two PARTIAL UNIQUE INDEXES on subscription_payments
-- (one row per Razorpay order, one row per Razorpay payment id).  No
-- column, table, policy or grant on existing objects is changed.
--
-- Creates:
--   owner_create_razorpay_order(uuid,uuid,text,numeric)      authenticated, owner only
--   owner_payment_history(uuid,integer)                       authenticated, owner only
--   apply_verified_razorpay_payment(uuid,text,text,bigint,text) service_role only
--   mark_razorpay_payment_failed(uuid,text,text)              service_role only
-- Rollback: supabase/rollback/20261118_01_rollback.sql
-- =====================================================================
do $$ begin
  if to_regclass('public.subscription_payments') is null then raise exception 'Run stage 4 (20261117_04) first'; end if;
  if to_regclass('public.business_subscriptions') is null then raise exception 'Run stage 1 (20261117_01) first'; end if;
  if to_regclass('public.subscription_events') is null then raise exception 'Run stage 4 (20261117_04) first'; end if;
  if to_regclass('public.business_members') is null then raise exception 'Dependency missing: public.business_members'; end if;
  if to_regprocedure('public._admin_audit(text,uuid,text,jsonb)') is null then raise exception 'Run stage 4 (20261117_04) first'; end if;
end $$;

-- ---------- duplicate-processing guards ----------
-- (reference is already UNIQUE; these make order id / payment id uniqueness explicit.)
create unique index if not exists subscription_payments_gateway_order_uidx
  on public.subscription_payments (gateway_order_id) where gateway_order_id is not null;
create unique index if not exists subscription_payments_gateway_payment_uidx
  on public.subscription_payments (gateway_payment_id) where gateway_payment_id is not null;

-- ---------- 1. owner creates a PENDING payment row for a Razorpay order ----------
-- Called by the Edge Function WITH THE OWNER'S OWN JWT, so auth.uid() is the owner.
create or replace function public.owner_create_razorpay_order(p_business_id uuid, p_plan_id uuid, p_order_id text, p_amount numeric)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_plan public.subscription_plans%rowtype; v_id uuid;
begin
  if auth.uid() is null then raise exception 'Authentication required' using errcode = '28000'; end if;
  if not exists (select 1 from public.business_members m
                  where m.business_id = p_business_id and m.user_id = auth.uid() and m.role = 'owner' and coalesce(m.is_active, true)) then
    raise exception 'Business owner access is required' using errcode = '42501';
  end if;
  if coalesce(trim(p_order_id), '') = '' then raise exception 'Order id is required'; end if;
  select * into v_plan from public.subscription_plans where id = p_plan_id and enabled;
  if not found then raise exception 'Selected subscription plan is unavailable'; end if;
  if v_plan.price < 1 then raise exception 'This plan cannot be paid online'; end if;
  if p_amount is distinct from v_plan.price then raise exception 'Plan price changed. Please reload and try again'; end if;
  insert into public.subscription_payments (business_id, plan_id, amount, currency, method, status, gateway_order_id, recorded_by)
  values (p_business_id, p_plan_id, v_plan.price, v_plan.currency, 'razorpay', 'pending', trim(p_order_id), auth.uid())
  returning id into v_id;
  return v_id;
end $$;
revoke all on function public.owner_create_razorpay_order(uuid, uuid, text, numeric) from public, anon;
grant execute on function public.owner_create_razorpay_order(uuid, uuid, text, numeric) to authenticated;

-- ---------- 2. activate / renew from a payment the SERVER has verified with Razorpay ----------
-- service_role only. Idempotent: calling it again for an already-verified payment
-- with the SAME Razorpay payment id returns the same subscription and changes nothing.
create or replace function public.apply_verified_razorpay_payment(p_payment_id uuid, p_order_id text, p_gateway_payment_id text, p_amount_paise bigint, p_currency text)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  pay public.subscription_payments%rowtype; pl public.subscription_plans%rowtype; prior public.business_subscriptions%rowtype;
  v_start timestamptz; v_sub uuid; v_had_prior boolean;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'Payment verifier service required' using errcode = '42501'; end if;
  if coalesce(trim(p_gateway_payment_id), '') = '' then raise exception 'Razorpay payment id is required'; end if;

  select * into pay from public.subscription_payments where id = p_payment_id for update;      -- serialises concurrent verifications
  if not found or pay.method <> 'razorpay' then raise exception 'Payment record not found'; end if;
  if pay.gateway_order_id is distinct from p_order_id then raise exception 'Order does not match this payment'; end if;

  if pay.status = 'verified' then                                                                -- idempotent replay
    if pay.gateway_payment_id = p_gateway_payment_id and pay.subscription_id is not null then return pay.subscription_id; end if;
    raise exception 'This order was already paid with a different payment';
  end if;
  if pay.status not in ('pending', 'failed') then raise exception 'Payment is not payable (status: %)', pay.status; end if;
  -- 'failed' is accepted on purpose: Razorpay lets the customer retry on the SAME order, and the
  -- server-side check with Razorpay (done by the Edge Function) is what proves success.

  if pay.amount is null or round(pay.amount * 100) <> p_amount_paise or pay.currency is distinct from p_currency then
    raise exception 'Verified amount or currency does not match the selected plan';
  end if;
  if pay.plan_id is null then raise exception 'Plan no longer exists'; end if;
  select * into pl from public.subscription_plans where id = pay.plan_id;
  if not found then raise exception 'Plan no longer exists'; end if;

  perform 1 from public.businesses where id = pay.business_id for update;                        -- serialise renewals per business
  select * into prior from public.business_subscriptions where business_id = pay.business_id and is_active order by expires_at desc limit 1;
  v_had_prior := found;
  -- Same rule as js/subscription-domain.js renewalStart(): extend from the old expiry while it is
  -- active or inside the 3-day grace period, otherwise start now.
  v_start := case when v_had_prior and prior.expires_at + interval '3 days' >= now() then prior.expires_at else now() end;

  insert into public.business_subscriptions (business_id, plan_id, starts_at, expires_at, reason, created_by)
  values (pay.business_id, pl.id, v_start, v_start + make_interval(days => pl.duration_days), 'Online payment (Razorpay)', pay.recorded_by)
  returning id into v_sub;

  update public.subscription_payments
     set status = 'verified', gateway_payment_id = p_gateway_payment_id, reference = p_gateway_payment_id,
         paid_at = now(), subscription_id = v_sub, notes = null
   where id = pay.id;

  insert into public.subscription_events (business_id, subscription_id, actor_id, event_type, reason, details)
  values (pay.business_id, v_sub, pay.recorded_by, case when v_had_prior then 'renewed' else 'activated' end, 'Online payment (Razorpay)',
          jsonb_build_object('payment_id', pay.id, 'gateway_payment_id', p_gateway_payment_id, 'starts_at', v_start,
                             'expires_at', v_start + make_interval(days => pl.duration_days)));
  perform public._admin_audit('online_payment_verified', pay.business_id, null,
          jsonb_build_object('payment_id', pay.id, 'subscription_id', v_sub, 'plan_id', pl.id, 'amount', pay.amount));
  return v_sub;
end $$;
revoke all on function public.apply_verified_razorpay_payment(uuid, text, text, bigint, text) from public, anon, authenticated;
grant execute on function public.apply_verified_razorpay_payment(uuid, text, text, bigint, text) to service_role;

-- ---------- 3. record a failed / cancelled attempt (history is kept; never touches subscriptions) ----------
create or replace function public.mark_razorpay_payment_failed(p_payment_id uuid, p_order_id text, p_reason text)
returns text language plpgsql security definer set search_path = public as $$
declare pay public.subscription_payments%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'Payment verifier service required' using errcode = '42501'; end if;
  select * into pay from public.subscription_payments where id = p_payment_id for update;
  if not found or pay.method <> 'razorpay' or pay.gateway_order_id is distinct from p_order_id then raise exception 'Payment record not found'; end if;
  if pay.status <> 'pending' then return pay.status; end if;                                     -- verified/failed rows are left untouched
  update public.subscription_payments set status = 'failed', notes = left(coalesce(nullif(trim(p_reason), ''), 'Payment was not completed'), 300) where id = pay.id;
  return 'failed';
end $$;
revoke all on function public.mark_razorpay_payment_failed(uuid, text, text) from public, anon, authenticated;
grant execute on function public.mark_razorpay_payment_failed(uuid, text, text) to service_role;

-- ---------- 4. the owner's own payment history ----------
-- subscription_payments has no direct grants; this is the only read path for owners.
create or replace function public.owner_payment_history(p_business_id uuid, p_limit integer default 50)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null or not exists (select 1 from public.business_members m
       where m.business_id = p_business_id and m.user_id = auth.uid() and m.role = 'owner' and coalesce(m.is_active, true)) then
    raise exception 'Business owner access is required' using errcode = '42501';
  end if;
  return coalesce((select jsonb_agg(r.j order by r.created_at desc) from (
    select y.created_at, jsonb_build_object(
      'id', y.id, 'plan_name', pl.name, 'amount', y.amount, 'currency', y.currency, 'method', y.method, 'status', y.status,
      'reference', y.reference, 'paid_at', y.paid_at, 'created_at', y.created_at,
      'starts_at', s.starts_at, 'expires_at', s.expires_at,
      'note', case when y.method = 'razorpay' and y.status = 'failed' then y.notes end) as j
    from public.subscription_payments y
    left join public.subscription_plans pl on pl.id = y.plan_id
    left join public.business_subscriptions s on s.id = y.subscription_id
    where y.business_id = p_business_id
    order by y.created_at desc limit greatest(1, least(coalesce(p_limit, 50), 200))) r), '[]'::jsonb);
end $$;
revoke all on function public.owner_payment_history(uuid, integer) from public, anon;
grant execute on function public.owner_payment_history(uuid, integer) to authenticated;

notify pgrst, 'reload schema';

-- ---------------- verification (read-only; run after applying) ----------------
-- select proname from pg_proc where pronamespace='public'::regnamespace and proname in
--   ('owner_create_razorpay_order','owner_payment_history','apply_verified_razorpay_payment','mark_razorpay_payment_failed');   -- expect 4 rows
-- select has_function_privilege('authenticated','public.apply_verified_razorpay_payment(uuid,text,text,bigint,text)','execute');  -- expect false
-- select has_function_privilege('service_role','public.apply_verified_razorpay_payment(uuid,text,text,bigint,text)','execute');   -- expect true
-- select has_table_privilege('authenticated','public.subscription_payments','select');                                           -- expect false
