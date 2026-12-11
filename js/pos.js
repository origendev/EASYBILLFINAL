/* ============================================
   EASYBILL — Point of Sale Module
   ============================================ */

const POS = {
  cart: [],
  searchQuery: '',
  customerId: '',
  paymentMethod: 'Cash',
  paymentAllocations: [],
  checkoutInProgress: false,
  loyaltyBalance: 0,
  scannerStream: null,
  scannerFrame: null,
  scannerDetector: null,
  billSessions: [],
  activeBillIndex: 0,
  showBillOverview: true,
  billsLoadedFor: null,
  _addingBill: false,

  // ---- Persistent open bills + bill numbering -------------------------------------------------
  // Open bills (cart contents only) are kept on this device so a refresh / restart does not lose pending
  // customers. Bill NUMBERS come from a counter that only ever goes up during a business day: completing or
  // closing a bill never frees its number. In cloud mode the counter lives in the database
  // (next_pos_bill_number) so several employees can never receive the same number; this device counter is
  // the fallback when the database function is unavailable (offline / migration not yet applied).
  scopeKey() {
    return (typeof Cloud !== 'undefined' && Cloud && Cloud.businessId) ? String(Cloud.businessId) : 'local';
  },
  billStoreKey() { return `pos_open_bills:${this.scopeKey()}`; },
  billCounterKey() { return `pos_bill_counter:${this.scopeKey()}`; },
  canStore() { return typeof Storage !== 'undefined' && Storage && typeof Storage.get === 'function' && typeof Storage.set === 'function'; },
  businessDateLocal() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  },
  persistBills() {
    if (!this.canStore()) return;
    // Never write one business's bills under another business's key (e.g. after a sign-out / sign-in on the
    // same page): bills are only saved under the scope they were loaded for.
    if (this.billsLoadedFor && this.billsLoadedFor !== this.billStoreKey()) return;
    let saved = false;
    try {
      saved = Storage.set(this.billStoreKey(), { bills: this.billSessions, savedAt: new Date().toISOString() }) !== false;
    } catch (error) { console.warn('Open bills could not be saved on this device:', error); }
    // Storage.set reports a full / blocked disk by returning false. Say so once, because a refresh would lose the bills.
    if (!saved && !this._persistWarned) {
      this._persistWarned = true;
      if (typeof Utils !== 'undefined' && Utils.toast) Utils.toast('Open bills could not be saved on this device. Free up storage space; a refresh may lose them.', 'error');
    }
    if (saved) this._persistWarned = false;
  },
  // Saves the bill that is currently selected (customer, payment, loyalty and split choices live on it).
  persistActiveBill() {
    // getActiveBill() normalises (re-creates) this.billSessions, so it must run before the array is read.
    const active = this.getActiveBill();
    if (this.billSessions.includes(active)) this.persistBills();
  },
  restoreBills() {
    const key = this.billStoreKey();
    if (this.billsLoadedFor === key) return;
    this.billsLoadedFor = key;
    let saved = null;
    if (this.canStore()) { try { saved = Storage.get(key); } catch (error) { saved = null; } }
    this.billSessions = saved && Array.isArray(saved.bills) ? saved.bills : [];
    this.activeBillIndex = 0;
    this.showBillOverview = true;
  },
  nextLocalBillNumber() {
    const today = this.businessDateLocal();
    if (!this.canStore()) {
      const used = (this.billSessions || []).map(bill => Number(String(bill.label).replace(/\D/g, '')) || 0);
      return Math.max(0, ...used) + 1;
    }
    const counter = Storage.get(this.billCounterKey()) || {};
    const next = (counter.date === today ? Number(counter.last) || 0 : 0) + 1;
    Storage.set(this.billCounterKey(), { date: today, last: next });
    return next;
  },
  cloudBillNumbersAvailable() {
    return typeof Cloud !== 'undefined' && Cloud && Cloud.user && Cloud.client && Cloud.businessId;
  },
  async nextBillNumber() {
    if (this.cloudBillNumbersAvailable()) {
      try {
        const { data, error } = await Cloud.client.rpc('next_pos_bill_number', { p_business_id: Cloud.businessId });
        if (error) throw error;
        const number = Number(data);
        if (Number.isInteger(number) && number > 0) return number;
        throw new Error('The database returned an invalid bill number.');
      } catch (error) {
        console.warn('Database bill numbering unavailable; using this device\'s counter:', error?.message || error);
        if (!this._billNumberFallbackNotified) {
          this._billNumberFallbackNotified = true;
          Utils.toast('Bill numbers are being counted on this device only until the database is reachable / updated.', 'warning');
        }
      }
    }
    return this.nextLocalBillNumber();
  },
  canResetBillNumber() {
    if (typeof Cloud === 'undefined' || !Cloud || !Cloud.user) return true; // local single-user workspace
    // Owner, Manager and Cashier (employee) may reset. The database enforces the same list, so this is only UI.
    return ['owner', 'manager', 'cashier'].includes(String(Cloud.role || '').toLowerCase());
  },
  async resetBillNumber() {
    if (!this.canResetBillNumber()) {
      Utils.toast('You do not have permission to reset the bill number.', 'error');
      return false;
    }
    if (this.checkoutInProgress) {
      Utils.toast('Wait for the current sale to finish before resetting the bill number.', 'warning');
      return false;
    }
    const openCount = (this.billSessions || []).length;
    const confirmed = await Utils.confirm(
      'Reset bill number?',
      `All current open/draft bills${openCount ? ` (${openCount} right now)` : ''} will be cleared and the next bill will start from Bill 1. Completed invoices, receipts, sales, payments, returns and history are not changed or deleted.`,
      { confirmLabel: 'Reset and clear open bills' }
    );
    if (!confirmed) return false;
    try {
      if (this.cloudBillNumbersAvailable()) {
        const { error } = await Cloud.client.rpc('reset_pos_bill_number', { p_business_id: Cloud.businessId });
        if (error) throw error;
      } else if (typeof Cloud !== 'undefined' && Cloud && Cloud.user) {
        throw new Error('The cloud connection is unavailable. Try again when you are online.');
      }
      // The device counter (the offline fallback, or the only counter in a local workspace) restarts too, so
      // a later fallback can never hand out an old number.
      if (this.canStore()) Storage.set(this.billCounterKey(), { date: this.businessDateLocal(), last: 0 });
    } catch (error) {
      const message = String(error?.message || error);
      Utils.toast(/could not find the function|schema cache/i.test(message)
        ? 'Resetting the bill number needs the latest database update (20261101_pos_bill_numbering.sql).'
        : (typeof Cloud !== 'undefined' && Cloud?.friendlyError ? Cloud.friendlyError(error) : message), 'error');
      return false;
    }
    // Only now that the database reset has succeeded are the open bills cleared.
    this.clearOpenBills();
    try { if (typeof Operations !== 'undefined' && Operations.audit) Operations.audit('pos.bill_number_reset', 'pos_bill_counter', this.businessDateLocal(), `Bill number reset by owner; ${openCount} open bill(s) cleared`); } catch (error) { /* audit is best effort */ }
    Utils.toast('Bill numbering reset. The next bill will be Bill 1.', 'success');
    return true;
  },

  // Drops every open/draft bill of the CURRENT business (open bills live only in this device's storage under
  // this business's own key) plus the working cart state, then shows the empty Open bills screen. It never
  // touches invoices, sales, payments, returns or any other business's key.
  clearOpenBills() {
    this.billSessions = [];
    this.activeBillIndex = 0;
    this.showBillOverview = true;
    this.cart = [];
    this.customerId = '';
    this.paymentMethod = 'Cash';
    this.paymentAllocations = [];
    this.loyaltyBalance = 0;
    this.loyaltyPointsToRedeem = 0;
    this.searchQuery = '';
    this.billsLoadedFor = this.billStoreKey();
    this.persistBills();
    if (typeof App === 'undefined' || !App || App.currentView === 'pos') this.render();
  },

  // Every entry into POS starts on Open bills; a previously selected bill is never reopened automatically.
  showOpenBills() {
    this.restoreBills();
    this.ensureBillSessions();
    this.showBillOverview = true;
    this.activeBillIndex = 0;
    // Reload the working cart/customer from the bill that is now "current" so a stale cart from the bill that
    // was open earlier can never be written into a different bill on the next switch.
    this.syncActiveBillFromState();
  },

  // Esc: inside a bill's terminal go back to Open bills (cart/customer stay saved on the bill);
  // on Open bills leave POS.
  handleEscape() {
    if (this.checkoutInProgress) {
      Utils.toast('Payment is in progress. Please wait until it finishes.', 'warning');
      return false;
    }
    if (!this.showBillOverview) { this.openBillOverview(); return true; }
    return this.exit();
  },

  createBillSession(label) {
    return {
      id: `bill-${Date.now()}-${Math.random().toString(16).slice(2,6)}`,
      label,
      cart: [],
      customerId: '',
      paymentMethod: 'Cash',
      paymentAllocations: []
    };
  },

  ensureBillSessions() {
    if (!Array.isArray(this.billSessions)) this.billSessions = [];
    this.billSessions = this.billSessions.map((bill, index) => ({
      ...bill,
      label: bill.label || `Bill ${index + 1}`,
      cart: Array.isArray(bill.cart) ? bill.cart : [],
      customerId: bill.customerId || '',
      paymentMethod: bill.paymentMethod || 'Cash',
      loyaltyBalance: Number(bill.loyaltyBalance) || 0,
      loyaltyPointsToRedeem: Number(bill.loyaltyPointsToRedeem) || 0,
      paymentAllocations: Array.isArray(bill.paymentAllocations) ? bill.paymentAllocations : []
    }));
    if (!Number.isInteger(this.activeBillIndex) || this.activeBillIndex < 0 || this.activeBillIndex >= this.billSessions.length) this.activeBillIndex = 0;
  },

  getActiveBill() {
    this.ensureBillSessions();
    // With no open bills there is nothing to edit; hand back a detached, never-listed placeholder.
    return this.billSessions[this.activeBillIndex] || this.billSessions[0] || this.createBillSession('Bill');
  },

  syncActiveBillFromState() {
    const active = this.getActiveBill();
    this.cart = active.cart;
    this.customerId = active.customerId;
    this.paymentMethod = active.paymentMethod;
    this.loyaltyBalance = Number(active.loyaltyBalance) || 0;
    this.loyaltyPointsToRedeem = Number(active.loyaltyPointsToRedeem) || 0;
    this.paymentAllocations = active.paymentAllocations;
  },

  syncStateToActiveBill() {
    const active = this.getActiveBill();
    if (this.paymentMethod === 'Split payment' && typeof document !== 'undefined') {
      const allocationIds = ['split-cash', 'split-upi', 'split-card', 'split-bank'];
      const allocationInputs = allocationIds.map(id => document.getElementById(id));
      if (allocationInputs.some(Boolean)) this.paymentAllocations = allocationInputs.map((input, index) => ({
        method: ['cash', 'upi', 'card', 'bank_transfer'][index],
        amount: Number(input?.value) || 0
      }));
    }
    active.cart = this.cart;
    active.customerId = this.customerId;
    active.paymentMethod = this.paymentMethod;
    active.loyaltyBalance = Number(this.loyaltyBalance) || 0;
    active.loyaltyPointsToRedeem = Number(this.loyaltyPointsToRedeem) || 0;
    active.paymentAllocations = this.paymentAllocations;
    if (this.billSessions.includes(active)) this.persistBills();
  },

  switchBill(index) {
    this.ensureBillSessions();
    if (this.checkoutInProgress) {
      Utils.toast('Wait for the current sale to finish before switching bills.', 'warning');
      return;
    }
    if (index < 0 || index >= this.billSessions.length) return;
    this.syncStateToActiveBill();
    this.activeBillIndex = index;
    this.showBillOverview = false;
    this.syncActiveBillFromState();
    this.render();
  },

  openBill(index) {
    this.switchBill(index);
  },

  openBillOverview() {
    this.syncStateToActiveBill();
    this.showBillOverview = true;
    this.persistBills();
    this.render();
  },

  async addBill() {
    this.ensureBillSessions();
    if (this.checkoutInProgress) {
      Utils.toast('Wait for the current sale to finish before adding a bill.', 'warning');
      return false;
    }
    if (this._addingBill) return false; // a double-click must not create two bills
    this._addingBill = true;
    try {
      this.syncStateToActiveBill();
      const usedLabels = new Set(this.billSessions.map(bill => bill.label));
      let number = await this.nextBillNumber();
      // A reset (or a new day) can issue a number whose name an older open bill still uses; never show two the same.
      for (let attempt = 0; usedLabels.has(`Bill ${number}`) && attempt < 50; attempt += 1) number = await this.nextBillNumber();
      while (usedLabels.has(`Bill ${number}`)) number += 1;
      this.billSessions.push(this.createBillSession(`Bill ${number}`));
      this.activeBillIndex = this.billSessions.length - 1;
      this.showBillOverview = false;
      this.syncActiveBillFromState();
      this.persistBills();
      this.render();
      return true;
    } finally {
      this._addingBill = false;
    }
  },

  savePaymentAllocations() {
    if (this.paymentMethod !== 'Split payment') return;
    const allocationIds = ['split-cash', 'split-upi', 'split-card', 'split-bank'];
    const allocationInputs = allocationIds.map(id => document.getElementById(id));
    if (!allocationInputs.some(Boolean)) return;
    this.paymentAllocations = allocationInputs.map((input, index) => ({
      method: ['cash', 'upi', 'card', 'bank_transfer'][index],
      amount: Number(input?.value) || 0
    }));
    this.getActiveBill().paymentAllocations = this.paymentAllocations;
    this.persistActiveBill();
  },

  // There is deliberately no closeBill(): an unfinished bill can only leave Open bills by (a) a successful
  // sale (completeBill) or (b) the confirmed Reset Bill Number action (clearOpenBills).

  // A paid bill leaves the open list for good (its number is never reused), the working state is cleared
  // and the terminal returns to Open bills so the cashier can pick the next customer's bill.
  completeBill(billId) {
    this.ensureBillSessions();
    const index = this.billSessions.findIndex(bill => bill.id === billId);
    if (index !== -1) this.billSessions.splice(index, 1);
    this.activeBillIndex = 0;
    this.showBillOverview = true;
    // Load the working state from the bill that is now first (or an empty placeholder when none is left) so the
    // paid bill's cart can never be carried over, and an empty cart can never be written into a remaining bill.
    this.syncActiveBillFromState();
    this.persistBills();
    this.render();
  },

  // Leave full-screen POS and go back to the page it was opened from. Open bills are kept.
  exit() {
    if (this.checkoutInProgress) {
      Utils.toast('Payment is in progress. Please wait until it finishes.', 'warning');
      return false;
    }
    this.syncStateToActiveBill();
    this.persistBills();
    if (typeof App !== 'undefined' && App.exitPOS) App.exitPOS();
    return true;
  },

  // Read-only snapshot of the same recorded business data used by Sales Reports.
  // Offline-pending, cancelled and unpaid invoices are never included in confirmed totals.
  getOverviewSummary() {
    const all = Storage.getAll('invoices');
    const day = this.businessDateLocal();
    const seen = new Set();
    const completed = all.filter(invoice => {
      if (!['paid', 'complete'].includes(String(invoice.status || '').toLowerCase())) return false;
      const id = invoice.id && String(invoice.id);
      if (id && seen.has(id)) return false;
      if (id) seen.add(id);
      return true;
    });
    const dateOf = invoice => {
      const source = invoice.invoiceDate || invoice.createdAt || invoice.date;
      if (!source) return '';
      if (/^\d{4}-\d{2}-\d{2}$/.test(String(source))) return String(source);
      const date = new Date(source);
      if (Number.isNaN(date.getTime())) return '';
      return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    };
    const today = completed.filter(invoice => dateOf(invoice) === day);
    const pending = all.filter(invoice => String(invoice.status || '').toLowerCase() === 'offline-pending' && dateOf(invoice) === day).length;
    let items = 0;
    let itemsKnown = true;
    for (const invoice of today) {
      if (!Array.isArray(invoice.items) || !invoice.items.length) { itemsKnown = false; continue; }
      for (const item of invoice.items) {
        const qty = Number(item.quantity);
        if (item.quantity == null || item.quantity === '' || !Number.isFinite(qty) || qty < 0) itemsKnown = false;
        else items += qty;
      }
    }
    let sales = null;
    if (typeof Reports !== 'undefined') {
      const refunds = Reports.getRefundedReturns(Storage.getAll('returns')).filter(row => Reports.getReturnDate(row) === day);
      const revenue = Reports.getRevenueSummary(today);
      const refund = Reports.getRefundSummary(refunds, completed);
      if (revenue.complete && refund.complete) sales = Math.round((revenue.total - refund.netAmount) * 100) / 100;
    }
    return { sales, bills: today.length, items: itemsKnown ? items : null, pending };
  },

  overviewSummaryValues() {
    const summary = this.getOverviewSummary();
    return {
      sales: summary.sales === null ? 'Unavailable' : Utils.formatCurrency(summary.sales),
      bills: summary.bills.toLocaleString('en-IN'),
      items: summary.items === null ? 'Unavailable' : summary.items.toLocaleString('en-IN', { maximumFractionDigits: 3 }),
      pending: summary.pending ? `${summary.pending} sale(s) awaiting sync · excluded from totals` : 'Based on recorded sales available on this device.'
    };
  },

  refreshOverviewSummary() {
    if (!this.showBillOverview || typeof App === 'undefined' || App.currentView !== 'pos') return;
    if (!document.getElementById('pos-summary-sales')) return;
    const values = this.overviewSummaryValues();
    for (const [key, value] of Object.entries(values)) {
      const element = document.getElementById(`pos-summary-${key}`);
      if (element) element.textContent = value;
    }
  },

  render() {
    this.restoreBills();
    this.ensureBillSessions();
    if (this.activeBillIndex >= this.billSessions.length) this.showBillOverview = true;
    this.syncActiveBillFromState();
    const products = this.getFilteredProducts();
    const customers = Storage.getAll('customers').sort((a, b) => a.name.localeCompare(b.name));
    const content = document.getElementById('page-content');
    const now = new Date();

    if (this.showBillOverview) {
      const summary = this.overviewSummaryValues();
      content.innerHTML = `
        <section class="pos-bill-overview pos-bill-overview-split animate-fade-in" aria-labelledby="pos-bills-heading">
          <div class="pos-overview-main">
          <header class="pos-bill-overview-header">
            <div class="pos-overview-heading">
              <span class="pos-overview-heading-icon"><i data-lucide="scan-line"></i></span>
              <div>
              <div class="pos-eyebrow">Sales terminal</div>
              <h2 id="pos-bills-heading">Open bills</h2>
              <p>Select a bill to open its checkout and sales terminal.</p>
              </div>
            </div>
            <div class="pos-bill-overview-actions">
              <span class="pos-bill-limit" id="pos-open-bill-count">${this.billSessions.length} open ${this.billSessions.length === 1 ? 'bill' : 'bills'}</span>
              ${this.canResetBillNumber() ? `<button type="button" class="btn btn-secondary btn-sm" id="pos-reset-bill-number" onclick="POS.resetBillNumber()"><i data-lucide="rotate-ccw"></i> Reset Bill Number</button>` : ''}
              <button type="button" class="btn btn-secondary btn-sm" onclick="POS.exit()" title="Exit Point of Sale (Esc)"><i data-lucide="log-out"></i> Exit POS</button>
            </div>
          </header>
          <div class="pos-bill-card-grid">
            ${this.billSessions.map((bill, index) => {
              const itemCount = bill.cart.reduce((sum, item) => sum + Number(item.quantity || 0), 0);
              const total = bill.cart.reduce((sum, item) => {
                const product = Storage.getById('products', item.productId);
                return product ? sum + (Number(product.price) * Number(item.quantity || 0) * (1 + (Number(product.gstRate) || 0) / 100)) : sum;
              }, 0);
              return `<article class="pos-bill-card">
                <button type="button" class="pos-bill-card-open" onclick="POS.openBill(${index})" aria-label="Open ${Utils.escapeHtml(bill.label)}">
                  <span class="pos-bill-card-icon"><i data-lucide="receipt-text"></i></span>
                  <strong>${Utils.escapeHtml(bill.label)}</strong>
                  <span class="pos-bill-card-status">${itemCount ? `${itemCount} ${itemCount === 1 ? 'item' : 'items'}` : 'New bill'}</span>
                  <span class="pos-bill-card-total">${Utils.formatCurrency(total)}</span>
                </button>
              </article>`;
            }).join('')}
            <button type="button" class="pos-bill-card pos-bill-card-add" onclick="POS.addBill()">
              <span class="pos-bill-add-icon"><i data-lucide="plus"></i></span>
              <strong>New bill</strong>
              <span>Start another sale</span>
            </button>
          </div>
          </div>
          <aside class="pos-overview-summary" aria-labelledby="pos-summary-heading">
            <div class="pos-overview-summary-heading">
              <span class="pos-overview-summary-icon"><i data-lucide="bar-chart-3"></i></span>
              <div><h3 id="pos-summary-heading">Today's Summary</h3><p>Recorded business activity</p></div>
            </div>
            <dl class="pos-overview-metrics" aria-live="polite">
              <div><dt><i data-lucide="indian-rupee"></i> Sales today <small>Net of GST &amp; refunds</small></dt><dd id="pos-summary-sales">${summary.sales}</dd></div>
              <div><dt><i data-lucide="receipt-text"></i> Completed bills</dt><dd id="pos-summary-bills">${summary.bills}</dd></div>
              <div><dt><i data-lucide="package"></i> Items sold <small>Before returns</small></dt><dd id="pos-summary-items">${summary.items}</dd></div>
            </dl>
            <p class="pos-overview-data-note" id="pos-summary-pending" role="status">${summary.pending}</p>
            <div class="pos-overview-shortcuts">
              <h3>POS shortcuts</h3>
              <button type="button" class="pos-overview-shortcut" onclick="POS.addBill()"><i data-lucide="plus"></i><span>New bill</span><kbd>F2</kbd></button>
              <button type="button" class="pos-overview-shortcut" onclick="POS.exit()"><i data-lucide="log-out"></i><span>Exit POS</span><kbd>Esc</kbd></button>
            </div>
          </aside>
        </section>`;
      Icons.renderAll();
      return;
    }

    content.innerHTML = `
      <div class="pos-workspace animate-fade-in" id="pos-active-sale" role="tabpanel" aria-label="Sales terminal and checkout for ${this.getActiveBill().label}">
        <section class="pos-catalog-panel" aria-label="Product catalog">
          <div class="pos-toolbar">
            <div>
              <div class="pos-eyebrow">Sales terminal</div>
              <h2>Product catalog</h2>
              <p>${now.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</p>
            </div>
            <div class="pos-toolbar-actions">
              <button class="btn btn-secondary" type="button" onclick="POS.openBillOverview()" title="Back to Open bills (Esc)"><i data-lucide="panels-top-left"></i> All bills</button>
              <button class="btn btn-secondary" type="button" onclick="POS.exit()" title="Exit Point of Sale"><i data-lucide="log-out"></i> Exit POS</button>
              <button class="btn btn-secondary" type="button" onclick="App.navigate('products')"><i data-lucide="package-plus"></i> Manage products</button>
            </div>
          </div>

          <div class="pos-customer-card">
            <div class="pos-customer-header">
              <div>
                <div class="pos-eyebrow">Customer details</div>
                <h3>Checkout customer</h3>
              </div>
            </div>
            <div class="pos-bill-details compact">
              <div class="pos-customer-field">
              <label class="form-label" for="pos-customer">Customer <span class="pos-optional">Optional</span></label>
              <select class="form-control" id="pos-customer" onchange="POS.setCustomer(this.value)">
                <option value="" ${!this.customerId ? 'selected' : ''}>Walk-in customer</option>
                ${customers.map(customer => `<option value="${Utils.escapeHtml(customer.id)}" ${this.customerId === customer.id ? 'selected' : ''}>${Utils.escapeHtml(customer.name)}${customer.phone ? ` · ${Utils.escapeHtml(customer.phone)}` : ''}</option>`).join('')}
              </select>
              </div>

              <div class="pos-customer-actions">
                <button type="button" class="btn btn-secondary btn-sm" style="flex: 1; font-size: 11px;" onclick="Customers.openModal()" title="Add New Customer">
                  <i data-lucide="user-plus"></i> + Customer
                </button>
                <button type="button" class="btn btn-secondary btn-sm" id="pos-edit-customer-btn" style="flex: 1; font-size: 11px;" onclick="POS.editCurrentCustomer()" title="Edit Customer Details" ${!this.customerId ? 'disabled' : ''}>
                  <i data-lucide="pencil"></i> Edit Customer
                </button>
              </div>

              <div class="pos-meta-grid">
                <div><span>Invoice no.</span><strong>Generated at checkout</strong></div>
                <div><span>Date</span><strong>${Utils.formatDate(Utils.today())}</strong></div>
              </div>
              <div id="pos-loyalty-redemption"></div>
            </div>
          </div>

          <form class="pos-scanbar" onsubmit="POS.handleBarcode(event)">
            <i data-lucide="scan-barcode"></i>
            <input id="pos-barcode-input" class="form-control" type="search" autocomplete="off" inputmode="numeric"
              placeholder="Scan barcode or enter product code" aria-label="Scan or enter product barcode">
            <button class="btn btn-primary" type="submit">Add code</button>
            <button class="btn btn-secondary pos-camera-button" type="button" onclick="POS.openScanner()" title="Scan barcode with camera" aria-label="Scan with camera">
              <i data-lucide="camera" style="width: 16px; height: 16px; color: var(--accent);"></i>
              <span style="font-weight: 600; font-size: 13px; color: var(--accent); margin-left: 4px;">Camera</span>
            </button>
          </form>

          <div class="pos-catalog-heading">
            <label class="pos-search">
              <i data-lucide="search"></i>
              <input class="form-control" type="search" value="${Utils.escapeHtml(this.searchQuery)}"
                oninput="POS.setSearch(this.value)" placeholder="Search products by name or barcode" aria-label="Search products">
            </label>
            <span id="pos-product-count">${products.length} ${products.length === 1 ? 'product' : 'products'}</span>
          </div>

          <div class="pos-product-grid" id="pos-product-grid" role="region" aria-label="Product catalog results" tabindex="0">
            ${this.renderProducts(products)}
          </div>
        </section>

        <aside class="pos-bill-panel" aria-label="Current sale">
          <div class="pos-bill-heading">
            <div>
              <div class="pos-eyebrow">Checkout</div>
              <h2>Current sale <span id="pos-item-count"></span></h2>
            </div>
            <button class="btn btn-ghost btn-icon" type="button" onclick="POS.clearCart()" title="Clear sale" aria-label="Clear sale">
              <i data-lucide="trash-2"></i>
            </button>
          </div>

          <div class="pos-cart-items" id="pos-cart-items"></div>

          <div class="pos-totals" id="pos-totals"></div>
          <div class="pos-payment-row">
            <label class="form-label" for="pos-payment-method">Payment method</label>
            <select class="form-control" id="pos-payment-method" onchange="POS.setPaymentMethod(this.value)">
              ${['Cash', 'UPI', 'Card', 'Bank transfer', 'Split payment'].map(method => `<option value="${method}" ${this.paymentMethod === method ? 'selected' : ''}>${method}</option>`).join('')}
            </select>
            <div id="pos-split-payment-fields"></div>
          </div>
          <button class="btn btn-primary btn-lg pos-checkout" id="pos-checkout" type="button" onclick="POS.completeSale()" ${this.cart.length ? '' : 'disabled'}>
            <i data-lucide="receipt-text"></i> Complete sale <span id="pos-checkout-total"></span>
          </button>
        </aside>
      </div>
    `;

    this.renderCart();
    if (this.paymentMethod === 'Split payment') this.setPaymentMethod('Split payment');
    Icons.renderAll();
    const barcodeInput = document.getElementById('pos-barcode-input');
    if (barcodeInput) barcodeInput.focus({ preventScroll: true });
    this.refreshLoyaltyInfo();
  },

  getFilteredProducts() {
    const query = this.searchQuery.trim().toLowerCase();
    return Storage.getAll('products').filter(product => !query ||
      (product.name || '').toLowerCase().includes(query) ||
      (product.barcode || '').toLowerCase().includes(query) ||
      (product.hsn || '').toLowerCase().includes(query));
  },

  renderProducts(products) {
    if (!products.length) {
      const hasProducts = Storage.getAll('products').length > 0;
      return `<div class="pos-empty-catalog">
        <span class="pos-empty-icon"><i data-lucide="${hasProducts ? 'search-x' : 'package-open'}"></i></span>
        <h3>${hasProducts ? 'No matching products' : 'Your catalog is empty'}</h3>
        <p>${hasProducts ? 'Try a different name or barcode.' : 'Add products with prices and barcodes to start a sale.'}</p>
        ${!hasProducts ? '<button class="btn btn-primary" type="button" onclick="App.navigate(\'products\')"><i data-lucide="plus"></i> Add your first product</button>' : ''}
      </div>`;
    }
    return products.map(product => {
      const quantityInCart = this.cart.find(item => item.productId === product.id)?.quantity || 0;
      const stock = Number(product.stock) || 0;
      const initial = (product.name || 'P').charAt(0).toUpperCase();
      return `<button class="pos-product-tile" type="button" onclick="POS.addProduct('${Utils.escapeHtml(product.id)}')" aria-label="Add ${Utils.escapeHtml(product.name)} to sale">
        <span class="pos-product-image">
          ${product.image 
            ? `<img src="${Utils.escapeHtml(Cloud.productImageUrl(product.image))}" alt="${Utils.escapeHtml(product.name)}" loading="lazy">` 
            : `<div class="pos-initial-badge">${initial}</div>`
          }
          ${quantityInCart ? `<span class="pos-quantity-badge">${quantityInCart} in sale</span>` : ''}
          ${(!Cloud.user || ['owner','manager'].includes(Cloud.role)) ? `<span class="pos-tile-edit-btn" onclick="event.stopPropagation(); Products.openModal('${Utils.escapeHtml(product.id)}')" title="Edit product details"><i data-lucide="pencil"></i></span>` : ''}
        </span>
        <span class="pos-product-info">
          <strong title="${Utils.escapeHtml(product.name)}">${Utils.escapeHtml(product.name)}</strong>
          <span class="pos-product-meta">${product.barcode ? Utils.escapeHtml(product.barcode) : `Stock: ${stock.toLocaleString()}`}</span>
          <span class="pos-product-price">${Utils.formatCurrency(product.price)}</span>
        </span>
      </button>`;
    }).join('');
  },

  setSearch(value) {
    this.searchQuery = value;
    const products = this.getFilteredProducts();
    const grid = document.getElementById('pos-product-grid');
    const count = document.getElementById('pos-product-count');
    if (grid) {
      grid.innerHTML = this.renderProducts(products);
      grid.scrollTop = 0;
      Icons.renderAll();
    }
    if (count) count.textContent = `${products.length} ${products.length === 1 ? 'product' : 'products'}`;
  },

  async setCustomer(value) {
    this.customerId = value;
    const active = this.getActiveBill();
    active.customerId = value;
    this.loyaltyBalance = 0;
    this.loyaltyPointsToRedeem = 0;
    active.loyaltyBalance = 0;
    active.loyaltyPointsToRedeem = 0;
    this.persistActiveBill(); // the chosen customer survives a refresh straight away
    const oldLoyaltyInput=document.getElementById('pos-loyalty-points');if(oldLoyaltyInput)oldLoyaltyInput.value='0';
    const editBtn = document.getElementById('pos-edit-customer-btn');
    if (editBtn) editBtn.disabled = !value;
    await this.refreshLoyaltyInfo();
  },

  async refreshLoyaltyInfo() {
    const host = document.getElementById('pos-loyalty-redemption');
    if (!host) return;
    const selectedPoints = Math.max(0,Math.floor(Number(document.getElementById('pos-loyalty-points')?.value ?? this.loyaltyPointsToRedeem)||0));
    if (!this.customerId) { host.innerHTML = ''; return; }
    try {
      if (Cloud.user && Cloud.client && Cloud.businessId) {
        const {data,error}=await Cloud.client.rpc('get_customer_loyalty_balance',{p_business_id:Cloud.businessId,p_customer_id:this.customerId});
        if(error) throw error;
        this.loyaltyBalance=Number(data)||0;
      } else {
        this.loyaltyBalance=Storage.getAll('loyalty').filter(x=>x.customerId===this.customerId).reduce((sum,x)=>sum+Number(x.points||0),0);
      }
    } catch(error) { this.loyaltyBalance=0; console.warn('Loyalty balance unavailable:',error.message); }
    const settings=Storage.get('loyaltySettings')||{pointValue:0.5,minimumRedemptionPoints:10};
    const reserved=Storage.getAll('offline_outbox').filter(x=>x.kind==='invoice'&&x.status!=='synced'&&x.invoice?.customerId===this.customerId).reduce((sum,x)=>sum+Number(x.invoice.loyaltyPointsRedeemed||0),0);
    const available=Math.max(0,this.loyaltyBalance-reserved);
    host.innerHTML=`<div class="pos-loyalty"><small>Available loyalty points: <strong>${available}</strong> · ₹${Number(settings.pointValue||0.5).toFixed(2)} per point</small><label class="form-label" for="pos-loyalty-points">Redeem points (optional)</label><input class="form-control" id="pos-loyalty-points" type="number" min="0" max="${available}" step="1" value="${Math.min(selectedPoints,available)}" oninput="POS.updateLoyaltyRedemption()"><small>Minimum ${Number(settings.minimumRedemptionPoints||10)} points. Redemption is recorded as store credit.</small></div>`;
  },

  updateLoyaltyRedemption() {
    const total=this.getTotals().total;
    const points=Math.max(0,Math.floor(Number(document.getElementById('pos-loyalty-points')?.value)||0));
    this.loyaltyPointsToRedeem=points;
    this.getActiveBill().loyaltyPointsToRedeem=points;
    this.persistActiveBill();
    const settings=Storage.get('loyaltySettings')||{pointValue:0.5};
    const value=Math.round(points*Number(settings.pointValue||0.5)*100)/100;
    if(this.paymentMethod==='Split payment') { const upi=document.getElementById('split-upi'); if(upi) upi.value=Math.max(0,total-value).toFixed(2); }
  },

  editCurrentCustomer() {
    if (this.customerId) {
      Customers.openModal(this.customerId);
    } else {
      Utils.toast('Please select a registered customer to edit', 'warning');
    }
  },

  setPaymentMethod(value) {
    this.paymentMethod = value;
    const active = this.getActiveBill();
    active.paymentMethod = value;
    this.persistActiveBill();
    const host = document.getElementById('pos-split-payment-fields');
    if (!host) return;
    if (value !== 'Split payment') { host.innerHTML = ''; return; }
    const total = this.getTotals().total;
    const allocationAmount = method => active.paymentAllocations.find(allocation => allocation.method === method)?.amount;
    host.innerHTML = `<div class="ops-form" style="margin-top:10px"><label>Cash amount<input id="split-cash" type="number" min="0" step="0.01" oninput="POS.savePaymentAllocations()" value="${allocationAmount('cash') ?? '0.00'}"></label><label>UPI amount<input id="split-upi" type="number" min="0" step="0.01" oninput="POS.savePaymentAllocations()" value="${allocationAmount('upi') ?? total.toFixed(2)}"></label><label>Card amount<input id="split-card" type="number" min="0" step="0.01" oninput="POS.savePaymentAllocations()" value="${allocationAmount('card') ?? '0.00'}"></label><label>Bank transfer amount<input id="split-bank" type="number" min="0" step="0.01" oninput="POS.savePaymentAllocations()" value="${allocationAmount('bank_transfer') ?? '0.00'}"></label><p id="split-payment-total">Allocations must equal ${Utils.formatCurrency(total)}.</p></div>`;
    this.updateLoyaltyRedemption();
  },

  getPaymentAllocations(total) {
    const settings=Storage.get('loyaltySettings')||{pointValue:0.5,minimumRedemptionPoints:10};
    const points=Math.max(0,Math.floor(Number(document.getElementById('pos-loyalty-points')?.value)||0));
    const redemptionValue=Math.round(points*Number(settings.pointValue||0.5)*100)/100;
    const reserved=Storage.getAll('offline_outbox').filter(x=>x.kind==='invoice'&&x.status!=='synced'&&x.invoice?.customerId===this.customerId).reduce((sum,x)=>sum+Number(x.invoice.loyaltyPointsRedeemed||0),0);
    const available=Math.max(0,this.loyaltyBalance-reserved);
    if(points>0 && !this.customerId) throw new Error('Select a customer before redeeming loyalty points.');
    const redemption=EasyBillDomain.validateLoyaltyRedemption(points,available,Number(settings.pointValue||0.5),Number(settings.minimumRedemptionPoints||10),total);
    if(!redemption.valid) throw new Error(redemption.message);
    this.loyaltyPointsToRedeem=points;
    let payments;
    if(this.paymentMethod !== 'Split payment') {
      payments=[];
      if(redemptionValue>0) payments.push({method:'store_credit',amount:redemptionValue});
      const remaining=Math.round((total-redemptionValue)*100)/100;
      if(remaining>0) payments.push({method:this.paymentMethod.toLowerCase().replace(' ','_'),amount:remaining});
    } else {
      const fields=[['cash','split-cash'],['upi','split-upi'],['card','split-card'],['bank_transfer','split-bank']];
      payments=fields.map(([method,id])=>({method,amount:Number(document.getElementById(id)?.value)}));
      if(payments.some(p=>!Number.isFinite(p.amount)||p.amount<0)) throw new Error('Enter valid non-negative amounts for each payment method.');
      const target=Math.round((total-redemptionValue)*100)/100;
      const validation=EasyBillDomain.validatePayments(payments,target,0.01);
      if(!validation.valid) throw new Error(validation.message);
      payments=payments.filter(p=>p.amount>0);
      if(redemptionValue>0) payments.push({method:'store_credit',amount:redemptionValue});
    }
    if(payments.length===0) payments.push({method:this.paymentMethod==='Split payment'?'other':this.paymentMethod.toLowerCase().replace(' ','_'),amount:0});
    const validation=EasyBillDomain.validatePayments(payments,total,0.01);
    if(!validation.valid) throw new Error(validation.message);
    return payments;
  },

  addProduct(productId) {
    this.ensureBillSessions();
    this.syncActiveBillFromState();
    const product = Storage.getById('products', productId);
    if (!product) return;
    const existing = this.cart.find(item => item.productId === productId);
    const nextQuantity = (existing ? existing.quantity : 0) + 1;
    const availableStock = Number(product.stock) || 0;
    if (EasyBillDomain.isStockTracked(product) && nextQuantity > availableStock) {
      Utils.toast(`Only ${availableStock} ${product.unit || 'units'} of ${product.name} in stock`, 'warning');
      return;
    }
    if (existing) existing.quantity = nextQuantity;
    else this.cart.push({ productId, quantity: 1 });
    this.renderCart();
    this.refreshCatalog();
  },

  addByBarcode(value) {
    const barcode = value.trim();
    if (!barcode) return;
    const product = Storage.getAll('products').find(item => item.barcode === barcode);
    if (!product) {
      Utils.toast(`No product found for barcode ${barcode}`, 'error');
      return;
    }
    this.addProduct(product.id);
  },

  handleBarcode(event) {
    event.preventDefault();
    const input = document.getElementById('pos-barcode-input');
    if (!input) return;
    this.addByBarcode(input.value);
    input.value = '';
    input.focus({ preventScroll: true });
  },

  changeQuantity(productId, change) {
    const item = this.cart.find(entry => entry.productId === productId);
    if (!item) return;
    const nextQuantity = item.quantity + change;
    const product = Storage.getById('products', productId);
    const availableStock = Number(product && product.stock) || 0;
    if (change > 0 && product && EasyBillDomain.isStockTracked(product) && nextQuantity > availableStock) {
      Utils.toast(`Only ${availableStock} ${product.unit || 'units'} in stock`, 'warning');
      return;
    }
    if (nextQuantity <= 0) this.cart = this.cart.filter(entry => entry.productId !== productId);
    else item.quantity = nextQuantity;
    this.renderCart();
    this.refreshCatalog();
  },

  async clearCart() {
    if (!this.cart.length) return false;
    if (this.checkoutInProgress) {
      Utils.toast('Wait for the current sale to finish before clearing the sale.', 'warning');
      return false;
    }
    // F8 or the Clear button must never wipe a bill's items by accident.
    if (!await Utils.confirm('Clear this sale?', `Remove all items from ${this.getActiveBill().label}? The bill itself stays open.`, { confirmLabel: 'Clear items' })) return false;
    this.cart = [];
    this.getActiveBill().cart = [];
    this.renderCart();
    this.refreshCatalog();
    return true;
  },

  refreshCatalog() {
    if (this.showBillOverview) { this.refreshOverviewSummary(); return; }
    const grid = document.getElementById('pos-product-grid');
    if (grid) {
      grid.innerHTML = this.renderProducts(this.getFilteredProducts());
      Icons.renderAll();
    }
  },

  getTotals() {
    return this.cart.reduce((totals, entry) => {
      const product = Storage.getById('products', entry.productId);
      if (!product) return totals;
      const subtotal = Number(product.price) * entry.quantity;
      const tax = subtotal * (Number(product.gstRate) || 0) / 100;
      totals.subtotal += subtotal;
      totals.tax += tax;
      totals.total += subtotal + tax;
      return totals;
    }, { subtotal: 0, tax: 0, total: 0 });
  },

  renderCart() {
    this.syncStateToActiveBill();
    const list = document.getElementById('pos-cart-items');
    const totalsElement = document.getElementById('pos-totals');
    if (!list || !totalsElement) return;
    const validItems = this.cart.map(entry => ({ entry, product: Storage.getById('products', entry.productId) }))
      .filter(item => item.product);
    list.innerHTML = validItems.length ? validItems.map(({ entry, product }) => `
      <div class="pos-cart-item">
        <div class="pos-cart-item-info">
          <strong>${Utils.escapeHtml(product.name)}</strong>
          <span>${Utils.formatCurrency(product.price)} each · GST ${Number(product.gstRate) || 0}%</span>
        </div>
        <div class="pos-quantity-control">
          <button type="button" onclick="POS.changeQuantity('${Utils.escapeHtml(product.id)}', -1)" aria-label="Remove one ${Utils.escapeHtml(product.name)}"><i data-lucide="minus"></i></button>
          <span>${entry.quantity}</span>
          <button type="button" onclick="POS.changeQuantity('${Utils.escapeHtml(product.id)}', 1)" aria-label="Add one ${Utils.escapeHtml(product.name)}"><i data-lucide="plus"></i></button>
        </div>
        <strong class="pos-line-total">${Utils.formatCurrency(Number(product.price) * entry.quantity)}</strong>
      </div>`).join('') : `<div class="pos-empty-cart"><i data-lucide="shopping-bag"></i><strong>No items added yet</strong><span>Scan a barcode or choose a product.</span></div>`;

    const totals = this.getTotals();
    totalsElement.innerHTML = `
      <div><span>Subtotal</span><strong>${Utils.formatCurrency(totals.subtotal)}</strong></div>
      <div><span>GST</span><strong>${Utils.formatCurrency(totals.tax)}</strong></div>
      <div class="pos-grand-total"><span>Grand total</span><strong>${Utils.formatCurrency(totals.total)}</strong></div>
    `;
    const count = this.cart.reduce((sum, item) => sum + item.quantity, 0);
    const countElement = document.getElementById('pos-item-count');
    const checkout = document.getElementById('pos-checkout');
    const checkoutTotal = document.getElementById('pos-checkout-total');
    if (countElement) countElement.textContent = count ? `(${count})` : '';
    if (checkout) checkout.disabled = count === 0;
    if (checkoutTotal) checkoutTotal.textContent = Utils.formatCurrency(totals.total);
    const activeTab = document.querySelectorAll('.pos-bill-tab')[this.activeBillIndex];
    const tabStatus = activeTab?.querySelector('.pos-bill-tab-select small');
    if (tabStatus) tabStatus.textContent = count ? `${count} items` : 'Ready';
    if (this.paymentMethod === 'Split payment' && document.getElementById('split-upi')) this.updateLoyaltyRedemption();
    Icons.renderAll();
  },

  // True only when the failure looks like a connectivity problem (the existing offline queue applies).
  // A rejection from the server (stock, permission, validation...) is a real failure: keep the bill open.
  isOfflineLike(error) {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
    const message = String(error?.message || error || '');
    return !error?.code && /failed to fetch|networkerror|network request failed|load failed|timeout|timed out|offline|connection|fetch/i.test(message);
  },

  async completeSale() {
    if (!this.cart.length || this.checkoutInProgress) return;
    // Lock at once (before any await): repeated clicks / F4 can never start a second sale for the same bill.
    this.checkoutInProgress = true;
    const lockButton = typeof document !== 'undefined' ? document.getElementById('pos-checkout') : null;
    if (lockButton) { lockButton.disabled = true; lockButton.setAttribute('aria-busy', 'true'); }
    try {
      await this._runCompleteSale();
    } finally {
      this.checkoutInProgress = false;
      const button = typeof document !== 'undefined' ? document.getElementById('pos-checkout') : null;
      if (button) { button.removeAttribute('aria-busy'); button.disabled = this.cart.length === 0; }
    }
  },

  async _runCompleteSale() {
    const completedBillId = this.getActiveBill().id;
    const validation = EasyBillDomain.validateCart(this.cart, id => Storage.getById('products', id));
    if (!validation.valid) {
      Utils.toast(validation.message, 'error');
      return;
    }
    const items = this.cart.map(entry => ({ product: Storage.getById('products', entry.productId), quantity: Number(entry.quantity) }));

    let invoiceItems;
    let totals;
    try {
      invoiceItems = EasyBillDomain.buildInvoiceItems(items);
      totals = EasyBillDomain.calculateTotals(invoiceItems);
    } catch (error) {
      Utils.toast(error.message || 'Please check the sale items and try again.', 'error');
      return;
    }
    const customer = this.customerId ? Storage.getById('customers', this.customerId) : null;
    let payments;
    try { if(this.customerId) await this.refreshLoyaltyInfo(); payments = this.getPaymentAllocations(totals.grandTotal); } catch (error) { Utils.toast(error.message, 'error'); return; }
    const transactionId = globalThis.crypto?.randomUUID?.() || `easybill-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    let activeShift = Storage.getAll('shifts').find(shift=>shift.status==='open');
    if (Cloud.user && Cloud.client && Cloud.businessId) { try { const {data,error}=await Cloud.client.from('cashier_shifts').select('id,opened_at,terminal_id').eq('business_id',Cloud.businessId).eq('cashier_id',Cloud.user.id).eq('status','open').order('opened_at',{ascending:false}).limit(1).maybeSingle(); if(error) throw error; if(data) activeShift={id:data.id,status:'open',openedAt:data.opened_at,terminal:data.terminal_id}; } catch(error) { Utils.toast(`Could not verify cashier shift: ${error.message}`,'error'); return; } }
    const invoice = {
      id: transactionId, clientTransactionId: transactionId, shiftId: activeShift?.id || '', payments, loyaltyPointsRedeemed:Number(this.loyaltyPointsToRedeem)||0,
      invoiceNumber: Utils.generateInvoiceNumber(),
      invoiceDate: Utils.today(),
      dueDate: null,
      customerId: customer ? customer.id : '',
      customerName: customer ? customer.name : 'Walk-in Customer',
      paymentMethod: payments.length>1 ? 'Split payment' : ({cash:'Cash',upi:'UPI',card:'Card',bank_transfer:'Bank transfer',store_credit:'Store credit',other:'Other'}[payments[0]?.method] || this.paymentMethod),
      status: 'paid',
      items: invoiceItems,
      subtotal: totals.subtotal,
      totalDiscount: 0,
      totalTaxable: totals.subtotal,
      totalGst: totals.tax,
      grandTotal: totals.grandTotal,
      notes: `Point of sale - Paid by ${this.paymentMethod}${Number(this.loyaltyPointsToRedeem)>0 ? `; redeemed ${this.loyaltyPointsToRedeem} loyalty points` : ''}`, 
      terms: ''
    };

    const checkout = document.getElementById('pos-checkout');
    if (checkout) {
      checkout.disabled = true;
      checkout.setAttribute('aria-busy', 'true');
    }
    let savedInvoice;
    let pendingOffline = false;
    try {
      savedInvoice = Cloud.user ? await Cloud.saveInvoice(invoice) : Storage.add('invoices', invoice);
      if (!savedInvoice) throw new Error('Sale could not be saved');
      if (!Cloud.user) {
        items.forEach(({ product, quantity }) => {
          const stock = Number(product.stock) || 0;
          if (EasyBillDomain.isStockTracked(product)) Storage.update('products', product.id, { stock: Math.max(0, stock - quantity) });
        });
      }
    } catch (error) {
      console.error('POS checkout error:', error);
      if (Cloud.user && Storage.isAvailable() && this.isOfflineLike(error)) {
        // Keep a durable pending copy with a stable transaction UUID. A retry must reuse this ID.
        const pending = { ...invoice, status: 'offline-pending', syncStatus: 'pending', createdAt: new Date().toISOString(), syncError: String(error.message || 'Network unavailable') };
        const existing = Storage.getAll('invoices');
        if (!existing.some(row => row.id === transactionId)) existing.unshift(pending);
        Storage.replaceLocal('invoices', existing);
        const outbox = Storage.getAll('offline_outbox');
        outbox.push({ id: transactionId, kind: 'invoice', status: 'pending', createdAt: pending.createdAt, message: 'Offline sale awaiting server confirmation', invoice: pending });
        Storage.replaceLocal('offline_outbox', outbox);
        items.forEach(({ product, quantity }) => { if (EasyBillDomain.isStockTracked(product)) Storage.update('products', product.id, { stock: Math.max(0, (Number(product.stock)||0)-quantity) }); });
        savedInvoice = pending;
        pendingOffline = true;
      } else {
        Utils.toast(Cloud.user ? Cloud.friendlyError(error) : 'Sale could not be saved. Check available storage.', 'error');
        return;
      }
    } finally {
      if (checkout) {
        checkout.removeAttribute('aria-busy');
        checkout.disabled = this.cart.length === 0;
      }
    }

    // The sale is safely saved: close this bill and return to Open bills for the next customer. This happens
    // first so that a problem in the loyalty bookkeeping below can never leave a paid bill open (and payable twice).
    this.completeBill(completedBillId);
    if (!Cloud.user && window.Operations && customer) { Operations.recordLocalLoyaltyRedemption(savedInvoice); Operations.awardLocalLoyalty(savedInvoice); }
    Utils.toast(pendingOffline ? `Sale ${savedInvoice.invoiceNumber} saved offline; awaiting server confirmation.` : `Sale ${savedInvoice.invoiceNumber} completed`, pendingOffline ? 'warning' : 'success');
    try {
      ExportModule.showPreview(savedInvoice, customer, Storage.get('settings') || {});
    } catch (error) {
      // The sale itself is already saved; never create another one. The invoice stays in Sales Reports.
      console.error('Invoice preview failed:', error);
      Utils.toast(`Sale ${savedInvoice.invoiceNumber} is saved. Open it from Sales Reports to download the invoice.`, 'warning');
    }
  },

  async openScanner() {
    if (!('BarcodeDetector' in window) || !navigator.mediaDevices?.getUserMedia) {
      Utils.toast('Camera scanning is not available in this browser. Use a USB scanner in the barcode field.', 'warning');
      return;
    }
    const overlay = document.getElementById('modal-overlay');
    overlay.innerHTML = `<div class="modal pos-scanner-modal">
      <div class="modal-header">
        <div><h3 class="modal-title">Scan barcode</h3><p class="pos-scanner-hint" id="pos-scanner-hint">Position a barcode inside the frame.</p></div>
        <button class="modal-close" type="button" onclick="POS.closeScanner()" aria-label="Close scanner"><i data-lucide="x"></i></button>
      </div>
      <div class="modal-body"><div class="pos-camera-frame"><video id="pos-camera-video" autoplay muted playsinline></video><span></span></div></div>
      <div class="modal-footer"><button class="btn btn-secondary" type="button" onclick="POS.closeScanner()">Cancel</button></div>
    </div>`;
    overlay.classList.add('active');
    Icons.renderAll();

    try {
      try {
        this.scannerDetector = new BarcodeDetector({ formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'qr_code'] });
      } catch (error) {
        this.scannerDetector = new BarcodeDetector();
      }
      this.scannerStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
      const video = document.getElementById('pos-camera-video');
      if (!video) return this.stopScanner();
      video.srcObject = this.scannerStream;
      await video.play();
      this.scanFrame();
    } catch (error) {
      const hint = document.getElementById('pos-scanner-hint');
      if (hint) hint.textContent = 'Camera access failed. Check browser permissions or use a USB scanner.';
      this.stopScanner();
    }
  },

  async scanFrame() {
    const video = document.getElementById('pos-camera-video');
    if (!video || !this.scannerStream || !this.scannerDetector) return;
    try {
      const codes = await this.scannerDetector.detect(video);
      if (codes.length && codes[0].rawValue) {
        const barcode = codes[0].rawValue;
        this.closeScanner();
        this.addByBarcode(barcode);
        return;
      }
    } catch (error) {
      this.closeScanner();
      Utils.toast('Could not read this barcode. Try a USB scanner.', 'error');
      return;
    }
    this.scannerFrame = requestAnimationFrame(() => this.scanFrame());
  },

  stopScanner() {
    if (this.scannerFrame) cancelAnimationFrame(this.scannerFrame);
    this.scannerFrame = null;
    if (this.scannerStream) this.scannerStream.getTracks().forEach(track => track.stop());
    this.scannerStream = null;
    this.scannerDetector = null;
  },

  closeScanner() {
    this.stopScanner();
    const overlay = document.getElementById('modal-overlay');
    overlay.classList.remove('active');
    overlay.innerHTML = '';
  },

  showReceiptModalById(id) {
    const invoice = Storage.getById('invoices', id);
    if (!invoice) {
      Utils.toast('Receipt record not found', 'error');
      return;
    }
    const settings = Storage.get('settings') || {};
    const customer = invoice.customerId ? Storage.getById('customers', invoice.customerId) : null;
    const overlay = document.getElementById('modal-overlay');
    
    overlay.innerHTML = `
      <div class="modal receipt-modal-content">
        <div class="modal-header">
          <h3 class="modal-title">Thermal Receipt Preview</h3>
          <button class="modal-close" onclick="POS.closeScanner()"><i data-lucide="x"></i></button>
        </div>
        <div class="modal-body receipt-print-area">
          <div class="receipt-paper">
            <div class="receipt-header">
              <div class="receipt-title">${Utils.escapeHtml(settings.companyName || 'EASYBILL STORE')}</div>
              ${settings.address ? `<div style="font-size: 11px;">${Utils.escapeHtml(settings.address)}</div>` : ''}
              ${settings.phone ? `<div style="font-size: 11px;">Ph: ${Utils.escapeHtml(settings.phone)}</div>` : ''}
              ${settings.email ? `<div style="font-size: 11px;">Email: ${Utils.escapeHtml(settings.email)}</div>` : ''}
              ${settings.gstin ? `<div style="font-size: 11px;">GSTIN: ${Utils.escapeHtml(settings.gstin)}</div>` : ''}
            </div>

            <div style="font-size: 12px; margin-bottom: 8px;">
              <div><strong>Receipt #:</strong> ${Utils.escapeHtml(invoice.invoiceNumber)}</div>
              <div><strong>Date:</strong> ${Utils.formatDate(invoice.createdAt || invoice.invoiceDate)}</div>
              <div><strong>Customer:</strong> ${customer ? `${Utils.escapeHtml(customer.name || 'Customer')} (${Utils.escapeHtml(customer.phone)})` : Utils.escapeHtml(invoice.customerName || 'Walk-in Customer')}</div>
              <div><strong>Payment:</strong> ${Utils.escapeHtml(invoice.paymentMethod || 'Cash')}</div>
            </div>

            <div class="receipt-divider"></div>

            <table class="receipt-table">
              <thead>
                <tr>
                  <th>Item</th>
                  <th class="num">Qty</th>
                  <th class="num">Price</th>
                  <th class="num">Amt</th>
                </tr>
              </thead>
              <tbody>
                ${(invoice.items || []).map(item => `
                  <tr>
                    <td>${Utils.escapeHtml(item.name)}</td>
                    <td class="num">${item.quantity}</td>
                    <td class="num">${item.rate}</td>
                    <td class="num">${item.amount}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>

            <div class="receipt-divider"></div>

            <div class="receipt-totals">
              <div class="receipt-totals-row"><span>Subtotal:</span><span>${Utils.formatCurrency(invoice.subtotal || invoice.grandTotal)}</span></div>
              ${invoice.totalGst ? `<div class="receipt-totals-row"><span>GST:</span><span>${Utils.formatCurrency(invoice.totalGst)}</span></div>` : ''}
              <div class="receipt-totals-row grand"><span>GRAND TOTAL:</span><span>${Utils.formatCurrency(invoice.grandTotal)}</span></div>
            </div>

            <div class="receipt-footer">
              <p>Thank you for your visit</p>
              <p>We value your business</p>
              <p>Visit again</p>
            </div>
          </div>
        </div>
        <div class="modal-footer" style="justify-content: space-between;">
          <button class="btn btn-secondary" onclick="POS.closeScanner()">Close</button>
          <button class="btn btn-primary" onclick="window.print()">
            <i data-lucide="printer"></i> Print Receipt
          </button>
        </div>
      </div>
    `;

    overlay.classList.add('active');
    Icons.renderAll();
  }
};

// Handle Keyboard Shortcuts for POS
document.addEventListener('keydown', (e) => {
  if (App.currentView !== 'pos') return;

  if (e.key === 'Escape') {
    e.preventDefault(); // keep the browser / full-screen API from reacting to Esc inside POS
    const openDialog = document.querySelector('.modal-overlay.active');
    if (openDialog) {
      // A dialog is open: Esc only closes the invoice preview / scanner. Confirm dialogs and the command
      // center keep their own handling. POS itself stays open and nothing is cancelled.
      if (openDialog.id === 'modal-overlay') {
        if (POS.scannerStream || POS.scannerFrame) POS.closeScanner();
        else openDialog.classList.remove('active');
      }
      return;
    }
    POS.handleEscape(); // terminal -> Open bills, Open bills -> leave POS; refuses safely while a payment is being saved
    return;
  }

  // Overview shortcuts never submit or clear a bill that is not open on screen.
  if (POS.showBillOverview) {
    if (e.key === 'F2') {
      if (e.repeat || document.querySelector('.modal-overlay.active') || (App.isUserBusy && App.isUserBusy())) return;
      e.preventDefault();
      POS.addBill();
    }
    return;
  }

  if (e.key === 'F2') {
    e.preventDefault();
    const barcodeInput = document.getElementById('pos-barcode-input');
    if (barcodeInput) barcodeInput.focus();
  } else if (e.key === 'F4') {
    e.preventDefault();
    if (POS.cart.length > 0) POS.completeSale();
  } else if (e.key === 'F8') {
    e.preventDefault();
    POS.clearCart();
  } else if (e.key === 'F9') {
    e.preventDefault();
    const custSelect = document.getElementById('pos-customer');
    if (custSelect) {
      custSelect.value = '';
      POS.setCustomer('');
      Utils.toast('Set to Walk-in customer', 'info');
    }
  }
});

// Refresh just the summary, never the open bill cards or the active cart, after a cache update.
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('easybill:invoices-changed', () => {
    Promise.resolve().then(() => POS.refreshOverviewSummary());
  });
}
