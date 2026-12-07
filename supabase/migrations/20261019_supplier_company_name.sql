-- Add supplier company names without changing existing supplier records.
alter table public.suppliers
  add column if not exists company_name text not null default '';

notify pgrst, 'reload schema';
