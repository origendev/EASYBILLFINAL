const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const read = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const source = read('js/reports.js') + '\n' + read('js/pos.js') + '\nPOS;';
const day = '2026-12-10';
function setup(data = {}) {
  let keydown; let modal = false;
  const elements = {};
  const ctx = { Storage: { getAll: key => data[key] || [] }, App: { currentView: 'pos' },
    document: { addEventListener: (name, fn) => { if (name === 'keydown') keydown = fn; },
      getElementById: id => elements[id] || null, querySelector: () => modal ? {} : null },
    Utils: { formatCurrency: n => `₹${n.toFixed(2)}` }, console };
  const pos = vm.runInNewContext(source, ctx);
  pos.businessDateLocal = () => day;
  return { pos, elements, key: (key, repeat = false) => keydown({ key, repeat, preventDefault() {} }), setModal: v => { modal = v; } };
}
const paid = { id: 'a', status: 'paid', invoiceDate: day, grandTotal: 118, totalGst: 18, items: [{ quantity: 2 }] };
test('overview summary excludes unpaid, cancelled, pending and older invoices, deduplicates, and subtracts net refunds', () => {
  const { pos } = setup({ invoices: [paid, paid, { ...paid, id: 'b', status: 'complete', items: [{quantity: 3}] },
    { ...paid, id: 'c', status: 'cancelled' }, { ...paid, id: 'd', status: 'offline-pending' },
    { ...paid, id: 'e', status: 'unpaid' }, { ...paid, id: 'f', invoiceDate: '2026-12-09' }],
    returns: [{ status: 'refunded', refundedAt: day, amount: 59, taxAmount: 9 }] });
  const s = pos.getOverviewSummary();
  assert.equal(s.sales, 150); assert.equal(s.bills, 2); assert.equal(s.items, 5); assert.equal(s.pending, 1);
});
test('overview summary displays unavailable instead of inventing missing tax or quantities', () => {
  const { pos } = setup({ invoices: [{ ...paid, totalGst: null, items: [] }] });
  assert.equal(pos.getOverviewSummary().sales, null); assert.equal(pos.getOverviewSummary().items, null);
  assert.equal(pos.overviewSummaryValues().sales, 'Unavailable');
});
test('summary refresh only updates metric text, and not active checkout', () => {
  const data = { invoices: [paid] }; const { pos, elements } = setup(data);
  for (const key of ['sales','bills','items','pending']) elements[`pos-summary-${key}`] = {textContent: ''};
  pos.refreshOverviewSummary(); assert.equal(elements['pos-summary-sales'].textContent, '₹100.00');
  data.invoices.push({ ...paid, id: 'b' }); pos.refreshOverviewSummary(); assert.equal(elements['pos-summary-bills'].textContent, '2');
  pos.showBillOverview = false; data.invoices = []; pos.refreshOverviewSummary(); assert.equal(elements['pos-summary-bills'].textContent, '2');
});
test('F2 starts a bill only on overview; ignores repeat/modal; F4 and F8 cannot act on unopened bills', () => {
  const { pos, key, setModal, elements } = setup(); let adds = 0, focus = 0, checkout = 0, clear = 0;
  pos.addBill = () => adds++; pos.completeSale = () => checkout++; pos.clearCart = () => clear++; pos.cart = [{}];
  key('F2'); key('F2', true); setModal(true); key('F2'); setModal(false); key('F4'); key('F8');
  assert.equal(adds, 1); assert.equal(checkout, 0); assert.equal(clear, 0);
  pos.showBillOverview = false; elements['pos-barcode-input'] = {focus: () => focus++};
  key('F2'); key('F4'); key('F8'); assert.equal(focus, 1); assert.equal(checkout, 1); assert.equal(clear, 1);
});
