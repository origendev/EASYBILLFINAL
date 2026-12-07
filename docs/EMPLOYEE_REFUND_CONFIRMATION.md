# Employee refund confirmation - deploy and verify

## Why employees saw "Manager permission required"
That exact text is returned by the ORIGINAL `approve_invoice_return` function to anyone who is not an owner/manager. If an employee still sees it, the database the app is connected to has **not** received `supabase/migrations/20261118_03_employee_return_confirmation.sql`. Changing JavaScript cannot fix it - the permission lives in the database function. (Once the migration is applied, a non-member sees "Active business membership required" instead, so the two cases can be told apart.)

## Apply (Supabase Dashboard -> SQL Editor, project the app uses)
1. Confirm `20261016_stage1_10_additive.sql` is already applied (the migration stops with a clear message if not).
2. Paste and run `supabase/migrations/20261118_03_employee_return_confirmation.sql`. Safe to re-run. It replaces one function and reloads the API schema cache; no table, policy or data changes.
3. Deploy the updated app files (`js/operations.js`, `css/styles.css`; Android: `npx cap sync android`, rebuild; Electron: reinstall/restart).

## Verify
1. SQL Editor -> run `supabase/diagnostics/02_employee_return_confirmation_check.sql` (read-only). Expect: query 1 `applied = true`; query 2 one row; query 3 `true | false`; query 4 all `false`; query 5 `true`; query 6 shows your employee as `cashier`, `is_active = true`.
2. In the app, sign in as an employee, record a return (Operations -> Returns), press **Confirm refund**. Expect: button shows "Confirming...", then status `refunded` and "Refund confirmed." under it; stock of a *resalable* product goes up by the returned quantity.
3. Sign in as the owner: the return shows `refunded` (after the app's next refresh/sync); Reports/Dashboard include the refund.
4. Press nothing else: a refunded return shows no button, and a repeat call changes nothing.

## Roll back
Run `supabase/rollback/20261118_03_rollback.sql` (restores the owner/manager-only function). Already-confirmed returns stay confirmed.
