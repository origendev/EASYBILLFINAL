# EasyBILL audit report (Nov 2026)

## What was NOT done / not verified (read first)
* **No SQL was executed** (no Postgres in my environment, and you asked me not to touch Supabase). The migrations are statically linted by tests only. Apply them to a disposable copy first.
* No browser, Electron or Android run. `npx cap sync` and Gradle were not run; I copied the shared files to `www/` and `android/app/src/main/assets/public/` directly and tests confirm they are byte-identical.
* I did not click through Dashboard/POS/Invoices/Returns/Reports/Settings; I changed none of that code. Real login with owner/manager/cashier, live RLS and Razorpay/e-mail flows are untested.

## Problems found and root causes
1. **Login error** `owner_subscription_status … schema cache`: the live DB lacks the subscription objects (migration never applied), and `Cloud.refreshSubscriptionStatus()` threw on any RPC error, which aborted `activateBusiness()`. *Fixed in app (error no longer blocks login) and by stages 1–2.*
2. **Shipped migration would have locked out every existing business** (critical): `20261116` redefined `is_business_member`/`has_business_role` to require a subscription row, also replaced `get_business_product_costs`, `close_cashier_shift` and unrelated policies. *Withdrawn to `supabase/archive/`; replaced by additive stages.*
3. **Frontend treated "unsubscribed" as blocked** (owners forced to Subscription page, staff signed out) and had no enforcement flag. *Now driven by server `access_mode`; enforcement default OFF.*
4. **Super Admin existed only as a separate page**, no header entry, direct table writes from the browser, notifications/reports depending on tables not in the schema. *Header entry (server-verified), RPC-only audited writes, new Users/Access/Enforcement sections.*
5. **`products.select('*')` after `save_product`** (cloud.js) would fail once column-level grants hide `purchase_price`. *Explicit column list; owner/manager keep the cost they just entered.*
6. Misleading "Run setup.sql" error text for any missing function. *Now points to migrations; raw error logged to console.*
7. Online-payment button shown though its backend isn't delivered. *Hidden (`Subscription.paymentsEnabled=false`).*
8. Old test asserted the unsafe monolith. *Replaced.*
9. Observed, unchanged: `www/js/mobile-ui.js` is unreferenced; baseline `setup.sql` helpers lack `is_active` (the stage-1 additive migration adds it — confirm with diagnostics block 3).

## Files changed
`js/cloud.js, js/app.js, js/subscription.js, js/super-admin.js, index.html, super-admin.html, css/subscription.css, package.json, tests/migration.test.cjs, docs/DATABASE_MIGRATIONS.md, docs/SUBSCRIPTION_SYSTEM.md` — identical copies in `www/` and Android assets.
## Files created
`supabase/migrations/20261117_01…06_*.sql, supabase/rollback/20261117_0{1..6}_rollback.sql, supabase/diagnostics/00_readonly_diagnostics.sql, supabase/archive/(README.md + moved monolith), scripts/sync-www.cjs, tests/subscription-access.test.cjs, docs/AUDIT_REPORT.md`.

## Tests
`npm test`: 114 passed, 0 failed (98 existing + 16 new: migration safety/ordering, grants, admin-function guards, audit immutability, login with no subscription / missing RPC, role→RPC mapping, access modes, inactive membership, Super Admin visibility for owner/manager/cashier, RPC-only admin writes, product-cost queries, root/www/Android parity). `npm run check`: passes.
**Not covered by automation:** real owner/manager/cashier login, Super Admin RPC denial against a live DB, and cashier cost-price retrieval via the network — use the checklist below.

## Run and verify
1. VS Code: open the folder, `npm install`, `npm start` (Electron) or serve root over HTTP on a Supabase-allowed origin (e.g. :5500) for web.
2. Supabase (test copy first): run diagnostics → stages 01, 02 → log in as owner, manager, cashier: all must work with no subscription rows.
3. Stages 03–05; bootstrap first admin (docs/SUBSCRIPTION_SYSTEM.md); confirm the header button shows for the admin only; owner/manager/cashier must not see it and `rpc admin_dashboard` must fail for them.
4. As admin: create plan, assign a trial/paid/complimentary subscription, set read-only on a test business, check owner banner/refusal, restore. Check Audit history.
5. Cashier check in DevTools → Network: no `purchase_price` in any response; `rpc get_business_product_costs` as cashier returns zero rows.
6. Android: `npm run sync:android`, then `npx cap run android`.
