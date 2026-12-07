-- =====================================================================
-- EasyBILL  STAGE 1 / 5 : subscription schema  (LOGIN FIX, part 1)
-- Creates ONLY: subscription_plans, business_subscriptions,
--               business_access_controls, business_access_history.
-- Does NOT touch: existing tables' data, helper functions, existing RLS
--                 policies, create_business(), get_business_product_costs().
-- Safe to re-run (IF NOT EXISTS / guarded policies).
-- Default behaviour after this stage: NOTHING is enforced for anyone.
-- Rollback: supabase/rollback/20261117_01_rollback.sql
-- =====================================================================
do $$ begin
  if to_regclass('public.businesses') is null then raise exception 'Dependency missing: public.businesses'; end if;
  if to_regclass('auth.users') is null then raise exception 'Dependency missing: auth.users'; end if;
end $$;

create table if not exists public.subscription_plans (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) > 0),
  description text not null default '',
  duration_unit text not null default 'month' check (duration_unit in ('month','quarter','half_year','year','custom')),
  duration_days integer not null check (duration_days between 1 and 3650),
  price numeric(14,2) not null default 0 check (price >= 0),
  currency text not null default 'INR',
  features jsonb not null default '[]'::jsonb check (jsonb_typeof(features) = 'array'),
  trial_eligible boolean not null default false,
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.business_subscriptions (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  plan_id uuid references public.subscription_plans(id) on delete set null,
  starts_at timestamptz not null,
  expires_at timestamptz not null,
  complimentary boolean not null default false,
  is_trial boolean not null default false,
  is_active boolean not null default true,
  reason text,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (expires_at > starts_at)
);
create index if not exists business_subscriptions_business_expiry_idx on public.business_subscriptions (business_id, expires_at desc);
-- one free trial per business, ever
create unique index if not exists business_subscriptions_one_trial_idx on public.business_subscriptions (business_id) where is_trial;

create table if not exists public.business_access_controls (
  business_id uuid primary key references public.businesses(id) on delete cascade,
  mode text not null default 'normal' check (mode in ('normal','read_only','blocked')),
  enforcement_enabled boolean not null default false,   -- OFF unless a Super Admin turns it on
  reason text,
  changed_by uuid references auth.users(id) on delete set null,
  changed_at timestamptz not null default now()
);

create table if not exists public.business_access_history (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  actor_id uuid references auth.users(id) on delete set null,
  mode text not null check (mode in ('normal','read_only','blocked')),
  enforcement_enabled boolean not null default false,
  reason text,
  created_at timestamptz not null default now()
);
create index if not exists business_access_history_business_idx on public.business_access_history (business_id, created_at desc);

-- updated_at maintenance, reusing the existing baseline trigger function if present
do $$ begin
  if to_regprocedure('public.set_updated_at()') is not null then
    drop trigger if exists set_updated_at on public.subscription_plans;
    create trigger set_updated_at before update on public.subscription_plans for each row execute function public.set_updated_at();
    drop trigger if exists set_updated_at on public.business_subscriptions;
    create trigger set_updated_at before update on public.business_subscriptions for each row execute function public.set_updated_at();
  end if;
end $$;

-- Row level security: deny by default. Only the plan catalogue is readable by signed-in users.
alter table public.subscription_plans enable row level security;
alter table public.business_subscriptions enable row level security;
alter table public.business_access_controls enable row level security;
alter table public.business_access_history enable row level security;

revoke all on public.subscription_plans, public.business_subscriptions, public.business_access_controls, public.business_access_history from anon, authenticated, public;
grant select on public.subscription_plans to authenticated;

drop policy if exists plans_select_enabled on public.subscription_plans;
create policy plans_select_enabled on public.subscription_plans for select to authenticated using (enabled);

notify pgrst, 'reload schema';

-- ---------------- verification (read-only) ----------------
-- select table_name from information_schema.tables where table_schema='public' and table_name in
--   ('subscription_plans','business_subscriptions','business_access_controls','business_access_history');   -- expect 4 rows
-- select relname, relrowsecurity from pg_class where relname in ('subscription_plans','business_subscriptions','business_access_controls','business_access_history'); -- all true
