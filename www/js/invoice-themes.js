const InvoiceThemes = {
    INVOICE_LAYOUTS: [
        { id: 'professional', name: 'EasyBILL Professional', desc: 'Accent bar, info panels, dark table header' },
        { id: 'classic',      name: 'GST Classic',           desc: 'Formal boxed tax invoice with grid table' },
        { id: 'modern',       name: 'Modern Professional',   desc: 'Bold colour header and footer bands' },
        { id: 'minimal',      name: 'Elegant Minimal',       desc: 'Airy, understated, hairline rules' },
        { id: 'landscape',    name: 'Landscape Wide',        desc: 'A4 landscape with extra item columns' }
    ],
    THERMAL_LAYOUTS: [
        { id: 'classic',  name: 'Classic Shop Receipt', desc: 'Centered header, clear separators' },
        { id: 'compact',  name: 'Compact Receipt',      desc: 'Minimal header, tight rows' },
        { id: 'detailed', name: 'Detailed Receipt',     desc: 'Tax, discount and payment details' },
        { id: 'bold',     name: 'Bold Total Receipt',   desc: 'Big boxed total and thank-you' }
    ],
    COLORS: [
        { name: 'Jade green', hex: '#687C3E' },
        { name: 'Olive green', hex: '#596b22' },
        { name: 'Blue',        hex: '#1d4ed8' },
        { name: 'Purple',      hex: '#6d28d9' },
        { name: 'Grey',        hex: '#4b5563' },
        { name: 'Green',       hex: '#15803d' }
    ],
    DEFAULT_FOOTER: 'Thank you for your business! We look forward to serving you again.',
    PORTRAIT_W: 718,   // CSS px = 190 mm (A4 minus 10 mm margins)
    LANDSCAPE_W: 1047, // CSS px = 277 mm

    /* ---------------- preferences ---------------- */
    defaults() {
        return {
        invoice: { layout: 'professional', color: '#687C3E', footer: this.DEFAULT_FOOTER, terms: '',
            showLogo: true, showBizDetails: true, showSignature: true, showFooter: true, footerAlign: 'center', footerSize: 'medium' },
        thermal: { layout: 'classic', width: 80, footer: this.DEFAULT_FOOTER }
        };
    },
    _key() { return ((typeof Storage !== 'undefined' && Storage.PREFIX) || 'easybill_') + 'print_prefs_' + ((typeof Cloud !== 'undefined' && Cloud.businessId) || 'local'); },
    _clean(raw) {
        const d = this.defaults();
        const i = Object.assign({}, d.invoice, raw?.invoice || {});
        const t = Object.assign({}, d.thermal, raw?.thermal || {});
        if (!this.INVOICE_LAYOUTS.some(l => l.id === i.layout)) i.layout = d.invoice.layout;
        if (!/^#[0-9a-f]{6}$/i.test(String(i.color))) i.color = d.invoice.color;
        if (!['left', 'center', 'right'].includes(i.footerAlign)) i.footerAlign = 'center';
        if (!['small', 'medium', 'large'].includes(i.footerSize)) i.footerSize = 'medium';
        ['showLogo', 'showBizDetails', 'showSignature', 'showFooter'].forEach(k => { i[k] = i[k] !== false; });
        i.footer = String(i.footer ?? ''); i.terms = String(i.terms ?? '');
        if (!this.THERMAL_LAYOUTS.some(l => l.id === t.layout)) t.layout = d.thermal.layout;
        t.width = Number(t.width) === 58 ? 58 : 80;
        t.footer = String(t.footer ?? '');
        return { invoice: i, thermal: t };
    },
    load() {
        try { const raw = localStorage.getItem(this._key()); return this._clean(raw ? JSON.parse(raw) : null); }
        catch (e) { return this._clean(null); }
    },
    save(prefs) {
        try { localStorage.setItem(this._key(), JSON.stringify(this._clean(prefs))); return true; }
        catch (e) { console.error('Print preferences save error:', e); return false; }
    },

    /* ---------------- colour helpers ---------------- */
    _rgb(hex) { const n = parseInt(hex.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; },
    _hex(rgb) { return '#' + rgb.map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join(''); },
    _mix(hex, target, t) { const a = this._rgb(hex), b = this._rgb(target); return this._hex(a.map((v, k) => v + (b[k] - v) * t)); },
    _lum(hex) { const [r, g, b] = this._rgb(hex).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; },
    _on(hex) { return this._lum(hex) > 0.4 ? '#1a1a1a' : '#ffffff'; },
    _vars(color) {
        const cd = this._mix(color, '#000000', 0.28);
        return `--c:${color};--cd:${cd};--ct:${this._mix(color, '#ffffff', 0.91)};--cl:${this._mix(color, '#ffffff', 0.78)};--on:${this._on(color)};--ond:${this._on(cd)};`;
    },

    /* ---------------- A4 invoice ---------------- */
    CSS: `
        .eb-invoice, .eb-invoice * { box-sizing: border-box; }
        .eb-invoice { width: 718px; margin: 0 auto; background: #fff; color: #262925; --ink: #262925; --muted: #6b6f66; --line: #e3e6da;
        font-family: 'Inter', Arial, Helvetica, sans-serif; font-size: 11px; line-height: 1.5; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
        .eb-invoice.lay-landscape { width: 1047px; }
        .eb-invoice h1, .eb-invoice h2 { margin: 0; }
        .eb-invoice .eb-logo { display: block; max-height: 56px; max-width: 170px; margin-bottom: 8px; object-fit: contain; }
        .eb-invoice .eb-biz-name { font-family: 'Outfit', 'Inter', Arial, sans-serif; font-size: 22px; font-weight: 800; line-height: 1.2; margin-bottom: 4px; letter-spacing: -0.3px; overflow-wrap: anywhere; }
        .eb-invoice .eb-biz-lines { color: var(--muted); font-size: 10.5px; line-height: 1.55; overflow-wrap: anywhere; }
        .eb-invoice .eb-biz-lines b { color: var(--ink); font-weight: 600; }
        .eb-invoice .eb-doc-title { font-family: 'Outfit', 'Inter', Arial, sans-serif; font-size: 23px; font-weight: 800; letter-spacing: 1.5px; color: var(--c); line-height: 1.1; }
        .eb-invoice .eb-meta { border-collapse: collapse; margin-left: auto; margin-top: 10px; }
        .eb-invoice .eb-meta td { padding: 2px 0 2px 14px; font-size: 10.5px; vertical-align: top; }
        .eb-invoice .eb-meta td:first-child { color: var(--muted); }
        .eb-invoice .eb-meta td:last-child { font-weight: 700; text-align: right; }
        .eb-invoice .eb-label { font-size: 9px; font-weight: 700; letter-spacing: 1.4px; text-transform: uppercase; color: var(--c); margin: 0 0 6px; }
        .eb-invoice .eb-panel-name { font-size: 13px; font-weight: 700; margin-bottom: 2px; overflow-wrap: anywhere; }
        .eb-invoice .eb-panel-lines { color: var(--muted); font-size: 10.5px; line-height: 1.55; overflow-wrap: anywhere; }
        .eb-invoice .eb-kv { display: flex; justify-content: space-between; gap: 10px; font-size: 10.5px; padding: 1.5px 0; }
        .eb-invoice .eb-kv > span:first-child { color: var(--muted); }
        .eb-invoice .eb-kv > span:last-child { font-weight: 600; text-align: right; overflow-wrap: anywhere; }
        .eb-invoice .eb-pill { display: inline-block; padding: 1px 9px; border-radius: 99px; font-size: 9px; font-weight: 800; letter-spacing: 0.8px; border: 1px solid transparent; }
        .eb-invoice .eb-pill.paid { background: #e4efcf; color: #44531a; border-color: #c5d8a0; }
        .eb-invoice .eb-pill.partial { background: #fdf0d5; color: #8a5a0a; border-color: #f0d9a3; }
        .eb-invoice .eb-pill.pending { background: #eeeeea; color: #4d504a; border-color: #d9dbd3; }
        .eb-invoice .eb-parties { display: flex; gap: 14px; margin: 16px 0 18px; }
        .eb-invoice .eb-panel { flex: 1 1 0; min-width: 0; border: 1px solid var(--line); border-left: 3px solid var(--c); background: #fafbf8; border-radius: 4px; padding: 10px 12px; }

        .eb-invoice .eb-items { width: 100%; border-collapse: collapse; table-layout: fixed; }
        .eb-invoice .eb-items thead th { background: var(--cd); color: var(--ond); font-size: 9px; font-weight: 700; letter-spacing: 0.7px; text-transform: uppercase; padding: 8px 6px; text-align: left; border-bottom: 2px solid var(--c); }
        .eb-invoice .eb-items th.num, .eb-invoice .eb-items td.num { text-align: right; }
        .eb-invoice .eb-items th.ctr, .eb-invoice .eb-items td.ctr { text-align: center; }
        .eb-invoice .eb-items tbody td { padding: 7px 6px; font-size: 10.5px; border-bottom: 1px solid var(--line); vertical-align: top; overflow-wrap: anywhere; word-break: break-word; }
        .eb-invoice .eb-items tbody tr:nth-child(even) td { background: #f8f9f6; }
        .eb-invoice .eb-items td.item-name { font-weight: 600; }
        .eb-invoice .eb-items td.amt { font-weight: 700; }

        .eb-invoice .eb-bottom { padding-top: 16px; }
        .eb-invoice .eb-summary { display: flex; justify-content: space-between; align-items: flex-start; gap: 20px; }
        .eb-invoice .eb-words { flex: 1 1 auto; min-width: 0; border: 1px solid var(--line); border-radius: 4px; padding: 10px 12px; background: #fafbf8; }
        .eb-invoice .eb-words-text { font-size: 11px; font-weight: 600; line-height: 1.5; }
        .eb-invoice .eb-totals { flex: 0 0 255px; }
        .eb-invoice .eb-trow { display: flex; justify-content: space-between; padding: 4px 2px; font-size: 11px; color: var(--muted); border-bottom: 1px solid var(--line); }
        .eb-invoice .eb-trow span:last-child { color: var(--ink); font-weight: 600; }
        .eb-invoice .eb-grand { display: flex; justify-content: space-between; align-items: center; margin-top: 8px; padding: 10px 12px; background: var(--ct); border: 1.5px solid var(--c); border-radius: 5px; }
        .eb-invoice .eb-grand span:first-child { font-size: 10px; font-weight: 800; letter-spacing: 1.2px; text-transform: uppercase; color: var(--cd); }
        .eb-invoice .eb-grand span:last-child { font-family: 'Outfit', 'Inter', Arial, sans-serif; font-size: 20px; font-weight: 800; color: var(--ink); }
        .eb-invoice .eb-notes { margin-top: 16px; border-top: 1px solid var(--line); padding-top: 10px; }
        .eb-invoice .eb-notes-block + .eb-notes-block { margin-top: 8px; }
        .eb-invoice .eb-notes-text { font-size: 10px; color: var(--muted); line-height: 1.55; white-space: pre-line; overflow-wrap: anywhere; }
        .eb-invoice .eb-sign-row { display: flex; justify-content: flex-end; margin-top: 18px; }
        .eb-invoice .eb-sign { flex: 0 0 200px; text-align: center; }
        .eb-invoice .eb-sign-for { font-size: 9.5px; color: var(--muted); margin-bottom: 40px; overflow-wrap: anywhere; }
        .eb-invoice .eb-sign-line { border-top: 1px solid var(--ink); padding-top: 4px; font-size: 10px; font-weight: 600; }
        .eb-invoice .eb-footmsg { margin-top: 14px; font-weight: 600; color: var(--cd); white-space: pre-line; overflow-wrap: anywhere; line-height: 1.5; }
        .eb-invoice .eb-brandline { margin-top: 12px; padding-top: 8px; border-top: 1px solid var(--line); text-align: center; font-size: 8.5px; letter-spacing: 0.5px; color: #9a9d94; }

        /* Layout 1 — Professional */
        .eb-invoice.lay-professional .eb-accent { height: 5px; background: var(--c); border-radius: 2px; margin-bottom: 18px; }
        .eb-invoice.lay-professional .eb-header { display: flex; justify-content: space-between; align-items: flex-start; gap: 24px; padding-bottom: 16px; border-bottom: 1px solid var(--line); }
        .eb-invoice.lay-professional .eb-doc { flex: 0 0 230px; text-align: right; }

        /* Layout 2 — GST Classic */
        .eb-invoice.lay-classic { border: 1.5px solid #222; }
        .eb-invoice.lay-classic .eb-titlebar { text-align: center; padding: 7px; background: var(--ct); border-bottom: 1.5px solid #222; font-size: 15px; font-weight: 800; letter-spacing: 3px; color: var(--cd); }
        .eb-invoice.lay-classic .eb-header { display: flex; border-bottom: 1px solid #222; }
        .eb-invoice.lay-classic .eb-brand { flex: 1 1 auto; min-width: 0; padding: 10px 12px; border-right: 1px solid #222; }
        .eb-invoice.lay-classic .eb-doc { flex: 0 0 250px; padding: 10px 12px; }
        .eb-invoice.lay-classic .eb-biz-name { font-size: 18px; color: var(--cd); }
        .eb-invoice.lay-classic .eb-parties { margin: 0; gap: 0; border-bottom: 1px solid #222; }
        .eb-invoice.lay-classic .eb-panel { border: 0; border-radius: 0; background: #fff; padding: 10px 12px; }
        .eb-invoice.lay-classic .eb-panel + .eb-panel { border-left: 1px solid #222; }
        .eb-invoice.lay-classic .eb-items thead th { background: var(--ct); color: var(--cd); border: 1px solid #222; border-top: 0; }
        .eb-invoice.lay-classic .eb-items tbody td { border: 1px solid #999; border-top: 0; background: #fff !important; }
        .eb-invoice.lay-classic .eb-items th:first-child, .eb-invoice.lay-classic .eb-items td:first-child { border-left: 0; }
        .eb-invoice.lay-classic .eb-items th:last-child, .eb-invoice.lay-classic .eb-items td:last-child { border-right: 0; }
        .eb-invoice.lay-classic .eb-bottom { padding: 0; }
        .eb-invoice.lay-classic .eb-summary { gap: 0; border-bottom: 1px solid #222; }
        .eb-invoice.lay-classic .eb-words { border: 0; border-right: 1px solid #222; border-radius: 0; background: #fff; align-self: stretch; padding: 10px 12px; }
        .eb-invoice.lay-classic .eb-totals { padding: 6px 12px; }
        .eb-invoice.lay-classic .eb-grand { border-radius: 0; }
        .eb-invoice.lay-classic .eb-notes { margin: 0; border-top: 0; padding: 10px 12px; border-bottom: 1px solid #222; }
        .eb-invoice.lay-classic .eb-sign-row { margin: 0; padding: 10px 12px 12px; }
        .eb-invoice.lay-classic .eb-footmsg, .eb-invoice.lay-classic .eb-brandline { margin-left: 12px; margin-right: 12px; }
        .eb-invoice.lay-classic .eb-brandline { margin-bottom: 8px; }

        /* Layout 3 — Modern */
        .eb-invoice.lay-modern .eb-band { display: flex; justify-content: space-between; align-items: center; gap: 20px; background: var(--c); color: var(--on); padding: 18px 22px; border-radius: 6px 6px 0 0; }
        .eb-invoice.lay-modern .eb-band .eb-biz-lines, .eb-invoice.lay-modern .eb-band .eb-biz-lines b { color: var(--on); opacity: 0.9; }
        .eb-invoice.lay-modern .eb-band .eb-biz-name { color: var(--on); }
        .eb-invoice.lay-modern .eb-band .eb-doc-title { color: var(--on); font-size: 32px; letter-spacing: 2px; }
        .eb-invoice.lay-modern .eb-strip { display: flex; gap: 28px; padding: 10px 22px; background: var(--ct); font-size: 10.5px; align-items: center; }
        .eb-invoice.lay-modern .eb-strip span.k { color: var(--muted); margin-right: 6px; }
        .eb-invoice.lay-modern .eb-strip b { font-weight: 700; }
        .eb-invoice.lay-modern .eb-parties { margin: 14px 0 16px; }
        .eb-invoice.lay-modern .eb-panel { border: 0; border-left: 0; background: var(--ct); border-radius: 6px; }
        .eb-invoice.lay-modern .eb-items thead th { background: var(--c); color: var(--on); border-bottom: 0; }
        .eb-invoice.lay-modern .eb-items tbody tr:nth-child(even) td { background: var(--ct); }
        .eb-invoice.lay-modern .eb-grand { background: var(--c); border-color: var(--c); }
        .eb-invoice.lay-modern .eb-grand span:first-child, .eb-invoice.lay-modern .eb-grand span:last-child { color: var(--on); }
        .eb-invoice.lay-modern .eb-words { background: var(--ct); border: 0; }
        .eb-invoice.lay-modern .eb-footband { margin-top: 16px; background: var(--cd); color: var(--ond); padding: 12px 22px; border-radius: 0 0 6px 6px; font-weight: 600; white-space: pre-line; overflow-wrap: anywhere; line-height: 1.5; }
        .eb-invoice.lay-modern .eb-footmsg { color: var(--cd); }

        /* Layout 4 — Minimal */
        .eb-invoice.lay-minimal { color: #3a3a3a; --muted: #85857f; --line: #e8e8e4; padding: 6px 6px 0; }
        .eb-invoice.lay-minimal .eb-center { text-align: center; padding: 6px 0 22px; }
        .eb-invoice.lay-minimal .eb-logo { margin: 0 auto 8px; }
        .eb-invoice.lay-minimal .eb-biz-name { font-family: Georgia, 'Times New Roman', serif; font-weight: 400; font-size: 19px; letter-spacing: 4px; text-transform: uppercase; }
        .eb-invoice.lay-minimal .eb-biz-lines { font-size: 9.5px; }
        .eb-invoice.lay-minimal .eb-doc-title { font-family: Georgia, 'Times New Roman', serif; font-weight: 400; font-size: 26px; letter-spacing: 11px; text-align: center; color: #3a3a3a; padding: 12px 0 14px; border-top: 1px solid var(--c); border-bottom: 1px solid var(--line); }
        .eb-invoice.lay-minimal .eb-two { display: flex; justify-content: space-between; gap: 30px; margin: 22px 0 24px; }
        .eb-invoice.lay-minimal .eb-label { color: #55554f; letter-spacing: 2px; }
        .eb-invoice.lay-minimal .eb-items thead th { background: #f0f0ec; color: #55554f; border-bottom: 0; font-weight: 600; letter-spacing: 1.4px; padding: 9px 6px; }
        .eb-invoice.lay-minimal .eb-items tbody td { border-bottom: 1px solid var(--line); padding: 9px 6px; }
        .eb-invoice.lay-minimal .eb-items tbody tr:nth-child(even) td { background: transparent; }
        .eb-invoice.lay-minimal .eb-words { border: 0; background: transparent; padding-left: 0; }
        .eb-invoice.lay-minimal .eb-grand { background: transparent; border: 0; border-top: 1px solid var(--c); border-radius: 0; margin-top: 6px; padding: 10px 2px; }
        .eb-invoice.lay-minimal .eb-grand span:first-child { color: #55554f; }
        .eb-invoice.lay-minimal .eb-grand span:last-child { color: var(--cd); }
        .eb-invoice.lay-minimal .eb-bottomcols { display: flex; justify-content: space-between; gap: 30px; margin-top: 26px; }
        .eb-invoice.lay-minimal .eb-bottomcols > div { flex: 1 1 0; min-width: 0; }
        .eb-invoice.lay-minimal .eb-footmsg { color: #55554f; font-weight: 500; }

        /* Layout 5 — Landscape */
        .eb-invoice.lay-landscape .eb-topbar { height: 6px; background: var(--c); border-radius: 3px; margin-bottom: 14px; }
        .eb-invoice.lay-landscape .eb-header { display: flex; justify-content: space-between; align-items: flex-start; gap: 24px; padding-bottom: 12px; }
        .eb-invoice.lay-landscape .eb-doc { text-align: right; flex: 0 0 280px; }
        .eb-invoice.lay-landscape .eb-doc-title { font-size: 28px; }
        .eb-invoice.lay-landscape .eb-info3 { display: flex; gap: 14px; margin-bottom: 14px; }
        .eb-invoice.lay-landscape .eb-info3 .eb-panel { border-left: 3px solid var(--c); }
        .eb-invoice.lay-landscape .eb-items tbody td { font-size: 11px; padding: 7px 8px; }
        .eb-invoice.lay-landscape .eb-items thead th { padding: 9px 8px; }
        .eb-invoice.lay-landscape .eb-summary { align-items: stretch; }
        .eb-invoice.lay-landscape .eb-leftcol { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 10px; }
        .eb-invoice.lay-landscape .eb-leftcol .eb-notes { margin: 0; }
        .eb-invoice.lay-landscape .eb-totals { flex: 0 0 300px; }
        .eb-invoice.lay-landscape .eb-lastrow { display: flex; justify-content: space-between; align-items: flex-end; gap: 20px; margin-top: 10px; }
        .eb-invoice.lay-landscape .eb-lastrow .eb-footmsg { flex: 1 1 auto; margin: 0; }
        .eb-invoice.lay-landscape .eb-lastrow .eb-sign-row { margin: 0 0 0 auto; }
        .eb-invoice.lay-landscape .eb-sign-for { margin-bottom: 14px; }
        .eb-invoice.lay-landscape .eb-bottom { padding-top: 10px; }
        .eb-invoice.lay-landscape .eb-brandline { margin-top: 6px; padding-top: 5px; }
        .eb-invoice.lay-landscape .eb-header { padding-bottom: 8px; }
        .eb-invoice.lay-landscape .eb-info3 { margin-bottom: 10px; }
        .eb-invoice.lay-landscape .eb-info3 .eb-panel { padding: 8px 12px; }
        .eb-invoice.lay-landscape .eb-items tbody td { padding: 5px 8px; }
        .eb-invoice.lay-landscape .eb-trow { padding: 3px 2px; }
        .eb-invoice.lay-landscape .eb-grand { margin-top: 6px; padding: 8px 12px; }
        .eb-invoice.lay-landscape .eb-topbar { margin-bottom: 10px; }

        .eb-sheet { background: #fff; padding: 28px; border-radius: 6px; width: fit-content; max-width: 100%; margin: 0 auto; overflow-x: auto; box-shadow: 0 1px 6px rgba(0,0,0,0.12); }
    `,

    ensureStyles() {
        if (document.getElementById('eb-invoice-css')) return;
        const s = document.createElement('style');
        s.id = 'eb-invoice-css';
        s.textContent = this.CSS + this.THERMAL_CSS;
        document.head.appendChild(s);
    },

    _statusInfo(status) {
        const s = String(status || '').toLowerCase();
        if (s === 'paid' || s === 'complete') return { label: 'PAID', cls: 'paid' };
        if (s === 'partial') return { label: 'PARTIALLY PAID', cls: 'partial' };
        if (s === 'offline-pending') return { label: 'PENDING SYNC', cls: 'pending' };
        if (!s || s === 'unpaid' || s === 'pending') return { label: s === 'pending' ? 'PENDING' : 'UNPAID', cls: 'pending' };
        return { label: s.replace(/[-_]/g, ' ').toUpperCase(), cls: 'pending' };
    },

    // Shared, display-only view of the invoice (no financial recalculation)
    _ctx(invoice, customer, settings, p) {
        const esc = (v) => Utils.escapeHtml(String(v ?? ''));
        const money = (v) => Utils.formatCurrency(v || 0);
        const items = invoice.items || [];
        const payments = Array.isArray(invoice.payments) ? invoice.payments : [];
        const bizName = settings.businessName || 'Your Business Name';
        const showDetails = p ? p.showBizDetails : true;
        const lines = [];
        if (showDetails) {
        if (settings.address) lines.push(esc(settings.address).replace(/\n/g, '<br>'));
        const pe = [settings.phone ? 'Phone: ' + esc(settings.phone) : '', settings.email ? 'Email: ' + esc(settings.email) : ''].filter(Boolean).join(' &nbsp;|&nbsp; ');
        if (pe) lines.push(pe);
        if (settings.website) lines.push('Web: ' + esc(settings.website));
        }
        if (settings.gstin) lines.push('<b>GSTIN: ' + esc(settings.gstin) + '</b>');
        return {
        esc, money, items, payments, bizName, invoice, customer, settings,
        halfGst: (invoice.totalGst || 0) / 2,
        isSameState: true, // unchanged from the original: CGST + SGST
        showGstAmt: items.some(it => it.gstAmount !== undefined && it.gstAmount !== null),
        showTaxable: items.some(it => it.taxableAmount !== undefined && it.taxableAmount !== null),
        status: this._statusInfo(invoice.status),
        refs: payments.map(x => x && x.reference).filter(Boolean),
        bizLines: lines.join('<br>'),
        custName: customer ? customer.name : (invoice.customerName || 'Walk-in Customer'),
        custLines: customer ? [
            customer.address ? esc(customer.address).replace(/\n/g, '<br>') : '',
            customer.phone ? 'Phone: ' + esc(customer.phone) : '',
            customer.email ? 'Email: ' + esc(customer.email) : '',
            customer.gstin ? 'GSTIN: ' + esc(customer.gstin) : ''
        ].filter(Boolean).join('<br>') : 'Walk-in sale',
        docTitle: settings.gstin ? 'TAX INVOICE' : 'INVOICE'
        };
    },

    _logo(c, p) { return (p.showLogo && c.settings.logo) ? `<img class="eb-logo" src="${c.esc(Cloud.assetUrl(c.settings.logo))}" alt="Logo" crossorigin="anonymous">` : ''; },
    _brand(c, p, cls = 'eb-brand') { return `<div class="${cls}">${this._logo(c, p)}<h2 class="eb-biz-name">${c.esc(c.bizName)}</h2><div class="eb-biz-lines">${c.bizLines}</div></div>`; },
    _metaRows(c) { return `<tr><td>Invoice No.</td><td>${c.esc(c.invoice.invoiceNumber || '')}</td></tr><tr><td>Date</td><td>${c.esc(Utils.formatDate(c.invoice.invoiceDate))}</td></tr>`; },
    _payRows(c) {
        const { esc, money, payments, status, refs, invoice } = c;
        return [
        invoice.paymentMethod ? `<div class="eb-kv"><span>Method</span><span>${esc(invoice.paymentMethod)}</span></div>` : '',
        `<div class="eb-kv"><span>Status</span><span><span class="eb-pill ${status.cls}">${esc(status.label)}</span></span></div>`,
        payments.length > 1 ? payments.map(x => `<div class="eb-kv"><span style="text-transform:capitalize">${esc(String(x.method || '').replace(/_/g, ' '))}</span><span>${money(x.amount)}</span></div>`).join('') : '',
        refs.length ? `<div class="eb-kv"><span>Reference</span><span>${esc(refs.join(', '))}</span></div>` : '',
        invoice.dueDate ? `<div class="eb-kv"><span>Due date</span><span>${esc(Utils.formatDate(invoice.dueDate))}</span></div>` : ''
        ].join('');
    },
    _billTo(c) { return `<div class="eb-label">Bill To</div><div class="eb-panel-name">${c.esc(c.custName)}</div><div class="eb-panel-lines">${c.custLines}</div>`; },
    _table(c, wide) {
        const { esc, money, items } = c;
        const cols = [
        { h: '#', c: 'ctr', w: wide ? '4%' : '5%', f: (it, i) => i + 1 },
        { h: 'Item Description', c: '', k: 'item-name', w: '', f: it => esc(it.name || '') },
        { h: 'HSN/SAC', c: '', w: wide ? '9%' : '11%', f: it => esc(it.hsn || '-') },
        { h: 'Qty', c: 'num', w: wide ? '6%' : '7%', f: it => esc(it.quantity || 0) },
        { h: 'Rate', c: 'num', w: wide ? '10%' : '12%', f: it => money(it.rate) }
        ];
        if (wide && c.showTaxable) cols.push({ h: 'Taxable', c: 'num', w: '11%', f: it => money(it.taxableAmount) });
        cols.push({ h: 'GST %', c: 'num', w: wide ? '6%' : '7%', f: it => esc(it.gstRate || 0) + '%' });
        if (c.showGstAmt) cols.push({ h: 'GST Amt', c: 'num', w: wide ? '10%' : '11%', f: it => money(it.gstAmount) });
        cols.push({ h: 'Amount', c: 'num', k: 'amt', w: wide ? '12%' : '14%', f: it => money(it.amount) });
        return `<table class="eb-items"><colgroup>${cols.map(k => `<col${k.w ? ` style="width:${k.w}"` : ''}>`).join('')}</colgroup>
        <thead><tr>${cols.map(k => `<th class="${k.c}">${k.h}</th>`).join('')}</tr></thead>
        <tbody>${items.map((it, i) => `<tr class="eb-keep">${cols.map(k => `<td class="${(k.c + ' ' + (k.k || '')).trim()}">${k.f(it, i)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
    },
    _words(c) { return `<div class="eb-words"><div class="eb-label">Amount in Words</div><div class="eb-words-text">${c.esc(Utils.numberToWords(Math.round(c.invoice.grandTotal || 0)))} Rupees Only</div></div>`; },
    _totals(c) {
        const { money, invoice } = c;
        return `<div class="eb-totals">
        <div class="eb-trow"><span>Subtotal</span><span>${money(invoice.subtotal)}</span></div>
        ${(invoice.totalDiscount || 0) > 0 ? `<div class="eb-trow"><span>Discount</span><span>-${money(invoice.totalDiscount)}</span></div>` : ''}
        ${(invoice.totalGst || 0) > 0 ? (c.isSameState
            ? `<div class="eb-trow"><span>CGST</span><span>${money(c.halfGst)}</span></div><div class="eb-trow"><span>SGST</span><span>${money(c.halfGst)}</span></div>`
            : `<div class="eb-trow"><span>IGST</span><span>${money(invoice.totalGst)}</span></div>`) : ''}
        <div class="eb-grand"><span>Grand Total</span><span>${money(invoice.grandTotal)}</span></div>
        </div>`;
    },
    _notes(c, p) {
        const notes = c.invoice.notes, terms = p.terms || c.invoice.terms;
        if (!notes && !terms) return '';
        return `<div class="eb-notes">
        ${notes ? `<div class="eb-notes-block"><div class="eb-label">Notes</div><div class="eb-notes-text">${c.esc(notes)}</div></div>` : ''}
        ${terms ? `<div class="eb-notes-block"><div class="eb-label">Terms &amp; Conditions</div><div class="eb-notes-text">${c.esc(terms)}</div></div>` : ''}
        </div>`;
    },
    _sign(c, p) { return p.showSignature ? `<div class="eb-sign-row"><div class="eb-sign"><div class="eb-sign-for">For ${c.esc(c.bizName)}</div><div class="eb-sign-line">Authorized Signatory</div></div></div>` : ''; },
    _footStyle(p) { return `text-align:${p.footerAlign};font-size:${{ small: 10, medium: 11.5, large: 14 }[p.footerSize]}px;`; },
    _foot(c, p) { return (p.showFooter && p.footer.trim()) ? `<div class="eb-footmsg" style="${this._footStyle(p)}">${c.esc(p.footer)}</div>` : ''; },
    _brandline() { return '<div class="eb-brandline">Generated with EasyBILL</div>'; },

    // opts.preview: omit the print/export id so the Settings preview never clashes with the real invoice
    buildInvoice(invoice, customer, settings, prefs, opts = {}) {
        const p = this._clean({ invoice: prefs }).invoice;
        const c = this._ctx(invoice, customer, settings || {}, p);
        const L = p.layout;
        const wide = L === 'landscape';
        const W = wide ? this.LANDSCAPE_W : this.PORTRAIT_W;
        const open = `<div class="eb-invoice lay-${L}" ${opts.preview ? '' : 'id="invoice-printable"'} data-width="${W}" data-orient="${wide ? 'l' : 'p'}" style="${this._vars(p.color)}">`;
        let body = '';

        if (L === 'professional') {
        body = `<div class="eb-accent"></div>
            <div class="eb-header eb-keep">${this._brand(c, p)}<div class="eb-doc"><h1 class="eb-doc-title">${c.docTitle}</h1><table class="eb-meta">${this._metaRows(c)}</table></div></div>
            <div class="eb-parties eb-keep"><div class="eb-panel">${this._billTo(c)}</div><div class="eb-panel"><div class="eb-label">Payment Information</div>${this._payRows(c)}</div></div>
            ${this._table(c)}
            <div class="eb-bottom eb-keep"><div class="eb-summary">${this._words(c)}${this._totals(c)}</div>${this._notes(c, p)}${this._sign(c, p)}${this._foot(c, p)}${this._brandline()}</div>`;
        } else if (L === 'classic') {
        body = `<div class="eb-titlebar">${c.docTitle}</div>
            <div class="eb-header eb-keep">${this._brand(c, p)}<div class="eb-doc"><div class="eb-label">Invoice Details</div><table class="eb-meta" style="margin-top:0">${this._metaRows(c)}</table></div></div>
            <div class="eb-parties eb-keep"><div class="eb-panel">${this._billTo(c)}</div><div class="eb-panel"><div class="eb-label">Payment Information</div>${this._payRows(c)}</div></div>
            ${this._table(c)}
            <div class="eb-bottom eb-keep"><div class="eb-summary">${this._words(c)}${this._totals(c)}</div>${this._notes(c, p)}${this._sign(c, p)}${this._foot(c, p)}${this._brandline()}</div>`;
        } else if (L === 'modern') {
        const foot = (p.showFooter && p.footer.trim()) ? `<div class="eb-footband" style="${this._footStyle(p)}">${c.esc(p.footer)}</div>` : '';
        body = `<div class="eb-band eb-keep">${this._brand(c, p, 'eb-brand')}<h1 class="eb-doc-title">${c.docTitle}</h1></div>
            <div class="eb-strip eb-keep"><span><span class="k">Invoice No.</span><b>${c.esc(c.invoice.invoiceNumber || '')}</b></span><span><span class="k">Date</span><b>${c.esc(Utils.formatDate(c.invoice.invoiceDate))}</b></span><span style="margin-left:auto"><span class="eb-pill ${c.status.cls}">${c.esc(c.status.label)}</span></span></div>
            <div class="eb-parties eb-keep"><div class="eb-panel">${this._billTo(c)}</div><div class="eb-panel"><div class="eb-label">Payment Information</div>${this._payRows(c)}</div></div>
            ${this._table(c)}
            <div class="eb-bottom eb-keep"><div class="eb-summary">${this._words(c)}${this._totals(c)}</div>${this._notes(c, p)}${this._sign(c, p)}${foot}</div>`;
        } else if (L === 'minimal') {
        body = `<div class="eb-center eb-keep">${this._logo(c, p)}<h2 class="eb-biz-name">${c.esc(c.bizName)}</h2></div>
            <h1 class="eb-doc-title eb-keep">${c.docTitle === 'TAX INVOICE' ? 'TAX INVOICE' : 'INVOICE'}</h1>
            <div class="eb-two eb-keep"><div><div class="eb-label">Issued To</div><div class="eb-panel-name">${c.esc(c.custName)}</div><div class="eb-panel-lines">${c.custLines}</div></div>
            <div style="flex:0 0 220px"><table class="eb-meta" style="margin-top:0">${this._metaRows(c)}</table></div></div>
            ${this._table(c)}
            <div class="eb-bottom eb-keep"><div class="eb-summary">${this._words(c)}${this._totals(c)}</div>
            <div class="eb-bottomcols"><div><div class="eb-label">Business</div><div class="eb-biz-lines">${c.bizLines}</div></div><div><div class="eb-label">Payment</div>${this._payRows(c)}</div></div>
            ${this._notes(c, p)}${this._sign(c, p)}${this._foot(c, p)}${this._brandline()}</div>`;
        } else { // landscape
        body = `<div class="eb-topbar"></div>
            <div class="eb-header eb-keep">${this._brand(c, p)}<div class="eb-doc"><h1 class="eb-doc-title">${c.docTitle}</h1><table class="eb-meta">${this._metaRows(c)}</table></div></div>
            <div class="eb-info3 eb-keep"><div class="eb-panel">${this._billTo(c)}</div><div class="eb-panel"><div class="eb-label">Payment Information</div>${this._payRows(c)}</div></div>
            ${this._table(c, true)}
            <div class="eb-bottom eb-keep"><div class="eb-summary"><div class="eb-leftcol">${this._words(c)}${this._notes(c, p)}</div>${this._totals(c)}</div><div class="eb-lastrow">${this._foot(c, p)}${this._sign(c, p)}</div>${this._brandline()}</div>`;
        }
        return open + body + '</div>';
    },

    /* ---------------- thermal receipt (black & white only) ---------------- */
    THERMAL_CSS: `
        .eb-thermal, .eb-thermal * { box-sizing: border-box; }
        .eb-thermal { background: #fff; color: #000; font-family: 'Courier New', Courier, monospace; line-height: 1.35; margin: 0 auto; padding: 2mm 0; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
        .eb-thermal.w58 { width: 48mm; font-size: 10px; }
        .eb-thermal.w80 { width: 72mm; font-size: 12px; }
        .eb-thermal .c { text-align: center; }
        .eb-thermal .b { font-weight: 700; }
        .eb-thermal .nm { font-size: 1.35em; font-weight: 700; line-height: 1.2; overflow-wrap: anywhere; }
        .eb-thermal .sm { font-size: 0.88em; overflow-wrap: anywhere; }
        .eb-thermal .sep { border-top: 1px dashed #000; margin: 4px 0; height: 0; }
        .eb-thermal .sep2 { border-top: 2px solid #000; margin: 4px 0; height: 0; }
        .eb-thermal .r { display: flex; justify-content: space-between; gap: 6px; align-items: baseline; }
        .eb-thermal .r > span:first-child { min-width: 0; overflow-wrap: anywhere; }
        .eb-thermal .r > span:last-child { text-align: right; white-space: nowrap; }
        .eb-thermal .it { margin: 3px 0; }
        .eb-thermal .it .n { overflow-wrap: anywhere; word-break: break-word; }
        .eb-thermal .ft { white-space: pre-line; text-align: center; margin-top: 6px; overflow-wrap: anywhere; }
        .eb-thermal.t-compact { line-height: 1.2; }
        .eb-thermal.t-compact.w58 { font-size: 9px; } .eb-thermal.t-compact.w80 { font-size: 10.5px; }
        .eb-thermal.t-compact .sep { margin: 2px 0; } .eb-thermal.t-compact .it { margin: 1px 0; }
        .eb-thermal.t-compact .nm { font-size: 1.15em; }
        .eb-thermal .ci { display: flex; gap: 4px; align-items: baseline; }
        .eb-thermal .ci .n { flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; }
        .eb-thermal .ci .q { flex: 0 0 auto; }
        .eb-thermal .ci .a { flex: 0 0 auto; text-align: right; min-width: 9ch; }
        .eb-thermal .tot { font-size: 1.25em; font-weight: 700; }
        .eb-thermal .bigbox { border: 2px solid #000; padding: 6px 4px; margin: 6px 0; text-align: center; }
        .eb-thermal .bigbox .lbl { font-size: 0.9em; letter-spacing: 3px; font-weight: 700; }
        .eb-thermal .bigbox .amt { font-size: 2em; font-weight: 700; line-height: 1.15; overflow-wrap: anywhere; }
        .eb-thermal .thanks { border-top: 2px double #000; border-bottom: 2px double #000; padding: 5px 2px; margin-top: 8px; font-weight: 700; text-align: center; white-space: pre-line; overflow-wrap: anywhere; }
        .eb-thermal-stage { background: #e9e9e6; padding: 12px; border-radius: 6px; display: flex; justify-content: center; }
        .eb-thermal-stage .eb-thermal { box-shadow: 0 1px 5px rgba(0,0,0,.25); padding: 4mm 2mm; }
    `,

    buildThermal(invoice, customer, settings, tp, opts = {}) {
        const t = this._clean({ thermal: tp }).thermal;
        const c = this._ctx(invoice, customer, settings || {}, null);
        const { esc, money, items, payments, refs } = c;
        const S = settings || {};
        const row = (a, b, cls = '') => `<div class="r ${cls}"><span>${a}</span><span>${b}</span></div>`;
        const sep = '<div class="sep"></div>', sep2 = '<div class="sep2"></div>';
        const date = esc(Utils.formatDate(invoice.invoiceDate));
        const num = esc(invoice.invoiceNumber || '');
        const head = (big) => `<div class="c">${big ? `<div class="nm" style="text-transform:uppercase">${esc(c.bizName)}</div>` : `<div class="nm">${esc(c.bizName)}</div>`}
        ${S.address ? `<div class="sm">${esc(S.address).replace(/\n/g, '<br>')}</div>` : ''}
        ${S.phone ? `<div class="sm">Ph: ${esc(S.phone)}</div>` : ''}
        ${S.gstin ? `<div class="sm">GSTIN: ${esc(S.gstin)}</div>` : ''}</div>`;
        const taxRows = () => {
        let h = row('Subtotal', money(invoice.subtotal));
        if ((invoice.totalDiscount || 0) > 0) h += row('Discount', '-' + money(invoice.totalDiscount));
        if ((invoice.totalGst || 0) > 0) h += c.isSameState ? row('CGST', money(c.halfGst)) + row('SGST', money(c.halfGst)) : row('IGST', money(invoice.totalGst));
        return h;
        };
        const footer = t.footer.trim() ? esc(t.footer) : '';
        const L = t.layout;
        let b = '';

        if (L === 'classic') {
        b = `${head(false)}${sep}${row('Bill No', num)}${row('Date', date)}${customer ? row('Customer', esc(customer.name)) : ''}${sep}
            ${items.map(it => `<div class="it"><div class="n">${esc(it.name || '')}</div>${row(`${esc(it.quantity || 0)} x ${money(it.rate)}`, money(it.amount))}</div>`).join('')}${sep}
            ${taxRows()}${sep2}${row('TOTAL', money(invoice.grandTotal), 'tot')}${sep2}
            ${invoice.paymentMethod ? row('Paid by', esc(invoice.paymentMethod)) : ''}
            ${footer ? `<div class="ft">${footer}</div>` : ''}`;
        } else if (L === 'compact') {
        b = `<div class="c"><div class="nm">${esc(c.bizName)}</div>${S.phone ? `<div class="sm">Ph: ${esc(S.phone)}</div>` : ''}</div>${sep}
            ${row(num, date)}${sep}
            ${items.map(it => `<div class="ci it"><span class="n">${esc(it.name || '')}</span><span class="q">x${esc(it.quantity || 0)}</span><span class="a">${money(it.amount)}</span></div>`).join('')}${sep}
            ${(invoice.totalGst || 0) > 0 ? row('GST incl.', money(invoice.totalGst), 'sm') : ''}
            ${row('TOTAL', money(invoice.grandTotal), 'tot')}
            ${footer ? `<div class="ft sm">${footer}</div>` : ''}`;
        } else if (L === 'detailed') {
        b = `${head(false)}${sep}${row('Invoice', num)}${row('Date', date)}
            ${customer ? row('Customer', esc(customer.name)) : ''}${customer?.gstin ? row('Cust GSTIN', esc(customer.gstin)) : ''}${sep}
            ${items.map((it, i) => `<div class="it"><div class="n b">${i + 1}. ${esc(it.name || '')}</div>
            <div class="sm">${it.hsn ? 'HSN ' + esc(it.hsn) + ' | ' : ''}GST ${esc(it.gstRate || 0)}%</div>
            ${row(`${esc(it.quantity || 0)} x ${money(it.rate)}`, money(it.amount))}</div>`).join('')}${sep}
            ${taxRows()}${sep2}${row('GRAND TOTAL', money(invoice.grandTotal), 'tot')}${sep2}
            <div class="sm">${esc(Utils.numberToWords(Math.round(invoice.grandTotal || 0)))} Rupees Only</div>${sep}
            ${invoice.paymentMethod ? row('Payment', esc(invoice.paymentMethod)) : ''}
            ${row('Status', esc(c.status.label))}
            ${payments.length > 1 ? payments.map(x => row(`&nbsp;${esc(String(x.method || '').replace(/_/g, ' '))}`, money(x.amount), 'sm')).join('') : ''}
            ${refs.length ? row('Ref', esc(refs.join(', ')), 'sm') : ''}
            ${footer ? `<div class="ft">${footer}</div>` : ''}`;
        } else { // bold
        b = `${head(true)}${sep}${row(num, date, 'sm')}${sep}
            ${items.map(it => `<div class="it">${row(`${esc(it.quantity || 0)} x ${esc(it.name || '')}`, money(it.amount))}</div>`).join('')}${sep}
            <div class="bigbox"><div class="lbl">TOTAL</div><div class="amt">${money(invoice.grandTotal)}</div></div>
            ${invoice.paymentMethod ? `<div class="c sm">Paid by ${esc(invoice.paymentMethod)}</div>` : ''}
            ${footer ? `<div class="thanks">${footer}</div>` : ''}`;
        }
        return `<div class="eb-thermal t-${L} w${t.width}" ${opts.preview ? '' : 'id="thermal-printable"'}>${b}</div>`;
    },

    thermalPrintCSS(width) {
        // NOTE: `size: <width> auto` is invalid CSS (auto cannot be combined with a length), so browsers
        // silently drop it and fall back to A4/Letter. Use a valid fallback height here; printThermalBill()
        // replaces it with the measured receipt height just before printing.
        return `@page { size: ${width}mm 297mm; margin: 0; }
        * { margin: 0; padding: 0; box-sizing: border-box; }
        html, body { background: #fff; width: ${width}mm; }
        ${this.THERMAL_CSS}`;
    },

    /* ---------------- Settings card ---------------- */
    _ui: { tab: 'invoice', draft: null },

    _previewData() {
        let inv = null;
        try { inv = (Storage.getAll('invoices') || []).find(i => i && Array.isArray(i.items) && i.items.length); } catch (e) { /* none */ }
        const settings = Object.assign({}, Storage.get('settings') || {});
        if (inv) {
        let cust = null;
        try { cust = inv.customerId ? Storage.getById('customers', inv.customerId) : null; } catch (e) { /* none */ }
        return { invoice: inv, customer: cust, settings, sample: false };
        }
        const sample = {
        invoiceNumber: 'SAMPLE-0001', invoiceDate: new Date().toISOString().slice(0, 10), status: 'paid', paymentMethod: 'Cash',
        items: [
            { name: 'Sample item with a long product description', hsn: '1234', quantity: 2, rate: 100, gstRate: 5, taxableAmount: 200, gstAmount: 10, amount: 210 },
            { name: 'Sample item 2', hsn: '5678', quantity: 1, rate: 250, gstRate: 12, taxableAmount: 250, gstAmount: 30, amount: 280 }
        ],
        subtotal: 450, totalDiscount: 0, totalGst: 40, grandTotal: 490, notes: 'Sample note', terms: ''
        };
        return { invoice: sample, customer: null, settings, sample: true };
    },

    // Used by Settings.render(): always starts from the saved preferences
    settingsSection() {
        this._ui.draft = this.load();
        this._ui.tab = 'invoice';
        return this.settingsCardHTML();
    },

    settingsCardHTML() {
        this.ensureStyles();
        if (!this._ui.draft) this._ui.draft = this.load();
        const d = this._ui.draft, tab = this._ui.tab;
        const e = (v) => Utils.escapeHtml(String(v ?? ''));
        const tabBtn = (id, label) => `<button type="button" class="btn ${tab === id ? 'btn-primary' : 'btn-secondary'}" onclick="InvoiceThemes.ui.tab('${id}')">${label}</button>`;
        const layoutCards = (list, current, scope) => `<div class="ebs-grid">${list.map(l => `
        <button type="button" class="ebs-opt ${current === l.id ? 'on' : ''}" onclick="InvoiceThemes.ui.set('${scope}','layout','${l.id}',true)">
            <strong>${l.name}</strong><small>${l.desc}</small></button>`).join('')}</div>`;
        const chk = (k, label) => `<label class="ebs-chk"><input type="checkbox" ${d.invoice[k] ? 'checked' : ''} onchange="InvoiceThemes.ui.set('invoice','${k}',this.checked)"> ${label}</label>`;
        let panel = '';
        if (tab === 'invoice') {
        const i = d.invoice;
        panel = `
            <div class="ebs-cols"><div class="ebs-controls">
            <label class="form-label">Layout</label>${layoutCards(this.INVOICE_LAYOUTS, i.layout, 'invoice')}
            <label class="form-label" style="margin-top:14px;">Theme colour</label>
            <div class="ebs-swatches">
                ${this.COLORS.map(k => `<button type="button" class="ebs-sw ${i.color.toLowerCase() === k.hex ? 'on' : ''}" title="${k.name}" style="background:${k.hex}" onclick="InvoiceThemes.ui.set('invoice','color','${k.hex}',true)"></button>`).join('')}
                <label class="ebs-sw ebs-custom ${this.COLORS.some(k => k.hex === i.color.toLowerCase()) ? '' : 'on'}" title="Custom colour"><input type="color" value="${e(i.color)}" oninput="InvoiceThemes.ui.set('invoice','color',this.value)" onchange="InvoiceThemes.ui.set('invoice','color',this.value,true)">+</label>
            </div>
            <div class="form-group" style="margin-top:14px;"><label class="form-label">Invoice footer message</label>
                <textarea class="form-control" rows="2" oninput="InvoiceThemes.ui.set('invoice','footer',this.value)">${e(i.footer)}</textarea></div>
            <div class="form-group"><label class="form-label">Invoice terms &amp; conditions</label>
                <textarea class="form-control" rows="3" placeholder="Leave empty to use the terms saved with each invoice" oninput="InvoiceThemes.ui.set('invoice','terms',this.value)">${e(i.terms)}</textarea></div>
            <div class="ebs-checks">${chk('showLogo', 'Show logo')}${chk('showBizDetails', 'Show address / phone / email')}${chk('showSignature', 'Show signature area')}${chk('showFooter', 'Show footer message')}</div>
            <div class="form-row" style="margin-top:10px;">
                <div class="form-group"><label class="form-label">Footer alignment</label>
                <select class="form-control" onchange="InvoiceThemes.ui.set('invoice','footerAlign',this.value)">${['left', 'center', 'right'].map(a => `<option value="${a}" ${i.footerAlign === a ? 'selected' : ''}>${a[0].toUpperCase() + a.slice(1)}</option>`).join('')}</select></div>
                <div class="form-group"><label class="form-label">Footer text size</label>
                <select class="form-control" onchange="InvoiceThemes.ui.set('invoice','footerSize',this.value)">${['small', 'medium', 'large'].map(a => `<option value="${a}" ${i.footerSize === a ? 'selected' : ''}>${a[0].toUpperCase() + a.slice(1)}</option>`).join('')}</select></div>
            </div>
            </div>
            <div class="ebs-previewcol"><label class="form-label">Preview <span class="ebs-hint" id="ebs-sample-note"></span></label><div class="ebs-preview" id="ebs-preview"></div></div></div>`;
        } else {
        const t = d.thermal;
        panel = `
            <div class="ebs-cols"><div class="ebs-controls">
            <label class="form-label">Receipt layout</label>${layoutCards(this.THERMAL_LAYOUTS, t.layout, 'thermal')}
            <label class="form-label" style="margin-top:14px;">Paper width</label>
            <div class="ebs-checks">${[58, 80].map(w => `<label class="ebs-chk"><input type="radio" name="ebs-w" ${t.width === w ? 'checked' : ''} onchange="InvoiceThemes.ui.set('thermal','width',${w},true)"> ${w} mm</label>`).join('')}</div>
            <div class="form-group" style="margin-top:14px;"><label class="form-label">Thermal thank-you / footer message</label>
                <textarea class="form-control" rows="2" oninput="InvoiceThemes.ui.set('thermal','footer',this.value)">${e(t.footer)}</textarea>
                <span class="form-hint">Thermal receipts are always printed in black and white.</span></div>
            </div>
            <div class="ebs-previewcol"><label class="form-label">Preview <span class="ebs-hint" id="ebs-sample-note"></span></label><div class="ebs-preview" id="ebs-preview"></div></div></div>`;
        }
        return `
        <style>
            .ebs-cols { display: flex; gap: 24px; flex-wrap: wrap; align-items: flex-start; }
            .ebs-controls { flex: 1 1 340px; min-width: 300px; }
            .ebs-previewcol { flex: 1 1 360px; min-width: 300px; }
            .ebs-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 8px; }
            .ebs-opt { text-align: left; padding: 10px 12px; border: 1.5px solid var(--border, #D6DECB); border-radius: 8px; background: transparent; color: inherit; cursor: pointer; font: inherit; display: flex; flex-direction: column; gap: 2px; }
            .ebs-opt small { opacity: .65; font-size: 11px; line-height: 1.3; }
            .ebs-opt.on { border-color: var(--jade-primary, #687C3E); background: var(--jade-tint, #F5F8F1); box-shadow: 0 0 0 2px rgba(104,124,62,.28); }
            .ebs-swatches { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
            .ebs-sw { width: 30px; height: 30px; border-radius: 50%; border: 2px solid #fff; box-shadow: 0 0 0 1px rgba(0,0,0,.25); cursor: pointer; padding: 0; position: relative; display: inline-flex; align-items: center; justify-content: center; font-weight: 700; color: #555; background: conic-gradient(#e11d48, #f59e0b, #16a34a, #0ea5e9, #7c3aed, #e11d48); overflow: hidden; }
            .ebs-sw.on { box-shadow: 0 0 0 2.5px #262925; }
            .ebs-custom input { position: absolute; inset: 0; opacity: 0; width: 100%; height: 100%; cursor: pointer; }
            .ebs-checks { display: flex; flex-wrap: wrap; gap: 8px 18px; }
            .ebs-chk { display: inline-flex; gap: 6px; align-items: center; font-size: 13px; cursor: pointer; }
            .ebs-preview { background: var(--jade-light, #EDF2E6); border-radius: 8px; padding: 12px; overflow: auto; max-height: 640px; }
            .ebs-hint { font-weight: 400; opacity: .6; font-size: 11px; }
        </style>
        <div class="card" id="ebs-card" style="margin-bottom: 24px;">
            <div class="card-header"><h3 class="card-title">Invoice &amp; Print Customization</h3></div>
            <div class="card-body">
            <div style="display:flex; gap:8px; margin-bottom:16px; flex-wrap:wrap;">${tabBtn('invoice', 'Invoice Print')}${tabBtn('thermal', 'Thermal Print')}</div>
            ${panel}
            <div style="margin-top:16px; display:flex; gap:10px; flex-wrap:wrap;">
                <button type="button" class="btn btn-primary" onclick="InvoiceThemes.ui.save()"><i data-lucide="save"></i> Save ${tab === 'invoice' ? 'Invoice' : 'Thermal'} Settings</button>
                <button type="button" class="btn btn-secondary" onclick="InvoiceThemes.ui.reset()">Reset to defaults</button>
            </div>
            </div>
        </div>`;
    },

    renderPreview() {
        const host = document.getElementById('ebs-preview');
        if (!host) return;
        const d = this._previewData();
        const note = document.getElementById('ebs-sample-note');
        if (note) note.textContent = d.sample ? '(sample data — your latest bill will be used once you have one)' : '(your latest bill)';
        try {
        if (this._ui.tab === 'invoice') {
            const wide = this._ui.draft.invoice.layout === 'landscape';
            const html = this.buildInvoice(d.invoice, d.customer, d.settings, this._ui.draft.invoice, { preview: true });
            host.innerHTML = `<div style="zoom:${wide ? 0.5 : 0.62}; background:#fff; width:fit-content; margin:0 auto; padding:14px; box-shadow:0 1px 5px rgba(0,0,0,.2)">${html}</div>`;
        } else {
            host.innerHTML = `<div class="eb-thermal-stage">${this.buildThermal(d.invoice, d.customer, d.settings, this._ui.draft.thermal, { preview: true })}</div>`;
        }
        } catch (err) { console.error('Preview error:', err); host.textContent = 'Preview unavailable.'; }
    },

    refreshCard() {
        const card = document.getElementById('ebs-card');
        if (!card) return;
        const tmp = document.createElement('div');
        tmp.innerHTML = this.settingsCardHTML();
        // replace only this card's own nodes (the <style> + card)
        const fresh = tmp.querySelector('#ebs-card');
        card.replaceWith(fresh);
        if (typeof Icons !== 'undefined' && Icons.renderAll) Icons.renderAll();
        this.renderPreview();
    },

    ui: {
        tab(id) { InvoiceThemes._ui.tab = id; InvoiceThemes.refreshCard(); },
        set(scope, key, value, rerender) {
        const d = InvoiceThemes._ui.draft;
        d[scope][key] = key === 'width' ? Number(value) : value;
        if (rerender) InvoiceThemes.refreshCard(); else InvoiceThemes.renderPreview();
        },
        save() {
        const tab = InvoiceThemes._ui.tab;
        const stored = InvoiceThemes.load();
        stored[tab] = JSON.parse(JSON.stringify(InvoiceThemes._ui.draft[tab]));
        if (InvoiceThemes.save(stored)) Utils.toast(`${tab === 'invoice' ? 'Invoice' : 'Thermal'} print settings saved`, 'success');
        else Utils.toast('Could not save print settings on this device.', 'error');
        },
        reset() {
        const tab = InvoiceThemes._ui.tab;
        InvoiceThemes._ui.draft[tab] = InvoiceThemes.defaults()[tab];
        InvoiceThemes.refreshCard();
        }
    },

    // Called from Settings.render() after the page HTML is in place
    mountSettings() {
        this.renderPreview();
    }
    };
