-- EasyBILL subscriptions and Super Admin. Additive; does not remove business data.
-- Back up and validate on a disposable project before production.

create table if not exists public.super_admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_by uuid references auth.users(id), created_at timestamptz not null default now(), active boolean not null default true
);
alter table public.business_members add column if not exists is_active boolean not null default true;
create table if not exists public.subscription_plans (
  id uuid primary key default gen_random_uuid(), name text not null check(length(trim(name))>0),
  description text not null default '', duration_unit text not null check(duration_unit in ('month','quarter','half_year','year','custom')),
  duration_days integer not null check(duration_days between 1 and 3650), price numeric(14,2) not null check(price>=0), currency text not null default 'INR',
  enabled boolean not null default true, created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table if not exists public.business_subscriptions (
  id uuid primary key default gen_random_uuid(), business_id uuid not null references public.businesses(id) on delete cascade,
  plan_id uuid references public.subscription_plans(id) on delete set null, starts_at timestamptz not null, expires_at timestamptz not null,
  complimentary boolean not null default false, reason text, created_by uuid references auth.users(id), created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  check(expires_at>starts_at)
);
create table if not exists public.business_access_controls (
  business_id uuid primary key references public.businesses(id) on delete cascade,
  mode text not null default 'normal' check(mode in ('normal','read_only','blocked')),
  reason text, changed_by uuid references auth.users(id), changed_at timestamptz not null default now()
);
create table if not exists public.business_access_history (
  id uuid primary key default gen_random_uuid(), business_id uuid not null references public.businesses(id) on delete cascade,
  actor_id uuid references auth.users(id), mode text not null check(mode in ('normal','read_only','blocked')),
  reason text, created_at timestamptz not null default now()
);
alter table public.cashier_shifts
  add column if not exists cash_received numeric(14,2) check(cash_received is null or cash_received>=0),
  add column if not exists gpay_received numeric(14,2) check(gpay_received is null or gpay_received>=0),
  add column if not exists card_received numeric(14,2) check(card_received is null or card_received>=0);
create index if not exists business_subscriptions_business_expiry_idx on public.business_subscriptions(business_id,expires_at desc);
create table if not exists public.subscription_payments (
  id uuid primary key default gen_random_uuid(), business_id uuid not null references public.businesses(id) on delete cascade,
  subscription_id uuid references public.business_subscriptions(id) on delete set null, plan_id uuid references public.subscription_plans(id) on delete set null,
  amount numeric(14,2) not null check(amount>=0), currency text not null default 'INR', method text not null check(method in ('razorpay','cash','bank_transfer','upi','cheque','other','complimentary')),
  status text not null default 'pending' check(status in ('pending','verified','failed','refunded')), reference text unique, gateway_order_id text, gateway_payment_id text,
  paid_at timestamptz, recorded_by uuid references auth.users(id), notes text, created_at timestamptz not null default now()
);
create index if not exists subscription_payments_created_idx on public.subscription_payments(created_at desc);
create table if not exists public.subscription_events (
  id uuid primary key default gen_random_uuid(), business_id uuid not null references public.businesses(id) on delete cascade,
  subscription_id uuid references public.business_subscriptions(id) on delete set null, actor_id uuid references auth.users(id),
  event_type text not null, reason text, details jsonb not null default '{}'::jsonb, created_at timestamptz not null default now()
);
create index if not exists subscription_events_business_idx on public.subscription_events(business_id,created_at desc);
create table if not exists public.super_admin_activity (
  id uuid primary key default gen_random_uuid(), admin_id uuid references auth.users(id), action text not null,
  business_id uuid references public.businesses(id) on delete set null, details jsonb not null default '{}'::jsonb, created_at timestamptz not null default now()
);
create index if not exists super_admin_activity_created_idx on public.super_admin_activity(created_at desc);
create table if not exists public.subscription_notifications (
  id uuid primary key default gen_random_uuid(), business_id uuid not null references public.businesses(id) on delete cascade,
  recipient_id uuid references auth.users(id) on delete cascade, event_key text not null, title text not null, body text not null,
  channel text not null default 'in_app' check(channel in ('in_app','email')), status text not null default 'unread' check(status in ('unread','read','sent','failed')),
  sent_at timestamptz, created_at timestamptz not null default now(), unique(business_id,recipient_id,event_key,channel)
);
create index if not exists subscription_notifications_recipient_idx on public.subscription_notifications(recipient_id,created_at desc);

alter table public.super_admins enable row level security;
alter table public.subscription_plans enable row level security;
alter table public.business_subscriptions enable row level security;
alter table public.business_access_controls enable row level security;
alter table public.business_access_history enable row level security;
alter table public.subscription_payments enable row level security;
alter table public.subscription_events enable row level security;
alter table public.super_admin_activity enable row level security;
alter table public.subscription_notifications enable row level security;

create or replace function public.is_super_admin() returns boolean language sql stable security definer set search_path=public as $$
 select exists(select 1 from public.super_admins where user_id=auth.uid() and active);
$$;
revoke all on function public.is_super_admin() from public,anon;
grant execute on function public.is_super_admin() to authenticated;

create or replace function public.current_subscription(p_business_id uuid)
returns table(subscription_id uuid,plan_id uuid,starts_at timestamptz,expires_at timestamptz,access_mode text,complimentary boolean,reason text,days_remaining integer,status text)
language sql stable security definer set search_path=public as $$
 select s.id,s.plan_id,s.starts_at,s.expires_at,coalesce((select a.mode from public.business_access_controls a where a.business_id=p_business_id),'normal'),s.complimentary,
   coalesce((select a.reason from public.business_access_controls a where a.business_id=p_business_id),s.reason),
   greatest(0,ceil(extract(epoch from (s.expires_at-now()))/86400)::integer),
   case when coalesce((select a.mode from public.business_access_controls a where a.business_id=p_business_id),'normal')='blocked' then 'suspended' when s.expires_at>=now() then 'active' when s.expires_at+interval '3 days'>=now() then 'grace' else 'expired' end
 from public.business_subscriptions s where s.business_id=p_business_id and (public.is_super_admin() or exists(select 1 from public.business_members m where m.business_id=p_business_id and m.user_id=auth.uid() and coalesce(m.is_active,true))) order by s.expires_at desc,s.created_at desc limit 1;
$$;
revoke all on function public.current_subscription(uuid) from public,anon;
grant execute on function public.current_subscription(uuid) to authenticated;

create or replace function public.is_business_owner(target_business uuid) returns boolean language sql stable security definer set search_path=public as $$
 select exists(select 1 from public.business_members m where m.business_id=target_business and m.user_id=auth.uid() and m.role='owner' and coalesce(m.is_active,true));
$$;
revoke all on function public.is_business_owner(uuid) from public,anon; grant execute on function public.is_business_owner(uuid) to authenticated;

create or replace function public.is_business_member(target_business uuid) returns boolean language sql stable security definer set search_path=public as $$
 select exists(select 1 from public.business_members m where m.business_id=target_business and m.user_id=auth.uid() and coalesce(m.is_active,true))
 and coalesce((select a.mode from public.business_access_controls a where a.business_id=target_business),'normal')<>'blocked'
 and exists(select 1 from public.business_subscriptions s where s.business_id=target_business and s.id=(select x.id from public.business_subscriptions x where x.business_id=target_business order by x.expires_at desc,x.created_at desc limit 1) and s.expires_at+interval '3 days'>=now());
$$;
create or replace function public.has_business_role(target_business uuid,allowed_roles text[]) returns boolean language sql stable security definer set search_path=public as $$
 select exists(select 1 from public.business_members m where m.business_id=target_business and m.user_id=auth.uid() and m.role=any(allowed_roles) and coalesce(m.is_active,true))
 and coalesce((select a.mode from public.business_access_controls a where a.business_id=target_business),'normal')='normal'
 and exists(select 1 from public.business_subscriptions s where s.business_id=target_business and s.id=(select x.id from public.business_subscriptions x where x.business_id=target_business order by x.expires_at desc,x.created_at desc limit 1) and s.expires_at+interval '3 days'>=now());
$$;
create or replace function public.is_read_only_business_member(target_business uuid) returns boolean language sql stable security definer set search_path=public as $$
 select exists(select 1 from public.business_members m where m.business_id=target_business and m.user_id=auth.uid() and coalesce(m.is_active,true))
 and coalesce((select a.mode from public.business_access_controls a where a.business_id=target_business),'normal')='read_only'
 and exists(select 1 from public.business_subscriptions s where s.business_id=target_business and s.id=(select x.id from public.business_subscriptions x where x.business_id=target_business order by x.expires_at desc,x.created_at desc limit 1) and s.expires_at+interval '3 days'>=now());
$$;
revoke all on function public.is_business_member(uuid) from public,anon;
revoke all on function public.has_business_role(uuid,text[]) from public,anon;
grant execute on function public.is_business_member(uuid),public.has_business_role(uuid,text[]) to authenticated;
revoke all on function public.is_read_only_business_member(uuid) from public,anon; grant execute on function public.is_read_only_business_member(uuid) to authenticated;

-- All subscription data is admin-only, except a user's own in-app notices and current status.
create policy super_admin_self on public.super_admins for select to authenticated using(user_id=auth.uid() or public.is_super_admin());
create policy plans_available on public.subscription_plans for select to authenticated using(enabled or public.is_super_admin());
create policy plans_admin on public.subscription_plans for all to authenticated using(public.is_super_admin()) with check(public.is_super_admin());
create policy subscriptions_admin on public.business_subscriptions for all to authenticated using(public.is_super_admin()) with check(public.is_super_admin());
create policy access_controls_admin on public.business_access_controls for all to authenticated using(public.is_super_admin()) with check(public.is_super_admin());
create policy access_history_admin on public.business_access_history for all to authenticated using(public.is_super_admin()) with check(public.is_super_admin());
create policy payments_admin on public.subscription_payments for all to authenticated using(public.is_super_admin()) with check(public.is_super_admin());
create policy events_admin on public.subscription_events for all to authenticated using(public.is_super_admin()) with check(public.is_super_admin());
create policy activity_admin on public.super_admin_activity for all to authenticated using(public.is_super_admin()) with check(public.is_super_admin());
create policy notices_owner_read on public.subscription_notifications for select to authenticated using(recipient_id=auth.uid());
create policy notices_owner_update on public.subscription_notifications for update to authenticated using(recipient_id=auth.uid() and channel='in_app') with check(recipient_id=auth.uid() and channel='in_app');
create policy notices_admin on public.subscription_notifications for all to authenticated using(public.is_super_admin()) with check(public.is_super_admin());
grant select,insert,update,delete on public.subscription_plans,public.business_subscriptions,public.business_access_controls,public.business_access_history,public.subscription_payments,public.subscription_events,public.super_admin_activity,public.subscription_notifications to authenticated;
grant select on public.super_admins to authenticated;
drop policy if exists businesses_read_owner on public.businesses;
create policy businesses_read_owner on public.businesses for select to authenticated using(public.is_business_owner(id));
drop policy if exists businesses_read_super_admin on public.businesses;
create policy businesses_read_super_admin on public.businesses for select to authenticated using(public.is_super_admin());
drop policy if exists purchases_read_manager on public.purchases;
create policy purchases_read_manager on public.purchases for select to authenticated using(public.has_business_role(business_id,array['owner','manager']) or public.is_read_only_business_member(business_id));
drop policy if exists purchase_items_read_manager on public.purchase_items;
create policy purchase_items_read_manager on public.purchase_items for select to authenticated using(public.has_business_role(business_id,array['owner','manager']) or public.is_read_only_business_member(business_id));
drop policy if exists audit_logs_read_manager on public.audit_logs;
create policy audit_logs_read_manager on public.audit_logs for select to authenticated using(public.has_business_role(business_id,array['owner','manager']) or public.is_read_only_business_member(business_id));
drop policy if exists suppliers_read_manager on public.suppliers;
create policy suppliers_read_manager on public.suppliers for select to authenticated using(public.has_business_role(business_id,array['owner','manager']) or public.is_read_only_business_member(business_id));
drop policy if exists loyalty_ledger_read_manager on public.loyalty_ledger;
create policy loyalty_ledger_read_manager on public.loyalty_ledger for select to authenticated using(public.has_business_role(business_id,array['owner','manager']) or public.is_read_only_business_member(business_id));
drop policy if exists cashier_shifts_read_member on public.cashier_shifts;
create policy cashier_shifts_read_member on public.cashier_shifts for select to authenticated using(public.is_business_member(business_id) and (public.has_business_role(business_id,array['owner','manager']) or cashier_id=auth.uid() or public.is_read_only_business_member(business_id)));
drop policy if exists cashier_shifts_update_self_or_manager on public.cashier_shifts;
create policy cashier_shifts_update_self_or_manager on public.cashier_shifts for update to authenticated using(public.has_business_role(business_id,array['owner','manager','cashier']) and (cashier_id=auth.uid() or public.has_business_role(business_id,array['owner','manager']))) with check(public.has_business_role(business_id,array['owner','manager','cashier']) and (cashier_id=auth.uid() or public.has_business_role(business_id,array['owner','manager'])));
drop policy if exists cash_movements_read_member on public.cash_movements;
create policy cash_movements_read_member on public.cash_movements for select to authenticated using(public.is_business_member(business_id) and (public.has_business_role(business_id,array['owner','manager']) or public.is_read_only_business_member(business_id) or exists(select 1 from public.cashier_shifts s where s.id=cash_movements.shift_id and s.business_id=cash_movements.business_id and s.cashier_id=auth.uid())));
drop policy if exists profiles_read_business_managers on public.profiles;
create policy profiles_read_business_managers on public.profiles for select to authenticated using(exists(select 1 from public.business_members m where m.user_id=profiles.id and (public.has_business_role(m.business_id,array['owner','manager']) or public.is_read_only_business_member(m.business_id))));
create or replace function public.get_business_product_costs(p_business_id uuid)
returns table(product_id uuid,purchase_price numeric) language sql stable security definer set search_path=public as $$
 select p.id,p.purchase_price from public.products p where p.business_id=p_business_id and (public.has_business_role(p_business_id,array['owner','manager']) or (public.is_read_only_business_member(p_business_id) and exists(select 1 from public.business_members m where m.business_id=p_business_id and m.user_id=auth.uid() and m.role in ('owner','manager'))));
$$;
revoke all on function public.get_business_product_costs(uuid) from public,anon; grant execute on function public.get_business_product_costs(uuid) to authenticated;
drop function if exists public.close_cashier_shift(uuid,uuid,numeric,text,numeric,numeric,numeric);
create or replace function public.close_cashier_shift(p_business_id uuid,p_shift_id uuid,p_actual_cash numeric,p_closing_note text default null)
returns public.cashier_shifts language plpgsql security definer set search_path=public as $$
declare s public.cashier_shifts; cash_sales numeric(14,2); gpay_sales numeric(14,2); card_sales numeric(14,2); legacy_cash numeric(14,2); legacy_gpay numeric(14,2); legacy_card numeric(14,2); cash_in numeric(14,2); cash_out numeric(14,2); begin
 if not public.has_business_role(p_business_id,array['owner','manager','cashier']) then raise exception 'Subscription does not allow changes to this business'; end if;
 if p_actual_cash is null or p_actual_cash<0 then raise exception 'Closing cash must be non-negative'; end if;
 select * into s from public.cashier_shifts where id=p_shift_id and business_id=p_business_id for update;
 if not found then raise exception 'Shift not found'; end if;
 if not public.has_business_role(p_business_id,array['owner','manager']) and s.cashier_id<>auth.uid() then raise exception 'You may only close your own shift'; end if;
 if s.status<>'open' then raise exception 'Shift is already closed'; end if;
 select coalesce(sum(ip.amount) filter(where lower(ip.method)='cash'),0),coalesce(sum(ip.amount) filter(where lower(ip.method) in ('upi','gpay','google_pay')),0),coalesce(sum(ip.amount) filter(where lower(ip.method)='card'),0) into cash_sales,gpay_sales,card_sales from public.invoice_payments ip join public.invoices i on i.id=ip.invoice_id and i.business_id=ip.business_id where ip.business_id=p_business_id and i.shift_id=p_shift_id and i.status in ('paid','complete') and ip.status in ('recorded','confirmed');
 select coalesce(sum(i.total) filter(where lower(replace(i.payment_method,' ','_'))='cash'),0),coalesce(sum(i.total) filter(where lower(replace(i.payment_method,' ','_')) in ('upi','gpay','google_pay')),0),coalesce(sum(i.total) filter(where lower(replace(i.payment_method,' ','_'))='card'),0) into legacy_cash,legacy_gpay,legacy_card from public.invoices i where i.business_id=p_business_id and i.shift_id=p_shift_id and i.status in ('paid','complete') and not exists(select 1 from public.invoice_payments ip where ip.business_id=i.business_id and ip.invoice_id=i.id);
 cash_sales:=cash_sales+legacy_cash;gpay_sales:=gpay_sales+legacy_gpay;card_sales:=card_sales+legacy_card;
 select coalesce(sum(amount) filter(where direction='in'),0),coalesce(sum(amount) filter(where direction='out'),0) into cash_in,cash_out from public.cash_movements where business_id=p_business_id and shift_id=p_shift_id;
 update public.cashier_shifts set expected_cash=opening_cash+cash_sales+cash_in-cash_out,closing_cash=p_actual_cash,difference=p_actual_cash-(opening_cash+cash_sales+cash_in-cash_out),cash_received=cash_sales,gpay_received=gpay_sales,card_received=card_sales,status='closed',closed_at=now(),closing_note=p_closing_note where id=p_shift_id and business_id=p_business_id returning * into s;
 insert into public.audit_logs(business_id,actor_id,actor_role,action,target_type,target_id,reason,details) values(p_business_id,auth.uid(),case when public.has_business_role(p_business_id,array['owner']) then 'owner' when public.has_business_role(p_business_id,array['manager']) then 'manager' else 'cashier' end,'shift.close','shift',p_shift_id::text,coalesce(p_closing_note,''),jsonb_build_object('expected_cash',s.expected_cash,'actual_cash',s.closing_cash,'difference',s.difference,'cash_received',s.cash_received,'gpay_received',s.gpay_received,'card_received',s.card_received)); return s;
end $$;
revoke all on function public.close_cashier_shift(uuid,uuid,numeric,text) from public,anon; grant execute on function public.close_cashier_shift(uuid,uuid,numeric,text) to authenticated;
create or replace function public.log_company_registration_for_admin()
returns trigger language plpgsql security definer set search_path=public as $$ begin
 insert into public.super_admin_activity(action,business_id,details) values('company_registered',new.id,jsonb_build_object('company_name',new.name,'registered_at',new.created_at)); return new;
end $$;
drop trigger if exists easybill_company_registration_log on public.businesses;
create trigger easybill_company_registration_log after insert on public.businesses for each row execute function public.log_company_registration_for_admin();
create or replace function public.log_subscription_plan_change()
returns trigger language plpgsql security definer set search_path=public as $$ begin
 if public.is_super_admin() then insert into public.super_admin_activity(admin_id,action,details) values(auth.uid(),case when tg_op='INSERT' then 'subscription_plan_created' else 'subscription_plan_changed' end,jsonb_build_object('plan_id',new.id,'name',new.name,'duration_days',new.duration_days,'price',new.price,'enabled',new.enabled)); end if; return new;
end $$;
drop trigger if exists easybill_subscription_plan_log on public.subscription_plans;
create trigger easybill_subscription_plan_log after insert or update on public.subscription_plans for each row execute function public.log_subscription_plan_change();

create or replace function public.admin_dashboard()
returns jsonb language plpgsql stable security definer set search_path=public as $$ declare result jsonb; begin
 if not public.is_super_admin() then raise exception 'Super Admin access required'; end if;
 select jsonb_build_object(
  'companies',(select count(*) from public.businesses),
  'active',(select count(*) from (select distinct on(business_id) business_id,expires_at from public.business_subscriptions order by business_id,expires_at desc,created_at desc) x where x.expires_at>=now() and not exists(select 1 from public.business_access_controls a where a.business_id=x.business_id and a.mode<>'normal')),
  'expiring',(select count(*) from (select distinct on(business_id) business_id,expires_at from public.business_subscriptions order by business_id,expires_at desc,created_at desc) x where x.expires_at between now() and now()+interval '7 days' and not exists(select 1 from public.business_access_controls a where a.business_id=x.business_id and a.mode<>'normal')),
  'grace',(select count(*) from (select distinct on(business_id) business_id,expires_at from public.business_subscriptions order by business_id,expires_at desc,created_at desc) x where x.expires_at<now() and x.expires_at+interval '3 days'>=now() and not exists(select 1 from public.business_access_controls a where a.business_id=x.business_id and a.mode<>'normal')),
  'expired',(select count(*) from (select distinct on(business_id) business_id,expires_at from public.business_subscriptions order by business_id,expires_at desc,created_at desc) x where x.expires_at+interval '3 days'<now() and not exists(select 1 from public.business_access_controls a where a.business_id=x.business_id and a.mode<>'normal')),
  'suspended',(select count(*) from public.business_access_controls where mode in ('blocked','read_only')),
  'revenue',(select coalesce(sum(amount),0) from public.subscription_payments where status='verified'),
  'recent',(select coalesce(jsonb_agg(to_jsonb(a) order by a.created_at desc),'[]'::jsonb) from (select a.*,p.email as admin_email,b.name as company_name from public.super_admin_activity a left join auth.users p on p.id=a.admin_id left join public.businesses b on b.id=a.business_id order by a.created_at desc limit 12) a)
 ) into result; return result;
end $$;
revoke all on function public.admin_dashboard() from public,anon; grant execute on function public.admin_dashboard() to authenticated;

create or replace function public.admin_companies()
returns jsonb language plpgsql stable security definer set search_path=public as $$ declare result jsonb; begin
 if not public.is_super_admin() then raise exception 'Super Admin access required'; end if;
 select coalesce(jsonb_agg(jsonb_build_object('id',b.id,'name',b.name,'email',b.email,'phone',b.phone,'created_at',b.created_at,'owner_name',p.name,'owner_email',p.email,'owner_phone',p.phone,'access_mode',coalesce(ac.mode,'normal'),'access_reason',ac.reason,'subscription',coalesce(to_jsonb(s),'{}'::jsonb)) order by b.created_at desc),'[]'::jsonb) into result
 from public.businesses b left join lateral (select x.* from public.business_members m join public.profiles x on x.id=m.user_id where m.business_id=b.id and m.role='owner' order by m.created_at limit 1) p on true
 left join lateral (select s.* from public.business_subscriptions s where s.business_id=b.id order by s.expires_at desc,s.created_at desc limit 1) s on true
 left join public.business_access_controls ac on ac.business_id=b.id;
 return result;
end $$;
revoke all on function public.admin_companies() from public,anon; grant execute on function public.admin_companies() to authenticated;
create or replace function public.admin_list_super_admins()
returns jsonb language plpgsql stable security definer set search_path=public as $$ declare result jsonb; begin
 if not public.is_super_admin() then raise exception 'Super Admin access required'; end if;
 select coalesce(jsonb_agg(jsonb_build_object('user_id',a.user_id,'email',u.email,'created_at',a.created_at,'active',a.active) order by a.created_at),'[]'::jsonb) into result from public.super_admins a join auth.users u on u.id=a.user_id; return result;
end $$;
revoke all on function public.admin_list_super_admins() from public,anon; grant execute on function public.admin_list_super_admins() to authenticated;

create or replace function public.owner_create_razorpay_order(p_business_id uuid,p_plan_id uuid,p_order_id text)
returns uuid language plpgsql security definer set search_path=public as $$ declare pay_id uuid; pl subscription_plans%rowtype; begin
 if not exists(select 1 from public.business_members where business_id=p_business_id and user_id=auth.uid() and role='owner' and coalesce(is_active,true)) then raise exception 'Owner access required'; end if;
 select * into pl from public.subscription_plans where id=p_plan_id and enabled; if not found then raise exception 'Plan is unavailable'; end if;
 insert into public.subscription_payments(business_id,plan_id,amount,currency,method,status,gateway_order_id,recorded_by)
 values(p_business_id,p_plan_id,pl.price,pl.currency,'razorpay','pending',p_order_id,auth.uid()) returning id into pay_id; return pay_id;
end $$;
revoke all on function public.owner_create_razorpay_order(uuid,uuid,text) from public,anon; grant execute on function public.owner_create_razorpay_order(uuid,uuid,text) to authenticated;

create or replace function public.apply_verified_razorpay_payment(p_payment_id uuid,p_order_id text,p_gateway_payment_id text)
returns uuid language plpgsql security definer set search_path=public as $$ declare pay subscription_payments%rowtype; pl subscription_plans%rowtype; prior business_subscriptions%rowtype; start_time timestamptz; sub_id uuid; had_prior boolean; begin
 if coalesce(auth.role(),'')<>'service_role' then raise exception 'Payment verifier service required'; end if;
 select * into pay from public.subscription_payments where id=p_payment_id and status='pending' and gateway_order_id=p_order_id for update;
 if not found then raise exception 'Pending payment not found'; end if;
 select * into pl from public.subscription_plans where id=pay.plan_id; if not found then raise exception 'Plan no longer exists'; end if;
 select * into prior from public.business_subscriptions where business_id=pay.business_id order by expires_at desc limit 1; had_prior:=found;
 start_time:=case when found and prior.expires_at+interval '3 days'>=now() then prior.expires_at else now() end;
 update public.subscription_payments set status='verified',gateway_payment_id=p_gateway_payment_id,reference=p_gateway_payment_id,paid_at=now() where id=pay.id;
 insert into public.business_subscriptions(business_id,plan_id,starts_at,expires_at,created_by) values(pay.business_id,pl.id,start_time,start_time+make_interval(days=>pl.duration_days),null) returning id into sub_id;
 update public.subscription_payments set subscription_id=sub_id where id=pay.id;
 insert into public.subscription_events(business_id,subscription_id,event_type,details) values(pay.business_id,sub_id,case when had_prior then 'renewed' else 'activated' end,jsonb_build_object('payment_id',pay.id,'gateway_payment_id',p_gateway_payment_id));
 insert into public.super_admin_activity(action,business_id,details) values('online_payment_verified',pay.business_id,jsonb_build_object('payment_id',pay.id,'gateway_payment_id',p_gateway_payment_id,'subscription_id',sub_id));
 insert into public.subscription_notifications(business_id,recipient_id,event_key,title,body) select pay.business_id,m.user_id,'renewal-'||sub_id,'Payment received','Your EasyBILL subscription was renewed through '||pl.name||'.' from public.business_members m where m.business_id=pay.business_id and m.role='owner' on conflict do nothing;
 insert into public.subscription_notifications(business_id,recipient_id,event_key,title,body,channel) select pay.business_id,m.user_id,'renewal-'||sub_id,'Payment received','Your EasyBILL subscription was renewed through '||pl.name||'.','email' from public.business_members m where m.business_id=pay.business_id and m.role='owner' on conflict do nothing;
 insert into public.subscription_notifications(business_id,recipient_id,event_key,title,body) select pay.business_id,a.user_id,'payment-'||pay.id,'Online payment verified — '||(select name from public.businesses where id=pay.business_id),'Payment verified and subscription renewed.' from public.super_admins a where a.active on conflict do nothing;
 return sub_id;
end $$;
revoke all on function public.apply_verified_razorpay_payment(uuid,text,text) from public,anon,authenticated; grant execute on function public.apply_verified_razorpay_payment(uuid,text,text) to service_role;

create or replace function public.admin_set_access(p_business_id uuid,p_mode text,p_reason text)
returns void language plpgsql security definer set search_path=public as $$ begin
 if not public.is_super_admin() then raise exception 'Super Admin access required'; end if;
 if p_mode not in ('normal','read_only','blocked') then raise exception 'Invalid access mode'; end if;
 if p_mode<>'normal' and length(trim(coalesce(p_reason,'')))<3 then raise exception 'A suspension reason is required'; end if;
 insert into public.business_access_controls(business_id,mode,reason,changed_by,changed_at) values(p_business_id,p_mode,nullif(trim(p_reason),''),auth.uid(),now()) on conflict(business_id) do update set mode=excluded.mode,reason=excluded.reason,changed_by=excluded.changed_by,changed_at=excluded.changed_at;
 insert into public.business_access_history(business_id,actor_id,mode,reason) values(p_business_id,auth.uid(),p_mode,nullif(trim(p_reason),''));
 insert into public.subscription_events(business_id,actor_id,event_type,reason,details) values(p_business_id,auth.uid(),case p_mode when 'normal' then 'reactivated' else 'suspended' end,p_reason,jsonb_build_object('access_mode',p_mode));
 insert into public.super_admin_activity(admin_id,action,business_id,details) values(auth.uid(),case p_mode when 'normal' then 'company_reactivated' else 'company_suspended' end,p_business_id,jsonb_build_object('mode',p_mode,'reason',p_reason));
 insert into public.subscription_notifications(business_id,recipient_id,event_key,title,body) select p_business_id,m.user_id,case p_mode when 'normal' then 'reactivated-' else 'suspended-' end||clock_timestamp()::date,case p_mode when 'normal' then 'Company access restored' else 'Company access restricted' end,case when p_mode='normal' then 'Your EasyBILL company access has been restored.' else 'Your EasyBILL company access was restricted. Contact support or your administrator for details.' end from public.business_members m where m.business_id=p_business_id and m.role='owner' on conflict do nothing;
 insert into public.subscription_notifications(business_id,recipient_id,event_key,title,body,channel) select p_business_id,m.user_id,case p_mode when 'normal' then 'reactivated-' else 'suspended-' end||clock_timestamp()::date,case p_mode when 'normal' then 'Company access restored' else 'Company access restricted' end,case when p_mode='normal' then 'Your EasyBILL company access has been restored.' else 'Your EasyBILL company access was restricted. Contact support or your administrator for details.' end,'email' from public.business_members m where m.business_id=p_business_id and m.role='owner' on conflict do nothing;
end $$;
revoke all on function public.admin_set_access(uuid,text,text) from public,anon; grant execute on function public.admin_set_access(uuid,text,text) to authenticated;

create or replace function public.admin_activate_subscription(p_business_id uuid,p_plan_id uuid,p_starts_at timestamptz,p_expires_at timestamptz,p_amount numeric,p_method text,p_reference text,p_notes text,p_complimentary boolean default false,p_reason text default null)
returns uuid language plpgsql security definer set search_path=public as $$ declare sid uuid; pid uuid; had_prior boolean; begin
 if not public.is_super_admin() then raise exception 'Super Admin access required'; end if;
 if p_expires_at<=p_starts_at or p_amount<0 then raise exception 'Invalid subscription period or amount'; end if;
 if p_complimentary and length(trim(coalesce(p_reason,'')))<3 then raise exception 'Complimentary access requires a reason'; end if;
 if not p_complimentary and p_amount<=0 then raise exception 'Paid activations require a positive payment; use complimentary access and record a reason.'; end if;
 if not p_complimentary and p_method not in ('cash','bank_transfer','upi','cheque','other') then raise exception 'Invalid offline payment method'; end if;
 select exists(select 1 from public.business_subscriptions where business_id=p_business_id) into had_prior;
 insert into public.business_subscriptions(business_id,plan_id,starts_at,expires_at,complimentary,reason,created_by) values(p_business_id,p_plan_id,p_starts_at,p_expires_at,p_complimentary,p_reason,auth.uid()) returning id into sid;
 insert into public.subscription_payments(business_id,subscription_id,plan_id,amount,method,status,reference,paid_at,recorded_by,notes) values(p_business_id,sid,p_plan_id,p_amount,case when p_complimentary then 'complimentary' else p_method end,'verified',p_reference,now(),auth.uid(),p_notes) returning id into pid;
 insert into public.subscription_events(business_id,subscription_id,actor_id,event_type,reason,details) values(p_business_id,sid,auth.uid(),case when p_complimentary then 'complimentary' when had_prior then 'renewed' else 'activated' end,p_reason,jsonb_build_object('payment_id',pid,'amount',p_amount,'method',p_method,'expires_at',p_expires_at));
 insert into public.super_admin_activity(admin_id,action,business_id,details) values(auth.uid(),case when p_complimentary then 'complimentary_access' when had_prior then 'subscription_renewed_offline' else 'offline_payment_recorded' end,p_business_id,jsonb_build_object('payment_id',pid,'subscription_id',sid,'reason',p_reason));
 insert into public.subscription_notifications(business_id,recipient_id,event_key,title,body) select p_business_id,m.user_id,'subscription-activated-'||sid,'Subscription activated','Your EasyBILL subscription is active until '||p_expires_at::date from public.business_members m where m.business_id=p_business_id and m.role='owner' on conflict do nothing;
 insert into public.subscription_notifications(business_id,recipient_id,event_key,title,body,channel) select p_business_id,m.user_id,'subscription-activated-'||sid,'Subscription activated','Your EasyBILL subscription is active until '||p_expires_at::date,'email' from public.business_members m where m.business_id=p_business_id and m.role='owner' on conflict do nothing;
 return sid;
end $$;
revoke all on function public.admin_activate_subscription(uuid,uuid,timestamptz,timestamptz,numeric,text,text,text,boolean,text) from public,anon; grant execute on function public.admin_activate_subscription(uuid,uuid,timestamptz,timestamptz,numeric,text,text,text,boolean,text) to authenticated;

create or replace function public.owner_subscription_status(p_business_id uuid) returns jsonb language plpgsql stable security definer set search_path=public as $$ declare r jsonb; mode_value text; access_reason text; begin
 if not exists(select 1 from public.business_members where business_id=p_business_id and user_id=auth.uid() and role='owner' and coalesce(is_active,true)) then raise exception 'Owner access required'; end if;
 select to_jsonb(s) into r from public.current_subscription(p_business_id) s;
 select mode,reason into mode_value,access_reason from public.business_access_controls where business_id=p_business_id;
 r:=coalesce(r,'{"status":"unsubscribed"}'::jsonb)||jsonb_build_object('access_mode',coalesce(mode_value,'normal'),'access_reason',access_reason);
 if mode_value='blocked' then r:=jsonb_set(r,'{status}','"suspended"'::jsonb); end if;
 return r;
end $$;
revoke all on function public.owner_subscription_status(uuid) from public,anon; grant execute on function public.owner_subscription_status(uuid) to authenticated;

create or replace function public.mark_subscription_notification_read(p_id uuid) returns void language sql security definer set search_path=public as $$ update public.subscription_notifications set status='read' where id=p_id and recipient_id=auth.uid(); $$;
revoke all on function public.mark_subscription_notification_read(uuid) from public,anon; grant execute on function public.mark_subscription_notification_read(uuid) to authenticated;

create or replace function public.queue_subscription_reminders()
returns integer language plpgsql security definer set search_path=public as $$ declare s record; m record; d integer; event_name text; n integer:=0; title_text text; body_text text; begin
 if coalesce(auth.role(),'')<>'service_role' then raise exception 'Scheduler service required'; end if;
 for s in select distinct on (business_id) * from public.business_subscriptions order by business_id,expires_at desc,created_at desc loop
  d:=(s.expires_at::date-current_date);
  if d in (7,3,1,0) then event_name:='expiry-'||d; title_text:=case when d=0 then 'Subscription expires today' else 'Subscription expires in '||d||' day(s)' end; body_text:='Renew EasyBILL to keep your business workspace available.';
  elsif d<0 and d>=-3 then event_name:='grace-'||abs(d); title_text:='Subscription grace period'; body_text:='Your subscription has expired. Renew within the 3-day grace period to keep access.';
  elsif d=-4 then event_name:='grace-ended'; title_text:='Subscription access paused'; body_text:='The grace period ended. Your business records remain safe; renew to restore access.';
  else continue; end if;
  event_name:=s.id::text||'-'||event_name;
  for m in select user_id from public.business_members where business_id=s.business_id and role='owner' and coalesce(is_active,true) loop
   insert into public.subscription_notifications(business_id,recipient_id,event_key,title,body,channel) values(s.business_id,m.user_id,event_name,title_text,body_text,'in_app') on conflict do nothing;
   insert into public.subscription_notifications(business_id,recipient_id,event_key,title,body,channel) values(s.business_id,m.user_id,event_name,title_text,body_text,'email') on conflict do nothing;
   n:=n+1;
  end loop;
  insert into public.subscription_notifications(business_id,recipient_id,event_key,title,body,channel)
   select s.business_id,a.user_id,event_name,title_text||' — '||(select name from public.businesses where id=s.business_id),body_text,'email' from public.super_admins a where a.active on conflict do nothing;
  insert into public.subscription_notifications(business_id,recipient_id,event_key,title,body,channel)
   select s.business_id,a.user_id,event_name,title_text||' — '||(select name from public.businesses where id=s.business_id),body_text,'in_app' from public.super_admins a where a.active on conflict do nothing;
 end loop; return n;
end $$;
revoke all on function public.queue_subscription_reminders() from public,anon,authenticated; grant execute on function public.queue_subscription_reminders() to service_role;

create or replace function public.admin_verify_subscription_payment(p_payment_id uuid,p_reason text,p_reference text)
returns uuid language plpgsql security definer set search_path=public as $$ declare pay subscription_payments%rowtype; pl subscription_plans%rowtype; prior business_subscriptions%rowtype; start_time timestamptz; sub_id uuid; had_prior boolean; begin
 if not public.is_super_admin() then raise exception 'Super Admin access required'; end if;
 if length(trim(coalesce(p_reason,'')))<5 then raise exception 'A verification reason is required.'; end if;
 if length(trim(coalesce(p_reference,'')))<3 then raise exception 'Enter the verified transaction or receipt reference.'; end if;
 select * into pay from public.subscription_payments where id=p_payment_id and status='pending' for update; if not found then raise exception 'Pending payment not found.'; end if;
 if pay.method<>'razorpay' then raise exception 'Only pending online payments can be manually verified here.'; end if;
 select * into pl from public.subscription_plans where id=pay.plan_id; if not found then raise exception 'Subscription plan no longer exists.'; end if;
 select * into prior from public.business_subscriptions where business_id=pay.business_id order by expires_at desc limit 1; had_prior:=found;
 start_time:=case when had_prior and prior.expires_at+interval '3 days'>=now() then prior.expires_at else now() end;
 update public.subscription_payments set status='verified',paid_at=now(),recorded_by=auth.uid(),reference=trim(p_reference),notes=concat_ws(E'\n',notes,'Manual verification: '||trim(p_reason)) where id=pay.id;
 insert into public.business_subscriptions(business_id,plan_id,starts_at,expires_at,created_by) values(pay.business_id,pl.id,start_time,start_time+make_interval(days=>pl.duration_days),auth.uid()) returning id into sub_id;
 update public.subscription_payments set subscription_id=sub_id where id=pay.id;
 insert into public.subscription_events(business_id,subscription_id,actor_id,event_type,reason,details) values(pay.business_id,sub_id,auth.uid(),'payment_manually_verified',trim(p_reason),jsonb_build_object('payment_id',pay.id));
 insert into public.super_admin_activity(admin_id,action,business_id,details) values(auth.uid(),'payment_manually_verified',pay.business_id,jsonb_build_object('payment_id',pay.id,'reason',trim(p_reason),'reference',trim(p_reference)));
 insert into public.subscription_notifications(business_id,recipient_id,event_key,title,body) select pay.business_id,m.user_id,'manual-verified-'||pay.id,'Payment verified','Your payment was manually verified and your EasyBILL subscription is active.' from public.business_members m where m.business_id=pay.business_id and m.role='owner' on conflict do nothing;
 insert into public.subscription_notifications(business_id,recipient_id,event_key,title,body,channel) select pay.business_id,m.user_id,'manual-verified-'||pay.id,'Payment verified','Your payment was manually verified and your EasyBILL subscription is active.','email' from public.business_members m where m.business_id=pay.business_id and m.role='owner' on conflict do nothing;
 return sub_id;
end $$;
revoke all on function public.admin_verify_subscription_payment(uuid,text,text) from public,anon; grant execute on function public.admin_verify_subscription_payment(uuid,text,text) to authenticated;

-- First administrator is bootstrapped manually by a trusted project owner after user signup:
-- insert into public.super_admins(user_id) values('<auth.users UUID>');

notify pgrst, 'reload schema';
