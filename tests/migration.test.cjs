const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const sql = fs.readFileSync(require('node:path').join(__dirname, '../supabase/migrations/20261016_stage1_10_additive.sql'), 'utf8').toLowerCase();
const supplierCompanySql = fs.readFileSync(require('node:path').join(__dirname, '../supabase/migrations/20261019_supplier_company_name.sql'), 'utf8').toLowerCase();
const multiItemPurchaseSql = fs.readFileSync(require('node:path').join(__dirname, '../supabase/migrations/20261019_multi_item_purchase.sql'), 'utf8').toLowerCase();
const returnItemFixSql = fs.readFileSync(require('node:path').join(__dirname, '../supabase/migrations/20261019_fix_invoice_return_item_row.sql'), 'utf8').toLowerCase();
const shiftPaymentSql = fs.readFileSync(require('node:path').join(__dirname, '../supabase/migrations/20261021_cashier_shift_payment_totals.sql'), 'utf8').toLowerCase();
const automaticShiftTotalsSql = fs.readFileSync(require('node:path').join(__dirname, '../supabase/migrations/20261022_auto_shift_payment_totals.sql'), 'utf8').toLowerCase();
const auditAndImportSql = fs.readFileSync(require('node:path').join(__dirname, '../supabase/migrations/20261023_audit_and_import_fixes.sql'), 'utf8').toLowerCase();

test('upgrade migration is additive and does not drop/reset tables', () => {
  assert.doesNotMatch(sql, /\bdrop\s+table\b/);
  assert.doesNotMatch(sql, /\btruncate\s+(?:table\s+)?/);
  assert.match(sql, /alter table public\.invoices add column if not exists client_transaction_id/);
  assert.match(sql, /create table if not exists public\.suppliers/);
  assert.match(sql, /create table if not exists public\.audit_logs/);
});

test('migration protects sensitive writes with server-side RPCs and role checks', () => {
  assert.match(sql, /create or replace function public\.save_invoice_with_payments/);
  assert.match(sql, /create or replace function public\.receive_purchase/);
  assert.match(sql, /create or replace function public\.request_invoice_return/);
  assert.match(sql, /select ii\.product_id,ii\.product_name,ii\.quantity,ii\.total into item_product_id,item_product_name,item_quantity,item_total/);
  assert.doesNotMatch(sql, /item_row/);
  assert.match(sql, /create or replace function public\.approve_invoice_return/);
  assert.match(sql, /create or replace function public\.bulk_import_products/);
  assert.match(sql, /get_business_product_costs/);
  assert.match(sql, /has_business_role\(p_business_id,array\['owner','manager'\]\)/);
});

test('supplier company-name migration is additive and refreshes the Supabase schema cache', () => {
  assert.match(supplierCompanySql, /alter table public\.suppliers\s+add column if not exists company_name text not null default ''/);
  assert.match(supplierCompanySql, /notify pgrst, 'reload schema'/);
  assert.doesNotMatch(supplierCompanySql, /\bdrop\s+table\b|\btruncate\b/);
});

test('multi-item purchase migration validates roles and receives all lines atomically', () => {
  assert.match(multiItemPurchaseSql, /create or replace function public\.receive_purchase_items/);
  assert.match(multiItemPurchaseSql, /jsonb_array_elements\(p_items\)/);
  assert.match(multiItemPurchaseSql, /for update/);
  assert.match(multiItemPurchaseSql, /has_business_role\(p_business_id,array\['owner','manager'\]\)/);
  assert.match(multiItemPurchaseSql, /public\.purchase_items/);
  assert.match(multiItemPurchaseSql, /public\.stock_movements/);
  assert.doesNotMatch(multiItemPurchaseSql, /\bdrop\s+table\b|\btruncate\b/);
});

test('return-item correction replaces the RPC with scalar column assignments', () => {
  assert.match(returnItemFixSql, /create or replace function public\.request_invoice_return/);
  assert.match(returnItemFixSql, /select ii\.product_id,ii\.product_name,ii\.quantity,ii\.total into item_product_id,item_product_name,item_quantity,item_total/);
  assert.doesNotMatch(returnItemFixSql, /item_row/);
});

test('cashier shift payment totals migration stores reported tenders and replaces the close RPC', () => {
  assert.match(shiftPaymentSql, /add column if not exists cash_received numeric/);
  assert.match(shiftPaymentSql, /add column if not exists gpay_received numeric/);
  assert.match(shiftPaymentSql, /add column if not exists card_received numeric/);
  assert.match(shiftPaymentSql, /drop function if exists public\.close_cashier_shift\(uuid,uuid,numeric,text\)/);
  assert.match(shiftPaymentSql, /p_cash_received numeric/);
  assert.match(shiftPaymentSql, /p_gpay_received numeric/);
  assert.match(shiftPaymentSql, /p_card_received numeric/);
  assert.match(shiftPaymentSql, /grant execute on function public\.close_cashier_shift\(uuid,uuid,numeric,text,numeric,numeric,numeric\) to authenticated/);
  assert.doesNotMatch(shiftPaymentSql, /\bdrop\s+table\b|\btruncate\b/);
});

