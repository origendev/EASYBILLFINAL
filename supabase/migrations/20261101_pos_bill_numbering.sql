-- EasyBILL — POS bill numbering (additive; safe to review and run on a test project first).
--
-- What it adds
--   * business_settings.timezone      : business-local timezone used to decide the "business day" (default Asia/Kolkata).
--   * pos_bill_counters               : one row per business per business day holding the last bill number issued.
--   * next_pos_bill_number(uuid)      : atomically issues the next bill number (owner / manager / cashier).
--   * reset_pos_bill_number(uuid)     : restarts today's numbering from Bill 1 (OWNER ONLY, enforced here on the server).
--
-- What it does NOT do
--   * It never reads, changes or deletes invoices, invoice items, customers, products or any other existing data.
--   * It does not drop or truncate anything and does not weaken Row Level Security.
--
-- Concurrency: the counter row is incremented with a single INSERT ... ON CONFLICT DO UPDATE, so two employees
-- asking at the same moment can never receive the same number.
-- Daily restart: the counter is keyed by the business-local date, so a new business day starts again at Bill 1
-- and previous days' rows are kept untouched.

alter table public.business_settings
  add column if not exists timezone text not null default 'Asia/Kolkata';

create table if not exists public.pos_bill_counters (
  business_id uuid not null references public.businesses(id) on delete cascade,
  business_date date not null,
  last_number integer not null default 0 check (last_number >= 0),
  updated_at timestamptz not null default now(),
  primary key (business_id, business_date)
);

-- Row Level Security on, and no direct table access for API roles: the counter can only be changed
-- through the two security-definer functions below, which check membership / ownership themselves.
alter table public.pos_bill_counters enable row level security;
revoke all on public.pos_bill_counters from anon, authenticated;

create or replace function public.pos_business_date(p_business_id uuid)
returns date
language sql
stable
security definer
set search_path = public
as $$
  select (now() at time zone coalesce(
    (select bs.timezone
       from public.business_settings bs
      where bs.business_id = p_business_id
        and exists (select 1 from pg_timezone_names z where z.name = bs.timezone)),
    'Asia/Kolkata'))::date;
$$;
revoke all on function public.pos_business_date(uuid) from public, anon, authenticated;

create or replace function public.next_pos_bill_number(p_business_id uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  d date;
  n integer;
begin
  if auth.uid() is null or not public.has_business_role(p_business_id, array['owner','manager','cashier']) then
    raise exception 'Business membership required';
  end if;
  d := public.pos_business_date(p_business_id);
  insert into public.pos_bill_counters (business_id, business_date, last_number)
  values (p_business_id, d, 1)
  on conflict (business_id, business_date)
  do update set last_number = public.pos_bill_counters.last_number + 1, updated_at = now()
  returning last_number into n;
  return n;
end;
$$;
revoke all on function public.next_pos_bill_number(uuid) from public, anon;
grant execute on function public.next_pos_bill_number(uuid) to authenticated;

create or replace function public.reset_pos_bill_number(p_business_id uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  d date;
begin
  if auth.uid() is null or not public.has_business_role(p_business_id, array['owner']) then
    raise exception 'Only the business owner can reset the bill number';
  end if;
  d := public.pos_business_date(p_business_id);
  insert into public.pos_bill_counters (business_id, business_date, last_number)
  values (p_business_id, d, 0)
  on conflict (business_id, business_date)
  do update set last_number = 0, updated_at = now();
  return 0;
end;
$$;
revoke all on function public.reset_pos_bill_number(uuid) from public, anon;
grant execute on function public.reset_pos_bill_number(uuid) to authenticated;

notify pgrst, 'reload schema';
