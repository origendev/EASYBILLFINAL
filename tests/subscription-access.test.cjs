const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const migDir = path.join(root, 'supabase/migrations');
const staged = fs.readdirSync(migDir).filter(f => /^20261117_0\d_/.test(f)).sort();
const sqlOf = n => read('supabase/migrations/' + staged.find(f => f.startsWith(n)));

/* ---------- load Cloud with a fake Supabase client ---------- */
function loadCloud(rpcImpl) {
  const ctx = { window: {}, document: { getElementById: () => null }, console: { error() {}, warn() {}, log() {} }, Storage: {}, Utils: {}, crypto: {}, setInterval() {}, clearInterval() {} };
  vm.createContext(ctx);
  vm.runInContext(read('js/cloud.js') + '\n;globalThis.__Cloud = Cloud;', ctx);
  const Cloud = ctx.__Cloud;
  Cloud.client = { rpc: async (name, args) => rpcImpl(name, args) };
  Cloud.user = { id: 'u1' }; Cloud.businessId = 'b1';
  return Cloud;
}

test('migrations are staged, ordered and the unsafe monolith is archived', () => {
  assert.deepEqual(staged.map(f => f.slice(9, 11)), ['01', '02', '03', '04', '05', '06']);
  assert.ok(!fs.readdirSync(migDir).some(f => /20261116_subscription/.test(f)));
  assert.ok(fs.existsSync(path.join(root, 'supabase/archive/README.md')));
  for (const n of ['01', '02', '03', '04', '05', '06']) assert.ok(fs.existsSync(path.join(root, `supabase/rollback/20261117_${n}_rollback.sql`)), 'rollback ' + n);
});

