/* Regression tests: unfinished POS bills are never lost.
   - No X / delete control on Open Bill cards and no closeBill() operation anywhere.
   - Items, quantities, customer, payment choices survive switching bills, navigation and a page refresh.
   - Cancelled checkout and failed payment keep the bill intact.
   - A bill leaves Open bills only after the sale (invoice) was saved; numbering stays sequential. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const posSource = fs.readFileSync(path.join(root, 'js/pos.js'), 'utf8');
const EasyBillDomain = require('../js/domain.js');

const clone = value => JSON.parse(JSON.stringify(value));

/* ---------- fake device storage (survives "page refreshes" because tests re-use the same store) ---------- */
function createStore(seed = {}) {
  const data = new Map(Object.entries(clone(seed)));
  const store = {
    data, failWrites: false, writes: 0,
    get(key) { return data.has(key) ? clone(data.get(key)) : null; },
    set(key, value) { if (store.failWrites) return false; store.writes += 1; data.set(key, clone(value)); return true; },
    getAll(key) { const v = data.get(key); return Array.isArray(v) ? clone(v) : []; },
    getById(key, id) { return this.getAll(key).find(x => x.id === id) || null; },
    add(key, item) { const list = this.getAll(key); list.unshift(item); data.set(key, list); return clone(item); },
    update(key, id, updates) { data.set(key, this.getAll(key).map(x => x.id === id ? { ...x, ...updates } : x)); },
    replaceLocal(key, items) { data.set(key, clone(items)); return true; },
    isAvailable() { return true; }
  };
  return store;
}

const PRODUCTS = [
  { id: 'p1', name: 'Pen', price: 10, gstRate: 0, stock: 100, trackStock: true, unit: 'pcs' },
  { id: 'p2', name: 'Book', price: 50, gstRate: 12, stock: 100, trackStock: true, unit: 'pcs' }
];
const CUSTOMERS = [{ id: 'c1', name: 'Asha', phone: '9000000001' }, { id: 'c2', name: 'Ravi', phone: '9000000002' }];

/* One "browser session". Pass the same `store` (and `server`) to simulate a page refresh. */
function createSession({ store = createStore({ products: PRODUCTS, customers: CUSTOMERS }), cloud = null, server = null, confirm = true, operations = null } = {}) {
  const toasts = [], confirms = [], elements = {}, page = { innerHTML: '' };
  let confirmResult = confirm;
  const srv = server || { counter: 0, saveInvoice: async invoice => ({ ...invoice, invoiceNumber: `INV-${++srv.counter}` }), saved: [] };
  const cloudCtx = cloud ? {
    user: { id: 'u1' }, role: 'cashier', businessId: 'b1', friendlyError: e => e.message,
    saveInvoice: async invoice => { const saved = await srv.saveInvoice(invoice); srv.saved.push(saved); return saved; },
    client: {
      rpc: async name => (name === 'next_pos_bill_number' ? { data: (srv.billCounter = (srv.billCounter || 0) + 1), error: null } : { data: null, error: null }),
      from() { const q = { select: () => q, eq: () => q, order: () => q, limit: () => q, maybeSingle: async () => srv.shiftResult || { data: null, error: null } }; return q; }
    },
    ...cloud
  } : { user: null };
  const ctx = {
    document: {
      addEventListener() {},
      getElementById: id => (id === 'page-content' ? page : (elements[id] || null)),
      querySelectorAll: () => [], querySelector: () => null
    },
    window: operations ? { Operations: operations } : {}, ...(operations ? { Operations: operations } : {}),
    App: { currentView: 'pos', exitPOS() {} },
    Storage: store, Cloud: cloudCtx, EasyBillDomain, Icons: { renderAll() {} },
    ExportModule: { showPreview() {} },
    Utils: {
      toast: (m, t) => toasts.push({ m, t }),
      async confirm(title, message, options) { confirms.push({ title, message, options }); return confirmResult; },
      escapeHtml: s => String(s), formatCurrency: n => `₹${Number(n).toFixed(2)}`,
      generateInvoiceNumber: () => 'DRAFT', today: () => '2026-11-18', formatDate: d => String(d)
    },
    console
  };
  const pos = vm.runInNewContext(`${posSource}\nPOS;`, ctx);
  return { pos, store, srv, toasts, confirms, elements, page, setConfirm(v) { confirmResult = v; }, ctx };
}
/* A page refresh: brand-new POS object, same device storage and server. */
const refresh = old => { const s = createSession({ store: old.store, server: old.srv, cloud: old.ctx.Cloud.user ? {} : null }); s.pos.render = () => {}; s.pos.showOpenBills(); return s; };
const quiet = s => { s.pos.render = () => {}; return s; };

