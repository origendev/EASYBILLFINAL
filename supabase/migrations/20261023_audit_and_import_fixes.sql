-- Correct audit actor roles and keep audit history readable only by managers and owners.
-- No product SKU column exists, so SKUs remain local-only.

drop policy if exists audit_logs_read_member on public.audit_logs;
drop policy if exists audit_logs_read_manager on public.audit_logs;
create policy audit_logs_read_manager on public.audit_logs
  for select to authenticated
  using (public.has_business_role(business_id, array['owner','manager']));

create or replace function public.receive_purchase(
  p_business_id uuid,
  p_supplier_id uuid,
  p_product_id uuid,
  p_quantity numeric,
  p_unit_cost numeric,
  p_reference text default null,
  p_expiry_date date default null,
  p_batch_number text default null
)
returns uuid language plpgsql security definer set search_path=public as $$
declare
  purchase_id uuid;
  product_row public.products;
begin
  if not public.has_business_role(p_business_id,array['owner','manager']) then
    raise exception 'Manager permission required';
  end if;
  if p_quantity is null or p_quantity<=0 or p_unit_cost is null or p_unit_cost<0 then
    raise exception 'Invalid purchase quantity or cost';
  end if;
  if p_supplier_id is not null and not exists(select 1 from public.suppliers where id=p_supplier_id and business_id=p_business_id) then
    raise exception 'Supplier does not belong to this business';
  end if;
  select * into product_row from public.products where id=p_product_id and business_id=p_business_id for update;
  if not found then raise exception 'Product does not belong to this business'; end if;
  insert into public.purchases(business_id,supplier_id,supplier_invoice_ref,status,subtotal,created_by,received_at)
  values(p_business_id,p_supplier_id,p_reference,'received',round(p_quantity*p_unit_cost,2),auth.uid(),now()) returning id into purchase_id;
  insert into public.purchase_items(business_id,purchase_id,product_id,product_name,quantity,received_quantity,unit_cost,batch_number,expiry_date)
  values(p_business_id,purchase_id,p_product_id,product_row.name,p_quantity,p_quantity,p_unit_cost,p_batch_number,p_expiry_date);
  if product_row.track_stock then
    update public.products
    set current_stock=current_stock+p_quantity,purchase_price=p_unit_cost,expiry_date=coalesce(p_expiry_date,expiry_date)
    where id=p_product_id and business_id=p_business_id;
  end if;
  insert into public.stock_movements(business_id,product_id,type,quantity,reference)
  values(p_business_id,p_product_id,'purchase',p_quantity,coalesce(p_reference,purchase_id::text));
  insert into public.audit_logs(business_id,actor_id,actor_role,action,target_type,target_id,reason,details)
  values(
    p_business_id,auth.uid(),
    case when public.has_business_role(p_business_id,array['owner']) then 'owner' else 'manager' end,
    'purchase.receive','purchase',purchase_id::text,'Received stock',
    jsonb_build_object('product_id',p_product_id,'quantity',p_quantity,'unit_cost',p_unit_cost)
  );
  return purchase_id;
end $$;
revoke all on function public.receive_purchase(uuid,uuid,uuid,numeric,numeric,text,date,text) from public,anon;
grant execute on function public.receive_purchase(uuid,uuid,uuid,numeric,numeric,text,date,text) to authenticated;

create or replace function public.receive_purchase_items(
  p_business_id uuid,
  p_supplier_id uuid,
  p_reference text,
  p_items jsonb
)
returns uuid language plpgsql security definer set search_path=public as $$
declare
  purchase_id uuid;
  item jsonb;
  product_row public.products;
  product_id_value uuid;
  quantity_value numeric;
  unit_cost_value numeric;
  batch_number_value text;
  expiry_date_value date;
  subtotal_value numeric(14,2):=0;
  item_count integer:=0;
