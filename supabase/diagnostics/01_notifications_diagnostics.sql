-- READ-ONLY. Run in the Supabase SQL Editor BEFORE and AFTER 20261118_02_notification_inbox_history.sql.
-- 1. Columns of the existing notifications table
select column_name, data_type, is_nullable, column_default from information_schema.columns
 where table_schema='public' and table_name='notifications' order by ordinal_position;
-- 2. Existing notification functions
select p.proname, pg_get_function_identity_arguments(p.oid) args, p.prosecdef security_definer
  from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname='public' and (p.proname like '%notification%') order by 1;
-- 3. ALL RLS policies on notifications (permissive policies are OR-ed: make sure none lets one owner read another's rows)
select polname, polcmd, pg_get_expr(polqual, polrelid) using_expr, pg_get_expr(polwithcheck, polrelid) check_expr
  from pg_policy where polrelid='public.notifications'::regclass;
select relrowsecurity rls_enabled from pg_class where oid='public.notifications'::regclass;
-- 4. Row counts (must be identical before/after the migration)
select count(*) total, count(*) filter (where is_read) read, count(*) filter (where not is_read) unread from public.notifications;
-- 5. After migration: rows still missing a business (legacy rows whose owner could not be resolved)
select count(*) from public.notifications n where not exists (select 1 from public.business_members m where m.user_id=n.recipient_user_id and m.role='owner') and n.business_id is null;
