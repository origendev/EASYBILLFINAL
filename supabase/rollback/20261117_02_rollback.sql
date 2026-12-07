drop function if exists public.owner_subscription_status(uuid);
drop function if exists public.current_subscription(uuid);
drop function if exists public._subscription_snapshot(uuid);
notify pgrst, 'reload schema';
