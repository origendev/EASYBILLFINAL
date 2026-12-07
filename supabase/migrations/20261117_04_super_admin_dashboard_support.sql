-- =====================================================================
-- EasyBILL  STAGE 4 / 5 : Super Admin dashboard support (read side + audit)
-- Requires stages 1-3. Creates payment/event/audit tables (no direct API
-- access: RLS on, no policies, no grants) and READ-ONLY admin RPCs.
-- Every RPC re-checks is_super_admin() server-side.
-- Payment output deliberately omits gateway order/payment ids.
-- Rollback: supabase/rollback/20261117_04_rollback.sql
-- =====================================================================
do $$ begin
  if to_regprocedure('public.is_super_admin()') is null then raise exception 'Run stage 3 first'; end if;
  if to_regprocedure('public._subscription_snapshot(uuid)') is null then raise exception 'Run stage 2 first'; end if;
  if to_regclass('public.profiles') is null then raise exception 'Dependency missing: public.profiles'; end if;
end $$;

create table if not exists public.subscription_payments (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  subscription_id uuid references public.business_subscriptions(id) on delete set null,
  plan_id uuid references public.subscription_plans(id) on delete set null,
  amount numeric(14,2) not null check (amount >= 0),
  currency text not null default 'INR',
  method text not null check (method in ('razorpay','cash','bank_transfer','upi','cheque','other','complimentary')),
  status text not null default 'pending' check (status in ('pending','verified','failed','refunded')),
  reference text unique,
  gateway_order_id text,
  gateway_payment_id text,
  paid_at timestamptz,
  recorded_by uuid references auth.users(id) on delete set null,
  notes text,
  created_at timestamptz not null default now()
);
create index if not exists subscription_payments_business_idx on public.subscription_payments (business_id, created_at desc);

