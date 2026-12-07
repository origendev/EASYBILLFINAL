const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../js/pos.js'), 'utf8');

function createStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    get(key) { return data.has(key) ? JSON.parse(JSON.stringify(data.get(key))) : null; },
    set(key, value) { data.set(key, JSON.parse(JSON.stringify(value))); return true; }
  };
}

function createPOS({ storage = createStorage(), cloud, confirmation = true } = {}) {
  const notifications = [];
  const calls = { exit: [], confirm: [] };
  let confirmResult = confirmation;
  const context = {
    document: {
      addEventListener() {},
      getElementById() { return null; },
      querySelectorAll() { return []; },
      querySelector() { return null; }
    },
    App: { currentView: 'pos', exitPOS() { calls.exit.push(true); } },
    Storage: storage,
    Utils: {
      toast(message) { notifications.push(message); },
      async confirm(title, message, options) { calls.confirm.push({ title, message, options }); return confirmResult; }
    }
  };
  if (cloud) context.Cloud = cloud;
  const pos = vm.runInNewContext(`${source}\nPOS;`, context);
  pos.render = () => {};
  return {
    pos,
    storage,
    notifications,
    calls,
    setConfirmation(value) { confirmResult = value; }
  };
}

const labels = pos => JSON.parse(JSON.stringify(pos.billSessions.map(bill => bill.label)));

test('POS starts with no open bills and has no limit on how many can be open', async () => {
  const { pos } = createPOS();
  pos.ensureBillSessions();
  assert.equal(pos.billSessions.length, 0);

  for (let i = 0; i < 25; i += 1) assert.equal(await pos.addBill(), true);
  assert.equal(pos.billSessions.length, 25);
  assert.equal(labels(pos)[0], 'Bill 1');
  assert.equal(labels(pos)[24], 'Bill 25');
});

test('completed bills leave Open bills and numbering continues (1-4 done -> next is Bill 5)', async () => {
  const { pos } = createPOS();
  for (let n = 1; n <= 4; n += 1) {
    await pos.addBill();
    assert.equal(pos.getActiveBill().label, `Bill ${n}`);
    pos.completeBill(pos.getActiveBill().id);
    assert.equal(pos.billSessions.length, 0);
    assert.equal(pos.showBillOverview, true);
  }
  await pos.addBill();
  assert.equal(pos.getActiveBill().label, 'Bill 5');
});

test('completing one bill leaves the other open bills untouched', async () => {
  const { pos } = createPOS();
  await pos.addBill(); pos.cart = [{ productId: 'a', quantity: 1 }];
  await pos.addBill(); pos.cart = [{ productId: 'b', quantity: 2 }];
  await pos.addBill();
  assert.deepEqual(labels(pos), ['Bill 1', 'Bill 2', 'Bill 3']);
  pos.switchBill(0);
  pos.completeBill(pos.getActiveBill().id);
  assert.deepEqual(labels(pos), ['Bill 2', 'Bill 3']);
  assert.deepEqual(JSON.parse(JSON.stringify(pos.billSessions[0].cart)), [{ productId: 'b', quantity: 2 }]);
});

test('completing bills never frees their numbers', async () => {
  const { pos } = createPOS();
  await pos.addBill(); await pos.addBill(); await pos.addBill();
  pos.completeBill(pos.billSessions[2].id);
  pos.completeBill(pos.billSessions[1].id);
  pos.completeBill(pos.billSessions[0].id);
  assert.equal(pos.billSessions.length, 0);
  await pos.addBill();
  assert.equal(pos.getActiveBill().label, 'Bill 4');
});

test('numbering and open bills survive a restart (stored, not just in memory)', async () => {
  const storage = createStorage();
  const first = createPOS({ storage }).pos;
  await first.addBill(); await first.addBill();
  first.completeBill(first.billSessions[0].id);
  const restarted = createPOS({ storage }).pos;
  restarted.restoreBills();
  assert.deepEqual(labels(restarted), ['Bill 2']);
  await restarted.addBill();
  assert.equal(restarted.getActiveBill().label, 'Bill 3');
});

