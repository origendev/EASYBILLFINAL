// EasyBILL AI assistant — permission policy and input validation.
// Plain ESM with no imports so it runs unchanged in Deno (the Edge Function) and in Node (tests).
//
// This is the server-side gate. The role comes from public.business_members for the signed-in
// user (never from the browser), and every tool is checked against it before it runs. Row Level
// Security on the database is a second, independent layer because tools run with the caller's JWT.

export const MANAGER_ROLES = ['owner', 'manager'];
export const ALL_ROLES = ['owner', 'manager', 'cashier'];

// roles: who may use the tool. Edit this one table to change what an Employee (cashier) can ask about.
export const TOOLS = [
  {
    name: 'get_sales_summary', roles: ALL_ROLES,
    description: 'Sales total, invoice count, average bill, refunds and payment-method split for a period. Counts paid/complete invoices only, like the Dashboard and Sales Reports pages.',
    input_schema: { type: 'object', properties: {
      period: { type: 'string', enum: ['today', 'yesterday', 'this_week', 'this_month', 'last_month', 'this_year', 'custom'] },
      from: { type: 'string', description: 'YYYY-MM-DD, only when period is custom' },
      to: { type: 'string', description: 'YYYY-MM-DD, only when period is custom' } }, required: ['period'] }
  },
  {
    name: 'get_top_products', roles: ALL_ROLES,
    description: 'Best-selling products (by revenue and by quantity) in a period.',
    input_schema: { type: 'object', properties: {
      period: { type: 'string', enum: ['today', 'yesterday', 'this_week', 'this_month', 'last_month', 'this_year', 'custom'] },
      from: { type: 'string' }, to: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 10 } }, required: ['period'] }
  },
  {
    name: 'get_stock_alerts', roles: ALL_ROLES,
    description: 'Products that are low on stock, out of stock, expired, or expiring within 2 days (same rules as the Stocks page).',
    input_schema: { type: 'object', properties: {} }
  },
  {
    name: 'search_products', roles: ALL_ROLES,
    description: 'Find products by name or barcode. Returns selling price, GST rate and stock. Never returns cost price.',
    input_schema: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 15 } }, required: ['query'] }
  },
  {
    name: 'search_customers', roles: ALL_ROLES,
    description: 'Find customers by name, mobile number or email.',
    input_schema: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 15 } }, required: ['query'] }
  },
  {
    name: 'get_loyalty_info', roles: ALL_ROLES,
    description: 'Loyalty rules (earn rate, point value, minimum redemption) and, optionally, the points balance of customers matching customer_query.',
    input_schema: { type: 'object', properties: { customer_query: { type: 'string' } } }
  },
  {
    name: 'list_returns', roles: ALL_ROLES,
    description: 'Recent return requests with status, product, quantity and refund amount.',
    input_schema: { type: 'object', properties: { status: { type: 'string', enum: ['requested', 'approved', 'refund_pending', 'refunded', 'rejected'] }, limit: { type: 'integer', minimum: 1, maximum: 20 } } }
  },
  {
    name: 'list_shifts', roles: ALL_ROLES,
    description: 'Recent cashier shifts. An Employee only ever sees their own shifts; owners and managers see all.',
    input_schema: { type: 'object', properties: { status: { type: 'string', enum: ['open', 'closed', 'reviewed'] }, limit: { type: 'integer', minimum: 1, maximum: 20 } } }
  },
  {
    name: 'get_profit_summary', roles: MANAGER_ROLES,
    description: 'Owner/manager only. Net sales, cost of goods sold and gross profit for a period. Expenses are not stored in the cloud so they are not included.',
    input_schema: { type: 'object', properties: { period: { type: 'string', enum: ['today', 'yesterday', 'this_week', 'this_month', 'last_month', 'this_year', 'custom'] }, from: { type: 'string' }, to: { type: 'string' } }, required: ['period'] }
  },
  {
    name: 'list_suppliers', roles: MANAGER_ROLES,
    description: 'Owner/manager only. Supplier records.',
    input_schema: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 20 } } }
  },
  {
    name: 'list_purchases', roles: MANAGER_ROLES,
    description: 'Owner/manager only. Recent stock purchases with supplier, status and totals.',
    input_schema: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 20 } } }
  },
  {
    name: 'list_staff', roles: MANAGER_ROLES,
    description: 'Owner/manager only. Staff members with role and active status.',
    input_schema: { type: 'object', properties: {} }
  },
  {
    name: 'list_activity_log', roles: MANAGER_ROLES,
    description: 'Owner/manager only. Most recent Activity Log (audit) entries.',
    input_schema: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 25 } } }
  }
];

