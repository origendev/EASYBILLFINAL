const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../js/reports.js'), 'utf8');
const Reports = vm.runInNewContext(`${source}\nReports;`, {});

test('custom report date range includes both boundary dates', () => {
  Reports.startDate = '2026-10-05';
  Reports.endDate = '2026-10-12';

  const filtered = Reports.filterByDate([
    { invoiceDate: '2026-10-04' },
    { invoiceDate: '2026-10-05' },
    { invoiceDate: '2026-10-12' },
    { invoiceDate: '2026-10-13' }
  ]);

  assert.deepEqual(filtered.map(invoice => invoice.invoiceDate), ['2026-10-05', '2026-10-12']);
});

test('sales trend fills dates without sales and reports revenue, COGS and gross profit', () => {
  Reports.startDate = '2026-10-05';
  Reports.endDate = '2026-10-07';

  const trend = Reports.getSalesTrend([
    {
      status: 'paid',
      invoiceDate: '2026-10-05',
      grandTotal: 118,
      totalGst: 18,
      items: [{ productId: 'item-1', quantity: 2, costPriceSnapshot: 20 }]
    },
    {
      status: 'paid',
      invoiceDate: '2026-10-07',
      grandTotal: 80,
      totalGst: 0,
      items: [{ productId: 'item-1', quantity: 1, costPriceSnapshot: 30 }]
    }
  ], []);

  assert.equal(trend.labels.length, 3);
  assert.deepEqual(Array.from(trend.revenue), [100, 0, 80]);
  assert.deepEqual(Array.from(trend.cogs), [40, 0, 30]);
  assert.deepEqual(Array.from(trend.profit), [60, 0, 50]);
});

test('completed invoice revenue excludes tax and excludes unpaid or cancelled invoices', () => {
  const invoices = Reports.getCompletedInvoices([
    { id: 'paid', status: 'paid', grandTotal: 118, totalGst: 18 },
    { id: 'unpaid', status: 'unpaid', grandTotal: 500 },
    { id: 'cancelled', status: 'cancelled', grandTotal: 300 }
  ]);

  assert.equal(invoices.length, 1);
  assert.equal(Reports.getInvoiceRevenue(invoices[0]), 100);
});

test('payment methods aggregate recorded split allocations without counting failed tenders', () => {
  const totals = Reports.getPaymentTotals([
    {
      id: 'split', status: 'paid', grandTotal: 100,
      payments: [
        { method: 'cash', amount: 40, status: 'recorded' },
        { method: 'upi', amount: 60, status: 'confirmed' }
      ]
    },
    { id: 'failed-invoice', status: 'cancelled', grandTotal: 200, paymentMethod: 'cash' },
    { id: 'failed-payment', status: 'paid', grandTotal: 20, payments: [{ method: 'card', amount: 20, status: 'failed' }] }
  ]);

  assert.deepEqual(JSON.parse(JSON.stringify(totals)), [
    { key: 'cash', name: 'Cash', amount: 40 },
    { key: 'upi', name: 'UPI', amount: 60 }
  ]);
});

test('missing item costs are unavailable instead of estimated', () => {
  const summary = Reports.getCogsSummary([
    { status: 'paid', items: [{ productId: 'missing-cost', quantity: 2, rate: 50 }] }
  ], [{ id: 'missing-cost', costPrice: '' }]);

  assert.equal(summary.complete, false);
  assert.equal(summary.missingItems, 1);
  assert.equal(Reports.calculateCogs([
    { items: [{ productId: 'missing-cost', quantity: 2, rate: 50 }] }
  ], [{ id: 'missing-cost' }]), null);
});

test('refunds reduce revenue on refund date and resalable returns reverse COGS', () => {
  Reports.startDate = '2026-10-05';
  Reports.endDate = '2026-10-07';

  const trend = Reports.getSalesTrend([
    {
      id: 'sale', status: 'paid', invoiceDate: '2026-10-05', grandTotal: 100,
        totalGst: 0, items: [{ productId: 'p1', quantity: 2, costPriceSnapshot: 20, amount: 100, gstAmount: 0 }]
    }
  ], [{ id: 'p1', costPrice: 10 }], [
    { invoiceId: 'sale', productId: 'p1', status: 'refunded', amount: 20, quantity: 1, disposition: 'resalable', refundedAt: '2026-10-06T10:00:00' },
    { invoiceId: 'sale', status: 'approved', amount: 50, quantity: 1, refundedAt: '2026-10-07T10:00:00' }
  ]);

  assert.deepEqual(Array.from(trend.revenue), [100, -20, 0]);
  assert.deepEqual(Array.from(trend.cogs), [40, -10, 0]);
  assert.deepEqual(Array.from(trend.profit), [60, -10, 0]);
});

  test('refunds subtract the tax portion from net sales and GST separately', () => {
    const summary = Reports.getRefundSummary([
      { invoiceId: 'taxed', status: 'refunded', amount: 118, taxAmount: 18 }
    ], [{ id: 'taxed', items: [] }]);

    assert.deepEqual(JSON.parse(JSON.stringify(summary)), {
      amount: 118, taxAmount: 18, netAmount: 100, complete: true
    });
  });

  test('missing invoice tax or refund-line data is reported as unavailable', () => {
    assert.equal(Reports.getInvoiceRevenue({ grandTotal: 100 }), null);
    const summary = Reports.getRefundSummary([
      { invoiceId: 'missing', status: 'refunded', amount: 20 }
    ], [{ id: 'missing', items: [] }]);

    assert.equal(summary.complete, false);
  });