test('numbering restarts from Bill 1 on a new business day and old counters are not reused', async () => {
  const storage = createStorage({ 'pos_bill_counter:local': { date: '2000-01-01', last: 41 } });
  const { pos } = createPOS({ storage });
  await pos.addBill();
  assert.equal(pos.getActiveBill().label, 'Bill 1');
  assert.equal(storage.get('pos_bill_counter:local').date, pos.businessDateLocal());
  await pos.addBill();
  assert.equal(pos.getActiveBill().label, 'Bill 2');
});

test('a new bill never gets the same name as a bill that is still open', async () => {
  const { pos, storage } = createPOS();
  await pos.addBill(); // Bill 1 stays open
  storage.set('pos_bill_counter:local', { date: pos.businessDateLocal(), last: 0 }); // as after a reset
  await pos.addBill();
  assert.deepEqual(labels(pos), ['Bill 1', 'Bill 2']);
});

test('double-clicking New bill creates only one bill', async () => {
  const { pos } = createPOS();
  const results = await Promise.all([pos.addBill(), pos.addBill(), pos.addBill()]);
  assert.deepEqual(results, [true, false, false]);
  assert.equal(pos.billSessions.length, 1);
});

test('Owner/local user can reset the bill number after confirming; invoices are not touched', async () => {
  const { pos, storage, calls } = createPOS();
  await pos.addBill(); await pos.addBill();
  pos.completeBill(pos.billSessions[0].id); pos.completeBill(pos.billSessions[0].id);
  assert.equal(await pos.resetBillNumber(), true);
  assert.match(calls.confirm[0].message, /open\/draft bills/);
  assert.match(calls.confirm[0].message, /start from Bill 1/);
  assert.match(calls.confirm[0].message, /not changed or deleted/);
  assert.equal(storage.get('pos_bill_counter:local').last, 0);
  await pos.addBill();
  assert.equal(pos.getActiveBill().label, 'Bill 1');
});

test('cancelling the reset confirmation changes nothing', async () => {
  const { pos, storage } = createPOS({ confirmation: false });
  await pos.addBill(); pos.completeBill(pos.billSessions[0].id);
  assert.equal(await pos.resetBillNumber(), false);
  assert.equal(storage.get('pos_bill_counter:local').last, 1);
});

test('a signed-in user with no business role cannot reset, even by calling the operation directly', async () => {
  const rpcCalls = [];
  const cloud = { user: { id: 'u' }, role: '', businessId: 'b1', client: { rpc: async name => { rpcCalls.push(name); return { data: 0, error: null }; } } };
  const { pos, calls, notifications } = createPOS({ cloud });
  assert.equal(pos.canResetBillNumber(), false);
  assert.equal(await pos.resetBillNumber(), false);
  assert.equal(calls.confirm.length, 0);
  assert.equal(rpcCalls.length, 0);
  assert.match(notifications.at(-1), /do not have permission/);
});

test('cloud numbering uses the database counter and owner reset calls the owner-only function', async () => {
  const rpcCalls = [];
  let counter = 0;
  const cloud = { user: { id: 'u' }, role: 'owner', businessId: 'b1', client: { rpc: async (name, args) => {
    rpcCalls.push([name, args.p_business_id]);
    if (name === 'next_pos_bill_number') { counter += 1; return { data: counter, error: null }; }
    if (name === 'reset_pos_bill_number') { counter = 0; return { data: 0, error: null }; }
    return { data: null, error: { message: 'unknown' } };
  } } };
  const { pos } = createPOS({ cloud });
  assert.equal(pos.canResetBillNumber(), true);
  await pos.addBill(); await pos.addBill();
  assert.deepEqual(labels(pos), ['Bill 1', 'Bill 2']);
  pos.completeBill(pos.billSessions[0].id); pos.completeBill(pos.billSessions[0].id);
  assert.equal(await pos.resetBillNumber(), true);
  await pos.addBill();
  assert.equal(pos.getActiveBill().label, 'Bill 1');
  assert.deepEqual(JSON.parse(JSON.stringify(rpcCalls.map(call => call[0]))), ['next_pos_bill_number', 'next_pos_bill_number', 'reset_pos_bill_number', 'next_pos_bill_number']);
  assert.ok(rpcCalls.every(call => call[1] === 'b1'));
});