create table if not exists public.subscription_events (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  subscription_id uuid references public.business_subscriptions(id) on delete set null,
  actor_id uuid references auth.users(id) on delete set null,
  event_type text not null,
  reason text,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists subscription_events_business_idx on public.subscription_events (business_id, created_at desc);

-- Audit history. business_id is intentionally NOT a foreign key so history survives deletions.
create table if not exists public.super_admin_activity (
  id uuid primary key default gen_random_uuid(),
  admin_id uuid,
  action text not null,
  business_id uuid,
  reason text,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists super_admin_activity_created_idx on public.super_admin_activity (created_at desc);

create or replace function public.prevent_audit_change() returns trigger language plpgsql as $$
begin raise exception 'Audit history is append-only'; end $$;
drop trigger if exists super_admin_activity_immutable on public.super_admin_activity;
create trigger super_admin_activity_immutable before update or delete on public.super_admin_activity for each row execute function public.prevent_audit_change();

alter table public.subscription_payments enable row level security;
alter table public.subscription_events enable row level security;
alter table public.super_admin_activity enable row level security;
revoke all on public.subscription_payments, public.subscription_events, public.super_admin_activity from anon, authenticated, public;

-- Internal audit writer (not callable through the API).
create or replace function public._admin_audit(p_action text, p_business_id uuid, p_reason text, p_details jsonb default '{}'::jsonb)
returns void language sql security definer set search_path = public as $$
  insert into public.super_admin_activity (admin_id, action, business_id, reason, details) values (auth.uid(), p_action, p_business_id, p_reason, coalesce(p_details, '{}'::jsonb));
$$;
revoke all on function public._admin_audit(text, uuid, text, jsonb) from public, anon, authenticated;

create or replace function public.admin_dashboard()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare result jsonb;
begin
  if not public.is_super_admin() then raise exception 'Super Admin access required' using errcode = '42501'; end if;
  with b as (select x.id, public._subscription_snapshot(x.id) snap from public.businesses x)
  select jsonb_build_object(
    'businesses', (select count(*) from public.businesses),
    'users', (select count(*) from public.profiles),
    'active', (select count(*) from b where snap->>'status' = 'active'),
    'grace', (select count(*) from b where snap->>'status' = 'grace'),
    'expired', (select count(*) from b where snap->>'status' = 'expired'),
    'unsubscribed', (select count(*) from b where snap->>'status' = 'unsubscribed'),
    'trial', (select count(*) from b where (snap->>'is_trial')::boolean and snap->>'status' in ('active','grace')),
    'suspended', (select count(*) from b where snap->>'admin_access_mode' = 'blocked'),
    'read_only', (select count(*) from b where snap->>'admin_access_mode' = 'read_only'),
    'enforced', (select count(*) from public.business_access_controls where enforcement_enabled),
    'monthly_revenue', (select coalesce(sum(amount), 0) from public.subscription_payments where status = 'verified' and method <> 'complimentary' and date_trunc('month', coalesce(paid_at, created_at)) = date_trunc('month', now())),
    'total_revenue', (select coalesce(sum(amount), 0) from public.subscription_payments where status = 'verified' and method <> 'complimentary'),
    'recent', (select coalesce(jsonb_agg(r order by r.created_at desc), '[]'::jsonb) from (
        select a.action, a.reason, a.created_at, u.email as admin_email, bz.name as business_name
          from public.super_admin_activity a left join auth.users u on u.id = a.admin_id left join public.businesses bz on bz.id = a.business_id
         order by a.created_at desc limit 12) r)
  ) into result;
  return result;
end $$;

create or replace function public.admin_businesses(p_search text default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare q text := lower(trim(coalesce(p_search, '')));
begin
  if not public.is_super_admin() then raise exception 'Super Admin access required' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(r.j order by r.created_at desc) from (
    select b.created_at, jsonb_build_object(
      'id', b.id, 'name', b.name, 'email', b.email, 'phone', b.phone, 'created_at', b.created_at,
      'owner_name', o.name, 'owner_email', o.email,
      'members', (select count(*) from public.business_members m where m.business_id = b.id),
      'subscription', public._subscription_snapshot(b.id),
      'plan_name', (select p.name from public.business_subscriptions s join public.subscription_plans p on p.id = s.plan_id where s.business_id = b.id and s.is_active order by s.expires_at desc limit 1)
    ) as j
    from public.businesses b
    left join lateral (select p.name, p.email from public.business_members m join public.profiles p on p.id = m.user_id where m.business_id = b.id and m.role = 'owner' order by m.created_at limit 1) o on true
    where q = '' or position(q in lower(b.name)) > 0 or position(q in lower(coalesce(b.email, ''))) > 0 or position(q in lower(coalesce(o.email, ''))) > 0 or position(q in lower(coalesce(o.name, ''))) > 0
    limit 1000) r), '[]'::jsonb);
end $$;

create or replace function public.admin_business_detail(p_business_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare result jsonb;
begin
  if not public.is_super_admin() then raise exception 'Super Admin access required' using errcode = '42501'; end if;
  if not exists (select 1 from public.businesses where id = p_business_id) then raise exception 'Business not found'; end if;
  select jsonb_build_object(
    'business', (select jsonb_build_object('id', b.id, 'name', b.name, 'email', b.email, 'phone', b.phone, 'gstin', b.gstin, 'address', b.address, 'created_at', b.created_at) from public.businesses b where b.id = p_business_id),
    'status', public._subscription_snapshot(p_business_id),
    'members', (select coalesce(jsonb_agg(jsonb_build_object('user_id', m.user_id, 'name', p.name, 'email', p.email, 'role', m.role, 'is_active', coalesce(m.is_active, true)) order by m.created_at), '[]'::jsonb)
                  from public.business_members m left join public.profiles p on p.id = m.user_id where m.business_id = p_business_id),
    'subscriptions', (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'plan_name', pl.name, 'starts_at', s.starts_at, 'expires_at', s.expires_at, 'complimentary', s.complimentary, 'is_trial', s.is_trial, 'is_active', s.is_active, 'reason', s.reason, 'created_at', s.created_at) order by s.expires_at desc), '[]'::jsonb)
                        from public.business_subscriptions s left join public.subscription_plans pl on pl.id = s.plan_id where s.business_id = p_business_id),
    'payments', (select coalesce(jsonb_agg(jsonb_build_object('id', y.id, 'amount', y.amount, 'currency', y.currency, 'method', y.method, 'status', y.status, 'reference', y.reference, 'paid_at', y.paid_at, 'created_at', y.created_at) order by y.created_at desc), '[]'::jsonb) from public.subscription_payments y where y.business_id = p_business_id),
    'access_history', (select coalesce(jsonb_agg(jsonb_build_object('mode', h.mode, 'enforcement_enabled', h.enforcement_enabled, 'reason', h.reason, 'created_at', h.created_at) order by h.created_at desc), '[]'::jsonb) from public.business_access_history h where h.business_id = p_business_id),
    'events', (select coalesce(jsonb_agg(jsonb_build_object('event_type', e.event_type, 'reason', e.reason, 'created_at', e.created_at) order by e.created_at desc), '[]'::jsonb) from public.subscription_events e where e.business_id = p_business_id)
  ) into result;
  return result;
