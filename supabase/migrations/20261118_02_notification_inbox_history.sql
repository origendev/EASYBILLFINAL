-- =====================================================================
-- EasyBILL  Notification inbox + Super Admin notification history
--
-- WHAT THIS DOES (all additive and idempotent - safe to run more than once):
--   1. Reuses the EXISTING public.notifications table that the owner bell and
--      admin_send_notification() already use. If (and only if) the table does
--      not exist it is created. Nothing is dropped, truncated or rewritten.
--   2. Adds three nullable columns if missing: business_id, batch_id, sent_by.
--   3. Adds a BEFORE INSERT trigger that stamps every new notification with
--      batch_id (one id per "send"), sent_by (the sender) and business_id
--      (resolved from the recipient owner's membership when not supplied).
--      This means the EXISTING admin_send_notification() keeps working
--      unchanged and its rows become groupable into history entries.
--   4. Enables RLS and adds SELECT policies: an owner reads only rows addressed
--      to their own user; a Super Admin reads all rows. Owners get no direct
--      INSERT/UPDATE/DELETE from this migration; marking read goes through the
--      SECURITY DEFINER function mark_notification_read().
--   5. Creates mark_notification_read(uuid) and admin_send_notification(...)
--      ONLY IF they do not already exist (an existing definition is never replaced).
--   6. Adds two read-only Super Admin RPCs for the history screen:
--        admin_notification_history(...)     one entry per send, filter/search/paginate
--        admin_notification_recipients(key)  recipient businesses + read state of one send
--
-- Requires: 20261117_03_super_admin_authorization.sql (is_super_admin()) and the
-- baseline businesses / business_members tables.
-- Rollback: supabase/rollback/20261118_02_rollback.sql  (never deletes notification data)
-- Pre-flight (read-only): supabase/diagnostics/01_notifications_diagnostics.sql
-- =====================================================================
do $$ begin
  if to_regprocedure('public.is_super_admin()') is null then
    raise exception 'Apply 20261117_03_super_admin_authorization.sql first (is_super_admin() is missing).';
  end if;
  if to_regclass('public.businesses') is null or to_regclass('public.business_members') is null then
    raise exception 'public.businesses / public.business_members are missing - apply the baseline schema first.';
  end if;
end $$;

-- ---------------------------------------------------------------------
-- 1. Table: create ONLY when absent (columns match what js/notifications.js already reads)
-- ---------------------------------------------------------------------
create table if not exists public.notifications (
  id                uuid primary key default gen_random_uuid(),
  recipient_user_id uuid not null references auth.users(id) on delete cascade,
  business_id       uuid references public.businesses(id) on delete set null,
  title             text not null,
  message           text not null,
  type              text not null default 'general',
  is_read           boolean not null default false,
  read_at           timestamptz,
  created_at        timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- 2. Additive, nullable columns (existing rows are left exactly as they are)
-- ---------------------------------------------------------------------
alter table public.notifications add column if not exists business_id uuid references public.businesses(id) on delete set null;
alter table public.notifications add column if not exists batch_id    uuid;
alter table public.notifications add column if not exists sent_by     uuid;

create index if not exists notifications_recipient_created_idx on public.notifications (recipient_user_id, created_at desc);
create index if not exists notifications_recipient_unread_idx  on public.notifications (recipient_user_id) where is_read = false;
create index if not exists notifications_created_idx           on public.notifications (created_at desc);
create index if not exists notifications_batch_idx             on public.notifications (batch_id);
create index if not exists notifications_business_idx          on public.notifications (business_id);

-- ---------------------------------------------------------------------
-- 3. Stamp new rows (works whatever function inserts them)
-- ---------------------------------------------------------------------
create or replace function public.notifications_stamp_new_row()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  -- Every row written by one send happens in one transaction with identical content,
  -- so a hash of (transaction, sender, content) is a stable id for that send.
  if new.batch_id is null then
    new.batch_id := md5(txid_current()::text || '|' || coalesce(auth.uid()::text, '') || '|' ||
                        coalesce(new.title, '') || '|' || coalesce(new.message, '') || '|' || coalesce(new.type, ''))::uuid;
  end if;
  if new.sent_by is null then new.sent_by := auth.uid(); end if;
  if new.business_id is null and new.recipient_user_id is not null then
    select m.business_id into new.business_id
      from public.business_members m
     where m.user_id = new.recipient_user_id and m.role = 'owner'
     order by m.created_at limit 1;
  end if;
  return new;
end $$;
revoke all on function public.notifications_stamp_new_row() from public, anon, authenticated;

drop trigger if exists notifications_stamp_new_row on public.notifications;
create trigger notifications_stamp_new_row before insert on public.notifications
  for each row execute function public.notifications_stamp_new_row();

-- ---------------------------------------------------------------------
-- 4. Row Level Security
--    Policies are PERMISSIVE and additive: any policy you already have keeps working.
--    Review the result with supabase/diagnostics/01_notifications_diagnostics.sql (section 3).
-- ---------------------------------------------------------------------
alter table public.notifications enable row level security;
grant select on public.notifications to authenticated;

drop policy if exists notifications_owner_select_own on public.notifications;
create policy notifications_owner_select_own on public.notifications
  for select to authenticated using (recipient_user_id = auth.uid());

drop policy if exists notifications_super_admin_select on public.notifications;
create policy notifications_super_admin_select on public.notifications
  for select to authenticated using (public.is_super_admin());

-- ---------------------------------------------------------------------
-- 5. Functions that may already exist in your database - created ONLY if missing
-- ---------------------------------------------------------------------
do $mig$
begin
  if to_regprocedure('public.mark_notification_read(uuid)') is null then
    execute $f$
      create function public.mark_notification_read(p_notification_id uuid)
      returns boolean language plpgsql security definer set search_path = public as $b$
      begin
        update public.notifications
           set is_read = true, read_at = coalesce(read_at, now())
         where id = p_notification_id and recipient_user_id = auth.uid();
        return found;     -- false when the id does not belong to the caller
      end $b$ $f$;
    revoke all on function public.mark_notification_read(uuid) from public, anon;
    grant execute on function public.mark_notification_read(uuid) to authenticated;
  end if;

  if to_regprocedure('public.admin_send_notification(uuid[],text,text,text)') is null then
    execute $f$
      create function public.admin_send_notification(p_business_ids uuid[], p_title text, p_message text, p_type text default 'general')
      returns integer language plpgsql security definer set search_path = public as $b$
      declare bid uuid; owner_id uuid; sent integer := 0;
      begin
        if not public.is_super_admin() then raise exception 'Super Admin access required' using errcode = '42501'; end if;
        if p_business_ids is null or coalesce(array_length(p_business_ids, 1), 0) = 0 then raise exception 'Select at least one business'; end if;
        if p_title is null or length(trim(p_title)) not between 1 and 150 then raise exception 'Title must be 1-150 characters'; end if;
        if p_message is null or length(trim(p_message)) not between 1 and 5000 then raise exception 'Message must be 1-5000 characters'; end if;
        if p_type not in ('general', 'success', 'warning', 'important') then raise exception 'Unknown notification type'; end if;
        for bid in select distinct x from unnest(p_business_ids) x loop
          select m.user_id into owner_id from public.business_members m
           where m.business_id = bid and m.role = 'owner' order by m.created_at limit 1;
          if owner_id is null then raise exception 'Business % has no owner to notify', bid; end if;
          insert into public.notifications (recipient_user_id, business_id, title, message, type, sent_by)
          values (owner_id, bid, trim(p_title), trim(p_message), p_type, auth.uid());
          sent := sent + 1;
        end loop;
        return sent;
      end $b$ $f$;
    revoke all on function public.admin_send_notification(uuid[], text, text, text) from public, anon;
    grant execute on function public.admin_send_notification(uuid[], text, text, text) to authenticated;
  end if;
end $mig$;

-- ---------------------------------------------------------------------
-- 6. Super Admin history (read-only). One history entry == one send.
--    batch_id groups rows from new sends; rows created before this migration have no
--    batch_id, so they are grouped by (title, message, type, created_at) - rows from one
--    send share the same transaction timestamp. No existing row is modified.
-- ---------------------------------------------------------------------
create or replace function public.admin_notification_history(
  p_search text default null, p_type text default null,
  p_from timestamptz default null, p_to timestamptz default null,
  p_limit integer default 20, p_offset integer default 0)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare q text := lower(trim(coalesce(p_search, ''))); lim integer := least(greatest(coalesce(p_limit, 20), 1), 100); off integer := greatest(coalesce(p_offset, 0), 0); result jsonb;
begin
  if not public.is_super_admin() then raise exception 'Super Admin access required' using errcode = '42501'; end if;
  with rows as (
    select n.id, n.title, n.message, n.type, n.is_read, n.created_at, n.sent_by,
           coalesce(n.batch_id::text, md5(n.title || '|' || n.message || '|' || n.type || '|' || n.created_at::text)) as bkey,
           coalesce(n.business_id, (select m.business_id from public.business_members m
                                     where m.user_id = n.recipient_user_id and m.role = 'owner' order by m.created_at limit 1)) as bid
      from public.notifications n
  ), joined as (
    select r.*, b.name as bname from rows r left join public.businesses b on b.id = r.bid
  ), grouped as (
    select j.bkey,
           max(j.title) as title, max(j.message) as message, max(j.type) as type,
           min(j.created_at) as sent_at,
           (array_agg(j.sent_by) filter (where j.sent_by is not null))[1] as sent_by,
           count(*) as recipient_count,
           count(*) filter (where j.is_read) as read_count,
           array_agg(coalesce(j.bname, 'Unknown business') order by j.bname nulls last) as names
      from joined j
     group by j.bkey
    having (p_type is null or p_type = '' or max(j.type) = p_type)
       and (p_from is null or min(j.created_at) >= p_from)
       and (p_to   is null or min(j.created_at) <= p_to)
       and (q = '' or position(q in lower(max(j.title))) > 0 or bool_or(position(q in lower(coalesce(j.bname, ''))) > 0))
  ), paged as (
    select g.* from grouped g order by g.sent_at desc, g.bkey limit lim offset off
  )
  select jsonb_build_object(
    'total', (select count(*) from grouped),
    'items', coalesce(jsonb_agg(jsonb_build_object(
      'key', p.bkey, 'title', p.title, 'message', p.message, 'type', p.type, 'sent_at', p.sent_at,
      'sent_by_email', (select u.email from auth.users u where u.id = p.sent_by),
      'recipient_count', p.recipient_count, 'read_count', p.read_count,
      'recipient_preview', to_jsonb(p.names[1:3])
    ) order by p.sent_at desc, p.bkey), '[]'::jsonb))
    into result from paged p;
  return result;
end $$;

create or replace function public.admin_notification_recipients(p_key text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_super_admin() then raise exception 'Super Admin access required' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
            'notification_id', x.id, 'business_id', x.bid, 'business_name', coalesce(x.bname, 'Unknown business'),
            'is_read', x.is_read, 'read_at', x.read_at) order by x.bname nulls last, x.id)
     from (select n.id, n.is_read, n.read_at, b.name as bname,
                  coalesce(n.business_id, (select m.business_id from public.business_members m
                                            where m.user_id = n.recipient_user_id and m.role = 'owner' order by m.created_at limit 1)) as bid
             from public.notifications n
             left join public.businesses b on b.id = coalesce(n.business_id, (select m.business_id from public.business_members m
                                            where m.user_id = n.recipient_user_id and m.role = 'owner' order by m.created_at limit 1))
            where n.batch_id::text = p_key
               or (n.batch_id is null and md5(n.title || '|' || n.message || '|' || n.type || '|' || n.created_at::text) = p_key)
            limit 5000) x), '[]'::jsonb);
end $$;

revoke all on function public.admin_notification_history(text, text, timestamptz, timestamptz, integer, integer) from public, anon;
revoke all on function public.admin_notification_recipients(text) from public, anon;
grant execute on function public.admin_notification_history(text, text, timestamptz, timestamptz, integer, integer) to authenticated;
grant execute on function public.admin_notification_recipients(text) to authenticated;

notify pgrst, 'reload schema';

-- ---------------- verification (read-only) ----------------
-- select count(*) from public.notifications;                                        -- unchanged by this migration
-- select has_function_privilege('anon','public.admin_notification_history(text,text,timestamptz,timestamptz,integer,integer)','execute'); -- expect false
-- select polname from pg_policy where polrelid = 'public.notifications'::regclass;  -- review ALL policies on the table