test('if the database counter is unavailable, numbering falls back to this device instead of failing', async () => {
  const cloud = { user: { id: 'u' }, role: 'cashier', businessId: 'b1', client: { rpc: async () => ({ data: null, error: { message: 'Could not find the function public.next_pos_bill_number in the schema cache', code: 'PGRST202' } }) } };
  const { pos, notifications } = createPOS({ cloud });
  await pos.addBill(); await pos.addBill();
  assert.deepEqual(labels(pos), ['Bill 1', 'Bill 2']);
  assert.equal(notifications.filter(message => /counted on this device/.test(message)).length, 1);
});

test('a failed reset (function missing) reports it and does not pretend to reset', async () => {
  const cloud = { user: { id: 'u' }, role: 'owner', businessId: 'b1', friendlyError: e => e.message, client: { rpc: async () => ({ data: null, error: { message: 'Could not find the function public.reset_pos_bill_number in the schema cache' } }) } };
  const { pos, notifications } = createPOS({ cloud });
  assert.equal(await pos.resetBillNumber(), false);
  assert.match(notifications.at(-1), /20261101_pos_bill_numbering\.sql/);
});

test('only connectivity problems are queued offline; server rejections keep the bill open', () => {
  const { pos } = createPOS();
  assert.equal(pos.isOfflineLike(new TypeError('Failed to fetch')), true);
  assert.equal(pos.isOfflineLike({ message: 'Network request failed' }), true);
  assert.equal(pos.isOfflineLike({ code: 'P0001', message: 'Insufficient stock for Widget' }), false);
  assert.equal(pos.isOfflineLike({ code: '42501', message: 'permission denied' }), false);
});

test('repeated checkout clicks start only one sale', async () => {
  const { pos } = createPOS();
  await pos.addBill();
  pos.cart = [{ productId: 'a', quantity: 1 }];
  let started = 0;
  pos._runCompleteSale = async () => { started += 1; await new Promise(resolve => setTimeout(resolve, 20)); };
  await Promise.all([pos.completeSale(), pos.completeSale(), pos.completeSale()]);
  assert.equal(started, 1);
  assert.equal(pos.checkoutInProgress, false);
});

test('Exit POS is refused while a payment is being saved and works otherwise', async () => {
  const { pos, calls, notifications } = createPOS();
  await pos.addBill();
  pos.checkoutInProgress = true;
  assert.equal(pos.exit(), false);
  assert.equal(calls.exit.length, 0);
  assert.match(notifications.at(-1), /Payment is in progress/);
  pos.checkoutInProgress = false;
  assert.equal(pos.exit(), true);
  assert.equal(calls.exit.length, 1);
  assert.equal(pos.billSessions.length, 1, 'leaving POS keeps the open bill');
});

test('switching bills keeps cart, customer, payment method, and allocation state separate', async () => {
  const { pos } = createPOS();
  await pos.addBill();
  pos.cart = [{ productId: 'product-a', quantity: 2 }];
  pos.customerId = 'customer-a';
  pos.paymentMethod = 'Split payment';
  pos.paymentAllocations = [{ method: 'cash', amount: 12 }];
  await pos.addBill();

  assert.deepEqual(JSON.parse(JSON.stringify(pos.cart)), []);
  pos.cart = [{ productId: 'product-b', quantity: 1 }];
  pos.customerId = 'customer-b';
  pos.switchBill(0);

  assert.deepEqual(JSON.parse(JSON.stringify(pos.cart)), [{ productId: 'product-a', quantity: 2 }]);
  assert.equal(pos.customerId, 'customer-a');
  assert.equal(pos.paymentMethod, 'Split payment');
  assert.deepEqual(JSON.parse(JSON.stringify(pos.paymentAllocations)), [{ method: 'cash', amount: 12 }]);
  assert.deepEqual(JSON.parse(JSON.stringify(pos.billSessions[1].cart)), [{ productId: 'product-b', quantity: 1 }]);
  assert.equal(pos.showBillOverview, false);
});

