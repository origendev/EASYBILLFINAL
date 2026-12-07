# EasyBILL – Mobile final fixes report

Scope: four targeted mobile UI fixes. No business logic, Supabase, auth, roles, calculations, PDF/print/Word code, Capacitor config or Gradle files were changed.

## Modified / added files (root, `www/` and `android/app/src/main/assets/public/` identical)
| File | Change |
|---|---|
| `css/styles.css` | (a) `@font-face` block after the `@import` adding the ₹ glyph; (b) one appended block "Mobile final fixes", all inside `@media (max-width: 768px)` / `420px` |
| `js/mobile-fit.js` (**new**) | Presentation-only: tags the shared modal with CSS classes, and scales the on-screen invoice preview. Never touches data or business methods. No-op above 768px |
| `index.html` | CSS cache-bust `?v=16`→`?v=17`; loads `js/mobile-fit.js` |
| `package.json` | `check` script also runs `node --check js/mobile-fit.js` |
| `MOBILE_FIXES_REPORT.md`, `screenshots/mobile_fixes/*`, `tests/mobile-ui-harness/final_fixes_shot.py`, `scripts/make-rupee-font.py.txt` | New docs / test script / font-subset script |

Left untouched: `js/export.js`, `js/invoice-themes.js`, `js/products.js`, `js/stocks.js`, `js/settings.js`, all other JS, Gradle, Capacitor config.

## 1. ₹ rendering
* Cause (from code inspection): the UI uses Google-hosted Outfit/Inter, which are unavailable offline, and ₹ then falls through to whatever the WebView substitutes, mixing glyph shapes/metrics with the digits.
* Fix: the ₹ glyph (U+20B9, Inter outlines, SIL OFL) is embedded as a ~1 KB WOFF data URI for the `Inter` and `Outfit` families at weights 300–800, with `unicode-range: U+20B9`, so no other character is affected. It also covers the invoice CSS, which names `'Inter'`/`'Outfit'` literally. The symbol is still real, selectable text; no formatting, calculations or data changed.
* Verified in the browser that the embedded faces load (Inter + Outfit 400–800) and ₹ renders at normal/bold/various sizes.
* **Limitation:** this build machine already has fonts containing ₹, so I could **not reproduce the original distortion** here; the fix is based on the font-loading analysis, and needs confirmation on your Android device/Nox. The print iframe (`Print Bill`) has its own document and was deliberately left unchanged.

## 2. Add/Edit Product and Stock forms (shared `#product-form` modal)
~96vw wide (8px side margins, safe-area aware), max height `100dvh − 24px`, header and Save/Cancel stay fixed while the body scrolls vertically; no horizontal overflow. Labels 13px, inputs 44px, tighter gaps, 2-column pairs (HSN/Unit, Price/Cost, GST/Stock, Low-stock, dates), image preview 76px with aligned Choose File / Remove / hint, Cancel + Save in one row. All fields remain. The "(For Net Profit)" sub-label is hidden on phones (the hint under the field says the same) so paired inputs stay level.

## 3. POS invoice preview modal
~96vw, safe-area padding, max height of viewport, vertical scroll inside. The invoice is scaled visually by a **wrapper** (`.eb-fit`, CSS `zoom`) around `#invoice-printable`; the invoice element itself is untouched. Tap the invoice to switch fit-width ↔ 75% zoom (scrolls inside the preview only). Buttons form a 2-column grid; Download PDF takes the full last row.
Checked: `#invoice-printable` markup is byte-identical to the original build, and the off-screen PDF stage clone measures 718 × 694 px on mobile and desktop alike, i.e. PDF dimensions are unchanged. Print/thermal/Word code was not touched.

## 4. Owner Settings → Invoice settings
Controls stack in one column, layout cards 2-up, compact labels/inputs (42px), preview scaled to the available width (cap = the original desktop zoom) with no horizontal scroll; Save / Reset wrap, and stack full-width at ≤420px. All options preserved.

## Tests performed (headless Chromium/Playwright, seeded local data; **not** Android)
* Widths 360, 390, 430, 480, 820, 1440: Product add, Product edit, Stock edit, invoice preview (portrait + landscape layouts), Settings page: **page-level horizontal overflow 0 and modal inside the viewport at all widths; no clipped buttons; no JS errors**.
* Desktop 1440 / 820: layout unchanged (before/after screenshots identical apart from the header status-pill noise already seen in the previous report; one Settings shot differs only by scroll offset).
* Resizing from phone to desktop restores the original preview zoom.
* `node --test tests/*.test.cjs`: **204 tests, 186 passed, 0 failed, 18 skipped** (same as the baseline). `npm run check` passes.
* root / `www` / Android assets verified identical for the changed files (`www` and Android keep their pre-existing extra `js/mobile-ui.js`; Android also its `cordova*.js`).

## Not performed / limitations
* No real Android device, Nox emulator or APK build; no `npx cap sync`. Please test on-device.
* ₹ distortion not reproducible here (see §1).
* At 360–390px the fitted invoice is small (the A4 invoice is 718px wide, ≈0.5×; landscape ≈0.33×); tap-to-zoom is provided for reading detail.
* Product-form check used my seeded data; Supabase-backed sessions and the image-upload flow were not exercised.
* Before/after images: `screenshots/mobile_fixes/` (360 and 390 widths; the harness stubs Google Fonts, so Outfit is missing in both).
