// EasyBILL application knowledge for the AI assistant.
// Written from the source in js/*.js, index.html and docs/ROLE_PERMISSION_MATRIX.md.
// When a screen changes, update the matching entry here. The assistant is told to say it is not
// sure rather than invent steps that are not listed.

export const PAGES = {
  dashboard: 'Dashboard', pos: 'Point of Sale', reports: 'Sales Reports', customers: 'Customers',
  products: 'Products & Services', stocks: 'Stocks', 'barcode-generator': 'Barcode Generator',
  operations: 'Operations & Loyalty', assistant: 'AI Assistant', settings: 'Settings'
};

export const KNOWLEDGE = `
# EasyBILL (Smart Billing & POS) — what exists in the app

Roles: Owner, Manager and Cashier. The app calls the Cashier role "Employee". The sidebar has: Dashboard, Point of Sale, Sales Reports (Main); Customers, Products & Services, Stocks, Barcode Generator, Operations & Loyalty, AI Assistant, Settings (Manage). Employees do not see Settings. Ctrl+K opens the Command Center (jump to a workspace). The header status pill shows whether data is local or cloud-synced.

## Dashboard
Cards: "Today's Sales" (paid sales today, less refunded returns), "Total Revenue" (all paid sales less refunded returns), "Net Profit" ("Sales less returns, COGS & expenses"), "Catalog & Stock" (stock health). Below: "Business Overview & Insights" with Profit Margin Summary and Customer Base (registered by mobile). A Quick Actions panel opens Point of Sale, Add Customer, Add Product, Net Profit & Reports, and Settings & Backup. Net Profit shows as unavailable when product cost prices are missing or, in cloud mode, because expenses are not stored in the cloud. Revenue counts invoices with status paid or complete only.

## Point of Sale (billing)
Opening POS shows the "Open bills" screen first; pick or start a bill (a "New bill" button creates another so several customers can be served). POS is full screen; "Exit POS" or Esc returns to the page it was opened from (Esc goes terminal -> Open bills -> leave POS). Fields: customer (defaults to "Walk-in customer"; "Checkout customer" section), a barcode box ("Scan barcode or enter product code"; "Add code") and "Search products by name or barcode". Click or scan products to add them to "Current sale"; adjust quantity with the quantity controls in the cart; the trash icon clears the sale. Totals show subtotal, GST and total. Choose a Payment method: Cash, UPI, Card, Bank transfer or Split payment (enter the amounts per method; they must add up to the bill total within ₹0.01). If the customer has loyalty points they can be redeemed as store credit at checkout (minimum redemption and point value come from Loyalty rules). Press the "Complete sale" button (shows the total) to finish; the invoice number is generated at checkout. Stock-tracked products cannot be sold beyond available stock. Keyboard: F2 focus barcode box, F4 complete sale, F8 clear the cart, F9 set customer to Walk-in. The "Open bills" screen also has a "Reset Bill Number" button for the per-day bill numbering (shown to roles allowed to reset; Owner, Manager and Cashier once the 20261102 migration is applied). If cloud checkout fails while signed in, the sale is saved locally as pending sync and retried later (Operations & Loyalty > Import / Export has the offline outbox).

## Sales Reports
Choose Weekly, Monthly or Yearly and a period, or set a custom date range and press "Apply dates" ("Clear dates" resets). Shows Revenue, Cost of Goods (COGS), gross profit, Net Profit (or Net Loss), the sales table (date, invoice no., customer, items, payment, sales, COGS, gross profit), charts (Revenue vs COGS vs Net Profit, Payment Methods, Sales & Profit Flow, Sales by Product Group, Stock Level Analysis) and "Top Products Insights". "Business Expenses" lets you "Add Expense" with category, amount and notes (expenses are stored on this device only). "Download Excel" exports the report. Employees can open Sales Reports but cost, COGS and profit figures are hidden from them.

## Customers
Customers are keyed by mobile number. "Add Customer" opens "Add New Customer": Mobile Number (mandatory), Customer Name (optional), Email, GSTIN, Address. Search by mobile or name. Owner and Manager can edit or delete customers; Employees can add customers (after the 20261016 migration) but cannot edit or delete existing ones.

## Products & Services
"Add Product" opens "Add New Product": Product / Service Name (required), Description, Product Image, Barcode, HSN / SAC Code, Unit, Selling Price (₹, required), Cost Price (₹) (used for Net Profit), GST Rate (%), Current Stock, Low Stock Alert At, Date of Manufacture, Expiry Date. Each product has Edit ("Edit Product Details") and Delete. Only Owner and Manager can create or edit products or see cost prices. Employees can search products and see price and stock.

## Stocks
Cards: Products tracked, Low stock (at or below the alert level but above zero), Out of stock, Expired products, Expiring soon (within 2 days). Search box and a stock filter: All stock levels, Low stock, Out of stock, Expiring within 2 days, Expired products. The pencil "Edit stock" action changes the stock quantity of a product.

## Barcode Generator
Creates Code 39 barcodes (up to 40 characters: A-Z, 0-9, space and - . $ / + %). You can create, save and print barcode labels for products; labels show the product name and code.

## Operations & Loyalty
Tabs (Owner/Manager): Overview, Suppliers, Purchases, Returns, Cashier shifts, Loyalty, Staff access (cloud only), Import / Export, Activity log. Employees see Overview, Suppliers, Purchases, Returns, Cashier shifts and Loyalty only; Staff access, Import / Export and Activity log are hidden. Overview counts suppliers, purchase entries and returns.
- Suppliers: "Add supplier" form (Company name, Supplier name, phone, email, GSTIN, address) with "Save supplier" / "Update supplier". Owner/Manager manage suppliers.
- Purchases: "Receive stock purchase" form (supplier, supplier invoice reference, one or more product lines with quantity, unit cost, batch number, expiry date; "Add product line") then "Receive purchase", which adds the received quantity to stock. Shown in "Purchase history". Owner/Manager only.
- Returns: "Record return / refund" — enter the invoice number, pick the product, quantity, reason, stock disposition (resalable, damaged, expired, non-resalable) and refund method, then "Record return". It creates a return request; a manager approves it ("Confirm refund") before it counts as refunded. The app does not send UPI/card refunds itself; refund the customer separately and confirm. Listed in "Return history". Any role can request a return; only Owner/Manager approve.
- Cashier shifts: "Open cashier shift" (opening cash, terminal), "Record cash movement" (cash in/out with a reason), "Close shift" (the cashier only enters the actual cash counted; payment totals for completed sales are calculated automatically and over/short difference is shown). "Shift history" lists shifts. Employees see their own shifts; Owner/Manager see all.
- Loyalty: "Loyalty settings" (earn points per ₹100, value of a point, minimum redemption points; "Save rules" — Owner/Manager). Points are earned on paid sales to customers and redeemed at POS as store credit. "Manual points adjustment (manager only)" and "Record points entry"; "Points ledger" / "Customer loyalty ledger". Returns reverse points after approval.
- Staff access (Owner/Manager, cloud): "Invite staff member" (name, email, role, temporary password; "Send invitation"). Owners can invite managers or cashiers; managers can invite cashiers only. "Business memberships" lets you Deactivate / Reactivate people. Needs the invite-staff Edge Function deployed.
- Import / Export (Owner/Manager): "CSV import / export": "Download product template", validate a CSV, then "Confirm import N rows"; "Export products CSV", "Export sales summary CSV", "Export sales summary PDF", "Export local backup JSON". "Offline outbox" with "Retry pending". .xlsx import is not supported.
- Activity log (Owner/Manager): "Activity events" list with "Export activity CSV".

## Settings (Owner/Manager)
Business Profile: Business Logo, Business Name, GSTIN, Phone, Email, Website, Business Address. Invoice Settings: Invoice Prefix, Next Invoice Number, Default Terms & Conditions. Data Management: "Export Backup" and "Import Backup" (export a backup regularly), plus clearing data. Invoice appearance themes are also chosen here.

## AI Assistant
This assistant. It is read-only: it explains the app and reads business data the signed-in person is allowed to see. It cannot create, change or delete anything.

## Roles and permissions summary
Owner/Manager: everything above, including cost prices, profit, suppliers, purchases, staff, activity log, import/export, loyalty rules, return approval, all cashier shifts. Manager cannot make owner-level role changes and can invite cashiers only. Employee (Cashier): POS checkout, search products and stock, add customers, request returns, open/close their own shift, view Sales Reports without cost/profit, view Loyalty balances at POS; no Settings, no cost price, no supplier/purchase data, no staff or activity log, no import/export.
`.trim();

