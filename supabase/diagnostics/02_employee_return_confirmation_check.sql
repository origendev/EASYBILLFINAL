-- =====================================================================
-- EasyBILL READ-ONLY CHECK: is employee refund confirmation (20261118_03) applied to THIS database?
-- Only SELECT statements. Run in the Supabase SQL Editor of the project the app is connected to.
-- =====================================================================

-- 1. MUST return applied = true. false => apply supabase/migrations/20261118_03_employee_return_confirmation.sql
select p.oid is not null as exists_,
       coalesce(pg_get_functiondef(p.oid) like '%Employees can only confirm a refund%', false) as applied,
       coalesce(p.prosecdef, false) as security_definer
from (select 1) x
left join pg_proc p on p.proname = 'approve_invoice_return' and p.pronamespace = 'public'::regnamespace;

-- 2. Exactly ONE overload must exist (signature uuid, uuid, boolean).
select p.oid::regprocedure as signature from pg_proc p where p.proname = 'approve_invoice_return' and p.pronamespace = 'public'::regnamespace;

-- 3. Grants: authenticated = true, anon = false, public = false.
select has_function_privilege('authenticated','public.approve_invoice_return(uuid,uuid,boolean)','execute') as authenticated_can_execute,
       has_function_privilege('anon','public.approve_invoice_return(uuid,uuid,boolean)','execute') as anon_can_execute;

-- 4. Direct writes must stay blocked for logged-in users (all four false).
select has_table_privilege('authenticated','public.returns','update') as returns_update,
       has_table_privilege('authenticated','public.returns','insert') as returns_insert,
       has_table_privilege('authenticated','public.return_items','update') as items_update,
       has_table_privilege('authenticated','public.return_items','insert') as items_insert;

-- 5. Prerequisite column (must be true).
select exists(select 1 from information_schema.columns where table_schema='public' and table_name='business_members' and column_name='is_active') as business_members_is_active;

-- 6. Your employees: role must be 'cashier' and is_active true, in the same business as the returns.
select bm.business_id, p.email, bm.role, bm.is_active from public.business_members bm left join public.profiles p on p.id = bm.user_id order by bm.business_id, bm.role;
