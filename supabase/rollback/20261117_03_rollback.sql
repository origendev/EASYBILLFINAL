drop function if exists public.admin_list_super_admins();
drop policy if exists plans_select_super_admin on public.subscription_plans;
drop function if exists public.is_super_admin();   -- WARNING: stages 4/5 functions call it; roll those back first
drop table if exists public.super_admins;
notify pgrst, 'reload schema';
