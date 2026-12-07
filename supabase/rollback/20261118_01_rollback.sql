-- Rolls back 20261118_01_online_payments.sql. Drops ONLY the functions and the two indexes it created.
-- No payment, subscription or event rows are deleted.
drop function if exists public.owner_payment_history(uuid, integer);
drop function if exists public.mark_razorpay_payment_failed(uuid, text, text);
drop function if exists public.apply_verified_razorpay_payment(uuid, text, text, bigint, text);
drop function if exists public.owner_create_razorpay_order(uuid, uuid, text, numeric);
drop index if exists public.subscription_payments_gateway_payment_uidx;
drop index if exists public.subscription_payments_gateway_order_uidx;
notify pgrst, 'reload schema';