test('automatic shift totals migration calculates payment methods from completed invoices', () => {
  assert.match(automaticShiftTotalsSql, /drop function if exists public\.close_cashier_shift\(uuid,uuid,numeric,text,numeric,numeric,numeric\)/);
  assert.match(automaticShiftTotalsSql, /sum\(ip\.amount\) filter\(where lower\(ip\.method\)='cash'\)/);
  assert.match(automaticShiftTotalsSql, /sum\(ip\.amount\) filter\(where lower\(ip\.method\) in \('upi','gpay','google_pay'\)\)/);
  assert.match(automaticShiftTotalsSql, /sum\(ip\.amount\) filter\(where lower\(ip\.method\)='card'\)/);
  assert.match(automaticShiftTotalsSql, /i\.status in \('paid','complete'\)/);
  assert.match(automaticShiftTotalsSql, /not exists\(/);
  assert.match(automaticShiftTotalsSql, /revoke all on function public\.close_cashier_shift\(uuid,uuid,numeric,text\) from public,anon/);
  assert.doesNotMatch(automaticShiftTotalsSql, /\bdrop\s+table\b|\btruncate\b/);
});

test('audit fixes restrict audit reads and derive RPC actor roles from business membership', () => {
  assert.match(auditAndImportSql, /drop policy if exists audit_logs_read_member on public\.audit_logs/);
  assert.match(auditAndImportSql, /drop policy if exists audit_logs_read_manager on public\.audit_logs/);
  assert.match(auditAndImportSql, /create policy audit_logs_read_manager[\s\S]*has_business_role\(business_id, array\['owner','manager'\]\)/);
  assert.equal((auditAndImportSql.match(/case when public\.has_business_role\(p_business_id,array\['owner'\]\)/g) || []).length, 4);
  assert.match(auditAndImportSql, /create or replace function public\.receive_purchase_items/);
  assert.match(auditAndImportSql, /create or replace function public\.receive_purchase\(/);
  assert.match(auditAndImportSql, /create or replace function public\.request_invoice_return/);
  assert.match(auditAndImportSql, /create or replace function public\.close_cashier_shift/);
  assert.doesNotMatch(auditAndImportSql, /create policy audit_logs.*for (?:update|delete)/);
  assert.doesNotMatch(auditAndImportSql, /\bdrop\s+table\b|\btruncate\b/);
});

test('POS bill numbering migration (first version) is additive, atomic and keeps RLS on; its owner-only reset is superseded by 20261102', () => {
  const billSql = fs.readFileSync(require('node:path').join(__dirname, '../supabase/migrations/20261101_pos_bill_numbering.sql'), 'utf8').toLowerCase().replace(/--.*$/gm, '');
  assert.doesNotMatch(billSql, /\bdrop\s+table\b|\btruncate\b|\bdelete\s+from\b|\bdisable\s+row\s+level\b/);
  assert.doesNotMatch(billSql, /\b(update|delete\s+from|insert\s+into)\s+public\.(invoices|invoice_items|customers|products)\b/);
  assert.match(billSql, /add column if not exists timezone text not null default 'asia\/kolkata'/);
  assert.match(billSql, /create table if not exists public\.pos_bill_counters/);
  assert.match(billSql, /primary key \(business_id, business_date\)/);
  assert.match(billSql, /alter table public\.pos_bill_counters enable row level security/);
  assert.match(billSql, /revoke all on public\.pos_bill_counters from anon, authenticated/);
  assert.match(billSql, /on conflict \(business_id, business_date\)\s+do update set last_number = public\.pos_bill_counters\.last_number \+ 1/);
  assert.match(billSql, /create or replace function public\.next_pos_bill_number[\s\S]*has_business_role\(p_business_id, array\['owner','manager','cashier'\]\)/);
  assert.match(billSql, /create or replace function public\.reset_pos_bill_number[\s\S]*has_business_role\(p_business_id, array\['owner'\]\)/);
  assert.match(billSql, /grant execute on function public\.reset_pos_bill_number\(uuid\) to authenticated/);
  assert.match(billSql, /revoke all on function public\.reset_pos_bill_number\(uuid\) from public, anon/);
});


const employeeReturnSql = fs.readFileSync(require('node:path').join(__dirname, '../supabase/migrations/20261118_03_employee_return_confirmation.sql'), 'utf8').toLowerCase();
const employeeReturnRollbackSql = fs.readFileSync(require('node:path').join(__dirname, '../supabase/rollback/20261118_03_rollback.sql'), 'utf8').toLowerCase();

test('employee return confirmation migration replaces only the existing approval RPC and keeps authorization server-side', () => {
  assert.match(employeeReturnSql, /create or replace function public\.approve_invoice_return\(p_business_id uuid,p_return_id uuid,p_refund_confirmed boolean default false\)/);
  assert.doesNotMatch(employeeReturnSql, /\bdrop\s+(table|policy|function)\b|\btruncate\b|\bcreate\s+table\b|\bcreate\s+policy\b|\bgrant\s+(insert|update|delete|all)\b[^;]*\bon\s+(table\s+)?public\./);
  assert.equal((employeeReturnSql.match(/create or replace function/g) || []).length, 1, 'no second refund-processing implementation');
  assert.match(employeeReturnSql, /bm\.business_id=p_business_id and bm\.user_id=auth\.uid\(\) and bm\.is_active=true/);
  assert.match(employeeReturnSql, /actor_role='cashier' and coalesce\(p_refund_confirmed,false\) is not true then raise exception/);
  assert.match(employeeReturnSql, /for update/);
  assert.match(employeeReturnSql, /revoke all on function public\.approve_invoice_return\(uuid,uuid,boolean\) from public,anon/);
  assert.match(employeeReturnRollbackSql, /array\['owner','manager'\]\)\s+then raise exception 'manager permission required'/);
});