end $$;

create or replace function public.admin_users(p_search text default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare q text := lower(trim(coalesce(p_search, '')));
begin
  if not public.is_super_admin() then raise exception 'Super Admin access required' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(r.j order by r.created_at desc) from (
    select p.created_at, jsonb_build_object('user_id', p.id, 'name', p.name, 'email', p.email, 'phone', p.phone, 'created_at', p.created_at,
      'is_super_admin', exists (select 1 from public.super_admins a where a.user_id = p.id and a.active),
      'memberships', coalesce((select jsonb_agg(jsonb_build_object('business_id', m.business_id, 'business_name', b.name, 'role', m.role, 'is_active', coalesce(m.is_active, true))) from public.business_members m join public.businesses b on b.id = m.business_id where m.user_id = p.id), '[]'::jsonb)) as j
    from public.profiles p
    where q = '' or position(q in lower(coalesce(p.name, ''))) > 0 or position(q in lower(coalesce(p.email, ''))) > 0
    limit 1000) r), '[]'::jsonb);
end $$;

create or replace function public.admin_payments(p_limit integer default 500)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_super_admin() then raise exception 'Super Admin access required' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(r.j order by r.created_at desc) from (
    select y.created_at, jsonb_build_object('id', y.id, 'business_id', y.business_id, 'business_name', b.name, 'plan_name', pl.name, 'amount', y.amount, 'currency', y.currency,
      'method', y.method, 'status', y.status, 'reference', y.reference, 'paid_at', y.paid_at, 'created_at', y.created_at) as j
    from public.subscription_payments y left join public.businesses b on b.id = y.business_id left join public.subscription_plans pl on pl.id = y.plan_id
    order by y.created_at desc limit greatest(1, least(coalesce(p_limit, 500), 2000))) r), '[]'::jsonb);
end $$;

create or replace function public.admin_activity(p_limit integer default 500)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_super_admin() then raise exception 'Super Admin access required' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(r.j order by r.created_at desc) from (
    select a.created_at, jsonb_build_object('action', a.action, 'reason', a.reason, 'details', a.details, 'created_at', a.created_at, 'admin_email', u.email, 'business_name', b.name) as j
    from public.super_admin_activity a left join auth.users u on u.id = a.admin_id left join public.businesses b on b.id = a.business_id
    order by a.created_at desc limit greatest(1, least(coalesce(p_limit, 500), 2000))) r), '[]'::jsonb);
end $$;

revoke all on function public.admin_dashboard() from public, anon;
revoke all on function public.admin_businesses(text) from public, anon;
revoke all on function public.admin_business_detail(uuid) from public, anon;
revoke all on function public.admin_users(text) from public, anon;
revoke all on function public.admin_payments(integer) from public, anon;
revoke all on function public.admin_activity(integer) from public, anon;
grant execute on function public.admin_dashboard(), public.admin_businesses(text), public.admin_business_detail(uuid), public.admin_users(text), public.admin_payments(integer), public.admin_activity(integer) to authenticated;

notify pgrst, 'reload schema';

-- ---------------- verification (read-only) ----------------
-- select has_table_privilege('authenticated','public.subscription_payments','select');  -- expect false
-- As a NON-admin signed in via the app: rpc admin_dashboard must fail with "Super Admin access required".
