/* ============================================
  EASYBILL — Export Module (PDF, Word, Print)
  Layouts/colours come from js/invoice-themes.js; page-aware PDF export.
   ============================================ */

const ExportModule = {
  // Styles + layouts live in js/invoice-themes.js
  ensureStyles() { InvoiceThemes.ensureStyles(); },

  // Generate the invoice HTML for preview / export using the saved layout, colour and text preferences
  generateInvoiceHTML(invoice, customer, settings) {
    return InvoiceThemes.buildInvoice(invoice, customer, settings || {}, InvoiceThemes.load().invoice);
  },

  // Show preview modal with export options
  showPreview(invoice, customer, settings) {
    this.ensureStyles();
    const overlay = document.getElementById('modal-overlay');
    const html = this.generateInvoiceHTML(invoice, customer, settings);

    overlay.innerHTML = `
      <div class="modal modal-xl">
        <div class="modal-header">
          <h3 class="modal-title">Invoice Preview — ${Utils.escapeHtml(invoice.invoiceNumber || '')}</h3>
          <button class="modal-close" onclick="ExportModule.closePreview()">
            <i data-lucide="x"></i>
          </button>
        </div>
        <div class="modal-body" style="padding: 16px; background: #EDF2E6; max-height: 65vh; overflow-y: auto;">
          <div class="eb-sheet">${html}</div>
        </div>
        <div class="modal-footer" style="flex-wrap: wrap;">
          <button class="btn btn-secondary" onclick="ExportModule.closePreview()">Close</button>
          <button class="btn btn-primary" onclick="ExportModule.printInvoice()">
            <i data-lucide="printer"></i> Print Bill
          </button>
          <button class="btn btn-secondary" onclick="ExportModule.printThermalBill()">
            <i data-lucide="receipt"></i> Print Thermal Bill
          </button>
          <button class="btn btn-secondary" onclick="ExportModule.exportToWord()">
            <i data-lucide="file-text"></i> Word (.docx)
          </button>
          <button class="btn btn-primary" onclick="ExportModule.exportToPDF()">
            <i data-lucide="file-down"></i> Download PDF
          </button>
        </div>
      </div>
    `;

    overlay.classList.add('active');
    Icons.renderAll();

    // Store current invoice data for export
    this._currentInvoice = invoice;
    this._currentCustomer = customer;
    this._currentSettings = settings;
  },

  closePreview() {
    document.getElementById('modal-overlay').classList.remove('active');
  },

  // Export to PDF using html2canvas + jsPDF.
  // Pages are cut only between table rows / sections, and the table header repeats on continuation pages.
  async exportToPDF() {
    const source = document.getElementById('invoice-printable');
    if (!source) {
      Utils.toast('No invoice to export', 'error');
      return;
    }

    Utils.toast('Generating PDF...', 'info', 2000);
    let stage = null;

    try {
      if (!window.html2canvas || !window.jspdf?.jsPDF) {
        throw new Error('PDF libraries are unavailable');
      }
      this.ensureStyles();

      // Render an off-screen copy at the exact A4 content width so the PDF never depends on the modal size
      stage = document.createElement('div');
      const W = Number(source.dataset.width) || 718;
      const landscape = source.dataset.orient === 'l';
      stage.style.cssText = `position:fixed;left:-20000px;top:0;width:${W}px;background:#fff;`;
      const element = source.cloneNode(true);
      element.removeAttribute('id');
      stage.appendChild(element);
      document.body.appendChild(stage);

      // Wait for fonts and logo so measurements and the capture agree
      try { if (document.fonts?.ready) await document.fonts.ready; } catch (e) { /* ignore */ }
      await Promise.all(Array.from(element.querySelectorAll('img')).map(img =>
        img.complete ? Promise.resolve() : new Promise(res => { img.onload = img.onerror = res; })));

      const rootRect = element.getBoundingClientRect();
      const rel = (el) => { const r = el.getBoundingClientRect(); return { top: r.top - rootRect.top, bottom: r.bottom - rootRect.top }; };
      const cssHeight = element.scrollHeight;
      const thead = element.querySelector('.eb-items thead');
      const table = element.querySelector('.eb-items');
      const headBox = thead ? rel(thead) : null;
      const tableBox = table ? rel(table) : null;
      const breaks = Array.from(element.querySelectorAll('.eb-keep')).map(el => rel(el).bottom).sort((a, b) => a - b);

      const canvas = await html2canvas(element, {
        scale: 2,
        useCORS: true,
        backgroundColor: '#ffffff',
        logging: false,
        width: W,
        windowWidth: W
      });

      const { jsPDF } = window.jspdf;
      const pdf = new jsPDF(landscape ? 'l' : 'p', 'mm', 'a4');
      const pageWidth = pdf.internal.pageSize.getWidth();
      const pageHeight = pdf.internal.pageSize.getHeight();
      const margin = 10;
      const contentWidth = pageWidth - (margin * 2);
      const contentHeight = pageHeight - (margin * 2);
      const scale = canvas.width / W;               // canvas px per CSS px
      const pageCss = contentHeight * W / contentWidth; // CSS px that fit on one page
      const headCss = headBox ? headBox.bottom - headBox.top : 0;
      const mmPerCss = contentWidth / W;

      let start = 0;
      let pageNumber = 0;
      let guard = 0;

      while (start < cssHeight - 0.5 && guard++ < 200) {
        const repeatHeader = pageNumber > 0 && headBox && start >= headBox.bottom - 1 && start < tableBox.bottom - 1;
        const capacity = pageCss - (repeatHeader ? headCss : 0);
        let end;
        if (cssHeight - start <= capacity + 0.5) {
          end = cssHeight;
        } else {
          const limit = start + capacity;
          end = 0;
          for (const b of breaks) { if (b <= limit + 0.5 && b > start + 20) end = b; }
          if (!end) end = limit; // a single block taller than a page: hard cut as a last resort
        }

        const sliceTop = Math.round(start * scale);
        const sliceHeight = Math.max(1, Math.min(canvas.height - sliceTop, Math.round((end - start) * scale)));
        const headPx = repeatHeader ? Math.round(headCss * scale) : 0;

        const pageCanvas = document.createElement('canvas');
        pageCanvas.width = canvas.width;
        pageCanvas.height = sliceHeight + headPx;
        const ctx = pageCanvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, pageCanvas.width, pageCanvas.height);
        if (repeatHeader) {
          ctx.drawImage(canvas, 0, Math.round(headBox.top * scale), canvas.width, headPx, 0, 0, canvas.width, headPx);
        }
        ctx.drawImage(canvas, 0, sliceTop, canvas.width, sliceHeight, 0, headPx, canvas.width, sliceHeight);

        if (pageNumber > 0) pdf.addPage();
        pdf.addImage(pageCanvas.toDataURL('image/jpeg', 0.95), 'JPEG', margin, margin, contentWidth, pageCanvas.height / scale * mmPerCss);
        pageNumber += 1;
        start = end;
      }

      const fileName = `invoice-${this._currentInvoice?.invoiceNumber || 'export'}.pdf`;
      pdf.save(fileName);
      Utils.toast('PDF downloaded!', 'success');
    } catch (err) {
      console.error('PDF export error:', err);
      Utils.toast('PDF could not be generated. Try Print > Save as PDF.', 'error');
    } finally {
      if (stage && stage.parentNode) stage.parentNode.removeChild(stage);
    }
  },

  // Export to Word (.docx)
  exportToWord() {
    const element = document.getElementById('invoice-printable');
    if (!element) {
      Utils.toast('No invoice to export', 'error');
      return;
    }

    try {
      const htmlContent = `
        <!DOCTYPE html>
        <html>
        <head>
          <meta charset="utf-8">
          <style>
            body { font-family: 'Calibri', Arial, sans-serif; font-size: 12pt; color: #333; }
            table { border-collapse: collapse; width: 100%; }
            th, td { border: 1px solid #ddd; padding: 8px; text-align: left; }
            th { background-color: #687C3E; color: white; }
            h1, h2, h3, h4 { color: #687C3E; }
            .text-right { text-align: right; }
          </style>
        </head>
        <body>
          ${element.innerHTML}
        </body>
        </html>
      `;

      // Use html-docx-js if available, otherwise fallback to Blob
      if (window.htmlDocx) {
        const converted = htmlDocx.asBlob(htmlContent);
        const url = URL.createObjectURL(converted);
        const a = document.createElement('a');
        a.href = url;
        a.download = `invoice-${this._currentInvoice?.invoiceNumber || 'export'}.docx`;
        a.click();
        URL.revokeObjectURL(url);
      } else {
        // Fallback: save as HTML with .doc extension (Word can open it)
        const blob = new Blob([htmlContent], { type: 'application/msword' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `invoice-${this._currentInvoice?.invoiceNumber || 'export'}.doc`;
        a.click();
        URL.revokeObjectURL(url);
      }
      Utils.toast('Word document downloaded!', 'success');
    } catch (err) {
      console.error('Word export error:', err);
      Utils.toast('Failed to export Word document.', 'error');
    }
  },

  // Print invoice
  printInvoice() {
    const element = document.getElementById('invoice-printable');
    if (!element) return;

    const invoiceNumber = this._currentInvoice?.invoiceNumber || 'Bill';
    const landscapePrint = element.dataset.orient === 'l';
    const printFrame = document.createElement('iframe');
    printFrame.setAttribute('aria-hidden', 'true');
    printFrame.style.position = 'fixed';
    printFrame.style.width = '1px';
    printFrame.style.height = '1px';
    printFrame.style.opacity = '0';
    printFrame.style.pointerEvents = 'none';
    printFrame.style.border = '0';
    document.body.appendChild(printFrame);

    const cleanup = () => {
      if (printFrame.parentNode) printFrame.parentNode.removeChild(printFrame);
    };

    printFrame.onload = () => {
      printFrame.contentWindow.focus();
      printFrame.contentWindow.print();
    };
    printFrame.contentWindow.onafterprint = cleanup;

    const printDocument = printFrame.contentDocument;
    printDocument.open();
    printDocument.write(`
      <!DOCTYPE html>
      <html>
      <head>
        <title>Invoice - ${Utils.escapeHtml(invoiceNumber)}</title>
        <link href="https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700;800&family=Outfit:wght@400;500;600;700;800&display=swap" rel="stylesheet">
        <style>
          @page { size: A4 ${landscapePrint ? 'landscape' : 'portrait'}; margin: 10mm; }
          * { margin: 0; padding: 0; box-sizing: border-box; }
          body { background: #fff; }
          ${InvoiceThemes.CSS}
          .eb-invoice, .eb-invoice.lay-landscape { width: 100%; max-width: none; }
          .eb-invoice .eb-items thead { display: table-header-group; }
          .eb-invoice .eb-keep, .eb-invoice .eb-items tr { break-inside: avoid; page-break-inside: avoid; }
          .eb-invoice .eb-bottom { break-inside: avoid; page-break-inside: avoid; }
        </style>
      </head>
      <body>
        ${element.outerHTML}
      </body>
      </html>
    `);
    printDocument.close();
  },

  // Print only the thermal receipt (black & white) using the saved thermal layout / paper width / footer.
  // Read-only: nothing about the sale, stock, payments or invoice numbering is touched.
  printThermalBill() {
    const invoice = this._currentInvoice;
    if (!invoice) { Utils.toast('No invoice to print', 'error'); return; }
    const tp = InvoiceThemes.load().thermal;
    const receipt = InvoiceThemes.buildThermal(invoice, this._currentCustomer, this._currentSettings || {}, tp);

    const printFrame = document.createElement('iframe');
    printFrame.setAttribute('aria-hidden', 'true');
    // Width matches the paper so the receipt is laid out (and measured) at its real size.
    printFrame.style.cssText = `position:fixed;width:${tp.width}mm;height:1px;opacity:0;pointer-events:none;border:0;`;
    document.body.appendChild(printFrame);
    const cleanup = () => { if (printFrame.parentNode) printFrame.parentNode.removeChild(printFrame); };
    printFrame.onload = () => {
      // Browsers cannot size a print page to its content ("auto" height is not supported), so measure the
      // rendered receipt and declare an exact page size: <paper width> x <receipt height>. Save-as-PDF and
      // printers whose driver honours CSS page size will then get a receipt-sized page instead of A4.
      try {
        const d = printFrame.contentDocument;
        const el = d.getElementById('thermal-printable');
        if (el) {
          const heightMm = Math.ceil(el.getBoundingClientRect().height * 25.4 / 96) + 2; // +2mm safety so no 2nd page
          const pageStyle = d.createElement('style');
          pageStyle.textContent = `@page { size: ${tp.width}mm ${heightMm}mm; margin: 0; }`;
          d.head.appendChild(pageStyle);
        }
      } catch (e) { console.warn('Could not size thermal page to content:', e); }
      printFrame.contentWindow.focus();
      printFrame.contentWindow.print();
    };
    printFrame.contentWindow.onafterprint = cleanup;

    const doc = printFrame.contentDocument;
    doc.open();
    doc.write(`<!DOCTYPE html><html><head><title>Receipt - ${Utils.escapeHtml(invoice.invoiceNumber || 'Bill')}</title>
      <style>${InvoiceThemes.thermalPrintCSS(tp.width)}
        .eb-thermal { margin: 0 auto; padding: 2mm 0; }
      </style></head><body>${receipt}</body></html>`);
    doc.close();
  },
};
