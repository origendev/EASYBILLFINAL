-- Derive tender totals from completed sales when the cashier closes the shift.
drop function if exists public.close_cashier_shift(uuid,uuid,numeric,text,numeric,numeric,numeric);

create function public.close_cashier_shift(
  p_business_id uuid,
  p_shift_id uuid,
  p_actual_cash numeric,
  p_closing_note text default null
)
returns public.cashier_shifts language plpgsql security definer set search_path=public as $$
declare
  s public.cashier_shifts;
  cash_sales numeric(14,2);
  gpay_sales numeric(14,2);
  card_sales numeric(14,2);
  legacy_cash numeric(14,2);
  legacy_gpay numeric(14,2);
  legacy_card numeric(14,2);
  cash_in numeric(14,2);
  cash_out numeric(14,2);
begin
  if p_actual_cash is null or p_actual_cash < 0 then
    raise exception 'Closing cash must be non-negative';
  end if;

  select * into s from public.cashier_shifts
    where id=p_shift_id and business_id=p_business_id for update;
  if not found then raise exception 'Shift not found'; end if;
  if not public.has_business_role(p_business_id,array['owner','manager']) and s.cashier_id<>auth.uid() then
    raise exception 'You may only close your own shift';
  end if;
  if s.status<>'open' then raise exception 'Shift is already closed'; end if;

  select
    coalesce(sum(ip.amount) filter(where lower(ip.method)='cash'),0),
    coalesce(sum(ip.amount) filter(where lower(ip.method) in ('upi','gpay','google_pay')),0),
    coalesce(sum(ip.amount) filter(where lower(ip.method)='card'),0)
    into cash_sales,gpay_sales,card_sales
    from public.invoice_payments ip
    join public.invoices i on i.id=ip.invoice_id and i.business_id=ip.business_id
    where ip.business_id=p_business_id and i.shift_id=p_shift_id
      and i.status in ('paid','complete') and ip.status in ('recorded','confirmed');

  select
    coalesce(sum(i.total) filter(where lower(replace(i.payment_method,' ','_'))='cash'),0),
    coalesce(sum(i.total) filter(where lower(replace(i.payment_method,' ','_')) in ('upi','gpay','google_pay')),0),
    coalesce(sum(i.total) filter(where lower(replace(i.payment_method,' ','_'))='card'),0)
    into legacy_cash,legacy_gpay,legacy_card
    from public.invoices i
    where i.business_id=p_business_id and i.shift_id=p_shift_id
      and i.status in ('paid','complete')
      and not exists(
        select 1 from public.invoice_payments ip
        where ip.business_id=i.business_id and ip.invoice_id=i.id
      );

  cash_sales:=cash_sales+legacy_cash;
  gpay_sales:=gpay_sales+legacy_gpay;
  card_sales:=card_sales+legacy_card;

  select coalesce(sum(amount) filter(where direction='in'),0),
         coalesce(sum(amount) filter(where direction='out'),0)
    into cash_in,cash_out
    from public.cash_movements where business_id=p_business_id and shift_id=p_shift_id;

  update public.cashier_shifts
    set expected_cash=opening_cash+cash_sales+cash_in-cash_out,
        closing_cash=p_actual_cash,
        difference=p_actual_cash-(opening_cash+cash_sales+cash_in-cash_out),
        cash_received=cash_sales,
        gpay_received=gpay_sales,
        card_received=card_sales,
        status='closed',
        closed_at=now(),
        closing_note=p_closing_note
    where id=p_shift_id and business_id=p_business_id returning * into s;

  insert into public.audit_logs(business_id,actor_id,actor_role,action,target_type,target_id,reason,details)
    values(
      p_business_id,auth.uid(),
      case when public.has_business_role(p_business_id,array['owner']) then 'owner'
           when public.has_business_role(p_business_id,array['manager']) then 'manager' else 'cashier' end,
      'shift.close','shift',p_shift_id::text,coalesce(p_closing_note,''),
      jsonb_build_object(
        'expected_cash',s.expected_cash,'actual_cash',s.closing_cash,'difference',s.difference,
        'cash_received',s.cash_received,'gpay_received',s.gpay_received,'card_received',s.card_received
      )
    );
  return s;
end $$;

revoke all on function public.close_cashier_shift(uuid,uuid,numeric,text) from public,anon;
grant execute on function public.close_cashier_shift(uuid,uuid,numeric,text) to authenticated;

notify pgrst, 'reload schema';
