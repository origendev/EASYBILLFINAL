-- Rollback for STAGE 1. These tables are NEW; dropping them removes only subscription data.
-- Run stages' rollbacks in reverse order (5,4,3,2,1) first. Review before running.
drop table if exists public.business_access_history;
drop table if exists public.business_access_controls;
drop table if exists public.business_subscriptions;
drop table if exists public.subscription_plans;
notify pgrst, 'reload schema';
