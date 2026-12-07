// EasyBILL AI assistant — read-only data tools.
// Every query runs through `db`, a Supabase client created with the CALLER'S JWT, so Row Level
// Security applies. Each tool is also gated by role in policy.mjs before it gets here.
// Nothing in this file writes to the database.

import { canUseTool, clampLimit, sanitiseSearch } from './policy.mjs';

const PAGE_SIZE = 1000;
const MAX_ROWS = 10000;
const money = value => Math.round((Number(value) + Number.EPSILON) * 100) / 100;
const PAID = ['paid', 'complete'];

// ---- dates (in the business user's time zone) ----
export function datePartsInZone(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
  const pick = type => parts.find(part => part.type === type).value;
  return { y: Number(pick('year')), m: Number(pick('month')), d: Number(pick('day')) };
}
const iso = (y, m, d) => `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
const fromUtc = date => iso(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());

// Returns { from, to, label } as inclusive YYYY-MM-DD, or { error }.
export function resolvePeriod(input, timeZone, now = new Date()) {
  const { y, m, d } = datePartsInZone(now, timeZone);
  const today = new Date(Date.UTC(y, m - 1, d));
  const shift = days => new Date(today.getTime() + days * 86400000);
  switch (input?.period) {
    case 'today': return { from: fromUtc(today), to: fromUtc(today), label: 'today' };
    case 'yesterday': return { from: fromUtc(shift(-1)), to: fromUtc(shift(-1)), label: 'yesterday' };
    case 'this_week': { const monday = shift(-((today.getUTCDay() + 6) % 7)); return { from: fromUtc(monday), to: fromUtc(today), label: 'this week (Monday to today)' }; }
    case 'this_month': return { from: iso(y, m, 1), to: fromUtc(today), label: 'this month so far' };
    case 'last_month': { const start = new Date(Date.UTC(y, m - 2, 1)); const end = new Date(Date.UTC(y, m - 1, 0)); return { from: fromUtc(start), to: fromUtc(end), label: 'last month' }; }
    case 'this_year': return { from: iso(y, 1, 1), to: fromUtc(today), label: 'this year so far' };
    case 'custom': {
      const ok = value => /^\d{4}-\d{2}-\d{2}$/.test(String(value)) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
      if (!ok(input.from) || !ok(input.to)) return { error: 'Custom periods need from and to dates as YYYY-MM-DD.' };
      if (input.from > input.to) return { error: 'The from date must not be after the to date.' };
      return { from: input.from, to: input.to, label: `${input.from} to ${input.to}` };
    }
    default: return { error: 'Unknown period.' };
  }
}

// Pages through a query (PostgREST returns at most 1000 rows per request).
async function fetchAll(buildQuery) {
  const rows = [];
  for (let offset = 0; offset < MAX_ROWS; offset += PAGE_SIZE) {
    const { data, error } = await buildQuery().range(offset, offset + PAGE_SIZE - 1);
    if (error) throw new Error(error.message);
    rows.push(...(data || []));
    if (!data || data.length < PAGE_SIZE) return { rows, truncated: false };
  }
  return { rows, truncated: true };
}

async function paidInvoices(db, ctx, period, select) {
  return fetchAll(() => db.from('invoices').select(select).eq('business_id', ctx.businessId)
    .in('status', PAID).gte('invoice_date', period.from).lte('invoice_date', period.to).order('invoice_date', { ascending: false }));
}

async function refundsInPeriod(db, ctx, period, timeZone) {
  // Refunded returns, dated by refunded_at (falling back to created_at), like Reports.getReturnDate.
  const { rows } = await fetchAll(() => db.from('returns').select('refund_amount,refunded_at,created_at,status')
    .eq('business_id', ctx.businessId).eq('status', 'refunded').order('created_at', { ascending: false }));
  return rows.filter(row => {
    const stamp = row.refunded_at || row.created_at;
    if (!stamp) return false;
    const { y, m, d } = datePartsInZone(new Date(stamp), timeZone);
    const day = iso(y, m, d);
    return day >= period.from && day <= period.to;
  });
}

const handlers = {
  async get_sales_summary(db, ctx, input) {
    const period = resolvePeriod(input, ctx.timeZone, ctx.now);
    if (period.error) return { error: period.error };
    const { rows, truncated } = await paidInvoices(db, ctx, period, 'id,total,payment_method,invoice_payments(method,amount,status)');
    const sales = money(rows.reduce((sum, row) => sum + (Number(row.total) || 0), 0));
    const refunds = money((await refundsInPeriod(db, ctx, period, ctx.timeZone)).reduce((sum, row) => sum + (Number(row.refund_amount) || 0), 0));
    const byMethod = {};
    for (const row of rows) {
      const payments = (row.invoice_payments || []).filter(payment => !['failed'].includes(payment.status));
      if (payments.length) for (const payment of payments) byMethod[payment.method] = money((byMethod[payment.method] || 0) + Number(payment.amount));
      else { const key = String(row.payment_method || 'unspecified').toLowerCase(); byMethod[key] = money((byMethod[key] || 0) + Number(row.total)); }
    }
    return { period: period.label, from: period.from, to: period.to, invoice_count: rows.length, total_sales: sales,
      average_bill: rows.length ? money(sales / rows.length) : 0, refunded_returns: refunds, net_revenue: money(sales - refunds),
      sales_by_payment_method: byMethod, currency: 'INR', truncated };
  },

  async get_top_products(db, ctx, input) {
    const period = resolvePeriod(input, ctx.timeZone, ctx.now);
    if (period.error) return { error: period.error };
    const limit = clampLimit(input.limit, 5, 10);
    const { rows, truncated } = await paidInvoices(db, ctx, period, 'id,invoice_items(product_name,quantity,total)');
    const byName = new Map();
    for (const invoice of rows) for (const item of invoice.invoice_items || []) {
      const entry = byName.get(item.product_name) || { product: item.product_name, quantity_sold: 0, revenue: 0 };
      entry.quantity_sold += Number(item.quantity) || 0; entry.revenue += Number(item.total) || 0;
      byName.set(item.product_name, entry);
    }
    const all = [...byName.values()].map(e => ({ ...e, quantity_sold: Math.round(e.quantity_sold * 1000) / 1000, revenue: money(e.revenue) }));
    return { period: period.label, by_revenue: [...all].sort((a, b) => b.revenue - a.revenue).slice(0, limit),
      by_quantity: [...all].sort((a, b) => b.quantity_sold - a.quantity_sold).slice(0, limit), truncated };
  },

  async get_stock_alerts(db, ctx) {
    const { rows, truncated } = await fetchAll(() => db.from('products')
      .select('name,unit,current_stock,low_stock_threshold,track_stock,expiry_date').eq('business_id', ctx.businessId).order('name'));
    const { y, m, d } = datePartsInZone(ctx.now, ctx.timeZone);
    const today = iso(y, m, d);
    const soon = fromUtc(new Date(Date.UTC(y, m - 1, d + 2)));
    const view = p => ({ name: p.name, stock: Number(p.current_stock) || 0, alert_level: Number(p.low_stock_threshold) || 0, unit: p.unit, expiry_date: p.expiry_date || null });
    const low = rows.filter(p => { const s = Number(p.current_stock) || 0; return s > 0 && s <= (Number(p.low_stock_threshold ?? 5) || 0); });
    const out = rows.filter(p => p.track_stock === true && (Number(p.current_stock) || 0) <= 0);
    const expired = rows.filter(p => p.expiry_date && p.expiry_date < today);
    const expiring = rows.filter(p => p.expiry_date && p.expiry_date >= today && p.expiry_date <= soon);
    const cap = list => ({ count: list.length, items: list.slice(0, 25).map(view) });
    return { products_total: rows.length, low_stock: cap(low), out_of_stock: cap(out), expired: cap(expired), expiring_within_2_days: cap(expiring), truncated };
  },

  async search_products(db, ctx, input) {
    const q = sanitiseSearch(input.query);
    if (!q) return { error: 'Provide a product name or barcode to search for.' };
    const { data, error } = await db.from('products').select('name,barcode,unit,unit_price,gst_rate,current_stock,low_stock_threshold,track_stock,expiry_date')
      .eq('business_id', ctx.businessId).or(`name.ilike.%${q}%,barcode.ilike.%${q}%`).order('name').limit(clampLimit(input.limit, 8, 15));
    if (error) throw new Error(error.message);
    return { count: data.length, products: data.map(p => ({ name: p.name, barcode: p.barcode, unit: p.unit, selling_price: Number(p.unit_price), gst_rate_percent: Number(p.gst_rate), stock: Number(p.current_stock), low_stock_alert_at: Number(p.low_stock_threshold), stock_tracked: p.track_stock, expiry_date: p.expiry_date })) };
  },

  async search_customers(db, ctx, input) {
    const q = sanitiseSearch(input.query);
    if (!q) return { error: 'Provide a name, mobile number or email to search for.' };
    const { data, error } = await db.from('customers').select('name,phone,email,created_at')
      .eq('business_id', ctx.businessId).or(`name.ilike.%${q}%,phone.ilike.%${q}%,email.ilike.%${q}%`).order('name').limit(clampLimit(input.limit, 8, 15));
    if (error) throw new Error(error.message);
    return { count: data.length, customers: data.map(c => ({ name: c.name, mobile: c.phone, email: c.email, added_on: (c.created_at || '').slice(0, 10) })) };
  },

  async get_loyalty_info(db, ctx, input) {
    const { data: rules, error } = await db.from('loyalty_settings').select('earn_points_per_100,currency_per_point,minimum_redemption_points').eq('business_id', ctx.businessId).maybeSingle();
    if (error) throw new Error(error.message);
    const result = { rules: rules ? { earn_points_per_100_rupees: Number(rules.earn_points_per_100), rupees_per_point: Number(rules.currency_per_point), minimum_redemption_points: rules.minimum_redemption_points } : null, rules_configured: Boolean(rules) };
    const q = sanitiseSearch(input.customer_query);
    if (q) {
      const { data: customers, error: customerError } = await db.from('customers').select('id,name,phone').eq('business_id', ctx.businessId).or(`name.ilike.%${q}%,phone.ilike.%${q}%`).limit(3);
      if (customerError) throw new Error(customerError.message);
      result.customers = [];
      for (const customer of customers) {
        const { data: balance, error: balanceError } = await db.rpc('get_customer_loyalty_balance', { p_business_id: ctx.businessId, p_customer_id: customer.id });
        result.customers.push({ name: customer.name, mobile: customer.phone, points_balance: balanceError ? null : balance });
      }
    }
    return result;
  },

  async list_returns(db, ctx, input) {
    let query = db.from('returns').select('return_number,status,reason,refund_amount,refund_method,created_at,return_items(product_name,quantity)').eq('business_id', ctx.businessId);
    if (input.status) query = query.eq('status', input.status);
    const { data, error } = await query.order('created_at', { ascending: false }).limit(clampLimit(input.limit, 10, 20));
    if (error) throw new Error(error.message);
    return { count: data.length, returns: data.map(r => ({ return_number: r.return_number, status: r.status, reason: r.reason, refund_amount: Number(r.refund_amount), refund_method: r.refund_method, requested_on: (r.created_at || '').slice(0, 10), items: (r.return_items || []).map(i => `${i.product_name} x${Number(i.quantity)}`) })) };
  },

  async list_shifts(db, ctx, input) {
    let query = db.from('cashier_shifts').select('terminal_id,status,opening_cash,closing_cash,expected_cash,difference,opened_at,closed_at').eq('business_id', ctx.businessId);
    if (ctx.role === 'cashier') query = query.eq('cashier_id', ctx.userId); // defence in depth; RLS enforces the same
    if (input.status) query = query.eq('status', input.status);
    const { data, error } = await query.order('opened_at', { ascending: false }).limit(clampLimit(input.limit, 10, 20));
    if (error) throw new Error(error.message);
    return { scope: ctx.role === 'cashier' ? 'your own shifts' : 'all shifts', count: data.length, shifts: data.map(s => ({ terminal: s.terminal_id, status: s.status, opening_cash: Number(s.opening_cash), closing_cash: s.closing_cash == null ? null : Number(s.closing_cash), expected_cash: s.expected_cash == null ? null : Number(s.expected_cash), difference: s.difference == null ? null : Number(s.difference), opened_at: s.opened_at, closed_at: s.closed_at })) };
  },

  async get_profit_summary(db, ctx, input) {
    const period = resolvePeriod(input, ctx.timeZone, ctx.now);
    if (period.error) return { error: period.error };
    const { rows, truncated } = await paidInvoices(db, ctx, period, 'id,total,invoice_items(product_id,product_name,quantity)');
    const { data: costs, error } = await db.rpc('get_business_product_costs', { p_business_id: ctx.businessId });
    if (error) throw new Error(error.message);
    const costById = new Map((costs || []).map(row => [row.product_id, Number(row.purchase_price) || 0]));
    let sales = 0, cogs = 0; const missing = new Set();
    for (const invoice of rows) {
      sales += Number(invoice.total) || 0;
      for (const item of invoice.invoice_items || []) {
        const cost = costById.get(item.product_id);
        if (cost === undefined || cost === 0) missing.add(item.product_name); else cogs += cost * (Number(item.quantity) || 0);
      }
    }
    const refunds = (await refundsInPeriod(db, ctx, period, ctx.timeZone)).reduce((sum, row) => sum + (Number(row.refund_amount) || 0), 0);
    return { period: period.label, net_sales_after_refunds: money(sales - refunds), cost_of_goods_sold: money(cogs), gross_profit_estimate: money(sales - refunds - cogs),
      items_without_cost_price: [...missing].slice(0, 15), expenses_included: false,
      notes: ['Expenses are stored on the device in this version and are not included, so this is gross profit, not the Dashboard Net Profit.', 'COGS is not reduced for returned items, so it can differ slightly from the Reports page.'], currency: 'INR', truncated };
  },

  async list_suppliers(db, ctx, input) {
    let query = db.from('suppliers').select('company_name,name,phone,email,gstin,created_at').eq('business_id', ctx.businessId);
    const q = sanitiseSearch(input.query);
    if (q) query = query.or(`name.ilike.%${q}%,company_name.ilike.%${q}%`);
    const { data, error } = await query.order('name').limit(clampLimit(input.limit, 10, 20));
    if (error) throw new Error(error.message);
    return { count: data.length, suppliers: data.map(s => ({ company: s.company_name, name: s.name, phone: s.phone, email: s.email, gstin: s.gstin })) };
  },

  async list_purchases(db, ctx, input) {
    const { data, error } = await db.from('purchases').select('supplier_invoice_ref,purchase_date,status,subtotal,tax,suppliers(name),purchase_items(product_name,quantity,unit_cost)')
      .eq('business_id', ctx.businessId).order('created_at', { ascending: false }).limit(clampLimit(input.limit, 10, 20));
    if (error) throw new Error(error.message);
    return { count: data.length, purchases: data.map(p => ({ date: p.purchase_date, supplier: p.suppliers?.name || null, reference: p.supplier_invoice_ref, status: p.status, subtotal: Number(p.subtotal), tax: Number(p.tax), items: (p.purchase_items || []).map(i => `${i.product_name} x${Number(i.quantity)} @ ${Number(i.unit_cost)}`) })) };
  },

  async list_staff(db, ctx) {
    const { data, error } = await db.from('business_members').select('role,is_active,created_at,profiles(name,email)').eq('business_id', ctx.businessId).order('created_at');
    if (error) throw new Error(error.message);
    return { count: data.length, staff: data.map(s => ({ name: s.profiles?.name || null, email: s.profiles?.email || null, role: s.role, active: s.is_active !== false })) };
  },

  async list_activity_log(db, ctx, input) {
    const { data, error } = await db.from('audit_logs').select('action,target_type,reason,actor_role,created_at').eq('business_id', ctx.businessId).order('created_at', { ascending: false }).limit(clampLimit(input.limit, 15, 25));
    if (error) throw new Error(error.message);
    return { count: data.length, events: data.map(e => ({ when: e.created_at, action: e.action, target: e.target_type, by_role: e.actor_role, reason: e.reason })) };
  }
};

// ctx: { businessId, userId, role, timeZone, now }. Returns a JSON-serialisable result; never throws.
export async function runTool(db, ctx, name, input = {}) {
  if (!canUseTool(ctx.role, name)) return { error: 'Not permitted: your role cannot access this information.', permitted: false };
  const handler = handlers[name];
  if (!handler) return { error: 'Unknown tool.' };
  try { return await handler(db, { ...ctx, now: ctx.now || new Date() }, input && typeof input === 'object' ? input : {}); }
  catch (error) { return { error: `Could not retrieve this data: ${error?.message || 'unknown error'}` }; }
}

export const TOOL_HANDLER_NAMES = Object.keys(handlers);
