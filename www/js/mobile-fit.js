/* ============================================
   EASYBILL — Mobile fit helpers (phones / small tablets, <= 768px)
   PRESENTATION ONLY. This file never reads or writes business data and never calls Storage / Cloud / POS /
   Export / Settings methods. It only:
     1. tags the shared modal (#modal-overlay) with CSS classes so css/styles.css can compact the
        Add/Edit Product + Stock form and the POS invoice preview on phones;
     2. visually scales (CSS `zoom` on a wrapper) the on-screen invoice preview — in the POS preview modal and in
        Settings > Invoice & Print Customization — so it fits the screen width.
   The scaled element is a wrapper AROUND #invoice-printable, never the invoice itself, so PDF export (which clones
   #invoice-printable into an off-screen A4-width stage), Print Bill, Print Thermal and Word export see exactly the
   same markup and dimensions as before. Above 768px everything here is a no-op (desktop layout untouched).
   ============================================ */
(function () {
  'use strict';

  var mq = window.matchMedia('(max-width: 768px)');
  var isMobile = function () { return mq.matches; };
  var raf = window.requestAnimationFrame || function (fn) { return setTimeout(fn, 16); };
  var ZOOMED_SCALE = 0.75;   // "tap to zoom" level (fit-to-width is used otherwise)

  function toggle(el, cls, on) { if (el) el.classList[on ? 'add' : 'remove'](cls); }

  /* ---------- 1. Tag the shared modal ---------- */
  function tagModal() {
    var ov = document.getElementById('modal-overlay');
    if (!ov) return null;
    var m = ov.querySelector('.modal');
    var kind = '';
    if (m) {
      if (m.querySelector('#product-form')) kind = 'form';
      else if (m.querySelector('.eb-sheet')) kind = 'preview';
    }
    toggle(ov, 'eb-ov-form', kind === 'form');
    toggle(ov, 'eb-ov-preview', kind === 'preview');
    if (m) {
      toggle(m, 'eb-form-modal', kind === 'form');
      toggle(m, 'eb-preview-modal', kind === 'preview');
      if (kind === 'form') {
        var up = m.querySelector('.product-image-upload');
        var row = up && up.closest ? up.closest('.form-row') : null;
        if (row) row.classList.add('eb-row-full');
      }
    }
    return kind === 'preview' ? m : null;
  }

  /* ---------- 2. POS / Reports invoice preview modal ---------- */
  function hintText(sheet) {
    return sheet.getAttribute('data-zoom') === 'in' ? 'Tap the invoice again to fit the screen' : 'Scaled to fit your screen · tap the invoice to zoom';
  }

  function fitSheet(sheet) {
    var inv = sheet.querySelector('.eb-invoice');
    if (!inv) return;
    var fit = sheet.querySelector('.eb-fit');
    if (!isMobile()) {
      if (fit) { fit.style.zoom = ''; fit.style.width = ''; }
      return;
    }
    if (!fit) {
      fit = document.createElement('div');
      fit.className = 'eb-fit';
      inv.parentNode.insertBefore(fit, inv);
      fit.appendChild(inv);
    }
    var natural = Number(inv.getAttribute('data-width')) || inv.offsetWidth || 718;
    var cs = window.getComputedStyle(sheet);
    var avail = sheet.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
    if (avail <= 0) return;
    var scale = Math.min(1, avail / natural);
    if (sheet.getAttribute('data-zoom') === 'in') scale = Math.min(1, Math.max(scale, ZOOMED_SCALE));
    fit.style.width = natural + 'px';
    fit.style.zoom = String(scale);
    var hint = sheet.parentNode && sheet.parentNode.querySelector('.eb-fit-hint');
    if (!hint && sheet.parentNode) {
      hint = document.createElement('div');
      hint.className = 'eb-fit-hint';
      sheet.parentNode.insertBefore(hint, sheet);
    }
    if (hint) hint.textContent = hintText(sheet);
  }

  /* ---------- 3. Settings > Invoice preview ---------- */
  function fitSettingsPreview() {
    var host = document.getElementById('ebs-preview');
    if (!host) return;
    var box = host.firstElementChild;
    if (!box || box.classList.contains('eb-thermal-stage')) return;
    if (box.getAttribute('data-ebz') === null) box.setAttribute('data-ebz', box.style.zoom || '');
    var original = box.getAttribute('data-ebz');
    if (!isMobile()) { box.style.zoom = original; return; }
    box.style.zoom = '1';
    var natural = Math.max(box.offsetWidth, box.scrollWidth);
    var cs = window.getComputedStyle(host);
    var avail = host.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
    if (avail <= 0 || !natural) { box.style.zoom = original; return; }
    var cap = parseFloat(original) || 1;
    box.style.zoom = String(Math.min(cap, avail / natural));
  }

  /* ---------- run ---------- */
  var queued = false;
  function run() {
    queued = false;
    var previewModal = tagModal();
    if (previewModal) {
      var sheet = previewModal.querySelector('.eb-sheet');
      if (sheet) fitSheet(sheet);
    }
    fitSettingsPreview();
  }
  function schedule() { if (!queued) { queued = true; raf(run); } }

  function init() {
    schedule();
    if (window.MutationObserver) {
      // childList only: our own style changes never re-trigger this, and the work above is idempotent.
      new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true });
    }
    window.addEventListener('resize', schedule);
    window.addEventListener('orientationchange', schedule);
    if (mq.addEventListener) mq.addEventListener('change', schedule);
    else if (mq.addListener) mq.addListener(schedule);

    // Tap the scaled invoice to toggle between "fit width" and a more readable zoom.
    document.addEventListener('click', function (ev) {
      if (!isMobile() || !ev.target || !ev.target.closest) return;
      var sheet = ev.target.closest('.eb-preview-modal .eb-sheet');
      if (!sheet) return;
      sheet.setAttribute('data-zoom', sheet.getAttribute('data-zoom') === 'in' ? 'fit' : 'in');
      if (sheet.getAttribute('data-zoom') === 'fit') sheet.scrollLeft = 0;
      fitSheet(sheet);
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
