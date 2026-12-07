# Archived — do not run

`20261116_subscription_management.SUPERSEDED_DO_NOT_RUN.sql` was the first, monolithic subscription migration.
It is kept only for reference. **Do not apply it.** The audit found that it:

* replaces `is_business_member()` / `has_business_role()` so every business **without a subscription row is locked out**;
* replaces `get_business_product_costs()`, `close_cashier_shift()` and several unrelated RLS policies;
* mixes schema, RPCs, Super Admin, payments and enforcement in one script.

Use the staged files in `supabase/migrations/20261117_0*_*.sql` instead (see `docs/SUBSCRIPTION_SYSTEM.md`).