test('migrations never drop data, reset auth, or touch protected helpers', () => {
  for (const f of staged) {
    const sql = read('supabase/migrations/' + f).toLowerCase().replace(/--[^\n]*/g, '');
    assert.doesNotMatch(sql, /\bdrop\s+table\b|\btruncate\b|\bdelete\s+from\b|clear_business_data|\bdrop\s+schema\b/, f);
    assert.doesNotMatch(sql, /create (or replace )?function public\.(is_business_member|has_business_role|get_business_product_costs|create_business|close_cashier_shift)\b/, f);
    assert.doesNotMatch(sql, /drop policy if exists (?!plans_select|super_admins_select|easybill_read_guard)/, f + ' must not drop existing policies');
    assert.doesNotMatch(sql, /@[a-z0-9-]+\.[a-z]{2,}/, f + ' must not hardcode an e-mail');
    assert.equal((sql.match(/\$\$/g) || []).length % 2, 0, f + ' unbalanced $$');
    assert.equal((sql.match(/'/g) || []).length % 2, 0, f + ' unbalanced quotes');
  }
});

test('stage 1 is deny-by-default and enforcement defaults to OFF', () => {
  const sql = sqlOf('20261117_01').toLowerCase();
  for (const t of ['subscription_plans', 'business_subscriptions', 'business_access_controls', 'business_access_history']) assert.match(sql, new RegExp(`alter table public\\.${t} enable row level security`));
  assert.match(sql, /enforcement_enabled boolean not null default false/);
  assert.match(sql, /revoke all on [^;]* from anon, authenticated, public/);
  assert.doesNotMatch(sql, /grant (insert|update|delete)/);
});

test('stage 2 RPC signatures match the frontend and are not exposed to anon', () => {
  const sql = sqlOf('20261117_02').toLowerCase();
  assert.match(sql, /function public\.current_subscription\(p_business_id uuid\)/);
  assert.match(sql, /function public\.owner_subscription_status\(p_business_id uuid\)/);
  assert.match(sql, /revoke all on function public\.current_subscription\(uuid\) from public, anon/);
  assert.match(sql, /revoke all on function public\.owner_subscription_status\(uuid\) from public, anon/);
  assert.match(sql, /revoke all on function public\._subscription_snapshot\(uuid\) from public, anon, authenticated/);
  assert.match(sql, /coalesce\(m\.is_active, true\)/);                    // inactive memberships get nothing
  assert.match(sql, /interval '3 days'/);
  for (const col of ['subscription_id', 'plan_id', 'starts_at', 'expires_at', 'access_mode', 'complimentary', 'reason', 'days_remaining', 'status']) assert.match(sql, new RegExp(col));
  assert.match(sql, /notify pgrst, 'reload schema'/);
});

test('every admin function is guarded server-side and revoked from anon', () => {
  const s4 = sqlOf('20261117_04'), s5 = sqlOf('20261117_05'), s3 = sqlOf('20261117_03');
  const all = s3 + s4 + s5;
  const names = [...all.matchAll(/create or replace function public\.(admin_[a-z_]+)\(/g)].map(m => m[1]);
  assert.ok(names.length >= 15, 'expected admin RPCs, got ' + names.length);
  for (const n of names) {
    const body = all.slice(all.indexOf(`function public.${n}(`)); const end = body.indexOf('end $$;');
    assert.match(body.slice(0, end), /is_super_admin\(\)|_admin_guard\(/, n + ' lacks server-side authorization');
    assert.match(all, new RegExp(`revoke all on function public\\.${n}\\(|'${n}\\(`), n + ' not revoked from anon');
  }
  for (const n of ['admin_save_plan', 'admin_assign_subscription', 'admin_extend_subscription', 'admin_set_subscription_active', 'admin_set_access', 'admin_set_enforcement', 'admin_grant_super_admin', 'admin_set_super_admin_active']) {
    const body = s5.slice(s5.indexOf(`function public.${n}(`)); assert.match(body.slice(0, body.indexOf('end $$;')), /_admin_audit\(/, n + ' not audited');
  }
});

test('super admin table cannot be written by ordinary users and audit log is append-only', () => {
  const s3 = sqlOf('20261117_03').toLowerCase(), s4 = sqlOf('20261117_04').toLowerCase();
  assert.match(s3, /revoke all on public\.super_admins from anon, authenticated, public/);
  assert.match(s3, /grant select on public\.super_admins to authenticated/);
  assert.doesNotMatch(s3, /create policy [^;]*(for insert|for update|for delete|for all)/);
  assert.match(s4, /before update or delete on public\.super_admin_activity/);
  assert.doesNotMatch(s4, /gateway_order_id'|gateway_payment_id'/);       // not exposed through admin RPC output
});

test('stage 6 guard is additive (triggers + restrictive policies only)', () => {
  const sql = sqlOf('20261117_06').toLowerCase();
  assert.match(sql, /as restrictive for select/);
  assert.match(sql, /before insert or update or delete/);
  assert.match(sql, /if auth\.uid\(\) is null[^;]*return 'normal'/);
});

test('diagnostics are read-only', () => {
  const sql = read('supabase/diagnostics/00_readonly_diagnostics.sql').toLowerCase().replace(/--[^\n]*/g, '');
  assert.doesNotMatch(sql, /\b(insert|update|delete|drop|alter|truncate|grant|revoke)\b\s/);
  assert.doesNotMatch(sql, /\bcreate\s+(table|function|policy|index|trigger)/);
});

/* ---------- frontend behaviour ---------- */
test('login is not blocked: no subscription + enforcement off => normal, writable', async () => {
  const C = loadCloud(async () => ({ data: { status: 'unsubscribed', access_mode: 'normal', enforced: false }, error: null }));
  C.role = 'owner'; await C.refreshSubscriptionStatus();
  assert.equal(C.accessBlocked(), false); assert.equal(C.canWrite(), true);
});

test('missing subscription RPC (schema-cache error) does not break login', async () => {
  const C = loadCloud(async () => ({ data: null, error: { code: 'PGRST202', message: 'Could not find the function public.owner_subscription_status(p_business_id) in the schema cache' } }));
  C.role = 'owner'; const s = await C.refreshSubscriptionStatus();
  assert.equal(s.backend_missing, true); assert.equal(C.accessBlocked(), false); assert.equal(C.canWrite(), true);
});

test('owner uses owner_subscription_status; manager and cashier use current_subscription', async () => {
  const calls = [];
  for (const role of ['owner', 'manager', 'cashier']) {
    const C = loadCloud(async (name, args) => { calls.push([role, name, args.p_business_id]); return { data: role === 'owner' ? { status: 'active', access_mode: 'normal' } : [{ status: 'active', access_mode: 'normal' }], error: null }; });
    C.role = role; const s = await C.refreshSubscriptionStatus(); assert.equal(s.status, 'active');
  }
  assert.deepEqual(calls.map(c => c[1]), ['owner_subscription_status', 'current_subscription', 'current_subscription']);
  assert.ok(calls.every(c => c[2] === 'b1'));
});

test('access modes: active/grace normal, read_only writable=false, blocked/suspended blocked', async () => {
  const cases = [['active', 'normal', true, false], ['grace', 'normal', true, false], ['expired', 'read_only', false, false], ['suspended', 'blocked', false, true], ['unsubscribed', 'blocked', false, true]];
  for (const [status, mode, canWrite, blocked] of cases) {
    const C = loadCloud(async () => ({ data: { status, access_mode: mode, enforced: true }, error: null }));
    C.role = 'owner'; await C.refreshSubscriptionStatus();
    assert.equal(C.canWrite(), canWrite, status); assert.equal(C.accessBlocked(), blocked, status);
  }
});

test('inactive / removed membership (empty current_subscription result) is rejected for staff', async () => {
  for (const role of ['manager', 'cashier']) {
    const C = loadCloud(async () => ({ data: [], error: null })); C.role = role;
    await assert.rejects(() => C.refreshSubscriptionStatus(), /inactive/i);
  }
});

test('Super Admin visibility comes only from the server rpc result', async () => {
  for (const [label, rpc, expected] of [['admin', { data: true, error: null }, true], ['owner', { data: false, error: null }, false], ['manager', { data: false, error: null }, false], ['cashier', { data: false, error: null }, false],
    ['missing fn', { data: null, error: { message: 'schema cache' } }, false], ['truthy non-boolean', { data: 'true', error: null }, false]]) {
    const C = loadCloud(async name => { assert.equal(name, 'is_super_admin'); return rpc; });
    assert.equal(await C.checkSuperAdmin(), expected, label); assert.equal(C.isSuperAdmin, expected, label);
  }
  const app = read('js/app.js'), html = read('index.html');
  assert.match(app, /button\.hidden = !Cloud\.isSuperAdmin/);
  assert.match(html, /id="super-admin-entry"[^>]*\bhidden\b/);
  const sa = read('js/super-admin.js') + read('js/app.js') + read('js/cloud.js');
  assert.doesNotMatch(sa, /localStorage[^;\n]*(admin|role)/i);
  assert.doesNotMatch(sa, /@[a-z0-9-]+\.(com|in|org|net)\b[^'"`]*===/i);
});

test('Super Admin page performs writes only through RPCs', () => {
  const js = read('js/super-admin.js');
  assert.doesNotMatch(js, /\.from\('[a-z_]+'\)\.(insert|update|delete|upsert)/);
  for (const rpc of ['admin_dashboard', 'admin_businesses', 'admin_business_detail', 'admin_users', 'admin_payments', 'admin_activity', 'admin_save_plan', 'admin_assign_subscription', 'admin_extend_subscription', 'admin_set_subscription_active', 'admin_set_access', 'admin_set_enforcement'])
    assert.match(js, new RegExp(rpc));
});

/* ---------- product cost security ---------- */
test('no frontend query selects * from products and the explicit column list excludes purchase_price', () => {
  for (const f of fs.readdirSync(path.join(root, 'js')).filter(f => f.endsWith('.js'))) {
    const src = read('js/' + f);
    assert.doesNotMatch(src, /from\('products'\)\s*\.select\('\*'\)/, f);
    assert.doesNotMatch(src, /from\('products'\)\s*\n\s*\.select\('\*'\)/, f);
  }
  const cloud = read('js/cloud.js');
  for (const m of cloud.matchAll(/from\('products'\)[\s\S]{0,40}?\.select\('([^']+)'\)/g)) assert.doesNotMatch(m[1], /purchase_price|\*/);
  assert.equal((cloud.match(/get_business_product_costs/g) || []).length, 2);
  assert.equal((cloud.match(/\['owner','manager'\]\.includes\(this\.role\)/g) || []).length >= 2, true);
});

/* ---------- web / Electron / Android consistency ---------- */
test('root, www and Android bundles are identical for shared files', () => {
  const shared = ['index.html', 'super-admin.html', ...['css', 'js'].flatMap(d => fs.readdirSync(path.join(root, d)).filter(f => fs.statSync(path.join(root, d, f)).isFile()).map(f => `${d}/${f}`))];
  for (const f of shared) {
    const a = read(f);
    assert.equal(read('www/' + f), a, 'www/' + f);
    assert.equal(read('android/app/src/main/assets/public/' + f), a, 'android ' + f);
  }
  assert.match(read('electron/main.cjs'), /'super-admin\.html'/);
  assert.match(read('package.json'), /"files"[\s\S]*super-admin\.html/);
});
