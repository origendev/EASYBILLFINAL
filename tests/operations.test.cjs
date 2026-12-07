const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../js/operations.js'), 'utf8');
const Operations = vm.runInNewContext(`${source}\nOperations;`, {});

function createOperationsHarness({ products = [], cloudUser = null, client = null } = {}) {
  const state = { products, audit: [], offline_outbox: [] };
  const toasts = [];
  const elements = {
    'ops-import-status': { textContent: '' },
    'ops-import-preview': { innerHTML: '' }
  };
  const context = {
    Cloud: {
      user: cloudUser,
      role: cloudUser ? 'manager' : null,
      businessId: 'business-1',
      client,
      refreshBusinessProducts: async () => {}
    },
    Storage: {
      getAll: key => state[key] || [],
      replaceLocal: (key, rows) => { state[key] = rows; },
      set: (key, value) => { state[key] = value; },
      get: () => null
    },
    Utils: { toast: (message, type) => toasts.push({ message, type }) },
    EasyBillDomain: {
      isStockTracked: product => Boolean(product && (product.trackStock === true || Number(product.stock) > 0))
    },
    document: { getElementById: id => elements[id] },
    console: { warn() {} }
  };
  const operations = vm.runInNewContext(`${source}\nOperations;`, context);
  operations.table = () => '';
  operations.show = () => {};
  return { operations, state, toasts, elements, context };
}

test('cashier shift payment totals aggregate completed tenders for that shift', () => {
  Operations.all = key => key === 'invoices' ? [
    {
      shiftId: 'shift-1',
      status: 'paid',
      payments: [
        { method: 'cash', amount: 25.5, status: 'recorded' },
        { method: 'upi', amount: 50, status: 'confirmed' },
        { method: 'card', amount: 15, status: 'failed' },
        { method: 'store_credit', amount: 5, status: 'recorded' }
      ]
    },
    { shiftId: 'shift-1', status: 'complete', paymentMethod: 'Cash', grandTotal: 10 },
    { shiftId: 'shift-2', status: 'paid', payments: [{ method: 'cash', amount: 100 }] },
    { shiftId: 'shift-1', status: 'cancelled', payments: [{ method: 'cash', amount: 40 }] }
  ] : [];

  assert.deepEqual(JSON.parse(JSON.stringify(Operations.getShiftPaymentTotals('shift-1'))), {
    cash: 35.5,
    upi: 50,
    card: 0
  });
});

test('cashier shift totals recognize GPay aliases and never attribute unlinked sales', () => {
  Operations.all = key => key === 'invoices' ? [
    { shiftId: 'shift-1', status: 'paid', paymentMethod: 'Google Pay', grandTotal: 42.25 },
    { status: 'paid', paymentMethod: 'Card', grandTotal: 18 }
  ] : [];

  assert.deepEqual(JSON.parse(JSON.stringify(Operations.getShiftPaymentTotals('shift-1'))), {
    cash: 0,
    upi: 42.25,
    card: 0
  });
  assert.deepEqual(JSON.parse(JSON.stringify(Operations.getShiftPaymentTotals(''))), {
    cash: 0,
    upi: 0,
    card: 0
  });
});

test('shift history expected amount includes all tenders and cash movements', () => {
  Operations.all = key => key === 'invoices' ? [
    { shiftId: 'shift-1', status: 'paid', payments: [
      { method: 'cash', amount: 20 },
      { method: 'upi', amount: 50 },
      { method: 'card', amount: 30 }
    ] }
  ] : key === 'cashMovements' ? [
    { shiftId: 'shift-1', direction: 'in', amount: 10 },
    { shiftId: 'shift-1', direction: 'out', amount: 5 },
    { shiftId: 'shift-2', direction: 'in', amount: 100 }
  ] : [];

  assert.equal(Operations.getShiftExpectedAmount({ id: 'shift-1', openingCash: 50 }), 155);
  assert.equal(Operations.getShiftDifferenceAmount({
    id: 'shift-1',
    openingCash: 50,
    closingCash: 140
  }), 15);
});

