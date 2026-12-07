'use strict';
// Tests for the AI assistant's server-side policy and data tools (supabase/functions/ai-assistant).
// These cover permission gating, input validation and the sales/stock arithmetic with an in-memory
// fake of the Supabase query builder. They do NOT call the AI provider or a real database.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const dir = path.join(__dirname, '..', 'supabase', 'functions', 'ai-assistant');
const load = name => import(pathToFileURL(path.join(dir, name)).href);

// Minimal in-memory stand-in for the Supabase query builder.
function fakeDb(tables, rpcs = {}) {
  const calls = [];
  const builder = (table) => {
    let rows = [...(tables[table] || [])];
    const q = {
      select() { return q; },
      eq(col, val) { calls.push([table, 'eq', col, val]); rows = rows.filter(r => r[col] === val); return q; },
      in(col, vals) { rows = rows.filter(r => vals.includes(r[col])); return q; },
      gte(col, val) { rows = rows.filter(r => r[col] >= val); return q; },
      lte(col, val) { rows = rows.filter(r => r[col] <= val); return q; },
      or(expr) { calls.push([table, 'or', expr]); return q; },
      order() { return q; },
      limit(n) { rows = rows.slice(0, n); return q; },
      range(a, b) { rows = rows.slice(a, b + 1); return q; },
      maybeSingle() { return Promise.resolve({ data: rows[0] || null, error: null }); },
      then(resolve) { return Promise.resolve({ data: rows, error: null }).then(resolve); }
    };
    return q;
  };
  return { calls, from: builder, rpc: async (name, args) => ({ data: rpcs[name] ? rpcs[name](args) : null, error: null }) };
}

const BIZ = '11111111-1111-1111-1111-111111111111';
const NOW = new Date('2026-11-05T06:00:00Z'); // 11:30 in Asia/Kolkata, a Thursday

test('Employees (cashier) cannot use owner/manager tools; owners can', async () => {
  const { canUseTool, toolsForRole } = await load('policy.mjs');
  for (const tool of ['get_profit_summary', 'list_suppliers', 'list_purchases', 'list_staff', 'list_activity_log']) {
    assert.equal(canUseTool('cashier', tool), false, `cashier must not use ${tool}`);
    assert.equal(canUseTool('manager', tool), true);
    assert.equal(canUseTool('owner', tool), true);
  }
  assert.equal(canUseTool('cashier', 'get_stock_alerts'), true);
  assert.equal(canUseTool('cashier', 'does_not_exist'), false);
  assert.equal(canUseTool(undefined, 'get_stock_alerts'), false);
  assert.equal(canUseTool('admin', 'get_stock_alerts'), false);
  const cashierTools = toolsForRole('cashier').map(t => t.name);
  assert.ok(!cashierTools.includes('get_profit_summary'));
  assert.ok(toolsForRole('owner').length > cashierTools.length);
});

test('runTool refuses a restricted tool for a cashier before touching the database', async () => {
  const { runTool } = await load('tools.mjs');
  const db = fakeDb({ suppliers: [{ business_id: BIZ, name: 'Secret Supplier' }] });
  const out = await runTool(db, { businessId: BIZ, userId: 'u1', role: 'cashier', timeZone: 'UTC', now: NOW }, 'list_suppliers', {});
  assert.equal(out.permitted, false);
  assert.equal(JSON.stringify(out).includes('Secret Supplier'), false);
  assert.equal(db.calls.length, 0);
});

test('search text cannot inject PostgREST filter syntax', async () => {
  const { sanitiseSearch } = await load('policy.mjs');
  assert.equal(sanitiseSearch('milk),business_id.neq.x,name.ilike.(%'), 'milk business_id.neq.x name.ilike.');
  assert.equal(sanitiseSearch('  a%b*c"d\'e '), 'a b c d e');
  assert.equal(sanitiseSearch('x'.repeat(200)).length, 60);
  assert.equal(sanitiseSearch(null), '');
});

