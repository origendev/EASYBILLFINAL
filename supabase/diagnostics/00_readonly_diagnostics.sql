-- =====================================================================
-- EasyBILL READ-ONLY DIAGNOSTICS. Contains only SELECT statements. Run each block
-- in the Supabase SQL Editor BEFORE applying any migration and send me the output
-- if anything looks different from what the migrations assume.
-- =====================================================================

-- 1. Which subscription / super-admin objects exist already?
select 'table' kind, table_name name from information_schema.tables
 where table_schema='public' and table_name in ('subscription_plans','business_subscriptions','business_access_controls','business_access_history','super_admins','subscription_payments','subscription_events','super_admin_activity','subscription_notifications')
union all
select 'function', p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname='public' and p.proname in ('owner_subscription_status','current_subscription','is_super_admin','_subscription_snapshot','create_business','is_business_member','has_business_role','get_business_product_costs','clear_business_data')
order by 1,2;

-- 2. Columns of the core tables the migrations depend on
select table_name, column_name, data_type, is_nullable, column_default from information_schema.columns
 where table_schema='public' and table_name in ('businesses','profiles','business_members') order by table_name, ordinal_position;

-- 3. Helper / sensitive function definitions, owner, security mode, search_path (compare with docs: is_active must appear in the two helpers)
select p.proname, pg_get_function_identity_arguments(p.oid) args, pg_get_userbyid(p.proowner) owner, p.prosecdef security_definer, p.proconfig settings,
       pg_get_functiondef(p.oid) definition
  from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname='public' and p.proname in ('is_business_member','has_business_role','get_business_product_costs','create_business');

-- 4. Function EXECUTE grants (anon must NOT be able to run privileged functions)
select p.proname, pg_get_function_identity_arguments(p.oid) args,
       has_function_privilege('anon', p.oid, 'execute') anon_can_execute,
       has_function_privilege('authenticated', p.oid, 'execute') authenticated_can_execute
  from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' order by p.proname;

-- 5. Table grants for API roles
select grantee, table_name, string_agg(privilege_type, ', ' order by privilege_type) privileges
  from information_schema.role_table_grants where table_schema='public' and grantee in ('anon','authenticated')
 group by grantee, table_name order by table_name, grantee;

-- 6. Column-level privileges on products (purchase_price must NOT be selectable by authenticated)
select grantee, column_name, privilege_type from information_schema.column_privileges
 where table_schema='public' and table_name='products' and grantee in ('anon','authenticated') order by column_name;
select has_column_privilege('authenticated','public.products','purchase_price','select') authenticated_can_read_purchase_price;

-- 7. RLS status and policies
select c.relname, c.relrowsecurity rls_enabled from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r' order by 1;
select tablename, policyname, permissive, roles, cmd, qual, with_check from pg_policies where schemaname='public' order by tablename, policyname;

-- 8. Data sanity (counts only)
select (select count(*) from public.businesses) businesses, (select count(*) from public.profiles) profiles,
       (select count(*) from public.business_members) members, (select count(*) filter (where coalesce(is_active,true)) from public.business_members) active_members;
select role, coalesce(is_active,true) is_active, count(*) from public.business_members group by 1,2 order by 1,2;
select b.id, b.name from public.businesses b where not exists (select 1 from public.business_members m where m.business_id=b.id and m.role='owner'); -- businesses without an owner
select user_id, count(*) memberships from public.business_members group by user_id having count(*) > 1;                                          -- multi-business users

-- 9. Existing subscription / super admin rows (will error with "relation does not exist" before stage 1/3: that is expected)
-- select * from public.super_admins;
-- select business_id, count(*) from public.business_subscriptions group by 1;
-- select * from public.business_access_controls;
