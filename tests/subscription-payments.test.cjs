/* Exercises supabase/functions/subscription-payments/index.ts with a fake Razorpay + fake database (no network, no credentials). */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), os = require('node:os');
const { pathToFileURL } = require('node:url');
const { execFileSync } = require('node:child_process');

const SECRET = 'test_secret', KEY = 'rzp_test_x', OWNER = 'u-owner', STAFF = 'u-staff', BIZ = 'biz1', PLAN = 'plan1';
function load() {
  const src = fs.readFileSync(path.join(__dirname, '../supabase/functions/subscription-payments/index.ts'), 'utf8')
    .replace(/^import .*createClient.*$/m, 'const createClient = globalThis.__createClient;');
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sp-')), 'index.mjs');
  fs.writeFileSync(f, require('node:module').stripTypeScriptTypes(src, { mode: 'transform' }));
  return f;
}
const file = load();
function makeWorld(over = {}) {
  const w = { payments: {}, subs: [], applyCalls: 0, rz: { orders: {}, payments: {} }, members: { [OWNER]: 'owner', [STAFF]: 'cashier' }, plan: { id: PLAN, name: 'Monthly', price: 499, currency: 'INR', enabled: true }, ...over };
  w.fetch = async (url, init = {}) => {
    const u = String(url), res = (d, ok = true) => ({ ok, json: async () => d });
    if (u.endsWith('/orders') && init.method === 'POST') { const b = JSON.parse(init.body); const id = 'order_' + Object.keys(w.rz.orders).length; w.rz.orders[id] = { id, ...b }; return res(w.rz.orders[id]); }
    let m = u.match(/orders\/([^/]+)\/payments$/); if (m) return res({ items: Object.values(w.rz.payments).filter(p => p.order_id === m[1]) });
    m = u.match(/orders\/([^/]+)$/); if (m) return w.rz.orders[m[1]] ? res(w.rz.orders[m[1]]) : res({}, false);
    m = u.match(/payments\/([^/]+)\/capture$/); if (m) { w.rz.payments[m[1]].status = 'captured'; return res({}); }
    m = u.match(/payments\/([^/]+)$/); if (m) return w.rz.payments[m[1]] ? res(w.rz.payments[m[1]]) : res({}, false);
    throw new Error('unexpected fetch ' + u);
  };
  const table = name => ({
    select() { return this; }, eq(c, v) { (this.f ||= {})[c] = v; return this; },
    async maybeSingle() {
      if (name === 'business_members') return { data: this.f.business_id === BIZ && w.members[this.f.user_id] ? { role: w.members[this.f.user_id], is_active: true } : null };
      if (name === 'subscription_plans') return { data: this.f.id === PLAN ? w.plan : null };
      if (name === 'subscription_payments') return { data: w.payments[this.f.id] || null };
      if (name === 'business_subscriptions') return { data: w.subs.find(s => s.id === this.f.id) || null };
    }
  });
  const rpc = async (fn, a, asUser) => {
    if (fn === 'owner_create_razorpay_order') { if (w.members[asUser] !== 'owner') return { error: { message: 'Business owner access is required' } }; if (a.p_amount !== w.plan.price) return { error: { message: 'Plan price changed' } }; const id = 'pay' + Object.keys(w.payments).length; w.payments[id] = { id, business_id: BIZ, plan_id: PLAN, amount: a.p_amount, currency: 'INR', status: 'pending', method: 'razorpay', gateway_order_id: a.p_order_id }; return { data: id }; }
    if (fn === 'apply_verified_razorpay_payment') { w.applyCalls++; const p = w.payments[a.p_payment_id]; if (p.status === 'verified') return { data: p.subscription_id }; if (a.p_amount_paise !== p.amount * 100) return { error: { message: 'amount' } }; const s = { id: 'sub' + w.subs.length, expires_at: '2027-01-01' }; w.subs.push(s); Object.assign(p, { status: 'verified', subscription_id: s.id }); return { data: s.id }; }
    if (fn === 'mark_razorpay_payment_failed') { const p = w.payments[a.p_payment_id]; if (p.status === 'pending') p.status = 'failed'; return { data: p.status }; }
  };
  w.createClient = (url, key, opts) => {
    const hdr = opts?.global?.headers?.Authorization; const user = hdr ? hdr.replace('Bearer ', '') : null;
    return { auth: { getUser: async () => (user && w.members[user]) ? { data: { user: { id: user } } } : { data: { user: null }, error: {} } }, from: table, rpc: (fn, a) => rpc(fn, a, user) };
  };
  return w;
}
async function call(w, body, user = OWNER) {
  Object.assign(process.env, { SUPABASE_URL: 'http://x', SUPABASE_ANON_KEY: 'a', SUPABASE_SERVICE_ROLE_KEY: 's', RAZORPAY_KEY_ID: KEY, RAZORPAY_KEY_SECRET: SECRET });
  globalThis.__createClient = w.createClient; globalThis.fetch = w.fetch;
  let handler; globalThis.Deno = { env: { get: k => process.env[k] }, serve: h => { handler = h; } };
  await import(pathToFileURL(file).href + '?' + Math.random());
  const r = await handler(new Request('http://f', { method: 'POST', headers: { authorization: 'Bearer ' + user, 'content-type': 'application/json', origin: 'http://127.0.0.1:5500' }, body: JSON.stringify(body) }));
  return { status: r.status, body: await r.json(), cors: r.headers.get('access-control-allow-origin') };
}
const sig = (o, p, s = SECRET) => crypto.createHmac('sha256', s).update(`${o}|${p}`).digest('hex');
const capture = (w, o, pid, over = {}) => { w.rz.payments[pid] = { id: pid, order_id: o, amount: 49900, currency: 'INR', status: 'captured', ...over }; };
async function order(w, user = OWNER) { return call(w, { action: 'create-order', business_id: BIZ, plan_id: PLAN }, user); }