test('cash movement history keeps each shift entry and reports separate in/out totals', () => {
  Operations.all = key => key === 'cashMovements' ? [
    { shiftId: 'shift-1', direction: 'in', amount: 25, reason: 'Float top-up', createdAt: '2026-10-21T10:00:00.000Z' },
    { shiftId: 'shift-1', direction: 'out', amount: 8, reason: 'Petty cash', createdAt: '2026-10-21T11:00:00.000Z' },
    { shiftId: 'shift-1', direction: 'in', amount: 5.5, reason: 'Change', createdAt: '2026-10-21T12:00:00.000Z' },
    { shiftId: 'shift-2', direction: 'in', amount: 100, reason: 'Other shift', createdAt: '2026-10-21T13:00:00.000Z' }
  ] : [];

  const summary = Operations.getShiftCashMovementSummary('shift-1');
  assert.equal(summary.cashIn, 30.5);
  assert.equal(summary.cashOut, 8);
  assert.equal(summary.total, 38.5);
  assert.deepEqual(JSON.parse(JSON.stringify(summary.movements.map(movement => movement.reason))), [
    'Change',
    'Petty cash',
    'Float top-up'
  ]);
});

test('closing a local shift calculates tender totals from completed sales and cash difference', async () => {
  const saved = {};
  const context = {
    Cloud: { user: null },
    Storage: { replaceLocal: (key, rows) => { saved[key] = rows; } },
    Utils: { toast: () => {} }
  };
  const operations = vm.runInNewContext(`${source}\nOperations;`, context);
  const shifts = [{
    id: 'shift-1',
    status: 'open',
    openingCash: 50,
    openedAt: '2026-10-21T10:00:00.000Z'
  }];
  operations.all = key => {
    if (key === 'shifts') return shifts;
    if (key === 'invoices') return [{
      shiftId: 'shift-1',
      status: 'paid',
      createdAt: '2026-10-21T10:05:00.000Z',
      payments: [{ method: 'cash', amount: 20, status: 'recorded' }]
    }];
    return [];
  };
  operations.audit = () => {};
  operations.show = () => {};

  await operations.closeShift({
    preventDefault() {},
    currentTarget: {
      closingCash: { value: '70' },
      notes: { value: '' }
    }
  });

  assert.equal(saved.shifts[0].cashReceived, 20);
  assert.equal(saved.shifts[0].gpayReceived, 0);
  assert.equal(saved.shifts[0].cardReceived, 0);
  assert.equal(saved.shifts[0].expectedCash, 70);
  assert.equal(saved.shifts[0].difference, 0);
  assert.equal(saved.shifts[0].status, 'closed');
});

test('missing cloud shift-close RPC explains which migration to apply', () => {
  const error = Operations.shiftCloseCloudError({
    code: 'PGRST202',
    message: 'Could not find the function public.close_cashier_shift in the schema cache'
  });

  assert.match(error, /20261022_auto_shift_payment_totals\.sql/);
  assert.match(error, /connected to that Supabase project/);
});

test('shift totals include linked sales only and read-only close flow requests no tender amounts', async () => {
  const saved = {};
  let rpcArguments;
  const context = {
    Cloud: {
      user: { id: 'cashier-1' },
      businessId: 'business-1',
      client: { rpc: async (name, args) => {
        rpcArguments = { name, args };
        return { data: {
          expected_cash: 70,
          difference: 0,
          status: 'closed',
          closed_at: '2026-10-21T11:00:00.000Z',
          cash_received: 20,
          gpay_received: 50,
          card_received: 0
        }, error: null };
      } }
    },
    Storage: { replaceLocal: (key, rows) => { saved[key] = rows; } },
    Utils: { toast: () => {} }
  };
  const operations = vm.runInNewContext(`${source}\nOperations;`, context);
  const shift = {
    id: 'shift-1',
    status: 'open',
    openingCash: 50,
    openedAt: '2026-10-21T10:00:00.000Z'
  };
  operations.all = key => key === 'shifts' ? [shift] : key === 'invoices' ? [
    { shiftId: 'shift-1', status: 'paid', payments: [
      { method: 'cash', amount: 20 },
      { method: 'upi', amount: 50 }
    ] },
    { shiftId: 'shift-2', status: 'paid', payments: [{ method: 'cash', amount: 999 }] }
  ] : [];
  operations.audit = () => {};
  operations.show = () => {};

  await operations.closeShift({
    preventDefault() {},
    currentTarget: {
      closingCash: { value: '70' },
      notes: { value: '' }
    }
  });

  assert.equal(rpcArguments.name, 'close_cashier_shift');
  assert.deepEqual(Object.keys(rpcArguments.args).sort(), [
    'p_actual_cash', 'p_business_id', 'p_closing_note', 'p_shift_id'
  ]);
  assert.equal(saved.shifts[0].cashReceived, 20);
  assert.equal(saved.shifts[0].gpayReceived, 50);
  assert.equal(saved.shifts[0].cardReceived, 0);
});

