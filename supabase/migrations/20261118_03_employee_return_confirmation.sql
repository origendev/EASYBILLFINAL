-- =====================================================================
-- EasyBILL  Let employees (role 'cashier') confirm customer returns / refunds
--
-- WHAT THIS DOES (idempotent; replaces ONE function, changes no table or policy):
--   Re-creates public.approve_invoice_return(uuid,uuid,boolean) - the SINGLE existing
--   return-processing implementation (stock restoration, loyalty reversal, status,
--   approver stamp, audit row) - so that a business 'cashier' may call it ONLY to
--   CONFIRM a refund (p_refund_confirmed = true) on a return of THEIR OWN business.
--
--   Authorization is decided here, on the server, from business_members:
--     owner / manager : unchanged - approve (false) or confirm refund (true)
--     cashier         : allowed ONLY with p_refund_confirmed = true
--     anyone else     : 'Active business membership required' (non-members, inactive members,
--                       members of a different business). anon has no EXECUTE grant at all.
--   NOTE: the message 'Manager permission required' is what the ORIGINAL (pre-migration) function
--   returns to an employee. If an employee still sees it, this migration is NOT applied to that database.
--   Every row touched is filtered by p_business_id, and the caller's role is looked up
--   for that same p_business_id, so a return id from another business is "not found".
--
--   Duplicate protection (row lock `for update` on the return, then):
--     status 'refunded'                         -> returns the row untouched (no stock, no loyalty, no audit)
--     status 'approved' and approve-only re-call -> returns the row untouched
--     stock restoration is additionally guarded by return_items.stock_restored
--     loyalty reversal is additionally guarded by its idempotency key
--   Audit: one append-only audit_logs row per real state change, with the actor's real role,
--   previous status and approval timestamp. returns.approved_by / approved_at / refunded_at
--   record who and when.
--
--   Direct table writes on returns / return_items stay revoked from `authenticated`.
--   Rollback: supabase/rollback/20261118_03_rollback.sql
-- =====================================================================
-- Fail early with a clear message if the database lacks what the function needs (apply 20261016_stage1_10_additive.sql first).
do $$ begin
  if to_regclass('public.returns') is null or to_regclass('public.return_items') is null or to_regclass('public.audit_logs') is null or to_regclass('public.stock_movements') is null or to_regclass('public.loyalty_ledger') is null then
    raise exception 'Prerequisite tables are missing. Apply supabase/migrations/20261016_stage1_10_additive.sql before this migration.';
  end if;
  if not exists (select 1 from information_schema.columns where table_schema='public' and table_name='business_members' and column_name='is_active') then
    raise exception 'business_members.is_active is missing. Apply supabase/migrations/20261016_stage1_10_additive.sql before this migration.';
  end if;
end $$;

create or replace function public.approve_invoice_return(p_business_id uuid,p_return_id uuid,p_refund_confirmed boolean default false)
returns public.returns language plpgsql security definer set search_path=public as $$
declare r public.returns; ri record; inv public.invoices; earned integer; reversed_points integer; reverse_points integer; remaining_points integer; actor_role text; prev_status text; begin
  -- Caller's role in THIS business (active membership only). NULL for anon, non-members and inactive members.
  select bm.role into actor_role from public.business_members bm where bm.business_id=p_business_id and bm.user_id=auth.uid() and bm.is_active=true;
  if actor_role is null or actor_role not in ('owner','manager','cashier') then raise exception 'Active business membership required'; end if;
  -- Employees get the return-confirmation action only; approving without a completed refund stays owner/manager.
  if actor_role='cashier' and coalesce(p_refund_confirmed,false) is not true then raise exception 'Employees can only confirm a refund; owner or manager permission is required for this action'; end if;
  select * into r from public.returns where id=p_return_id and business_id=p_business_id for update;
  if not found then raise exception 'Return request not found'; end if;
  if r.status='rejected' then raise exception 'Rejected return cannot be approved'; end if;
  if r.status='refunded' then return r; end if;
  if r.status='approved' and not coalesce(p_refund_confirmed,false) then return r; end if;
  prev_status:=r.status;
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
  values(p_business_id,auth.uid(),actor_role,
    case when p_refund_confirmed then 'return.refund_confirmed' else 'return.approved' end,'return',r.id::text,r.reason,
    jsonb_build_object('refund_amount',r.refund_amount,'status',r.status,'previous_status',prev_status,'return_number',r.return_number,'approved_by',r.approved_by,'approved_at',r.approved_at,'refunded_at',r.refunded_at));
  return r;
end $$;
revoke all on function public.approve_invoice_return(uuid,uuid,boolean) from public,anon;
grant execute on function public.approve_invoice_return(uuid,uuid,boolean) to authenticated;
notify pgrst, 'reload schema';
