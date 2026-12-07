/* ============================================
   EASYBILL — Financial Reports & Net Profit Analytics
   ============================================ */

const Reports = {
  periodType: 'month',
  periodValue: '',
  startDate: '',
  endDate: '',
  chartInstances: [],

  render() {
    this.destroyCharts();
    if (typeof Cloud !== 'undefined' && typeof Cloud.ensureFreshInvoices === 'function') Cloud.ensureFreshInvoices();
    const invoices = this.getCompletedInvoices(Storage.getAll('invoices'));
    const expenses = Storage.getAll('expenses');
    const products = Storage.getAll('products');
    const returns = this.getRefundedReturns(Storage.getAll('returns'));

    const filteredInvoices = this.newestFirst(this.filterByDate(invoices));
    const filteredExpenses = this.filterByDate(expenses);
    const filteredReturns = this.filterReturnsByDate(returns);
    const refundSummary = this.getRefundSummary(filteredReturns, invoices);

    // Compute Metrics
    const revenueSummary = this.getRevenueSummary(filteredInvoices);
    const totalRevenue = revenueSummary.complete && refundSummary.complete
      ? revenueSummary.total - refundSummary.netAmount
      : null;
    const invoiceTax = filteredInvoices.reduce((sum, inv) => sum + (parseFloat(inv.totalGst) || 0), 0);
    const totalTax = refundSummary.complete ? invoiceTax - refundSummary.taxAmount : null;
    const totalDiscount = filteredInvoices.reduce((sum, inv) => sum + (parseFloat(inv.totalDiscount) || 0), 0);
    
    // Calculate COGS (Cost of Goods Sold)
    const cogsSummary = this.getCogsSummary(filteredInvoices, products, filteredReturns);
    const totalCogs = cogsSummary.complete ? cogsSummary.total : null;

    const totalExpensesAmount = filteredExpenses.reduce((sum, exp) => sum + (parseFloat(exp.amount) || 0), 0);
    const grossProfit = totalCogs === null || totalRevenue === null ? null : totalRevenue - totalCogs;
    const cloudExpensesUnavailable = Boolean(Cloud.user);
    const netProfit = grossProfit === null || cloudExpensesUnavailable ? null : grossProfit - totalExpensesAmount;
    const netMarginPercent = netProfit === null || totalRevenue === null
      ? null
      : totalRevenue > 0 ? ((netProfit / totalRevenue) * 100).toFixed(1) : '0.0';
    const avgOrderValue = totalRevenue === null ? null : filteredInvoices.length > 0 ? (totalRevenue / filteredInvoices.length) : 0;
    const periodLabel = this.getPeriodLabel();
    const periodValue = this.getPeriodValue();
    const compactReportGrid = window.matchMedia('(max-width: 900px)').matches;
    const reportGridColumns = compactReportGrid ? 1 : 6;
    const reportWideSpan = compactReportGrid ? 1 : 4;
    const reportNarrowSpan = compactReportGrid ? 1 : 2;
    const reportHalfSpan = compactReportGrid ? 1 : 3;

    const content = document.getElementById('page-content');
    content.innerHTML = `
      <div class="animate-fade-in">
        <!-- Date Range Filter Bar -->
        <div class="filters-bar" style="justify-content: space-between; align-items: center; margin-bottom: 24px;">
          <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap;">
            <div class="btn-group" role="group" aria-label="Report period">
              <button class="btn ${this.periodType === 'week' ? 'btn-primary' : 'btn-secondary'} btn-sm" onclick="Reports.setPeriodType('week')">Weekly</button>
              <button class="btn ${this.periodType === 'month' ? 'btn-primary' : 'btn-secondary'} btn-sm" onclick="Reports.setPeriodType('month')">Monthly</button>
              <button class="btn ${this.periodType === 'year' ? 'btn-primary' : 'btn-secondary'} btn-sm" onclick="Reports.setPeriodType('year')">Yearly</button>
            </div>
            <label class="form-label" for="report-period" style="margin: 0;">${this.periodType === 'week' ? 'Week' : this.periodType === 'month' ? 'Month' : 'Year'}</label>
            <input class="form-control" id="report-period" type="${this.periodType === 'week' ? 'week' : this.periodType === 'month' ? 'month' : 'number'}"
              ${this.periodType === 'year' ? 'min="1" max="9999"' : ''}
              value="${Utils.escapeHtml(periodValue)}" onchange="Reports.setPeriodValue(this.value)"
              style="width: ${this.periodType === 'year' ? '100px' : 'auto'};">
            <strong style="color: var(--text-secondary);">${Utils.escapeHtml(periodLabel)}</strong>
          </div>

          <div style="display: flex; gap: 10px;">
            <button class="btn btn-secondary btn-sm" onclick="Reports.openAddExpenseModal()">
              <i data-lucide="receipt"></i> Log Expense
            </button>
            <button class="btn btn-primary btn-sm" type="button" onclick="Reports.downloadExcel()">
              <i data-lucide="file-spreadsheet"></i> Download Excel
            </button>
          </div>
        </div>
        <div class="filters-bar" style="align-items: end; margin-top: -12px;">
          <div class="report-date-range" style="width: min(420px, 100%);">
            <label class="report-date-range-field" for="report-start-date">From
              <input class="form-control" id="report-start-date" type="date" value="${Utils.escapeHtml(this.startDate)}">
            </label>
            <label class="report-date-range-field" for="report-end-date">To
              <input class="form-control" id="report-end-date" type="date" value="${Utils.escapeHtml(this.endDate)}">
            </label>
          </div>
          <button class="btn btn-secondary btn-sm" type="button" onclick="Reports.applyDateRange()">Apply dates</button>
          ${this.startDate || this.endDate ? '<button class="btn btn-secondary btn-sm" type="button" onclick="Reports.clearDateRange()">Clear dates</button>' : ''}
        </div>

        <!-- KPI Cards Grid -->
        <div class="stats-grid">
          <div class="report-card">
            <div class="report-card-title">
              <span>Sales Revenue</span>
              <i data-lucide="trending-up" style="color: var(--accent);"></i>
            </div>
            <div class="report-card-value">${totalRevenue === null ? 'Unavailable' : Utils.formatCurrency(totalRevenue)}</div>
            <div class="report-card-sub">${!revenueSummary.complete ? 'Invoice total or tax data is incomplete' : refundSummary.complete ? `${filteredInvoices.length} transactions completed` : 'Refund tax details are incomplete'}</div>
          </div>

          <div class="report-card">
            <div class="report-card-title">
              <span>Cost of Goods (COGS)</span>
              <i data-lucide="package" style="color: var(--text-muted);"></i>
            </div>
            <div class="report-card-value">${totalCogs === null ? 'Unavailable' : Utils.formatCurrency(totalCogs)}</div>
            <div class="report-card-sub">${cogsSummary.missingItems ? `${cogsSummary.missingItems} item cost(s) not recorded` : 'Current recorded product cost'}</div>
          </div>

          <div class="report-card" style="border-left: 4px solid ${netProfit === null ? 'var(--border)' : netProfit >= 0 ? 'var(--success)' : 'var(--danger)'};">
            <div class="report-card-title">
              <span>${netProfit === null ? 'Net Profit' : netProfit >= 0 ? 'Net Profit' : 'Net Loss'}</span>
              <i data-lucide="coins" style="color: ${netProfit === null ? 'var(--text-muted)' : netProfit >= 0 ? 'var(--success)' : 'var(--danger)'};"></i>
            </div>
            <div class="report-card-value profit" style="color: ${netProfit === null ? 'var(--text-muted)' : netProfit >= 0 ? 'var(--success)' : 'var(--danger)'};">
              ${netProfit === null ? 'Unavailable' : Utils.formatCurrency(netProfit)}
            </div>
            <div class="report-card-sub">
              ${netProfit === null ? (cloudExpensesUnavailable ? 'Expenses are stored on this device only, not in Supabase' : !revenueSummary.complete ? 'Invoice tax data is incomplete' : !refundSummary.complete ? 'Refund tax details are incomplete' : 'Recorded cost data is incomplete') : `<strong>${netMarginPercent}%</strong> net ${netProfit >= 0 ? 'profit' : 'loss'} margin`}
            </div>
          </div>

          <div class="report-card">
            <div class="report-card-title">
              <span>Operating Expenses</span>
              <i data-lucide="receipt" style="color: #f59e0b;"></i>
            </div>
            <div class="report-card-value">${Utils.formatCurrency(totalExpensesAmount)}</div>
            <div class="report-card-sub">${filteredExpenses.length} ${cloudExpensesUnavailable ? 'device-only' : ''} expense entries recorded</div>
          </div>
        </div>

        <!-- Secondary Metrics Row -->
        <div class="stats-grid" style="margin-bottom: 24px;">
          <div class="stat-card" style="padding: 16px;">
            <div class="stat-card-label" style="font-size: 12px;">Tax Collected (GST)</div>
            <div class="stat-card-value" style="font-size: 20px;">${totalTax === null ? 'Unavailable' : Utils.formatCurrency(totalTax)}</div>
          </div>
          <div class="stat-card" style="padding: 16px;">
            <div class="stat-card-label" style="font-size: 12px;">Total Discounts</div>
            <div class="stat-card-value" style="font-size: 20px;">${Utils.formatCurrency(totalDiscount)}</div>
          </div>
          <div class="stat-card" style="padding: 16px;">
            <div class="stat-card-label" style="font-size: 12px;">Avg Ticket Size</div>
            <div class="stat-card-value" style="font-size: 20px;">${avgOrderValue === null ? 'Unavailable' : Utils.formatCurrency(avgOrderValue)}</div>
          </div>
          <div class="stat-card" style="padding: 16px;">
            <div class="stat-card-label" style="font-size: 12px;">Gross Margin</div>
            <div class="stat-card-value" style="font-size: 20px;">${grossProfit === null ? 'Unavailable' : `${totalRevenue > 0 ? ((grossProfit / totalRevenue) * 100).toFixed(1) : 0}%`}</div>
          </div>
        </div>

        <div class="card" style="margin-bottom: 24px;">
          <div class="card-header">
            <h3 class="card-title">Sales for ${Utils.escapeHtml(periodLabel)}</h3>
            <span style="color: var(--text-muted); font-size: 13px;">${filteredInvoices.length} completed transactions</span>
          </div>
          <div class="table-wrapper">
            <table class="data-table">
              <thead><tr><th>Date</th><th>Invoice no.</th><th>Customer</th><th>Items</th><th>Payment</th><th>Sales</th><th>COGS</th><th>Gross profit</th></tr></thead>
              <tbody>
                ${filteredInvoices.length ? filteredInvoices.map(invoice => {
                  const invoiceReturns = filteredReturns.filter(row => row.invoiceId === invoice.id);
                  const invoiceCost = this.getCogsSummary([invoice], products, invoiceReturns);
                  const invoiceCogs = invoiceCost.complete ? invoiceCost.total : null;
                  const customer = invoice.customerId ? Storage.getById('customers', invoice.customerId) : null;
                  const quantity = (invoice.items || []).reduce((sum, item) => sum + (Number(item.quantity) || 0), 0);
                  return `<tr>
                    <td>${Utils.formatDate(invoice.invoiceDate || invoice.createdAt)}</td>
                    <td><strong>${Utils.escapeHtml(invoice.invoiceNumber || 'Sale')}</strong></td>
                    <td>${Utils.escapeHtml(customer ? customer.name : invoice.customerName || 'Walk-in customer')}</td>
                    <td>${quantity}</td>
                    <td>${Utils.escapeHtml(invoice.paymentMethod || 'Cash')}</td>
                    <td><strong>${this.getInvoiceNetRevenue(invoice, filteredReturns, invoices) === null ? 'Unavailable' : Utils.formatCurrency(this.getInvoiceNetRevenue(invoice, filteredReturns, invoices))}</strong></td>
                    <td>${invoiceCogs === null ? 'Unavailable' : Utils.formatCurrency(invoiceCogs)}</td>
                    <td style="color: ${invoiceCogs === null || this.getInvoiceNetRevenue(invoice, filteredReturns, invoices) === null ? 'var(--text-muted)' : this.getInvoiceNetRevenue(invoice, filteredReturns, invoices) - invoiceCogs >= 0 ? 'var(--success)' : 'var(--danger)'};">${invoiceCogs === null || this.getInvoiceNetRevenue(invoice, filteredReturns, invoices) === null ? 'Unavailable' : Utils.formatCurrency(this.getInvoiceNetRevenue(invoice, filteredReturns, invoices) - invoiceCogs)}</td>
                  </tr>`;
                }).join('') : '<tr><td colspan="8" style="text-align: center; color: var(--text-muted);">No sales recorded for this period.</td></tr>'}
              </tbody>
              ${filteredInvoices.length ? `<tfoot><tr>
                <th colspan="5">Period totals</th>
                <th>${totalRevenue === null ? 'Unavailable' : Utils.formatCurrency(totalRevenue)}</th>
                <th>${totalCogs === null ? 'Unavailable' : Utils.formatCurrency(totalCogs)}</th>
                <th>${grossProfit === null ? 'Unavailable' : Utils.formatCurrency(grossProfit)}</th>
              </tr></tfoot>` : ''}
            </table>
          </div>
        </div>

        <!-- Interactive Charts Grid -->
        <div class="charts-grid" style="grid-template-columns: repeat(${reportGridColumns}, minmax(0, 1fr));">
          <div class="chart-card report-panel report-panel-financial" style="grid-column: span ${reportWideSpan};">
            <div class="chart-card-header">
              <h3 class="chart-card-title">Revenue vs COGS vs Net Profit</h3>
              <span class="chart-card-meta">Profitability overview, last 12 months</span>
            </div>
            <div class="chart-container" id="financial-bar-chart">
              <canvas id="financial-chart" aria-label="Financial performance chart"></canvas>
            </div>
          </div>

          <div class="chart-card report-panel report-panel-payments" style="grid-column: span ${reportNarrowSpan};">
            <div class="chart-card-header">
              <h3 class="chart-card-title">Payment Methods</h3>
              <span class="chart-card-meta">Share of sales</span>
            </div>
            <div class="chart-container" id="payment-methods-chart">
              <canvas id="payment-chart" aria-label="Sales by payment method"></canvas>
            </div>
          </div>

          <div class="chart-card report-panel report-panel-flow" style="grid-column: span ${reportWideSpan};">
            <div class="chart-card-header">
              <h3 class="chart-card-title">Sales &amp; Profit Flow</h3>
              <span class="chart-card-meta">Revenue, cost of goods, expenses and what you keep</span>
            </div>
            <div class="chart-container chart-container-tall">
              <canvas id="sales-trend-chart" aria-label="Sales and profit over time"></canvas>
            </div>
          </div>

          <div class="card report-panel report-panel-expenses" style="grid-column: span ${reportNarrowSpan};">
            <div class="card-header" style="justify-content: space-between;">
              <div><h3 class="card-title">Business Expenses</h3><span class="chart-card-meta">Recorded by category</span></div>
              <button class="btn btn-ghost btn-sm" onclick="Reports.openAddExpenseModal()"><i data-lucide="plus"></i> Add Expense</button>
            </div>
            <div class="card-body" style="padding: 0;">
              <div class="chart-container" style="height: 220px; margin-bottom: 12px;"><canvas id="expenses-chart" aria-label="Operating expenses by category"></canvas></div>
              <details class="report-expense-details">
                <summary>View or delete expense entries</summary>
                ${filteredExpenses.length > 0 ? `
                  <div class="table-wrapper" style="border: none; border-radius: 0;">
                    <table class="data-table">
                      <thead><tr><th>Category</th><th>Note</th><th>Date</th><th>Amount</th><th>Action</th></tr></thead>
                      <tbody>${filteredExpenses.map(exp => `
                        <tr>
                          <td><span class="badge badge-warning">${Utils.escapeHtml(exp.category || 'Expense')}</span></td>
                          <td>${Utils.escapeHtml(exp.note || '-')}</td>
                          <td>${Utils.formatDate(exp.createdAt)}</td>
                          <td><strong style="color: var(--danger);">${Utils.formatCurrency(exp.amount)}</strong></td>
                          <td><button class="btn btn-ghost btn-sm" onclick="Reports.deleteExpense('${exp.id}')" style="color: var(--danger);"><i data-lucide="trash-2"></i></button></td>
                        </tr>`).join('')}
                      </tbody>
                    </table>
                  </div>` : '<div class="empty-state" style="padding: 12px;"><p>No operational expenses recorded for this period.</p></div>'}
              </details>
            </div>
          </div>

          <div class="chart-card report-panel report-panel-products" style="grid-column: span ${reportHalfSpan};">
            <div class="chart-card-header">
              <h3 class="chart-card-title">Sales by Product Group</h3>
              <span class="chart-card-meta">Sales volume vs profit</span>
            </div>
            <div class="chart-container" id="category-sales-chart">
              <canvas id="category-chart" aria-label="Sales by product group"></canvas>
            </div>
          </div>

          <div class="chart-card report-panel report-panel-stock" style="grid-column: span ${reportHalfSpan};">
            <div class="chart-card-header">
              <h3 class="chart-card-title">Stock Level Analysis</h3>
              <span class="chart-card-meta">Current stock against minimum and optimal levels</span>
            </div>
            <div class="chart-container" id="stock-analysis-chart">
              <canvas id="stock-chart" aria-label="Current stock level analysis"></canvas>
            </div>
          </div>
        </div>

        <!-- Top Profitable Products -->
        <div class="card report-panel report-panel-top-products" style="margin-bottom: 24px;">
            <div class="card-header">
              <div><h3 class="card-title">Top Products Insights</h3><span class="chart-card-meta">Best sellers ranked by total sales</span></div>
            </div>
            <div class="product-insights-chart-wrap">
              <canvas id="products-chart" aria-label="Top products by sales"></canvas>
            </div>
            <div class="card-body" style="padding: 0;">
              ${this.renderTopProductsList(filteredInvoices)}
            </div>
        </div>
      </div>
    `;

    Icons.renderAll();
    this.renderCharts(filteredInvoices, products, totalRevenue, totalCogs, totalExpensesAmount, netProfit, filteredReturns, invoices, filteredExpenses);
  },

  setPeriodType(type) {
    if (!['week', 'month', 'year'].includes(type)) return;
    this.periodType = type;
    this.periodValue = '';
    this.startDate = '';
    this.endDate = '';
    this.render();
  },

  setPeriodValue(value) {
    const valid = this.periodType === 'week'
      ? /^\d{4}-W(0[1-9]|[1-4]\d|5[0-3])$/.test(value)
      : this.periodType === 'month'
        ? /^\d{4}-(0[1-9]|1[0-2])$/.test(value)
        : /^\d{1,4}$/.test(value) && Number(value) > 0;
    if (!valid) {
      Utils.toast('Choose a valid report period', 'error');
      this.render();
      return;
    }
    this.periodValue = value;
    this.startDate = '';
    this.endDate = '';
    this.render();
  },

  applyDateRange() {
    const startDate = document.getElementById('report-start-date').value;
    const endDate = document.getElementById('report-end-date').value;
    const isValidDate = value => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
      const parsed = new Date(`${value}T00:00:00`);
      return !Number.isNaN(parsed.getTime()) && this.formatLocalDate(parsed) === value;
    };
    if (!isValidDate(startDate) || !isValidDate(endDate) || startDate > endDate) {
      Utils.toast('Choose a valid start and end date', 'error');
      return;
    }
    this.startDate = startDate;
    this.endDate = endDate;
    this.render();
  },

  clearDateRange() {
    this.startDate = '';
    this.endDate = '';
    this.render();
  },

  setQuickRange(range) {
    const end = new Date();
    const start = new Date(end);
    const formatDate = value => `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
    if (range === 'today') {
      this.startDate = formatDate(end);
      this.endDate = formatDate(end);
      this.periodType = 'month';
      this.periodValue = '';
      this.render();
      return;
    }
    if (range === '7d') {
      start.setDate(end.getDate() - 6);
    } else if (range === '30d') {
      start.setDate(end.getDate() - 29);
    } else if (range === 'month') {
      start.setDate(1);
    } else {
      return;
    }
    this.startDate = formatDate(start);
    this.endDate = formatDate(end);
    this.periodType = 'month';
    this.periodValue = '';
    this.render();
  },

  getPeriodValue() {
    if (this.periodValue) return this.periodValue;
    const today = new Date();
    if (this.periodType === 'year') return String(today.getFullYear());
    if (this.periodType === 'month') {
      return `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}`;
    }
    const thursday = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    thursday.setDate(thursday.getDate() + 4 - (thursday.getDay() || 7));
    const yearStart = new Date(thursday.getFullYear(), 0, 1);
    const week = Math.ceil((((thursday - yearStart) / 86400000) + 1) / 7);
    return `${thursday.getFullYear()}-W${String(week).padStart(2, '0')}`;
  },

  getPeriodBounds() {
    if (this.startDate && this.endDate) {
      const start = new Date(`${this.startDate}T00:00:00`);
      const endExclusive = new Date(`${this.endDate}T00:00:00`);
      endExclusive.setDate(endExclusive.getDate() + 1);
      return [start, endExclusive];
    }
    const value = this.getPeriodValue();
    if (this.periodType === 'year') {
      const year = Number(value);
      return [new Date(year, 0, 1), new Date(year + 1, 0, 1)];
    }
    if (this.periodType === 'month') {
      const [year, month] = value.split('-').map(Number);
      return [new Date(year, month - 1, 1), new Date(year, month, 1)];
    }
    const [year, week] = value.split('-W').map(Number);
    const jan4 = new Date(year, 0, 4);
    const monday = new Date(year, 0, 4 - ((jan4.getDay() + 6) % 7) + (week - 1) * 7);
    const nextMonday = new Date(monday);
    nextMonday.setDate(monday.getDate() + 7);
    return [monday, nextMonday];
  },

  formatLocalDate(date) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  },

  getPeriodLabel() {
    if (this.startDate && this.endDate) {
      const format = value => new Date(`${value}T00:00:00`).toLocaleDateString();
      return `${format(this.startDate)} – ${format(this.endDate)}`;
    }
    const value = this.getPeriodValue();
    if (this.periodType === 'year') return value;
    if (this.periodType === 'month') {
      const [year, month] = value.split('-').map(Number);
      return new Date(year, month - 1, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    }
    const [start, endExclusive] = this.getPeriodBounds();
    const end = new Date(endExclusive);
    end.setDate(end.getDate() - 1);
    return `${start.toLocaleDateString()} – ${end.toLocaleDateString()}`;
  },

  filterByDate(items) {
    const [start, endExclusive] = this.getPeriodBounds();
    const startDate = this.formatLocalDate(start);
    const endDate = this.formatLocalDate(endExclusive);
    return items.filter(item => {
      const source = item.invoiceDate || item.createdAt || item.date;
      if (!source) return false;
      const date = /^\d{4}-\d{2}-\d{2}$/.test(String(source))
        ? String(source)
        : (() => {
          const parsed = new Date(source);
          return Number.isNaN(parsed.getTime()) ? '' : this.formatLocalDate(parsed);
        })();
      return date >= startDate && date < endDate;
    });
  },

  newestFirst(invoices) { return typeof Utils !== 'undefined' && Utils.sortInvoicesNewestFirst ? Utils.sortInvoicesNewestFirst(invoices) : invoices; },

  getCompletedInvoices(invoices) {
    const seen = new Set();
    return invoices.filter(invoice => {
      if (!['paid', 'complete'].includes(String(invoice.status || '').toLowerCase())) return false;
      const id = invoice.id;
      if (id && seen.has(id)) return false;
      if (id) seen.add(id);
      return true;
    });
  },

  getInvoiceRevenue(invoice) {
    const total = Number(invoice.grandTotal);
    if (!Number.isFinite(total) || invoice.totalGst === null || invoice.totalGst === undefined || invoice.totalGst === '') return null;
    const tax = Number(invoice.totalGst);
    return Number.isFinite(tax) && tax >= 0 ? total - tax : null;
  },

  getRevenueSummary(invoices) {
    return invoices.reduce((summary, invoice) => {
      const revenue = this.getInvoiceRevenue(invoice);
      if (!Number.isFinite(revenue)) summary.complete = false;
      else summary.total += revenue;
      return summary;
    }, { total: 0, complete: true });
  },

  getRefundedReturns(returns) {
    return returns.filter(row => String(row.status || '').toLowerCase() === 'refunded');
  },

  filterReturnsByDate(returns) {
    const [start, endExclusive] = this.getPeriodBounds();
    const startDate = this.formatLocalDate(start);
    const endDate = this.formatLocalDate(endExclusive);
    return returns.filter(row => {
      const date = this.getReturnDate(row);
      if (!date) return false;
      return date >= startDate && date < endDate;
    });
  },

  getReturnDate(row) {
    const source = row.refundedAt || row.createdAt || row.date;
    if (!source) return '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(source))) return String(source);
    const parsed = new Date(source);
    return Number.isNaN(parsed.getTime()) ? '' : this.formatLocalDate(parsed);
  },

  getRefundsForInvoice(invoice, returns) {
    return returns.filter(row => row.invoiceId && row.invoiceId === invoice.id)
      .reduce((sum, row) => sum + (Number(row.amount) || 0), 0);
  },

  getRefundSummary(returns, invoices) {
    return returns.reduce((summary, row) => {
      const amount = Number(row.amount);
      if (!Number.isFinite(amount) || amount < 0) {
        summary.complete = false;
        return summary;
      }
      let taxAmount = row.taxAmount === null || row.taxAmount === undefined || row.taxAmount === '' ? NaN : Number(row.taxAmount);
      if (!Number.isFinite(taxAmount) || taxAmount < 0 || taxAmount > amount) {
        const invoice = invoices.find(entry => String(entry.id) === String(row.invoiceId));
        const line = invoice?.items?.find(item => row.invoiceItemId && String(item.id) === String(row.invoiceItemId)) ||
          invoice?.items?.find(item => (row.productId && String(item.productId) === String(row.productId)) ||
            (row.productName && String(item.name).toLowerCase() === String(row.productName).toLowerCase()));
        const lineAmount = Number(line?.amount);
        const lineTax = Number(line?.gstAmount);
        taxAmount = Number.isFinite(lineAmount) && lineAmount > 0 && Number.isFinite(lineTax) && lineTax >= 0
          ? Number((amount * lineTax / lineAmount).toFixed(2))
          : NaN;
      }
      if (!Number.isFinite(taxAmount) || taxAmount < 0 || taxAmount > amount) {
        summary.complete = false;
        return summary;
      }
      summary.amount += amount;
      summary.taxAmount += taxAmount;
      summary.netAmount += amount - taxAmount;
      return summary;
    }, { amount: 0, taxAmount: 0, netAmount: 0, complete: true });
  },

  getInvoiceNetRevenue(invoice, returns, invoices) {
    const summary = this.getRefundSummary(returns.filter(row => String(row.invoiceId) === String(invoice.id)), invoices);
    const revenue = this.getInvoiceRevenue(invoice);
    return summary.complete && Number.isFinite(revenue) ? revenue - summary.netAmount : null;
  },

  // Employee (cashier) accounts cannot read product cost prices (column privilege in Supabase), and
  // Cloud.mapProduct turns the missing column into costPrice 0. Every cost-based figure (COGS, gross
  // profit, net profit, category profit) must therefore be reported as unavailable for them, never as 0.
  canViewCosts() {
    return !(typeof Cloud !== 'undefined' && Cloud.user && Cloud.role === 'cashier');
  },

  getCogsSummary(invoices, products, returns = []) {
    if (!this.canViewCosts()) return { total: 0, missingItems: Math.max(1, (invoices || []).length), complete: false };
    const productMap = new Map(products.map(product => [String(product.id), product]));
    let total = 0;
    let missingItems = 0;
    invoices.forEach(invoice => {
      if (!Array.isArray(invoice.items) || invoice.items.length === 0) {
        missingItems += 1;
        return;
      }
      invoice.items.forEach(item => {
        const product = productMap.get(String(item.productId));
        const rawCost = item.costPriceSnapshot ?? product?.costPrice;
        const cost = rawCost === '' || rawCost === null || rawCost === undefined ? NaN : Number(rawCost);
        const quantity = Number(item.quantity);
        if (!Number.isFinite(cost) || cost < 0 || !Number.isFinite(quantity) || quantity <= 0) {
          missingItems += 1;
          return;
        }
        total += cost * quantity;
      });
    });
    this.getRefundedReturns(returns).filter(row => row.disposition === 'resalable').forEach(row => {
      const product = productMap.get(String(row.productId));
      const cost = Number(product?.costPrice);
      const quantity = Number(row.quantity);
      if (Number.isFinite(cost) && cost >= 0 && Number.isFinite(quantity) && quantity > 0) total -= cost * quantity;
      else missingItems += 1;
    });
    return { total, missingItems, complete: missingItems === 0 };
  },

  calculateCogs(invoices, products) {
    const summary = this.getCogsSummary(invoices, products);
    return summary.complete ? summary.total : null;
  },

  downloadExcel() {
    const invoices = this.newestFirst(this.getCompletedInvoices(this.filterByDate(Storage.getAll('invoices'))));
    const expenses = this.filterByDate(Storage.getAll('expenses'));
    const products = Storage.getAll('products');
    const customers = Storage.getAll('customers');
    const allInvoices = this.getCompletedInvoices(Storage.getAll('invoices'));
    const returns = this.filterReturnsByDate(this.getRefundedReturns(Storage.getAll('returns')));
    const refundSummary = this.getRefundSummary(returns, allInvoices);
    const revenueSummary = this.getRevenueSummary(invoices);
    const revenue = refundSummary.complete && revenueSummary.complete
      ? revenueSummary.total - refundSummary.netAmount
      : null;
    const cogsSummary = this.getCogsSummary(invoices, products, returns);
    const cogs = cogsSummary.complete ? cogsSummary.total : null;
    const expenseTotal = expenses.reduce((sum, expense) => sum + (Number(expense.amount) || 0), 0);
    const grossProfit = cogs === null || revenue === null ? null : revenue - cogs;
    const netProfit = grossProfit === null || Cloud.user ? null : grossProfit - expenseTotal;
    const tax = refundSummary.complete
      ? invoices.reduce((sum, invoice) => sum + (Number(invoice.totalGst) || 0), 0) - refundSummary.taxAmount
      : null;
    const discounts = invoices.reduce((sum, invoice) => sum + (Number(invoice.totalDiscount) || 0), 0);
    const label = this.getPeriodLabel();
    const escape = value => String(value ?? '').replace(/[&<>"]/g, character => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'
    })[character]);
    const cell = (value, numeric = false) => numeric && (value === null || value === undefined || value === '' || !Number.isFinite(Number(value)))
      ? '<td>Unavailable</td>'
      : numeric
        ? `<td class="number" x:num="${Number(value)}">${Number(value)}</td>`
      : `<td>${escape(value)}</td>`;

    const salesRows = invoices.map(invoice => {
      const customer = customers.find(entry => entry.id === invoice.customerId);
      const invoiceReturns = returns.filter(row => row.invoiceId === invoice.id);
      const invoiceCost = this.getCogsSummary([invoice], products, invoiceReturns);
      const invoiceCogs = invoiceCost.complete ? invoiceCost.total : null;
      const invoiceRevenue = this.getInvoiceNetRevenue(invoice, returns, allInvoices);
      const quantity = (invoice.items || []).reduce((sum, item) => sum + (Number(item.quantity) || 0), 0);
      return `<tr>${[
        cell(invoice.invoiceDate || invoice.createdAt || ''),
        cell(invoice.invoiceNumber || 'Sale'),
        cell(customer ? customer.name : invoice.customerName || 'Walk-in customer'),
        cell(quantity, true),
        cell(invoice.paymentMethod || 'Cash'),
        cell(invoiceRevenue, true),
        cell(invoiceCogs, true),
        cell(invoiceCogs === null ? null : invoiceRevenue - invoiceCogs, true),
        cell(Number(invoice.totalGst) || 0, true),
        cell(Number(invoice.totalDiscount) || 0, true)
      ].join('')}</tr>`;
    }).join('');

    const productTotals = new Map();
    invoices.forEach(invoice => (invoice.items || []).forEach(item => {
      const name = item.name || 'Product';
      const current = productTotals.get(name) || { quantity: 0, sales: 0 };
      current.quantity += Number(item.quantity) || 0;
      current.sales += Number(item.amount) || 0;
      productTotals.set(name, current);
    }));
    const productRows = [...productTotals.entries()].sort((a, b) => b[1].sales - a[1].sales)
      .map(([name, total]) => `<tr>${cell(name)}${cell(total.quantity, true)}${cell(total.sales, true)}</tr>`).join('');
    const expenseRows = expenses.map(expense => `<tr>${cell(expense.date || expense.createdAt || '')}${cell(expense.category || 'Other')}${cell(expense.note || '')}${cell(Number(expense.amount) || 0, true)}</tr>`).join('');
    const generatedAt = new Date().toLocaleString();
    const reportFilename = this.startDate && this.endDate
      ? `easybill-sales-report-${this.startDate}-to-${this.endDate}.xls`
      : `easybill-sales-report-${this.periodType}-${this.getPeriodValue()}.xls`;
    const html = `<!DOCTYPE html><html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel"><head><meta charset="UTF-8"><style>
      body{font-family:Calibri,Arial,sans-serif;color:#1f2937}table{border-collapse:collapse;margin-bottom:22px;width:100%}
      td,th{border:1px solid #D6DECB;padding:8px 10px}th{background:#687C3E;color:#fff;font-weight:bold;text-align:left}
      .title{background:#3F542B;color:#fff;font-size:20px;font-weight:bold;padding:14px}
      .subtitle{background:#EDF2E6;color:#3F542B;font-weight:bold;padding:9px}
      .metric{background:#f0fdfa;font-weight:bold}.number{text-align:right;mso-number-format:"\\#\\,\\#\\#0\\.00"}
      .total{background:#e2e8f0;font-weight:bold}.profit{color:#047857;font-weight:bold}.loss{color:#b91c1c;font-weight:bold}
      </style></head><body><table>
      <tr><td colspan="4" class="title">EASYBILL | SALES &amp; PROFIT REPORT</td></tr>
      <tr><td class="metric">Reporting period</td><td colspan="3">${escape(label)}</td></tr>
      <tr><td class="metric">Generated</td><td colspan="3">${escape(generatedAt)}</td></tr>
      <tr><td colspan="4" class="subtitle">Financial summary</td></tr>
      <tr><th>Metric</th><th>Value (INR)</th><th>Metric</th><th>Value</th></tr>
      <tr><td>Sales revenue</td>${cell(revenue, true)}<td>Transactions</td>${cell(invoices.length, true)}</tr>
      <tr><td>Cost of goods sold</td>${cell(cogs, true)}<td>Units sold</td>${cell(invoices.reduce((sum, invoice) => sum + (invoice.items || []).reduce((qty, item) => qty + (Number(item.quantity) || 0), 0), 0), true)}</tr>
      <tr><td>Gross profit</td>${cell(grossProfit, true)}<td>Average sale</td>${cell(invoices.length ? revenue / invoices.length : 0, true)}</tr>
      <tr><td>Operating expenses</td>${cell(expenseTotal, true)}<td>GST collected</td>${cell(tax, true)}</tr>
      <tr><td class="${netProfit === null ? '' : netProfit >= 0 ? 'profit' : 'loss'}">${netProfit === null ? 'Net profit unavailable' : `Net ${netProfit >= 0 ? 'profit' : 'loss'}`}</td>${cell(netProfit, true)}<td>Total discounts</td>${cell(discounts, true)}</tr>
      <tr><td colspan="10" class="subtitle">Sales transactions</td></tr>
      <tr><th>Date</th><th>Invoice no.</th><th>Customer</th><th>Units</th><th>Payment</th><th>Sales (INR)</th><th>COGS (INR)</th><th>Gross profit (INR)</th><th>GST (INR)</th><th>Discount (INR)</th></tr>
      ${salesRows || '<tr><td colspan="10">No sales recorded for this period.</td></tr>'}
      <tr><td colspan="10" class="subtitle">Product sales summary</td></tr>
      <tr><th>Product</th><th colspan="2">Units sold</th><th colspan="2">Sales (INR)</th></tr>
      ${productRows || '<tr><td colspan="5">No product sales recorded for this period.</td></tr>'}
      <tr><td colspan="4" class="subtitle">Operating expenses</td></tr>
      <tr><th>Date</th><th>Category</th><th>Description</th><th>Amount (INR)</th></tr>
      ${expenseRows || '<tr><td colspan="4">No expenses recorded for this period.</td></tr>'}
      </table></body></html>`;
    const blob = new Blob(['\ufeff', html], { type: 'application/vnd.ms-excel;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = reportFilename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    Utils.toast('Excel report downloaded', 'success');
  },

  destroyCharts() {
    this.chartInstances.forEach(chart => chart.destroy());
    this.chartInstances = [];
  },

  renderCharts(invoices, products, revenue, cogs, expenses, netProfit, returns = [], allInvoices = invoices, expenseRows = []) {
    const palette = ['#687C3E', '#4f8dba', '#e5a33d', '#8b6bc1', '#d36a6a', '#3caaa0', '#718096', '#d17c4b'];
    const textColor = getComputedStyle(document.documentElement).getPropertyValue('--text-secondary').trim() || '#64748b';
    const primaryText = getComputedStyle(document.documentElement).getPropertyValue('--text-primary').trim() || '#111827';
    const gridColor = getComputedStyle(document.documentElement).getPropertyValue('--border').trim() || '#e2e8f0';
    const chartBg = getComputedStyle(document.documentElement).getPropertyValue('--bg-card').trim() || '#ffffff';
    const money = value => Utils.formatCurrency(value);
    // Axis tick labels only: on phones (<= 768px) long amounts such as ₹2,00,000.00 are shortened (₹2L, ₹50K) so the plot keeps its width.
    // Desktop widths keep the exact full-precision label. Tooltips and every data value still use money().
    const axisMoney = value => {
      if (!window.matchMedia || !window.matchMedia('(max-width: 768px)').matches) return money(value);
      const n = Number(value), a = Math.abs(n);
      if (!Number.isFinite(n) || a < 1000) return money(value);
      const fmt = (x, u) => '₹' + (Math.round(x * 100) / 100).toString().replace(/\.0+$/, '') + u;
      if (a >= 1e7) return fmt(n / 1e7, 'Cr');
      if (a >= 1e5) return fmt(n / 1e5, 'L');
      return fmt(n / 1e3, 'K');
    };
    const withOpacity = (hex, alpha) => {
      if (!hex || !hex.startsWith('#')) return hex || 'rgba(104, 124, 62, 0.18)';
      const full = hex.length === 4 ? hex.split('').map((ch, idx) => idx === 0 || idx === 1 || idx === 2 ? ch + ch : ch).join('') : hex;
      const value = full.replace('#', '');
      const bigint = parseInt(value, 16);
      const r = (bigint >> 16) & 255;
      const g = (bigint >> 8) & 255;
      const b = bigint & 255;
      return `rgba(${r}, ${g}, ${b}, ${alpha})`;
    };
    const buildGradient = (chart, startColor, endColor, vertical = false) => {
      const { ctx, chartArea } = chart;
      if (!chartArea) return startColor;
      const gradient = ctx.createLinearGradient(
        vertical ? 0 : chartArea.left,
        vertical ? chartArea.top : 0,
        vertical ? 0 : chartArea.right,
        vertical ? chartArea.bottom : 0
      );
      gradient.addColorStop(0, startColor);
      gradient.addColorStop(1, endColor);
      return gradient;
    };
    const axisOptions = {
      border: { display: false },
      grid: { color: withOpacity(gridColor, 0.7), drawTicks: false },
      ticks: { color: textColor, font: { size: 11 } }
    };
    const createChart = (id, config) => {
      const canvas = document.getElementById(id);
      if (!canvas) return;
      if (typeof Chart === 'undefined') {
        this.showChartEmpty(id, 'Charts are unavailable. Reload the app to retry.');
        return;
      }
      canvas.hidden = false;
      canvas.parentElement.querySelectorAll('.chart-empty').forEach(element => element.remove());
      try {
        this.chartInstances.push(new Chart(canvas, config));
      } catch (error) {
        console.error(`Unable to render ${id}:`, error);
        this.showChartEmpty(id, 'This chart could not be rendered.');
      }
    };

    // Last 12 calendar months, built only from stored completed invoices, refunded returns and expenses.
    const expensesDeviceOnly = typeof Cloud !== 'undefined' && Boolean(Cloud.user);
    const monthKeyOf = source => {
      if (!source) return '';
      const text = String(source);
      if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text.slice(0, 7);
      const parsed = new Date(source);
      return Number.isNaN(parsed.getTime()) ? '' : `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, '0')}`;
    };
    const financialMonths = [];
    const financialNow = new Date();
    for (let offset = 11; offset >= 0; offset--) {
      const date = new Date(financialNow.getFullYear(), financialNow.getMonth() - offset, 1);
      financialMonths.push({
        key: `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`,
        label: date.toLocaleDateString(undefined, { month: 'short' }),
        revenue: 0,
        cogs: 0,
        expenses: 0,
        revenueComplete: true,
        cogsComplete: true
      });
    }
    const financialMonthMap = new Map(financialMonths.map(month => [month.key, month]));
    const costsVisible = this.canViewCosts();
    if (!costsVisible) financialMonths.forEach(month => { month.cogsComplete = false; });
    const completedAll = this.getCompletedInvoices(allInvoices);
    completedAll.forEach(invoice => {
      const month = financialMonthMap.get(monthKeyOf(invoice.invoiceDate || invoice.createdAt));
      if (!month) return;
      const invoiceRevenue = this.getInvoiceRevenue(invoice);
      const invoiceCogs = this.getCogsSummary([invoice], products);
      if (Number.isFinite(invoiceRevenue)) month.revenue += invoiceRevenue;
      else month.revenueComplete = false;
      if (invoiceCogs.complete) month.cogs += invoiceCogs.total;
      else month.cogsComplete = false;
    });
    // Refunds reduce revenue (and restock cost for resalable items) in the month they were refunded,
    // exactly as the KPI cards do, so the chart and the cards agree.
    const productCostMap = new Map(products.map(product => [String(product.id), product]));
    this.getRefundedReturns(Storage.getAll('returns')).forEach(row => {
      const month = financialMonthMap.get(monthKeyOf(row.refundedAt || row.createdAt || row.date));
      if (!month) return;
      const refund = this.getRefundSummary([row], completedAll);
      if (refund.complete) month.revenue -= refund.netAmount;
      else month.revenueComplete = false;
      if (row.disposition === 'resalable' && costsVisible) {
        const cost = Number(productCostMap.get(String(row.productId))?.costPrice);
        const quantity = Number(row.quantity);
        if (Number.isFinite(cost) && cost >= 0 && Number.isFinite(quantity) && quantity > 0) month.cogs -= cost * quantity;
        else month.cogsComplete = false;
      }
    });
    Storage.getAll('expenses').forEach(expense => {
      const month = financialMonthMap.get(monthKeyOf(expense.invoiceDate || expense.createdAt || expense.date));
      if (month) month.expenses += Number(expense.amount) || 0;
    });
    const financialTrend = {
      labels: financialMonths.map(month => month.label),
      revenue: financialMonths.map(month => month.revenueComplete ? month.revenue : null),
      cogs: financialMonths.map(month => month.cogsComplete ? month.cogs : null),
      // Net profit = revenue - COGS - expenses. Expenses are device-only for cloud accounts, so
      // (like the Net Profit card) it is reported as unavailable rather than overstated.
      profit: financialMonths.map(month => month.revenueComplete && month.cogsComplete && !expensesDeviceOnly
        ? month.revenue - month.cogs - month.expenses : null)
    };
    const financialChartData = financialTrend;
    if (financialTrend.labels.length) createChart('financial-chart', {
      type: 'bar',
      data: {
        labels: financialTrend.labels,
        datasets: [
          { type: 'line', label: 'Revenue', data: financialChartData.revenue, borderColor: '#3F542B', backgroundColor: withOpacity('#3F542B', 0.14), fill: true, tension: 0.25, pointRadius: 2.5, pointBackgroundColor: '#3F542B', borderWidth: 2.5 },
          { type: 'line', label: 'COGS', data: financialChartData.cogs, borderColor: '#ed7052', backgroundColor: '#ed7052', tension: 0.25, pointRadius: 2, pointBackgroundColor: '#ed7052', borderWidth: 2 },
          { type: 'bar', label: 'Net profit', data: financialChartData.profit, backgroundColor: withOpacity('#2da394', 0.88), borderColor: '#2da394', borderWidth: 1, borderRadius: 5, barThickness: 15, maxBarThickness: 19 }
        ]
      },
      options: {
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        animation: { duration: 700, easing: 'easeOutQuart' },
        plugins: {
          legend: { position: 'top', align: 'end', labels: { color: textColor, usePointStyle: true, pointStyle: 'circle', padding: 14, font: { size: 11, weight: '600' } } },
          tooltip: {
            backgroundColor: 'rgba(15, 23, 42, 0.92)',
            titleColor: '#ffffff',
            bodyColor: '#e2e8f0',
            borderWidth: 0,
            padding: 10,
            callbacks: {
              label: context => ` ${context.dataset.label}: ${Number.isFinite(context.raw) ? money(context.raw) : 'Unavailable'}`,
              afterBody: () => !costsVisible ? ['COGS and profit are not available for employee accounts'] : expensesDeviceOnly ? ['Net profit unavailable: expenses are stored on this device only'] : []
            }
          }
        },
        scales: {
          x: {
            ...axisOptions,
            grid: { display: false },
            ticks: { ...axisOptions.ticks, maxRotation: 0, autoSkip: true, maxTicksLimit: 12 }
          },
          y: {
            ...axisOptions,
            beginAtZero: true,
            ticks: { ...axisOptions.ticks, callback: value => axisMoney(value) }
          }
        }
      }
    });

    const paymentData = this.getPaymentTotals(invoices);
    if (paymentData.length) {
      const centerTotal = {
        id: 'paymentTotal',
        afterDraw(chart) {
          const { ctx, chartArea } = chart;
          if (!chartArea) return;
          const centerX = (chartArea.left + chartArea.right) / 2;
          const centerY = (chartArea.top + chartArea.bottom) / 2;
          ctx.save();
          ctx.textAlign = 'center';
          ctx.fillStyle = textColor;
          ctx.font = '600 11px sans-serif';
          ctx.fillText('TOTAL SALES', centerX, centerY - 8);
          ctx.fillStyle = primaryText;
          ctx.font = '700 15px sans-serif';
          ctx.fillText(money(paymentData.reduce((sum, method) => sum + method.amount, 0)), centerX, centerY + 18);
          ctx.restore();
        }
      };
      createChart('payment-chart', {
        type: 'doughnut',
        data: {
          labels: paymentData.map(method => method.name),
          datasets: [{
            data: paymentData.map(method => method.amount),
            backgroundColor: paymentData.map(method => ({ cash: '#3F542B', upi: '#ed7052', card: '#e9aa38', bank_transfer: '#2da394', store_credit: '#8A9E5F', other: '#8b9a82', unallocated: '#a4ad9a' }[method.key] || '#8b9a82')),
            borderColor: chartBg,
            borderWidth: 4,
            hoverOffset: 12
          }]
        },
        plugins: [centerTotal],
        options: {
          maintainAspectRatio: false,
          cutout: '68%',
          animation: { duration: 700, easing: 'easeOutCubic' },
          plugins: {
            legend: {
              position: 'bottom',
              align: 'center',
              labels: {
                color: textColor,
                usePointStyle: true,
                pointStyle: 'circle',
                padding: 16,
                font: { size: 12, weight: '600' }
              }
            },
            tooltip: {
              backgroundColor: 'rgba(15, 23, 42, 0.92)',
              padding: 10,
              callbacks: {
                label: context => {
                  const total = context.dataset.data.reduce((sum, value) => sum + value, 0);
                  const percent = total ? (context.raw / total * 100).toFixed(1) : '0.0';
                  return ` ${context.label}: ${money(context.raw)} (${percent}%)`;
                }
              }
            }
          }
        }
      });
    } else {
      this.showChartEmpty('payment-chart', 'No payment data for this period');
    }

    const expenseTotals = new Map();
    expenseRows.forEach(expense => {
      const category = expense.category || 'Other';
      expenseTotals.set(category, (expenseTotals.get(category) || 0) + (Number(expense.amount) || 0));
    });
    const expenseCategories = [...expenseTotals.entries()].sort((a, b) => b[1] - a[1]);
    if (expenseCategories.length) {
      createChart('expenses-chart', {
        type: 'bar',
        data: {
          labels: expenseCategories.map(([category]) => category),
          datasets: [{
            label: 'Expenses',
            data: expenseCategories.map(([, amount]) => amount),
            backgroundColor: expenseCategories.map((_, index) => ['#3F542B', '#2da394', '#e9aa38', '#ed7052'][index % 4]),
            borderRadius: 8,
            borderSkipped: false,
            barThickness: 14,
            maxBarThickness: 18
          }]
        },
        options: {
          indexAxis: 'y',
          maintainAspectRatio: false,
          animation: { duration: 650 },
          plugins: {
            legend: { display: false },
            tooltip: { callbacks: { label: context => ` ${money(context.raw)}` } }
          },
          scales: {
            x: { ...axisOptions, beginAtZero: true, ticks: { ...axisOptions.ticks, callback: value => axisMoney(value) } },
            y: { ...axisOptions, grid: { display: false }, ticks: { ...axisOptions.ticks, font: { size: 11, weight: '600' } } }
          }
        }
      });
    } else {
      this.showChartEmpty('expenses-chart', 'No expenses recorded for this period');
    }

    const grossProfit = Number.isFinite(revenue) && Number.isFinite(cogs) ? revenue - cogs : null;
    const flowRevenue = revenue;
    const flowCogs = cogs;
    const flowGrossProfit = grossProfit;
    const flowExpenses = expenses;
    const flowNetProfit = netProfit;
    const flowAmounts = [flowRevenue, flowCogs, flowGrossProfit, flowExpenses, flowNetProfit];
    const availableFlowValues = flowAmounts.some(Number.isFinite);
    if (availableFlowValues) {
      const flowRanges = [
        Number.isFinite(flowRevenue) ? [0, flowRevenue] : null,
        Number.isFinite(flowRevenue) && Number.isFinite(flowGrossProfit) ? [flowGrossProfit, flowRevenue] : null,
        Number.isFinite(flowGrossProfit) ? [0, flowGrossProfit] : null,
        Number.isFinite(flowGrossProfit) && Number.isFinite(flowNetProfit) ? [flowNetProfit, flowGrossProfit] : null,
        Number.isFinite(flowNetProfit) ? [0, flowNetProfit] : null
      ];
      const flowPlugin = {
        id: 'reportWaterfallLabels',
        afterDatasetsDraw(chart) {
          const meta = chart.getDatasetMeta(0);
          const ctx = chart.ctx;
          ctx.save();
          ctx.font = '600 11px sans-serif';
          ctx.textAlign = 'center';
          ctx.fillStyle = primaryText;
          meta.data.forEach((bar, index) => {
            if (!flowRanges[index]) return;
            const props = bar.getProps(['x', 'y', 'base'], true);
            ctx.fillText(money(Math.abs(flowAmounts[index])), props.x, Math.min(props.y, props.base) - 7);
          });
          ctx.restore();
        }
      };
      createChart('sales-trend-chart', {
        type: 'bar',
        data: {
          labels: ['Revenue', 'COGS', 'Gross profit', 'Expenses', 'Net profit'],
          datasets: [{
            label: 'Amount',
            data: flowRanges,
            backgroundColor: ['#3F542B', '#ed7052', '#8A9E5F', '#e9aa38', '#2da394'],
            borderColor: ['#3F542B', '#ed7052', '#8A9E5F', '#e9aa38', '#2da394'],
            borderWidth: 1,
            borderRadius: 8,
            borderSkipped: false,
            barThickness: 48
          }]
        },
        plugins: [flowPlugin],
        options: {
          maintainAspectRatio: false,
          animation: { duration: 700, easing: 'easeOutQuart' },
          plugins: {
            legend: { display: false },
            tooltip: {
              backgroundColor: 'rgba(15, 23, 42, 0.92)',
              titleColor: '#ffffff',
              bodyColor: '#e2e8f0',
              padding: 10,
              callbacks: {
                label: context => ` ${context.label}: ${Number.isFinite(flowAmounts[context.dataIndex]) ? money(flowAmounts[context.dataIndex]) : 'Unavailable'}`
              }
            }
          },
          scales: {
            x: { ...axisOptions, grid: { display: false }, ticks: { ...axisOptions.ticks, maxRotation: 0, font: { size: 10 } } },
            y: {
              ...axisOptions,
              beginAtZero: true,
              suggestedMin: Math.min(0, ...flowAmounts.filter(Number.isFinite)),
              suggestedMax: Math.max(0, ...flowAmounts.filter(Number.isFinite)),
              ticks: { ...axisOptions.ticks, callback: value => axisMoney(value) }
            }
          }
        }
      });
    } else {
      this.showChartEmpty('sales-trend-chart', 'No sales data for this period');
    }

    const topProducts = this.getTopProducts(invoices).slice(0, 8);
    if (topProducts.length) {
      createChart('products-chart', {
        type: 'bar',
        data: {
          labels: topProducts.map(product => product.name),
          datasets: [{
            label: 'Sales',
            data: topProducts.map(product => product.revenue),
            backgroundColor: topProducts.map(() => withOpacity('#687C3E', 0.94)),
            borderColor: topProducts.map(() => '#3F542B'),
            borderWidth: 1,
            borderRadius: 10,
            borderSkipped: false,
            barThickness: 18,
            maxBarThickness: 24
          }]
        },
        options: {
          indexAxis: 'y',
          maintainAspectRatio: false,
          animation: { duration: 700, easing: 'easeOutQuart' },
          plugins: {
            legend: { display: false },
            tooltip: {
              backgroundColor: 'rgba(15, 23, 42, 0.92)',
              padding: 10,
              callbacks: {
                label: context => ` Sales: ${money(context.raw)}`,
                afterLabel: context => `Quantity sold: ${topProducts[context.dataIndex].qty}`
              }
            }
          },
          scales: {
            x: {
              ...axisOptions,
              beginAtZero: true,
              ticks: {
                ...axisOptions.ticks,
                callback: value => axisMoney(value)
              }
            },
            y: {
              ...axisOptions,
              grid: { display: false },
              ticks: { ...axisOptions.ticks, font: { size: 11 } }
            }
          }
        }
      });
    } else {
      this.showChartEmpty('products-chart', 'No product sales for this period');
    }

    const categorySales = this.getCategorySales(invoices, products);
    if (categorySales.length) {
      createChart('category-chart', {
        type: 'bar',
        data: {
          labels: categorySales.map(group => group.name),
          datasets: [
            { label: 'Sales volume', data: categorySales.map(group => group.sales), backgroundColor: withOpacity('#3F542B', 0.94), borderColor: '#3F542B', borderRadius: 5, borderSkipped: false },
            { label: 'Sales profit', data: categorySales.map(group => group.profitComplete ? group.profit : null), backgroundColor: withOpacity('#2da394', 0.92), borderColor: '#2da394', borderRadius: 5, borderSkipped: false }
          ]
        },
        options: {
          maintainAspectRatio: false,
          interaction: { mode: 'index', intersect: false },
          animation: { duration: 650 },
          plugins: {
            legend: { position: 'top', align: 'end', labels: { color: textColor, usePointStyle: true, pointStyle: 'rectRounded', padding: 14, font: { size: 11, weight: '600' } } },
            tooltip: {
              callbacks: {
                label: context => ` ${context.dataset.label}: ${context.raw === null ? 'Unavailable' : money(context.raw)}`,
                afterBody: items => items.length ? [`Quantity sold: ${categorySales[items[0].dataIndex].qty}`] : []
              }
            }
          },
          scales: {
            x: { ...axisOptions, grid: { display: false }, ticks: { ...axisOptions.ticks, maxRotation: 0, font: { size: 9 } } },
            y: { ...axisOptions, beginAtZero: true, ticks: { ...axisOptions.ticks, callback: value => axisMoney(value) } }
          }
        }
      });
    } else {
      this.showChartEmpty('category-chart', 'No category data available');
    }

    const stockLevelData = this.getStockAnalysis(products);
    if (stockLevelData.length) {
      const stockStatusPlugin = {
        id: 'reportStockStatus',
        afterDatasetsDraw(chart) {
          const ctx = chart.ctx;
          const meta = chart.getDatasetMeta(0);
          ctx.save();
          ctx.font = '600 10px sans-serif';
          ctx.textAlign = 'right';
          meta.data.forEach((bar, index) => {
            const status = stockLevelData[index].status;
            ctx.fillStyle = status === 'critical' ? '#b42318' : status === 'low' ? '#bf573e' : '#3F542B';
            ctx.fillText(status === 'critical' ? 'Critical' : status === 'low' ? 'Low stock' : 'Healthy', chart.chartArea.right - 4, bar.y + 4);
          });
          ctx.restore();
        }
      };
      createChart('stock-chart', {
        type: 'bar',
        data: {
          labels: stockLevelData.map(item => item.name),
          datasets: [
            {
              label: 'Current stock',
              data: stockLevelData.map(item => item.displayStock),
              backgroundColor: '#3F542B',
              borderColor: '#3F542B',
              borderWidth: 1,
              borderRadius: 7,
              borderSkipped: false
            },
            {
              label: 'Minimum level',
              data: stockLevelData.map(item => item.threshold),
              backgroundColor: '#ed7052',
              borderColor: '#cf5e43',
              borderWidth: 1,
              borderRadius: 7,
              borderSkipped: false
            },
            {
              label: 'Optimal level',
              data: stockLevelData.map(item => item.optimal),
              backgroundColor: '#2da394',
              borderColor: '#258d80',
              borderWidth: 1,
              borderRadius: 7,
              borderSkipped: false
            }
          ]
        },
        plugins: [stockStatusPlugin],
        options: {
          indexAxis: 'y',
          maintainAspectRatio: false,
          animation: { duration: 650 },
          plugins: {
            legend: {
              display: true,
              position: 'top',
              align: 'end',
              labels: { color: textColor, usePointStyle: true, pointStyle: 'rectRounded', padding: 12, font: { size: 10, weight: '600' } }
            },
            tooltip: {
              callbacks: {
                label: context => ` ${context.dataset.label}: ${context.raw} ${stockLevelData[context.dataIndex].unit}`,
                afterLabel: context => context.datasetIndex === 2 ? 'Optimal = 2 × minimum level' : ''
              }
            }
          },
          scales: {
            x: {
              ...axisOptions,
              beginAtZero: true,
              ticks: { ...axisOptions.ticks, callback: value => `${value}` }
            },
            y: {
              ...axisOptions,
              grid: { display: false },
              ticks: { ...axisOptions.ticks, font: { size: 11 } }
            }
          }
        }
      });
    } else {
      this.showChartEmpty('stock-chart', 'No stock data available');
    }
  },

  showChartEmpty(canvasId, message) {
    const canvas = document.getElementById(canvasId);
    if (!canvas) return;
    canvas.hidden = true;
    canvas.parentElement.querySelectorAll('.chart-empty').forEach(element => element.remove());
    const empty = document.createElement('div');
    empty.className = 'chart-empty';
    empty.textContent = message;
    canvas.parentElement.appendChild(empty);
  },

  getPaymentTotals(invoices) {
    const methodLabels = {
      cash: 'Cash', upi: 'UPI', card: 'Card', bank_transfer: 'Bank transfer',
      store_credit: 'Store credit', other: 'Other', unallocated: 'Unallocated'
    };
    const totals = new Map();
    this.getCompletedInvoices(invoices).forEach(invoice => {
      const payments = Array.isArray(invoice.payments) ? invoice.payments : [];
      const allocations = payments.length
        ? payments.filter(payment => ['recorded', 'confirmed', ''].includes(String(payment.status || 'recorded').toLowerCase()))
        : [{ method: String(invoice.paymentMethod || '').toLowerCase() === 'split payment' ? 'unallocated' : invoice.paymentMethod || 'other', amount: invoice.grandTotal, status: 'recorded' }];
      allocations.forEach(payment => {
        const amount = Number(payment.amount);
        if (!Number.isFinite(amount) || amount <= 0) return;
        const rawMethod = String(payment.method || 'other').trim().toLowerCase().replace(/[ -]+/g, '_');
        const method = methodLabels[rawMethod] ? rawMethod : 'other';
        const current = totals.get(method) || { key: method, name: methodLabels[method], amount: 0 };
        current.amount += amount;
        totals.set(method, current);
      });
    });
    return [...totals.values()].filter(method => method.amount > 0);
  },

  getSalesTrend(invoices, products, returns = [], allInvoices = invoices) {
    const [start, endExclusive] = this.getPeriodBounds();
    const days = Math.max(1, Math.ceil((endExclusive - start) / 86400000));
    const monthly = days > 62;
    const cursor = new Date(start);
    if (monthly) cursor.setDate(1);
    const totals = new Map();
    this.getCompletedInvoices(invoices).forEach(invoice => {
      const source = invoice.invoiceDate || invoice.createdAt;
      if (!source) return;
      const date = /^\d{4}-\d{2}-\d{2}$/.test(String(source))
        ? String(source)
        : (() => {
          const parsed = new Date(source);
          return Number.isNaN(parsed.getTime()) ? '' : this.formatLocalDate(parsed);
        })();
      if (!date) return;
      const key = monthly ? date.slice(0, 7) : date;
      const current = totals.get(key) || { revenue: 0, cogs: 0, cogsComplete: true, revenueComplete: true };
      const invoiceRevenue = this.getInvoiceRevenue(invoice);
      if (Number.isFinite(invoiceRevenue)) current.revenue += invoiceRevenue;
      else current.revenueComplete = false;
      const cogs = this.getCogsSummary([invoice], products);
      if (cogs.complete) current.cogs += cogs.total;
      else current.cogsComplete = false;
      totals.set(key, current);
    });
    const productMap = new Map(products.map(product => [String(product.id), product]));
    this.getRefundedReturns(returns).forEach(row => {
      const date = this.getReturnDate(row);
      if (!date) return;
      const key = monthly ? date.slice(0, 7) : date;
      const current = totals.get(key) || { revenue: 0, cogs: 0, cogsComplete: true, revenueComplete: true };
      const refund = this.getRefundSummary([row], allInvoices);
      if (refund.complete) current.revenue -= refund.netAmount;
      else current.revenueComplete = false;
      if (row.disposition === 'resalable') {
        const product = productMap.get(String(row.productId));
        const cost = Number(product?.costPrice);
        const quantity = Number(row.quantity);
        if (Number.isFinite(cost) && cost >= 0 && Number.isFinite(quantity) && quantity > 0) current.cogs -= cost * quantity;
        else current.cogsComplete = false;
      }
      totals.set(key, current);
    });

    const labels = [];
    const revenue = [];
    const cogs = [];
    const profit = [];
    while (cursor < endExclusive) {
      const key = monthly ? this.formatLocalDate(cursor).slice(0, 7) : this.formatLocalDate(cursor);
      const current = totals.get(key) || { revenue: 0, cogs: 0, cogsComplete: true, revenueComplete: true };
      labels.push(monthly
        ? cursor.toLocaleDateString(undefined, { month: 'short', year: 'numeric' })
        : cursor.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }));
      revenue.push(current.revenueComplete ? current.revenue : null);
      cogs.push(current.cogsComplete ? current.cogs : null);
      profit.push(current.cogsComplete && current.revenueComplete ? current.revenue - current.cogs : null);
      if (monthly) cursor.setMonth(cursor.getMonth() + 1);
      else cursor.setDate(cursor.getDate() + 1);
    }
    return { labels, revenue, cogs, profit };
  },

  getTopProducts(invoices) {
    const productStats = new Map();
    invoices.forEach(invoice => {
      if (!Array.isArray(invoice.items)) return;
      invoice.items.forEach(item => {
        const name = item.name || 'Product';
        const key = item.productId ? `id:${item.productId}` : `name:${name}`;
        const current = productStats.get(key) || { name, qty: 0, revenue: 0 };
        current.qty += Number(item.quantity) || 0;
        current.revenue += Number(item.amount) || 0;
        productStats.set(key, current);
      });
    });
    return [...productStats.values()].sort((a, b) => b.revenue - a.revenue);
  },

  getCategorySales(invoices, products) {
    const productMap = new Map(products.map(product => [String(product.id), product]));
    const categoryTotals = new Map();
    invoices.forEach(invoice => {
      if (!Array.isArray(invoice.items)) return;
      invoice.items.forEach(item => {
        const product = productMap.get(String(item.productId));
        const groupCode = item.hsn || product?.hsn || '';
        const label = String(groupCode).trim() || 'Uncategorized';
        const current = categoryTotals.get(label) || { name: label, sales: 0, profit: 0, profitComplete: true, qty: 0 };
        const quantity = Number(item.quantity) || 0;
        const saleValue = (Number(item.amount) || 0) - (Number(item.gstAmount) || 0);
        const costValue = this.canViewCosts() ? Number(item.costPriceSnapshot ?? product?.costPrice) : NaN;
        current.sales += saleValue;
        if (Number.isFinite(costValue) && costValue >= 0 && quantity > 0) current.profit += saleValue - costValue * quantity;
        else current.profitComplete = false;
        current.qty += quantity;
        categoryTotals.set(label, current);
      });
    });
    return [...categoryTotals.values()].sort((a, b) => b.sales - a.sales).slice(0, 6);
  },

  getStockLevels(products) {
    const stockLevels = products.map(product => {
      const stock = Number(product.stock);
      const threshold = product.lowStockThreshold === undefined || product.lowStockThreshold === null || product.lowStockThreshold === ''
        ? 5
        : Number(product.lowStockThreshold);
      return {
        name: product.name || 'Product',
        stock,
        threshold,
        unit: product.unit || 'units',
        low: stock <= threshold,
        displayStock: stock
      };
    }).filter(item => Number.isFinite(item.stock) && item.stock >= 0 && Number.isFinite(item.threshold) && item.threshold >= 0);
    const lowStock = stockLevels.filter(item => item.low)
      .sort((a, b) => a.stock - b.stock);
    return (lowStock.length ? lowStock : stockLevels.sort((a, b) => a.stock - b.stock)).slice(0, 8);
  },

  // Stock status for every tracked product, worst first. The database stores only a minimum
  // (low-stock threshold), so the optimal level is derived as 2 x minimum.
  //   Critical: out of stock or at/below half the minimum   Low: at/below the minimum   Healthy: above it
  getStockAnalysis(products) {
    const rank = { critical: 0, low: 1, healthy: 2 };
    return products
      .filter(product => product.trackStock !== false)
      .map(product => {
        const stock = Number(product.stock);
        const threshold = product.lowStockThreshold === undefined || product.lowStockThreshold === null || product.lowStockThreshold === ''
          ? 5
          : Number(product.lowStockThreshold);
        const status = stock <= 0 || stock <= threshold / 2 ? 'critical' : stock <= threshold ? 'low' : 'healthy';
        return { name: product.name || 'Product', stock, threshold, optimal: threshold * 2, unit: product.unit || 'units', status, low: status !== 'healthy', displayStock: stock };
      })
      .filter(item => Number.isFinite(item.stock) && item.stock >= 0 && Number.isFinite(item.threshold) && item.threshold >= 0)
      .sort((a, b) => rank[a.status] - rank[b.status] || a.stock - b.stock)
      .slice(0, 8);
  },

  renderTopProductsList(invoices) {
    const sorted = this.getTopProducts(invoices).slice(0, 5);
    const maxRevenue = Math.max(...sorted.map(product => product.revenue), 1);

    if (!sorted.length) {
      return `<div class="empty-state" style="padding: 24px;"><p>No product sales recorded yet.</p></div>`;
    }

    return `
      <div class="table-wrapper" style="border: none; border-radius: 0;">
        <table class="data-table">
          <thead>
            <tr>
              <th>Rank</th>
              <th>Product</th>
              <th>Qty Sold</th>
              <th>Total Sales</th>
            </tr>
          </thead>
          <tbody>
            ${sorted.map((p, index) => `
              <tr>
                <td><strong style="display:inline-grid;place-items:center;min-width:26px;height:26px;border-radius:8px;background:${index === 0 ? '#e9aa38' : 'var(--border)'};color:#263126;">${index + 1}</strong></td>
                <td><strong style="color: var(--text-primary);">${Utils.escapeHtml(p.name)}</strong><div style="height:6px;background:#EDF2E6;border-radius:6px;margin-top:5px;overflow:hidden;"><div style="width:${p.revenue / maxRevenue * 100}%;height:100%;background:linear-gradient(90deg,#3F542B,#A7B58A);border-radius:6px;"></div></div></td>
                <td>${p.qty} pcs</td>
                <td><strong style="color: var(--accent);">${Utils.formatCurrency(p.revenue)}</strong></td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    `;
  },

  openAddExpenseModal() {
    const overlay = document.getElementById('modal-overlay');
    overlay.innerHTML = `
      <div class="modal" style="max-width: 440px;">
        <div class="modal-header">
          <h3 class="modal-title">Log Business Expense</h3>
          <button class="modal-close" onclick="Reports.closeModal()"><i data-lucide="x"></i></button>
        </div>
        <div class="modal-body">
          <form id="expense-form" onsubmit="Reports.saveExpense(event)">
            <div class="form-group">
              <label class="form-label">Category <span class="required">*</span></label>
              <select class="form-control" name="category" required>
                <option value="Rent">Shop Rent</option>
                <option value="Utilities">Electricity / Internet / Utilities</option>
                <option value="Salaries">Staff Salary</option>
                <option value="Supplies">Office / Packaging Supplies</option>
                <option value="Transport">Transport / Delivery</option>
                <option value="Other">Other Expense</option>
              </select>
            </div>
            <div class="form-group">
              <label class="form-label">Amount (₹) <span class="required">*</span></label>
              <input type="number" class="form-control" name="amount" required min="0.01" step="0.01" placeholder="e.g. 5000">
            </div>
            <div class="form-group">
              <label class="form-label">Notes / Description</label>
              <input type="text" class="form-control" name="note" placeholder="e.g. September electricity bill">
            </div>
          </form>
        </div>
        <div class="modal-footer">
          <button class="btn btn-secondary" onclick="Reports.closeModal()">Cancel</button>
          <button class="btn btn-primary" onclick="document.getElementById('expense-form').requestSubmit()">
            <i data-lucide="check"></i> Save Expense
          </button>
        </div>
      </div>
    `;
    overlay.classList.add('active');
    Icons.renderAll();
  },

  closeModal() {
    document.getElementById('modal-overlay').classList.remove('active');
  },

  saveExpense(e) {
    e.preventDefault();
    const form = e.target;
    const data = {
      category: form.category.value,
      amount: parseFloat(form.amount.value) || 0,
      note: form.note.value.trim()
    };
    Storage.add('expenses', data);
    Utils.toast('Expense recorded', 'success');
    this.closeModal();
    this.render();
  },

  deleteExpense(id) {
    Storage.delete('expenses', id);
    Utils.toast('Expense deleted', 'success');
    this.render();
  }
};

// If Sales Reports is open when the invoice list changes (new sale, background sync), redraw it in place.
// Waits while the user is typing or a dialog is open, so nothing they are doing is disturbed.
if (typeof window !== 'undefined') {
  window.addEventListener('easybill:invoices-changed', () => {
    clearTimeout(Reports._liveTimer);
    let tries = 0;
    const attempt = () => {
      if (typeof App === 'undefined' || App.currentView !== 'reports') return;
      if (App.isUserBusy() && tries++ < 10) { Reports._liveTimer = setTimeout(attempt, 500); return; }
      if (!App.isUserBusy()) Reports.render();
    };
    Reports._liveTimer = setTimeout(attempt, 50);
  });
}
