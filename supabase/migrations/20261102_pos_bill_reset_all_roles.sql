-- EasyBILL — allow Owner, Manager and Cashier (employee) accounts to reset POS bill numbering.
-- REVIEW BEFORE APPLYING. This file is NOT run automatically; apply it manually (SQL editor or `supabase db push`),
-- ideally on a test project first. It requires 20261101_pos_bill_numbering.sql to be applied already.
--
-- What it changes
--   * reset_pos_bill_number(uuid): the authorization check goes from array['owner'] to
--     array['owner','manager','cashier'] (the application's three real role names), still through the existing
--     public.has_business_role() helper.
--
-- What it keeps exactly as before
--   * Authentication is mandatory: auth.uid() must be non-null (anonymous callers are rejected, and anon has no
--     EXECUTE grant).
--   * Membership is verified on the server: has_business_role() looks for a business_members row for auth.uid()
--     in THE business passed in, so a user from another business is rejected.
--   * pos_bill_counters keeps Row Level Security enabled and no direct table access for API roles; the counter can
--     only change through the security-definer functions.
--   * No policy is dropped or disabled and no extra privilege is granted. The function only sets today's counter
--     for that one business to 0; it never reads or changes invoices, payments, sales or any other table.
--
-- Rollback (owner-only again): re-run the function from 20261101_pos_bill_numbering.sql.

create or replace function public.reset_pos_bill_number(p_business_id uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  d date;
begin
  if auth.uid() is null or not public.has_business_role(p_business_id, array['owner','manager','cashier']) then
    raise exception 'You do not have permission to reset the bill number for this business';
  end if;
  d := public.pos_business_date(p_business_id);
  insert into public.pos_bill_counters (business_id, business_date, last_number)
  values (p_business_id, d, 0)
  on conflict (business_id, business_date)
  do update set last_number = 0, updated_at = now();
  return 0;
end;
$$;

-- Same grants as before: signed-in users only, never anonymous or public.
revoke all on function public.reset_pos_bill_number(uuid) from public, anon;
grant execute on function public.reset_pos_bill_number(uuid) to authenticated;

notify pgrst, 'reload schema';