export function normaliseRole(role) {
  const value = String(role || '').toLowerCase();
  return ALL_ROLES.includes(value) ? value : null;
}

export function canUseTool(role, toolName) {
  const tool = TOOLS.find(entry => entry.name === toolName);
  return Boolean(tool) && tool.roles.includes(normaliseRole(role));
}

// Tool definitions sent to the model. A role never even sees tools it may not use.
export function toolsForRole(role) {
  return TOOLS.filter(tool => canUseTool(role, tool.name)).map(({ name, description, input_schema }) => ({ name, description, input_schema }));
}

// Strip anything that could alter a PostgREST filter (commas, parentheses, wildcards, quotes).
export function sanitiseSearch(value) {
  return String(value ?? '').normalize('NFKC').replace(/[^\p{L}\p{N} .@+_-]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
}

export function clampLimit(value, fallback, max) {
  const number = Math.floor(Number(value));
  if (!Number.isFinite(number) || number < 1) return fallback;
  return Math.min(number, max);
}

export const LIMITS = { maxMessages: 16, maxMessageChars: 2000, maxTotalChars: 12000 };

// Returns { ok: true, messages } or { ok: false, error }.
export function validateMessages(input) {
  if (!Array.isArray(input) || input.length === 0) return { ok: false, error: 'Send at least one message.' };
  const recent = input.slice(-LIMITS.maxMessages);
  const messages = [];
  let total = 0;
  for (const entry of recent) {
    const role = entry?.role;
    const content = typeof entry?.content === 'string' ? entry.content.trim() : '';
    if ((role !== 'user' && role !== 'assistant') || !content) return { ok: false, error: 'Messages must have a role and text.' };
    if (content.length > LIMITS.maxMessageChars) return { ok: false, error: `Messages can be up to ${LIMITS.maxMessageChars} characters.` };
    total += content.length;
    messages.push({ role, content });
  }
  if (total > LIMITS.maxTotalChars) return { ok: false, error: 'The conversation is too long. Clear it and start again.' };
  while (messages.length && messages[0].role !== 'user') messages.shift();
  if (!messages.length || messages[messages.length - 1].role !== 'user') return { ok: false, error: 'The last message must be from the user.' };
  return { ok: true, messages };
}

export function validateTimeZone(value) {
  try { new Intl.DateTimeFormat('en-US', { timeZone: String(value) }); return String(value); } catch (_) { return 'UTC'; }
}

// Tiny fixed-window limiter. In-memory, so it is per Edge Function instance: a courtesy
// guard against runaway loops, not a hard quota. Use provider-side spend limits for that.
export function makeRateLimiter({ max = 20, windowMs = 60_000, now = () => Date.now() } = {}) {
  const hits = new Map();
  return function allow(key) {
    const time = now();
    const recent = (hits.get(key) || []).filter(stamp => time - stamp < windowMs);
    if (recent.length >= max) { hits.set(key, recent); return false; }
    recent.push(time);
    hits.set(key, recent);
    if (hits.size > 5000) for (const [k, v] of hits) if (!v.some(stamp => time - stamp < windowMs)) hits.delete(k);
    return true;
  };
}