test('CORS allows the dev origin 127.0.0.1:5500', async () => { const w = makeWorld(); assert.equal((await order(w)).cors, 'http://127.0.0.1:5500'); });
test('create-order: owner gets order using the DATABASE price; secret is never returned', async () => {
  const w = makeWorld(); const r = await order(w);
  assert.equal(r.status, 200); assert.equal(r.body.amount, 49900); assert.equal(r.body.key_id, KEY); assert.ok(!JSON.stringify(r.body).includes(SECRET));
  assert.equal(w.payments[r.body.payment_id].status, 'pending');
});
test('create-order: price sent by the browser is ignored', async () => {
  const w = makeWorld(); const r = await call(w, { action: 'create-order', business_id: BIZ, plan_id: PLAN, amount: 1, price: 1 }); assert.equal(r.body.amount, 49900);
});
test('employees cannot create orders, verify or cancel', async () => {
  const w = makeWorld(); assert.equal((await order(w, STAFF)).status, 403);
  const o = await order(w); capture(w, o.body.order_id, 'pay_1');
  const v = await call(w, { action: 'verify', payment_id: o.body.payment_id, razorpay_order_id: o.body.order_id, razorpay_payment_id: 'pay_1', razorpay_signature: sig(o.body.order_id, 'pay_1') }, STAFF);
  assert.equal(v.status, 403); assert.equal(w.subs.length, 0);
  assert.equal((await call(w, { action: 'cancel', payment_id: o.body.payment_id }, STAFF)).status, 403);
});
test('unauthenticated / invalid session is rejected', async () => { const w = makeWorld(); assert.equal((await order(w, 'nobody')).status, 401); });
test('missing Razorpay secrets => clear 503, nothing created', async () => {
  const w = makeWorld(); Object.assign(process.env, { SUPABASE_URL: 'http://x' }); delete process.env.RAZORPAY_KEY_SECRET;
  globalThis.__createClient = w.createClient; globalThis.fetch = w.fetch; let h; globalThis.Deno = { env: { get: k => process.env[k] }, serve: x => { h = x; } };
  await import(pathToFileURL(file).href + '?m' + Math.random());
  const r = await h(new Request('http://f', { method: 'POST', headers: { authorization: 'Bearer ' + OWNER }, body: '{}' })); assert.equal(r.status, 503);
});
test('verify success activates exactly once; replay is idempotent', async () => {
  const w = makeWorld(); const o = await order(w); capture(w, o.body.order_id, 'pay_1');
  const body = { action: 'verify', payment_id: o.body.payment_id, razorpay_order_id: o.body.order_id, razorpay_payment_id: 'pay_1', razorpay_signature: sig(o.body.order_id, 'pay_1') };
  const a = await call(w, body), b = await call(w, body);
  assert.equal(a.body.state, 'verified'); assert.equal(a.body.expires_at, '2027-01-01'); assert.equal(b.body.subscription_id, a.body.subscription_id); assert.equal(w.subs.length, 1);
});
test('bad signature never activates', async () => {
  const w = makeWorld(); const o = await order(w); capture(w, o.body.order_id, 'pay_1');
  const r = await call(w, { action: 'verify', payment_id: o.body.payment_id, razorpay_order_id: o.body.order_id, razorpay_payment_id: 'pay_1', razorpay_signature: sig(o.body.order_id, 'pay_1', 'wrong') });
  assert.equal(r.status, 400); assert.equal(w.applyCalls, 0); assert.equal(w.subs.length, 0);
});
test('valid signature but payment not captured at Razorpay => pending/failed, no activation', async () => {
  for (const st of ['created', 'failed']) {
    const w = makeWorld(); const o = await order(w); capture(w, o.body.order_id, 'pay_1', { status: st });
    const r = await call(w, { action: 'verify', payment_id: o.body.payment_id, razorpay_order_id: o.body.order_id, razorpay_payment_id: 'pay_1', razorpay_signature: sig(o.body.order_id, 'pay_1') });
    assert.equal(r.body.ok, false); assert.equal(w.subs.length, 0);
    assert.equal(w.payments[o.body.payment_id].status, st === 'failed' ? 'failed' : 'pending');
  }
});
test('authorized payment is captured server-side for the exact amount, then activates', async () => {
  const w = makeWorld(); const o = await order(w); capture(w, o.body.order_id, 'pay_1', { status: 'authorized' });
  const r = await call(w, { action: 'verify', payment_id: o.body.payment_id, razorpay_order_id: o.body.order_id, razorpay_payment_id: 'pay_1', razorpay_signature: sig(o.body.order_id, 'pay_1') });
  assert.equal(r.body.state, 'verified');
});
test('amount mismatch, other-order payment and wrong order id are refused', async () => {
  const w = makeWorld(); const o = await order(w);
  capture(w, o.body.order_id, 'pay_low', { amount: 100 });
  let r = await call(w, { action: 'verify', payment_id: o.body.payment_id, razorpay_order_id: o.body.order_id, razorpay_payment_id: 'pay_low', razorpay_signature: sig(o.body.order_id, 'pay_low') }); assert.equal(r.status, 400);
  capture(w, 'order_other', 'pay_o'); r = await call(w, { action: 'verify', payment_id: o.body.payment_id, razorpay_order_id: o.body.order_id, razorpay_payment_id: 'pay_o', razorpay_signature: sig(o.body.order_id, 'pay_o') }); assert.equal(r.status, 400);
  r = await call(w, { action: 'verify', payment_id: o.body.payment_id, razorpay_order_id: 'order_other', razorpay_payment_id: 'pay_o', razorpay_signature: sig('order_other', 'pay_o') }); assert.equal(r.status, 400);
  assert.equal(w.subs.length, 0);
});
test('cancel marks failed without touching subscriptions; a later real payment on the same order still verifies', async () => {
  const w = makeWorld(); const o = await order(w);
  assert.equal((await call(w, { action: 'cancel', payment_id: o.body.payment_id, reason: 'closed' })).body.state, 'failed'); assert.equal(w.subs.length, 0);
  capture(w, o.body.order_id, 'pay_1');
  const r = await call(w, { action: 'recheck', payment_id: o.body.payment_id }); assert.equal(r.body.state, 'verified'); assert.equal(w.subs.length, 1);
});
test('recheck with nothing paid stays pending', async () => {
  const w = makeWorld(); const o = await order(w); const r = await call(w, { action: 'recheck', payment_id: o.body.payment_id });
  assert.equal(r.body.state, 'pending'); assert.equal(w.subs.length, 0);
});