test('product CSV export/import preserves legacy stock tracking and formula-like names', async () => {
  const products = [
    { id: 'legacy-1', name: 'Legacy product', barcode: '1001', price: 10, stock: 4 },
    { id: 'formula-1', name: '=SUM(1,2)', barcode: '1002', price: 20, stock: 0 },
    { id: 'formula-2', name: '+SUM(1,2)', barcode: '1003', price: 20, stock: 0 },
    { id: 'formula-3', name: '- formula', barcode: '1004', price: 20, stock: 0 },
    { id: 'formula-4', name: '@SUM(1,2)', barcode: '1005', price: 20, stock: 0 }
  ];
  const { operations, state } = createOperationsHarness({ products });
  let csv;
  operations.download = (_name, content) => { csv = content; };

  operations.exportProducts();
  assert.match(csv, /"legacy-1","Legacy product","1001","",/);
  assert.match(csv, /"true"/);
  await operations.importProducts({
    target: {
      files: [{ size: csv.length, text: async () => csv }],
      value: 'selected.csv'
    }
  });
  await operations.commitImport();

  assert.equal(state.products[0].trackStock, true);
  assert.equal(state.products[1].trackStock, false);
  assert.deepEqual(state.products.slice(1).map(product => product.name), [
    '=SUM(1,2)', '+SUM(1,2)', '- formula', '@SUM(1,2)'
  ]);
});

test('product import keeps existing cost and HSN when blank, accepts HSN, and matches blank IDs by barcode', async () => {
  const products = [
    { id: 'existing-1', name: 'Existing', barcode: '1001', price: 10, purchasePrice: 74, hsn: 'OLD-HSN', stock: 2, sku: 'LOCAL-SKU' },
    { id: 'existing-2', name: 'Second', barcode: '1002', price: 20, purchasePrice: 80, hsn: 'OLDER-HSN', stock: 3 }
  ];
  let rpcRows;
  const client = {
    rpc: async (_name, args) => { rpcRows = args.p_rows; return { error: null }; },
    from: () => ({ insert: () => Promise.resolve({ error: null }) })
  };
  const { operations, state, context } = createOperationsHarness({ products, cloudUser: { id: 'manager-1' }, client });
  context.Cloud.refreshBusinessProducts = async () => {
    state.products = state.products.map(({ id, name, barcode }) => ({ id, name, barcode }));
  };
  operations._pendingImport = [
    { row: { id: '', name: 'Existing updated', barcode: '1001', sku: '', hsn: '', price: '11', purchasePrice: '', gstRate: '5', stock: '2', unit: 'Pcs', trackStock: 'true' } },
    { row: { id: '', name: 'Second updated', barcode: '1002', sku: '', hsn: 'NEW-HSN', price: '21', purchasePrice: '', gstRate: '5', stock: '3', unit: 'Pcs', trackStock: 'true' } }
  ];

  await operations.commitImport();

  assert.equal(rpcRows[0].id, 'existing-1');
  assert.equal(rpcRows[0].purchase_price, 74);
  assert.equal(rpcRows[0].hsn_sac, 'OLD-HSN');
  assert.equal(rpcRows[1].id, 'existing-2');
  assert.equal(rpcRows[1].purchase_price, 80);
  assert.equal(rpcRows[1].hsn_sac, 'NEW-HSN');
  assert.equal(Object.hasOwn(rpcRows[0], 'sku'), false);
  assert.equal(state.products[0].sku, 'LOCAL-SKU');
});

