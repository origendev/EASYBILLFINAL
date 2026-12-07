/* EasyBILL Super Admin — Reports & Analytics calculations.
   Pure logic only: no DOM, no network, no Supabase calls. super-admin.js fetches the data through the existing
   admin_dashboard / admin_businesses / admin_payments RPCs and hands it to this module, which makes the numbers testable.

   Revenue rule (identical to the server's admin_dashboard): a payment counts only when status = 'verified' and its
   method is not 'complimentary'. Pending, failed, refunded and complimentary rows never count, zero amounts never count,
   and each payment (by id, and by reference when present) is counted once.
   All date filtering and bucketing uses the viewer's local calendar days. */
const SuperAdminReports = {
  MAX_PAYMENTS: 2000,     // admin_payments caps its output at 2000 rows
  MAX_BUSINESSES: 1000,   // admin_businesses caps its output at 1000 rows
  DAILY_BUCKET_LIMIT: 62, // ranges up to this many days are charted per day, longer ranges per month
  PRESETS: [['today', 'Today'], ['last7', 'Last 7 days'], ['last30', 'Last 30 days'], ['month', 'This month'], ['year', 'This year'], ['custom', 'Custom']],

  /* ---------- dates ---------- */
  startOfDay(d) { return new Date(d.getFullYear(), d.getMonth(), d.getDate()); },
  addDays(d, n) { return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n); },
  pad(n) { return String(n).padStart(2, '0'); },
  dayKey(d) { return `${d.getFullYear()}-${this.pad(d.getMonth() + 1)}-${this.pad(d.getDate())}`; },
  monthKey(d) { return `${d.getFullYear()}-${this.pad(d.getMonth() + 1)}`; },
  parseDateInput(value) {   // 'YYYY-MM-DD' -> local midnight, or null when malformed / not a real calendar date
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ''));
    if (!m) return null;
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return d.getFullYear() === Number(m[1]) && d.getMonth() === Number(m[2]) - 1 && d.getDate() === Number(m[3]) ? d : null;
  },
  fmtDay(d) { return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }); },

  /* Resolves a filter into [start, end) with end exclusive, plus the equally long period immediately before it. */
  resolveRange(key, now = new Date(), custom = {}) {
    const today = this.startOfDay(now), tomorrow = this.addDays(today, 1);
    let start, end = tomorrow, label;
    switch (key) {
      case 'today': start = today; label = 'Today'; break;
      case 'last7': start = this.addDays(today, -6); label = 'Last 7 days'; break;
      case 'last30': start = this.addDays(today, -29); label = 'Last 30 days'; break;
      case 'month': start = new Date(today.getFullYear(), today.getMonth(), 1); label = 'This month'; break;
      case 'year': start = new Date(today.getFullYear(), 0, 1); label = 'This year'; break;
      case 'custom': {
        const from = this.parseDateInput(custom.from), to = this.parseDateInput(custom.to);
        if (!from || !to) return { ok: false, error: 'Choose both a start and an end date.' };
        if (from > to) return { ok: false, error: 'The start date must be on or before the end date.' };
        if (from > today) return { ok: false, error: 'The start date cannot be in the future.' };
        start = from; end = this.addDays(to > today ? today : to, 1);   // future end dates are clamped to today
        label = `${this.fmtDay(start)} – ${this.fmtDay(this.addDays(end, -1))}`;
        break;
      }
      default: return { ok: false, error: 'Unknown reporting period.' };
    }
    const days = Math.round((end - start) / 86400000);
    return {
      ok: true, key, label, start, end, days,
      prevStart: this.addDays(start, -days), prevEnd: start,
      granularity: days <= this.DAILY_BUCKET_LIMIT ? 'day' : 'month'
    };
  },
  inWindow(date, start, end) { return !!date && date >= start && date < end; },
  toDate(v) { if (!v) return null; const d = new Date(v); return Number.isNaN(d.getTime()) ? null : d; },

  /* ---------- payments ---------- */
  isRevenuePayment(p) {
    return !!p && p.status === 'verified' && p.method !== 'complimentary' && Number.isFinite(Number(p.amount)) && Number(p.amount) > 0;
  },
  paymentDate(p) { return this.toDate(p?.paid_at) || this.toDate(p?.created_at); },
  /* Removes repeats of the same payment (same id, or the same non-empty gateway/receipt reference). */
  dedupePayments(rows) {
    const ids = new Set(), refs = new Set(), out = [];
    let duplicates = 0;
    for (const p of Array.isArray(rows) ? rows : []) {
      if (!p) continue;
      const ref = p.reference ? String(p.reference).trim().toLowerCase() : '';
      if ((p.id != null && ids.has(p.id)) || (ref && refs.has(ref))) { duplicates++; continue; }
      if (p.id != null) ids.add(p.id);
      if (ref) refs.add(ref);
      out.push(p);
    }
    return { rows: out, duplicates };
  },

  /* ---------- businesses ---------- */
  /* Keeps only what the reports need; owner names, e-mails and phone numbers are dropped immediately. */
  minimiseBusiness(b) {
    return { created_at: b?.created_at || null, status: this.classifyBusiness(b), plan: b?.plan_name || null, hasSubscription: !!b?.subscription?.subscription_id };
  },
  /* Mutually exclusive subscription state, matching the server's admin_dashboard counting
     (suspended wins; a trial in its grace period still counts as a trial). */
  classifyBusiness(b) {
    const s = b?.subscription || {};
    if (s.admin_access_mode === 'blocked' || s.status === 'suspended') return 'suspended';
    if (s.status === 'active' || s.status === 'grace') return s.is_trial ? 'trial' : s.status;
    if (s.status === 'expired') return 'expired';
    if (!s.status || s.status === 'unsubscribed') return 'unsubscribed';
    return 'unknown';
  },
  STATUS_LABELS: { active: 'Active', trial: 'Trial', grace: 'Grace period', expired: 'Expired', unsubscribed: 'No subscription', suspended: 'Suspended', unknown: 'Other' },

  /* ---------- buckets ---------- */
  buildBuckets(range) {
    const list = [];
    if (range.granularity === 'day') {
      for (let d = range.start; d < range.end; d = this.addDays(d, 1)) list.push({ key: this.dayKey(d), label: d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) });
    } else {
      for (let d = new Date(range.start.getFullYear(), range.start.getMonth(), 1); d < range.end; d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) {
        list.push({ key: this.monthKey(d), label: d.toLocaleDateString('en-IN', { month: 'short', year: '2-digit' }) });
      }
    }
    return list;
  },
  bucketKey(date, range) { return range.granularity === 'day' ? this.dayKey(date) : this.monthKey(date); },
  round2(n) { return Math.round((Number(n) + Number.EPSILON) * 100) / 100; },
  change(current, previous) {   // percentage change vs the previous period; null when there is no baseline
    if (!previous) return current ? null : 0;
    return this.round2(((current - previous) / previous) * 100);
  },

  /* ---------- main summary ---------- */
  summarise({ dashboard, businesses, payments, range, now = new Date() }) {
    const d = dashboard || {}, notices = [];
    const biz = (Array.isArray(businesses) ? businesses : []).map(b => (b && 'status' in b && 'hasSubscription' in b ? b : this.minimiseBusiness(b)));
    const { rows: unique, duplicates } = this.dedupePayments(payments);
    const rawCount = Array.isArray(payments) ? payments.length : 0;

    /* point-in-time subscription state */
    const counts = { active: 0, trial: 0, grace: 0, expired: 0, unsubscribed: 0, suspended: 0, unknown: 0 };
    biz.forEach(b => { counts[b.status] = (counts[b.status] || 0) + 1; });
    const snapshot = {
      businesses: Number.isFinite(Number(d.businesses)) ? Number(d.businesses) : biz.length,
      users: Number.isFinite(Number(d.users)) ? Number(d.users) : null,
      ...counts
    };
    const statusDistribution = Object.keys(this.STATUS_LABELS).map(key => ({ key, label: this.STATUS_LABELS[key], count: counts[key] || 0 }));

    const planCounts = new Map();
    biz.forEach(b => {
      if (b.status === 'unsubscribed' || !(b.plan || b.hasSubscription)) return;
      const label = b.plan || 'No plan (custom)';
      planCounts.set(label, (planCounts.get(label) || 0) + 1);
    });
    let planDistribution = [...planCounts].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
    if (planDistribution.length > 8) {
      const rest = planDistribution.slice(7).reduce((n, p) => n + p.count, 0);
      planDistribution = [...planDistribution.slice(0, 7), { label: 'Other plans', count: rest }];
    }

    /* payments */
    const buckets = this.buildBuckets(range);
    const index = new Map(buckets.map((b, i) => [b.key, i]));
    const revenueSeries = buckets.map(() => 0), paymentSeries = buckets.map(() => 0), registrationSeries = buckets.map(() => 0);
    const paymentStatus = { verified: 0, pending: 0, failed: 0, refunded: 0, complimentary: 0, other: 0 };
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1), nextMonth = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    let periodRevenue = 0, periodCount = 0, prevRevenue = 0, prevCount = 0, monthRevenue = 0, allRevenue = 0, complimentary = 0, prevComplimentary = 0, nonInr = 0, undated = 0;

    for (const p of unique) {
      const when = this.paymentDate(p);
      const isComp = p.method === 'complimentary' && p.status === 'verified';
      const inPeriod = this.inWindow(when, range.start, range.end);
      if (inPeriod) {
        if (isComp) paymentStatus.complimentary++;
        else if (Object.prototype.hasOwnProperty.call(paymentStatus, p.status)) paymentStatus[p.status]++;
        else paymentStatus.other++;
      }
      if (isComp) { if (inPeriod) complimentary++; else if (this.inWindow(when, range.prevStart, range.prevEnd)) prevComplimentary++; continue; }
      if (!this.isRevenuePayment(p)) continue;                 // pending / failed / refunded / zero never count
      if (!when) { undated++; continue; }
      if (p.currency && String(p.currency).toUpperCase() !== 'INR') { nonInr++; continue; }
      const amount = Number(p.amount);
      allRevenue += amount;
      if (this.inWindow(when, monthStart, nextMonth)) monthRevenue += amount;
      if (inPeriod) {
        periodRevenue += amount; periodCount++;
        const i = index.get(this.bucketKey(when, range));
        if (i != null) { revenueSeries[i] += amount; paymentSeries[i]++; }
      } else if (this.inWindow(when, range.prevStart, range.prevEnd)) { prevRevenue += amount; prevCount++; }
    }
    let running = 0;
    const cumulativeSeries = revenueSeries.map(v => (running += v));

    /* registrations */
    let periodRegs = 0, prevRegs = 0;
    for (const b of biz) {
      const when = this.toDate(b.created_at);
      if (this.inWindow(when, range.start, range.end)) { periodRegs++; const i = index.get(this.bucketKey(when, range)); if (i != null) registrationSeries[i]++; }
      else if (this.inWindow(when, range.prevStart, range.prevEnd)) prevRegs++;
    }

    /* completeness / consistency notices (never silently show partial numbers as complete) */
    const paymentsTruncated = rawCount >= this.MAX_PAYMENTS;
    const businessesTruncated = biz.length >= this.MAX_BUSINESSES;
    if (paymentsTruncated) notices.push(`Only the ${this.MAX_PAYMENTS} most recent payment records are loaded, so revenue for older periods may be incomplete.`);
    if (businessesTruncated) notices.push(`Only ${this.MAX_BUSINESSES} businesses are loaded, so registration and subscription charts may be incomplete.`);
    if (!businessesTruncated && Number.isFinite(Number(d.businesses)) && biz.length !== Number(d.businesses)) notices.push(`The business list (${biz.length}) does not match the platform total (${Number(d.businesses)}). Refresh to retry.`);
    if (duplicates) notices.push(`${duplicates} duplicate payment record${duplicates === 1 ? ' was' : 's were'} ignored.`);
    if (nonInr) notices.push(`${nonInr} verified payment${nonInr === 1 ? '' : 's'} in a currency other than INR ${nonInr === 1 ? 'is' : 'are'} excluded from revenue.`);
    if (undated) notices.push(`${undated} verified payment${undated === 1 ? ' has' : 's have'} no usable date and ${undated === 1 ? 'is' : 'are'} excluded from revenue.`);
    const serverTotal = Number(d.total_revenue);
    if (!paymentsTruncated && !duplicates && !nonInr && !undated && Number.isFinite(serverTotal) && Math.abs(serverTotal - allRevenue) > 0.01) {
      notices.push(`Revenue loaded for this report (${this.round2(allRevenue)}) differs from the server's all-time total (${this.round2(serverTotal)}).`);
    }

    return {
      range, notices, snapshot, statusDistribution, planDistribution, paymentStatus,
      revenue: {
        total: Number.isFinite(serverTotal) ? serverTotal : this.round2(allRevenue),   // server total is not affected by the 2000-row cap
        month: this.round2(monthRevenue), period: this.round2(periodRevenue), previous: this.round2(prevRevenue),
        count: periodCount, previousCount: prevCount, average: periodCount ? this.round2(periodRevenue / periodCount) : 0,
        change: this.change(periodRevenue, prevRevenue)
      },
      registrations: { period: periodRegs, previous: prevRegs, change: this.change(periodRegs, prevRegs) },
      subscriptions: { newPaid: periodCount, previousNewPaid: prevCount, change: this.change(periodCount, prevCount), complimentary, previousComplimentary: prevComplimentary },
      series: {
        labels: buckets.map(b => b.label), revenue: revenueSeries.map(v => this.round2(v)), payments: paymentSeries,
        cumulative: cumulativeSeries.map(v => this.round2(v)), registrations: registrationSeries
      },
      counts: { payments: rawCount, uniquePayments: unique.length, businesses: biz.length }
    };
  }
};
if (typeof window !== 'undefined') window.SuperAdminReports = SuperAdminReports;   // a top-level const is not a window property
if (typeof module !== 'undefined' && module.exports) module.exports = SuperAdminReports;