/* ---- static checks of the SQL migration and the owner UI ---- */
const sql = fs.readFileSync(path.join(__dirname, '../supabase/migrations/20261118_01_online_payments.sql'), 'utf8').toLowerCase();
test('payments migration: service-role-only apply, owner-only create/history, unique guards, no deletes, no notifications', () => {
  assert.match(sql, /revoke all on function public\.apply_verified_razorpay_payment[^;]*authenticated/);
  assert.match(sql, /grant execute on function public\.apply_verified_razorpay_payment[^;]*to service_role/);
  assert.match(sql, /auth\.role\(\), ''\) <> 'service_role'/);
  assert.match(sql, /unique index if not exists subscription_payments_gateway_payment_uidx/);
  assert.match(sql, /for update/);
  assert.match(sql, /m\.role = 'owner'/);
  assert.doesNotMatch(sql.replace(/--.*$/gm, ''), /\bdelete\s+from\b|\bdrop\s+table\b|\btruncate\b|subscription_notifications|alter table/);
});
test('owner subscription UI: dynamic plan cards with Pay Now, no admin edit controls, no secrets', () => {
  const vm = require('node:vm'), ctx = { Cloud: {}, window: {}, document: {}, Intl };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../js/subscription.js'), 'utf8') + '\nthis.S = Subscription;', ctx);
  const S = ctx.S;
  const html = S.planCard({ id: 'p1', name: 'Pro <b>', description: 'd', price: 1499, currency: 'INR', duration_unit: 'year', duration_days: 365, features: ['A', 'B'], trial_eligible: true }, false);
  assert.match(html, /Pay Now/); assert.match(html, /Free trial eligible/); assert.match(html, /1,499/); assert.match(html, /Yearly/);
  assert.doesNotMatch(html, /edit-plan|Edit<|<b>/);
  const src = fs.readFileSync(path.join(__dirname, '../js/subscription.js'), 'utf8');
  assert.doesNotMatch(src, /RAZORPAY_KEY_SECRET|service_role|SERVICE_ROLE/i);
  assert.doesNotMatch(src, /price\s*:\s*\d/);
});
