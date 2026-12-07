/* ============================================
   EASYBILL — Dashboard Module (Insights & Right Panel Quick Actions)
   ============================================ */

const Dashboard = {
  render() {
    const allInvoices = Storage.getAll('invoices');
    const invoices = allInvoices.filter(invoice => ['paid', 'complete'].includes(String(invoice.status || '').toLowerCase()));
    const customers = Storage.getAll('customers');
    const products = Storage.getAll('products');
    const expenses = Storage.getAll('expenses');
    const refundedReturns = Storage.getAll('returns').filter(row => String(row.status || '').toLowerCase() === 'refunded');

    // Filter today's sales
    const todayStr = new Date().toDateString();
    const todayInvoices = invoices.filter(inv => new Date(inv.invoiceDate || inv.createdAt || Date.now()).toDateString() === todayStr);
    const todayReturns = refundedReturns.filter(row => Reports.getReturnDate(row) === Reports.formatLocalDate(new Date()));
    const todaySales = Reports.getRevenueSummary(todayInvoices);
    const todayRefundSummary = Reports.getRefundSummary(todayReturns, invoices);
    const todayRevenue = todaySales.complete && todayRefundSummary.complete
      ? todaySales.total - todayRefundSummary.netAmount
      : null;

    // Calculate overall revenue & profits
    const revenueSummary = Reports.getRevenueSummary(invoices);
    const refundSummary = Reports.getRefundSummary(refundedReturns, invoices);
    const totalRevenue = revenueSummary.complete && refundSummary.complete
      ? revenueSummary.total - refundSummary.netAmount
      : null;
    
    // COGS
    const cogsSummary = Reports.getCogsSummary(invoices, products, refundedReturns);
    const totalCogs = cogsSummary.total;
    const missingCostItems = cogsSummary.missingItems;

    const totalExpenses = expenses.reduce((sum, e) => sum + (parseFloat(e.amount) || 0), 0);
    const cloudExpensesUnavailable = Boolean(Cloud.user);
    const netProfit = missingCostItems || cloudExpensesUnavailable || totalRevenue === null
      ? null
      : totalRevenue - totalCogs - totalExpenses;

    const lowStockProducts = products.filter(product => {
      const stock = Number(product.stock) || 0;
      const threshold = Number(product.lowStockThreshold ?? 5) || 0;
      return stock > 0 && stock <= threshold;
    });

    const recentInvoices = [...invoices].sort((a, b) =>
      new Date(b.createdAt || b.invoiceDate) - new Date(a.createdAt || a.invoiceDate)
    ).slice(0, 6);

    const content = document.getElementById('page-content');
    content.innerHTML = `
      <div class="animate-fade-in dashboard-layout">
        <!-- Main Insights Column (Left ~75%) -->
        <div class="dashboard-main-insights">
          <!-- Top KPI Stats Grid -->
          <div class="stats-grid">
            <div class="stat-card stagger-item">
              <div class="stat-card-header">
                <span class="stat-card-label">Today's Sales</span>
                <div class="stat-card-icon teal">
                  <i data-lucide="zap"></i>
                </div>
              </div>
              <div class="stat-card-value">${todayRevenue === null ? 'Unavailable' : Utils.formatCurrency(todayRevenue)}</div>
              <div class="stat-card-sub">${todayInvoices.length} orders today${todayRevenue === null ? '; tax or refund details incomplete' : ''}</div>
            </div>

            <div class="stat-card stagger-item">
              <div class="stat-card-header">
                <span class="stat-card-label">Total Revenue</span>
                <div class="stat-card-icon blue">
                  <i data-lucide="indian-rupee"></i>
                </div>
              </div>
              <div class="stat-card-value">${totalRevenue === null ? 'Unavailable' : Utils.formatCurrency(totalRevenue)}</div>
              <div class="stat-card-sub">${invoices.length} completed invoices${totalRevenue === null ? '; tax or refund details incomplete' : ''}</div>
            </div>

            <div class="stat-card stagger-item">
              <div class="stat-card-header">
                <span class="stat-card-label">Net Profit</span>
                <div class="stat-card-icon green">
                  <i data-lucide="trending-up"></i>
                </div>
              </div>
              <div class="stat-card-value" style="color: ${netProfit === null ? 'var(--text-muted)' : netProfit >= 0 ? 'var(--success)' : 'var(--danger)'};">
                ${netProfit === null ? 'Unavailable' : Utils.formatCurrency(netProfit)}
              </div>
              <div class="stat-card-sub">${netProfit === null ? (cloudExpensesUnavailable ? 'Expenses are not synced to Supabase' : totalRevenue === null ? 'Invoice tax or refund details are incomplete' : `${missingCostItems} item cost(s) are not recorded`) : 'Sales less returns, COGS & expenses'}</div>
            </div>

            <div class="stat-card stagger-item">
              <div class="stat-card-header">
                <span class="stat-card-label">Catalog & Stock</span>
                <div class="stat-card-icon ${lowStockProducts.length > 0 ? 'orange' : 'teal'}">
                  <i data-lucide="package"></i>
                </div>
              </div>
              <div class="stat-card-value">${products.length}</div>
              <div class="stat-card-sub">
                ${lowStockProducts.length > 0 ? `<span style="color: var(--danger); font-weight: 700;">⚠️ ${lowStockProducts.length} low stock items</span>` : 'Stock healthy'}
              </div>
            </div>
          </div>

          <!-- Business Performance Visual Insight -->
          <div class="card stagger-item" style="padding: 20px;">
            <div class="card-header" style="border: none; padding: 0 0 16px 0; margin: 0;">
              <h3 class="card-title">Business Overview & Insights</h3>
              <button class="btn btn-secondary btn-sm" onclick="App.navigate('reports')">
                Full Report <i data-lucide="arrow-right"></i>
              </button>
            </div>
            
            <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 20px;">
              <!-- Revenue vs Net Profit mini bar bar -->
              <div style="background: var(--bg-primary); padding: 16px; border-radius: var(--radius-md); border: 1px solid var(--border);">
                <span style="font-size: 13px; font-weight: 600; color: var(--text-muted); display: block; margin-bottom: 8px;">Profit Margin Summary</span>
                <div style="font-size: 22px; font-weight: 800; color: var(--text-primary); margin-bottom: 12px;">
                  ${netProfit === null ? 'Unavailable' : `${totalRevenue > 0 ? ((netProfit / totalRevenue) * 100).toFixed(1) : 0}%`} <small style="font-size: 13px; font-weight: 500; color: var(--text-muted);">Net Margin</small>
                </div>
                <div style="height: 8px; background: var(--border); border-radius: 4px; overflow: hidden; display: flex;">
                  <div style="width: ${netProfit !== null && totalRevenue > 0 ? Math.max(0, Math.min(100, (netProfit / totalRevenue) * 100)) : 0}%; background: var(--success);"></div>
                </div>
              </div>

              <!-- Customer Insights -->
              <div style="background: var(--bg-primary); padding: 16px; border-radius: var(--radius-md); border: 1px solid var(--border);">
                <span style="font-size: 13px; font-weight: 600; color: var(--text-muted); display: block; margin-bottom: 8px;">Customer Base</span>
                <div style="font-size: 22px; font-weight: 800; color: var(--text-primary); margin-bottom: 4px;">
                  ${customers.length} <small style="font-size: 13px; font-weight: 500; color: var(--text-muted);">Registered (by Mobile)</small>
                </div>
                <span style="font-size: 12px; color: var(--text-secondary);">Walk-in customers served instantly via POS</span>
              </div>
            </div>
          </div>

          <!-- Low Stock Alert Banner (If Any) -->
          ${lowStockProducts.length > 0 ? `
            <div class="card" style="border-left: 4px solid var(--warning); background: rgba(245, 158, 11, 0.05);">
              <div class="card-header" style="border: none; padding-bottom: 8px;">
                <h3 class="card-title" style="color: #d97706; display: flex; align-items: center; gap: 8px;">
                  <i data-lucide="alert-triangle"></i> Low Stock Alert
                </h3>
                <button class="btn btn-secondary btn-sm" onclick="App.navigate('stocks')">Manage Stocks</button>
              </div>
              <div class="card-body" style="padding-top: 0; font-size: 13px; color: var(--text-secondary);">
                ${lowStockProducts.slice(0, 3).map(p => `<strong>${Utils.escapeHtml(p.name)}</strong> (${p.stock} left)`).join(' · ')}
                ${lowStockProducts.length > 3 ? ` and ${lowStockProducts.length - 3} more` : ''}
              </div>
            </div>
          ` : ''}

          <!-- Recent Transactions Table -->
          <div class="card stagger-item">
            <div class="card-header">
              <h3 class="card-title">Recent Sales</h3>
              <button class="btn btn-secondary btn-sm" onclick="App.navigate('pos')">
                Point of Sale <i data-lucide="scan-line"></i>
              </button>
            </div>
            <div class="card-body" style="padding: 0;">
              ${recentInvoices.length > 0 ? `
                <div class="table-wrapper" style="border: none; border-radius: 0;">
                  <table class="data-table">
                    <thead>
                      <tr>
                        <th>Receipt #</th>
                        <th>Customer</th>
                        <th>Date</th>
                        <th>Amount</th>
                        <th>Payment</th>
                        <th>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${recentInvoices.map(inv => {
                        const cust = inv.customerId ? Storage.getById('customers', inv.customerId) : null;
                        const customerDisplay = cust ? `${Utils.escapeHtml(cust.name || 'Customer')} (${Utils.escapeHtml(cust.phone)})` : Utils.escapeHtml(inv.customerName || 'Walk-in Customer');
                        return `
                          <tr>
                            <td><strong style="color: var(--text-primary);">${Utils.escapeHtml(inv.invoiceNumber)}</strong></td>
                            <td>${customerDisplay}</td>
                            <td>${Utils.formatDate(inv.createdAt || inv.invoiceDate)}</td>
                            <td><strong style="color: var(--text-primary);">${Utils.formatCurrency(inv.grandTotal)}</strong></td>
                            <td>
                              <span class="badge badge-info">${inv.paymentMethod || 'Cash'}</span>
                            </td>
                            <td>
                              <button class="btn btn-ghost btn-sm" onclick="POS.showReceiptModalById('${inv.id}')" title="Print Receipt">
                                <i data-lucide="printer"></i>
                              </button>
                            </td>
                          </tr>
                        `;
                      }).join('')}
                    </tbody>
                  </table>
                </div>
              ` : `
                <div class="empty-state">
                  <i data-lucide="shopping-bag"></i>
                  <h3>No Sales Completed Yet</h3>
                  <p>Open POS to complete your first checkout</p>
                  <button class="btn btn-primary" onclick="App.navigate('pos')">
                    <i data-lucide="scan-line"></i> Open Point of Sale
                  </button>
                </div>
              `}
            </div>
          </div>
        </div>
      </div>
        `;

    // Employees now see the same stat cards and Business Overview as the Owner.
    // Cost-dependent profit figures are shown as "Unavailable" for them (see Reports.getCogsSummary).

        if (Cloud.user && Cloud.role === 'cashier') {
      content.querySelectorAll('.quick-action-row').forEach(row => {
        const label = row.querySelector('strong')?.textContent || '';
        if (label.includes('Settings & Backup')) row.remove(); // admin-only shortcut; Settings stays hidden for Employees
      });
    }

    Icons.renderAll();
  }
};