test('product template includes blank ID and optional HSN columns and explains local-only SKU and stock replacement', () => {
  const { operations } = createOperationsHarness();
  let template;
  operations.download = (_name, content) => { template = content; };

  operations.downloadTemplate();

  assert.match(template, /^id,name,barcode,sku,hsn,/);
  assert.match(template, /\r\n,Example Product,/);
  assert.match(source, /Stock in the CSV replaces current stock; it is not added\./);
  assert.match(source, /SKU is stored locally only and is not synced to Supabase\./);
});

test('RPC-logged audit actions stay local and failed cloud audit writes show a rate-limited warning', async () => {
  let cloudWrites = 0;
  const client = {
    from: () => ({
      insert: () => {
        cloudWrites++;
        return Promise.resolve({ error: { message: 'offline' } });
      }
    })
  };
  const { operations, state, toasts } = createOperationsHarness({
    cloudUser: { id: 'manager-1' },
    client
  });

  operations.audit('purchase.receive', 'purchase', 'p-1');
  operations.audit('return.record', 'return', 'r-1');
  operations.audit('shift.close', 'shift', 's-1');
  assert.equal(cloudWrites, 0);
  assert.equal(state.audit.length, 3);

  operations.audit('supplier.create', 'supplier', 'supplier-1');
  operations.audit('loyalty.adjust', 'customer', 'customer-1');
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(cloudWrites, 2);
  assert.equal(state.audit.length, 5);
  assert.equal(toasts.filter(toast => toast.message === 'Activity event saved on this device only; cloud write failed.').length, 1);
});

test('audit export fetches cloud history, includes JSON details, and falls back to local records on failure', async () => {
  let requestedLimit;
  const cloudEvent = {
    created_at: '2026-10-23T10:00:00Z',
    actor_id: 'user-1',
    actor_role: 'manager',
    action: 'supplier.create',
    target_type: 'supplier',
    target_id: 'supplier-1',
    reason: 'Created',
    details: { source: 'test' }
  };
  const client = {
    from: table => {
      assert.equal(table, 'audit_logs');
      return {
        select: fields => {
          assert.match(fields, /details/);
          return {
            eq: () => ({
              order: (_column, options) => {
                assert.deepEqual(JSON.parse(JSON.stringify(options)), { ascending: false });
                return {
                  limit: count => {
                    requestedLimit = count;
                    return Promise.resolve({ data: [cloudEvent], error: null });
                  }
                };
              }
            })
          };
        }
      };
    }
  };
  const { operations, toasts } = createOperationsHarness({
    cloudUser: { id: 'manager-1' },
    client
  });
  let exported;
  operations.download = (_name, content) => { exported = content; };

  await operations.exportAudit();

  assert.equal(requestedLimit, 5000);
  const rows = operations.parseCSV(exported);
  assert.equal(rows[0][rows[0].indexOf('details')], 'details');
  assert.equal(rows[1][rows[0].indexOf('details')], '{"source":"test"}');
  assert.equal(toasts.length, 0);

  const failingClient = {
    from: () => ({
      select: () => ({
        eq: () => ({
          order: () => ({
            limit: async () => ({ data: null, error: { message: 'offline' } })
          })
        })
      })
    })
  };
  const fallback = createOperationsHarness({
    cloudUser: { id: 'manager-1' },
    client: failingClient
  });
  fallback.state.audit.push({ createdAt: 'local', details: { saved: true }, action: 'local.event' });
  let fallbackExport;
  fallback.operations.download = (_name, content) => { fallbackExport = content; };

  await fallback.operations.exportAudit();

  assert.match(fallbackExport, /local\.event/);
  assert.match(fallback.toasts[0].message, /exporting this device's records instead/);
});