test('message validation enforces roles, size and a trailing user message', async () => {
  const { validateMessages, LIMITS } = await load('policy.mjs');
  assert.equal(validateMessages([]).ok, false);
  assert.equal(validateMessages([{ role: 'system', content: 'x' }]).ok, false);
  assert.equal(validateMessages([{ role: 'user', content: '  ' }]).ok, false);
  assert.equal(validateMessages([{ role: 'user', content: 'x'.repeat(LIMITS.maxMessageChars + 1) }]).ok, false);
  assert.equal(validateMessages([{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'hello' }]).ok, false);
  const ok = validateMessages([{ role: 'assistant', content: 'welcome' }, { role: 'user', content: 'hi', extra: 'ignored' }]);
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.messages, [{ role: 'user', content: 'hi' }]);
});

test('rate limiter blocks after the cap and recovers after the window', async () => {
  const { makeRateLimiter } = await load('policy.mjs');
  let t = 0;
  const allow = makeRateLimiter({ max: 2, windowMs: 1000, now: () => t });
  assert.deepEqual([allow('a'), allow('a'), allow('a'), allow('b')], [true, true, false, true]);
  t = 1500;
  assert.equal(allow('a'), true);
});

test('periods resolve in the business time zone', async () => {
  const { resolvePeriod } = await load('tools.mjs');
  assert.deepEqual(resolvePeriod({ period: 'today' }, 'Asia/Kolkata', NOW), { from: '2026-11-05', to: '2026-11-05', label: 'today' });
  assert.equal(resolvePeriod({ period: 'today' }, 'Pacific/Auckland', new Date('2026-11-05T20:00:00Z')).from, '2026-11-06');
  assert.equal(resolvePeriod({ period: 'this_week' }, 'UTC', NOW).from, '2026-11-02'); // Monday
  assert.equal(resolvePeriod({ period: 'this_month' }, 'UTC', NOW).from, '2026-11-01');
  const last = resolvePeriod({ period: 'last_month' }, 'UTC', NOW);
  assert.deepEqual([last.from, last.to], ['2026-10-01', '2026-10-31']);
  const jan = resolvePeriod({ period: 'last_month' }, 'UTC', new Date('2026-01-10T00:00:00Z'));
  assert.deepEqual([jan.from, jan.to], ['2025-12-01', '2025-12-31']);
  assert.ok(resolvePeriod({ period: 'custom', from: '2026-02-30x', to: '2026-03-01' }).error);
  assert.ok(resolvePeriod({ period: 'custom', from: '2026-03-02', to: '2026-03-01' }).error);
  assert.ok(resolvePeriod({ period: 'bogus' }, 'UTC', NOW).error);
});

test('sales summary counts only paid/complete invoices, subtracts refunds, splits payments', async () => {
  const { runTool } = await load('tools.mjs');
  const db = fakeDb({
    invoices: [
      { business_id: BIZ, status: 'paid', invoice_date: '2026-11-05', total: 100.10, payment_method: 'Cash', invoice_payments: [] },
      { business_id: BIZ, status: 'complete', invoice_date: '2026-11-05', total: 200, payment_method: 'Split payment', invoice_payments: [{ method: 'cash', amount: 50, status: 'recorded' }, { method: 'upi', amount: 150, status: 'recorded' }] },
      { business_id: BIZ, status: 'unpaid', invoice_date: '2026-11-05', total: 999, payment_method: 'Cash', invoice_payments: [] },
      { business_id: BIZ, status: 'paid', invoice_date: '2026-11-04', total: 500, payment_method: 'Cash', invoice_payments: [] },
      { business_id: 'other-business', status: 'paid', invoice_date: '2026-11-05', total: 7777, payment_method: 'Cash', invoice_payments: [] }
    ],
    returns: [{ business_id: BIZ, status: 'refunded', refund_amount: 20.05, refunded_at: '2026-11-05T03:00:00Z' }, { business_id: BIZ, status: 'requested', refund_amount: 90, created_at: '2026-11-05T03:00:00Z' }]
  });
  const out = await runTool(db, { businessId: BIZ, userId: 'u', role: 'owner', timeZone: 'Asia/Kolkata', now: NOW }, 'get_sales_summary', { period: 'today' });
  assert.equal(out.invoice_count, 2);
  assert.equal(out.total_sales, 300.1);
  assert.equal(out.refunded_returns, 20.05);
  assert.equal(out.net_revenue, 280.05);
  assert.equal(out.average_bill, 150.05);
  assert.deepEqual(out.sales_by_payment_method, { cash: 150.1, upi: 150 });
  assert.ok(db.calls.some(c => c[1] === 'eq' && c[2] === 'business_id' && c[3] === BIZ));
});