test('mobile-style bill overview opens only the selected sales terminal', async () => {
  const { pos } = createPOS();
  await pos.addBill();
  pos.openBillOverview();
  assert.equal(pos.showBillOverview, true);

  pos.openBill(0);
  assert.equal(pos.showBillOverview, false);

  pos.openBillOverview();
  assert.equal(pos.showBillOverview, true);
});

// Closing/deleting a bill from Open bills no longer exists: see tests/open-bills-protection.test.cjs.

test('cart changes are saved to the selected bill session', async () => {
  const { pos } = createPOS();
  await pos.addBill();
  pos.cart = [{ productId: 'product-a', quantity: 2 }];
  pos.renderCart();
  assert.deepEqual(JSON.parse(JSON.stringify(pos.getActiveBill().cart)), [
    { productId: 'product-a', quantity: 2 }
  ]);

  pos.cart = [];
  pos.renderCart();
  assert.deepEqual(JSON.parse(JSON.stringify(pos.getActiveBill().cart)), []);
});

// ---- Reset clears open bills / POS always opens on Open bills ------------------------------------------

function ownerCloud(rpcImpl) {
  return { user: { id: 'u' }, role: 'owner', businessId: 'b1', friendlyError: e => e.message, client: { rpc: rpcImpl } };
}

test('reset (local workspace): Bill 1-3 open -> all cleared, Open bills empty, next bills are 1, 2', async () => {
  const { pos, storage, calls } = createPOS();
  await pos.addBill(); pos.cart = [{ productId: 'a', quantity: 1 }]; pos.customerId = 'c1';
  await pos.addBill(); await pos.addBill();
  assert.deepEqual(labels(pos), ['Bill 1', 'Bill 2', 'Bill 3']);
  assert.equal(await pos.resetBillNumber(), true);
  assert.match(calls.confirm[0].message, /3 right now/);
  assert.equal(pos.billSessions.length, 0);
  assert.equal(pos.showBillOverview, true);
  assert.equal(pos.cart.length, 0);
  assert.equal(pos.customerId, '');
  assert.equal(storage.get('pos_open_bills:local').bills.length, 0, 'persisted open bills are cleared too');
  await pos.addBill();
  assert.equal(pos.getActiveBill().label, 'Bill 1');
  await pos.addBill();
  assert.equal(pos.getActiveBill().label, 'Bill 2');
  await pos.addBill();
  assert.deepEqual(labels(pos), ['Bill 1', 'Bill 2', 'Bill 3']);
});

test('reset (cloud): clears open bills only AFTER the database reset succeeds, scoped to this business', async () => {
  const order = [];
  let counter = 0;
  const cloud = ownerCloud(async name => {
    order.push(`rpc:${name}`);
    if (name === 'next_pos_bill_number') { counter += 1; return { data: counter, error: null }; }
    counter = 0; return { data: 0, error: null };
  });
  const storage = createStorage({ 'pos_open_bills:other-business': { bills: [{ id: 'x', label: 'Bill 9', cart: [] }] } });
  const { pos } = createPOS({ cloud, storage });
  const clear = pos.clearOpenBills.bind(pos);
  pos.clearOpenBills = () => { order.push('clear'); clear(); };
  await pos.addBill(); await pos.addBill(); await pos.addBill();
  order.length = 0;
  assert.equal(await pos.resetBillNumber(), true);
  assert.deepEqual(order, ['rpc:reset_pos_bill_number', 'clear']);
  assert.equal(pos.billSessions.length, 0);
  assert.equal(storage.get('pos_open_bills:b1').bills.length, 0);
  assert.equal(storage.get('pos_open_bills:other-business').bills.length, 1, 'another business is untouched');
  await pos.addBill();
  assert.equal(pos.getActiveBill().label, 'Bill 1');
});

