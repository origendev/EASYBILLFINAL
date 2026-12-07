-- =====================================================================
-- EasyBILL  STAGE 6 (OPTIONAL) : database-side read-only / blocked guard
-- Apply only after stages 1-5 are verified and you have decided to rely on the
-- database (not only the app UI) to enforce read_only / blocked.
--
-- HOW (all ADDITIVE, nothing existing is replaced):
--   * BEFORE INSERT/UPDATE/DELETE triggers on operational tables reject writes
--     when the business access mode is not 'normal'. Triggers also fire inside
--     SECURITY DEFINER RPCs (save_invoice_with_stock, receive_purchase, ...), so RPC writes are covered.
--   * RESTRICTIVE SELECT policies hide operational rows from ACTIVE members of a 'blocked' business.
--     (businesses / business_members / profiles stay readable so the user can sign in and see the subscription screen.)
--   * Fast path: if a business has no access-control row, or mode='normal' and enforcement is off,
--     the check is one primary-key lookup and the write proceeds. Default rollout => zero behaviour change.
--   * Calls with no auth.uid() (SQL editor, service role, migrations) are never blocked.
-- KNOWN LIMITS: SECURITY DEFINER read RPCs (e.g. get_business_product_costs) and Storage objects
--   are not covered by the blocked-read policies.
-- Rollback: supabase/rollback/20261117_06_rollback.sql
-- =====================================================================
do $$ begin
  if to_regprocedure('public._subscription_snapshot(uuid)') is null then raise exception 'Run stage 2 first'; end if;
end $$;

create or replace function public.business_access_mode(p_business_id uuid)
returns text language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null or p_business_id is null then return 'normal'; end if;
  if not exists (select 1 from public.business_access_controls c where c.business_id = p_business_id and (c.mode <> 'normal' or c.enforcement_enabled)) then return 'normal'; end if;
  return coalesce(public._subscription_snapshot(p_business_id)->>'access_mode', 'normal');
end $$;
revoke all on function public.business_access_mode(uuid) from public, anon, authenticated;

-- Used inside RLS policies, so authenticated needs EXECUTE. It returns false ONLY for an active member of a blocked business.
create or replace function public.business_read_allowed(p_business_id uuid)
returns boolean language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null then return true; end if;
  if not exists (select 1 from public.business_members m where m.business_id = p_business_id and m.user_id = auth.uid() and coalesce(m.is_active, true)) then return true; end if;
  return public.business_access_mode(p_business_id) <> 'blocked';
end $$;
revoke all on function public.business_read_allowed(uuid) from public, anon;
grant execute on function public.business_read_allowed(uuid) to authenticated;

create or replace function public.guard_business_write()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_biz uuid; v_mode text;
begin
  v_biz := case when tg_op = 'DELETE' then old.business_id else new.business_id end;
  v_mode := public.business_access_mode(v_biz);
  if v_mode <> 'normal' then
    raise exception 'This business is in % mode. Changes are not allowed until access is restored.', replace(v_mode, '_', '-') using errcode = '42501';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
revoke all on function public.guard_business_write() from public, anon, authenticated;

do $$
declare t text;
begin
  foreach t in array array['customers','products','invoices','invoice_items','invoice_payments','stock_movements','returns','return_items','suppliers','purchases','purchase_items',
                           'cashier_shifts','cash_movements','loyalty_settings','loyalty_ledger','business_settings','pos_bill_counters','offline_sync_receipts'] loop
    if to_regclass('public.' || t) is not null and exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = t and column_name = 'business_id') then
      execute format('drop trigger if exists easybill_write_guard on public.%I', t);
      execute format('create trigger easybill_write_guard before insert or update or delete on public.%I for each row execute function public.guard_business_write()', t);
    end if;
  end loop;
  foreach t in array array['customers','products','invoices','invoice_items','invoice_payments','stock_movements','returns','return_items','suppliers','purchases','purchase_items',
                           'cashier_shifts','cash_movements','loyalty_settings','loyalty_ledger','business_settings','audit_logs','pos_bill_counters','offline_sync_receipts'] loop
    if to_regclass('public.' || t) is not null and exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = t and column_name = 'business_id') then
      execute format('drop policy if exists easybill_read_guard on public.%I', t);
      execute format('create policy easybill_read_guard on public.%I as restrictive for select to authenticated using (public.business_read_allowed(business_id))', t);
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';

-- ---------------- verification (read-only) ----------------
-- select event_object_table from information_schema.triggers where trigger_name='easybill_write_guard' group by 1 order by 1;
-- select tablename from pg_policies where policyname='easybill_read_guard' order by 1;
-- Behaviour test (disposable project): set a test business to read_only via the Super Admin dashboard, then try to add a customer as its owner -> expect "read-only mode" error.