export function getRelevantKnowledge(question, pageId) {
  const sections = KNOWLEDGE.split(/\n(?=## )/);

  const keywords = {
    dashboard: ["dashboard", "revenue", "profit", "sales today", "overview"],
    pos: ["pos", "billing", "bill", "checkout", "payment", "invoice"],
    reports: ["report", "sales", "revenue", "cogs", "expense", "profit"],
    customers: ["customer", "mobile", "email", "gstin"],
    products: ["product", "service", "barcode", "price", "cost price"],
    stocks: ["stock", "inventory", "expiry", "low stock"],
    "barcode-generator": ["barcode", "label", "code 39"],
    operations: ["supplier", "purchase", "return", "refund", "shift", "loyalty", "staff", "import", "export"],
    settings: ["settings", "business profile", "backup", "invoice prefix"],
    assistant: ["ai assistant", "assistant", "permissions", "roles"]
  };

  const query = question.toLowerCase();
  const selected = [];

  for (const section of sections) {
    const heading = section.match(/^## (.+)/)?.[1] || "";

    if (heading === "Roles and permissions summary") {
      selected.push(section);
      continue;
    }

    const sectionKeywords = Object.entries(keywords)
      .filter(([page, words]) =>
        words.some(word => query.includes(word)) ||
        (page === pageId && words.length > 0)
      )
      .map(([page]) => page);

    const headingMap = {
      "Dashboard": "dashboard",
      "Point of Sale (billing)": "pos",
      "Sales Reports": "reports",
      "Customers": "customers",
      "Products & Services": "products",
      "Stocks": "stocks",
      "Barcode Generator": "barcode-generator",
      "Operations & Loyalty": "operations",
      "Settings (Owner/Manager)": "settings",
      "AI Assistant": "assistant"
    };

    if (sectionKeywords.includes(headingMap[heading])) {
      selected.push(section);
    }
  }

  return selected.length
    ? selected.join("\n\n")
    : sections[0];
}
