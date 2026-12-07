/* UI regression tests: Return History confirm action for employees (cashier), owner/manager unchanged,
   duplicate-click protection, correct RPC arguments, no duplicate client audit row. The database enforces the
   real permission (see return-confirmation.db.test.cjs); these tests cover the client behaviour. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'js/operations.js'), 'utf8');

function harness({ role, user = { id: 'u1' }, returns = [], rpc, confirmAnswer = true } = {}) {
  const state = { returns, audit: [], invoices: [], offline_outbox: [] };
  const toasts = [], rpcCalls = [], auditInserts = [];
  const panel = { innerHTML: '', dataset: {}, querySelectorAll: () => [], querySelector: () => null, contains: () => false };
  const client = {
    rpc: async (name, args) => { rpcCalls.push({ name, args }); return rpc ? rpc(name, args) : { data: { status: 'refunded', refunded_at: '2026-11-18T08:00:00Z' }, error: null }; },
    from: table => ({ insert: row => { auditInserts.push({ table, row }); return Promise.resolve({ error: null }); } })
  };
  let refreshed = 0, confirmCalls = 0;
  const ctx = {
    Cloud: { user, role, businessId: 'biz-1', client, refreshBusinessProducts: async () => { refreshed++; } },
    Storage: { getAll: k => state[k] || [], replaceLocal: (k, v) => { state[k] = v; return true; }, set: (k, v) => { state[k] = v; }, get: () => null },
    Utils: { toast: (message, type) => toasts.push({ message, type }), sortInvoicesNewestFirst: l => l, escapeHtml: s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])), formatCurrency: n => String(n) },
    EasyBillDomain: {}, console: { warn() {} }, confirm: () => { confirmCalls++; return confirmAnswer; },
    Icons: new Proxy({}, { get: () => () => {} }),
    document: { getElementById: id => id === 'ops-panel' ? panel : null, querySelectorAll: () => [], activeElement: null },
    CSS: { escape: s => s }, setTimeout, Promise, Set, Date, Number, String, Array, Object, Math, JSON
  };
  const ops = vm.runInNewContext(`${source}\nOperations;`, ctx);
  ops.ensureFreshInvoices = () => {}; ops.draftFocusInfo = () => null; ops.restoreDraft = () => {}; ops.restoreDraftFocus = () => {};
  ops.currentTab = 'returns';
  return { ops, state, toasts, rpcCalls, auditInserts, panel, get refreshed() { return refreshed; }, get confirmCalls() { return confirmCalls; } };
}
const pending = { id: 'ret-1', invoiceNumber: 'INV-1', productName: 'Widget', quantity: 2, amount: 400, method: 'cash', status: 'requested', reason: 'x', createdAt: '2026-11-18T07:00:00Z' };
const done = { ...pending, id: 'ret-2', status: 'refunded' };
const rejected = { ...pending, id: 'ret-3', status: 'rejected' };

function render(h) { h.ops.show('returns'); return h.panel.innerHTML; }

for (const role of ['cashier', 'manager', 'owner']) {
  test(`Return History shows "Confirm refund" for pending returns only (${role})`, () => {
    const html = render(harness({ role, returns: [pending, done, rejected] }));
    assert.match(html, /confirmReturnRefund\('ret-1'\)/, 'pending return has the action');
    assert.doesNotMatch(html, /confirmReturnRefund\('ret-2'\)/, 'refunded return has no action');
    assert.doesNotMatch(html, /confirmReturnRefund\('ret-3'\)/, 'rejected return has no action');
  });
}

test('employee record form no longer says a manager must confirm; "already paid" checkbox is unchanged (owner/manager only)', () => {
  const emp = render(harness({ role: 'cashier', returns: [] }));
  assert.match(emp, /Confirm the refund from Return History after it has been paid\./);
  assert.doesNotMatch(emp, /A manager must confirm/);
  assert.doesNotMatch(emp, /name="refundCompleted"/);
  assert.match(render(harness({ role: 'owner', returns: [] })), /name="refundCompleted"/);
});

test('employee confirmation calls the existing RPC with p_refund_confirmed=true for their business and updates the row', async () => {
  const h = harness({ role: 'cashier', returns: [{ ...pending }] });
  await h.ops.confirmReturnRefund('ret-1');
  assert.deepEqual(JSON.parse(JSON.stringify(h.rpcCalls)), [{ name: 'approve_invoice_return', args: { p_business_id: 'biz-1', p_return_id: 'ret-1', p_refund_confirmed: true } }]);
  assert.equal(h.state.returns[0].status, 'refunded');
  assert.equal(h.state.returns[0].refundedAt, '2026-11-18T08:00:00Z');
  assert.equal(h.refreshed, 1, 'stock is re-read after the server restored it');
  assert.equal(h.confirmCalls, 0, 'no browser confirm() popup');
  assert.equal(h.toasts.length, 0, 'no toast on success; the status change is the feedback');
  assert.doesNotMatch(h.panel.innerHTML, /confirmReturnRefund\('ret-1'\)/, 'button is gone once refunded');
  assert.match(h.panel.innerHTML, /<span>refunded<\/span>/);
});

test('owner confirmation behaves as before (same RPC, same arguments)', async () => {
  const h = harness({ role: 'owner', returns: [{ ...pending }] });
  await h.ops.confirmReturnRefund('ret-1');
  assert.deepEqual(h.rpcCalls.map(c => [c.name, c.args.p_refund_confirmed]), [['approve_invoice_return', true]]);
  assert.equal(h.state.returns[0].status, 'refunded');
});

test('double-click / rapid repeat sends only one request; an already refunded return sends none', async () => {
  const h = harness({ role: 'cashier', returns: [{ ...pending }] });
  await Promise.all([h.ops.confirmReturnRefund('ret-1'), h.ops.confirmReturnRefund('ret-1')]);
  assert.equal(h.rpcCalls.length, 1);
  await h.ops.confirmReturnRefund('ret-1');           // row is now refunded locally
  assert.equal(h.rpcCalls.length, 1);
  const h2 = harness({ role: 'cashier', returns: [{ ...done }] });
  await h2.ops.confirmReturnRefund('ret-2');
  assert.equal(h2.rpcCalls.length, 0);
});

test('a server refusal is shown inline next to the return (no toast), the button returns and a retry works', async () => {
  let n = 0;
  const h = harness({ role: 'cashier', returns: [{ ...pending }], rpc: () => (++n === 1 ? { data: null, error: { message: 'Return request not found' } } : { data: { status: 'refunded', refunded_at: 'z' }, error: null }) });
  await h.ops.confirmReturnRefund('ret-1');
  assert.equal(h.state.returns[0].status, 'requested');
  assert.equal(h.toasts.length, 0);
  assert.match(h.panel.innerHTML, /<small class="return-inline-error" role="alert">Refund confirmation failed: Return request not found<\/small>/);
  assert.match(h.panel.innerHTML, /confirmReturnRefund\('ret-1'\)[^>]*>Confirm refund</, 'button is enabled again');
  assert.doesNotMatch(h.panel.innerHTML, /return-status-action[^>]*disabled/);
  await h.ops.confirmReturnRefund('ret-1');
  assert.equal(h.state.returns[0].status, 'refunded');
  assert.doesNotMatch(h.panel.innerHTML, /return-inline-error/, 'error cleared after success');
});

test('while the request runs the button is disabled with a loading label; a second click is ignored', async () => {
  let release; const gate = new Promise(r => { release = r; });
  const h = harness({ role: 'owner', returns: [{ ...pending }], rpc: async () => { await gate; return { data: { status: 'refunded', refunded_at: 'z' }, error: null }; } });
  const first = h.ops.confirmReturnRefund('ret-1');
  assert.match(h.panel.innerHTML, /class="btn btn-secondary return-status-action is-loading" disabled aria-busy="true"[^>]*>Confirming…</);
  await h.ops.confirmReturnRefund('ret-1');
  assert.equal(h.rpcCalls.length, 1);
  release(); await first;
  assert.equal(h.state.returns[0].status, 'refunded');
  assert.doesNotMatch(h.panel.innerHTML, /is-loading/);
});

test('NO native confirm() popup is used by Confirm refund, for owner, manager or employee', async () => {
  for (const role of ['owner', 'manager', 'cashier']) {
    const h = harness({ role, returns: [{ ...pending }], confirmAnswer: false });   // would have blocked the old flow
    await h.ops.confirmReturnRefund('ret-1');
    assert.equal(h.confirmCalls, 0, role);
    assert.equal(h.rpcCalls.length, 1, role);
    assert.equal(h.state.returns[0].status, 'refunded', role);
  }
  const fn = source.slice(source.indexOf('async confirmReturnRefund'), source.indexOf('async confirmReturnRefund') + 1800).split('\n  },')[0];
  assert.doesNotMatch(fn, /\bconfirm\s*\(/);
  assert.doesNotMatch(fn, /Utils\.toast/, 'no toast/alert from this action');
});

test('unknown role is stopped client-side with an inline message (UX only; the database also refuses)', async () => {
  const h = harness({ role: 'viewer', returns: [{ ...pending }] });
  await h.ops.confirmReturnRefund('ret-1');
  assert.equal(h.rpcCalls.length, 0);
  assert.equal(h.toasts.length, 0);
  assert.match(h.ops.returnUi['ret-1'].error, /permission/);
});

test('the server writes the refund-confirmation audit row, so the client does not insert a second one', async () => {
  const h = harness({ role: 'cashier', returns: [{ ...pending }] });
  await h.ops.confirmReturnRefund('ret-1');
  assert.equal(h.auditInserts.length, 0, 'no duplicate cloud audit insert from the browser');
  assert.equal(h.state.audit.length, 1, 'local activity list still records it');
  assert.equal(h.state.audit[0].role, 'cashier');
});

test('approving without a refund (approveReturn) stays owner/manager only on the client too', async () => {
  const h = harness({ role: 'cashier', returns: [{ ...pending }] });
  await h.ops.approveReturn('ret-1');
  assert.equal(h.rpcCalls.length, 0);
  assert.match(h.toasts.at(-1).message, /owner or manager/);
});

test('success is shown as a small inline message (no toast, no popup)', async () => {
  const h = harness({ role: 'cashier', returns: [{ ...pending }] });
  await h.ops.confirmReturnRefund('ret-1');
  assert.match(h.panel.innerHTML, /<small class="return-inline-success" role="status">Refund confirmed\.<\/small>/);
  assert.equal(h.toasts.length, 0);
  assert.equal(h.confirmCalls, 0);
});

test('an employee who gets the legacy "Manager permission required" is told the database migration is missing; other roles/errors are shown as-is', async () => {
  const legacy = () => ({ data: null, error: { message: 'Manager permission required' } });
  const emp = harness({ role: 'cashier', returns: [{ ...pending }], rpc: legacy });
  await emp.ops.confirmReturnRefund('ret-1');
  assert.match(emp.panel.innerHTML, /20261118_03_employee_return_confirmation\.sql/);
  assert.equal(emp.state.returns[0].status, 'requested');
  const own = harness({ role: 'owner', returns: [{ ...pending }], rpc: legacy });
  await own.ops.confirmReturnRefund('ret-1');
  assert.doesNotMatch(own.panel.innerHTML, /20261118_03/);
  assert.match(own.panel.innerHTML, /Refund confirmation failed: Manager permission required/);
});