test('reset failure: database error leaves every open bill and the device state untouched and shows the error', async () => {
  const cloud = ownerCloud(async name => name === 'next_pos_bill_number'
    ? { data: 1, error: null }
    : { data: null, error: { message: 'You do not have permission to reset the bill number for this business' } });
  const { pos, storage, notifications } = createPOS({ cloud });
  await pos.addBill();
  pos.cart = [{ productId: 'a', quantity: 2 }]; pos.syncStateToActiveBill();
  const before = JSON.stringify(storage.get('pos_open_bills:b1'));
  assert.equal(await pos.resetBillNumber(), false);
  assert.equal(pos.billSessions.length, 1);
  assert.equal(JSON.stringify(storage.get('pos_open_bills:b1')), before);
  assert.deepEqual(JSON.parse(JSON.stringify(pos.cart)), [{ productId: 'a', quantity: 2 }]);
  assert.match(notifications.at(-1), /do not have permission/);
});

test('cancelled reset confirmation keeps open bills', async () => {
  const { pos } = createPOS({ confirmation: false });
  await pos.addBill(); await pos.addBill();
  assert.equal(await pos.resetBillNumber(), false);
  assert.equal(pos.billSessions.length, 2);
});

test('reset never touches invoices, sales or other collections in storage', async () => {
  const storage = createStorage({ invoices: [{ id: 'inv1' }], sales: [{ id: 's1' }], returns: [{ id: 'r1' }] });
  const { pos } = createPOS({ storage });
  await pos.addBill();
  assert.equal(await pos.resetBillNumber(), true);
  assert.equal(storage.get('invoices').length, 1);
  assert.equal(storage.get('sales').length, 1);
  assert.equal(storage.get('returns').length, 1);
});

test('entering POS always shows Open bills, even if a bill was selected when POS was last left', async () => {
  const { pos } = createPOS();
  await pos.addBill(); await pos.addBill();
  pos.openBill(1);
  assert.equal(pos.showBillOverview, false);
  pos.exit();                       // leave POS while Bill 2's terminal is showing
  pos.showOpenBills();              // what App.navigate('pos') does when entering from another page
  assert.equal(pos.showBillOverview, true);
  assert.equal(pos.activeBillIndex, 0);
  assert.deepEqual(labels(pos), ['Bill 1', 'Bill 2'], 'bills are kept');
});

test('each bill keeps its own cart and customer across Esc and re-entry', async () => {
  const storage = createStorage();
  const { pos } = createPOS({ storage });
  await pos.addBill(); pos.cart = [{ productId: 'a', quantity: 1 }]; pos.customerId = 'c1';
  await pos.addBill(); pos.cart = [{ productId: 'b', quantity: 3 }]; pos.customerId = 'c2';
  assert.equal(pos.handleEscape(), true);            // terminal -> Open bills
  assert.equal(pos.showBillOverview, true);
  pos.showOpenBills();
  pos.openBill(0);
  assert.deepEqual(JSON.parse(JSON.stringify(pos.cart)), [{ productId: 'a', quantity: 1 }]);
  assert.equal(pos.customerId, 'c1');
  pos.handleEscape();
  pos.openBill(1);
  assert.deepEqual(JSON.parse(JSON.stringify(pos.cart)), [{ productId: 'b', quantity: 3 }]);
  assert.equal(pos.customerId, 'c2');
  const restarted = createPOS({ storage }).pos;      // browser refresh
  restarted.render = () => {};
  restarted.restoreBills();
  assert.equal(restarted.showBillOverview, true);
  assert.equal(restarted.billSessions[0].customerId, 'c1');
});

test('Esc: terminal -> Open bills (no exit); Open bills -> leaves POS; refused during payment', async () => {
  const { pos, calls } = createPOS();
  await pos.addBill();
  assert.equal(pos.showBillOverview, false);
  pos.handleEscape();
  assert.equal(pos.showBillOverview, true);
  assert.equal(calls.exit.length, 0);
  pos.handleEscape();
  assert.equal(calls.exit.length, 1);
  pos.openBill(0);
  pos.checkoutInProgress = true;
  assert.equal(pos.handleEscape(), false);
  assert.equal(pos.showBillOverview, false);
});

