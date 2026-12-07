drop function if exists public.admin_activity(integer);
drop function if exists public.admin_payments(integer);
drop function if exists public.admin_users(text);
drop function if exists public.admin_business_detail(uuid);
drop function if exists public.admin_businesses(text);
drop function if exists public.admin_dashboard();
drop function if exists public._admin_audit(text, uuid, text, jsonb);
-- WARNING: dropping these tables deletes the audit/payment/event history. Export first.
drop table if exists public.subscription_events;
drop table if exists public.subscription_payments;
drop trigger if exists super_admin_activity_immutable on public.super_admin_activity;
drop table if exists public.super_admin_activity;
drop function if exists public.prevent_audit_change();
notify pgrst, 'reload schema';