begin
  if not public.has_business_role(p_business_id,array['owner','manager']) then
    raise exception 'Manager permission required';
  end if;
  if jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items)<1 or jsonb_array_length(p_items)>100 then
    raise exception 'A purchase must contain between 1 and 100 product lines';
  end if;
  if p_supplier_id is not null and not exists(select 1 from public.suppliers where id=p_supplier_id and business_id=p_business_id) then
    raise exception 'Supplier does not belong to this business';
  end if;

  for item in select value from jsonb_array_elements(p_items) loop
    product_id_value:=nullif(item->>'product_id','')::uuid;
    quantity_value:=nullif(item->>'quantity','')::numeric;
    unit_cost_value:=nullif(item->>'unit_cost','')::numeric;
    if product_id_value is null or quantity_value is null or quantity_value<=0 or unit_cost_value is null or unit_cost_value<0 then
      raise exception 'Invalid purchase product, quantity or unit cost';
    end if;
    select * into product_row from public.products where id=product_id_value and business_id=p_business_id for update;
    if not found then raise exception 'Product does not belong to this business'; end if;
    subtotal_value:=subtotal_value+round(quantity_value*unit_cost_value,2);
    item_count:=item_count+1;
  end loop;

  insert into public.purchases(business_id,supplier_id,supplier_invoice_ref,status,subtotal,created_by,received_at)
  values(p_business_id,p_supplier_id,p_reference,'received',subtotal_value,auth.uid(),now()) returning id into purchase_id;

  for item in select value from jsonb_array_elements(p_items) loop
    product_id_value:=(item->>'product_id')::uuid;
    quantity_value:=(item->>'quantity')::numeric;
    unit_cost_value:=(item->>'unit_cost')::numeric;
    batch_number_value:=nullif(item->>'batch_number','');
    expiry_date_value:=nullif(item->>'expiry_date','')::date;
    select * into product_row from public.products where id=product_id_value and business_id=p_business_id for update;

    insert into public.purchase_items(business_id,purchase_id,product_id,product_name,quantity,received_quantity,unit_cost,batch_number,expiry_date)
    values(p_business_id,purchase_id,product_id_value,product_row.name,quantity_value,quantity_value,unit_cost_value,batch_number_value,expiry_date_value);

    if product_row.track_stock then
      update public.products
      set current_stock=current_stock+quantity_value,
          purchase_price=unit_cost_value,
          expiry_date=coalesce(expiry_date_value,expiry_date)
      where id=product_id_value and business_id=p_business_id;
    end if;
    insert into public.stock_movements(business_id,product_id,type,quantity,reference)
    values(p_business_id,product_id_value,'purchase',quantity_value,coalesce(p_reference,purchase_id::text));
  end loop;

  insert into public.audit_logs(business_id,actor_id,actor_role,action,target_type,target_id,reason,details)
  values(
    p_business_id,auth.uid(),
    case when public.has_business_role(p_business_id,array['owner']) then 'owner' else 'manager' end,
    'purchase.receive','purchase',purchase_id::text,'Received supplier purchase',
    jsonb_build_object('item_count',item_count,'subtotal',subtotal_value,'supplier_id',p_supplier_id)
  );
  return purchase_id;
end $$;
revoke all on function public.receive_purchase_items(uuid,uuid,text,jsonb) from public,anon;
grant execute on function public.receive_purchase_items(uuid,uuid,text,jsonb) to authenticated;

create or replace function public.request_invoice_return(
  p_business_id uuid,
  p_invoice_id uuid,
  p_invoice_item_id uuid,
  p_quantity numeric,
  p_refund_amount numeric,
  p_reason text,
  p_disposition text default 'non_resalable',
  p_refund_method text default null
)
returns uuid language plpgsql security definer set search_path=public as $$
declare
  r_id uuid;
  item_product_id uuid;
  item_product_name text;
  item_quantity numeric;
  item_total numeric;
  sold numeric;
  returned numeric;
begin
  if not public.has_business_role(p_business_id,array['owner','manager','cashier']) then raise exception 'Business membership required'; end if;
  if p_quantity is null or p_quantity<=0 or p_refund_amount is null or p_refund_amount<0 or length(trim(coalesce(p_reason,'')))=0 then raise exception 'Invalid return request'; end if;
  if p_disposition not in ('resalable','damaged','expired','non_resalable') then raise exception 'Invalid stock disposition'; end if;
  select ii.product_id,ii.product_name,ii.quantity,ii.total
  into item_product_id,item_product_name,item_quantity,item_total
  from public.invoice_items ii
  join public.invoices i on i.id=ii.invoice_id and i.business_id=ii.business_id
  where ii.id=p_invoice_item_id and ii.invoice_id=p_invoice_id and ii.business_id=p_business_id
  for update of ii;
  if not found then raise exception 'Invoice item not found'; end if;
  sold:=item_quantity;
  select coalesce(sum(ri.quantity),0) into returned
  from public.return_items ri
  join public.returns r on r.id=ri.return_id and r.business_id=ri.business_id
  where ri.business_id=p_business_id and ri.invoice_item_id=p_invoice_item_id and r.status<>'rejected';
  if returned+p_quantity>sold then raise exception 'Return quantity exceeds remaining sold quantity'; end if;
  if p_refund_amount>round((item_total/greatest(item_quantity,0.001))*p_quantity,2)+0.01 then
    raise exception 'Refund amount exceeds the remaining line value for this quantity';
  end if;
  insert into public.returns(business_id,invoice_id,return_number,reason,status,refund_method,refund_amount,stock_disposition,created_by)
  values(p_business_id,p_invoice_id,'RET-'||replace(gen_random_uuid()::text,'-',''),trim(p_reason),'requested',p_refund_method,p_refund_amount,p_disposition,auth.uid())
  returning id into r_id;
  insert into public.return_items(business_id,return_id,invoice_item_id,product_id,product_name,quantity,refund_amount)
  values(p_business_id,r_id,p_invoice_item_id,item_product_id,item_product_name,p_quantity,p_refund_amount);
  insert into public.audit_logs(business_id,actor_id,actor_role,action,target_type,target_id,reason,details)
  values(
    p_business_id,auth.uid(),
    case when public.has_business_role(p_business_id,array['owner']) then 'owner'
         when public.has_business_role(p_business_id,array['manager']) then 'manager' else 'cashier' end,
    'return.request','return',r_id::text,trim(p_reason),
    jsonb_build_object('invoice_id',p_invoice_id,'invoice_item_id',p_invoice_item_id,'quantity',p_quantity,'refund_amount',p_refund_amount)
  );
  return r_id;
end $$;
revoke all on function public.request_invoice_return(uuid,uuid,uuid,numeric,numeric,text,text,text) from public,anon;
grant execute on function public.request_invoice_return(uuid,uuid,uuid,numeric,numeric,text,text,text) to authenticated;

create or replace function public.close_cashier_shift(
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