const view = pos => clone(pos.billSessions.map(b => ({ label: b.label, cart: b.cart, customerId: b.customerId, paymentMethod: b.paymentMethod })));
const labels = pos => clone(pos.billSessions.map(b => b.label));
const stored = (s, key = 'pos_open_bills:local') => (s.store.get(key) || { bills: [] }).bills;

/* Builds Bill 1 (2 pens, Asha), Bill 2 (1 book, Ravi, UPI), Bill 3 (empty) and leaves POS on the Open bills screen. */
async function threeBills(s) {
  const { pos } = s;
  await pos.addBill(); pos.addProduct('p1'); pos.addProduct('p1'); await pos.setCustomer('c1');
  await pos.addBill(); pos.addProduct('p2'); await pos.setCustomer('c2'); pos.setPaymentMethod('UPI');
  await pos.addBill();
  pos.openBillOverview();
}

/* ============================ 1. no delete control, no deletion API ============================ */
test('Open Bill cards render no X / close / delete control, but keep Open and New bill', async () => {
  const s = createSession();                       // real render()
  await s.pos.addBill(); await s.pos.addBill();
  s.pos.openBillOverview();
  const html = s.page.innerHTML;
  assert.match(html, /Open bills/);
  assert.match(html, /POS\.openBill\(0\)/); assert.match(html, /POS\.openBill\(1\)/);
  assert.match(html, /POS\.addBill\(\)/, 'New bill card still there');
  assert.ok(!/pos-bill-card-close/.test(html), 'no close button class');
  assert.ok(!/closeBill/.test(html), 'no close handler');
  assert.ok(!/data-lucide="x"/.test(html), 'no X icon');
  assert.ok(!/aria-label="Close /.test(html), 'no "Close <bill>" button');
});

test('there is no closeBill() operation to call, from the UI or the console', () => {
  const s = createSession();
  assert.equal(typeof s.pos.closeBill, 'undefined');
  assert.ok(!/closeBill\s*\(/.test(posSource.replace(/\/\/.*$/gm, '')), 'no closeBill code in pos.js (comments aside)');
  assert.ok(!/pos-bill-card-close/.test(posSource));
});

test('the only ways a bill can leave Open bills are completeBill (after a sale) and the confirmed reset', () => {
  const code = posSource.replace(/\/\/.*$/gm, '');
  const removers = [...code.matchAll(/this\.billSessions\s*(?:=\s*\[\s*\]|\.splice\()/g)];
  // clearOpenBills (reset) + completeBill (paid). `= []` in restoreBills' fallback / ensureBillSessions guard are initial loads.
  const spliced = code.match(/this\.billSessions\.splice\(/g) || [];
  assert.equal(spliced.length, 1, 'exactly one splice: completeBill');
  assert.ok(/completeBill\(billId\)[\s\S]*?this\.billSessions\.splice\(/.test(code));
  assert.ok(removers.length >= 1);
});

/* ============================ 2. creating + switching ============================ */
test('creating several bills numbers them 1, 2, 3 and keeps each one', async () => {
  const s = quiet(createSession()); await threeBills(s);
  assert.deepEqual(labels(s.pos), ['Bill 1', 'Bill 2', 'Bill 3']);
});

test('switching between bills preserves every item, quantity and customer detail', async () => {
  const s = quiet(createSession()); await threeBills(s);
  const before = view(s.pos);
  for (const order of [[0, 1, 2], [2, 1, 0], [1, 0, 2, 1]]) {
    for (const i of order) { s.pos.switchBill(i); s.pos.openBillOverview(); }
    assert.deepEqual(view(s.pos), before, `unchanged after visiting ${order}`);
  }
  s.pos.switchBill(0);
  assert.deepEqual(clone(s.pos.cart), [{ productId: 'p1', quantity: 2 }]);
  assert.equal(s.pos.customerId, 'c1');
  s.pos.switchBill(1);
  assert.deepEqual(clone(s.pos.cart), [{ productId: 'p2', quantity: 1 }]);
  assert.equal(s.pos.customerId, 'c2'); assert.equal(s.pos.paymentMethod, 'UPI');
});

test('navigating away from POS and back (Exit POS, then entering again) keeps every bill', async () => {
  const s = quiet(createSession()); await threeBills(s);
  const before = view(s.pos);
  s.pos.exit();                 // leave POS
  s.pos.showOpenBills();        // App.navigate('pos') entry point
  assert.deepEqual(view(s.pos), before);
});

/* ============================ 3. refresh ============================ */
test('a page refresh brings back all unfinished bills exactly as they were', async () => {
  const s = quiet(createSession()); await threeBills(s);
  const before = view(s.pos);
  const r = refresh(s);
  assert.deepEqual(view(r.pos), before);
  assert.equal(r.pos.showBillOverview, true, 'POS still opens on Open bills');
});

test('refreshing right after choosing a customer / payment method / loyalty / split amounts does not lose them', async () => {
  const s = quiet(createSession());
  await s.pos.addBill(); s.pos.addProduct('p2'); s.pos.addProduct('p2');
  s.pos.openBillOverview(); s.pos.openBill(0);

  await s.pos.setCustomer('c1');                         // nothing else happens afterwards
  let r = refresh(s); assert.equal(r.pos.billSessions[0].customerId, 'c1');

  s.pos.setPaymentMethod('Card');
  r = refresh(s); assert.equal(r.pos.billSessions[0].paymentMethod, 'Card');

  s.elements['pos-loyalty-points'] = { value: '7' }; s.pos.updateLoyaltyRedemption();
  r = refresh(s); assert.equal(r.pos.billSessions[0].loyaltyPointsToRedeem, 7);

  s.pos.paymentMethod = 'Split payment';
  Object.assign(s.elements, { 'split-cash': { value: '40' }, 'split-upi': { value: '60' }, 'split-card': { value: '0' }, 'split-bank': { value: '0' } });
  s.pos.savePaymentAllocations();
  r = refresh(s);
  assert.deepEqual(clone(r.pos.billSessions[0].paymentAllocations).map(a => [a.method, a.amount]), [['cash', 40], ['upi', 60], ['card', 0], ['bank_transfer', 0]]);
  assert.deepEqual(clone(r.pos.billSessions[0].cart), [{ productId: 'p2', quantity: 2 }], 'items intact');
});

test('quantity edits and item removal are saved straight away', async () => {
  const s = quiet(createSession());
  await s.pos.addBill(); s.pos.addProduct('p1'); s.pos.addProduct('p1'); s.pos.addProduct('p2');
  s.pos.changeQuantity('p1', 1);
  assert.deepEqual(clone(refresh(s).pos.billSessions[0].cart), [{ productId: 'p1', quantity: 3 }, { productId: 'p2', quantity: 1 }]);
});

/* ============================ 4. clearing a sale is confirmed ============================ */
test('F8 / Clear sale asks first; cancelling keeps every item, confirming empties the items but keeps the bill', async () => {
  const s = quiet(createSession());
  await s.pos.addBill(); s.pos.addProduct('p1'); s.pos.addProduct('p2');
  s.setConfirm(false);
  assert.equal(await s.pos.clearCart(), false);
  assert.equal(s.confirms.length, 1);
  assert.deepEqual(clone(refresh(s).pos.billSessions[0].cart).length, 2, 'items kept after cancel (even after refresh)');
  s.setConfirm(true);
  assert.equal(await s.pos.clearCart(), true);
  const r = refresh(s);
  assert.deepEqual(labels(r.pos), ['Bill 1'], 'the bill itself is still open');
  assert.deepEqual(clone(r.pos.billSessions[0].cart), []);
});

test('clearing an already empty sale needs no confirmation, and it is refused while a payment is saving', async () => {
  const s = quiet(createSession());
  await s.pos.addBill();
  assert.equal(await s.pos.clearCart(), false); assert.equal(s.confirms.length, 0);
  s.pos.addProduct('p1'); s.pos.checkoutInProgress = true;
  assert.equal(await s.pos.clearCart(), false);
  assert.equal(s.pos.cart.length, 1);
});

/* ============================ 5. cancelled checkout ============================ */
test('cancelled / abandoned checkout keeps the bill: invalid split payment, failed shift check, Esc and Exit while paying', async () => {
  // (a) payment details rejected before anything is saved
  let s = quiet(createSession({ cloud: {} })); await threeBills(s); s.pos.openBill(0);
  s.pos.paymentMethod = 'Split payment';           // split fields are empty -> checkout is stopped
  const before = view(s.pos);
  await s.pos.completeSale();
  assert.deepEqual(view(s.pos), before); assert.equal(s.srv.saved.length, 0);
  assert.equal(s.pos.showBillOverview, false, 'cashier stays on the bill');
  // (b) cashier shift cannot be verified
  s = quiet(createSession({ cloud: {} })); await threeBills(s); s.pos.openBill(0);
  s.srv.shiftResult = { data: null, error: { message: 'network down' } };
  const b2 = view(s.pos); await s.pos.completeSale();
  assert.deepEqual(view(s.pos), b2); assert.equal(s.srv.saved.length, 0);
  // (c) Esc / Exit POS while a payment is being saved are refused
  s.pos.checkoutInProgress = true;
  assert.equal(s.pos.handleEscape(), false); assert.equal(s.pos.exit(), false);
  assert.deepEqual(view(s.pos), b2);
  // and everything is still there after a refresh
  s.pos.checkoutInProgress = false;
  assert.deepEqual(view(refresh(s).pos), view(s.pos));
});

/* ============================ 6. failed payment ============================ */
test('failed payment (server rejects the sale) keeps the bill, its items, customer and number; retry then works', async () => {
  const s = quiet(createSession({ cloud: {} })); await threeBills(s); s.pos.openBill(0);
  const before = view(s.pos);
  s.srv.saveInvoice = async () => { throw Object.assign(new Error('Insufficient stock for Pen'), { code: 'P0001' }); };
  await s.pos.completeSale();
  assert.deepEqual(view(s.pos), before, 'bills untouched');
  assert.equal(s.pos.showBillOverview, false);
  assert.ok(s.toasts.some(t => t.t === 'error'), 'error shown');
  assert.equal(s.store.getAll('offline_outbox').length, 0, 'a server rejection is not queued as a sale');
  assert.equal(s.pos.checkoutInProgress, false, 'checkout is released so the cashier can retry');
  assert.deepEqual(view(refresh(s).pos), before, 'and after a refresh');
  // retry succeeds
  s.srv.saveInvoice = async invoice => ({ ...invoice, invoiceNumber: 'INV-OK' });
  await s.pos.completeSale();
  assert.deepEqual(labels(s.pos), ['Bill 2', 'Bill 3']);
});

test('a payment that fails because the app is offline is saved as a durable pending sale (existing offline queue) and the bill closes once', async () => {
  const s = quiet(createSession({ cloud: {} })); await threeBills(s); s.pos.openBill(0);
  s.srv.saveInvoice = async () => { throw new Error('Failed to fetch'); };
  await s.pos.completeSale();
  const outbox = s.store.getAll('offline_outbox');
  assert.equal(outbox.length, 1); assert.equal(outbox[0].status, 'pending');
  assert.equal(outbox[0].invoice.items.length, 1);
  assert.deepEqual(labels(s.pos), ['Bill 2', 'Bill 3'], 'the sale is queued, so the bill is not left open to be paid twice');
});

/* ============================ 7. successful payment ============================ */
test('successful payment removes only that bill, keeps the others exactly, and survives a refresh', async () => {
  const s = quiet(createSession({ cloud: {} })); await threeBills(s);
  const [bill1, bill2, bill3] = view(s.pos);
  s.pos.openBill(0);
  await s.pos.completeSale();
  assert.equal(s.srv.saved.length, 1);
  assert.equal(s.srv.saved[0].items.length, 1);
  assert.equal(s.pos.showBillOverview, true, 'back on Open bills');
  assert.deepEqual(view(s.pos), [bill2, bill3]);
  assert.deepEqual(view(refresh(s).pos), [bill2, bill3]);
  assert.equal(s.pos.cart.length, 1, 'working cart now shows the first remaining bill, not the paid one');
});

test('the bill is only removed after the invoice save succeeded (order of events)', async () => {
  const s = quiet(createSession({ cloud: {} })); await threeBills(s); s.pos.openBill(0);
  let billsWhileSaving = null;
  s.srv.saveInvoice = async invoice => { billsWhileSaving = labels(s.pos); return { ...invoice, invoiceNumber: 'INV-1' }; };
  await s.pos.completeSale();
  assert.deepEqual(billsWhileSaving, ['Bill 1', 'Bill 2', 'Bill 3'], 'bill still open while the sale is being saved');
  assert.deepEqual(labels(s.pos), ['Bill 2', 'Bill 3']);
});

test('local (no cloud) workspace: successful sale saves the invoice, updates stock and closes the bill', async () => {
  const s = quiet(createSession()); await threeBills(s); s.pos.openBill(0);
  await s.pos.completeSale();
  assert.equal(s.store.getAll('invoices').length, 1);
  assert.equal(s.store.getById('products', 'p1').stock, 98);
  assert.deepEqual(labels(s.pos), ['Bill 2', 'Bill 3']);
});

test('a loyalty bookkeeping error after the invoice is saved cannot leave the paid bill open (no double payment)', async () => {
  const operations = { recordLocalLoyaltyRedemption() { throw new Error('loyalty store broke'); }, awardLocalLoyalty() {} };
  const s = quiet(createSession({ operations })); await threeBills(s); s.pos.openBill(0);
  await assert.rejects(() => s.pos.completeSale(), /loyalty store broke/);
  assert.equal(s.store.getAll('invoices').length, 1, 'invoice was created');
  assert.deepEqual(labels(s.pos), ['Bill 2', 'Bill 3'], 'paid bill is gone');
  assert.deepEqual(labels(refresh(s).pos), ['Bill 2', 'Bill 3']);
});

/* ============================ 8. numbering + New bill ============================ */
test('creating another bill after a sale continues the sequence (no skip, no reuse); New bill works normally', async () => {
  const s = quiet(createSession()); await threeBills(s); s.pos.openBill(0);
  await s.pos.completeSale();                       // Bill 1 paid
  await s.pos.addBill();                            // -> Bill 4, not Bill 1 and not Bill 3
  assert.deepEqual(labels(s.pos), ['Bill 2', 'Bill 3', 'Bill 4']);
  assert.equal(s.pos.getActiveBill().label, 'Bill 4'); assert.equal(s.pos.cart.length, 0);
  assert.equal(s.pos.showBillOverview, false);
  const r = refresh(s); await r.pos.addBill();
  assert.deepEqual(labels(r.pos), ['Bill 2', 'Bill 3', 'Bill 4', 'Bill 5']);
});

test('numbering stays sequential across failed payments (a failed sale neither burns nor reuses a number)', async () => {
  const s = quiet(createSession({ cloud: {} }));
  await s.pos.addBill(); s.pos.addProduct('p1'); s.pos.openBillOverview(); s.pos.openBill(0);
  s.srv.saveInvoice = async () => { throw Object.assign(new Error('rejected'), { code: 'P0001' }); };
  await s.pos.completeSale(); await s.pos.completeSale();
  s.pos.openBillOverview(); await s.pos.addBill();
  assert.deepEqual(labels(s.pos), ['Bill 1', 'Bill 2']);
});

test('double-clicking New bill still creates one bill', async () => {
  const s = quiet(createSession());
  await Promise.all([s.pos.addBill(), s.pos.addBill()]);
  assert.equal(s.pos.billSessions.length, 1);
});

/* ============================ 9. persistence safety nets ============================ */
test('open bills are only ever saved under their own business, never over another business\'s bills', async () => {
  const s = quiet(createSession({ cloud: {} }));
  s.pos.showOpenBills();                       // POS always enters through Open bills, which loads this business's bills
  await s.pos.addBill(); s.pos.addProduct('p1');
  const keyB1 = 'pos_open_bills:b1';
  assert.equal(stored(s, keyB1).length, 1);
  // sign-in as another business on the same page: the stale in-memory bills must not be written to its key
  s.ctx.Cloud.businessId = 'b2';
  s.pos.persistBills();
  assert.equal(s.store.get('pos_open_bills:b2'), null);
  assert.equal(stored(s, keyB1).length, 1, 'first business\'s bills untouched');
  s.pos.showOpenBills();                       // entering POS loads the right business
  assert.equal(s.pos.billSessions.length, 0);
  s.ctx.Cloud.businessId = 'b1'; s.pos.showOpenBills();
  assert.deepEqual(clone(s.pos.billSessions[0].cart), [{ productId: 'p1', quantity: 1 }], 'back on b1: bill restored');
});

test('if the device cannot save open bills the cashier is told (once), instead of failing silently', async () => {
  const s = quiet(createSession());
  s.store.failWrites = true;
  await s.pos.addBill(); s.pos.addProduct('p1'); s.pos.addProduct('p1');
  const warnings = s.toasts.filter(t => /could not be saved on this device/.test(t.m));
  assert.equal(warnings.length, 1);
  s.store.failWrites = false; s.pos.addProduct('p1');       // saves again
  assert.equal(stored(s).length, 1);
});

/* ============================ 10. existing explicit reset stays as it was ============================ */
test('Reset Bill Number is still the one confirmed way to clear open bills, and cancelling it keeps them', async () => {
  const s = quiet(createSession()); await threeBills(s);
  s.setConfirm(false);
  assert.equal(await s.pos.resetBillNumber(), false);
  assert.equal(s.pos.billSessions.length, 3);
  assert.equal(s.confirms[0].options.confirmLabel, 'Reset and clear open bills');
  assert.match(s.confirms[0].message, /3 right now/);
});

/* ============================ 11. everything together ============================ */
test('end to end: unfinished bills are never lost across switching, refresh, failed and successful payments', async () => {
  let s = quiet(createSession({ cloud: {} })); await threeBills(s);
  const [b1, b2, b3] = view(s.pos);
  s = refresh(s);                                                    // refresh
  s.pos.openBill(1); s.pos.openBillOverview(); s.pos.openBill(2);    // switch around
  s.pos.openBillOverview();
  s = refresh(s);                                                    // refresh again
  s.pos.openBill(1);
  s.srv.saveInvoice = async () => { throw Object.assign(new Error('declined'), { code: 'P0001' }); };
  await s.pos.completeSale();                                        // failed payment on Bill 2
  assert.deepEqual(view(s.pos), [b1, b2, b3]);
  s = refresh(s); s.pos.openBill(1);
  s.srv.saveInvoice = async invoice => ({ ...invoice, invoiceNumber: 'INV-9' });
  await s.pos.completeSale();                                        // Bill 2 paid
  assert.deepEqual(view(s.pos), [b1, b3]);
  await s.pos.addBill();                                             // New bill -> Bill 4 (database counter continues)
  s = refresh(s);
  assert.deepEqual(labels(s.pos).slice(0, 2), ['Bill 1', 'Bill 3']);
  assert.deepEqual(view(s.pos).slice(0, 2), [b1, b3], 'untouched bills identical after everything');
});

/* ============================ 12. copies ============================ */
test('root, www and Android copies of pos.js are identical', () => {
  const base = fs.readFileSync(path.join(root, 'js/pos.js'), 'utf8');
  assert.equal(fs.readFileSync(path.join(root, 'www/js/pos.js'), 'utf8'), base);
  assert.equal(fs.readFileSync(path.join(root, 'android/app/src/main/assets/public/js/pos.js'), 'utf8'), base);
});
