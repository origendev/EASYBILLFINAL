/* Integration tests for employee return confirmation, run against a REAL PostgreSQL server.
   They load supabase/setup.sql + every migration in supabase/migrations (in order) into a throw-away database,
   then exercise RLS, grants and the approve_invoice_return / request_invoice_return RPCs as different users.

   Requires the `psql` client and a PostgreSQL server where the current PG* environment (PGHOST, PGPORT, PGUSER, ...)
   can CREATE DATABASE and CREATE ROLE. When none is reachable the suite is SKIPPED (not failed), so `npm test` still
   works on a machine without PostgreSQL. Example:  PGHOST=localhost PGUSER=postgres npm test            */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync, execFile } = require('node:child_process');

const root = path.join(__dirname, '..');
const DB = `easybill_return_test_${process.pid}`;
const psqlArgs = db => ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-d', db];

function psql(db, sql) {
  return execFileSync('psql', [...psqlArgs(db), '-f', '-'], { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
}
function psqlFile(db, file) { return execFileSync('psql', [...psqlArgs(db), '-f', file], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); }

let available = false;
try { execFileSync('psql', ['-X', '-q', '-A', '-t', '-d', 'postgres', '-c', 'select 1'], { stdio: 'pipe' }); available = true; } catch (_) { /* no server */ }
const skip = available ? false : 'PostgreSQL (psql + reachable server) is not available; DB integration tests skipped';

const U = {
  ownerA: '00000000-0000-4000-8000-0000000000a1', mgrA: '00000000-0000-4000-8000-0000000000a2',
  empA: '00000000-0000-4000-8000-0000000000a3', empA2: '00000000-0000-4000-8000-0000000000a4',
  ownerB: '00000000-0000-4000-8000-0000000000b1', empB: '00000000-0000-4000-8000-0000000000b3',
  outsider: '00000000-0000-4000-8000-0000000000c1'
};
const BIZ = { A: '00000000-0000-4000-8000-00000000aaaa', B: '00000000-0000-4000-8000-00000000bbbb' };
const ID = {
  pA: '00000000-0000-4000-8000-0000000000d1', pA2: '00000000-0000-4000-8000-0000000000d2', pB: '00000000-0000-4000-8000-0000000000d3',
  cA: '00000000-0000-4000-8000-0000000000e1', cB: '00000000-0000-4000-8000-0000000000e2',
  invA: '00000000-0000-4000-8000-0000000000f1', iiA: '00000000-0000-4000-8000-0000000000f2', iiA2: '00000000-0000-4000-8000-0000000000f3',
  invB: '00000000-0000-4000-8000-0000000000f4', iiB: '00000000-0000-4000-8000-0000000000f5'
};

/* Run SQL as an authenticated Supabase user (RLS + grants apply, exactly like PostgREST). */
const asUser = (uid, sql) => `begin; set local role authenticated; select set_config('request.jwt.claim.sub','${uid}',true); ${sql}; commit;`;
const asAnon = sql => `begin; set local role anon; ${sql}; commit;`;
const run = (uid, sql) => psql(DB, asUser(uid, sql)).split('\n').filter(Boolean).pop() || '';
function fails(uid, sql, pattern) {
  try { psql(DB, uid ? asUser(uid, sql) : asAnon(sql)); } catch (e) { assert.match(String(e.stderr || e.message), pattern); return; }
  assert.fail(`expected SQL to fail with ${pattern}: ${sql}`);
}
const q = sql => psql(DB, sql).split('\n').filter(Boolean).pop() || '';
const confirmSql = (biz, ret, flag = true) => `select status from public.approve_invoice_return('${biz}','${ret}',${flag})`;

/* Creates a 'requested' return exactly like the employee dashboard does (through the real RPC). */
function requestReturn({ by = U.empA, qty = 2, amount = 400, disposition = 'resalable' } = {}) {
  return run(by, `select public.request_invoice_return('${BIZ.A}','${ID.invA}','${ID.iiA}',${qty},${amount},'Customer changed mind','${disposition}','cash')`);
}
const stock = () => Number(q(`select current_stock from public.products where id='${ID.pA}'`));

function seed() {
  psql(DB, `
    truncate public.businesses cascade; delete from auth.users;
    insert into auth.users(id,email) values ${Object.entries(U).map(([k, v]) => `('${v}','${k}@test.local')`).join(',')};
    insert into public.profiles(id,name,email) select id,split_part(email,'@',1),email from auth.users on conflict do nothing;
    insert into public.businesses(id,name) values ('${BIZ.A}','Biz A'),('${BIZ.B}','Biz B');
    insert into public.business_members(business_id,user_id,role,is_active) values
      ('${BIZ.A}','${U.ownerA}','owner',true),('${BIZ.A}','${U.mgrA}','manager',true),('${BIZ.A}','${U.empA}','cashier',true),('${BIZ.A}','${U.empA2}','cashier',false),
      ('${BIZ.B}','${U.ownerB}','owner',true),('${BIZ.B}','${U.empB}','cashier',true);
    insert into public.products(id,business_id,name,unit_price,current_stock,track_stock) values
      ('${ID.pA}','${BIZ.A}','Widget',200,10,true),('${ID.pA2}','${BIZ.A}','Gadget',50,10,true),('${ID.pB}','${BIZ.B}','B Widget',100,10,true);
    insert into public.customers(id,business_id,name) values ('${ID.cA}','${BIZ.A}','Cust A'),('${ID.cB}','${BIZ.B}','Cust B');
    insert into public.invoices(id,business_id,customer_id,invoice_number,subtotal,total,status) values
      ('${ID.invA}','${BIZ.A}','${ID.cA}','INV-A-1',1000,1000,'paid'),('${ID.invB}','${BIZ.B}','${ID.cB}','INV-B-1',500,500,'paid');
    insert into public.invoice_items(id,business_id,invoice_id,product_id,product_name,quantity,price,total) values
      ('${ID.iiA}','${BIZ.A}','${ID.invA}','${ID.pA}','Widget',5,200,1000),('${ID.iiB}','${BIZ.B}','${ID.invB}','${ID.pB}','B Widget',5,100,500);
    insert into public.loyalty_ledger(business_id,customer_id,invoice_id,points,entry_type,reason,idempotency_key) values
      ('${BIZ.A}','${ID.cA}','${ID.invA}',100,'earn','Earned','earn:invA');`);
}

test.before(() => {
  if (skip) return;
  psql('postgres', `drop database if exists ${DB}`); psql('postgres', `create database ${DB}`);
  psqlFile(DB, path.join(root, 'tests/db/00_supabase_stubs.sql'));
  psqlFile(DB, path.join(root, 'supabase/setup.sql'));
  for (const f of fs.readdirSync(path.join(root, 'supabase/migrations')).filter(n => n.endsWith('.sql')).sort()) psqlFile(DB, path.join(root, 'supabase/migrations', f));
  if (process.env.EB_TEST_APPLY_ROLLBACK) psqlFile(DB, path.join(root, "supabase/rollback/20261118_03_rollback.sql"));
});
test.after(() => { if (!skip) try { psql('postgres', `drop database if exists ${DB}`); } catch (_) { /* best effort */ } });
test.beforeEach(() => { if (!skip) seed(); });

test('employee confirms a requested return: refunded, approver + timestamp stamped, stock restored once, audit row written', { skip }, () => {
  const id = requestReturn();
  assert.equal(q(`select status from public.returns where id='${id}'`), 'requested');
  assert.equal(stock(), 10, 'stock is unchanged while the return is only requested');
  assert.equal(run(U.empA, confirmSql(BIZ.A, id)), 'refunded');
  const row = q(`select status||'|'||(approved_by='${U.empA}')||'|'||(approved_at is not null)||'|'||(refunded_at is not null) from public.returns where id='${id}'`);
  assert.equal(row, 'refunded|true|true|true');
  assert.equal(stock(), 12, 'resalable stock restored by the returned quantity');
  assert.equal(q(`select count(*) from public.stock_movements where product_id='${ID.pA}' and type='return'`), '1');
  assert.equal(q(`select count(*) from public.return_items where return_id='${id}' and stock_restored`), '1');
  assert.equal(q(`select points from public.loyalty_ledger where entry_type='return_reversal' and invoice_id='${ID.invA}'`), '-40', 'loyalty reversed in proportion to the refund (400/1000 of 100)');
  const audit = q(`select actor_id||'|'||actor_role||'|'||(details->>'previous_status')||'|'||(details->>'status')||'|'||(details->>'approved_at' is not null) from public.audit_logs where action='return.refund_confirmed' and target_id='${id}'`);
  assert.equal(audit, `${U.empA}|cashier|requested|refunded|true`);
});

test('non-resalable return is refunded without touching stock', { skip }, () => {
  const id = requestReturn({ disposition: 'damaged' });
  assert.equal(run(U.empA, confirmSql(BIZ.A, id)), 'refunded');
  assert.equal(stock(), 10);
  assert.equal(q(`select count(*) from public.stock_movements where type='return'`), '0');
});

test('owner sees the employee-confirmed status and refund statistics immediately', { skip }, () => {
  const id = requestReturn();
  const stats = who => run(who, `select count(*) filter (where status='refunded')||'|'||coalesce(sum(refund_amount) filter (where status='refunded'),0) from public.returns where business_id='${BIZ.A}'`);
  assert.equal(stats(U.ownerA), '0|0');
  run(U.empA, confirmSql(BIZ.A, id));
  for (const who of [U.ownerA, U.mgrA, U.empA]) assert.equal(stats(who), '1|400.00');
  assert.equal(run(U.ownerA, `select status from public.returns where id='${id}'`), 'refunded');
  assert.equal(run(U.ownerA, `select current_stock from public.products where id='${ID.pA}'`), '12.000');
});

test('duplicate confirmation (employee twice, then owner) never duplicates refund, stock, loyalty or audit rows', { skip }, () => {
  const id = requestReturn();
  run(U.empA, confirmSql(BIZ.A, id));
  const before = q(`select refunded_at::text from public.returns where id='${id}'`);
  assert.equal(run(U.empA, confirmSql(BIZ.A, id)), 'refunded');
  assert.equal(run(U.ownerA, confirmSql(BIZ.A, id)), 'refunded');
  assert.equal(run(U.mgrA, confirmSql(BIZ.A, id, false)), 'refunded', 'approve-only on a refunded return is a no-op, it must not downgrade the status');
  assert.equal(stock(), 12);
  assert.equal(q(`select count(*) from public.stock_movements where type='return'`), '1');
  assert.equal(q(`select count(*) from public.loyalty_ledger where entry_type='return_reversal'`), '1');
  assert.equal(q(`select count(*) from public.audit_logs where target_id='${id}' and action like 'return.%' and action<>'return.request'`), '1');
  assert.equal(q(`select refunded_at::text from public.returns where id='${id}'`), before, 'refunded_at / approver are not overwritten');
  assert.equal(q(`select approved_by from public.returns where id='${id}'`), U.empA);
});

test('two simultaneous confirmations are serialised by the row lock: only one applies side effects', { skip }, async () => {
  const id = requestReturn();
  const slow = asUser(U.empA, `${confirmSql(BIZ.A, id)}; select pg_sleep(1.2)`).replace('commit;', 'commit;');
  const first = new Promise((res, rej) => { const p = execFile('psql', [...psqlArgs(DB), '-f', '-'], (e, out) => e ? rej(e) : res(out)); p.stdin.end(slow); });
  await new Promise(r => setTimeout(r, 400));
  const second = run(U.ownerA, confirmSql(BIZ.A, id));   // blocks on the lock until the first commits, then sees 'refunded'
  await first;
  assert.equal(second, 'refunded');
  assert.equal(stock(), 12);
  assert.equal(q(`select count(*) from public.stock_movements where type='return'`), '1');
  assert.equal(q(`select count(*) from public.audit_logs where action='return.refund_confirmed' and target_id='${id}'`), '1');
});

test('owner and manager approval keeps working: approve then confirm, direct confirm, stock restored exactly once', { skip }, () => {
  let id = requestReturn();
  assert.equal(run(U.ownerA, confirmSql(BIZ.A, id, false)), 'approved');
  assert.equal(stock(), 12);
  assert.equal(run(U.ownerA, confirmSql(BIZ.A, id, false)), 'approved', 'repeat approve is a no-op');
  assert.equal(q(`select count(*) from public.audit_logs where target_id='${id}' and action='return.approved'`), '1');
  assert.equal(run(U.mgrA, confirmSql(BIZ.A, id)), 'refunded');
  assert.equal(stock(), 12, 'refund confirmation after approval must not restore stock again');
  assert.equal(q(`select actor_role from public.audit_logs where target_id='${id}' and action='return.approved'`), 'owner');
  assert.equal(q(`select actor_role from public.audit_logs where target_id='${id}' and action='return.refund_confirmed'`), 'manager');
  id = requestReturn({ qty: 1, amount: 200 });
  assert.equal(run(U.ownerA, confirmSql(BIZ.A, id)), 'refunded');
  assert.equal(stock(), 13);
});

test('employee may finish a refund that an owner already approved (approved -> refunded) without extra stock', { skip }, () => {
  const id = requestReturn();
  run(U.ownerA, confirmSql(BIZ.A, id, false));
  assert.equal(run(U.empA, confirmSql(BIZ.A, id)), 'refunded');
  assert.equal(stock(), 12);
  assert.equal(q(`select approved_by from public.returns where id='${id}'`), U.ownerA, 'original approver preserved');
});

test('employees get ONLY the confirmation action: approve-only, rejected returns and default arguments are refused', { skip }, () => {
  const id = requestReturn();
  fails(U.empA, confirmSql(BIZ.A, id, false), /Employees can only confirm a refund/);
  fails(U.empA, `select public.approve_invoice_return('${BIZ.A}','${id}')`, /Employees can only confirm a refund/);
  fails(U.empA, `select public.approve_invoice_return('${BIZ.A}','${id}',null)`, /Employees can only confirm a refund/);
  assert.equal(q(`select status from public.returns where id='${id}'`), 'requested');
  assert.equal(stock(), 10);
  q(`update public.returns set status='rejected' where id='${id}'`);
  fails(U.empA, confirmSql(BIZ.A, id), /Rejected return cannot be approved/);
  fails(U.ownerA, confirmSql(BIZ.A, id), /Rejected return cannot be approved/);
});

test('cross-business isolation: another business cannot confirm, see or touch these returns', { skip }, () => {
  const idA = requestReturn();
  const idB = run(U.empB, `select public.request_invoice_return('${BIZ.B}','${ID.invB}','${ID.iiB}',1,100,'x','resalable','cash')`);
  // wrong business id for the caller's membership
  fails(U.empA, confirmSql(BIZ.B, idB), /Active business membership required/);
  fails(U.empB, confirmSql(BIZ.A, idA), /Active business membership required/);
  fails(U.ownerB, confirmSql(BIZ.A, idA), /Active business membership required/);
  // own business id but another business's return id
  fails(U.empA, confirmSql(BIZ.A, idB), /Return request not found/);
  fails(U.empB, confirmSql(BIZ.B, idA), /Return request not found/);
  // RLS: no cross-business reads of returns, invoices, customers, products, audit
  for (const t of ['returns', 'return_items', 'invoices', 'invoice_items', 'customers', 'products']) {
    assert.equal(run(U.empA, `select count(*) from public.${t} where business_id='${BIZ.B}'`), '0', `${t} of business B must be invisible to business A staff`);
    assert.equal(run(U.empB, `select count(*) from public.${t} where business_id='${BIZ.A}'`), '0', `${t} of business A must be invisible to business B staff`);
  }
  assert.equal(q(`select status from public.returns where id='${idA}'`), 'requested');
  assert.equal(q(`select status from public.returns where id='${idB}'`), 'requested');
  assert.equal(stock(), 10);
});

test('employees see pending returns of their own business only', { skip }, () => {
  const idA = requestReturn();
  run(U.empB, `select public.request_invoice_return('${BIZ.B}','${ID.invB}','${ID.iiB}',1,100,'x','resalable','cash')`);
  assert.equal(run(U.empA, `select string_agg(id::text,',') from public.returns where status='requested'`), idA);
});

test('non-members, inactive employees and anonymous callers cannot confirm', { skip }, () => {
  const id = requestReturn();
  fails(U.outsider, confirmSql(BIZ.A, id), /Active business membership required/);
  fails(U.empA2, confirmSql(BIZ.A, id), /Active business membership required/);
  fails(null, confirmSql(BIZ.A, id), /permission denied/);
  assert.equal(q(`select status from public.returns where id='${id}'`), 'requested');
});

test('employees did NOT gain owner/admin powers: direct table writes, cost data, audit reads and role changes stay blocked', { skip }, () => {
  const id = requestReturn();
  fails(U.empA, `update public.returns set status='refunded' where id='${id}'`, /permission denied/);
  fails(U.empA, `insert into public.returns(business_id,invoice_id,return_number,reason,status) values('${BIZ.A}','${ID.invA}','RET-x','r','refunded')`, /permission denied/);
  fails(U.empA, `update public.return_items set stock_restored=true where return_id='${id}'`, /permission denied/);
  fails(U.empA, `delete from public.returns where id='${id}'`, /permission denied/);
  assert.equal(run(U.empA, `with u as (update public.products set current_stock=999 where id='${ID.pA}' returning 1) select count(*) from u`), '0', 'RLS hides products from UPDATE for employees');
  assert.equal(stock(), 10);
  assert.equal(run(U.empA, `select count(*) from public.audit_logs where business_id='${BIZ.A}'`), '0', 'employees still cannot read the activity log');
  assert.equal(run(U.empA, `select count(*) from public.get_business_product_costs('${BIZ.A}')`), '0', 'cost prices stay hidden from employees');
  assert.equal(run(U.ownerA, `select count(*) from public.get_business_product_costs('${BIZ.A}')`), '2', '...and visible to the owner');
  assert.equal(run(U.empA, `with u as (update public.business_members set role='owner' where user_id='${U.empA}' returning 1) select count(*) from u`), '0', 'employee cannot promote themselves');
  assert.equal(q(`select role from public.business_members where user_id='${U.empA}'`), 'cashier');
});

test('Sales Reports use the server result: a confirmed return flows into Reports refund statistics, a requested one does not', { skip }, () => {
  const Reports = vm.runInNewContext(`${fs.readFileSync(path.join(root, 'js/reports.js'), 'utf8')}\nReports;`, {});
  const id = requestReturn();
  const mapRows = () => JSON.parse(run(U.ownerA, `select coalesce(json_agg(json_build_object('id',r.id,'invoiceId',r.invoice_id,'status',r.status,'amount',r.refund_amount,'taxAmount',0,'refundedAt',r.refunded_at,'createdAt',r.created_at)),'[]') from public.returns r where r.business_id='${BIZ.A}'`));
  const refunds = rows => Reports.getRefundSummary(Reports.getRefundedReturns ? Reports.getRefundedReturns(rows) : rows.filter(r => r.status === 'refunded'), []);
  assert.equal(refunds(mapRows()).amount, 0, 'pending (requested) return is excluded from statistics');
  run(U.empA, confirmSql(BIZ.A, id));
  const after = mapRows();
  assert.equal(after[0].status, 'refunded');
  assert.equal(refunds(after).amount, 400);
  assert.equal(Reports.getReturnDate(after[0]), Reports.formatLocalDate(new Date(after[0].refundedAt)), 'report date uses the refund-confirmation time');
});

/* ---------- full database-to-UI flow: the real Operations.confirmReturnRefund talking to the real RPC as a real employee ---------- */
function uiAs(uid, role) {
  const state = { returns: [], audit: [], invoices: [], offline_outbox: [] };
  const panel = { innerHTML: '', dataset: {}, querySelectorAll: () => [], querySelector: () => null, contains: () => false };
  const toasts = []; let confirmCalls = 0;
  const rows = JSON.parse(q(`select coalesce(json_agg(json_build_object('id',id,'invoiceNumber','INV-A-1','productName','Widget','quantity',1,'amount',refund_amount,'method','cash','status',status,'reason',reason,'createdAt',created_at)),'[]') from public.returns where business_id='${BIZ.A}'`));
  state.returns = rows;
  const ctx = {
    Cloud: { user: { id: uid }, role, businessId: BIZ.A, refreshBusinessProducts: async () => {},
      client: { rpc: async (name, args) => {
        try { const out = run(uid, `select row_to_json(r) from public.${name}('${args.p_business_id}','${args.p_return_id}',${args.p_refund_confirmed}) r`); return { data: JSON.parse(out), error: null }; }
        catch (e) { return { data: null, error: { message: /ERROR:\s+(.*)/.exec(String(e.stderr))?.[1] || String(e.message) } }; } },
        from: () => ({ insert: () => Promise.resolve({ error: null }) }) } },
    Storage: { getAll: k => state[k] || [], replaceLocal: (k, v) => { state[k] = v; return true; }, set: () => {}, get: () => null },
    Utils: { toast: (m, t) => toasts.push({ m, t }), sortInvoicesNewestFirst: l => l, escapeHtml: x => String(x), formatCurrency: n => String(n) },
    EasyBillDomain: {}, console: { warn() {} }, confirm: () => { confirmCalls++; return true; }, Icons: new Proxy({}, { get: () => () => {} }),
    document: { getElementById: id => id === 'ops-panel' ? panel : null, querySelectorAll: () => [], activeElement: null }, CSS: { escape: x => x }, setTimeout
  };
  const ops = vm.runInNewContext(`${fs.readFileSync(path.join(root, 'js/operations.js'), 'utf8')}\nOperations;`, ctx);
  ops.ensureFreshInvoices = () => {}; ops.draftFocusInfo = () => null; ops.restoreDraft = () => {}; ops.restoreDraftFocus = () => {};
  ops.currentTab = 'returns';
  return { ops, panel, toasts, state, get confirmCalls() { return confirmCalls; } };
}

test('END-TO-END: employee clicks Confirm refund -> real RPC -> refunded, stock +2, loyalty reversed, inline success, owner sees it, second click is a no-op', { skip }, async () => {
  const id = requestReturn();
  const ui = uiAs(U.empA, 'cashier');
  await ui.ops.confirmReturnRefund(id);
  assert.equal(ui.state.returns[0].status, 'refunded');
  assert.match(ui.panel.innerHTML, /Refund confirmed\./);
  assert.equal(ui.toasts.length, 0); assert.equal(ui.confirmCalls, 0);
  assert.equal(q(`select status from public.returns where id='${id}'`), 'refunded');
  assert.equal(stock(), 12);
  assert.equal(q(`select count(*) from public.loyalty_ledger where entry_type='return_reversal'`), '1');
  assert.equal(run(U.ownerA, `select status from public.returns where id='${id}'`), 'refunded');
  await ui.ops.confirmReturnRefund(id);             // already refunded: nothing is sent
  const owner = uiAs(U.ownerA, 'owner');             // stale owner screen still shows it as refunded; a forced owner call is idempotent
  await owner.ops.confirmReturnRefund(id);
  assert.equal(stock(), 12);
  assert.equal(q(`select count(*) from public.stock_movements where type='return'`), '1');
  assert.equal(q(`select count(*) from public.audit_logs where action='return.refund_confirmed' and target_id='${id}'`), '1');
});

test('END-TO-END: employee of another business gets an inline error and nothing changes', { skip }, async () => {
  const id = requestReturn();
  const ui = uiAs(U.empB, 'cashier');
  ui.state.returns = JSON.parse(JSON.stringify(ui.state.returns));   // B's screen somehow holds A's row id
  await ui.ops.confirmReturnRefund(id);
  assert.match(ui.panel.innerHTML, /return-inline-error[^>]*>Refund confirmation failed: Active business membership required/);
  assert.equal(q(`select status from public.returns where id='${id}'`), 'requested');
  assert.equal(stock(), 10);
});

test('END-TO-END against the ORIGINAL database function: employee sees the migration-missing hint (this is the live-DB symptom)', { skip }, async () => {
  const id = requestReturn();
  psqlFile(DB, path.join(root, 'supabase/rollback/20261118_03_rollback.sql'));
  try {
    const ui = uiAs(U.empA, 'cashier');
    await ui.ops.confirmReturnRefund(id);
    assert.match(ui.panel.innerHTML, /20261118_03_employee_return_confirmation\.sql/);
    assert.equal(q(`select status from public.returns where id='${id}'`), 'requested');
  } finally { psqlFile(DB, path.join(root, 'supabase/migrations/20261118_03_employee_return_confirmation.sql')); }
  const ui2 = uiAs(U.empA, 'cashier');
  await ui2.ops.confirmReturnRefund(id);
  assert.equal(q(`select status from public.returns where id='${id}'`), 'refunded', 're-applying the migration fixes it');
});

test('migration is re-runnable, and refuses to run on a database missing its prerequisites', { skip }, () => {
  psqlFile(DB, path.join(root, 'supabase/migrations/20261118_03_employee_return_confirmation.sql'));
  psqlFile(DB, path.join(root, 'supabase/migrations/20261118_03_employee_return_confirmation.sql'));
  assert.equal(q(`select count(*) from pg_proc where proname='approve_invoice_return'`), '1', 'still a single overload');
  const bare = `${DB}_bare`;
  psql('postgres', `drop database if exists ${bare}`); psql('postgres', `create database ${bare}`);
  try {
    psqlFile(bare, path.join(root, 'tests/db/00_supabase_stubs.sql')); psqlFile(bare, path.join(root, 'supabase/setup.sql'));
    assert.throws(() => psqlFile(bare, path.join(root, 'supabase/migrations/20261118_03_employee_return_confirmation.sql')), /Prerequisite tables are missing/);
  } finally { psql('postgres', `drop database if exists ${bare}`); }
});

test('read-only live-check script reports applied=true here and is SELECT-only', { skip }, () => {
  const file = path.join(root, 'supabase/diagnostics/02_employee_return_confirmation_check.sql');
  const text = fs.readFileSync(file, 'utf8');
  assert.doesNotMatch(text.replace(/--.*$/gm, '').replace(/'[^']*'/g, "''"), /\b(insert|update|delete|drop|alter|create|grant|revoke|truncate)\b/i);
  const out = execFileSync('psql', ['-X', '-q', '-A', '-t', '-d', DB, '-f', file], { encoding: 'utf8' });
  assert.match(out, /^t\|t\|t$/m, 'exists | applied | security definer');
  assert.match(out, /^t\|f$/m, 'authenticated can execute, anon cannot');
  assert.match(out, /^f\|f\|f\|f$/m, 'no direct table writes');
});
