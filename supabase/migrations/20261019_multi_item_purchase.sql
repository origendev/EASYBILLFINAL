-- Add atomic receiving for a supplier purchase with multiple product lines.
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
  values(p_business_id,auth.uid(),'manager','purchase.receive','purchase',purchase_id::text,'Received supplier purchase',jsonb_build_object('item_count',item_count,'subtotal',subtotal_value,'supplier_id',p_supplier_id));
  return purchase_id;
end $$;
revoke all on function public.receive_purchase_items(uuid,uuid,text,jsonb) from public,anon;
grant execute on function public.receive_purchase_items(uuid,uuid,text,jsonb) to authenticated;

notify pgrst, 'reload schema';