# Notification inbox & Super Admin history

* **Owner**: sidebar → *Notifications* (between Subscription and AI Assistant). Inbox with unread badge, All/Unread tabs, type filter, details dialog, mark-as-read (stored in the database), Mark all, Refresh, Load more. The header bell keeps working and now has a "View all" link.
* **Super Admin**: *Notifications* page → *Notification History* below the unchanged send form. Search (title / business), type and date filters, Load more, View details (message + per-business read state), Refresh.

## Apply (Supabase SQL Editor)
1. Run `supabase/diagnostics/01_notifications_diagnostics.sql` and keep the output (esp. section 3, policies).
2. Back up, then run `supabase/migrations/20261118_02_notification_inbox_history.sql` (idempotent; never deletes or rewrites rows).
3. Re-run the diagnostics: row counts must be unchanged.
4. Hard-refresh the app and Super Admin page. Rollback: `supabase/rollback/20261118_02_rollback.sql`.

## What the migration does
Reuses `public.notifications`. Adds nullable `business_id`, `batch_id`, `sent_by`; a BEFORE INSERT trigger stamps them so the **existing** `admin_send_notification()` needs no change; SELECT-only RLS (owner: own rows, Super Admin: all); `mark_notification_read()` / `admin_send_notification()` are created only if missing; two read-only Super Admin RPCs `admin_notification_history` and `admin_notification_recipients`.

## Notes
* Legacy rows (before the migration) have no `batch_id`; they are grouped by title+message+type+timestamp, and the business is derived from the recipient's owner membership (an owner of several businesses may map to the first one). Sender is shown only for new sends.
* A blocked/expired owner can still open Notifications (so admin messages remain readable).
