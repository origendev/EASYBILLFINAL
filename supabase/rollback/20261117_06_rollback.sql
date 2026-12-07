do $$
declare r record;
begin
  for r in select distinct event_object_table t from information_schema.triggers where trigger_schema='public' and trigger_name='easybill_write_guard' loop
    execute format('drop trigger if exists easybill_write_guard on public.%I', r.t);
  end loop;
  for r in select tablename t from pg_policies where schemaname='public' and policyname='easybill_read_guard' loop
    execute format('drop policy if exists easybill_read_guard on public.%I', r.t);
  end loop;
end $$;
drop function if exists public.guard_business_write();
drop function if exists public.business_read_allowed(uuid);
drop function if exists public.business_access_mode(uuid);
notify pgrst, 'reload schema';
