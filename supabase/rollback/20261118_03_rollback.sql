-- Rollback for 20261118_03_employee_return_confirmation.sql
-- Restores approve_invoice_return(uuid,uuid,boolean) to its previous owner/manager-only definition
-- (copied verbatim from 20261016_stage1_10_additive.sql). No table, column, policy or row is changed.
-- Returns already confirmed by employees stay confirmed; their audit rows are kept.
create or replace function public.approve_invoice_return(p_business_id uuid,p_return_id uuid,p_refund_confirmed boolean default false)
returns public.returns language plpgsql security definer set search_path=public as $$
declare r public.returns; ri record; inv public.invoices; earned integer; reversed_points integer; reverse_points integer; remaining_points integer; begin
  if not public.has_business_role(p_business_id,array['owner','manager']) then raise exception 'Manager permission required'; end if;
  select * into r from public.returns where id=p_return_id and business_id=p_business_id for update;
  if not found then raise exception 'Return request not found'; end if;
  if r.status='rejected' then raise exception 'Rejected return cannot be approved'; end if;
  if r.status='refunded' then return r; end if;
  if r.status='requested' then
    for ri in select * from public.return_items where return_id=r.id and business_id=p_business_id for update loop
      if r.stock_disposition='resalable' and not ri.stock_restored and ri.product_id is not null then
        update public.products set current_stock=current_stock+ri.quantity where id=ri.product_id and business_id=p_business_id and track_stock;
        if found then
          insert into public.stock_movements(business_id,product_id,type,quantity,reference) values(p_business_id,ri.product_id,'return',ri.quantity,'Approved return '||r.return_number);
          update public.return_items set stock_restored=true where id=ri.id and business_id=p_business_id;
        end if;
      end if;
    end loop;
    select * into inv from public.invoices where id=r.invoice_id and business_id=p_business_id;
    if inv.customer_id is not null and inv.total>0 then
      select coalesce(sum(points),0)::integer into earned from public.loyalty_ledger where business_id=p_business_id and invoice_id=inv.id and entry_type='earn';
      select coalesce(sum(points),0)::integer into reversed_points from public.loyalty_ledger where business_id=p_business_id and invoice_id=inv.id and entry_type='return_reversal';
      remaining_points:=greatest(earned+reversed_points,0);
      reverse_points:=least(remaining_points,floor(remaining_points*(r.refund_amount/inv.total))::integer);
      if reverse_points>0 then insert into public.loyalty_ledger(business_id,customer_id,invoice_id,points,entry_type,reason,idempotency_key,created_by) values(p_business_id,inv.customer_id,inv.id,-reverse_points,'return_reversal','Loyalty points reversed for return','return:'||r.id::text,auth.uid()) on conflict(business_id,idempotency_key) do nothing; end if;
    end if;
  end if;
  update public.returns set status=case when p_refund_confirmed then 'refunded' else 'approved' end,
    approved_by=coalesce(approved_by,auth.uid()),approved_at=coalesce(approved_at,now()),
    refunded_at=case when p_refund_confirmed then coalesce(refunded_at,now()) else refunded_at end
    where id=r.id and business_id=p_business_id returning * into r;
  insert into public.audit_logs(business_id,actor_id,actor_role,action,target_type,target_id,reason,details)
  values(p_business_id,auth.uid(),case when public.has_business_role(p_business_id,array['owner']) then 'owner' else 'manager' end,
    case when p_refund_confirmed then 'return.refund_confirmed' else 'return.approved' end,'return',r.id::text,r.reason,jsonb_build_object('refund_amount',r.refund_amount,'status',r.status));
  return r;
end $$;
revoke all on function public.approve_invoice_return(uuid,uuid,boolean) from public,anon;
grant execute on function public.approve_invoice_return(uuid,uuid,boolean) to authenticated;
notify pgrst, 'reload schema';
