# Phase 1 – Business Owner online subscription payments (Razorpay, TEST MODE first)

## Flow
Owner opens Subscription → plan cards (loaded from `subscription_plans`, enabled only) → **Pay Now** →
Edge Function `subscription-payments` `create-order` (owner check, price read from DB, Razorpay order, PENDING row via `owner_create_razorpay_order`) →
Razorpay Checkout → `verify` (HMAC signature, Razorpay order+payment fetched with the secret, amount/currency/plan/business/order id compared, authorized→captured server-side) →
`apply_verified_razorpay_payment` (service_role only, row-locked, idempotent) creates the `business_subscriptions` row (extends from old expiry while active/in 3-day grace, else starts now) → UI refreshes status + shows confirmation.
`cancel` (modal closed / payment.failed) only marks the payment row `failed`; `recheck` ("Check status" in Payment history) asks Razorpay directly about a pending/failed order. Neither can touch a subscription unless Razorpay reports a captured payment.

## 1. Apply the SQL (manual, SQL Editor)
`supabase/migrations/20261118_01_online_payments.sql` (rollback: `supabase/rollback/20261118_01_rollback.sql`). Needs stages 1–5 applied.
Until it is applied the Pay Now buttons stay disabled automatically (the page checks that the `owner_payment_history` RPC exists).

## 2. Secrets (Supabase Dashboard → Edge Functions → Secrets, or CLI)
| Secret | Value |
|---|---|
| `RAZORPAY_KEY_ID` | `rzp_test_…` (Razorpay Dashboard → Test Mode → Settings → API Keys) |
| `RAZORPAY_KEY_SECRET` | the matching test secret |
| `ALLOWED_ORIGINS` | optional, comma separated extra origins (built in: 127.0.0.1/localhost :5500 and :5501). Add your hosted website and the Android WebView origin (Capacitor default `https://localhost`) if you use them |
`SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` are injected by Supabase – do not set them yourself.
```
supabase secrets set RAZORPAY_KEY_ID=rzp_test_xxx RAZORPAY_KEY_SECRET=xxx
supabase functions deploy subscription-payments
```
(Deploy only when you decide to.) Test Razorpay dashboard: keep payment capture on **automatic** (the function also captures `authorized` payments for the exact amount).

## 3. Enable Pay Now (deliberate, manual switch)
Pay Now ships **disabled**. Two conditions must both be true before a button becomes clickable:
1. `Subscription.paymentsEnabled` in `js/subscription.js` is `true` (it ships as `false`; flip it ONLY after steps 1–2 are done and the Edge Function is deployed), and
2. the migration is applied (checked automatically at runtime).
`pay()` also refuses to run unless both hold. After flipping the flag run `npm run sync:www`, copy `www/` to `android/app/src/main/assets/public/` (or `npm run sync:android`), and bump the `?v=` on `js/subscription.js` in `index.html`.
No secret is ever placed in browser code; Razorpay keys live only in Supabase Edge Function secrets.

## 4. Test in test mode
Create an enabled plan with price ≥ ₹1 in Super Admin → sign in as owner → Subscription → Pay Now.
Cards: `4111 1111 1111 1111`, any future expiry/CVV, OTP `1234`/“Success”; UPI `success@razorpay`; UPI `failure@razorpay` for failure. Close the window to test cancel.
Check: Subscription page shows new expiry; Payment history row = Paid; Razorpay test dashboard shows the payment; sign in as cashier → no Pay Now and the function returns 403.

## Owner Subscription page
Shows: subscription status, plan cards (name, price, description, duration, features, current-plan badge, Pay Now) and Payment history. The old "Subscription notifications" section and the "online payment not available" sentence were removed from this page only. The owner dashboard notification bell (`js/notifications.js`, `notifications` table) and Super Admin Notifications are separate and unchanged.

## Known limits
No Razorpay webhook yet (a payment made while the browser closes stays pending until the owner clicks Check status). Notifications are Phase 2. Enforcement flag is unchanged (still per business, off by default).
