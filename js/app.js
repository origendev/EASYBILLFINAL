/* ============================================
  EASYBILL — Main App Controller
   ============================================ */

const App = {
  currentView: 'dashboard',

  init() {
    // Handle browser back/forward
    window.addEventListener('hashchange', () => {
      const hash = window.location.hash.replace('#', '') || 'dashboard';
      // navigate() itself sets the hash, which fires this event. If the hash
      // already matches what is on screen, re-rendering would just redraw the
      // same page a second time, so skip it. Real back/forward still renders.
      if (this.routeKey(hash) === this._renderedRoute) return;
      this.navigate(hash, null, false);
    });

    // Refresh cloud data when the window regains focus. This never rebuilds the
    // screen unless the data actually changed AND the user is not busy:
    //  - at most once per 5 minutes, never two at once
    //  - unchanged data  -> no UI work at all
    //  - POS screen      -> only the product grid is refreshed (cart is untouched)
    //  - typing / dialog -> data is stored, screen updates on next navigation
    this._lastFocusSync = Date.now();
    this._focusSyncRunning = false;
    this._subscriptionCheckAt = 0;
    this._subscriptionTimer = setInterval(async () => {
      if (!Cloud.user || !Cloud.businessId || !Cloud.ready || this._focusSyncRunning) return;
      try {
        const before=JSON.stringify(Cloud.subscription||{}), next=await Cloud.refreshSubscriptionStatus();
        if (JSON.stringify(next)===before) return;
        if (Cloud.role!=='owner' && Cloud.accessBlocked()) { await Cloud.signOut(); return; }
        if (Cloud.role==='owner' && Cloud.accessBlocked()) { this.navigate('subscription'); return; }
        if (Cloud.canWrite()) await Cloud.loadBusinessData();
        this.navigate(this.currentView,null,false);
      } catch (error) { console.warn('Subscription refresh failed:',error); }
    }, 60000);
    window.addEventListener('focus', async () => {
      if (!Cloud.user || !Cloud.businessId || !Cloud.ready) return;
      if (this._focusSyncRunning) return;
      if (Date.now() - this._lastFocusSync < 5 * 60 * 1000) return;
      this._focusSyncRunning = true;
      try {
        if (Cloud.subscription) {
          const next=await Cloud.refreshSubscriptionStatus();
          if (Cloud.role!=='owner' && Cloud.accessBlocked()) { await Cloud.signOut(); return; }
          if (Cloud.role==='owner' && Cloud.accessBlocked()) { this.navigate('subscription'); return; }
        }
        const before = this.dataSignature();
        await Cloud.loadBusinessData();
        this._lastFocusSync = Date.now();
        if (this.dataSignature() === before) return;
        if (this.currentView === 'pos') {
          if (window.POS && typeof POS.refreshCatalog === 'function') POS.refreshCatalog();
          return;
        }
        if (this.isUserBusy()) return;
        this.navigate(this.currentView, null, false);
      } catch (error) {
        console.error('Could not refresh business data:', error);
        Cloud.setStatus('error');
        Utils.toast(Cloud.friendlyError(error), 'error');
      } finally {
        this._focusSyncRunning = false;
      }
    });

    // Mobile menu toggle
    const toggle = document.getElementById('mobile-menu-toggle');
    if (toggle) {
      toggle.addEventListener('click', () => {
        document.getElementById('sidebar').classList.toggle('open');
      });
    }

    // Close sidebar on mobile when clicking outside
    document.addEventListener('click', (e) => {
      const sidebar = document.getElementById('sidebar');
      const toggle = document.getElementById('mobile-menu-toggle');
      if (sidebar && sidebar.classList.contains('open') &&
          !sidebar.contains(e.target) && !toggle.contains(e.target)) {
        sidebar.classList.remove('open');
      }
    });

    // Close modal on overlay click
    document.getElementById('modal-overlay').addEventListener('click', (e) => {
      if (e.target === e.currentTarget) {
        e.currentTarget.classList.remove('active');
      }
    });

    document.getElementById('command-center').addEventListener('click', (e) => {
      if (e.target === e.currentTarget) this.closeCommandCenter();
    });

    // Close confirm dialog on overlay click
    document.getElementById('confirm-dialog').addEventListener('click', (e) => {
      if (e.target === e.currentTarget) {
        e.currentTarget.classList.remove('active');
        const cancelBtn = e.currentTarget.querySelector('.confirm-no');
        if (cancelBtn) cancelBtn.click();
      }
    });

    // Keep read-only accounts from queuing local writes while the database RLS is active.
    document.addEventListener('click', e => {
      if (!Cloud.subscription || Cloud.subscription.access_mode !== 'read_only') return;
      if (e.target.closest('.nav-item, #mobile-menu-toggle, #account-action, #super-admin-entry, .modal-close, .confirm-no, [data-view-only]')) return;
      if (this.currentView !== 'subscription' && e.target.closest('button, a, [role="button"]')) {
        e.preventDefault(); e.stopImmediatePropagation(); Utils.toast('This company has read-only access. Data cannot be changed.','error');
      }
    }, true);
    document.addEventListener('submit', e => {
      if (Cloud.subscription?.access_mode === 'read_only' && this.currentView !== 'subscription') {
        e.preventDefault(); e.stopImmediatePropagation(); Utils.toast('This company has read-only access. Data cannot be changed.','error');
      }
    }, true);

    // Initialize Lucide icons
    Icons.renderAll();

    Cloud.initialize().then(authenticated => {
      Cloud.updateAccountAction();
      if (Cloud.configured && !authenticated) {
        Cloud.showAuth();
        return;
      }
      if (Cloud.configured && Cloud.needsBusiness) {
        Cloud.showBusinessSetup();
        return;
      }
      this.startApplication();
      if (typeof Notifications !== 'undefined') Notifications.init();
      if (window.Operations && Cloud.canWrite()) Operations.syncPendingInvoices();
    }).catch(error => {
      console.error('EasyBill cloud startup error:', error);
      Cloud.updateAccountAction();
      Cloud.showAuth(Cloud.friendlyError(error));
    });
  },

  // Cheap fingerprint of the synced collections, used to detect real changes.
  dataSignature() {
    try {
      return ['customers', 'products', 'invoices', 'returns', 'settings']
        .map(key => JSON.stringify([Storage.getAll(key), Storage.get(key)]))
        .join('|');
    } catch (e) {
      return String(Date.now()); // unknown -> treat as changed
    }
  },

  // True when a re-render now could destroy the user's input.
  isUserBusy() {
    const el = document.activeElement;
    if (el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return true;
    if (el && el.isContentEditable) return true;
    if (document.querySelector('.modal-overlay.active')) return true;
    return false;
  },

  startApplication() {
    const hash = Cloud.accessBlocked() && Cloud.role === 'owner'
      ? 'subscription' : (window.location.hash.replace('#', '') || 'dashboard');
    this.applyRoleNavigation();
    this.applySubscriptionRestriction();
    this.navigate(hash);
    if (window.Notifications) {
  Notifications.init();
}
    this.updateStorageStatus();
    if (window.Assistant) Assistant.init();
    if (window.Subscription) Subscription.notifyOnLogin();
    Cloud.checkSuperAdmin().then(() => this.applySuperAdminEntry());
  },

  applySubscriptionRestriction() {
    document.body.classList.toggle('access-read-only', Cloud.subscription?.access_mode === 'read_only');
    document.body.classList.toggle('access-restricted', Cloud.accessBlocked());
    this.renderSubscriptionBanner();
    this.applySuperAdminEntry();
  },

  /* Clear renewal / restriction message. Shown only when the server reports a restriction or an enforced expiry/grace. */
  renderSubscriptionBanner() {
    const s = Cloud.subscription || {};
    let bar = document.getElementById('subscription-banner');
    let text = '';
    if (s.access_mode === 'blocked') text = s.status === 'suspended' ? 'This company has been suspended by EasyBILL. Contact support.' : 'No active subscription. Subscribe to continue using EasyBILL.';
    else if (s.access_mode === 'read_only') text = s.status === 'expired' ? 'Your subscription has expired. Data is read-only until you renew.' : 'This company has read-only access. Data cannot be changed.';
    else if (s.enforced && s.status === 'grace') text = 'Your subscription has expired and is in its grace period. Renew now to avoid interruption.';
    if (!text) { bar?.remove(); return; }
    if (!bar) {
      bar = document.createElement('div'); bar.id = 'subscription-banner'; bar.className = 'subscription-banner'; bar.setAttribute('role', 'status');
      const header = document.querySelector('.page-header'); if (header) header.before(bar); else return;
    }
    bar.textContent = text + (Cloud.role === 'owner' ? ' Open Subscription to renew.' : ' Ask the business owner to renew.');
  },

  /* Header Super Admin entry. Visibility = server-side is_super_admin() result only. */
  applySuperAdminEntry() {
    const button = document.getElementById('super-admin-entry');
    if (button) button.hidden = !Cloud.isSuperAdmin;
  },

  applyRoleNavigation() {
    const cashier = Cloud.user && Cloud.role === 'cashier';
    // Notifications and Subscription keep their existing owner-only flag. Employees (cashier role) additionally get
    // display:none, because the `hidden` attribute alone is overridden by `.nav-item { display: flex }`. Display is
    // reset for every other role so a previous employee session on the same page cannot leave the items hidden.
    document.querySelectorAll('.nav-item[data-view="subscription"], .nav-item[data-view="notifications"]').forEach(item => {
      item.hidden = Cloud.role !== 'owner';
      item.style.display = cashier ? 'none' : '';
    });
    // AI Assistant is available to every role, employees included.
    document.querySelectorAll('.nav-item[data-view="assistant"]').forEach(item => { item.hidden = false; item.style.display = ''; });
    document.querySelectorAll('.nav-item').forEach(item => {
      // Employees (cashier role) keep Sales Reports; only Settings is hidden.
      if (item.dataset.view === 'settings') item.hidden = Boolean(cashier);
      if (item.dataset.view === 'reports') item.hidden = false;
    });
        document.querySelectorAll('.nav-item[data-view="reports"]').forEach(item => { item.style.display = ''; });
        document.querySelectorAll('.nav-item[data-view="settings"]').forEach(item => { item.style.display = cashier ? 'none' : ''; });
    const account = document.getElementById('account-action');
    if (account && Cloud.user) account.title = `Signed in as ${Cloud.role || 'member'}`;
  },

  updateStorageStatus() {
    const status = document.getElementById('storage-status');
    if (!status) return;
    const ready = Storage.isAvailable();
    const labels = {
      syncing: 'Syncing cloud data...',
      synced: 'Cloud data synced',
      error: 'Cloud sync issue',
      'signed-out': 'Sign-in required'
    };
    const label = Cloud.configured ? (labels[Cloud.status] || 'Cloud data ready') : 'Local data ready';
    status.classList.toggle('is-warning', !ready || (Cloud.configured && Cloud.status === 'error'));
    status.querySelector('span:last-child').textContent = ready ? label : 'Storage unavailable';
  },

  showCommandCenter() {
    const overlay = document.getElementById('command-center');
    if (!overlay) return;
    overlay.classList.add('active');
    Icons.renderAll();
  },

  closeCommandCenter() {
    const overlay = document.getElementById('command-center');
    if (overlay) overlay.classList.remove('active');
  },

  command(view) {
    this.closeCommandCenter();
    this.navigate(view);
  },

  // Normalised "view[:param]" key, mirroring the redirects done in navigate().
  routeKey(hash) {
    let [view, param] = String(hash || 'dashboard').split(':');
    if (view === 'new-invoice' || view === 'invoices') { view = 'pos'; param = null; }
    return param ? `${view}:${param}` : view;
  },

  navigate(view, param = null, updateHash = true) {
    // Parse view:param from hash if needed.
    if (view.includes(':')) {
      const parts = view.split(':');
      view = parts[0];
      param = parts[1];
    }

    if (view === 'new-invoice' || view === 'invoices') {
      view = 'pos';
      param = null;
    }

    if (Cloud.role === 'owner' && Cloud.accessBlocked() && view !== 'subscription' && view !== 'notifications') {
      view='subscription'; param=null;
    }

    if (Cloud.user && Cloud.role === 'cashier' && ['settings'].includes(view)) { Utils.toast('This workspace requires owner or manager permission.','error'); view='dashboard'; param=null; }

    // Notifications and Subscription are not available to Employee (cashier) accounts. Checked here so the sidebar,
    // command palette, direct URL (#notifications / #subscription) and back/forward all end up denied.
    // AI Assistant stays available to employees.
    if (Cloud.user && Cloud.role === 'cashier' && ['notifications', 'subscription'].includes(view)) {
      Utils.toast(`Access restricted: ${view === 'subscription' ? 'Subscription' : 'Notifications'} is not available for employee accounts. Please contact your business owner.`, 'error');
      view = 'dashboard'; param = null;
      // Replace (not push) the blocked hash so Back / refresh cannot retry it or trap the employee in a loop.
      let replaced = false;
      try {
        if (window.history && typeof window.history.replaceState === 'function') { window.history.replaceState(null, '', '#dashboard'); replaced = true; }
      } catch (_) { /* fall back to assigning the hash below */ }
      updateHash = !replaced;
    }

    if (this.currentView === 'pos' && view !== 'pos' && window.POS) POS.stopScanner();
    // Remember the page POS was opened from so Esc / Exit POS can return there (not always the Dashboard).
    const enteringPOS = view === 'pos' && this.currentView !== 'pos';
    if (enteringPOS) this.posReturnView = this.currentView || 'dashboard';
    this.currentView = view;
    document.body.classList.toggle('pos-fullscreen', view === 'pos');
    this._renderedRoute = this.routeKey(param ? `${view}:${param}` : view);

    // Update hash
    if (updateHash) {
      const hash = param ? `${view}:${param}` : view;
      window.location.hash = hash;
    }

    // Update page header
    this.updateHeader(view);

    // Update active nav
    document.querySelectorAll('.nav-item').forEach(item => {
      item.classList.toggle('active', item.dataset.view === view);
    });

    // Close mobile sidebar
    const sidebar = document.getElementById('sidebar');
    if (sidebar) sidebar.classList.remove('open');

    // Render view
    switch (view) {
      case 'reports':
        Reports.render();
        break;
      case 'customers':
        Customers.render();
        break;
      case 'products':
        Products.render();
        break;
      case 'pos':
        if (enteringPOS) POS.showOpenBills(); // Open bills is the mandatory entry point; never reopen the last bill
        POS.render();
        break;
      case 'stocks':
        Stocks.render();
        break;
      case 'barcode-generator':
        BarcodeGenerator.render();
        break;
      case 'settings':
        Settings.render();
        break;
      case 'operations':
        Operations.render();
        break;
      case 'subscription':
        Subscription.render();
        break;
      case 'notifications':
        Notifications.renderPage();
        break;
      case 'assistant':
        Assistant.renderPage();
        break;
      default:
        Dashboard.render();
    }
    this.updateStorageStatus();
    if (window.Assistant) Assistant.syncWidgetForView(view);
  },

  // Leave full-screen POS and return to the page it was opened from (Dashboard if unknown).
  exitPOS() {
    const target = this.posReturnView && this.posReturnView !== 'pos' ? this.posReturnView : 'dashboard';
    this.navigate(target);
  },

  updateHeader(view) {
    const titles = {
      'dashboard': { title: 'Dashboard', subtitle: 'Overview of your business & insights' },
      'pos': { title: 'Point of Sale', subtitle: 'Fast checkout & customer mobile billing' },
      'reports': { title: 'Sales Reports', subtitle: 'Review sales, profit, loss, and expenses by period' },
      'customers': { title: 'Customers', subtitle: 'Manage customer database by mobile number' },
      'products': { title: 'Products & Services', subtitle: 'Manage product catalog, prices & cost' },
      'stocks': { title: 'Stocks', subtitle: 'Monitor product quantities and low-stock alerts' },
      'barcode-generator': { title: 'Barcode Generator', subtitle: 'Create, save, and print product barcode labels' },
      'settings': { title: 'Settings', subtitle: 'Configure your business profile and preferences' },
      'assistant': { title: 'AI Assistant'},
      'operations': Cloud.user && Cloud.role === 'cashier'
        ? { title: 'Operations & Loyalty', subtitle: 'Suppliers, purchases, returns, cashier shifts and loyalty' }
        : { title: 'Operations & Loyalty', subtitle: 'Suppliers, purchases, returns, cashier shifts, loyalty, staff access, data tools and activity log' }
      ,'subscription': {title:'Subscription',subtitle:'Manage your EasyBILL plan and billing notifications'}
      ,'notifications': {title:'Notifications',subtitle:'Announcements and updates from EasyBILL'}
    };

    const info = titles[view] || titles['dashboard'];
    const titleEl = document.getElementById('page-title');
    const subtitleEl = document.getElementById('page-subtitle');

    if (titleEl) titleEl.textContent = info.title;
    if (subtitleEl) subtitleEl.textContent = Cloud.subscription?.access_mode === 'read_only'
      ? `Read-only access · ${info.subtitle}` : info.subtitle;
  }
};

// Boot up when DOM is ready
document.addEventListener('DOMContentLoaded', () => {
  App.init();
});
