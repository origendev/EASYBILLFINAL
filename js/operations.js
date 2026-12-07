/* EasyBILL operations workspace: suppliers, purchasing, returns, shifts, audit, loyalty, imports and offline queue. */
const Operations = {
  currentTab: 'overview',
  collections: ['suppliers','purchases','returns','shifts','audit','loyalty','offline_outbox'],
  cloudAuditFailureToastAt: 0,
  /* ---- Unfinished-work drafts -------------------------------------------------
     Every tab is re-rendered from scratch by show(), which used to discard typed values.
     Drafts are kept ONLY in memory (never localStorage, never Supabase, never logged),
     separate from saved business records, and are cleared after the matching Save/Submit succeeds.
     Password-type fields and any field named like a password/secret are never captured. */
  drafts: {},
  draftOwner: null,
  draftSensitive(el) { const t = String(el.type || '').toLowerCase(); return ['password','file','button','submit','reset','image','hidden'].includes(t) || /pass(word|code)?|pwd|secret|token/i.test(el.name || el.id || ''); },
  draftDirty(el) {
    const t = String(el.type || '').toLowerCase();
    if (t === 'checkbox' || t === 'radio') return el.checked !== el.defaultChecked;
    if (el.tagName === 'SELECT') { const init = Array.from(el.options).findIndex(o => o.defaultSelected); return el.selectedIndex !== (init < 0 ? 0 : init); }
    return el.value !== el.defaultValue;
  },
  draftFormKey(form, tab) { const base = form.getAttribute('onsubmit') || form.id || 'form'; return tab === 'suppliers' ? `${base}:${this.editingSupplierId || 'new'}` : base; },
  captureDraft() {
    const panel = document.getElementById('ops-panel'); const tab = panel?.dataset?.tab; if (!panel || !tab) return;
    const draft = { forms: {}, loose: {} };
    panel.querySelectorAll('form').forEach(form => {
      const fd = { fields: [] }, seen = {}; let dirty = false;
      Array.from(form.elements).forEach(el => {
        if (!el.name || el.closest('.purchase-line') || this.draftSensitive(el)) return;
        const occ = seen[el.name] = (seen[el.name] ?? -1) + 1;
        if (this.draftDirty(el)) dirty = true;
        fd.fields.push({ name: el.name, type: el.type, value: el.value, checked: !!el.checked, occ });
      });
      const lines = form.querySelector('#purchase-lines');
      if (lines) {
        const names = ['productId','quantity','unitCost','batchNumber','expiryDate'];
        fd.lines = Array.from(lines.querySelectorAll('.purchase-line'), line => Object.fromEntries(names.map(n => [n, line.querySelector(`[name="${n}"]`)?.value || ''])));
        if (fd.lines.length !== 1 || fd.lines.some(l => names.some(n => l[n] !== ''))) dirty = true;
        const entry = form.querySelector('#purchase-supplier-entry'); fd.supplierEntryOpen = !!entry && !entry.hidden; if (fd.supplierEntryOpen) dirty = true;
      }
      form.querySelectorAll('input[id],select[id],textarea[id]').forEach(el => { if (!el.getAttribute('name') && !this.draftSensitive(el) && this.draftDirty(el)) dirty = true; });
      if (dirty) draft.forms[this.draftFormKey(form, tab)] = fd;
    });
    panel.querySelectorAll('input[id],select[id],textarea[id]').forEach(el => {
      if (el.getAttribute('name') || this.draftSensitive(el) || !this.draftDirty(el)) return;
      draft.loose[el.id] = (el.type === 'checkbox' || el.type === 'radio') ? { checked: el.checked } : { value: el.value };
    });
    const preview = panel.querySelector('#ops-import-preview');
    if (preview && preview.innerHTML.trim()) draft.data = { html: preview.innerHTML, status: panel.querySelector('#ops-import-status')?.textContent || '' };
    if (Object.keys(draft.forms).length || Object.keys(draft.loose).length || draft.data) this.drafts[tab] = draft; else delete this.drafts[tab];
  },
  restoreForm(form, fd) {
    const named = name => Array.from(form.elements).filter(el => el.name === name && !el.closest('.purchase-line'));
    if ((form.getAttribute('onsubmit') || '').includes('addReturn')) {
      const inv = form.elements.invoiceNumber, find = k => fd.fields.find(x => x.name === k), invField = find('invoiceNumber'), productField = find('productName');
      if (inv && invField) {
        inv.value = invField.value; this.updateReturnProducts(inv);
        const select = form.elements.productName;
        if (select && productField && Array.from(select.options).some(o => o.value === productField.value)) { select.value = productField.value; this.updateReturnDetails(select); }
      }
    }
    fd.fields.forEach(f => {
      const els = named(f.name); if (!els.length) return;
      if (f.type === 'radio') { const r = els.find(el => el.value === f.value); if (r && f.checked) r.checked = true; return; }
      const el = els[f.occ || 0]; if (!el) return;
      if (f.type === 'checkbox') { el.checked = f.checked; return; }
      if (el.tagName === 'SELECT' && !Array.from(el.options).some(o => o.value === f.value)) return;
      el.value = f.value;
    });
    if (fd.lines) {
      const container = form.querySelector('#purchase-lines');
      if (container && fd.lines.length) {
        const products = this.all('products'); container.innerHTML = '';
        fd.lines.forEach(l => {
          container.insertAdjacentHTML('beforeend', this.purchaseLineMarkup(products)); const line = container.lastElementChild;
          Object.entries(l).forEach(([n, v]) => { const el = line.querySelector(`[name="${n}"]`); if (!el) return; if (el.tagName === 'SELECT' && v && !Array.from(el.options).some(o => o.value === v)) return; el.value = v; });
        });
      }
      const entry = form.querySelector('#purchase-supplier-entry'); if (entry) entry.hidden = !fd.supplierEntryOpen;
    }
  },
  restoreDraft(tab, panel) {
    const d = this.drafts[tab]; if (!d) return;
    panel.querySelectorAll('form').forEach(form => { const fd = d.forms[this.draftFormKey(form, tab)]; if (fd) this.restoreForm(form, fd); });
    Object.entries(d.loose || {}).forEach(([id, s]) => { const el = panel.querySelector(`#${CSS.escape(id)}`); if (!el) return; if ('checked' in s) el.checked = s.checked; else if (el.tagName !== 'SELECT' || Array.from(el.options).some(o => o.value === s.value)) el.value = s.value; });
    if (d.data) { const p = panel.querySelector('#ops-import-preview'), st = panel.querySelector('#ops-import-status'); if (p) p.innerHTML = d.data.html; if (st) st.textContent = d.data.status; }
  },
  clearDraft(tab, formPrefix) {
    const d = this.drafts[tab]; if (!d) return;
    if (!formPrefix) { delete this.drafts[tab]; return; }
    Object.keys(d.forms).filter(k => k.startsWith(formPrefix)).forEach(k => delete d.forms[k]);
    if (tab === 'data') delete d.data;
    if (!Object.keys(d.forms).length && !Object.keys(d.loose).length && !d.data) delete this.drafts[tab];
  },
  draftFocusInfo(panel, tab) {
    const el = document.activeElement;
    if (!el || !panel.contains(el) || panel.dataset.tab !== tab || !/^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName) || el.closest('.purchase-line') || this.draftSensitive(el)) return null;
    let sel = null; try { sel = [el.selectionStart, el.selectionEnd]; } catch (_) {}
    if (el.id) return { id: el.id, sel };
    if (el.form && el.name) { const same = Array.from(el.form.elements).filter(x => x.name === el.name); return { formKey: this.draftFormKey(el.form, tab), name: el.name, occ: same.indexOf(el), sel }; }
    return null;
  },
  restoreFocus(panel, tab, info) {
    if (!info) return;
    let el = null;
    if (info.id) el = panel.querySelector(`#${CSS.escape(info.id)}`);
    else { const form = Array.from(panel.querySelectorAll('form')).find(f => this.draftFormKey(f, tab) === info.formKey); el = form ? Array.from(form.elements).filter(x => x.name === info.name)[info.occ || 0] : null; }
    if (!el || el.disabled) return;
    el.focus(); if (info.sel && info.sel[0] != null) { try { el.setSelectionRange(info.sel[0], info.sel[1]); } catch (_) {} }
  },
  id() { return (globalThis.crypto?.randomUUID?.() || `eb-${Date.now()}-${Math.random().toString(16).slice(2)}`); },
  all(key) { return Storage.getAll(key); },
  money(n) { return Utils.formatCurrency(Number(n) || 0); },
  esc(s) { return Utils.escapeHtml(String(s ?? '')); },
  supplierCompanyColumnMissing(error) { const message=String(error?.message||'').toLowerCase(); return message.includes('company_name') && (message.includes('schema cache') || message.includes('column')); },
  supplierCloudError(action,error) { return this.supplierCompanyColumnMissing(error) ? `Supplier ${action} failed: the Supabase suppliers.company_name column is missing. Apply supabase/migrations/20261019_supplier_company_name.sql in your Supabase SQL editor, then retry.` : `Supplier ${action} failed: ${error.message}`; },
  dt(s){ if(typeof s!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s)) return s; const d=new Date(s); return isNaN(d)?s:d.toLocaleString('en-IN',{day:'2-digit',month:'short',year:'numeric',hour:'numeric',minute:'2-digit',hour12:true}); },
  audit(action, targetType, targetId, reason = '', details = {}) {
    const rows = this.all('audit');
    const event = { id: this.id(), action, targetType, targetId: String(targetId || ''), reason, details, userId: Cloud.user?.id || 'local-user', role: Cloud.role || 'local-owner', createdAt: new Date().toISOString() };
    rows.unshift(event); Storage.replaceLocal('audit', rows.slice(0, 5000));
    const rpcLoggedActions = ['purchase.receive', 'return.record', 'return.refund_confirmed', 'shift.close'];
    if (Cloud.user && Cloud.client && Cloud.businessId && !rpcLoggedActions.includes(action)) {
      Cloud.client.from('audit_logs')
        .insert({business_id:Cloud.businessId,actor_id:Cloud.user.id,actor_role:Cloud.role,action,target_type:targetType,target_id:String(targetId||''),reason:reason||null,details:details||{}})
        .then(({error}) => {
          if (error) this.warnCloudAuditFailure(error);
        })
        .catch(error => this.warnCloudAuditFailure(error));
    }
  },
  warnCloudAuditFailure(error) {
    console.warn('Cloud audit log could not be written:', error?.message || error);
    const now = Date.now();
    if (now - this.cloudAuditFailureToastAt >= 60_000) {
      this.cloudAuditFailureToastAt = now;
      Utils.toast('Activity event saved on this device only; cloud write failed.', 'warning');
    }
  },
  // Inline per-return UI state for "Confirm refund": { busy: boolean, error: string }. Survives re-renders while a request is in flight.
  returnUi: {},
  returnActionMarkup(id) {
    const busy = this.returnUi[id]?.busy === true;
    return `<button type="button" class="btn btn-secondary return-status-action${busy ? ' is-loading' : ''}" ${busy ? 'disabled aria-busy="true"' : ''} onclick="Operations.confirmReturnRefund('${this.esc(id)}')">${busy ? 'Confirming…' : 'Confirm refund'}</button>`;
  },
  returnErrorMarkup(id) {
    const ui = this.returnUi[id] || {};
    if (ui.error) return `<small class="return-inline-error" role="alert">${this.esc(ui.error)}</small>`;
    return ui.success ? `<small class="return-inline-success" role="status">${this.esc(ui.success)}</small>` : '';
  },
  // The original (pre-20261118_03) database function answers every non-owner/manager with exactly this text.
  returnConfirmErrorMessage(err) {
    const text = String(err?.message || '').trim();
    if (Cloud.role === 'cashier' && /^Manager permission required$/i.test(text)) return 'Refund confirmation failed: the database has not been updated to let employees confirm refunds yet. Ask the owner to apply migration 20261118_03_employee_return_confirmation.sql in Supabase.';
    return `Refund confirmation failed: ${text || 'please try again.'}`;
  },
  setReturnUi(id, state) { if (state) this.returnUi[id] = state; else delete this.returnUi[id]; if (this.currentTab === 'returns') this.show('returns'); },
  requireReturnConfirmer() {
    if (Cloud.user && !['owner','manager','cashier'].includes(Cloud.role)) { Utils.toast('You do not have permission to confirm returns.', 'error'); return false; }
    return true;
  },
  requireManager() {
    if (Cloud.user && !['owner','manager'].includes(Cloud.role)) { Utils.toast('This action requires owner or manager permission.', 'error'); return false; }
    return true;
  },
  shiftCloseCloudError(error) {
    const message = String(error?.message || '');
    if (error?.code === 'PGRST202' || (/close_cashier_shift/i.test(message) && /(schema cache|could not find)/i.test(message))) {
      return 'Shift close needs a Supabase update. Run supabase/migrations/20261022_auto_shift_payment_totals.sql in the SQL Editor for this project, then reload the app and try again. If already applied, confirm this app is connected to that Supabase project.';
    }
    return `Shift close was not saved to cloud: ${message}`;
  },
  getShiftPaymentTotals(shiftId) {
    const totals = { cash: 0, upi: 0, card: 0 };
    if (!shiftId) return totals;
    const methods = { cash: 'cash', upi: 'upi', gpay: 'upi', google_pay: 'upi', card: 'card' };
    this.all('invoices')
      .filter(invoice => String(invoice.shiftId || '') === String(shiftId) && ['paid', 'complete'].includes(String(invoice.status || '').toLowerCase()))
      .forEach(invoice => {
        const payments = Array.isArray(invoice.payments) ? invoice.payments : [];
        const allocations = payments.length
          ? payments.filter(payment => ['recorded', 'confirmed', ''].includes(String(payment.status || 'recorded').toLowerCase()))
          : [{ method: invoice.paymentMethod, amount: invoice.grandTotal ?? invoice.total }];
        allocations.forEach(payment => {
          const method = String(payment.method || '').trim().toLowerCase().replace(/[ -]+/g, '_');
          const key = methods[method];
          const amount = Number(payment.amount);
          if (key && Number.isFinite(amount) && amount > 0) totals[key] += amount;
        });
      });
    return Object.fromEntries(Object.entries(totals).map(([method, amount]) => [method, Number(amount.toFixed(2))]));
  },
  getShiftExpectedAmount(shift) {
    const totals = this.getShiftPaymentTotals(shift.id);
    const received = ['cashReceived', 'gpayReceived', 'cardReceived'].map((key, index) => {
      const value = shift[key];
      if (value !== undefined && value !== null && value !== '') return Number(value) || 0;
      return [totals.cash, totals.upi, totals.card][index];
    });
    const movements = this.all('cashMovements').filter(movement => movement.shiftId === shift.id);
    const cashIn = movements.filter(movement => movement.direction === 'in').reduce((sum, movement) => sum + (Number(movement.amount) || 0), 0);
    const cashOut = movements.filter(movement => movement.direction === 'out').reduce((sum, movement) => sum + (Number(movement.amount) || 0), 0);
    return Number((Number(shift.openingCash || 0) + received.reduce((sum, amount) => sum + amount, 0) + cashIn - cashOut).toFixed(2));
  },
  getShiftDifferenceAmount(shift) {
    if (shift.closingCash === undefined || shift.closingCash === null || shift.closingCash === '') return null;
    return Number((this.getShiftExpectedAmount(shift) - Number(shift.closingCash)).toFixed(2));
  },
  getShiftCashMovementSummary(shiftId) {
    const movements = this.all('cashMovements')
      .filter(movement => movement.shiftId === shiftId)
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    const cashIn = movements
      .filter(movement => movement.direction === 'in')
      .reduce((sum, movement) => sum + (Number(movement.amount) || 0), 0);
    const cashOut = movements
      .filter(movement => movement.direction === 'out')
      .reduce((sum, movement) => sum + (Number(movement.amount) || 0), 0);
    return {
      movements,
      cashIn: Number(cashIn.toFixed(2)),
      cashOut: Number(cashOut.toFixed(2)),
      total: Number((cashIn + cashOut).toFixed(2))
    };
  },
  showShiftCashMovements(shiftId) {
    const overlay = document.getElementById('modal-overlay');
    if (!overlay) return;
    const shift = this.all('shifts').find(item => item.id === shiftId);
    const { movements, cashIn, cashOut } = this.getShiftCashMovementSummary(shiftId);
    const rows = movements.length
      ? movements.map(movement => `<tr><td>${this.esc(movement.direction === 'in' ? 'Cash in' : 'Cash out')}</td><td>${this.money(movement.amount)}</td><td>${this.esc(movement.reason || '—')}</td><td>${this.esc(this.dt(movement.createdAt || '—'))}</td></tr>`).join('')
      : '<tr><td colspan="4">No cash movements recorded for this shift.</td></tr>';
    overlay.innerHTML = `<div class="modal shift-cash-movement-modal" role="dialog" aria-modal="true" aria-labelledby="shift-cash-movement-title"><div class="modal-header"><div><h3 class="modal-title" id="shift-cash-movement-title">Cash movement history</h3><p class="modal-kicker">${this.esc(shift?.cashier || 'Cashier')} · ${this.esc(shift?.terminal || 'Terminal')}</p></div><button class="modal-close" type="button" onclick="Operations.closeShiftCashMovements()" aria-label="Close cash movement history"><i data-lucide="x"></i></button></div><div class="modal-body"><div class="shift-movement-summary"><span>Cash in <strong>${this.money(cashIn)}</strong></span><span>Cash out <strong>${this.money(cashOut)}</strong></span></div><div class="ops-table-wrap"><table class="ops-table"><thead><tr><th>Movement</th><th>Amount</th><th>Reason</th><th>Date and time</th></tr></thead><tbody>${rows}</tbody></table></div></div></div>`;
    overlay.classList.add('active');
    Icons.renderAll();
    overlay.querySelector('.modal-close')?.focus();
  },
  closeShiftCashMovements() {
    const overlay = document.getElementById('modal-overlay');
    if (!overlay) return;
    overlay.classList.remove('active');
    overlay.replaceChildren();
  },
  render() {
    if (Cloud.user && !['owner','manager','cashier'].includes(Cloud.role)) { Utils.toast('No active business membership was found.','error'); return; }
    const root = document.getElementById('page-content'); if (!root) return;
    if (Cloud.user && Cloud.role === 'cashier' && ['staff','data','audit'].includes(this.currentTab)) this.currentTab = 'overview';
    const draftOwner = `${Cloud.user?.id || 'local'}:${Cloud.businessId || ''}`; if (this.draftOwner !== draftOwner) { this.drafts = {}; this.draftOwner = draftOwner; }
    const tabs = (Cloud.user && Cloud.role === 'cashier') ? [['overview','Overview'],['suppliers','Suppliers'],['purchases','Purchases'],['returns','Returns'],['shifts','Cashier shifts'],['loyalty','Loyalty']] : [['overview','Overview'],['suppliers','Suppliers'],['purchases','Purchases'],['returns','Returns'],['shifts','Cashier shifts'],['loyalty','Loyalty'],...(Cloud.user? [['staff','Staff access']] : []),['data','Import / Export'],['audit','Activity log']];
       root.innerHTML = `<section class="ops-workspace"><div class="ops-tabs">${tabs.map(([id,label])=>`<button class="btn ${this.currentTab===id?'btn-primary':'btn-secondary'}" data-tab="${id}" aria-pressed="${this.currentTab===id}" onclick="Operations.show('${id}')">${label}</button>`).join('')}</div><div id="ops-panel"></div></section>`;
    this.show(this.currentTab);
    if (Cloud.user) this.hydrateCloud().then(()=>this.show(this.currentTab)).catch(error=>console.warn('Operations data refresh failed:',error.message));
  },
  async hydrateCloud() {
    const manager=['owner','manager'].includes(Cloud.role);
    const {data: loyaltySettings,error: loyaltySettingsError}=await Cloud.client.from('loyalty_settings').select('*').eq('business_id',Cloud.businessId).maybeSingle();if(loyaltySettingsError)throw loyaltySettingsError;if(loyaltySettings)Storage.set('loyaltySettings',{earnRate:Number(loyaltySettings.earn_points_per_100),pointValue:Number(loyaltySettings.currency_per_point),minimumRedemptionPoints:Number(loyaltySettings.minimum_redemption_points)});
    const requests=[];
    if(manager) requests.push(['suppliers',Cloud.client.from('suppliers').select('*').eq('business_id',Cloud.businessId).order('created_at',{ascending:false})]);
    if(manager) requests.push(['purchases',Cloud.client.from('purchases').select('*,purchase_items(*)').eq('business_id',Cloud.businessId).order('created_at',{ascending:false})]);
    requests.push(['returns',Cloud.client.from('returns').select('*,return_items(*),invoices(invoice_number)').eq('business_id',Cloud.businessId).order('created_at',{ascending:false})]);
    requests.push(['shifts',Cloud.client.from('cashier_shifts').select('*').eq('business_id',Cloud.businessId).order('opened_at',{ascending:false})]);
    requests.push(['cashMovements',Cloud.client.from('cash_movements').select('*').eq('business_id',Cloud.businessId).order('created_at',{ascending:false})]);
    requests.push(['loyalty',Cloud.client.from('loyalty_ledger').select('*,customers(name)').eq('business_id',Cloud.businessId).order('created_at',{ascending:false})]);
    if(manager) requests.push(['staff',Cloud.client.from('business_members').select('user_id,role,is_active,created_at,profiles(name,email)').eq('business_id',Cloud.businessId).order('created_at',{ascending:false})]);
    if(manager) requests.push(['audit',Cloud.client.from('audit_logs').select('*').eq('business_id',Cloud.businessId).order('created_at',{ascending:false}).limit(500)]);
    for(const [key,promise] of requests){
      const {data,error}=await promise;if(error)throw error;
      const local=this.all(key).filter(r=>!r.cloudSynced);
      let mapped;
      if(key==='purchases'){
        mapped=(data||[]).flatMap(purchase=>{
          const supplierName=this.all('suppliers').find(s=>s.id===purchase.supplier_id)?.name||'Supplier';
          const items=purchase.purchase_items?.length?purchase.purchase_items:[{}];
          return items.map((item,index)=>({id:`${purchase.id}:${item.id||index}`,purchaseId:purchase.id,supplierId:purchase.supplier_id||'',supplierName,productId:item.product_id||'',productName:item.product_name||'Purchase',quantity:item.received_quantity||item.quantity||0,unitCost:item.unit_cost||0,reference:purchase.supplier_invoice_ref||'',batchNumber:item.batch_number||'',expiryDate:item.expiry_date||'',createdAt:purchase.created_at,status:purchase.status,cloudSynced:true}));
        });
      }else{
        mapped=(data||[]).map(r=>{
          if(key==='suppliers')return{id:r.id,companyName:r.company_name||'',name:r.name,phone:r.phone||'',email:r.email||'',gstin:(r.gstin||'').toUpperCase(),address:r.address||'',createdAt:r.created_at,cloudSynced:true};
          if(key==='returns'){const item=r.return_items?.[0]||{},invoice=this.all('invoices').find(entry=>entry.id===r.invoice_id),line=invoice?.items?.find(entry=>entry.id===item.invoice_item_id),amount=Number(r.refund_amount)||0,taxAmount=line&&Number(line.amount)>0?Number((amount*(Number(line.gstAmount)||0)/Number(line.amount)).toFixed(2)):null;return{id:r.id,invoiceId:r.invoice_id,invoiceItemId:item.invoice_item_id||'',productId:item.product_id||'',invoiceNumber:r.invoices?.invoice_number||r.invoice_id,productName:item.product_name||'Returned item',quantity:item.quantity||0,amount,taxAmount,method:r.refund_method||'',disposition:r.stock_disposition,reason:r.reason,status:r.status,createdAt:r.created_at,refundedAt:r.refunded_at||'',cloudSynced:true};}
          if(key==='shifts')return{id:r.id,terminal:r.terminal_id,cashier:r.opening_note||'-',openingCash:Number(r.opening_cash),closingCash:r.closing_cash==null?'':Number(r.closing_cash),expectedCash:r.expected_cash==null?'':Number(r.expected_cash),difference:r.difference==null?'':Number(r.difference),cashReceived:r.cash_received==null?'':Number(r.cash_received),gpayReceived:r.gpay_received==null?'':Number(r.gpay_received),cardReceived:r.card_received==null?'':Number(r.card_received),status:r.status,openedAt:r.opened_at,closedAt:r.closed_at,notes:r.closing_note||'',userId:r.cashier_id,cloudSynced:true};
          if(key==='cashMovements')return{id:r.id,shiftId:r.shift_id,direction:r.direction,amount:Number(r.amount),reason:r.reason,createdAt:r.created_at,createdBy:r.created_by,cloudSynced:true};
          if(key==='loyalty')return{id:r.id,customerId:r.customer_id,customerName:r.customers?.name||'Customer',points:r.points,reason:r.reason,createdAt:r.created_at,userId:r.created_by,cloudSynced:true};
          if(key==='staff')return{id:r.user_id,userId:r.user_id,role:r.role,is_active:r.is_active,name:r.profiles?.name||'',email:r.profiles?.email||'',createdAt:r.created_at,cloudSynced:true};
          return{id:r.id,action:r.action,targetType:r.target_type,targetId:r.target_id,reason:r.reason,details:r.details,userId:r.actor_id,role:r.actor_role,createdAt:r.created_at,cloudSynced:true};
        });
      }
      Storage.replaceLocal(key,[...local,...mapped]);
    }
  },
  // ---- Returns: keep the invoice list current ----
  // Rebuilds only the invoice suggestions (never the whole form), so typed values and focus are kept.
  refreshReturnInvoiceOptions() {
    if (this.currentTab !== 'returns') return;
    const list = document.getElementById('return-invoice-suggestions');
    if (!list) return;
    const seen = new Set(), fragment = document.createDocumentFragment();
    Utils.sortInvoicesNewestFirst(this.all('invoices').filter(invoice => ['paid', 'complete'].includes(String(invoice.status).toLowerCase()))).forEach(invoice => {
      const key = String(invoice.invoiceNumber || '').trim().toLowerCase();
      if (!key || seen.has(key)) return;
      seen.add(key);
      const option = document.createElement('option');
      option.value = invoice.invoiceNumber;
      option.label = invoice.customerName || '';
      fragment.appendChild(option);
    });
    list.replaceChildren(fragment);
    const input = document.getElementById('return-invoice-number'), products = document.getElementById('return-product-name');
    // If the user already typed an invoice number that only just became available, load its products.
    if (input && products && input.value.trim() && products.disabled) this.updateReturnProducts(input);
  },
  scheduleReturnInvoiceRefresh() {
    if (this._returnInvoiceRefreshQueued) return;
    this._returnInvoiceRefreshQueued = true;
    setTimeout(() => { this._returnInvoiceRefreshQueued = false; this.refreshReturnInvoiceOptions(); }, 0);
  },
  ensureFreshInvoices() { if (typeof Cloud.ensureFreshInvoices === 'function') Cloud.ensureFreshInvoices(); },
  show(tab) { if (Cloud.user && Cloud.role === 'cashier' && ['staff','data','audit'].includes(tab)) tab = 'overview'; this.currentTab = tab; document.querySelectorAll('.ops-tabs [data-tab]').forEach(button => { const active = button.dataset.tab === tab; button.classList.toggle('btn-primary', active); button.classList.toggle('btn-secondary', !active); button.setAttribute('aria-pressed', String(active)); }); const panel = document.getElementById('ops-panel'); if (!panel) return; const data = this.all(tab === 'data' || tab === 'overview' ? 'offline_outbox' : tab); let html = ''; let shiftHistory = [];
    if (tab === 'overview') {
      html = `<div class="ops-grid"><article class="ops-card"><small>Suppliers</small><strong>${this.all('suppliers').length}</strong></article><article class="ops-card"><small>Purchase entries</small><strong>${this.all('purchases').length}</strong></article><article class="ops-card"><small>Returns recorded</small><strong>${this.all('returns').length}</strong></article></div>`;
    } else if (tab === 'suppliers') {
      const editingSupplier = this.all('suppliers').find(s => s.id === this.editingSupplierId);
      html = `<div class="ops-card"><h3>${editingSupplier ? 'Edit supplier' : 'Add supplier'}</h3><form class="ops-form" onsubmit="Operations.addSupplier(event)"><label>Company name<input name="companyName" required maxlength="160" value="${this.esc(editingSupplier?.companyName || '')}"></label><label>Supplier name<input name="supplierName" required maxlength="120" value="${this.esc(editingSupplier?.name || '')}"></label><label>Phone number<input name="phone" type="tel" required maxlength="40" value="${this.esc(editingSupplier?.phone || '')}"></label><label>Email<input name="email" type="email" maxlength="160" value="${this.esc(editingSupplier?.email || '')}"></label><label>GSTIN / Business ID<input name="gstin" maxlength="30" oninput="this.value=this.value.toUpperCase()" value="${this.esc(editingSupplier?.gstin || '').toUpperCase()}"></label><label>Address<input name="address" maxlength="300" value="${this.esc(editingSupplier?.address || '')}"></label><button class="btn btn-primary">${editingSupplier ? 'Update supplier' : 'Save supplier'}</button>${editingSupplier ? '<button class="btn btn-secondary" type="button" onclick="Operations.cancelSupplierEdit()">Cancel</button>' : ''}</form></div><div class="ops-card"><h3>Suppliers (${this.all('suppliers').length})</h3>${this.table(this.all('suppliers'),['companyName','name','phone','email','gstin','address','createdAt'],{companyName:'Company Name',name:'Supplier Name',phone:'Phone Number',gstin:'GSTIN'})}<div class="ops-actions supplier-actions"><select id="supplier-action-id" aria-label="Choose supplier for edit or delete"><option value="">Select supplier</option>${this.all('suppliers').map(s=>`<option value="${this.esc(s.id)}">${this.esc(s.name)}${s.companyName ? ` - ${this.esc(s.companyName)}` : ''}</option>`).join('')}</select><button class="btn btn-secondary" onclick="Operations.editSelectedSupplier()" ${this.all('suppliers').length?'':'disabled'}>Edit</button><button class="btn btn-secondary" onclick="Operations.deleteSelectedSupplier()" ${this.all('suppliers').length?'':'disabled'}>Delete</button></div></div>`;
    } else if (tab === 'purchases') {
      const products=this.all('products');
      const suppliers=this.all('suppliers');
      html = `<div class="ops-card"><h3>Receive stock purchase</h3><form id="purchase-form" class="purchase-form" onsubmit="Operations.addPurchase(event)">
        <div class="purchase-header-form"><label>Supplier<div class="purchase-select-control"><select name="supplierId"><option value="">Unspecified supplier</option>${suppliers.map(s=>`<option value="${this.esc(s.id)}">${this.esc(s.name)}</option>`).join('')}</select><button class="btn btn-secondary purchase-select-add" type="button" aria-label="Add supplier" title="Add supplier" onclick="Operations.togglePurchaseSupplierEntry()"><i data-lucide="plus"></i></button></div></label><label>Supplier invoice reference<input name="reference" maxlength="100"></label></div>
        <div id="purchase-supplier-entry" class="purchase-supplier-entry" hidden><label>Company name<input id="purchase-supplier-company" maxlength="160"></label><label>Supplier name<input id="purchase-supplier-name" maxlength="120"></label><label>Phone number<input id="purchase-supplier-phone" type="tel" maxlength="40"></label><div class="purchase-supplier-actions"><button class="btn btn-primary" type="button" onclick="Operations.savePurchaseSupplier()">Save supplier</button><button class="btn btn-secondary" type="button" onclick="Operations.togglePurchaseSupplierEntry(false)">Cancel</button></div></div>
        <div id="purchase-lines" class="purchase-lines">${this.purchaseLineMarkup(products)}</div>
        <div class="purchase-footer-actions"><button class="btn btn-secondary purchase-add-line" type="button" onclick="Operations.addPurchaseLine()" ${products.length?'':'disabled'}>Add product line</button><button class="btn btn-primary" type="submit" ${products.length?'':'disabled'}>Receive purchase</button></div>
      </form></div><div class="ops-card"><h3>Purchase history</h3>${this.table(this.all('purchases'),['supplierName','productName','quantity','unitCost','reference','batchNumber','expiryDate','createdAt'],{unitCost:'Unit Cost',batchNumber:'Batch / Lot',expiryDate:'Expiry Date'})}</div>`;
    } else if (tab === 'returns') {
      const returnableInvoices = Utils.sortInvoicesNewestFirst(this.all('invoices').filter(invoice => ['paid', 'complete'].includes(String(invoice.status).toLowerCase())));
      const canConfirmRefund = !Cloud.user || ['owner','manager'].includes(Cloud.role);
      const canConfirmFromHistory = !Cloud.user || ['owner','manager','cashier'].includes(Cloud.role);
      html = `<div class="ops-card"><h3>Record return / refund</h3><form class="ops-form return-form" onsubmit="Operations.addReturn(event)">
        <div class="return-field"><label for="return-invoice-number">Invoice number</label><input id="return-invoice-number" name="invoiceNumber" type="text" list="return-invoice-suggestions" autocomplete="off" required maxlength="80" oninput="Operations.updateReturnProducts(this)"><datalist id="return-invoice-suggestions">${returnableInvoices.map(invoice=>`<option value="${this.esc(invoice.invoiceNumber)}" label="${this.esc(invoice.customerName || '')}"></option>`).join('')}</datalist></div>
        <div class="return-field"><label for="return-product-name">Product name</label><select id="return-product-name" name="productName" required disabled onchange="Operations.updateReturnDetails(this)"><option value="">Enter an invoice number first</option></select></div>
        <div class="return-field"><label for="return-quantity">Quantity</label><input id="return-quantity" name="quantity" type="number" min="0.001" step="0.001" required></div>
        <div class="return-field"><label for="return-amount">Refund amount</label><input id="return-amount" name="amount" type="number" min="0" step="0.01" required></div>
        <div class="return-field"><label for="return-method">Refund method</label><select id="return-method" name="method"><option>Cash</option><option>UPI (manual confirmation required)</option><option>Card (manual confirmation required)</option><option>Store credit</option></select></div>
        <div class="return-field"><label for="return-disposition">Disposition</label><select id="return-disposition" name="disposition"><option value="resalable">Resalable</option><option value="damaged">Damaged / non-resalable</option></select></div>
        <div class="return-field"><label for="return-reason">Reason</label><textarea id="return-reason" name="reason" required maxlength="500"></textarea></div>
        ${canConfirmRefund ? '<div class="return-field return-confirmation"><label><input name="refundCompleted" type="checkbox"><span>I confirm the refund has already been paid</span></label></div>' : '<div class="return-field return-confirmation"><span>Confirm the refund from Return History after it has been paid.</span></div>'}
        <button class="btn btn-primary">Record return</button>
      </form></div><div class="ops-card"><h3>Return history</h3><div class="ops-table-wrap"><table class="ops-table return-history-table"><thead><tr>${['Invoice number','Product name','Quantity','Amount','Method','Status','Reason','Created at'].map(c=>`<th${c==='Created at'?' class="return-created-heading"':''}>${c}</th>`).join('')}</tr></thead><tbody>${this.all('returns').slice(0,500).map(r=>`<tr><td>${this.esc(r.invoiceNumber)}</td><td>${this.esc(r.productName)}</td><td>${this.esc(r.quantity)}</td><td>${this.esc(r.amount)}</td><td>${this.esc(r.method)}</td><td><span>${this.esc(r.status)}</span>${Cloud.user && canConfirmFromHistory && !['refunded','rejected'].includes(r.status) ? this.returnActionMarkup(r.id) : ''}${this.returnErrorMarkup(r.id)}</td><td>${this.esc(r.reason)}</td><td class="return-created-at">${this.esc(this.dt(r.createdAt))}</td></tr>`).join('')}</tbody></table></div></div>`;
    } else if (tab === 'shifts') {
      const open=this.all('shifts').find(s=>s.status==='open');
      shiftHistory=this.all('shifts').map(shift=>{
        const totals=this.getShiftPaymentTotals(shift.id);
        return {
          ...shift,
          cashReceived:shift.cashReceived==null||shift.cashReceived===''?totals.cash:shift.cashReceived,
          gpayReceived:shift.gpayReceived==null||shift.gpayReceived===''?totals.upi:shift.gpayReceived,
          cardReceived:shift.cardReceived==null||shift.cardReceived===''?totals.card:shift.cardReceived
        };
      });
      const openTotals=open?this.getShiftPaymentTotals(open.id):null;
      html = `<div class="ops-card"><h3>${open?'Close active shift':'Open cashier shift'}</h3>${open?`<p>Shift opened ${this.esc(this.dt(open.openedAt))} with ${this.money(open.openingCash)} opening cash.</p><form class="ops-form" onsubmit="Operations.recordCashMovement(event)"><label>Movement<select name="direction"><option value="in">Cash paid in</option><option value="out">Cash paid out</option></select></label><label>Amount<input name="amount" type="number" min="0.01" step="0.01" required></label><label>Reason<input name="reason" maxlength="300" required></label><button class="btn btn-secondary">Record cash movement</button></form><h4 class="shift-section-title">Payments recorded this shift</h4><p>Cash, GPay / UPI and card totals are calculated automatically from completed sales. Enter only the physical cash counted in the drawer.</p><div class="shift-payment-totals shift-live-totals"><div><small>Cash sales</small><strong>${this.money(openTotals.cash)}</strong></div><div><small>GPay / UPI sales</small><strong>${this.money(openTotals.upi)}</strong></div><div><small>Card sales</small><strong>${this.money(openTotals.card)}</strong></div></div><form class="ops-form shift-close-form" onsubmit="Operations.closeShift(event)"><label>Actual closing cash in drawer<input name="closingCash" type="number" min="0" step="0.01" required></label><label>Closing notes<textarea name="notes" maxlength="500"></textarea></label><button class="btn btn-primary">Close shift</button></form>`:`<form class="ops-form" onsubmit="Operations.openShift(event)"><label>Terminal name<input name="terminal" maxlength="80" value="Counter 1" required></label><label>Cashier name<input name="cashierName" maxlength="80" required></label><label>Opening cash<input name="openingCash" type="number" min="0" step="0.01" required></label><button class="btn btn-primary">Open shift</button></form>`}</div><div class="ops-card"><h3>Shift history</h3>${shiftHistory.length?`<div class="shift-history-grid">${shiftHistory.slice(0,500).map(shift=>`<article class="shift-history-card"><div class="shift-history-heading"><div><strong>${this.esc(shift.cashier||'-')}</strong><span>${this.esc(shift.terminal||'-')}</span></div><span class="shift-status">${this.esc(shift.status)}</span></div><div class="shift-payment-totals"><div><small>Cash received</small><strong>${shift.cashReceived==null||shift.cashReceived===''?'—':this.money(shift.cashReceived)}</strong></div><div><small>GPay / UPI</small><strong>${shift.gpayReceived==null||shift.gpayReceived===''?'—':this.money(shift.gpayReceived)}</strong></div><div><small>Card received</small><strong>${shift.cardReceived==null||shift.cardReceived===''?'—':this.money(shift.cardReceived)}</strong></div></div><div class="shift-cash-details"><span>Opening <strong>${this.money(shift.openingCash)}</strong></span><span>Expected <strong>${shift.expectedCash===''?'—':this.money(shift.expectedCash)}</strong></span><span>Closing <strong>${shift.closingCash===''?'—':this.money(shift.closingCash)}</strong></span><span>Difference <strong>${shift.difference===''?'—':this.money(shift.difference)}</strong></span></div><div class="shift-history-dates"><span>Opened ${this.esc(this.dt(shift.openedAt))}</span><span>${shift.closedAt?`Closed ${this.esc(this.dt(shift.closedAt))}`:'Still open'}</span></div></article>`).join('')}</div>`:'<p class="ops-empty">No records yet.</p>'}</div>`;
    } else if (tab === 'loyalty') {
      html = `${['owner','manager'].includes(Cloud.role)||!Cloud.user?`<div class="ops-card"><h3>Loyalty settings</h3><form class="ops-form" onsubmit="Operations.saveLoyaltySettings(event)"><label>Points earned per ₹100 eligible spend<input name="earnRate" type="number" min="0" max="100" step="0.1" value="${Number(Storage.get('loyaltySettings')?.earnRate ?? 1)}" required></label><label>Rupee value per point<input name="pointValue" type="number" min="0" max="100" step="0.01" value="${Number(Storage.get('loyaltySettings')?.pointValue ?? 0.5)}" required></label><label>Minimum points to redeem<input name="minimumRedemptionPoints" type="number" min="0" max="100000" step="1" value="${Number(Storage.get('loyaltySettings')?.minimumRedemptionPoints ?? 10)}" required></label><button class="btn btn-primary">Save rules</button></form></div><div class="ops-card"><h3>Manual points adjustment (manager only)</h3><form class="ops-form" onsubmit="Operations.adjustPoints(event)"><label>Customer<select name="customerId" required>${this.all('customers').map(c=>`<option value="${this.esc(c.id)}">${this.esc(c.name)} (${this.esc(String(c.phone || '').trim() || 'no phone on file')})</option>`).join('')}</select></label><label>Points (+/-)<input name="points" type="number" step="1" min="-100000" max="100000" required></label><label>Reason<input name="reason" required maxlength="300"></label><button class="btn btn-primary" ${this.all('customers').length?'':'disabled'}>Record points entry</button></form></div>`:`<div class="ops-card"><h3>Customer loyalty ledger</h3><p>Cashier adjustments are disabled; apply loyalty redemptions through an authorized billing workflow.</p></div>`}<div class="ops-card"><h3>Points ledger</h3>${this.table(this.all('loyalty'),['customerName','points','reason','createdAt'])}</div>`;
    } else if (tab === 'staff') {
      html = `<div class="ops-card"><h3>Invite staff member</h3><form class="ops-form" onsubmit="Operations.inviteStaff(event)"><label>Staff name<input name="staffName" type="text" required maxlength="120" autocomplete="name"></label><label>Staff email<input name="email" type="email" required maxlength="254"></label><label>Temporary password<input name="password" type="text" required minlength="8" maxlength="72" autocomplete="off" placeholder="Min 8 characters"></label><label>Role<select name="role"><option value="cashier">Cashier</option>${Cloud.role==='owner'?'<option value="manager">Manager</option>':''}</select></label><button class="btn btn-primary">Send invitation</button></form></div><div class="ops-card"><h3>Business memberships</h3><div class="ops-table-wrap"><table class="ops-table"><thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th>Created at</th><th>Action</th></tr></thead><tbody>${this.all('staff').map(r=>`<tr><td>${this.esc(r.name)}</td><td>${this.esc(r.email)}</td><td>${this.esc(r.role)}</td><td>${r.is_active?'Active':'Inactive'}</td><td>${this.esc(this.dt(r.createdAt))}</td><td>${r.userId!==Cloud.user?.id&&(Cloud.role==='owner'||r.role==='cashier')?`<button class="btn btn-secondary" onclick="Operations.setStaffActive('${this.esc(r.userId)}',${!r.is_active})">${r.is_active?'Deactivate':'Reactivate'}</button>`:''}</td></tr>`).join('')}</tbody></table></div></div>`;
    } else if (tab === 'data') {
      html = `<div class="ops-card"><h3>CSV import / export</h3><p>Product CSV import validates the entire file before writing. Existing products are matched by ID, then barcode; omitted rows are unchanged. Stock in the CSV replaces current stock; it is not added. SKU is stored locally only and is not synced to Supabase. Use backups before bulk changes. The product template and product export download as formatted Excel (.xlsx) files; to import one, open it in Excel, choose Save As → CSV UTF-8 (Comma delimited), then use Validate product CSV.</p><div class="ops-actions"><button class="btn btn-primary" onclick="Operations.downloadTemplateXlsx()">Download product template</button><button class="btn btn-secondary" onclick="Operations.exportProductsXlsx()">Export products CSV</button><button class="btn btn-secondary" onclick="Operations.exportReport()">Export sales summary CSV</button><button class="btn btn-secondary" onclick="Operations.exportReportPDF()">Export sales summary PDF</button><button class="btn btn-secondary" onclick="Operations.exportBackup()">Export local backup JSON</button><label class="btn btn-secondary">Validate product CSV<input type="file" accept=".csv,text/csv" onchange="Operations.importProducts(event)" hidden></label></div><p id="ops-import-status" role="status"></p><div id="ops-import-preview"></div></div><div class="ops-card"><h3>Offline outbox</h3>${this.table(this.all('offline_outbox'),['id','kind','status','createdAt','message'])}<button class="btn btn-secondary" onclick="Operations.retryOutbox()">Retry pending (local validation)</button></div>`;
    } else if (tab === 'audit') {
      html = `<div class="ops-card"><h3>Activity events (${this.all('audit').length})</h3><p>Local activity records are append-only through this interface. Local storage is not tamper-proof; cloud activity log protection is defined in the migration.</p>${this.table(this.all('audit').slice(0,250),['createdAt','userId','role','action','targetType','targetId','reason'])}<button class="btn btn-secondary" onclick="Operations.exportAudit()">Export activity CSV</button></div>`;
    }
    const focusInfo = this.draftFocusInfo(panel, tab);
    if (tab === 'returns') this.ensureFreshInvoices();
    if (Cloud.user && Cloud.role === 'cashier' && ['suppliers','purchases'].includes(tab)) html = '<div class="ops-card"><p>Your role can open this section. Adding, editing or deleting suppliers and purchases requires owner or manager permission.</p></div>' + html;
    panel.innerHTML = html;
    panel.dataset.tab = tab;
    if (tab === 'shifts') {
      const historyHeading = Array.from(panel.querySelectorAll('.ops-card h3')).find(heading => heading.textContent === 'Shift history');
      const historyCard = historyHeading?.closest('.ops-card');
      if (historyCard) {
        const historyRows = shiftHistory.map(shift => {
          const difference = this.getShiftDifferenceAmount(shift);
          const movementSummary = this.getShiftCashMovementSummary(shift.id);
          return {
            shiftId: shift.id,
            terminal: shift.terminal || '-',
            cashier: shift.cashier || '-',
            openingCash: this.money(shift.openingCash),
            cashReceived: shift.cashReceived == null || shift.cashReceived === '' ? '—' : this.money(shift.cashReceived),
            gpayReceived: shift.gpayReceived == null || shift.gpayReceived === '' ? '—' : this.money(shift.gpayReceived),
            cardReceived: shift.cardReceived == null || shift.cardReceived === '' ? '—' : this.money(shift.cardReceived),
            cashMovement: this.money(movementSummary.total),
            closingCash: shift.closingCash == null || shift.closingCash === '' ? '—' : this.money(shift.closingCash),
            expectedAmount: this.money(this.getShiftExpectedAmount(shift)),
            difference: difference === null ? '—' : this.money(difference),
            status: shift.status || '-',
            openedAt: shift.openedAt ? this.dt(shift.openedAt) : '—',
            closedAt: shift.closedAt ? this.dt(shift.closedAt) : '—'
          };
        });
        historyCard.innerHTML = `<h3>Shift history</h3>${this.table(historyRows, ['terminal','cashier','openingCash','cashReceived','gpayReceived','cardReceived','cashMovement','closingCash','expectedAmount','difference','status','openedAt','closedAt'], {openingCash:'Opening amount',cashReceived:'Cash received',gpayReceived:'GPay / UPI received',cardReceived:'Card received',cashMovement:'Cash movement',closingCash:'Closing amt',expectedAmount:'Expected amount',openedAt:'Opened at',closedAt:'Closed at'})}`;
        const historyTable = historyCard.querySelector('.ops-table');
        historyTable?.classList.add('shift-history-table');
        historyTable?.parentElement?.classList.add('shift-history-table-wrap');
        historyCard.querySelectorAll('tbody tr').forEach((row, index) => {
          const cell = row.cells[6];
          const shift = shiftHistory[index];
          if (!cell || !shift) return;
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'shift-movement-button';
          button.textContent = cell.textContent;
          button.setAttribute('aria-label', `View cash movements for ${shift.cashier || 'cashier'}`);
          button.addEventListener('click', () => this.showShiftCashMovements(shift.id));
          cell.replaceChildren(button);
        });
      }
    }
    this.restoreDraft(tab, panel);
    Icons.renderAll();
    this.restoreFocus(panel, tab, focusInfo);
  },
      table(rows, cols, labels = {}) { if(!rows.length) return '<p class="ops-empty">No records yet.</p>'; return `<div class="ops-table-wrap"><table class="ops-table"><thead><tr>${cols.map(c=>`<th>${this.esc(labels[c] || String(c).replace(/([a-z])([A-Z])/g,'$1 $2').toLowerCase().replace(/^./,m=>m.toUpperCase()))}</th>`).join('')}</tr></thead><tbody>${rows.slice(0,500).map(r=>`<tr>${cols.map(c=>`<td${c==='gstin'?' class="ops-gstin"':''}>${this.esc(this.dt(c==='gstin' ? String(r[c] ?? '').toUpperCase() : r[c] ?? ''))}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`; },

  purchaseLineMarkup(products) { return `<div class="purchase-line"><label>Product<div class="purchase-select-control"><select name="productId" required><option value="">Select product</option>${products.map(p=>`<option value="${this.esc(p.id)}">${this.esc(p.name)} — stock ${Number(p.stock)||0}</option>`).join('')}</select><button class="btn btn-secondary purchase-select-add" type="button" aria-label="Add new product" title="Add new product" onclick="Operations.addPurchaseProduct()"><i data-lucide="plus"></i></button></div></label><label>Quantity<input name="quantity" type="number" min="0.001" step="0.001" required></label><label>Unit cost<input name="unitCost" type="number" min="0" step="0.01" required></label><label>Batch / lot number<input name="batchNumber" maxlength="80"></label><label>Expiry date<input name="expiryDate" type="date"></label><button class="btn btn-secondary" type="button" onclick="Operations.removePurchaseLine(this)">Remove</button></div>`; },
  togglePurchaseSupplierEntry(open) {
    const panel = document.getElementById('purchase-supplier-entry');
    if (!panel) return;
    panel.hidden = open === undefined ? !panel.hidden : !open;
    if (!panel.hidden) document.getElementById('purchase-supplier-name')?.focus();
    this.captureDraft();
  },
  async savePurchaseSupplier() {
    if (!this.requireManager()) return;
    const companyName = document.getElementById('purchase-supplier-company')?.value.trim() || '';
    const name = document.getElementById('purchase-supplier-name')?.value.trim() || '';
    const phone = document.getElementById('purchase-supplier-phone')?.value.trim() || '';
    if (!companyName || !name || !phone) {
      Utils.toast('Company name, supplier name and phone number are required.', 'error');
      return;
    }
    const row = {id: this.id(), companyName, name, phone, email: '', gstin: '', address: '', createdAt: new Date().toISOString()};
    if (Cloud.user) {
      try {
        const {data, error} = await Cloud.client.from('suppliers').insert({business_id: Cloud.businessId, company_name: companyName, name, phone, created_by: Cloud.user.id}).select().single();
        if (error) throw error;
        row.id = data.id;
        row.cloudSynced = true;
      } catch (error) {
        Utils.toast(this.supplierCloudError('save', error), 'error');
        return;
      }
    }
    const suppliers = this.all('suppliers');
    suppliers.unshift(row);
    if (!Storage.replaceLocal('suppliers', suppliers)) {
      Utils.toast('Supplier was created but could not be added to the local list. Refresh the page.', 'error');
      return;
    }
    const select = document.querySelector('#purchase-form [name="supplierId"]');
    select?.add(new Option(name, row.id, true, true));
    ['purchase-supplier-company','purchase-supplier-name','purchase-supplier-phone'].forEach(id => { const input = document.getElementById(id); if (input) input.value = ''; });
    this.togglePurchaseSupplierEntry(false);
    this.captureDraft();
    this.audit('supplier.create', 'supplier', row.id, 'Created from purchase entry');
    Utils.toast('Supplier added to this purchase.', 'success');
  },
  addPurchaseProduct() {
    if (!this.requireManager()) return;
    Products.openForPurchase();
  },
  addPurchaseProductLine(product) {
    const container = document.getElementById('purchase-lines');
    if (!container || !product) return;
    const products = this.all('products');
    const blankLine = Array.from(container.children).find(line => !line.querySelector('[name="productId"]')?.value);
    if (!blankLine) {
      if (container.children.length >= 100) {
        Utils.toast('This purchase already has the maximum of 100 product lines.', 'warning');
        return;
      }
      container.insertAdjacentHTML('beforeend', this.purchaseLineMarkup(products));
      Icons.renderAll();
    }
    const line = blankLine || container.lastElementChild;
    const select = line.querySelector('[name="productId"]');
    select.innerHTML = `<option value="">Select product</option>${products.map(item=>`<option value="${this.esc(item.id)}">${this.esc(item.name)} — stock ${Number(item.stock)||0}</option>`).join('')}`;
    select.value = product.id;
    line.querySelector('[name="unitCost"]').value = Number(product.costPrice ?? product.purchasePrice) || 0;
    document.querySelector('.purchase-add-line')?.removeAttribute('disabled');
    document.querySelector('#purchase-form button[type="submit"]')?.removeAttribute('disabled');
    this.captureDraft();
  },
  latestSupplierForProduct(productId) {
    const purchase = this.all('purchases')
      .filter(row => String(row.productId) === String(productId) && row.supplierId)
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))[0];
    if (!purchase) return null;
    return this.all('suppliers').find(supplier => String(supplier.id) === String(purchase.supplierId)) || {
      id: purchase.supplierId, name: purchase.supplierName || 'Supplier'
    };
  },
  supplierCell(productId) {
    const supplier = this.latestSupplierForProduct(productId);
    return supplier ? `<button type="button" class="supplier-link" onclick="Operations.showSupplierDetails('${this.esc(supplier.id)}')">${this.esc(supplier.name)}</button>` : '<span class="text-muted">-</span>';
  },
  showSupplierDetails(id) {
    const supplier = this.all('suppliers').find(item => String(item.id) === String(id));
    if (!supplier) {
      Utils.toast('Supplier details are not available locally. Refresh the business data and try again.', 'warning');
      return;
    }
    const overlay = document.getElementById('modal-overlay');
    overlay.innerHTML = `<div class="modal"><div class="modal-header"><h3 class="modal-title">Supplier details</h3><button class="modal-close" type="button" onclick="Operations.closeSupplierDetails()" aria-label="Close supplier details"><i data-lucide="x"></i></button></div><div class="modal-body supplier-details"><p><strong>${this.esc(supplier.name)}</strong></p><p>${this.esc(supplier.companyName || 'Company not provided')}</p><p>Phone: ${this.esc(supplier.phone || '-')}</p><p>Email: ${this.esc(supplier.email || '-')}</p><p>GSTIN: ${this.esc(supplier.gstin || '-')}</p><p>Address: ${this.esc(supplier.address || '-')}</p></div><div class="modal-footer"><button class="btn btn-secondary" type="button" onclick="Operations.closeSupplierDetails()">Close</button></div></div>`;
    overlay.classList.add('active');
    Icons.renderAll();
  },
  closeSupplierDetails() { document.getElementById('modal-overlay')?.classList.remove('active'); },
  addPurchaseLine() { const container=document.getElementById('purchase-lines'); if(!container)return; if(container.children.length>=100){Utils.toast('A purchase can contain at most 100 product lines.','warning');return;} container.insertAdjacentHTML('beforeend',this.purchaseLineMarkup(this.all('products'))); Icons.renderAll(); this.captureDraft(); },
  removePurchaseLine(button) { const container=document.getElementById('purchase-lines'); if(container?.children.length>1){button.closest('.purchase-line')?.remove();this.captureDraft();} },
   
  recordLocalLoyaltyRedemption(invoice){if(Cloud.user||!invoice?.customerId||Number(invoice.loyaltyPointsRedeemed)<=0)return;const customer=Storage.getById('customers',invoice.customerId),rows=this.all('loyalty');rows.unshift({id:this.id(),customerId:invoice.customerId,customerName:customer?.name||invoice.customerName||'Customer',invoiceId:invoice.id,points:-Number(invoice.loyaltyPointsRedeemed),reason:'Points redeemed at checkout',createdAt:new Date().toISOString(),userId:'local-user'});Storage.replaceLocal('loyalty',rows);this.audit('loyalty.redeem','invoice',invoice.id,'Points redeemed',{points:invoice.loyaltyPointsRedeemed});},
  async inviteStaff(e){e.preventDefault();if(!this.requireManager())return;const f=e.currentTarget,name=f.staffName.value.trim(),email=f.email.value.trim().toLowerCase(),role=f.role.value,password=f.password.value;if(!name){Utils.toast('Staff name is required.','error');return;}if(Cloud.role==='manager'&&role!=='cashier'){Utils.toast('Managers can invite cashiers only.','error');return;}try{const {data,error}=await Cloud.client.functions.invoke('invite-staff',{body:{business_id:Cloud.businessId,name,email,role,password}});if(error){let m=error.message;try{const b=await error.context.json();if(b&&b.error)m=b.error;}catch(_){}throw new Error(m);}if(data?.error)throw new Error(data.error);this.clearDraft('staff','Operations.inviteStaff');Utils.toast(data?.message||'Invitation sent.','success');this.audit('staff.invite','business_member',email,`Invited ${name} as ${role}`);await this.hydrateCloud();this.show('staff');}catch(err){Utils.toast(`Staff invitation failed: ${err.message}. Deploy the invite-staff Edge Function and configure its secrets first.`,'error');}},
  async setStaffActive(userId,active){if(!this.requireManager()||userId===Cloud.user?.id)return;const member=this.all('staff').find(r=>r.userId===userId);if(!member)return;if(Cloud.role==='manager'&&member.role!=='cashier'){Utils.toast('Managers can only deactivate/reactivate cashier accounts.','error');return;}if(!confirm(`${active?'Reactivate':'Deactivate'} this staff membership?`))return;const {error}=await Cloud.client.from('business_members').update({is_active:active}).eq('business_id',Cloud.businessId).eq('user_id',userId);if(error){Utils.toast(`Membership update failed: ${error.message}`,'error');return;}member.is_active=active;Storage.replaceLocal('staff',this.all('staff'));this.audit(active?'staff.reactivate':'staff.deactivate','business_member',userId,'Membership status changed');this.show('staff');},
  awardLocalLoyalty(invoice){if(Cloud.user||!invoice?.customerId||!['paid','complete'].includes(String(invoice.status).toLowerCase()))return;const settings=Storage.get('loyaltySettings')||{earnRate:1,pointValue:0.5};const eligibleSpend=Math.max(0,(Number(invoice.grandTotal)||0)-(Number(invoice.loyaltyPointsRedeemed)||0)*Number(settings.pointValue||0.5));const points=Math.floor(eligibleSpend/100*(Number(settings.earnRate)||0));if(points<=0)return;const customer=Storage.getById('customers',invoice.customerId),rows=this.all('loyalty');rows.unshift({id:this.id(),customerId:invoice.customerId,customerName:customer?.name||invoice.customerName||'Customer',invoiceId:invoice.id,points,reason:'Points earned on completed sale',createdAt:new Date().toISOString(),userId:'local-user'});Storage.replaceLocal('loyalty',rows);this.audit('loyalty.earn','invoice',invoice.id,'Points earned',{points});},
  async addSupplier(e) { e.preventDefault(); if(!this.requireManager())return; const f=e.currentTarget; const value=name=>String(new FormData(f).get(name)||'').trim(); const companyName=value('companyName'),name=value('supplierName'),phone=value('phone'); if(!companyName||!name||!phone){Utils.toast('Company name, supplier name and phone number are required.','error');return;} const rows=this.all('suppliers'),existing=rows.find(s=>s.id===this.editingSupplierId); if(this.editingSupplierId&&!existing){this.editingSupplierId=null;this.show('suppliers');return;} let row={...(existing||{}),id:existing?.id||this.id(),companyName,name,phone,email:value('email'),gstin:value('gstin').toUpperCase(),address:value('address'),createdAt:existing?.createdAt||new Date().toISOString()}; if(rows.some(s=>s.id!==row.id&&s.name.toLowerCase()===name.toLowerCase()&&s.phone===phone)){Utils.toast('A supplier with the same name and phone already exists.','warning');return;} if(Cloud.user){try{const query=existing?Cloud.client.from('suppliers').update({company_name:row.companyName,name:row.name,phone:row.phone,email:row.email||null,gstin:row.gstin||null,address:row.address||null}).eq('id',row.id).eq('business_id',Cloud.businessId):Cloud.client.from('suppliers').insert({business_id:Cloud.businessId,company_name:row.companyName,name:row.name,phone:row.phone,email:row.email||null,gstin:row.gstin||null,address:row.address||null,created_by:Cloud.user.id}).select().single();const {data,error}=await query;if(error)throw error;if(data?.id)row.id=data.id;row.cloudSynced=true;}catch(err){Utils.toast(this.supplierCloudError(existing?'update':'save',err),'error');return;}} if(existing)Object.assign(existing,row);else rows.unshift(row);if(!Storage.replaceLocal('suppliers',rows)){Utils.toast(Cloud.user?'Supplier saved to cloud, but the local supplier list could not be refreshed.':'Supplier could not be saved. Check available storage and try again.','error');return;}this.clearDraft('suppliers','Operations.addSupplier(event):'+(this.editingSupplierId||'new'));this.editingSupplierId=null;this.audit(existing?'supplier.update':'supplier.create','supplier',row.id,existing?'Updated supplier':'Created supplier');Utils.toast(Cloud.user?(existing?'Supplier updated in cloud.':'Supplier saved to cloud.'):(existing?'Supplier updated locally.':'Supplier saved locally.'),'success');this.show('suppliers'); },
  editSelectedSupplier(){const id=document.getElementById('supplier-action-id')?.value;if(!id){Utils.toast('Select a supplier to edit.','warning');return;}this.editSupplier(id);},
  deleteSelectedSupplier(){const id=document.getElementById('supplier-action-id')?.value;if(!id){Utils.toast('Select a supplier to delete.','warning');return;}this.deleteSupplier(id);},
  editSupplier(id){if(!this.requireManager())return;if(!this.all('suppliers').some(s=>s.id===id))return;this.editingSupplierId=id;this.show('suppliers');},
  cancelSupplierEdit(){this.editingSupplierId=null;this.show('suppliers');},
  async deleteSupplier(id){if(!this.requireManager()||!confirm('Delete this supplier record? Existing purchase history will remain.'))return;const rows=this.all('suppliers'),row=rows.find(s=>s.id===id);if(!row)return;if(Cloud.user){const {error}=await Cloud.client.from('suppliers').delete().eq('id',id).eq('business_id',Cloud.businessId);if(error){Utils.toast(`Supplier delete failed: ${error.message}`,'error');return;}}Storage.replaceLocal('suppliers',rows.filter(s=>s.id!==id));this.audit('supplier.delete','supplier',id,'Deleted supplier');this.show('suppliers');},
  async addPurchase(e) {
    e.preventDefault();
    if(!this.requireManager())return;
    const form=e.currentTarget,supplier=this.all('suppliers').find(s=>s.id===form.elements.supplierId.value),reference=form.elements.reference.value.trim();
    const lines=Array.from(form.querySelectorAll('.purchase-line'),line=>({
      product:Storage.getById('products',line.querySelector('[name="productId"]').value),
      quantity:Number(line.querySelector('[name="quantity"]').value),
      unitCost:Number(line.querySelector('[name="unitCost"]').value),
      batchNumber:line.querySelector('[name="batchNumber"]').value.trim(),
      expiryDate:line.querySelector('[name="expiryDate"]').value||''
    }));
    if(!lines.length||lines.length>100||lines.some(line=>!line.product||!Number.isFinite(line.quantity)||line.quantity<=0||!Number.isFinite(line.unitCost)||line.unitCost<0)){
      Utils.toast('Check every product, quantity and unit cost.','error');return;
    }
    const createdAt=new Date().toISOString(),localPurchaseId=this.id();
    let purchaseId=localPurchaseId;
    if(Cloud.user){
      try{
        const {data,error}=await Cloud.client.rpc('receive_purchase_items',{p_business_id:Cloud.businessId,p_supplier_id:supplier?.cloudSynced?supplier.id:null,p_reference:reference||null,p_items:lines.map(line=>({product_id:line.product.id,quantity:line.quantity,unit_cost:line.unitCost,batch_number:line.batchNumber||null,expiry_date:line.expiryDate||null}))});
        if(error)throw error;
        purchaseId=data;
        await Cloud.refreshBusinessProducts();
      }catch(err){Utils.toast(`Purchase was not received in cloud: ${err.message}. Run supabase/migrations/20261019_multi_item_purchase.sql in the Supabase SQL Editor, then retry.`,'error');return;}
    }
    const purchaseRows=lines.map((line,index)=>({id:Cloud.user?`${purchaseId}:${index}`:this.id(),purchaseId,supplierId:supplier?.id||'',supplierName:supplier?.name||'Unspecified',productId:line.product.id,productName:line.product.name,quantity:line.quantity,unitCost:line.unitCost,reference,batchNumber:line.batchNumber,expiryDate:line.expiryDate,createdAt,status:'received',...(Cloud.user?{cloudSynced:true}:{})}));
    if(!Cloud.user){
      const movements=this.all('stockMovements');
      for(const row of purchaseRows){
        const product=Storage.getById('products',row.productId),before=Number(product?.stock)||0;
        if(product&&EasyBillDomain.isStockTracked(product)){
          Storage.update('products',product.id,{stock:before+row.quantity,costPrice:row.unitCost,purchasePrice:row.unitCost,...(row.expiryDate?{expiryDate:row.expiryDate}:{})});
          movements.unshift({id:this.id(),productId:product.id,type:'purchase',quantity:row.quantity,before,after:before+row.quantity,reference:reference||purchaseId,reason:'Supplier purchase received',createdAt});
        }
      }
      Storage.replaceLocal('stockMovements',movements);
    }
    if(!Storage.replaceLocal('purchases',[...purchaseRows,...this.all('purchases')])){Utils.toast('Purchase was received, but the local purchase history could not be saved.','error');return;}
    const total=lines.reduce((sum,line)=>sum+line.quantity*line.unitCost,0);
    this.audit('purchase.receive','purchase',purchaseId,'Received supplier purchase',{supplierId:supplier?.id||'',items:lines.length,total});
    if(!Cloud.user)Storage.set('offline_outbox',[...this.all('offline_outbox'),{id:purchaseId,kind:'purchase',status:'local-only',createdAt,message:`Local purchase with ${lines.length} product line(s)`}]);
    Utils.toast(Cloud.user?'Purchase received in cloud and stock updated.':'Purchase recorded and local stock updated.','success');
    this.clearDraft('purchases','Operations.addPurchase');
    this.show('purchases');
  },
  updateReturnProducts(input) {
    const form = input.form;
    const products = form?.elements.productName;
    if (!products) return;
    const invoice = this.all('invoices').find(row =>
      String(row.invoiceNumber).trim().toLowerCase() === input.value.trim().toLowerCase() &&
      ['paid', 'complete'].includes(String(row.status).toLowerCase())
    );
    products.replaceChildren(new Option(invoice?.items?.length ? 'Select a product' : 'No products found', ''));
    (invoice?.items || []).forEach((item, index) => {
      products.add(new Option(`${item.name} - purchased ${item.quantity}`, String(index)));
    });
    products.disabled = !invoice?.items?.length;
    form.elements.quantity.value = '';
    form.elements.amount.value = '';
  },
  updateReturnDetails(select) {
    const form = select.form;
    const invoiceNumber = form.elements.invoiceNumber.value.trim().toLowerCase();
    const invoice = this.all('invoices').find(row => String(row.invoiceNumber).trim().toLowerCase() === invoiceNumber);
    const item = invoice?.items?.[Number(select.value)];
    if (!item) return;
    const alreadyReturned = this.all('returns')
      .filter(row => row.invoiceNumber === invoice.invoiceNumber && String(row.productName).toLowerCase() === String(item.name).toLowerCase())
      .reduce((total, row) => total + Number(row.quantity), 0);
    form.elements.quantity.max = String(Math.max(0, Number(item.quantity) - alreadyReturned));
    form.elements.quantity.value = '';
    form.elements.amount.value = '';
  },
  async resolveCloudReturnTarget(invoice, item) {
    if (!Cloud.isUuid(Cloud.businessId)) {
      throw new Error('The active business ID is invalid. Sign out and sign in again, then retry.');
    }
    const {data, error} = await Cloud.client.from('invoices')
      .select('id,invoice_items(id,product_id,product_name,quantity,total)')
      .eq('business_id', Cloud.businessId)
      .eq('invoice_number', invoice.invoiceNumber)
      .single();
    if (error) throw error;
    const matches = (data.invoice_items || []).filter(row =>
      String(row.product_name).toLowerCase() === String(item.name).toLowerCase() &&
      Number(row.quantity) === Number(item.quantity) &&
      Number(row.total) === Number(item.amount) &&
      (item.productId ? row.product_id === item.productId : !row.product_id)
    );
    if (!Cloud.isUuid(data.id) || matches.length !== 1 || !Cloud.isUuid(matches[0]?.id)) {
      throw new Error('The invoice product could not be uniquely matched. Refresh the invoice data and try again.');
    }
    return {invoiceId: data.id, invoiceItemId: matches[0].id};
  },
  applyLocalReturnApproval(row) {
    if (row.disposition === 'resalable' && row.productId) {
      const product = Storage.getById('products', row.productId);
      if (product && EasyBillDomain.isStockTracked(product)) {
        Storage.update('products', product.id, {stock: (Number(product.stock) || 0) + Number(row.quantity)});
        const movements = this.all('stockMovements');
        movements.unshift({id: this.id(), productId: product.id, type: 'return', quantity: Number(row.quantity), reason: `Approved return ${row.invoiceNumber}`, createdAt: new Date().toISOString()});
        Storage.replaceLocal('stockMovements', movements);
      }
    }
    const invoice = this.all('invoices').find(item => item.id === row.invoiceId);
    if (invoice?.customerId && Number(invoice.grandTotal) > 0) {
      const earned = this.all('loyalty').filter(entry => entry.invoiceId === invoice.id && entry.points > 0).reduce((sum, entry) => sum + Number(entry.points), 0);
      const reverse = Math.min(earned, Math.floor(earned * Number(row.amount) / Number(invoice.grandTotal)));
      if (reverse > 0) {
        const ledger = this.all('loyalty');
        ledger.unshift({id: this.id(), customerId: invoice.customerId, customerName: invoice.customerName, invoiceId: invoice.id, points: -reverse, reason: `Points reversed for return ${row.invoiceNumber}`, createdAt: new Date().toISOString()});
        Storage.replaceLocal('loyalty', ledger);
      }
    }
  },
  async addReturn(e) {
    e.preventDefault();
    const form = e.currentTarget;
    const refundConfirmed = (!Cloud.user || ['owner','manager'].includes(Cloud.role)) && form.elements.refundCompleted?.checked === true;
    const invoiceNumber = form.elements.invoiceNumber.value.trim();
    const invoice = this.all('invoices').find(row => String(row.invoiceNumber).trim().toLowerCase() === invoiceNumber.toLowerCase());
    const quantity = Number(form.elements.quantity.value);
    const amount = Number(form.elements.amount.value);
    const itemIndex = form.elements.productName.value === '' ? -1 : Number(form.elements.productName.value);
    const item = invoice?.items?.[itemIndex];
    const reason = form.elements.reason.value.trim();
    if (!Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(amount) || amount < 0 || !reason) {
      Utils.toast('Enter a valid quantity, amount and reason.', 'error');
      return;
    }
    if (!invoice) {
      Utils.toast('Original invoice was not found in the current invoice list.', 'error');
      return;
    }
    if (!['paid', 'complete'].includes(String(invoice.status).toLowerCase())) {
      Utils.toast('Only completed sales can be returned.', 'error');
      return;
    }
    if (!item || !Number.isInteger(itemIndex)) {
      Utils.toast('Select a product from the selected invoice.', 'error');
      return;
    }
    const alreadyReturned = this.all('returns')
      .filter(row => row.invoiceNumber === invoice.invoiceNumber && String(row.productName).toLowerCase() === String(item.name).toLowerCase())
      .reduce((total, row) => total + Number(row.quantity), 0);
    const validation = EasyBillDomain.validateReturnQuantity(item.quantity, alreadyReturned, quantity);
    if (!validation.valid) {
      Utils.toast(validation.message, 'error');
      return;
    }
    const maxRefund = Number(item.amount || 0) / (Number(item.quantity) || 1) * quantity;
    if (amount > maxRefund + 0.01) {
      Utils.toast(`Refund amount cannot exceed ${maxRefund.toFixed(2)} for the selected quantity.`, 'error');
      return;
    }
    const row = {
      id: this.id(), invoiceId: invoice.id, invoiceNumber: invoice.invoiceNumber,
      invoiceItemId: item.id || '', productId: item.productId || '', productName: item.name, quantity, amount,
      taxAmount: Number(item.amount) > 0 ? Number((amount * (Number(item.gstAmount) || 0) / Number(item.amount)).toFixed(2)) : null,
      method: form.elements.method.value, disposition: form.elements.disposition.value,
      reason, status: 'recorded-not-refunded', createdAt: new Date().toISOString(),
      userId: Cloud.user?.id || 'local-user'
    };
    if (Cloud.user) {
      let stage = 'matching the invoice item';
      try {
        const target = await this.resolveCloudReturnTarget(invoice, item);
        row.invoiceId = target.invoiceId;
        const rpcArgs = {
          p_business_id: String(Cloud.businessId),
          p_invoice_id: String(target.invoiceId),
          p_invoice_item_id: String(target.invoiceItemId),
          p_quantity: quantity, p_refund_amount: amount, p_reason: row.reason,
          p_disposition: row.disposition,
          p_refund_method: row.method.toLowerCase().includes('upi') ? 'upi' : row.method.toLowerCase().includes('card') ? 'card' : row.method.toLowerCase().includes('cash') ? 'cash' : 'other'
        };
        if (![rpcArgs.p_business_id, rpcArgs.p_invoice_id, rpcArgs.p_invoice_item_id].every(id => Cloud.isUuid(id))) {
          throw new Error('The return request contains an invalid business, invoice, or invoice-item ID. Refresh the business data and retry.');
        }
        stage = 'calling the Supabase return function';
        const {data, error} = await Cloud.client.rpc('request_invoice_return', {
          ...rpcArgs
        });
        if (error) throw error;
        row.id = data;
        row.status = 'requested';
        row.cloudSynced = true;
        if (refundConfirmed) {
          stage = 'confirming the completed refund';
          const {data: confirmation, error: confirmationError} = await Cloud.client.rpc('approve_invoice_return', {
            p_business_id: String(Cloud.businessId), p_return_id: String(row.id), p_refund_confirmed: true
          });
          if (confirmationError) throw confirmationError;
          row.status = confirmation.status;
          row.refundedAt = confirmation.refunded_at || new Date().toISOString();
          await Cloud.refreshBusinessProducts();
        }
      } catch (error) {
        if (row.cloudSynced) {
          const rows = this.all('returns');
          rows.unshift(row);
          Storage.replaceLocal('returns', rows);
          this.audit('return.record', 'return', row.id, row.reason, {invoiceNumber: row.invoiceNumber, quantity, amount});
          this.clearDraft('returns','Operations.addReturn');
          this.show('returns');
          Utils.toast(`Return was recorded, but ${stage} failed: ${error.message}`, 'error');
          return;
        }
        Utils.toast(`Return failed while ${stage}: ${error.message}`, 'error');
        return;
      }
    }
    if (!Cloud.user && refundConfirmed) {
      this.applyLocalReturnApproval(row);
      row.status = 'refunded';
      row.refundedAt = new Date().toISOString();
    }
    const rows = this.all('returns');
    rows.unshift(row);
    Storage.replaceLocal('returns', rows);
    this.audit('return.record', 'return', row.id, row.reason, {invoiceNumber: row.invoiceNumber, quantity, amount});
    if (!Cloud.user) Storage.set('offline_outbox', [...this.all('offline_outbox'), {id: this.id(), kind: 'return', status: 'local-only', createdAt: row.createdAt, message: refundConfirmed ? 'Refund was confirmed manually; EasyBILL did not execute an external payment' : 'Refund is recorded only; no external payment executed'}]);
    Utils.toast(row.status === 'refunded' ? 'Return recorded and marked refunded.' : 'Return recorded. Refund is not marked as paid.', 'success');
    this.clearDraft('returns','Operations.addReturn');
    this.show('returns');
  },
  async approveReturn(id) { if(!this.requireManager())return;const rows=this.all('returns'),row=rows.find(r=>r.id===id);if(!row)return;if(Cloud.user){try{const {data,error}=await Cloud.client.rpc('approve_invoice_return',{p_business_id:Cloud.businessId,p_return_id:id,p_refund_confirmed:false});if(error)throw error;row.status=data.status;row.cloudSynced=true;await Cloud.refreshBusinessProducts();}catch(err){Utils.toast(`Return approval failed: ${err.message}`,'error');return;}}else{if(row.disposition==='resalable'&&row.productId){const p=Storage.getById('products',row.productId);if(p&&EasyBillDomain.isStockTracked(p)){Storage.update('products',p.id,{stock:(Number(p.stock)||0)+Number(row.quantity)});const moves=this.all('stockMovements');moves.unshift({id:this.id(),productId:p.id,type:'return',quantity:Number(row.quantity),reason:`Approved return ${row.invoiceNumber}`,createdAt:new Date().toISOString()});Storage.replaceLocal('stockMovements',moves);}}const inv=this.all('invoices').find(i=>i.id===row.invoiceId);if(inv?.customerId&&Number(inv.grandTotal)>0){const earned=this.all('loyalty').filter(l=>l.invoiceId===inv.id&&l.points>0).reduce((sum,l)=>sum+Number(l.points),0);const reverse=Math.min(earned,Math.floor(earned*Number(row.amount)/Number(inv.grandTotal)));if(reverse>0){const ledger=this.all('loyalty');ledger.unshift({id:this.id(),customerId:inv.customerId,customerName:inv.customerName,invoiceId:inv.id,points:-reverse,reason:`Points reversed for return ${row.invoiceNumber}`,createdAt:new Date().toISOString()});Storage.replaceLocal('loyalty',ledger);}}row.status='approved';}Storage.replaceLocal('returns',rows);this.audit('return.approve','return',id,'Manager approved return');Utils.toast('Return approved. Refund is not yet marked completed.','success');this.show('returns');},
  async confirmReturnRefund(id) {
    // One click confirms directly (no browser dialog). The button is disabled and shows a loading state while the request runs.
    if(this.returnUi[id]?.busy)return;
    if(Cloud.user&&!['owner','manager','cashier'].includes(Cloud.role)){this.setReturnUi(id,{busy:false,error:'You do not have permission to confirm returns.'});return;}
    const rows=this.all('returns'),row=rows.find(r=>r.id===id);if(!row)return;
    if(row.status==='refunded'){this.setReturnUi(id,{busy:false,error:'',success:'Already refunded.'});return;}
    this.setReturnUi(id,{busy:true,error:''});
    try{
      if(Cloud.user){
        // Same server-side RPC the owner uses; the database decides whether this role may confirm, and applies stock, loyalty, status and audit exactly once.
        const {data,error}=await Cloud.client.rpc('approve_invoice_return',{p_business_id:Cloud.businessId,p_return_id:id,p_refund_confirmed:true});
        if(error)throw error;
        row.status=data.status;row.refundedAt=data.refunded_at||new Date().toISOString();row.cloudSynced=true;
        try{await Cloud.refreshBusinessProducts();}catch(_){/* stock was updated on the server; the next sync will refresh this device */}
      }else{row.status='refunded';row.refundedAt=new Date().toISOString();}
      Storage.replaceLocal('returns',rows);this.audit('return.refund_confirmed','return',id,'Operator confirmed refund completion');
      this.setReturnUi(id,{busy:false,error:'',success:'Refund confirmed.'});
      const timer=setTimeout(()=>{if(this.returnUi[id]?.success)this.setReturnUi(id,null);},6000);if(timer&&timer.unref)timer.unref();
    }catch(err){
      this.setReturnUi(id,{busy:false,error:this.returnConfirmErrorMessage(err)});
    }
  },
  async openShift(e) { e.preventDefault();if(this.all('shifts').some(s=>s.status==='open')){Utils.toast('A shift is already open on this device.','warning');return;} const f=e.currentTarget, amount=Number(f.openingCash.value);if(!Number.isFinite(amount)||amount<0)return;let row={id:this.id(),terminal:f.terminal.value.trim(),cashier:f.cashierName.value.trim(),userId:Cloud.user?.id||'local-user',openingCash:amount,status:'open',openedAt:new Date().toISOString()};if(Cloud.user){try{const {data,error}=await Cloud.client.from('cashier_shifts').insert({business_id:Cloud.businessId,cashier_id:Cloud.user.id,terminal_id:row.terminal,opening_cash:amount,opening_note:row.cashier}).select().single();if(error)throw error;row={...row,id:data.id,openedAt:data.opened_at,cloudSynced:true};}catch(err){Utils.toast(`Shift could not be opened in cloud: ${err.message}`,'error');return;}}const rows=this.all('shifts');rows.unshift(row);Storage.replaceLocal('shifts',rows);this.audit('shift.open','shift',row.id,'Shift opened');this.clearDraft('shifts','Operations.openShift');this.show('shifts'); },
  async recordCashMovement(e){e.preventDefault();const f=e.currentTarget,shift=this.all('shifts').find(s=>s.status==='open'),amount=Number(f.amount.value),reason=f.reason.value.trim();if(!shift||!Number.isFinite(amount)||amount<=0||!reason){Utils.toast('Open a shift and enter a valid amount/reason.','error');return;}let row={id:this.id(),shiftId:shift.id,direction:f.direction.value,amount,reason,createdAt:new Date().toISOString(),createdBy:Cloud.user?.id||'local-user'};if(Cloud.user){const {data,error}=await Cloud.client.from('cash_movements').insert({business_id:Cloud.businessId,shift_id:shift.id,direction:row.direction,amount,reason,created_by:Cloud.user.id}).select().single();if(error){Utils.toast(`Cash movement was not saved: ${error.message}`,'error');return;}row={...row,id:data.id,cloudSynced:true};}const rows=this.all('cashMovements');rows.unshift(row);Storage.replaceLocal('cashMovements',rows);this.audit('shift.cash_movement','shift',shift.id,reason,{direction:row.direction,amount});Utils.toast('Cash movement recorded.','success');this.clearDraft('shifts','Operations.recordCashMovement');this.show('shifts');},
  async closeShift(e) { e.preventDefault();const f=e.currentTarget,rows=this.all('shifts'),row=rows.find(s=>s.status==='open');if(!row)return;const actual=Number(f.closingCash.value);if(!Number.isFinite(actual)||actual<0){Utils.toast('Enter a valid non-negative closing cash amount.','error');return;}const totals=this.getShiftPaymentTotals(row.id),movements=this.all('cashMovements').filter(m=>m.shiftId===row.id),cashIn=movements.filter(m=>m.direction==='in').reduce((sum,m)=>sum+Number(m.amount||0),0),cashOut=movements.filter(m=>m.direction==='out').reduce((sum,m)=>sum+Number(m.amount||0),0);row.expectedCash=Number((Number(row.openingCash)+totals.cash+cashIn-cashOut).toFixed(2));row.closingCash=actual;row.cashReceived=totals.cash;row.gpayReceived=totals.upi;row.cardReceived=totals.card;row.difference=Number((actual-row.expectedCash).toFixed(2));row.status='closed';row.closedAt=new Date().toISOString();row.notes=f.notes.value.trim();if(Cloud.user){try{const {data,error}=await Cloud.client.rpc('close_cashier_shift',{p_business_id:Cloud.businessId,p_shift_id:row.id,p_actual_cash:actual,p_closing_note:row.notes});if(error)throw error;row.expectedCash=Number(data.expected_cash);row.difference=Number(data.difference);row.status=data.status;row.closedAt=data.closed_at;row.cashReceived=Number(data.cash_received);row.gpayReceived=Number(data.gpay_received);row.cardReceived=Number(data.card_received);}catch(err){Utils.toast(this.shiftCloseCloudError(err),'error');return;}}Storage.replaceLocal('shifts',rows);this.audit('shift.close','shift',row.id,'Shift closed',{expectedCash:row.expectedCash,actualCash:actual,cashReceived:row.cashReceived,gpayReceived:row.gpayReceived,cardReceived:row.cardReceived,difference:row.difference});this.clearDraft('shifts','Operations.closeShift');this.show('shifts'); },
  async saveLoyaltySettings(e){e.preventDefault();if(!this.requireManager())return;const f=e.currentTarget;const earn=Number(f.earnRate.value),value=Number(f.pointValue.value),minimum=Number(f.minimumRedemptionPoints.value);if(earn<0||earn>100||value<0||value>100||!Number.isInteger(minimum)||minimum<0||minimum>100000)return;if(Cloud.user){const {error}=await Cloud.client.from('loyalty_settings').upsert({business_id:Cloud.businessId,earn_points_per_100:earn,currency_per_point:value,minimum_redemption_points:minimum,updated_by:Cloud.user.id},{onConflict:'business_id'});if(error){Utils.toast(`Loyalty settings were not saved: ${error.message}`,'error');return;}}Storage.set('loyaltySettings',{earnRate:earn,pointValue:value,minimumRedemptionPoints:minimum,updatedAt:new Date().toISOString()});this.audit('loyalty.settings','settings','loyalty','Updated loyalty settings');this.clearDraft('loyalty','Operations.saveLoyaltySettings');Utils.toast(Cloud.user?'Loyalty settings saved to cloud.':'Loyalty settings saved locally.','success');},
  async adjustPoints(e){e.preventDefault();const f=e.currentTarget,c=Storage.getById('customers',f.customerId.value),points=Number(f.points.value),reason=f.reason.value.trim();if(!c||!Number.isInteger(points)||!reason)return;let row={id:this.id(),customerId:c.id,customerName:c.name,points,reason,createdAt:new Date().toISOString(),userId:Cloud.user?.id||'local-user'};if(Cloud.user){const {data,error}=await Cloud.client.rpc('adjust_loyalty_points',{p_business_id:Cloud.businessId,p_customer_id:c.id,p_points:points,p_reason:reason});if(error){Utils.toast(`Loyalty adjustment was not saved: ${error.message}`,'error');return;}row={...row,id:data,cloudSynced:true};}const rows=this.all('loyalty');rows.unshift(row);Storage.replaceLocal('loyalty',rows);this.audit('loyalty.adjust','customer',c.id,reason,{points});this.clearDraft('loyalty','Operations.adjustPoints');this.show('loyalty');},
  csv(rows, columns) { const q=v=>{let s=String(v??'');if(/^[\s]*[=+@]/.test(s)||/^[\s]*-(?=[=+@\s])/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"';};return [columns.map(q).join(','),...rows.map(r=>columns.map(c=>q(r[c])).join(','))].join('\r\n'); },
  download(name,content,type='text/csv;charset=utf-8') { const blob=new Blob(['\ufeff',content],{type}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000); },
  productColumns:['id','name','barcode','sku','hsn','price','purchasePrice','gstRate','stock','unit','trackStock'],
  productExportRows(){return this.all('products').map(p=>({id:p.id,name:p.name,barcode:p.barcode||'',sku:p.sku||'',hsn:p.hsn||p.hsnSac||'',price:p.price,purchasePrice:p.purchasePrice??p.costPrice??'',gstRate:p.gstRate||0,stock:p.stock||0,unit:p.unit||'Pcs',trackStock:EasyBillDomain.isStockTracked(p)}));},
  exportProducts(){this.download('easybill-products.csv',this.csv(this.productExportRows(),this.productColumns));},
  async refreshInvoicesForReport(){
    if(!Cloud.user)return true; // local mode: this device's storage is the source of truth and is read at click time
    if(typeof navigator!=='undefined'&&navigator.onLine===false){Utils.toast('You appear to be offline, so the latest sales cannot be loaded. No report was generated.','error');return false;}
    try{await Cloud.refreshInvoices();return true;}
    catch(error){Utils.toast(`Could not load the latest sales, so no report was generated: ${error?.message||error}`,'error');return false;}
  },
  async exportReport(){if(this._reportBusy){Utils.toast('A sales report is already being prepared.','info');return;}this._reportBusy=true;try{if(!await this.refreshInvoicesForReport())return;this.buildReportCSV();}finally{this._reportBusy=false;}},
  buildReportCSV(){const rows=this.all('invoices').map(i=>({invoiceNumber:i.invoiceNumber,date:i.invoiceDate,total:i.grandTotal??i.total??0,status:i.status,paymentMethod:i.paymentMethod}));this.download('easybill-sales-summary.csv',this.csv(rows,['invoiceNumber','date','total','status','paymentMethod']));},
  async exportReportPDF(){if(this._reportBusy){Utils.toast('A sales report is already being prepared.','info');return;}this._reportBusy=true;try{if(!await this.refreshInvoicesForReport())return;this.buildReportPDF();}finally{this._reportBusy=false;}},
  buildReportPDF(){const JsPDF=window.jspdf?.jsPDF;if(!JsPDF){Utils.toast('PDF library is unavailable. Check the app connection and try again.','error');return;}const doc=new JsPDF();const invoices=this.all('invoices');const revenue=invoices.filter(i=>['paid','complete'].includes(String(i.status).toLowerCase())).reduce((sum,i)=>sum+Number(i.grandTotal??i.total??0),0);doc.setFontSize(18);doc.text('EasyBILL Sales Summary',14,18);doc.setFontSize(10);doc.text(`Generated ${new Date().toLocaleString()}`,14,25);doc.text(`Invoices: ${invoices.length}`,14,33);doc.text(`Paid sales total: ${this.money(revenue)}`,14,40);let y=50;doc.text('Invoice',14,y);doc.text('Date',70,y);doc.text('Total',112,y);doc.text('Status',155,y);y+=7;for(const i of invoices){if(y>275){doc.addPage();y=18;}doc.text(String(i.invoiceNumber||'').slice(0,25),14,y);doc.text(String(i.invoiceDate||''),70,y);doc.text(this.money(i.grandTotal??i.total??0),112,y);doc.text(String(i.status||''),155,y);y+=6;}doc.save('easybill-sales-summary.pdf');},

  async exportAudit(){
    let events=this.all('audit');
    if(Cloud.user){
      try{
        const {data,error}=await Cloud.client.from('audit_logs').select('created_at,actor_id,actor_role,action,target_type,target_id,reason,details').eq('business_id',Cloud.businessId).order('created_at',{ascending:false}).limit(5000);
        if(error)throw error;
        events=(data||[]).map(row=>({createdAt:row.created_at,userId:row.actor_id,role:row.actor_role,action:row.action,targetType:row.target_type,targetId:row.target_id,reason:row.reason,details:row.details}));
      }catch(error){
        Utils.toast(`Could not fetch cloud activity log; exporting this device's records instead. ${error.message||error}`,'warning');
      }
    }
    const rows=events.map(event=>({...event,details:JSON.stringify(event.details??{})}));
    this.download('easybill-audit.csv',this.csv(rows,['createdAt','userId','role','action','targetType','targetId','reason','details']));
  },
  /* ---- Excel (.xlsx) product files: same 11 columns/order as the CSV, with readable widths, bold header, filter and frozen header row.
     Text columns (id, name, barcode, sku, hsn, unit, trackStock) are stored as text so long barcodes keep every digit and leading zeros. ---- */
  xlsxWidths:{id:38,name:36,barcode:24,sku:18,hsn:12,price:12,purchasePrice:15,gstRate:10,stock:10,unit:10,trackStock:12},
  xlsxNumeric:['price','purchasePrice','gstRate','stock'],
  xmlEsc(value){return String(value??'').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g,'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));},
  xlsxCell(ref,column,value){
    if(value===undefined||value===null||value==='')return '';
    if(this.xlsxNumeric.includes(column)&&Number.isFinite(Number(value)))return `<c r="${ref}"><v>${Number(value)}</v></c>`;
    let text=String(value);
    if(/^[\s]*[=+@]/.test(text)||/^[\s]*-(?=[=+@\s])/.test(text))text="'"+text; // same spreadsheet-formula protection as the CSV export
    return `<c r="${ref}" s="2" t="inlineStr"><is><t xml:space="preserve">${this.xmlEsc(text)}</t></is></c>`;
  },
  crc32(bytes){
    if(!this._crcTable){this._crcTable=new Uint32Array(256);for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=c&1?0xEDB88320^(c>>>1):c>>>1;this._crcTable[n]=c>>>0;}}
    let c=0xFFFFFFFF;for(let i=0;i<bytes.length;i++)c=this._crcTable[(c^bytes[i])&0xFF]^(c>>>8);return (c^0xFFFFFFFF)>>>0;
  },
  zipStore(files){
    const enc=new TextEncoder(),parts=[],central=[];let offset=0;
    for(const file of files){
      const name=enc.encode(file.name),data=typeof file.data==='string'?enc.encode(file.data):file.data,crc=this.crc32(data);
      const local=new DataView(new ArrayBuffer(30));
      local.setUint32(0,0x04034b50,true);local.setUint16(4,20,true);local.setUint16(6,0x0800,true);local.setUint16(8,0,true);local.setUint16(10,0,true);local.setUint16(12,0x21,true);
      local.setUint32(14,crc,true);local.setUint32(18,data.length,true);local.setUint32(22,data.length,true);local.setUint16(26,name.length,true);local.setUint16(28,0,true);
      const cd=new DataView(new ArrayBuffer(46));
      cd.setUint32(0,0x02014b50,true);cd.setUint16(4,20,true);cd.setUint16(6,20,true);cd.setUint16(8,0x0800,true);cd.setUint16(10,0,true);cd.setUint16(12,0,true);cd.setUint16(14,0x21,true);
      cd.setUint32(16,crc,true);cd.setUint32(20,data.length,true);cd.setUint32(24,data.length,true);cd.setUint16(28,name.length,true);cd.setUint32(42,offset,true);
      parts.push(new Uint8Array(local.buffer),name,data);central.push(new Uint8Array(cd.buffer),name);offset+=30+name.length+data.length;
    }
    const cdSize=central.reduce((sum,part)=>sum+part.length,0),end=new DataView(new ArrayBuffer(22));
    end.setUint32(0,0x06054b50,true);end.setUint16(8,files.length,true);end.setUint16(10,files.length,true);end.setUint32(12,cdSize,true);end.setUint32(16,offset,true);
    const all=[...parts,...central,new Uint8Array(end.buffer)],out=new Uint8Array(all.reduce((sum,part)=>sum+part.length,0));let at=0;for(const part of all){out.set(part,at);at+=part.length;}return out;
  },
  buildProductsXlsx(rows){
    const columns=this.productColumns,letter=index=>String.fromCharCode(65+index),last=letter(columns.length-1),rowCount=rows.length+1;
    const textColumns=new Set(['id','name','barcode','sku','hsn','unit','trackStock']);
    const header=`<row r="1">${columns.map((column,i)=>`<c r="${letter(i)}1" s="1" t="inlineStr"><is><t>${this.xmlEsc(column)}</t></is></c>`).join('')}</row>`;
    const body=rows.map((row,r)=>`<row r="${r+2}">${columns.map((column,i)=>this.xlsxCell(`${letter(i)}${r+2}`,column,row[column])).join('')}</row>`).join('');
    const cols=columns.map((column,i)=>`<col min="${i+1}" max="${i+1}" width="${this.xlsxWidths[column]||14}" customWidth="1"${textColumns.has(column)?' style="2"':''}/>`).join('');
    const sheet=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/><cols>${cols}</cols><sheetData>${header}${body}</sheetData><autoFilter ref="A1:${last}${rowCount}"/></worksheet>`;
    const styles=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE8EEF7"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
    return this.zipStore([
      {name:'[Content_Types].xml',data:'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>'},
      {name:'_rels/.rels',data:'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'},
      {name:'xl/workbook.xml',data:`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Products" sheetId="1" r:id="rId1"/></sheets><definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">Products!$A$1:$${last}$${rowCount}</definedName></definedNames></workbook>`},
      {name:'xl/_rels/workbook.xml.rels',data:'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'},
      {name:'xl/styles.xml',data:styles},
      {name:'xl/worksheets/sheet1.xml',data:sheet}
    ]);
  },
  downloadBinary(name,bytes,type){const blob=new Blob([bytes],{type}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);},
  exportProductsXlsx(){this.downloadBinary('easybill-products.xlsx',this.buildProductsXlsx(this.productExportRows()),'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');},
  downloadTemplateXlsx(){this.downloadBinary('easybill-product-template.xlsx',this.buildProductsXlsx([{id:'',name:'Example Product',barcode:'8901234567890',sku:'SKU-001',hsn:'',price:100,purchasePrice:70,gstRate:5,stock:10,unit:'Pcs',trackStock:'true'}]),'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');},
  downloadTemplate(){this.download('easybill-product-template.csv','id,name,barcode,sku,hsn,price,purchasePrice,gstRate,stock,unit,trackStock\r\n,Example Product,8901234567890,SKU-001,,100,70,5,10,Pcs,true');},
  exportBackup(){const payload={version:'1.0',exportedAt:new Date().toISOString(),customers:this.all('customers'),products:this.all('products'),invoices:this.all('invoices'),settings:Storage.get('settings')||{},...Object.fromEntries(this.collections.map(k=>[k,this.all(k)]))};this.download('easybill-local-backup.json',JSON.stringify(payload,null,2),'application/json;charset=utf-8');},
  unprotectCsvCell(value){return String(value??'').replace(/^'(?=\s*[=+@])/,'').replace(/^'(?=\s*-(?=[=+@\s]))/,'');},
  parseCSV(text){const rows=[];let row=[],cell='',quoted=false;for(let i=0;i<text.length;i++){const c=text[i];if(quoted){if(c==='"'&&text[i+1]==='"'){cell+='"';i++;}else if(c==='"')quoted=false;else cell+=c;}else if(c==='"')quoted=true;else if(c===','){row.push(cell);cell='';}else if(c==='\n'){row.push(cell.replace(/\r$/,''));rows.push(row);row=[];cell='';}else cell+=c;}if(quoted)throw Error('CSV has an unclosed quoted field.');if(cell.length||row.length){row.push(cell.replace(/\r$/,''));rows.push(row);}return rows.filter(r=>r.some(v=>v.trim()!==''));},
  async importProducts(e){const file=e.target.files?.[0];if(!file)return;const status=document.getElementById('ops-import-status');try{if(file.size>10*1024*1024)throw Error('CSV must be 10 MB or smaller.');const parsed=this.parseCSV(await file.text());if(parsed.length<2)throw Error('CSV must contain a header and at least one row.');const headers=parsed.shift().map(h=>h.trim());const required=['name','price'];if(required.some(h=>!headers.includes(h)))throw Error('Required columns: name, price. Download the sample template.');const candidates=parsed.map((values,index)=>{const r=Object.fromEntries(headers.map((h,i)=>[h,this.unprotectCsvCell(values[i]??'')]));const price=Number(r.price),gst=Number(r.gstRate||0),stock=Number(r.stock||0);const errors=[];if(!r.name.trim())errors.push('name required');if(!Number.isFinite(price)||price<0)errors.push('price invalid');if(!Number.isFinite(gst)||gst<0||gst>100)errors.push('GST must be 0–100');if(!Number.isFinite(stock)||stock<0)errors.push('stock invalid');if(r.barcode&&parsed.some((other,j)=>j!==index&&headers.includes('barcode')&&other[headers.indexOf('barcode')]===r.barcode))errors.push('duplicate barcode in file');return {row:r,errors,line:index+2};});const bad=candidates.filter(c=>c.errors.length);document.getElementById('ops-import-preview').innerHTML=`<p>${candidates.length} rows checked; ${bad.length} invalid. ${bad.length?'Nothing has been imported. Fix errors and retry.':'All rows valid. Confirm to apply updates/additions.'}</p>${this.table(bad.map(b=>({line:b.line,errors:b.errors.join('; '),name:b.row.name})),['line','name','errors'])}${bad.length?'':`<button class="btn btn-primary" onclick="Operations.commitImport()">Confirm import ${candidates.length} rows</button>`}`;this._pendingImport=bad.length?null:candidates;status.textContent=bad.length?'Import blocked by validation errors.':'Validation passed; no changes made yet.';}catch(err){status.textContent=err.message;this._pendingImport=null;}e.target.value='';this.captureDraft();},
  async commitImport(){if(!this.requireManager()||!this._pendingImport)return;const rows=this.all('products');const localSkus=new Map(rows.filter(product=>product.sku).map(product=>[product.id,product.sku]));const candidates=this._pendingImport;const mapped=candidates.map(c=>{const r=c.row;const old=rows.find(p=>(r.id&&p.id===r.id)||(r.barcode&&p.barcode===r.barcode));const hsn=r.hsn?.trim()||old?.hsn||old?.hsnSac||old?.hsn_sac||'';return {old,r,cloudId:old?.id||(globalThis.crypto?.randomUUID?this.id():null),values:{name:r.name.trim(),barcode:r.barcode||'',sku:r.sku||old?.sku||'',hsn,price:Number(r.price),purchasePrice:r.purchasePrice?.trim()?Number(r.purchasePrice):(old?.purchasePrice??old?.costPrice??0),gstRate:Number(r.gstRate||0),stock:Number(r.stock||0),unit:r.unit||'Pcs',trackStock:String(r.trackStock||'true').toLowerCase()!=='false'}};});if(Cloud.user){try{const payload=mapped.map(({old,cloudId,values})=>({id:cloudId,name:values.name,barcode:values.barcode||null,hsn_sac:values.hsn||null,unit:values.unit,unit_price:values.price,purchase_price:values.purchasePrice,gst_rate:values.gstRate,current_stock:values.stock,low_stock_threshold:old?.lowStockThreshold||5,track_stock:values.trackStock,description:old?.description||null,image_url:old?.image||null,manufacturing_date:old?.manufacturingDate||null,expiry_date:old?.expiryDate||null}));const {error}=await Cloud.client.rpc('bulk_import_products',{p_business_id:Cloud.businessId,p_rows:payload});if(error)throw error;await Cloud.refreshBusinessProducts();const refreshed=this.all('products');for(const product of refreshed){if(localSkus.has(product.id))product.sku=localSkus.get(product.id);}for(const {cloudId,values} of mapped){const product=refreshed.find(item=>item.id===cloudId);if(product)product.sku=values.sku;}Storage.replaceLocal('products',refreshed);}catch(err){Utils.toast(`Import was not committed to cloud: ${err.message}`,'error');return;}}else{for(const {old,values} of mapped){if(old)Object.assign(old,values);else rows.push({id:this.id(),...values});}Storage.replaceLocal('products',rows);}this.audit('products.import','products','bulk',`Imported ${candidates.length} product rows`);if(!Cloud.user)Storage.set('offline_outbox',[...this.all('offline_outbox'),{id:this.id(),kind:'product-import',status:'local-only',createdAt:new Date().toISOString(),message:`${candidates.length} products imported locally`}]);this._pendingImport=null;Utils.toast(Cloud.user?'Product import committed to cloud.':'Products imported locally.','success');this.clearDraft('data');this.show('data');},
  async syncPendingInvoices() {
    if (!Cloud.user || !Cloud.client || !Cloud.businessId || !navigator.onLine) return;
    const rows = this.all('offline_outbox'); let changed = false;
    for (const row of rows) {
      if (row.kind !== 'invoice' || row.status === 'synced' || !row.invoice) continue;
      try {
        const invoice = { ...row.invoice, status: 'paid', clientTransactionId: row.id };
        const saved = await Cloud.saveInvoice(invoice, invoice.id);
        if (!saved) throw new Error('Server did not return the saved invoice.');
        row.status = 'synced'; row.message = 'Server-confirmed'; row.syncedAt = new Date().toISOString();
        const localInvoices = this.all('invoices'); const ix = localInvoices.findIndex(i=>i.id===invoice.id);
        if (ix >= 0) localInvoices[ix] = { ...saved, syncStatus: 'synced' }; else localInvoices.unshift({ ...saved, syncStatus: 'synced' });
        Storage.replaceLocal('invoices', localInvoices); changed = true;
      } catch (error) { row.status = 'pending'; row.message = String(error.message || 'Sync failed'); changed = true; }
    }
    if (changed) Storage.replaceLocal('offline_outbox', rows);
  },
  retryOutbox(){const rows=this.all('offline_outbox');rows.forEach(r=>{if(r.status!=='synced')r.status='pending';});Storage.replaceLocal('offline_outbox',rows);this.syncPendingInvoices().then(()=>{Utils.toast('Pending invoices were retried where possible. Other operational records remain queued until their cloud workflow is connected.','info');this.show('data');});}
};
if (typeof document !== 'undefined' && document.addEventListener) ['input','change'].forEach(type => document.addEventListener(type, event => { if (event.target?.closest?.('#ops-panel')) Operations.captureDraft(); }));
if (typeof window !== 'undefined') window.addEventListener('online', () => { if (typeof Operations !== 'undefined') Operations.syncPendingInvoices(); });
// Keep an open Returns tab in step with new sales (this window, or another window of the app).
if (typeof window !== 'undefined') {
  window.addEventListener('easybill:invoices-changed', () => { if (typeof Operations !== 'undefined') Operations.scheduleReturnInvoiceRefresh(); });
  window.addEventListener('storage', event => { if (event.key === Storage.PREFIX + 'invoices' && typeof Operations !== 'undefined') Operations.scheduleReturnInvoiceRefresh(); });
}
