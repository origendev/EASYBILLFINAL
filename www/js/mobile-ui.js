/* ============================================
   EASYBILL — Mobile UI helpers (Android / Capacitor, www/ only)
   PRESENTATION ONLY. This file never reads or writes business data, never calls
   Storage / Cloud / POS methods and never changes calculations. It only toggles CSS
   classes and sets cosmetic attributes so the mobile layout in css/styles.css can:
     1. turn the POS "Current sale" panel into a collapsible bottom sheet,
     2. collapse the POS customer card into a one-line summary,
     3. scale invoice previews to the screen width (tap to zoom),
     4. keep a focused field visible above the on-screen keyboard.
   Everything is a no-op above 768px, so the desktop layout is never touched.
   ============================================ */
(function () {
  'use strict';

  var mq = window.matchMedia('(max-width: 768px)');
  var isMobile = function () { return mq.matches; };
  var raf = window.requestAnimationFrame || function (fn) { return setTimeout(fn, 16); };
  var lastTouch = 0;

  /* ---------- 1. POS bottom sheet ---------- */
  function sheetSet(open) {
    var panel = document.querySelector('.pos-bill-panel');
    var ws = document.querySelector('.pos-workspace');
    if (!panel || !ws) { document.body.classList.remove('pos-sheet-open'); return; }
    panel.classList.toggle('is-open', !!open);
    ws.classList.toggle('pos-sheet-open', !!open);
    document.body.classList.toggle('pos-sheet-open', !!open);
    var heading = panel.querySelector('.pos-bill-heading');
    if (heading) heading.setAttribute('aria-expanded', open ? 'true' : 'false');
  }

  function syncPosSheet() {
    var panel = document.querySelector('.pos-bill-panel');
    if (!panel) { document.body.classList.remove('pos-sheet-open'); return; }
    var heading = panel.querySelector('.pos-bill-heading');
    if (!heading) return;
    if (!heading.hasAttribute('role')) {
      heading.setAttribute('role', 'button');
      heading.setAttribute('tabindex', '0');
      heading.setAttribute('aria-expanded', panel.classList.contains('is-open') ? 'true' : 'false');
    }
    var totalEl = document.getElementById('pos-checkout-total');
    var total = totalEl ? totalEl.textContent.trim() : '';
    if (heading.getAttribute('data-total') !== total) heading.setAttribute('data-total', total);
  }

  /* ---------- 2. POS customer card: one-line summary ---------- */
  function syncCustomerCard() {
    var card = document.querySelector('.pos-customer-card');
    var select = document.getElementById('pos-customer');
    if (!card || !select) return;
    var btn = card.querySelector('.m-customer-summary');
    if (!btn) {
      btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'm-customer-summary';
      btn.setAttribute('aria-expanded', 'false');
      card.insertBefore(btn, card.firstChild);
      card.classList.add('m-collapsible');
    }
    var opt = select.options[select.selectedIndex];
    var label = opt ? opt.textContent.trim() : 'Walk-in customer';
    if (btn.getAttribute('data-label') !== label) {
      btn.setAttribute('data-label', label);
      btn.textContent = '';
      var k = document.createElement('span'); k.className = 'm-cs-k'; k.textContent = 'Customer';
      var v = document.createElement('span'); v.className = 'm-cs-v'; v.textContent = label;
      btn.appendChild(k); btn.appendChild(v);
    }
  }

  /* ---------- 3. Invoice preview: fit to width, tap to zoom ---------- */
  function applyFit(stateBox, target, natural, avail) {
    if (!stateBox || !target || !natural || avail <= 0) return;
    var fit = Math.max(0.3, Math.min(1, avail / natural));
    var mode = stateBox.getAttribute('data-zoom') || 'fit';
    var scale = mode === 'read' ? Math.min(1, Math.max(fit, 0.78)) : fit;
    scale = Math.round(scale * 1000) / 1000;
    // always re-apply: the preview markup is replaced on every re-render
    target.style.setProperty('zoom', String(scale), 'important');
    var hint = mode === 'read' ? 'Tap to fit the page' : (fit < 0.78 ? 'Tap to zoom in' : '');
    if (stateBox.getAttribute('data-hint') !== hint) stateBox.setAttribute('data-hint', hint);
  }

  function syncInvoicePreviews() {
    // Settings > Invoice & Print Customization (invoice tab)
    var host = document.getElementById('ebs-preview');
    if (host) {
      var wrap = host.querySelector(':scope > div[style*="zoom"]');
      var inv = wrap && wrap.querySelector('.eb-invoice');
      if (wrap && inv) {
        host.classList.add('m-zoomable');
        var cs = getComputedStyle(host);
        var avail = host.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
        var natural = (Number(inv.getAttribute('data-width')) || 718) + 28;
        applyFit(host, wrap, natural, avail);
      } else {
        host.classList.remove('m-zoomable');
        host.removeAttribute('data-hint');
      }
    }
    // Invoice preview modal (Sales / POS receipts)
    var sheet = document.querySelector('.eb-sheet');
    if (sheet) {
      var invoice = sheet.querySelector('.eb-invoice');
      var body = sheet.parentElement;
      if (invoice && body) {
        sheet.classList.add('m-zoomable');
        var bs = getComputedStyle(body);
        var avail2 = body.clientWidth - parseFloat(bs.paddingLeft) - parseFloat(bs.paddingRight);
        var natural2 = (Number(invoice.getAttribute('data-width')) || 718) + 24;
        applyFit(sheet, sheet, natural2, avail2);
      }
    }
  }

  function toggleZoom(box) {
    var mode = box.getAttribute('data-zoom') === 'read' ? 'fit' : 'read';
    box.setAttribute('data-zoom', mode);
    syncInvoicePreviews();
  }

  /* ---------- 4. Cosmetic accessibility labels ---------- */
  function labelHeaderButton() {
    var b = document.querySelector('.header-actions .btn-primary');
    if (b && !b.getAttribute('aria-label')) b.setAttribute('aria-label', 'Open Point of Sale');
  }

  /* ---------- run ---------- */
  var queued = false;
  function enhance() {
    queued = false;
    if (!isMobile()) { document.body.classList.remove('pos-sheet-open'); return; }
    syncPosSheet();
    syncCustomerCard();
    syncInvoicePreviews();
    labelHeaderButton();
  }
  function schedule() { if (!queued) { queued = true; raf(enhance); } }

  document.addEventListener('click', function (e) {
    if (!isMobile()) return;
    var t = e.target;
    // POS sheet toggle (ignore the clear-sale button inside the heading)
    var heading = t.closest && t.closest('.pos-bill-heading');
    if (heading && !t.closest('button')) {
      sheetSet(!document.querySelector('.pos-bill-panel').classList.contains('is-open'));
      return;
    }
    // backdrop: the dimmed area is the workspace itself
    if (t.classList && t.classList.contains('pos-workspace') && t.classList.contains('pos-sheet-open')) {
      sheetSet(false);
      return;
    }
    var cs = t.closest && t.closest('.m-customer-summary');
    if (cs) {
      var card = cs.parentElement;
      var open = !card.classList.contains('is-open');
      card.classList.toggle('is-open', open);
      cs.setAttribute('aria-expanded', open ? 'true' : 'false');
      return;
    }
    var zoomBox = t.closest && t.closest('.m-zoomable');
    if (zoomBox) toggleZoom(zoomBox);
  }, false);

  document.addEventListener('keydown', function (e) {
    if (!isMobile()) return;
    var t = e.target;
    if ((e.key === 'Enter' || e.key === ' ') && t.classList && t.classList.contains('pos-bill-heading')) {
      e.preventDefault();
      sheetSet(!document.querySelector('.pos-bill-panel').classList.contains('is-open'));
    }
    if (e.key === 'Escape' && document.body.classList.contains('pos-sheet-open')) sheetSet(false);
  }, false);

  // Customer changes update the one-line summary
  document.addEventListener('change', function (e) {
    if (e.target && e.target.id === 'pos-customer') schedule();
  }, false);

  // Keep the focused field visible when the Android keyboard opens
  document.addEventListener('touchstart', function () { lastTouch = Date.now(); }, { passive: true });
  document.addEventListener('focusin', function (e) {
    if (!isMobile()) return;
    var el = e.target;
    if (!el || !/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return;
    if (Date.now() - lastTouch > 800) return; // only for user-initiated focus
    setTimeout(function () {
      try { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (_) { /* ignore */ }
    }, 320);
  });

  window.addEventListener('resize', schedule);
  window.addEventListener('orientationchange', schedule);
  if (mq.addEventListener) mq.addEventListener('change', schedule);

  function start() {
    var target = document.body;
    new MutationObserver(schedule).observe(target, { childList: true, subtree: true });
    schedule();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