test('product groups prefer invoice HSN and stock prioritizes zero and below-threshold items', () => {
  const groups = Reports.getCategorySales([
    { status: 'paid', items: [
      { productId: 'p1', hsn: 'HSN-101', amount: 118, gstAmount: 18, quantity: 1 },
      { productId: 'p2', amount: 50, gstAmount: 0, quantity: 1 },
      { productId: 'p3', amount: 25, gstAmount: 0, quantity: 1 }
    ] }
  ], [{ id: 'p2', hsn: 'HSN-202' }]);
  const stock = Reports.getStockLevels([
    { id: 'zero', name: 'Zero stock', stock: 0, lowStockThreshold: 5, unit: 'Pcs' },
    { id: 'low', name: 'Low stock', stock: 2, lowStockThreshold: 5, unit: 'Box' },
    { id: 'high', name: 'High stock', stock: 10000, lowStockThreshold: 5, unit: 'Pcs' }
  ]);

  assert.deepEqual(JSON.parse(JSON.stringify(groups)), [
    { name: 'HSN-101', sales: 100, profit: 0, profitComplete: false, qty: 1 },
    { name: 'HSN-202', sales: 50, profit: 0, profitComplete: false, qty: 1 },
    { name: 'Uncategorized', sales: 25, profit: 0, profitComplete: false, qty: 1 }
  ]);
  assert.deepEqual(Array.from(stock, item => item.name), ['Zero stock', 'Low stock']);
});

test('top product analytics ranks products by sales and aggregates quantities', () => {
  const products = Reports.getTopProducts([
    { items: [{ name: 'Tea', quantity: 2, amount: 50 }, { name: 'Coffee', quantity: 1, amount: 80 }] },
    { items: [{ name: 'Tea', quantity: 3, amount: 75 }] }
  ]);

  assert.deepEqual(JSON.parse(JSON.stringify(products)), [
    { name: 'Tea', qty: 5, revenue: 125 },
    { name: 'Coffee', qty: 1, revenue: 80 }
  ]);
});

test('stock analysis reports Healthy, Low and Critical against the minimum level and skips untracked items', () => {
  const rows = Reports.getStockAnalysis([
    { name: 'Out', stock: 0, lowStockThreshold: 10, trackStock: true },
    { name: 'Half', stock: 5, lowStockThreshold: 10, trackStock: true },
    { name: 'Low', stock: 8, lowStockThreshold: 10, trackStock: true },
    { name: 'Fine', stock: 11, lowStockThreshold: 10, trackStock: true },
    { name: 'Service', stock: 0, lowStockThreshold: 5, trackStock: false }
  ]);

  assert.deepEqual(Array.from(rows, row => [row.name, row.status, row.optimal]), [
    ['Out', 'critical', 20], ['Half', 'critical', 20], ['Low', 'low', 20], ['Fine', 'healthy', 20]
  ]);
});

test('top products group by product id so renamed or deleted products are not double counted', () => {
  const products = Reports.getTopProducts([
    { items: [{ productId: 'p1', name: 'Tea', quantity: 1, amount: 10 }] },
    { items: [{ productId: 'p1', name: 'Tea (old name)', quantity: 2, amount: 20 }] }
  ]);

  assert.deepEqual(JSON.parse(JSON.stringify(products)), [{ name: 'Tea', qty: 3, revenue: 30 }]);
});

test('Sales Reports contains no hardcoded sample chart data', () => {
  assert.doesNotMatch(source, /Sample chart preview|SAMPLE SALES|Product A|IsPreview|ArePreview/);
});

test('employee accounts never get cost-based figures, even though mapProduct gives them costPrice 0', () => {
  const employee = vm.runInNewContext(`${source}\nReports;`, { Cloud: { user: { id: 'u1' }, role: 'cashier' } });
  const owner = vm.runInNewContext(`${source}\nReports;`, { Cloud: { user: { id: 'u2' }, role: 'owner' } });
  const invoices = [{ status: 'paid', items: [{ productId: 'p1', amount: 100, gstAmount: 0, quantity: 2 }] }];
  const products = [{ id: 'p1', hsn: 'H1', costPrice: 0 }];

  assert.equal(employee.canViewCosts(), false);
  assert.equal(employee.getCogsSummary(invoices, products).complete, false);
  const employeeGroup = employee.getCategorySales(invoices, products)[0];
  assert.equal(employeeGroup.sales, 100);
  assert.equal(employeeGroup.profitComplete, false);

  assert.equal(owner.canViewCosts(), true);
  assert.equal(owner.getCategorySales(invoices, [{ id: 'p1', hsn: 'H1', costPrice: 30 }])[0].profit, 40);
});
