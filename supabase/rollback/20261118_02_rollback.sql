-- Rollback for 20261118_02_notification_inbox_history.sql
-- Removes ONLY the objects that migration added for the history feature.
-- It never drops public.notifications, its columns, or any notification row.
drop function if exists public.admin_notification_history(text, text, timestamptz, timestamptz, integer, integer);
drop function if exists public.admin_notification_recipients(text);
drop trigger  if exists notifications_stamp_new_row on public.notifications;
drop function if exists public.notifications_stamp_new_row();
drop policy   if exists notifications_owner_select_own  on public.notifications;
drop policy   if exists notifications_super_admin_select on public.notifications;
drop index if exists public.notifications_recipient_created_idx, public.notifications_recipient_unread_idx,
  public.notifications_created_idx, public.notifications_batch_idx, public.notifications_business_idx;
-- Deliberately NOT dropped: columns business_id / batch_id / sent_by, mark_notification_read(), admin_send_notification().
-- (If the migration created the last two because they were missing, drop them manually only if you are sure.)
-- CAUTION: if you had no other SELECT policy, owners lose read access to their notifications after this rollback.
notify pgrst, 'reload schema';