test('App.navigate calls POS.showOpenBills only when entering POS from another page', () => {
  const app = fs.readFileSync(path.join(__dirname, '../js/app.js'), 'utf8');
  assert.match(app, /const enteringPOS = view === 'pos' && this\.currentView !== 'pos'/);
  assert.match(app, /if \(enteringPOS\) POS\.showOpenBills\(\)/);
});

// ---- Owner, Manager and Cashier may reset (database is the authority) ----------------------------------

// A small stand-in for the database: one shared counter per business, membership by user, and the same
// authorization rule as reset_pos_bill_number / next_pos_bill_number (auth required + member of THAT business).
function fakeDatabase(members) {
  const counters = {};
  const rpcFor = userId => async (name, args) => {
    const business = args.p_business_id;
    const role = userId ? members[`${userId}:${business}`] : null;
    if (!userId || !['owner', 'manager', 'cashier'].includes(role)) {
      return { data: null, error: { message: name === 'reset_pos_bill_number' ? 'You do not have permission to reset the bill number for this business' : 'Business membership required' } };
    }
    if (name === 'next_pos_bill_number') { counters[business] = (counters[business] || 0) + 1; return { data: counters[business], error: null }; }
    if (name === 'reset_pos_bill_number') { counters[business] = 0; return { data: 0, error: null }; }
    return { data: null, error: { message: 'unknown' } };
  };
  return { counters, rpcFor };
}
const cloudFor = (userId, role, businessId, db) => ({ user: userId ? { id: userId } : null, role, businessId, friendlyError: e => e.message, client: { rpc: db.rpcFor(userId) } });

for (const role of ['owner', 'manager', 'cashier']) {
  test(`${role} can reset: confirmation, shared counter reset, open bills cleared, next bill is Bill 1`, async () => {
    const db = fakeDatabase({ [`u1:b1`]: role });
    const { pos, calls } = createPOS({ cloud: cloudFor('u1', role, 'b1', db) });
    assert.equal(pos.canResetBillNumber(), true);
    await pos.addBill(); await pos.addBill(); await pos.addBill();
    assert.equal(db.counters.b1, 3);
    assert.equal(await pos.resetBillNumber(), true);
    assert.equal(calls.confirm.length, 1);
    assert.match(calls.confirm[0].message, /cleared/);
    assert.match(calls.confirm[0].message, /Bill 1/);
    assert.equal(db.counters.b1, 0);
    assert.equal(pos.billSessions.length, 0);
    assert.equal(pos.showBillOverview, true);
    await pos.addBill();
    assert.equal(pos.getActiveBill().label, 'Bill 1');
  });
}

test('the database rejects an unauthenticated reset and the open bills stay', async () => {
  const db = fakeDatabase({ 'u1:b1': 'owner' });
  const { pos, notifications } = createPOS({ cloud: cloudFor('u1', 'owner', 'b1', db) });
  await pos.addBill(); await pos.addBill();
  // Same device, but the session has gone: the server sees no signed-in user.
  pos.cloudBillNumbersAvailable = () => true;
  const anonymous = fakeDatabase({ 'u1:b1': 'owner' }).rpcFor(null);
  const result = await anonymous('reset_pos_bill_number', { p_business_id: 'b1' });
  assert.match(result.error.message, /permission/);
  const cloudAnon = { user: { id: 'u1' }, role: 'owner', businessId: 'b1', friendlyError: e => e.message, client: { rpc: anonymous } };
  const second = createPOS({ cloud: cloudAnon });
  await second.pos.addBill().catch(() => {});
  second.pos.billSessions = [{ id: 'k', label: 'Bill 1', cart: [], customerId: '', paymentMethod: 'Cash', paymentAllocations: [] }];
  assert.equal(await second.pos.resetBillNumber(), false);
  assert.equal(second.pos.billSessions.length, 1, 'failed reset does not clear open bills');
  assert.match(second.notifications.at(-1), /permission/);
  assert.equal(pos.billSessions.length, 2);
  assert.equal(notifications.filter(m => /permission/.test(m)).length, 0);
});

