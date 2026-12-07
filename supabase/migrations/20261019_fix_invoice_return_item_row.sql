-- Use scalar column assignments when resolving the invoice item for a return.
create or replace function public.request_invoice_return(p_business_id uuid,p_invoice_id uuid,p_invoice_item_id uuid,p_quantity numeric,p_refund_amount numeric,p_reason text,p_disposition text default 'non_resalable',p_refund_method text default null)
returns uuid language plpgsql security definer set search_path=public as $$
declare r_id uuid; item_product_id uuid; item_product_name text; item_quantity numeric; item_total numeric; sold numeric; returned numeric; begin
  if not public.has_business_role(p_business_id,array['owner','manager','cashier']) then raise exception 'Business membership required'; end if;
  if p_quantity is null or p_quantity<=0 or p_refund_amount is null or p_refund_amount<0 or length(trim(coalesce(p_reason,'')))=0 then raise exception 'Invalid return request'; end if;
  if p_disposition not in ('resalable','damaged','expired','non_resalable') then raise exception 'Invalid stock disposition'; end if;
  select ii.product_id,ii.product_name,ii.quantity,ii.total into item_product_id,item_product_name,item_quantity,item_total from public.invoice_items ii join public.invoices i on i.id=ii.invoice_id and i.business_id=ii.business_id where ii.id=p_invoice_item_id and ii.invoice_id=p_invoice_id and ii.business_id=p_business_id for update of ii;
  if not found then raise exception 'Invoice item not found'; end if;
  sold:=item_quantity;
  select coalesce(sum(ri.quantity),0) into returned from public.return_items ri join public.returns r on r.id=ri.return_id and r.business_id=ri.business_id where ri.business_id=p_business_id and ri.invoice_item_id=p_invoice_item_id and r.status<>'rejected';
  if returned+p_quantity>sold then raise exception 'Return quantity exceeds remaining sold quantity'; end if;
  if p_refund_amount>round((item_total/greatest(item_quantity,0.001))*p_quantity,2)+0.01 then raise exception 'Refund amount exceeds the remaining line value for this quantity'; end if;
  insert into public.returns(business_id,invoice_id,return_number,reason,status,refund_method,refund_amount,stock_disposition,created_by)
  values(p_business_id,p_invoice_id,'RET-'||replace(gen_random_uuid()::text,'-',''),trim(p_reason),'requested',p_refund_method,p_refund_amount,p_disposition,auth.uid()) returning id into r_id;
  insert into public.return_items(business_id,return_id,invoice_item_id,product_id,product_name,quantity,refund_amount)
  values(p_business_id,r_id,p_invoice_item_id,item_product_id,item_product_name,p_quantity,p_refund_amount);
  insert into public.audit_logs(business_id,actor_id,actor_role,action,target_type,target_id,reason,details) values(p_business_id,auth.uid(),'member','return.request','return',r_id::text,trim(p_reason),jsonb_build_object('invoice_id',p_invoice_id,'invoice_item_id',p_invoice_item_id,'quantity',p_quantity,'refund_amount',p_refund_amount));
  return r_id;
end $$;
revoke all on function public.request_invoice_return(uuid,uuid,uuid,numeric,numeric,text,text,text) from public,anon;
grant execute on function public.request_invoice_return(uuid,uuid,uuid,numeric,numeric,text,text,text) to authenticated;
notify pgrst, 'reload schema';