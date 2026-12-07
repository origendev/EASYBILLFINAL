/* EasyBILL Super Admin dashboard.
   Authorization is decided ONLY by the database (is_super_admin() + every admin_* RPC re-checks it).
   The browser never writes subscription tables directly; every change goes through an audited RPC that requires a reason. */
const SuperAdmin = {
  client: null, user: null, page: 'overview', data: {},
  titles: {
    overview: ['Overview', 'Businesses, subscriptions and revenue at a glance'],
    reports: ['Reports & Analytics', 'Platform-wide revenue, registrations and subscription trends'],
    businesses: ['Businesses', 'Registered businesses, owners, members and access'],
    subscriptions: ['Subscriptions', 'Assign, extend, activate and review subscriptions'],
    plans: ['Plans', 'Subscription plans and pricing'],
    payments: ['Payments', 'Recorded subscription payments'],
    users: ['Users', 'Registered users and their business roles'],
    admins: ['Super Admins', 'Authorized administrators'],
    notifications: ['Notifications', 'Send announcements and updates to businesses'],
    activity: ['Audit history', 'Every administrative change, with its reason'],
    settings: ['Settings', 'Deployment notes']
  },
  esc(v) { return String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); },
  date(v) { return v ? new Date(v).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '—'; },
  money(v, c = 'INR') { return new Intl.NumberFormat('en-IN', { style: 'currency', currency: c || 'INR', maximumFractionDigits: 2 }).format(Number(v) || 0); },
  /* Transient notification. Each call appends its own element to #toast-container and removes it again,
     so nothing is left on screen (the old version wrote plain text into the container and never cleared it). */
  toast(message, type = 'success') {
    const c = document.getElementById('toast-container'); if (!c) return;
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    const icon = document.createElement('span'); icon.className = 'toast-icon';
    const glyph = document.createElement('i'); glyph.setAttribute('data-lucide', type === 'error' ? 'x-circle' : 'check-circle'); icon.appendChild(glyph);
    const text = document.createElement('span'); text.className = 'toast-message'; text.textContent = String(message ?? '');
    el.append(icon, text); c.appendChild(el);
    if (window.lucide?.createIcons) window.lucide.createIcons();
    while (c.children.length > 4) c.firstElementChild.remove();   // never let notifications pile up
    const remove = () => { if (!el.isConnected) return; el.classList.add('toast-exit'); setTimeout(() => el.remove(), 300); };
    setTimeout(remove, type === 'error' ? 6000 : 3000);
  },
  friendly(e) {
    const m = String(e?.message || e || '');
    console.error('[Super Admin]', e);
    if (/schema cache|could not find the function|does not exist/i.test(m)) return 'The database migrations for this feature have not been applied yet (see docs/SUBSCRIPTION_SYSTEM.md).';
    if (/Super Admin access required/i.test(m)) return 'This account is not authorized for Super Admin actions.';
    return m || 'Request failed.';
  },
  async init() {
    const cfg = window.EASYBILL_SUPABASE_CONFIG || {};
    if (!cfg.url || !cfg.publishableKey || !window.supabase) { this.message('EasyBILL Supabase configuration is unavailable.'); return; }
    this.client = window.supabase.createClient(cfg.url, cfg.publishableKey);   // same storage key as the main app => shared session
    const $ = id => document.getElementById(id);
    $('admin-login-form').addEventListener('submit', e => this.login(e));
    $('admin-signout').addEventListener('click', () => this.signOut());
    $('admin-refresh').addEventListener('click', () => this.renderPage());
    $('admin-menu').addEventListener('click', () => $('admin-sidebar').classList.toggle('open'));
    $('admin-sidebar').addEventListener('click', e => { const b = e.target.closest('[data-page]'); if (b) this.go(b.dataset.page); });
    $('admin-modal-close').addEventListener('click', () => this.closeModal());
    $('admin-modal').addEventListener('click', e => { if (e.target.id === 'admin-modal') this.closeModal(); });
    $('admin-page').addEventListener('click', e => this.handleClick(e));
    $('admin-modal-body').addEventListener('click', e => this.handleClick(e));
    const { data: { user } } = await this.client.auth.getUser();
    if (user) { this.user = user; await this.authorize(false); }
  },
  message(text) { document.getElementById('admin-login-message').textContent = text; },
  async login(e) {
    e.preventDefault(); this.message('');
    const f = e.currentTarget, b = f.querySelector('button'); b.disabled = true;
    try {
      const { data, error } = await this.client.auth.signInWithPassword({ email: f.email.value.trim(), password: f.password.value });
      if (error) throw error;
      this.user = data.user; await this.authorize(true);
    } catch (err) { this.message(err.message || 'Unable to sign in.'); } finally { b.disabled = false; }
  },
  async authorize(signedInHere) {
    const { data, error } = await this.client.rpc('is_super_admin');
    if (error || data !== true) {
      if (signedInHere) await this.client.auth.signOut();   // never leave a non-admin session created on this page
      this.user = null;
      this.message(error ? this.friendly(error) : 'This account is not authorized for Super Admin access.');
      return;
    }
    document.getElementById('admin-auth').hidden = true;
    document.getElementById('admin-shell').hidden = false;
    document.getElementById('admin-email').textContent = this.user.email || '';
    await this.go(location.hash.slice(1) || 'overview');
  },
  async signOut() { await this.client.auth.signOut(); location.href = 'super-admin.html'; },
  async go(page) {
    this.page = this.titles[page] ? page : 'overview';
    document.querySelectorAll('[data-page]').forEach(b => b.classList.toggle('active', b.dataset.page === this.page));
    location.hash = this.page;
    document.getElementById('admin-sidebar').classList.remove('open');
    const [title, sub] = this.titles[this.page];
    document.getElementById('admin-title').textContent = title;
    document.getElementById('admin-subtitle').textContent = sub;
    await this.renderPage();
  },
  async rpc(name, args = {}) { const { data, error } = await this.client.rpc(name, args); if (error) throw error; return data; },
  async renderPage() {
    this.destroyCharts();   // never leave Chart.js instances behind when the page changes or refreshes
    const root = document.getElementById('admin-page');
    root.innerHTML = '<div class="admin-panel">Loading…</div>';
    try {
      const fn = { overview: 'overview', reports: 'reports', businesses: 'businesses', subscriptions: 'businesses', plans: 'plans', payments: 'payments', users: 'users', admins: 'admins', notifications: 'notifications', activity: 'activity', settings: 'settings' }[this.page];
      await this[fn](root);
      if (window.lucide?.createIcons) window.lucide.createIcons();
    } catch (e) { root.innerHTML = `<div class="admin-panel admin-empty">${this.esc(this.friendly(e))}</div>`; }
  },
  statusLabel(s) {
    if (!s) return 'Unknown';
    if (s.admin_access_mode === 'blocked') return 'Suspended';
    if (s.admin_access_mode === 'read_only') return 'Read only';
    return ({ active: s.is_trial ? 'Trial' : 'Active', grace: 'Grace period', expired: 'Expired', unsubscribed: 'No subscription' })[s.status] || s.status;
  },
  tagClass(label) { return /Expired|Suspended/.test(label) ? 'danger' : /Grace|Read|No sub/.test(label) ? 'warn' : ''; },
  table(headers, rows) {
    return `<div class="admin-table-wrap"><table class="admin-table"><thead><tr>${headers.map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.join('') || `<tr><td colspan="${headers.length}" class="admin-empty">Nothing to show.</td></tr>`}</tbody></table></div>`;
  },

  /* ---------- Overview ---------- */
  async overview(root) {
    const d = await this.rpc('admin_dashboard');
    const stats = [['Registered businesses', d.businesses], ['Registered users', d.users], ['Active subscriptions', d.active], ['Trial subscriptions', d.trial], ['In grace period', d.grace],
      ['Expired subscriptions', d.expired], ['No subscription', d.unsubscribed], ['Suspended businesses', d.suspended], ['Read-only businesses', d.read_only],
      ['Enforcement enabled for', `${d.enforced} business(es)`], ['Revenue this month', this.money(d.monthly_revenue)], ['Total revenue', this.money(d.total_revenue)]];
    root.innerHTML = `<div class="admin-grid">${stats.map(([k, v]) => `<article class="admin-stat"><span>${this.esc(k)}</span><strong>${this.esc(v)}</strong></article>`).join('')}</div>
      <section class="admin-panel"><h2>Recent administrator activity</h2>${(d.recent || []).length ? `<div class="admin-activity">${d.recent.map(a => `<div class="admin-activity-row"><div><strong>${this.esc(a.action.replaceAll('_', ' '))}</strong>${this.esc(a.business_name || 'System')} · ${this.esc(a.admin_email || 'System')}${a.reason ? ` · “${this.esc(a.reason)}”` : ''}</div><time>${this.date(a.created_at)}</time></div>`).join('')}</div>` : '<div class="admin-empty">No administrator actions recorded yet.</div>'}</section>`;
  },

  /* ---------- Reports & Analytics ----------
     Data comes only from the existing read-only RPCs (admin_dashboard, admin_businesses, admin_payments); every one of them
     re-checks is_super_admin() on the server. Calculations live in js/super-admin-reports.js. Names, e-mails and phone numbers
     are dropped as soon as the data arrives, so the reports page never holds or renders personal details. */
  charts: [],
  reportRange: { key: 'last30', from: '', to: '' },
  destroyCharts() { (this.charts || []).forEach(c => { try { c.destroy(); } catch (e) { /* already gone */ } }); this.charts = []; },
  num(v) { return Number(v || 0).toLocaleString('en-IN'); },
  deltaChip(change, days) {
    const vs = `vs previous ${days} day${days === 1 ? '' : 's'}`;
    if (change === null) return `<span class="sa-delta flat">New · nothing in the previous period</span>`;
    if (change === 0 || Math.abs(change) < 0.05) return `<span class="sa-delta flat">No change ${vs}</span>`;
    return `<span class="sa-delta ${change > 0 ? 'up' : 'down'}"><span aria-hidden="true">${change > 0 ? '▲' : '▼'}</span> ${Math.abs(change).toLocaleString('en-IN', { maximumFractionDigits: 1 })}% <span class="sr-only">${change > 0 ? 'up' : 'down'}</span>${vs}</span>`;
  },
  kpi(label, value, sub = '') {
    return `<article class="admin-stat sa-kpi"><span>${this.esc(label)}</span><strong>${this.esc(value)}</strong>${sub ? `<small>${sub}</small>` : ''}</article>`;
  },
  async reports(root) {
    const R = window.SuperAdminReports;
    if (!R) throw new Error('The reports module (js/super-admin-reports.js) did not load.');
    let d, businesses, payments;
    const token = this.reportToken = (this.reportToken || 0) + 1;
    try {
      [d, businesses, payments] = await Promise.all([this.rpc('admin_dashboard'), this.rpc('admin_businesses', { p_search: null }), this.rpc('admin_payments', { p_limit: R.MAX_PAYMENTS })]);
    } catch (e) {
      if (token !== this.reportToken || this.page !== 'reports') return;
      this.data.reports = null;
      root.innerHTML = `<section class="admin-panel admin-empty sa-error" role="alert"><p><strong>Reports could not be loaded.</strong></p><p>${this.esc(this.friendly(e))}</p><button class="btn btn-primary" type="button" data-action="report-retry">Try again</button></section>`;
      return;
    }
    if (token !== this.reportToken || this.page !== 'reports') return;   // admin already moved to another page or refreshed
    this.data.reports = {
      dashboard: { businesses: d?.businesses, users: d?.users, total_revenue: d?.total_revenue },
      businesses: (Array.isArray(businesses) ? businesses : []).map(b => R.minimiseBusiness(b)),
      payments: (Array.isArray(payments) ? payments : []).map(p => ({ id: p.id, amount: p.amount, currency: p.currency, method: p.method, status: p.status, reference: p.reference, paid_at: p.paid_at, created_at: p.created_at })),
      loadedAt: new Date()
    };
    root.innerHTML = `<section class="admin-panel sa-filter-bar" aria-label="Reporting period">
        <div class="sa-range" role="group" aria-label="Reporting period">${R.PRESETS.map(([k, l]) => `<button type="button" class="sa-range-btn" data-action="report-range" data-range="${k}" aria-pressed="false">${l}</button>`).join('')}</div>
        <form class="sa-custom" id="sa-custom" novalidate hidden><label>From<input type="date" name="from" required></label><label>To<input type="date" name="to" required></label><button class="btn btn-primary" type="submit">Apply</button></form>
        <p class="sa-filter-error" id="sa-filter-error" role="alert"></p>
      </section>
      <p class="sa-loaded" id="sa-loaded"></p>
      <div id="sa-report-body" aria-live="polite"></div>`;
    document.getElementById('sa-custom').addEventListener('submit', e => { e.preventDefault(); this.applyCustomRange(); });
    this.drawReports();
  },
  setReportRange(key) {
    const R = window.SuperAdminReports, prev = R.resolveRange(this.reportRange.key, new Date(), this.reportRange);
    if (key === 'custom' && prev.ok) {   // start the custom range from whatever is currently shown
      this.reportRange.from = R.dayKey(prev.start); this.reportRange.to = R.dayKey(R.addDays(prev.end, -1));
    }
    this.reportRange.key = key; this.drawReports();
  },
  applyCustomRange() {
    const f = document.getElementById('sa-custom');
    this.reportRange = { key: 'custom', from: f.from.value, to: f.to.value };
    this.drawReports();
  },
  drawReports() {
    const R = window.SuperAdminReports, st = this.data.reports, body = document.getElementById('sa-report-body');
    if (!R || !st || !body) return;
    const key = this.reportRange.key, range = R.resolveRange(key, new Date(), this.reportRange);
    document.querySelectorAll('.sa-range-btn').forEach(b => { const on = b.dataset.range === key; b.classList.toggle('active', on); b.setAttribute('aria-pressed', String(on)); });
    const form = document.getElementById('sa-custom'), err = document.getElementById('sa-filter-error');
    form.hidden = key !== 'custom';
    form.from.max = form.to.max = R.dayKey(new Date());
    if (key === 'custom') { form.from.value = this.reportRange.from || ''; form.to.value = this.reportRange.to || ''; }
    err.textContent = range.ok ? '' : range.error;
    document.getElementById('sa-loaded').textContent = `Live data loaded ${st.loadedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · use Refresh to reload`;
    if (!range.ok) return;   // keep the previous results on screen while the custom dates are being corrected

    const s = R.summarise({ dashboard: st.dashboard, businesses: st.businesses, payments: st.payments, range });
    const sn = s.snapshot, rv = s.revenue, pct = n => (sn.businesses ? Math.round((n / sn.businesses) * 100) : 0) + '% of businesses';
    this.destroyCharts();
    body.innerHTML = `${s.notices.length ? `<div class="sa-notice" role="status"><strong>Please note</strong><ul>${s.notices.map(n => `<li>${this.esc(n)}</li>`).join('')}</ul></div>` : ''}
      <h2 class="sa-section-title">Platform snapshot <small>Current position — not affected by the selected period</small></h2>
      <div class="sa-kpi-grid">
        ${this.kpi('Registered businesses', this.num(sn.businesses))}
        ${this.kpi('Registered users', sn.users == null ? '—' : this.num(sn.users))}
        ${this.kpi('Active subscriptions', this.num(sn.active), pct(sn.active))}
        ${this.kpi('Trial subscriptions', this.num(sn.trial), pct(sn.trial))}
        ${this.kpi('Expired subscriptions', this.num(sn.expired), `${this.num(sn.grace)} more in grace period`)}
        ${this.kpi('Businesses without subscription', this.num(sn.unsubscribed), pct(sn.unsubscribed))}
      </div>
      <h2 class="sa-section-title">Performance <small>${this.esc(range.label)} · ${R.fmtDay(range.start)} – ${R.fmtDay(R.addDays(range.end, -1))}</small></h2>
      <div class="sa-kpi-grid">
        ${this.kpi('Total revenue', this.money(rv.total), 'All time · verified payments only')}
        ${this.kpi('Revenue this month', this.money(rv.month), 'Current calendar month')}
        ${this.kpi('Revenue in period', this.money(rv.period), this.deltaChip(rv.change, range.days))}
        ${this.kpi('New businesses', this.num(s.registrations.period), this.deltaChip(s.registrations.change, range.days))}
        ${this.kpi('New paid subscriptions', this.num(s.subscriptions.newPaid), this.deltaChip(s.subscriptions.change, range.days))}
        ${this.kpi('Average payment', this.money(rv.average), `${this.num(rv.count)} payment${rv.count === 1 ? '' : 's'} in period${s.subscriptions.complimentary ? ` · ${this.num(s.subscriptions.complimentary)} complimentary (no revenue)` : ''}`)}
      </div>
      <div class="sa-chart-grid">
        ${this.chartCard('sa-revenue-chart', `Revenue over time (${range.granularity === 'day' ? 'daily' : 'monthly'})`, 'Verified payments, complimentary excluded', 'sa-wide')}
        ${this.chartCard('sa-registrations-chart', 'New business registrations', `Per ${range.granularity}`)}
        ${this.chartCard('sa-status-chart', 'Active vs expired vs trial', 'Subscription status of all businesses today')}
        ${this.chartCard('sa-plan-chart', 'Subscription plan distribution', 'Current plan of each subscribed business')}
        ${this.chartCard('sa-trend-chart', 'Payment &amp; revenue trends', 'Payments received and cumulative revenue in the period', 'sa-wide')}
      </div>
      <section class="admin-panel"><h2>Payment records in this period</h2>${this.table(['Outcome', 'Records', 'Counted as revenue'], [
        ['Verified payments', rv.count, 'Yes'], ['Complimentary grants', s.paymentStatus.complimentary, 'No — free access'], ['Pending', s.paymentStatus.pending, 'No'], ['Failed', s.paymentStatus.failed, 'No'], ['Refunded', s.paymentStatus.refunded, 'No']
      ].map(([k, n, c]) => `<tr><td><strong>${k}</strong></td><td>${this.num(n)}</td><td><span class="admin-tag ${c === 'Yes' ? '' : 'warn'}">${c}</span></td></tr>`))}</section>
      <details class="admin-panel sa-method"><summary>How these figures are calculated</summary><ul>
        <li><b>Revenue</b> is the sum of real payment records with status <i>verified</i> and a method other than <i>complimentary</i>. Pending, failed, refunded and zero-amount records are never counted, and each payment is counted once. Plan prices are never added up.</li>
        <li><b>Payment date</b> is the recorded paid date (or the creation date when none exists). Periods and chart buckets follow your local calendar days; ranges up to ${R.DAILY_BUCKET_LIMIT} days are shown per day, longer ranges per month.</li>
        <li><b>Subscription status, plan distribution and totals</b> describe today, so they do not change with the period. A trial in its grace period still counts as a trial.</li>
        <li><b>New paid subscriptions</b> counts verified paid payments recorded in the period. Free trials are not payments and are therefore not included.</li>
        <li><b>Growth</b> compares the period with the equally long period immediately before it.</li>
      </ul></details>`;
    this.renderReportCharts(s);
  },
  chartCard(id, title, meta, extra = '') {
    return `<article class="chart-card ${extra}"><div class="chart-card-header"><h3 class="chart-card-title">${title}</h3><span class="chart-card-meta">${meta}</span></div><div class="chart-container"><canvas id="${id}" role="img" aria-label="${title.replace(/&amp;/g, 'and')}"></canvas></div></article>`;
  },
  makeChart(id, config, emptyMessage) {
    const canvas = document.getElementById(id); if (!canvas) return;
    const showEmpty = msg => { canvas.hidden = true; const el = document.createElement('div'); el.className = 'chart-empty'; el.textContent = msg; canvas.parentElement.appendChild(el); };
    if (emptyMessage) return showEmpty(emptyMessage);
    if (typeof Chart === 'undefined') return showEmpty('Charts are unavailable. Reload the page to retry.');
    try { this.charts.push(new Chart(canvas, config)); } catch (e) { console.error('[Super Admin] chart failed', id, e); showEmpty('This chart could not be rendered.'); }
  },
  renderReportCharts(s) {
    const css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
    const text = css('--text-secondary') || '#46553F', grid = css('--border') || '#D6DECB';
    const compact = v => '₹' + new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 1 }).format(v);
    const axis = { border: { display: false }, grid: { color: grid, drawTicks: false }, ticks: { color: text, font: { size: 11 } } };
    const xAxis = { ...axis, grid: { display: false }, ticks: { ...axis.ticks, maxRotation: 0, autoSkip: true, maxTicksLimit: 12 } };
    const tooltip = { backgroundColor: 'rgba(15, 23, 42, 0.92)', titleColor: '#ffffff', bodyColor: '#e2e8f0', borderWidth: 0, padding: 10 };
    const legend = (position = 'top') => ({ position, align: position === 'top' ? 'end' : 'center', labels: { color: text, usePointStyle: true, pointStyle: 'circle', padding: 14, font: { size: 11, weight: '600' } } });
    const base = { maintainAspectRatio: false, animation: { duration: 600, easing: 'easeOutQuart' } };
    const S = s.series, labels = S.labels, sum = a => a.reduce((n, v) => n + v, 0);
    const colors = { active: '#3F542B', trial: '#2da394', grace: '#e9aa38', expired: '#ed7052', unsubscribed: '#a4ad9a', suspended: '#8b6bc1', unknown: '#8b9a82' };

    this.makeChart('sa-revenue-chart', {
      type: 'bar',
      data: { labels, datasets: [{ label: 'Revenue', data: S.revenue, backgroundColor: 'rgba(104, 124, 62, 0.92)', borderColor: '#3F542B', borderWidth: 1, borderRadius: 5, maxBarThickness: 30 }] },
      options: { ...base, interaction: { mode: 'index', intersect: false }, plugins: { legend: legend(), tooltip: { ...tooltip, callbacks: { label: c => ` Revenue: ${this.money(c.raw)}` } } }, scales: { x: xAxis, y: { ...axis, beginAtZero: true, ticks: { ...axis.ticks, callback: compact } } } }
    }, sum(S.revenue) > 0 ? '' : 'No revenue recorded in this period.');

    this.makeChart('sa-registrations-chart', {
      type: 'line',
      data: { labels, datasets: [{ label: 'New businesses', data: S.registrations, borderColor: '#2da394', backgroundColor: 'rgba(45, 163, 148, 0.16)', fill: true, tension: 0.25, pointRadius: 2.5, pointBackgroundColor: '#2da394', borderWidth: 2.5 }] },
      options: { ...base, interaction: { mode: 'index', intersect: false }, plugins: { legend: legend(), tooltip }, scales: { x: xAxis, y: { ...axis, beginAtZero: true, ticks: { ...axis.ticks, precision: 0 } } } }
    }, sum(S.registrations) > 0 ? '' : 'No new businesses registered in this period.');

    const states = s.statusDistribution.filter(x => x.count > 0), total = sum(states.map(x => x.count));
    this.makeChart('sa-status-chart', {
      type: 'doughnut',
      data: { labels: states.map(x => x.label), datasets: [{ data: states.map(x => x.count), backgroundColor: states.map(x => colors[x.key]), borderColor: '#ffffff', borderWidth: 2 }] },
      options: { ...base, cutout: '62%', plugins: { legend: { ...legend('bottom'), labels: { ...legend('bottom').labels, generateLabels: ch => ch.data.labels.map((l, i) => ({ text: `${l} (${ch.data.datasets[0].data[i]})`, fillStyle: ch.data.datasets[0].backgroundColor[i], strokeStyle: '#ffffff', lineWidth: 1, hidden: !ch.getDataVisibility(i), index: i, pointStyle: 'circle' })) } },
        tooltip: { ...tooltip, callbacks: { label: c => ` ${c.label}: ${c.raw} (${Math.round((c.raw / total) * 100)}%)` } } } }
    }, total > 0 ? '' : 'No businesses registered yet.');

    const plans = s.planDistribution, planTotal = sum(plans.map(p => p.count));
    this.makeChart('sa-plan-chart', {
      type: 'bar',
      data: { labels: plans.map(p => p.label), datasets: [{ label: 'Businesses', data: plans.map(p => p.count), backgroundColor: 'rgba(63, 84, 43, 0.92)', borderColor: '#3F542B', borderWidth: 1, borderRadius: 5, maxBarThickness: 26 }] },
      options: { ...base, indexAxis: 'y', plugins: { legend: { display: false }, tooltip: { ...tooltip, callbacks: { label: c => ` ${c.raw} business${c.raw === 1 ? '' : 'es'} (${Math.round((c.raw / planTotal) * 100)}%)` } } },
        scales: { x: { ...axis, beginAtZero: true, ticks: { ...axis.ticks, precision: 0 } }, y: { ...axis, grid: { display: false } } } }
    }, planTotal > 0 ? '' : 'No businesses have a subscription plan yet.');

    this.makeChart('sa-trend-chart', {
      type: 'bar',
      data: { labels, datasets: [
        { type: 'line', label: 'Cumulative revenue', data: S.cumulative, yAxisID: 'y1', borderColor: '#3F542B', backgroundColor: '#3F542B', tension: 0.25, pointRadius: 2, borderWidth: 2.5, order: 1 },
        { type: 'bar', label: 'Payments received', data: S.payments, yAxisID: 'y', backgroundColor: 'rgba(45, 163, 148, 0.88)', borderColor: '#2da394', borderWidth: 1, borderRadius: 5, maxBarThickness: 26, order: 2 }
      ] },
      options: { ...base, interaction: { mode: 'index', intersect: false }, plugins: { legend: legend(), tooltip: { ...tooltip, callbacks: { label: c => c.dataset.yAxisID === 'y1' ? ` Cumulative revenue: ${this.money(c.raw)}` : ` Payments received: ${c.raw}` } } },
        scales: { x: xAxis, y: { ...axis, beginAtZero: true, position: 'left', title: { display: true, text: 'Payments', color: text, font: { size: 11 } }, ticks: { ...axis.ticks, precision: 0 } },
          y1: { ...axis, beginAtZero: true, position: 'right', grid: { display: false }, title: { display: true, text: 'Cumulative revenue', color: text, font: { size: 11 } }, ticks: { ...axis.ticks, callback: compact } } } }
    }, sum(S.payments) > 0 ? '' : 'No verified payments in this period.');
  },

  /* ---------- Businesses / Subscriptions ---------- */
  async businesses(root) {
    const rows = await this.rpc('admin_businesses', { p_search: null });
    this.data.businesses = rows;
    const labels = ['Trial', 'Active', 'Grace period', 'Expired', 'Suspended', 'Read only', 'No subscription'];
    root.innerHTML = `<div class="admin-toolbar"><input id="company-search" type="search" placeholder="Search business, owner or email…" aria-label="Search businesses"><select id="company-filter" aria-label="Filter by status"><option value="">All statuses</option>${labels.map(s => `<option>${s}</option>`).join('')}</select></div>
      <section class="admin-panel"><h2>${this.page === 'subscriptions' ? 'Business subscriptions' : 'Registered businesses'} (<span id="company-count">${rows.length}</span>)</h2>${this.table(['Business', 'Owner', 'Status', 'Plan', 'Expires', 'Enforcement', 'Actions'], rows.map(c => {
        const st = this.statusLabel(c.subscription);
        return `<tr data-company-row data-text="${this.esc((c.name + ' ' + (c.email || '') + ' ' + (c.owner_email || '') + ' ' + (c.owner_name || '')).toLowerCase())}" data-status="${this.esc(st)}"><td><strong>${this.esc(c.name)}</strong><small style="display:block">${this.esc(c.email || '')}</small></td><td>${this.esc(c.owner_name || '—')}<small style="display:block">${this.esc(c.owner_email || '')}</small></td><td><span class="admin-tag ${this.tagClass(st)}">${this.esc(st)}</span></td><td>${this.esc(c.plan_name || '—')}</td><td>${this.date(c.subscription?.expires_at)}</td><td>${c.subscription?.enforced ? 'On' : 'Off'}</td><td><div class="admin-actions"><button class="btn btn-secondary" data-action="company-detail" data-id="${c.id}">Details</button><button class="btn btn-primary" data-action="assign" data-id="${c.id}">Assign</button></div></td></tr>`;
      }))}</section>`;
    const apply = () => {
      const q = document.getElementById('company-search').value.toLowerCase(), s = document.getElementById('company-filter').value; let n = 0;
      document.querySelectorAll('[data-company-row]').forEach(r => { const ok = r.dataset.text.includes(q) && (!s || r.dataset.status === s); r.hidden = !ok; if (ok) n++; });
      document.getElementById('company-count').textContent = n;
    };
    document.getElementById('company-search').addEventListener('input', apply);
    document.getElementById('company-filter').addEventListener('change', apply);
  },
  async companyDetail(id) {
    const d = await this.rpc('admin_business_detail', { p_business_id: id });
    const st = d.status || {}, label = this.statusLabel(st), b = d.business;
    this.modal(b.name, `<p><b>Status:</b> <span class="admin-tag ${this.tagClass(label)}">${this.esc(label)}</span> · <b>Access mode:</b> ${this.esc(st.access_mode)} · <b>Enforcement:</b> ${st.enforced ? 'On' : 'Off'}${st.reason ? ` · <i>${this.esc(st.reason)}</i>` : ''}</p>
      <p><b>Registered:</b> ${this.date(b.created_at)} · <b>Expires:</b> ${this.date(st.expires_at)}${st.days_remaining != null ? ` (${st.days_remaining} day(s) left)` : ''}</p>
      <div class="admin-actions"><button class="btn btn-primary" data-action="assign" data-id="${id}">Assign / renew subscription</button>
        <button class="btn btn-secondary" data-action="enforcement" data-id="${id}" data-enabled="${st.enforced ? 'false' : 'true'}">${st.enforced ? 'Disable' : 'Enable'} enforcement</button>
        <button class="btn btn-secondary" data-action="access" data-id="${id}" data-mode="read_only">Set read-only</button>
        <button class="btn btn-danger" data-action="access" data-id="${id}" data-mode="blocked">Suspend</button>
        <button class="btn btn-secondary" data-action="access" data-id="${id}" data-mode="normal">Restore access</button></div>
      <h3>Members</h3>${this.table(['Name', 'Email', 'Role', 'Membership'], d.members.map(m => `<tr><td>${this.esc(m.name || '—')}</td><td>${this.esc(m.email || '')}</td><td>${this.esc(m.role === 'cashier' ? 'cashier (employee)' : m.role)}</td><td>${m.is_active ? 'Active' : 'Inactive'}</td></tr>`))}
      <h3>Subscriptions</h3>${this.table(['Plan', 'Period', 'Type', 'State', ''], d.subscriptions.map(s => `<tr><td>${this.esc(s.plan_name || 'Custom')}</td><td>${this.date(s.starts_at)} → ${this.date(s.expires_at)}</td><td>${s.is_trial ? 'Trial' : s.complimentary ? 'Complimentary' : 'Paid'}</td><td>${s.is_active ? 'Active' : 'Deactivated'}</td><td><div class="admin-actions"><button class="btn btn-secondary" data-action="extend" data-id="${s.id}" data-expires="${this.esc(s.expires_at)}">Extend</button><button class="btn btn-secondary" data-action="sub-active" data-id="${s.id}" data-active="${s.is_active ? 'false' : 'true'}">${s.is_active ? 'Deactivate' : 'Activate'}</button></div></td></tr>`))}
      <h3>Payments</h3>${this.table(['Date', 'Amount', 'Method', 'Status', 'Reference'], d.payments.map(p => `<tr><td>${this.date(p.paid_at || p.created_at)}</td><td>${this.money(p.amount, p.currency)}</td><td>${this.esc(p.method)}</td><td>${this.esc(p.status)}</td><td>${this.esc(p.reference || '—')}</td></tr>`))}
      <h3>Access &amp; enforcement history</h3>${this.table(['Date', 'Mode', 'Enforcement', 'Reason'], d.access_history.map(h => `<tr><td>${this.date(h.created_at)}</td><td>${this.esc(h.mode)}</td><td>${h.enforcement_enabled ? 'On' : 'Off'}</td><td>${this.esc(h.reason || '')}</td></tr>`))}`);
  },

  /* ---------- Plans ---------- */
  durationLabel(p) {
    const unit = ({ month: 'Monthly', quarter: 'Quarterly', half_year: 'Half-yearly', year: 'Yearly' })[p.duration_unit];
    const days = Number(p.duration_days) || 0;
    return `${days} day${days === 1 ? '' : 's'}${unit ? ` · ${unit}` : ''}`;
  },
  priceParts(v, c = 'INR') {   // splits "₹1,499" into symbol + amount so the amount can be set large
    try {
      const n = Number(v) || 0, digits = Number.isInteger(n) ? 0 : 2;   // whole prices read "₹499", fractional ones "₹4,999.50"
      const parts = new Intl.NumberFormat('en-IN', { style: 'currency', currency: c || 'INR', minimumFractionDigits: digits, maximumFractionDigits: digits }).formatToParts(n);
      return { symbol: parts.filter(x => x.type === 'currency').map(x => x.value).join(''), amount: parts.filter(x => x.type !== 'currency').map(x => x.value).join('').trim() };
    } catch (e) { return { symbol: '', amount: this.money(v, c) }; }
  },
  planCard(p) {
    const price = this.priceParts(p.price, p.currency), features = Array.isArray(p.features) ? p.features.filter(Boolean) : [], on = !!p.enabled;
    return `<article class="plan-card ${on ? '' : 'is-inactive'}">
      <header class="plan-card-head"><h3>${this.esc(p.name)}</h3><span class="plan-status ${on ? 'on' : 'off'}">${on ? 'Active' : 'Inactive'}</span></header>
      <p class="plan-desc">${this.esc(p.description) || '<span class="plan-muted">No description added.</span>'}</p>
      <div class="plan-price" aria-label="Price ${this.esc(this.money(p.price, p.currency))} for ${this.esc(this.durationLabel(p))}"><span class="plan-price-symbol">${this.esc(price.symbol)}</span><span class="plan-price-amount">${this.esc(price.amount)}</span></div>
      <div class="plan-duration"><i data-lucide="calendar-days"></i><span>${this.esc(this.durationLabel(p))}</span></div>
      <ul class="plan-features" aria-label="Features included in ${this.esc(p.name)}">${features.length ? features.map(f => `<li><i data-lucide="check"></i><span>${this.esc(f)}</span></li>`).join('') : '<li class="plan-muted">No features listed.</li>'}</ul>
      <footer class="plan-card-foot"><span class="plan-trial ${p.trial_eligible ? 'yes' : 'no'}"><i data-lucide="${p.trial_eligible ? 'gift' : 'x'}"></i>${p.trial_eligible ? 'Free trial eligible' : 'No free trial'}</span><button class="btn btn-secondary" type="button" data-action="edit-plan" data-id="${p.id}"><i data-lucide="pencil"></i>Edit</button></footer>
    </article>`;
  },
  async plans(root) {
    const { data, error } = await this.client.from('subscription_plans').select('*').order('price');   // read-only, RLS limited to Super Admin / enabled plans
    if (error) throw error;
    this.data.plans = data || [];
    const total = this.data.plans.length, active = this.data.plans.filter(p => p.enabled).length;
    root.innerHTML = `<div class="plans-head"><div class="plans-summary"><strong>${total} plan${total === 1 ? '' : 's'}</strong><span>${active} active · ${total - active} inactive</span></div><button class="btn btn-primary" type="button" data-action="new-plan"><i data-lucide="plus"></i>Create plan</button></div>
      ${total ? `<div class="plans-grid">${this.data.plans.map(p => this.planCard(p)).join('')}</div>` : '<section class="admin-panel admin-empty plans-empty">No subscription plans yet. Use Create plan to add the first one.</section>'}`;
  },
  planForm(p) {
    this.modal(p ? 'Edit plan' : 'Create plan', `<form id="plan-form" class="admin-form"><label>Plan name<input name="name" required maxlength="80" value="${this.esc(p?.name || '')}"></label>
      <label>Duration unit<select name="duration_unit">${['month', 'quarter', 'half_year', 'year', 'custom'].map(v => `<option ${p?.duration_unit === v ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
      <label>Duration (days)<input name="duration_days" type="number" min="1" max="3650" required value="${p?.duration_days || 30}"></label>
      <label>Price (INR)<input name="price" type="number" min="0" step="0.01" required value="${p?.price ?? 0}"></label>
      <label class="full">Description<textarea name="description">${this.esc(p?.description || '')}</textarea></label>
      <label class="full">Features (one per line)<textarea name="features">${this.esc((p?.features || []).join('\n'))}</textarea></label>
      <label><input name="trial_eligible" type="checkbox" ${p?.trial_eligible ? 'checked' : ''}> Eligible for a free trial</label>
      <label><input name="enabled" type="checkbox" ${p ? (p.enabled ? 'checked' : '') : 'checked'}> Active (visible to owners)</label>
      <label class="full">Reason for this change (audited)<input name="reason" required minlength="3"></label>
      <button class="btn btn-primary" type="submit">Save plan</button></form>`);
    const form = document.getElementById('plan-form');
    form.duration_unit.addEventListener('change', () => { const d = { month: 30, quarter: 90, half_year: 180, year: 365 }[form.duration_unit.value]; if (d) form.duration_days.value = d; });
    form.addEventListener('submit', async e => {
      e.preventDefault();
      try {
        await this.rpc('admin_save_plan', { p_plan_id: p?.id || null, p_name: form.name.value, p_description: form.description.value, p_duration_unit: form.duration_unit.value, p_duration_days: Number(form.duration_days.value),
          p_price: Number(form.price.value), p_currency: 'INR', p_features: form.features.value.split('\n').map(x => x.trim()).filter(Boolean), p_trial_eligible: form.trial_eligible.checked, p_enabled: form.enabled.checked, p_reason: form.reason.value });
        this.toast('Plan saved.'); this.closeModal(); this.renderPage();
      } catch (err) { this.toast(this.friendly(err), 'error'); }
    });
  },

  /* ---------- Assign / extend / activate / access / enforcement ---------- */
  async assignForm(businessId) {
    if (!this.data.plans) { const { data } = await this.client.from('subscription_plans').select('*').order('price'); this.data.plans = data || []; }
    const biz = (this.data.businesses || []).find(b => b.id === businessId);
    const plans = this.data.plans.filter(p => p.enabled);
    this.modal(`Assign subscription${biz ? ' — ' + biz.name : ''}`, `<form id="assign-form" class="admin-form">
      <label class="full">Plan<select name="plan_id" required><option value="">Select plan</option>${plans.map(p => `<option value="${p.id}" data-days="${p.duration_days}" data-price="${p.price}" data-trial="${p.trial_eligible}">${this.esc(p.name)} · ${p.duration_days} days · ${this.money(p.price)}${p.trial_eligible ? ' · trial eligible' : ''}</option>`).join('')}</select></label>
      <label>Type<select name="kind"><option value="paid">Paid (offline payment received)</option><option value="trial">Free trial</option><option value="complimentary">Complimentary</option></select></label>
      <label>Amount received (INR)<input name="amount" type="number" min="0" step="0.01" value="0"></label>
      <label>Payment method<select name="method"><option value="cash">Cash</option><option value="bank_transfer">Bank transfer</option><option value="upi">UPI</option><option value="cheque">Cheque</option><option value="other">Other</option></select></label>
      <label>Reference / receipt<input name="reference" maxlength="120"></label>
      <label>Start date<input name="starts_at" type="date" required value="${new Date().toISOString().slice(0, 10)}"></label>
      <label>Expiry date<input name="expires_at" type="date" required></label>
      <label class="full">Reason (audited)<input name="reason" required minlength="3"></label>
      <p class="full text-muted">Assigning a subscription does not switch enforcement on. Use “Enable enforcement” on the business separately.</p>
      <button class="btn btn-primary" type="submit">Save subscription</button></form>`);
    const f = document.getElementById('assign-form');
    const setExpiry = () => { const o = f.plan_id.selectedOptions[0]; if (!o || !o.dataset.days || !f.starts_at.value) return; const d = new Date(f.starts_at.value + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + Number(o.dataset.days)); f.expires_at.value = d.toISOString().slice(0, 10); if (f.kind.value === 'paid' && Number(f.amount.value) === 0) f.amount.value = o.dataset.price; };
    f.plan_id.addEventListener('change', setExpiry); f.starts_at.addEventListener('change', setExpiry);
    f.addEventListener('submit', async e => {
      e.preventDefault();
      try {
        await this.rpc('admin_assign_subscription', { p_business_id: businessId, p_plan_id: f.plan_id.value || null, p_starts_at: new Date(f.starts_at.value + 'T00:00:00').toISOString(), p_expires_at: new Date(f.expires_at.value + 'T23:59:59').toISOString(),
          p_kind: f.kind.value, p_amount: f.kind.value === 'paid' ? Number(f.amount.value) : 0, p_method: f.kind.value === 'paid' ? f.method.value : null, p_reference: f.reference.value || null, p_reason: f.reason.value });
        this.toast('Subscription saved.'); this.closeModal(); this.renderPage();
      } catch (err) { this.toast(this.friendly(err), 'error'); }
    });
  },
  reasonForm(title, intro, danger, onSubmit, extra = '') {
    this.modal(title, `<form id="reason-form" class="admin-form"><p class="full">${intro}</p>${extra}<label class="full">Reason (required, audited)<textarea name="reason" minlength="3" required></textarea></label><button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" type="submit">Confirm</button></form>`);
    const f = document.getElementById('reason-form');
    f.addEventListener('submit', async e => { e.preventDefault(); try { await onSubmit(f); this.toast('Saved.'); this.closeModal(); this.renderPage(); } catch (err) { this.toast(this.friendly(err), 'error'); } });
  },
  async handleClick(e) {
    const b = e.target.closest('[data-action]'); if (!b) return;
    const a = b.dataset.action, id = b.dataset.id;
    try {
      if (a === 'report-range') return this.setReportRange(b.dataset.range);
      if (a === 'report-retry') return this.renderPage();
      if (a === 'new-plan') return this.planForm(null);
      if (a === 'edit-plan') return this.planForm(this.data.plans.find(x => x.id === id));
      if (a === 'assign') return await this.assignForm(id);
      if (a === 'company-detail') return await this.companyDetail(id);
      if (a === 'access') { const mode = b.dataset.mode; return this.reasonForm('Change access', `Set this business to <b>${this.esc(mode.replace('_', '-'))}</b>.`, mode === 'blocked', f => this.rpc('admin_set_access', { p_business_id: id, p_mode: mode, p_reason: f.reason.value })); }
      if (a === 'enforcement') { const on = b.dataset.enabled === 'true'; return this.reasonForm(on ? 'Enable subscription enforcement' : 'Disable subscription enforcement', on ? 'Expired or missing subscriptions will restrict this business (expired → read-only, none → blocked).' : 'Subscription status will no longer restrict this business.', on, f => this.rpc('admin_set_enforcement', { p_business_id: id, p_enabled: on, p_reason: f.reason.value })); }
      if (a === 'extend') return this.reasonForm('Extend subscription', 'Choose the new expiry date.', false, f => this.rpc('admin_extend_subscription', { p_subscription_id: id, p_new_expires_at: new Date(f.new_expiry.value + 'T23:59:59').toISOString(), p_reason: f.reason.value }), `<label class="full">New expiry date<input name="new_expiry" type="date" required value="${new Date(b.dataset.expires).toISOString().slice(0, 10)}"></label>`);
      if (a === 'sub-active') { const on = b.dataset.active === 'true'; return this.reasonForm(on ? 'Activate subscription' : 'Deactivate subscription', on ? 'The subscription will count again.' : 'The subscription will be ignored when calculating status.', !on, f => this.rpc('admin_set_subscription_active', { p_subscription_id: id, p_active: on, p_reason: f.reason.value })); }
      if (a === 'grant-admin') return this.reasonForm('Grant Super Admin', 'This user will have full Super Admin access.', true, f => this.rpc('admin_grant_super_admin', { p_user_id: id, p_reason: f.reason.value }));
      if (a === 'toggle-admin') { const on = b.dataset.active === 'true'; return this.reasonForm(on ? 'Reactivate Super Admin' : 'Deactivate Super Admin', 'At least one active Super Admin must remain.', !on, f => this.rpc('admin_set_super_admin_active', { p_user_id: id, p_active: on, p_reason: f.reason.value })); }
      if (a === 'new-admin') return this.adminForm();
    } catch (err) { this.toast(this.friendly(err), 'error'); }
  },

  /* ---------- Payments / Users / Admins / Activity / Settings ---------- */
/* ---------- Notifications ---------- */

async notifications(root) {
  root.innerHTML = `
    <section class="admin-panel">
      <h2>Send a notification</h2>
      <p>Select the businesses that should receive your in-app announcement.</p>

      <div class="admin-form">
        <label class="full">
          Search businesses
          <input id="notification-search" type="search"
            placeholder="Search business name or email...">
        </label>

        <div class="full">
          <label>
            <input id="notification-select-all" type="checkbox">
            Select all businesses
          </label>
          <p id="notification-selection-count">Loading businesses...</p>
          <div id="notification-business-list" class="admin-panel">
            Loading businesses...
          </div>
        </div>

        <label class="full">
          Notification title
          <input id="notification-title" maxlength="150"
            placeholder="Enter notification title" required>
        </label>

        <label class="full">
          Message
          <textarea id="notification-message" maxlength="5000"
            rows="5" placeholder="Write your announcement..." required></textarea>
        </label>

        <label class="full">
          Notification type
          <select id="notification-type">
            <option value="general">General</option>
            <option value="success">Success</option>
            <option value="warning">Warning</option>
            <option value="important">Important</option>
          </select>
        </label>

        <p id="notification-send-status" class="full" aria-live="polite"></p>

        <button id="notification-send-button"
          class="btn btn-primary full" type="button" disabled>
          <i data-lucide="send"></i> Send notification
        </button>
      </div>
    </section>

    <section class="admin-panel" id="notification-history" aria-labelledby="nh-heading">
      <h2 id="nh-heading">Notification History</h2>
      <p class="nh-intro">Every notification stored for a business, newest first. Each entry is one send; a send to several businesses appears once, with all of its recipients.</p>

      <div class="admin-toolbar nh-toolbar">
        <input id="nh-search" type="search" placeholder="Search title or business name…" aria-label="Search notification history">
        <select id="nh-type" aria-label="Filter by type">
          <option value="">All types</option>
          <option value="general">General</option>
          <option value="success">Success</option>
          <option value="warning">Warning</option>
          <option value="important">Important</option>
        </select>
        <label class="nh-date">From <input id="nh-from" type="date"></label>
        <label class="nh-date">To <input id="nh-to" type="date"></label>
        <button id="nh-clear" class="btn btn-secondary" type="button">Clear</button>
        <button id="nh-refresh" class="btn btn-secondary" type="button"><i data-lucide="refresh-cw"></i> Refresh</button>
      </div>

      <p id="nh-count" class="nh-count" aria-live="polite"></p>
      <div id="nh-results"><div class="admin-empty">Loading history…</div></div>
      <div class="nh-more"><button id="nh-more" class="btn btn-secondary" type="button" hidden>Load more</button></div>
    </section>
  `;

  this.notificationHistory();

  const list = document.getElementById('notification-business-list');
  const search = document.getElementById('notification-search');
  const selectAll = document.getElementById('notification-select-all');
  const selectionCount = document.getElementById('notification-selection-count');
  const sendButton = document.getElementById('notification-send-button');
  const status = document.getElementById('notification-send-status');

  let businesses = [];
  const selected = new Set();

  const updateSelection = () => {
    const visible = [...list.querySelectorAll('[data-business-id]')];
    const visibleIds = visible.map(el => el.dataset.businessId);

    visible.forEach(el => {
      el.checked = selected.has(el.dataset.businessId);
    });

    const selectedCount = selected.size;
    selectionCount.textContent =
      `${selectedCount} business${selectedCount === 1 ? '' : 'es'} selected`;

    const visibleSelected = visibleIds.filter(id => selected.has(id)).length;

    selectAll.checked =
      visible.length > 0 && visibleSelected === visible.length;

    selectAll.indeterminate =
      visibleSelected > 0 && visibleSelected < visible.length;

    sendButton.disabled = selectedCount === 0;
  };

  const renderBusinesses = () => {
    const query = search.value.trim().toLowerCase();

    const filtered = businesses.filter(b =>
      `${b.name || ''} ${b.email || ''} ${b.owner_name || ''} ${b.owner_email || ''}`
        .toLowerCase().includes(query)
    );

    if (!filtered.length) {
      list.innerHTML = '<p class="admin-empty">No businesses found.</p>';
      updateSelection();
      return;
    }

list.innerHTML = filtered.map(b => `
    <label class="notification-option"
        style="
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 16px;
    padding: 14px 16px;
    border-bottom: 1px solid var(--border-color, #ddd);
    cursor: pointer;
    width: 100%;
    box-sizing: border-box;
"
        ">

        <span style="flex: 1; text-align: left;">
            <strong>${this.esc(b.name || 'Unnamed business')}</strong>
            <small style="display:block; margin-top:3px; color:#777;">
                ${this.esc(b.owner_name || b.owner_email || b.email || '')}
            </small>
        </span>

<input
    type="checkbox"
    data-business-id="${this.esc(b.id)}"
    ${selected.has(String(b.id)) ? 'checked' : ''}
    style="flex: 0 0 18px; width:18px; height:18px; margin:0 4px 0 auto; cursor:pointer;"
>
    </label>
`).join('');

    updateSelection();
  };

  try {
    businesses = await this.rpc('admin_businesses', { p_search: null });

    if (!Array.isArray(businesses)) {
      throw new Error('Unexpected business list response.');
    }

    if (!businesses.length) {
      list.innerHTML = '<p class="admin-empty">No businesses available.</p>';
      selectionCount.textContent = '0 businesses selected';
      return;
    }

    renderBusinesses();

  } catch (error) {
    list.innerHTML = `
      <p class="admin-empty">
        ${this.esc(this.friendly(error))}
      </p>
    `;
    selectionCount.textContent = 'Could not load businesses.';
    return;
  }

  search.addEventListener('input', renderBusinesses);

  list.addEventListener('change', event => {
    const checkbox = event.target.closest('[data-business-id]');
    if (!checkbox) return;

    if (checkbox.checked) {
      selected.add(checkbox.dataset.businessId);
    } else {
      selected.delete(checkbox.dataset.businessId);
    }

    updateSelection();
  });

  selectAll.addEventListener('change', () => {
    const visible = [...list.querySelectorAll('[data-business-id]')];

    visible.forEach(checkbox => {
      if (selectAll.checked) {
        selected.add(checkbox.dataset.businessId);
      } else {
        selected.delete(checkbox.dataset.businessId);
      }
    });

    updateSelection();
  });

  sendButton.addEventListener('click', async () => {
    const title = document.getElementById('notification-title').value.trim();
    const message = document.getElementById('notification-message').value.trim();
    const type = document.getElementById('notification-type').value;
    const businessIds = [...selected];

    if (!businessIds.length) {
      this.toast('Select at least one business.', 'error');
      return;
    }

    if (!title || title.length > 150) {
      this.toast('Enter a title between 1 and 150 characters.', 'error');
      return;
    }

    if (!message || message.length > 5000) {
      this.toast('Enter a message between 1 and 5000 characters.', 'error');
      return;
    }

    sendButton.disabled = true;
    sendButton.textContent = 'Sending...';
    status.textContent = 'Sending your notification...';

    try {
      const sentCount = await this.rpc('admin_send_notification', {
        p_business_ids: businessIds,
        p_title: title,
        p_message: message,
        p_type: type
      });

      if (Number(sentCount) !== businessIds.length) {
        throw new Error(
          `Expected ${businessIds.length} notifications, but the server reported ${sentCount}.`
        );
      }

      this.toast(`Notification sent to ${sentCount} business(es).`);
      status.textContent = `Successfully sent to ${sentCount} business(es).`;

      selected.clear();
      document.getElementById('notification-select-all').checked = false;
      document.getElementById('notification-title').value = '';
      document.getElementById('notification-message').value = '';

      renderBusinesses();
      if (this.nhReload) this.nhReload();

    } catch (error) {
      status.textContent = this.friendly(error);
      this.toast(this.friendly(error), 'error');
    } finally {
      sendButton.innerHTML = '<i data-lucide="send"></i> Send notification';
      updateSelection();

      if (window.lucide?.createIcons) {
        window.lucide.createIcons();
      }
    }
  });
},


/* ---------- Notification history ----------
   Read-only. Data comes from admin_notification_history() / admin_notification_recipients(), which re-check
   is_super_admin() on the server and read the real public.notifications rows (not frontend attempts). */
nh: { items: [], total: 0, size: 20, loading: false, filtered: false, seq: 0, timer: null, rows: {} },

nhTypeTag(type) {
  const cls = type === 'important' ? 'danger' : type === 'warning' ? 'warn' : '';
  const label = String(type || 'general');
  return `<span class="admin-tag ${cls}">${this.esc(label.charAt(0).toUpperCase() + label.slice(1))}</span>`;
},
nhDateTime(v) {
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
},
nhRecipients(item) {
  const names = item.recipient_preview || [];
  const extra = Number(item.recipient_count || 0) - names.length;
  return `<strong>${this.esc(names.join(', ') || '—')}</strong>${extra > 0 ? `<small class="nh-more-names"> +${extra} more</small>` : ''}`;
},
nhFriendly(e) {
  const m = String(e?.message || e || '');
  if (/admin_notification_history|schema cache|could not find the function/i.test(m)) return 'Notification History needs the database migration 20261118_02_notification_inbox_history.sql (see docs/NOTIFICATIONS.md).';
  return this.friendly(e);
},

notificationHistory() {
  const $ = id => document.getElementById(id);
  const nh = this.nh;
  nh.items = []; nh.total = 0; nh.loading = false; nh.rows = {}; nh.seq++;
  clearTimeout(nh.timer);

  const filters = () => {
    const from = $('nh-from').value, to = $('nh-to').value;
    return {
      p_search: $('nh-search').value.trim() || null,
      p_type: $('nh-type').value || null,
      p_from: from ? new Date(`${from}T00:00:00`).toISOString() : null,
      p_to: to ? new Date(`${to}T23:59:59.999`).toISOString() : null
    };
  };

  const draw = (error) => {
    const box = $('nh-results'), count = $('nh-count'), more = $('nh-more');
    if (!box) return;
    if (error) {
      box.innerHTML = `<div class="admin-empty">${this.esc(error)}</div>`;
      count.textContent = ''; more.hidden = true; return;
    }
    count.textContent = nh.total
      ? `Showing ${nh.items.length} of ${nh.total} notification${nh.total === 1 ? '' : 's'}`
      : '';
    more.hidden = nh.items.length >= nh.total;
    box.innerHTML = nh.items.length
      ? `<div class="admin-table-wrap"><table class="admin-table nh-table"><thead><tr><th>Sent</th><th>Title</th><th>Type</th><th>Recipients</th><th>Read</th><th></th></tr></thead><tbody>${nh.items.map(i => `
          <tr>
            <td data-label="Sent">${this.esc(this.nhDateTime(i.sent_at))}</td>
            <td data-label="Title"><strong>${this.esc(i.title)}</strong><small class="nh-snippet">${this.esc(String(i.message || '').slice(0, 90))}${String(i.message || '').length > 90 ? '…' : ''}</small></td>
            <td data-label="Type">${this.nhTypeTag(i.type)}</td>
            <td data-label="Recipients"><span class="nh-recip-count">${this.num(i.recipient_count)} business${Number(i.recipient_count) === 1 ? '' : 'es'}</span>${this.nhRecipients(i)}</td>
            <td data-label="Read"><span class="admin-tag ${Number(i.read_count) === 0 ? 'warn' : ''}">${this.num(i.read_count)} / ${this.num(i.recipient_count)}</span></td>
            <td><button class="btn btn-secondary" type="button" data-nh-view="${this.esc(i.key)}">View details</button></td>
          </tr>`).join('')}</tbody></table></div>`
      : `<div class="admin-empty">${nh.filtered ? 'No notifications match these filters.' : 'No notifications have been sent yet.'}</div>`;
    if (window.lucide?.createIcons) window.lucide.createIcons();
  };

  const load = async (reset = true) => {
    if (nh.loading && !reset) return;
    const my = ++nh.seq;                       // a newer request makes this one stale
    nh.loading = true;
    const f = filters();
    if (f.p_from && f.p_to && f.p_from > f.p_to) { nh.loading = false; draw('“From” date must be on or before the “To” date.'); return; }
    const offset = reset ? 0 : nh.items.length;
    const more = $('nh-more'); if (more) more.disabled = true;
    try {
      const res = await this.rpc('admin_notification_history', { ...f, p_limit: nh.size, p_offset: offset });
      if (my !== nh.seq) return;
      const incoming = Array.isArray(res?.items) ? res.items : [];
      if (reset) nh.items = incoming;
      else { const seen = new Set(nh.items.map(i => i.key)); nh.items = nh.items.concat(incoming.filter(i => !seen.has(i.key))); }
      nh.total = Number(res?.total || 0);
      nh.filtered = Boolean(f.p_search || f.p_type || f.p_from || f.p_to);
      nh.items.forEach(i => { nh.rows[i.key] = i; });
      draw();
    } catch (e) {
      if (my === nh.seq) draw(this.nhFriendly(e));
    } finally {
      if (my === nh.seq) nh.loading = false;
      const m = $('nh-more'); if (m) m.disabled = false;
    }
  };
  this.nhReload = () => load(true);

  const debounced = () => { clearTimeout(nh.timer); nh.timer = setTimeout(() => load(true), 300); };
  $('nh-search').addEventListener('input', debounced);
  $('nh-type').addEventListener('change', () => load(true));
  $('nh-from').addEventListener('change', () => load(true));
  $('nh-to').addEventListener('change', () => load(true));
  $('nh-refresh').addEventListener('click', () => load(true));
  $('nh-more').addEventListener('click', () => load(false));
  $('nh-clear').addEventListener('click', () => {
    $('nh-search').value = ''; $('nh-type').value = ''; $('nh-from').value = ''; $('nh-to').value = '';
    load(true);
  });
  $('notification-history').addEventListener('click', e => {
    const b = e.target.closest('[data-nh-view]');
    if (b) this.notificationDetails(b.dataset.nhView);
  });

  load(true);
},

async notificationDetails(key) {
  const i = this.nh.rows[key];
  if (!i) return;
  this.modal(i.title, `
    <div class="nh-detail">
      <p class="nh-detail-meta">${this.nhTypeTag(i.type)} <span>${this.esc(this.nhDateTime(i.sent_at))}</span> <span>· Sent by ${this.esc(i.sent_by_email || 'Super Admin')}</span></p>
      <div class="nh-detail-message">${this.esc(i.message)}</div>
      <h3 class="nh-detail-h">Recipients <span class="admin-tag">${this.num(i.read_count)} of ${this.num(i.recipient_count)} read</span></h3>
      <div id="nh-recipients" data-key="${this.esc(key)}"><div class="admin-empty">Loading recipients…</div></div>
    </div>`);
  try {
    const rows = await this.rpc('admin_notification_recipients', { p_key: key });
    const box = document.getElementById('nh-recipients');
    if (!box || box.dataset.key !== key) return;       // the modal was closed or replaced meanwhile
    box.innerHTML = rows.length
      ? `<div class="admin-table-wrap"><table class="admin-table nh-recipients-table"><thead><tr><th>Business</th><th>Status</th><th>Read at</th></tr></thead><tbody>${rows.map(r => `<tr><td><strong>${this.esc(r.business_name)}</strong></td><td><span class="admin-tag ${r.is_read ? '' : 'warn'}">${r.is_read ? 'Read' : 'Unread'}</span></td><td>${r.read_at ? this.esc(this.nhDateTime(r.read_at)) : '—'}</td></tr>`).join('')}</tbody></table></div>`
      : '<div class="admin-empty">No recipients found.</div>';
  } catch (e) {
    const box = document.getElementById('nh-recipients');
    if (box && box.dataset.key === key) box.innerHTML = `<div class="admin-empty">${this.esc(this.nhFriendly(e))}</div>`;
  }
},

async payments(root) {
    const rows = await this.rpc('admin_payments', { p_limit: 500 });
    root.innerHTML = `<section class="admin-panel">${this.table(['Business', 'Plan', 'Amount', 'Date', 'Method', 'Reference', 'Status'], rows.map(p => `<tr><td>${this.esc(p.business_name || '—')}</td><td>${this.esc(p.plan_name || '—')}</td><td>${this.money(p.amount, p.currency)}</td><td>${this.date(p.paid_at || p.created_at)}</td><td>${this.esc(p.method)}</td><td>${this.esc(p.reference || '—')}</td><td><span class="admin-tag ${p.status === 'verified' ? '' : 'warn'}">${this.esc(p.status)}</span></td></tr>`))}</section>`;
  },
  async users(root) {
    const rows = await this.rpc('admin_users', { p_search: null });
    root.innerHTML = `<div class="admin-toolbar"><input id="user-search" type="search" placeholder="Search name or email…"></div><section class="admin-panel">${this.table(['User', 'Memberships', 'Registered', ''], rows.map(u => `<tr data-user-row data-text="${this.esc(((u.name || '') + ' ' + (u.email || '')).toLowerCase())}"><td><strong>${this.esc(u.name || '—')}</strong><small style="display:block">${this.esc(u.email || '')}</small>${u.is_super_admin ? '<span class="admin-tag">Super Admin</span>' : ''}</td><td>${(u.memberships || []).map(m => `${this.esc(m.business_name)} — ${this.esc(m.role === 'cashier' ? 'cashier (employee)' : m.role)} (${m.is_active ? 'active' : 'inactive'})`).join('<br>') || '—'}</td><td>${this.date(u.created_at)}</td><td>${u.is_super_admin ? '' : `<button class="btn btn-secondary" data-action="grant-admin" data-id="${u.user_id}">Make Super Admin</button>`}</td></tr>`))}</section>`;
    document.getElementById('user-search').addEventListener('input', e => { const q = e.target.value.toLowerCase(); document.querySelectorAll('[data-user-row]').forEach(r => r.hidden = !r.dataset.text.includes(q)); });
  },
  async admins(root) {
    const rows = await this.rpc('admin_list_super_admins');
    root.innerHTML = `<div class="admin-toolbar"><button class="btn btn-primary" data-action="new-admin">Invite Super Admin</button></div><section class="admin-panel">${this.table(['Email', 'Added', 'Status', ''], rows.map(a => `<tr><td>${this.esc(a.email || '')}</td><td>${this.date(a.created_at)}</td><td>${a.active ? 'Active' : 'Inactive'}</td><td><button class="btn btn-secondary" data-action="toggle-admin" data-id="${a.user_id}" data-active="${a.active ? 'false' : 'true'}">${a.active ? 'Deactivate' : 'Reactivate'}</button></td></tr>`))}</section>`;
  },
  adminForm() {
    this.modal('Invite Super Admin', `<form id="new-admin-form" class="admin-form"><label class="full">Administrator email<input name="email" type="email" required></label><button class="btn btn-primary" type="submit">Send secure invitation</button><p class="full text-muted">Requires the <code>manage-super-admins</code> Edge Function to be deployed. The invitee sets their own password. To promote an existing user, use Users → Make Super Admin.</p></form>`);
    document.getElementById('new-admin-form').addEventListener('submit', async e => {
      e.preventDefault();
      try { const { data, error } = await this.client.functions.invoke('manage-super-admins', { body: { email: e.currentTarget.email.value.trim() } }); if (error) throw error; if (data?.error) throw new Error(data.error); this.toast('Invitation sent.'); this.closeModal(); this.renderPage(); }
      catch (err) { this.toast(this.friendly(err), 'error'); }
    });
  },
  async activity(root) {
    const rows = await this.rpc('admin_activity', { p_limit: 500 });
    root.innerHTML = `<section class="admin-panel">${this.table(['Date', 'Action', 'Business', 'Admin', 'Reason'], rows.map(a => `<tr><td>${this.date(a.created_at)}</td><td>${this.esc(a.action.replaceAll('_', ' '))}</td><td>${this.esc(a.business_name || '—')}</td><td>${this.esc(a.admin_email || 'System')}</td><td>${this.esc(a.reason || '')}</td></tr>`))}</section>`;
  },
  settings(root) {
    root.innerHTML = `<section class="admin-panel"><h2>Security</h2><p>Super Admin rights are granted only by a row in <code>public.super_admins</code>. The first admin is added manually in the Supabase SQL Editor (see docs/SUBSCRIPTION_SYSTEM.md). No password or email is stored in the app.</p><p>Every administrative RPC re-checks the caller server-side and writes to the append-only audit history.</p></section>
      <section class="admin-panel"><h2>Not included in this release</h2><p>Online payments (Razorpay), reminder e-mails and in-app notifications are optional future features. The Edge Functions in <code>supabase/functions</code> need their own database objects and secrets and have not been verified.</p></section>`;
  },
  modal(title, html) { document.getElementById('admin-modal-title').textContent = title; document.getElementById('admin-modal-body').innerHTML = html; document.getElementById('admin-modal').hidden = false; },
  closeModal() { document.getElementById('admin-modal').hidden = true; }
};
document.addEventListener('DOMContentLoaded', () => SuperAdmin.init());
