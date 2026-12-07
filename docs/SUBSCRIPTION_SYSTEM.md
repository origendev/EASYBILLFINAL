# EasyBILL subscriptions & Super Admin (staged, enforcement OFF by default)

## Apply order (manual, in the Supabase SQL Editor — nothing runs automatically)
0. Back up. Run `supabase/diagnostics/00_readonly_diagnostics.sql` (SELECT-only) and check blocks 3, 4 and 6 (helpers check `is_active`; `anon` cannot execute privileged functions; `authenticated` cannot read `products.purchase_price`).
1. **Login fix:** `20261117_01_subscription_schema.sql` then `20261117_02_subscription_rpc.sql`. After these, existing users log in exactly as before (no subscription rows, enforcement off => `access_mode = normal`).
2. `20261117_03_super_admin_authorization.sql`
3. `20261117_04_super_admin_dashboard_support.sql`
4. `20261117_05_subscription_administration.sql`
5. *Optional, later:* `20261117_06_optional_access_guard.sql` (database-side read-only/blocked guard).

Each file has dependency checks, verification queries (commented, read-only) and a matching `supabase/rollback/20261117_NN_rollback.sql`. Roll back in reverse order. **Never run** anything in `supabase/archive/` (the old monolith that locked out businesses without a subscription).

## First Super Admin (secure bootstrap)
1. Create the account normally (sign up in the app, or Supabase Dashboard → Authentication → Users → Add user). Do not put a password in SQL.
2. In the SQL Editor (runs as the project owner, so RLS does not apply) run once:
```sql
insert into public.super_admins (user_id, note)
select id, 'bootstrap' from auth.users where email = 'YOUR-ADMIN-EMAIL';
select * from public.super_admins;   -- verify one row
```
3. Sign in to EasyBILL with that account: a **Super Admin** button appears top-right of the header (opens `super-admin.html`, same session). Nobody can promote themselves: `authenticated` has only SELECT on its own row, no write policy exists, and the grant RPC itself requires an existing Super Admin.
Later admins: Users → *Make Super Admin* (existing user) or Super Admins → *Invite* (needs the `manage-super-admins` Edge Function).

## How access is decided (all in the database)
`current_subscription(p_business_id)` (any active member) and `owner_subscription_status(p_business_id)` (active owner) return: `subscription_id, plan_id, starts_at, expires_at, access_mode, complimentary, reason, days_remaining, status` (+ `enforced`, `is_trial`).

| Situation | status | access_mode |
|---|---|---|
| Enforcement off (default), any subscription state | computed | `normal` |
| Enforcement on: active / grace (3 days) | active / grace | `normal` |
| Enforcement on: expired | expired | `read_only` |
| Enforcement on: no subscription | unsubscribed | `blocked` |
| Super Admin set read-only | computed | `read_only` (always) |
| Super Admin suspended | suspended | `blocked` (always) |

Frontend rule: `blocked` => owner is sent to the Subscription page, staff are signed out; `read_only` => writes refused with a banner; otherwise normal. A missing/unreachable subscription backend never blocks login.

## Decisions that need your confirmation
1. Grace period 3 days; subscription choice = active row covering now with latest expiry, else latest started, future-only = unsubscribed.
2. When enforcement is ON: expired => read-only, no subscription => blocked. Change in one place: `_subscription_snapshot` (stage 2).
3. Enforcement is per business (no global switch); new businesses are not enforced until a Super Admin enables it. No trials are auto-assigned; `create_business()` is untouched. One free trial per business (unique index).
4. Online payments: see docs/ONLINE_PAYMENTS_PHASE1.md. Reminder e-mails and in-app notifications are **not** delivered/verified in this release (pay button hidden; Edge Functions `subscription-payments` and `subscription-reminders` need extra DB objects + secrets).
5. Stage 6 covers direct writes and writes inside RPCs (triggers) and blocked reads of operational tables, but not SECURITY DEFINER read RPCs (e.g. `get_business_product_costs`) or Storage objects.

## Electron / Web / Android
Root files are the source. `npm run sync:www` copies them to `www/`; `npm run sync:android` also runs `npx cap sync android`. Electron serves root `index.html` and `super-admin.html`. `www/js/mobile-ui.js` exists only in `www/` and is not referenced by any page.
