/* Regression tests: sidebar + navigation access by role.
   Employee (cashier): Notifications and Subscription hidden and blocked; AI Assistant fully available.
   Owner and Admin (manager role): existing permissions unchanged. */
const test=require('node:test');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict');
const root=path.join(__dirname,'..');
const read=f=>fs.readFileSync(path.join(root,f),'utf8');
const appSrc=read('js/app.js'), asstSrc=read('js/assistant.js');

const VIEWS=['dashboard','pos','reports','customers','products','stocks','barcode-generator','operations','subscription','notifications','assistant','settings'];
function item(view){return {dataset:{view},hidden:false,style:{display:''},classList:{toggle(){}}};}

function boot(cloud,{history}={}){
  const calls=[],toasts=[],replaced=[];
  const items=VIEWS.map(item);
  // Minimal selector support: '.nav-item' or '.nav-item[data-view="x"], ...'
  const sel=s=>{const m=[...s.matchAll(/data-view="([^"]+)"/g)].map(x=>x[1]); return m.length?items.filter(i=>m.includes(i.dataset.view)):items;};
  const render=name=>({render:()=>calls.push(name)});
  const ctx={
    Cloud:{accessBlocked:()=>false,...cloud},
    Utils:{toast:(m)=>toasts.push(m)},
    window:{location:{hash:''},addEventListener(){},matchMedia:()=>({matches:false})},
    document:{querySelectorAll:sel,getElementById:()=>null,addEventListener(){},body:{classList:{toggle(){}}}},
    Reports:render('reports'),Dashboard:render('dashboard'),Customers:render('customers'),Products:render('products'),
    Stocks:render('stocks'),BarcodeGenerator:render('barcode-generator'),Operations:render('operations'),
    Settings:render('settings'),Subscription:render('subscription'),
    Notifications:{renderPage:()=>calls.push('notifications')},
    Assistant:{renderPage:()=>calls.push('assistant'),syncWidgetForView(){}},
    POS:{render:()=>calls.push('pos'),showOpenBills(){},stopScanner(){}},console
  };
  if(history) ctx.window.history={replaceState:(s,t,u)=>replaced.push(u)};
  const App=vm.runInNewContext(appSrc+'\nApp;',ctx);
  App.updateHeader=()=>{};App.updateStorageStatus=()=>{};
  return {App,calls,toasts,items,ctx,replaced,get:v=>items.find(i=>i.dataset.view===v)};
}
const visible=i=>!i.hidden&&i.style.display!=='none';

const emp={user:{id:'e'},role:'cashier'}, own={user:{id:'o'},role:'owner'}, adm={user:{id:'m'},role:'manager'}, local={user:null,role:null};
const KEPT=['dashboard','pos','reports','customers','products','stocks','barcode-generator','operations'];

/* ---------------- Employee ---------------- */
test('employee sidebar: Notifications and Subscription hidden, AI Assistant and all other listed items visible', () => {
  const e=boot(emp); e.App.applyRoleNavigation();
  assert.equal(visible(e.get('notifications')),false,'Notifications hidden');
  assert.equal(visible(e.get('subscription')),false,'Subscription hidden');
  assert.equal(visible(e.get('assistant')),true,'AI Assistant visible');
  for(const v of KEPT) assert.equal(visible(e.get(v)),true,v+' must stay visible');
  assert.equal(visible(e.get('settings')),false,'Settings stays hidden for employees (unchanged)');
});

test('employee can open AI Assistant by click, command palette, #assistant URL and history', () => {
  let e=boot(emp); e.App.navigate('assistant'); assert.deepEqual(e.calls,['assistant']); assert.equal(e.toasts.length,0); assert.equal(e.App.currentView,'assistant');
  e=boot(emp); e.App.command('assistant'); assert.deepEqual(e.calls,['assistant']); assert.equal(e.toasts.length,0);
  e=boot(emp); e.App.navigate('assistant',null,false); assert.deepEqual(e.calls,['assistant']); assert.equal(e.toasts.length,0);   // hashchange / back-forward path
});

test('employee keeps every other permitted page', () => {
  for(const v of KEPT){
    const e=boot(emp); e.App.navigate(v,null,false);
    assert.deepEqual(e.calls,[v],v+' still renders for employee'); assert.equal(e.toasts.length,0,v+' shows no restriction message');
  }
  const e=boot(emp); e.App.navigate('settings'); assert.deepEqual(e.calls,['dashboard']);   // pre-existing Settings block unchanged
});

test('employee is blocked from Notifications and Subscription: navigation, command palette, direct URL, history', () => {
  for(const v of ['notifications','subscription']){
    // in-app navigation (sidebar click / "View all" button)
    let e=boot(emp); e.App.navigate(v);
    assert.deepEqual(e.calls,['dashboard'],v+' must not render'); assert.equal(e.App.currentView,'dashboard');
    assert.ok(/Access restricted/.test(e.toasts[0]),'restriction message shown');
    assert.equal(e.ctx.window.location.hash,'dashboard','hash corrected (no history API available)');
    // command palette
    e=boot(emp); e.App.command(v); assert.deepEqual(e.calls,['dashboard']);
    // direct URL / back-forward (hashchange handler calls navigate with updateHash=false)
    e=boot(emp); e.App.navigate(v,null,false); assert.deepEqual(e.calls,['dashboard']); assert.equal(e.ctx.window.location.hash,'dashboard');
    // hash with a parameter, e.g. #notifications:42
    e=boot(emp); e.App.navigate(v+':42',null,false); assert.deepEqual(e.calls,['dashboard']); assert.equal(e.App.currentView,'dashboard');
    // with history.replaceState: blocked hash is REPLACED (no new history entry, so Back cannot loop)
    e=boot(emp,{history:true}); e.App.navigate(v,null,false);
    assert.deepEqual(e.calls,['dashboard']); assert.deepEqual(e.replaced,['#dashboard']); assert.equal(e.ctx.window.location.hash,'','hash not pushed');
  }
});

/* ---------------- Owner ---------------- */
test('owner keeps Notifications, Subscription and AI Assistant, sidebar and navigation', () => {
  const o=boot(own); o.App.applyRoleNavigation();
  for(const v of ['notifications','subscription','assistant',...KEPT,'settings']) assert.equal(visible(o.get(v)),true,'owner sees '+v);
  for(const v of ['notifications','subscription','assistant']){
    const e=boot(own); e.App.navigate(v); assert.deepEqual(e.calls,[v],'owner can open '+v); assert.equal(e.toasts.length,0);
    const d=boot(own); d.App.navigate(v,null,false); assert.deepEqual(d.calls,[v]);
  }
});

/* ---------------- Admin (manager role) ---------------- */
test('admin (manager) permissions are unchanged: owner-only flags kept, AI Assistant available, no new app-level block', () => {
  const m=boot(adm); m.App.applyRoleNavigation();
  assert.equal(m.get('notifications').hidden,true);     // existing owner-only flag
  assert.equal(m.get('subscription').hidden,true);      // existing owner-only flag
  assert.notEqual(m.get('notifications').style.display,'none'); // nothing new added for non-employees
  assert.notEqual(m.get('subscription').style.display,'none');
  assert.equal(visible(m.get('assistant')),true);
  assert.equal(visible(m.get('settings')),true);
  for(const v of KEPT) assert.equal(visible(m.get(v)),true);
  let e=boot(adm); e.App.navigate('assistant'); assert.deepEqual(e.calls,['assistant']); assert.equal(e.toasts.length,0);
  // The employee guard must not intercept managers (Subscription/Notifications keep their own owner-only checks in their render()).
  for(const v of ['notifications','subscription']){ e=boot(adm); e.App.navigate(v); assert.deepEqual(e.calls,[v]); assert.equal(e.toasts.length,0); }
});

test('local mode (no signed-in user) keeps AI Assistant visible and gets no employee restriction', () => {
  const l=boot(local); l.App.applyRoleNavigation();
  assert.equal(visible(l.get('assistant')),true);
  const e=boot(local); e.App.navigate('assistant'); assert.deepEqual(e.calls,['assistant']);
});

/* ---------------- Account switching ---------------- */
test('switching between employee, owner and admin on the same page updates the sidebar each time', () => {
  const s=boot(emp); const C=s.ctx.Cloud;
  s.App.applyRoleNavigation();
  assert.equal(visible(s.get('notifications')),false); assert.equal(visible(s.get('subscription')),false); assert.equal(visible(s.get('assistant')),true);
  C.user={id:'o'}; C.role='owner'; s.App.applyRoleNavigation();                      // employee -> owner
  for(const v of ['notifications','subscription','assistant','settings']) assert.equal(visible(s.get(v)),true,'owner: '+v);
  C.user={id:'e'}; C.role='cashier'; s.App.applyRoleNavigation();                    // owner -> employee
  assert.equal(visible(s.get('notifications')),false); assert.equal(visible(s.get('subscription')),false); assert.equal(visible(s.get('assistant')),true); assert.equal(visible(s.get('settings')),false);
  C.user={id:'m'}; C.role='manager'; s.App.applyRoleNavigation();                    // employee -> admin
  assert.notEqual(s.get('notifications').style.display,'none'); assert.notEqual(s.get('subscription').style.display,'none');
  assert.equal(visible(s.get('assistant')),true); assert.equal(visible(s.get('settings')),true);
  // access control follows the live role too
  C.user={id:'e'}; C.role='cashier'; s.calls.length=0; s.App.navigate('subscription'); assert.deepEqual(s.calls,['dashboard']);
  C.user={id:'o'}; C.role='owner'; s.calls.length=0; s.App.navigate('subscription'); assert.deepEqual(s.calls,['subscription']);
});

/* ---------------- AI Assistant widget (floating chat button) ---------------- */
function widgetEnv(cloud,existing){
  const removed=[],mounted=[];
  const w={remove(){removed.push(1)}};
  const ctx={Cloud:cloud,Utils:{escapeHtml:String},Icons:{renderAll(){}},App:{currentView:'dashboard'},
    window:{},sessionStorage:{getItem:()=>null,setItem(){}},
    document:{getElementById:id=>id==='eb-ai-widget'&&existing?w:null,body:{classList:{remove(){},toggle(){},appendChild(){}},appendChild(){mounted.push(1)}},createElement:()=>({innerHTML:'',id:'',className:'',querySelector:()=>null,addEventListener(){}})},console};
  const A=vm.runInNewContext(asstSrc+'\nAssistant;',ctx); A.mountWidget=()=>mounted.push('mount'); A.bind=()=>{};
  return {A,removed,mounted};
}
test('AI Assistant floating chat button is mounted for employee, owner, admin and local mode', () => {
  for(const [name,c] of [['employee',emp],['owner',own],['admin',adm],['local',local]]){
    const w=widgetEnv(c,false); w.A.init();
    assert.ok(w.mounted.includes('mount'),name+': widget mounted');
  }
});
test('AI Assistant widget is never removed for any role (including a stale widget from a previous sign-in)', () => {
  for(const c of [emp,own,adm,local]){ const w=widgetEnv(c,true); w.A.init(); assert.equal(w.removed.length,0); }
});
test('AI Assistant has no employee gating and the employee conversation is still scoped per user/business', () => {
  assert.ok(!/isEmployee/.test(asstSrc),'no employee-only gate left in assistant.js');
  const a=widgetEnv(emp,false).A, b=widgetEnv({user:{id:'e2'},role:'cashier'},false).A;
  assert.notEqual(a.storageKey(),b.storageKey());
  assert.equal(a.currentRole(),'cashier'); assert.equal(a.roleLabel(),'Employee');
  assert.equal(a.isManager(),false);   // employees get the employee suggestion list, owners/managers the full one
  assert.equal(widgetEnv(adm,false).A.isManager(),true);
});

/* ---------------- Markup + copies ---------------- */
test('sidebar markup: AI Assistant item is not hidden by default; Notifications and Subscription start hidden', () => {
  const html=read('index.html');
  const tag=v=>html.match(new RegExp('<div class="nav-item"[^>]*data-view="'+v+'"[^>]*>'))[0];
  assert.ok(!/\shidden\b/.test(tag('assistant')));
  assert.ok(/\shidden\b/.test(tag('notifications'))); assert.ok(/\shidden\b/.test(tag('subscription')));
});
test('root, www and Android copies of app.js, assistant.js and index.html are in sync', () => {
  for(const f of ['js/app.js','js/assistant.js','index.html']){
    const base=read(f);
    assert.equal(read('www/'+f),base,'www/'+f);
    assert.equal(read('android/app/src/main/assets/public/'+f),base,'android '+f);
  }
});