test("a user from another business cannot reset this business's counter and nothing is cleared", async () => {
  const db = fakeDatabase({ 'owner1:b1': 'owner', 'intruder:b2': 'owner' });
  const owner = createPOS({ cloud: cloudFor('owner1', 'owner', 'b1', db) }).pos;
  await owner.addBill(); await owner.addBill();
  assert.equal(db.counters.b1, 2);
  // The intruder is signed in, an owner of business b2, and calls the RPC with b1's id.
  const direct = await db.rpcFor('intruder')('reset_pos_bill_number', { p_business_id: 'b1' });
  assert.match(direct.error.message, /permission/);
  assert.equal(db.counters.b1, 2, "b1's counter is unchanged");
  // Through the app: their device still thinks it belongs to b1 (e.g. a tampered client).
  const tampered = createPOS({ cloud: cloudFor('intruder', 'owner', 'b1', db) });
  tampered.pos.billSessions = [{ id: 'k', label: 'Bill 1', cart: [], customerId: '', paymentMethod: 'Cash', paymentAllocations: [] }];
  assert.equal(await tampered.pos.resetBillNumber(), false);
  assert.equal(tampered.pos.billSessions.length, 1);
  assert.equal(db.counters.b1, 2);
  assert.equal(owner.billSessions.length, 2);
});

test('all employees share one numbering: a reset by one is seen by the others', async () => {
  const db = fakeDatabase({ 'owner1:b1': 'owner', 'cash1:b1': 'cashier', 'cash2:b1': 'cashier' });
  const a = createPOS({ cloud: cloudFor('cash1', 'cashier', 'b1', db) }).pos;
  const b = createPOS({ cloud: cloudFor('cash2', 'cashier', 'b1', db) }).pos;
  const o = createPOS({ cloud: cloudFor('owner1', 'owner', 'b1', db) }).pos;
  await a.addBill(); await b.addBill(); await o.addBill();
  assert.deepEqual([a.getActiveBill().label, b.getActiveBill().label, o.getActiveBill().label], ['Bill 1', 'Bill 2', 'Bill 3']);
  assert.equal(await a.resetBillNumber(), true);          // an employee resets
  await b.addBill(); await o.addBill(); await a.addBill();
  assert.equal(b.getActiveBill().label, 'Bill 1');         // the other employee gets Bill 1
  assert.equal(o.getActiveBill().label, 'Bill 2');
  assert.equal(a.getActiveBill().label, 'Bill 3');
});

test('reset-all-roles migration: only the role list changes; auth, grants and RLS are not weakened', () => {
  const raw = fs.readFileSync(path.join(__dirname, '../supabase/migrations/20261102_pos_bill_reset_all_roles.sql'), 'utf8');
  const sql = raw.toLowerCase().replace(/--.*$/gm, '');
  assert.match(sql, /create or replace function public\.reset_pos_bill_number\(p_business_id uuid\)/);
  assert.match(sql, /auth\.uid\(\) is null or not public\.has_business_role\(p_business_id, array\['owner','manager','cashier'\]\)/);
  assert.match(sql, /security definer/);
  assert.match(sql, /set search_path = public/);
  assert.match(sql, /revoke all on function public\.reset_pos_bill_number\(uuid\) from public, anon/);
  assert.match(sql, /grant execute on function public\.reset_pos_bill_number\(uuid\) to authenticated/);
  assert.deepEqual(sql.match(/\bgrant\b[^;]*;/g), ['grant execute on function public.reset_pos_bill_number(uuid) to authenticated;'], 'the only grant is EXECUTE to authenticated');
  assert.doesNotMatch(sql, /\bdrop\s+(table|policy)\b|\btruncate\b|\bdelete\s+from\b|disable\s+row\s+level|\bgrant\s+all\b/);
  assert.doesNotMatch(sql, /\b(insert\s+into|update|delete\s+from)\s+public\.(invoices|invoice_items|payments|customers|products)\b/);
  assert.doesNotMatch(sql, /grant[^;]*pos_bill_counters/);
});
