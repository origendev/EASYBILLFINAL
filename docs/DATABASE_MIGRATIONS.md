# EasyBILL database migration and backup guide

## What this package contains

- `supabase/setup.sql`: baseline schema/functions for a new EasyBILL Supabase project.
- `supabase/migrations/20261016_stage1_10_additive.sql`: additive upgrade for an existing project. It creates new operational tables, adds columns/indexes/functions/policies, and tightens product cost-price reads. It does not reset existing data.
- `supabase/migrations/20261019_supplier_company_name.sql`: adds the supplier company-name field for existing projects that already applied the previous additive migration.
- `supabase/migrations/20261019_multi_item_purchase.sql`: adds the atomic RPC used to receive multiple products in one supplier purchase.
- `supabase/migrations/20261019_fix_invoice_return_item_row.sql`: fixes invoice-item row assignment in the return-request RPC for existing projects.
- `supabase/migrations/20261021_cashier_shift_payment_totals.sql`: adds shift-close totals for cash, GPay/UPI and card, and updates the shift-close RPC.
- `supabase/migrations/20261022_auto_shift_payment_totals.sql`: automatically totals completed invoice payments at shift close; apply after the payment-totals migration.
- `supabase/migrations/20261101_pos_bill_numbering.sql`: adds a concurrency-safe, per-business-day POS bill counter (`pos_bill_counters`, `next_pos_bill_number`, `reset_pos_bill_number`, owner-only in this first version) and `business_settings.timezone` (default `Asia/Kolkata`). Additive only; it never touches invoices or other existing data. Until it is applied the POS still works and numbers bills from a counter on each device.
- `supabase/migrations/20261102_pos_bill_reset_all_roles.sql`: replaces `reset_pos_bill_number` so Owner, Manager and Cashier can reset today's counter (still requires sign-in and membership of that business; same grants, RLS unchanged). Apply after `20261101_pos_bill_numbering.sql`; it touches no invoices, payments or sales.
- `supabase/migrations/20261117_01 … 06_*.sql`: staged subscription / Super Admin migrations (replace the withdrawn 20261116 monolith, now in `supabase/archive/` — do not run it). Apply in order after `20261016_stage1_10_additive.sql`; each has a rollback in `supabase/rollback/`. Read-only checks: `supabase/diagnostics/00_readonly_diagnostics.sql`. See [SUBSCRIPTION_SYSTEM.md](SUBSCRIPTION_SYSTEM.md).

## Before applying to any existing database

1. Export a verified database backup using Supabase's supported backup/export method and confirm it can be restored to a separate test project.
2. Compare the live schema, functions, policies, and grants with the applicable SQL files. Do not run `setup.sql` blindly on an existing production database.
3. Apply the additive migration(s) in order to a disposable test project that already has the baseline schema and current EasyBILL helper functions.
4. Inspect every SQL error and verify tables, indexes, policies, RPC grants, and owner/cashier behavior before considering production.
5. Back up production again immediately before the approved maintenance window. Apply only after a restore path is confirmed.

The migrations are not automatically executed by the app and must be applied to the relevant Supabase project. The destructive `public.clear_business_data(uuid)` function in the baseline setup must not be called for upgrades.

## Migration contents

Adds suppliers/purchases/purchase items, return requests/items, cashier shifts/cash movements, invoice payment allocations, audit logs, loyalty settings/ledger, offline sync receipts, `invoices.client_transaction_id`, `invoices.shift_id`, and `business_members.is_active`. Adds atomic RPCs for purchase receiving, return request validation, split-payment checkout, shift close, and bulk product import. Cost price is returned only by an owner/manager-authorized RPC.

The 20261019 supplier migration adds `suppliers.company_name`; existing supplier records receive an empty value and remain available. The multi-item purchase migration adds `receive_purchase_items`, which validates and receives all lines in one transaction, including stock changes and movement records. The invoice-return correction replaces `request_invoice_return` with explicit scalar column assignments; apply it to existing projects before recording returns. The 20261021 shift migrations add stored tender totals, then update the close-shift RPC to calculate cash, GPay/UPI and card totals from completed sales automatically. Apply both in order. Existing shift records are not rewritten.

## Recovery

If a migration fails, do not manually drop tables or rerun partial statements without checking the database state. Capture the exact error, compare which statements committed (Supabase SQL editor behavior may wrap/execute scripts differently), restore the verified backup to a separate project if necessary, and resolve forward with an additive corrective migration. Do not run data-clearing functions to “fix” schema errors.


## Staff invitation function

`supabase/functions/invite-staff/index.ts` is a separate Supabase Edge Function, not a frontend secret. Deploy it with the Supabase CLI after applying the migration, then set its secrets in Supabase Function Secrets: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, and comma-separated `ALLOWED_ORIGINS`. Restrict allowed origins to the actual desktop/web origins. Never copy the service-role key into `.env.example`, `js/supabase-config.js`, Electron renderer code, or the ZIP. Test owner/manager/cashier invitations in a disposable project first.

## 20261118_03 - Employee return confirmation

`supabase/migrations/20261118_03_employee_return_confirmation.sql` (rollback: `supabase/rollback/20261118_03_rollback.sql`).
Apply after `20261016_stage1_10_additive.sql`. It only `create or replace`s `public.approve_invoice_return(uuid,uuid,boolean)`; no table, column, policy, grant on a table or row is changed, and it is safe to re-run.

- Owner/manager: unchanged (approve, or confirm refund).
- Employee (`cashier`): may call it only with `p_refund_confirmed = true`, for a business where they are an active member, on that business's returns. Everything else raises an error.
- Repeat calls are no-ops (no second stock movement, loyalty reversal, refund timestamp or audit row).
- The audit row now records the caller's real role (`owner`/`manager`/`cashier`), previous status and approval timestamp.

Run `npm test` against a scratch PostgreSQL (`PGHOST`/`PGUSER` set) to execute `tests/return-confirmation.db.test.cjs`, which loads `setup.sql` and every migration and tests RLS/RPC behaviour as different users. Without PostgreSQL those tests are skipped.