test('stock alerts follow the Stocks page rules', async () => {
  const { runTool } = await load('tools.mjs');
  const p = (name, stock, threshold, track, expiry = null) => ({ business_id: BIZ, name, unit: 'Pcs', current_stock: stock, low_stock_threshold: threshold, track_stock: track, expiry_date: expiry });
  const db = fakeDb({ products: [p('Low', 3, 5, true), p('Edge', 5, 5, true), p('Fine', 50, 5, true), p('Gone', 0, 5, true), p('Untracked zero', 0, 5, false), p('Old', 10, 5, true, '2026-11-01'), p('Soon', 10, 5, true, '2026-11-07'), p('Later', 10, 5, true, '2026-11-08')] });
  const out = await runTool(db, { businessId: BIZ, userId: 'u', role: 'cashier', timeZone: 'UTC', now: NOW }, 'get_stock_alerts', {});
  assert.deepEqual(out.low_stock.items.map(i => i.name), ['Low', 'Edge']);
  assert.deepEqual(out.out_of_stock.items.map(i => i.name), ['Gone']);
  assert.deepEqual(out.expired.items.map(i => i.name), ['Old']);
  assert.deepEqual(out.expiring_within_2_days.items.map(i => i.name), ['Soon']);
});

test('a cashier only sees their own shifts', async () => {
  const { runTool } = await load('tools.mjs');
  const db = fakeDb({ cashier_shifts: [
    { business_id: BIZ, cashier_id: 'me', terminal_id: 'Counter 1', status: 'open', opening_cash: 100, opened_at: '2026-11-05' },
    { business_id: BIZ, cashier_id: 'someone-else', terminal_id: 'Counter 2', status: 'open', opening_cash: 900, opened_at: '2026-11-05' }] });
  const mine = await runTool(db, { businessId: BIZ, userId: 'me', role: 'cashier', timeZone: 'UTC', now: NOW }, 'list_shifts', {});
  assert.equal(mine.count, 1);
  assert.equal(mine.shifts[0].opening_cash, 100);
  const all = await runTool(db, { businessId: BIZ, userId: 'boss', role: 'owner', timeZone: 'UTC', now: NOW }, 'list_shifts', {});
  assert.equal(all.count, 2);
});

test('profit summary uses cost prices, flags missing ones, and says expenses are excluded', async () => {
  const { runTool } = await load('tools.mjs');
  const db = fakeDb({
    invoices: [{ business_id: BIZ, status: 'paid', invoice_date: '2026-11-05', total: 300, invoice_items: [{ product_id: 'a', product_name: 'A', quantity: 2 }, { product_id: 'b', product_name: 'B', quantity: 1 }] }],
    returns: []
  }, { get_business_product_costs: () => [{ product_id: 'a', purchase_price: 40 }] });
  const out = await runTool(db, { businessId: BIZ, userId: 'u', role: 'manager', timeZone: 'UTC', now: NOW }, 'get_profit_summary', { period: 'today' });
  assert.equal(out.cost_of_goods_sold, 80);
  assert.equal(out.gross_profit_estimate, 220);
  assert.deepEqual(out.items_without_cost_price, ['B']);
  assert.equal(out.expenses_included, false);
});

test('tool failures are reported as errors, not thrown', async () => {
  const { runTool } = await load('tools.mjs');
  const db = { from() { throw new Error('boom'); } };
  const out = await runTool(db, { businessId: BIZ, userId: 'u', role: 'owner', timeZone: 'UTC', now: NOW }, 'get_stock_alerts', {});
  assert.match(out.error, /Could not retrieve/);
});

test('every policy tool has a handler and every page has knowledge', async () => {
  const { TOOLS } = await load('policy.mjs');
  const { TOOL_HANDLER_NAMES } = await load('tools.mjs');
  const { KNOWLEDGE, PAGES } = await load('knowledge.mjs');
  assert.deepEqual(TOOLS.map(t => t.name).sort(), [...TOOL_HANDLER_NAMES].sort());
  for (const title of Object.values(PAGES)) assert.ok(KNOWLEDGE.includes(title), `knowledge missing ${title}`);
});
