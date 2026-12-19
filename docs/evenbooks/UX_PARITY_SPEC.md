# Evenbooks UX parity spec: what a QuickBooks Online user expects

_Phase 1 deliverable. Drafted 2026-12-12. Status: draft for maintainer review._

## 0. Purpose, scope and ground rules

This spec describes the **current (2025–2026) user experience of QuickBooks Online (QBO) Plus and Advanced, US
edition**, in enough detail that designers and engineers can build screens a QBO user recognises at once. It is
the input for the Phase 1 mockups and the Phase 2–3 build (see `PLAN.md`).

- **Familiarity, not trade dress.** We match information architecture, field order, workflow and vocabulary.
  We do not copy Intuit's text, artwork, icons, logos or colours. UI labels quoted here are short names
  (e.g. "Receive payment") used for parity; all descriptions are our own words.
- **Sources** are listed at the end of each section. Most come from Intuit's public help centre
  (`quickbooks.intuit.com/learn-support`), Intuit's product-update blog, Intuit training material and the Intuit
  community. Where a public source did not confirm a detail and the spec relies on long-standing knowledge of the
  product, the item is marked **(unverified)**. Before a screen is frozen, a QBO-experienced reviewer should check
  every (unverified) item against a live QBO Plus/Advanced company.
- **Labels by region.** QBO uses "Vendors" (US) vs "Suppliers" (CA/UK/AU), "Check" vs "Cheque", "Estimate" vs
  "Quote", "Categorized" vs "Categorised". **Evenbooks targets US labels by default**; regional label packs are a later i18n task.
- **Plan tiers.** "Plus" is the baseline. Features marked _(Adv)_ are Advanced-only in QBO (custom report builder,
  spreadsheet sync, workflows/automations, custom-field depth, revenue recognition, fixed assets, batch transactions,
  backup/restore). Evenbooks ships everything to every company; the tier marks only tell us what a Plus user has never seen.

### 0.1 The two UI generations, and which one Evenbooks mirrors

QBO has had two navigation generations in the period that matters for switchers.

|                                | **Classic navigation** (roughly 2019 to mid-2025)                                                                                                                                                                                                                                                                                                                                                        | **New app-based navigation** ("QuickBooks on the Intuit platform", 2025 onward)                                                                                                                                                                                                                            |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Left nav                       | Flat list of centres with fly-out sub-items. Two flavours existed: _Accountant view_ (Dashboard, Banking, Expenses, Sales, Projects, Payroll/Workers, Reports, Taxes, Mileage, Accounting, My accountant, Apps) and _Business view_ (Bookmarks, Dashboards, Transactions, Sales, Expenses, Customers & leads, Reports, Payroll, Time, Projects, Budgets, Taxes, Lending, Commerce, My accountant, Apps). | A short fixed rail (**Create**, Bookmarks, Home/Dashboard, Feed, Reports, All apps / My apps), then **pinned apps** (default pins: Accounting, Expenses, Sales; user picks up to about 3 and drags to reorder). Everything else is inside **All apps**.                                                    |
| Create button                  | "+ New" with four columns: Customers, Vendors, Employees, Other, and a "Show more / Show less" toggle.                                                                                                                                                                                                                                                                                                   | "+ Create" (hover menu). Same transaction types, grouped as sales vs expense transactions plus a customisable short list of up to ~10 "create actions" (unverified exact grouping).                                                                                                                        |
| Hubs (US labels)               | Sales, Expenses, Banking/Transactions, Accounting                                                                                                                                                                                                                                                                                                                                                        | **Sales & Get Paid**, **Expenses & Bills** (also seen as "Expenses & Pay Bills"), **Accounting** (bank transactions, reconcile, rules, chart of accounts, recurring transactions), **Customer Hub** (customers and leads), Team, Time, Projects, Sales tax, Business taxes, Lending, Payroll, Integrations |
| Top bar                        | Search, + New (left), gear, help, notifications                                                                                                                                                                                                                                                                                                                                                          | Smart search (customers, transactions, reports, help), gear, help, notifications, **Integrations** (plug icon, replaces "Apps"), and for accountants a **My menu**                                                                                                                                         |
| Forms, lists, banking, reports | Same screens in both generations. The redesign is mainly the shell and home page; the transaction forms, list pages, bank feed, reconcile and report screens are largely unchanged.                                                                                                                                                                                                                      |                                                                                                                                                                                                                                                                                                            |

**Rollout facts.** US companies were auto-switched to the new experience on 1 July 2025 with opt-out allowed;
the opt-out ended on **1 October 2025**, after which every US QBO company runs the new navigation with no way
back. Other regions follow a rolling schedule through 2026 (advisor FAQ: opt-in in September, gradual default
from November).

**Recommendation: mirror the new app-based navigation, rendered as an expanded, labelled sidebar.**

1. _It is what every current US user sees._ Since October 2025 no US QBO user can see the classic menu, and a
   switcher arriving in 2026–2027 will have muscle memory for "Sales & Get Paid → Invoices",
   "Accounting → Bank transactions", "Accounting → Chart of accounts".
2. _It costs classic-era users little._ The hubs hold the same pages under similar names (Sales → Sales & Get Paid,
   Expenses → Expenses & Bills, Banking/Transactions → Accounting). The forms, lists, bank feed and reports, which is
   where users spend their time, are the same in both generations.
3. _Fix its main complaint._ Community threads complain that the new menu hides things one level deep and that
   admins cannot simplify it. Evenbooks should therefore show each pinned hub **expanded with its sub-pages visible**
   (classic-style discoverability), keep "All apps" for the long tail, and let the admin hide hubs for all users.
4. Offer a per-user **"Classic menu" layout preference** (P2) that renders the same routes in the accountant-view
   order (Dashboard, Banking, Sales, Expenses, Projects, Reports, Taxes, Accounting). This also matches the nav list in
   `BUILD_PROMPT.md`'s UX standard, which reflects the classic accountant view; **update `BUILD_PROMPT.md` to point at this section.**
5. Skip the AI "Feed" for v1 (an "Activity" page is a P3 placeholder). Keep the term **"+ New"** on the button
   (both generations' users recognise it; "Create" in the tooltip).

Sources: [Intuit community: US permanent transition, 1 Oct 2025](https://quickbooks.intuit.com/learn-support/en-us/other-questions/how-can-i-get-the-left-side-menu-back-on-my-home-screen/00/1580136) ·
[Advisor FAQ: rollout timeline and "switch back"](https://quickbooks.intuit.com/sg/r/accountants/quickbooks-new-interface-updates-advisors-faqs/) ·
[Explore the new QuickBooks (CA): apps, Create, Integrations, My menu](https://quickbooks.intuit.com/ca/resources/product-update/explore-the-new-quickbooks/) ·
[Understand the navigation menu (CA)](https://quickbooks.intuit.com/learn-support/en-ca/help-article/bookkeeping-processes/understand-navigation-menu-quickbooks-intuit/L310NeoHY_CA_en_CA) ·
[Navigate QuickBooks Online: menus, transactions and setup (US)](https://quickbooks.intuit.com/learn-support/en-us/help-article/product-setup/navigate-quickbooks-online-menus-transactions-set/L5eM9dp7W_US_en_US) ·
[Explore QuickBooks on the Intuit Platform (US)](https://quickbooks.intuit.com/learn-support/en-us/help-article/product-setup/get-started-adjust-settings-sign-intuit-quickbooks/L6TekQ3zX_US_en_US) ·
[Intuit education program lesson 2, 2025 (CA PDF)](https://digitalasset.intuit.com/render/content/dam/intuit/ic/en_ca/content/Intuit-education-program-ca-qbo-lesson-2-2025.pdf) ·
[Community: left side menu too busy](https://quickbooks.intuit.com/community/account-management-7/left-side-menu-way-too-busy-77018)

---

## 1. Global shell

### 1.1 Top bar (left to right)

| Element              | QBO behaviour                                                                                                                                                                                                                                                        | Evenbooks requirement                                                                                                                                                         |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Company name         | Shown at top-left of the content area / rail. In QBO each company is a separate subscription and login context; switching is via gear → Profile → **Switch company** (classic) or the account menu.                                                                  | **Company switcher** dropdown at top-left showing the current organisation; one login, many organisations (BUILD_PROMPT requirement).                                         |
| Search               | One global search box ("smart search") across customers, vendors, transactions (by number, amount, date), reports, settings pages and help. Shows recent transactions when focused. **Advanced search** page with filters (transaction type, date, amount, contact). | Global search with typed results (Contacts, Transactions, Reports, Settings, Help); `Ctrl+Alt+F` jumps to it; "Advanced search" link to a filterable transaction search page. |
| + New / Create       | In classic, at the top of the left nav. In the new UI, the **Create** item at the top of the rail. Opens the menu in section 2.                                                                                                                                      | Primary button at top of sidebar, labelled "+ New".                                                                                                                           |
| Integrations / Apps  | Plug icon (new UI) for connected apps.                                                                                                                                                                                                                               | P2: "Integrations" page (webhooks, API keys, bank-feed provider).                                                                                                             |
| Notifications (bell) | Product alerts, bank-connection errors, payment notifications.                                                                                                                                                                                                       | Bell with bank-feed errors, overdue-invoice and failed-email alerts, sync results.                                                                                            |
| Help (?)             | Opens an in-app help panel: assistant chat, topics for the current page, search, contact.                                                                                                                                                                            | Help panel linking to the Evenbooks docs ("Coming from QuickBooks" guide); contextual article per route.                                                                      |
| Settings (gear)      | Opens a four-column mega-menu (see 1.2).                                                                                                                                                                                                                             | Same four-column layout.                                                                                                                                                      |
| User/profile         | Profile, sign out, feedback, privacy. In classic it is the gear's 4th column.                                                                                                                                                                                        | User menu: profile, MFA, sign out, theme (light/dark).                                                                                                                        |
| Accountant "My menu" | Briefcase icon for accountant users: client list, accountant tools, bookmarks.                                                                                                                                                                                       | P3 (Accountant role).                                                                                                                                                         |

### 1.2 Gear (settings) menu

Four columns (classic and new; the new UI keeps the gear):

| Your company                       | Lists                        | Tools                                 | Profile                               |
| ---------------------------------- | ---------------------------- | ------------------------------------- | ------------------------------------- |
| Account and settings               | All lists                    | Order checks _(skip)_                 | Feedback                              |
| Manage users                       | Products and services        | Import data                           | Privacy                               |
| Custom form styles                 | Recurring transactions       | Import desktop data _(skip)_          | Switch company                        |
| Chart of accounts                  | Attachments                  | Export data                           | Intuit account _(→ our account page)_ |
| Payroll settings _(skip)_          | Custom fields _(Adv/Plus)_   | Reconcile                             |                                       |
| Subscriptions and billing _(skip)_ | Tags                         | Budgeting                             |                                       |
|                                    | Rules (unverified placement) | Audit log                             |                                       |
|                                    |                              | Resolve centre / Case centre _(skip)_ |                                       |
|                                    |                              | Spreadsheet sync _(Adv)_              |                                       |

**All lists** page (gear → All lists) is a card list linking to: Chart of accounts, Recurring transactions, Products
and services, Product categories, Payment methods, Terms, Attachments, Tags, Custom form styles, Classes (if on),
Locations (if on), Currencies (if multicurrency on).

### 1.3 Left navigation (recommended Evenbooks structure)

Top rail (fixed): **+ New**, **Bookmarks** (hover list of saved pages, "Bookmark this page", edit pencil), **Home**,
**Reports**, **All apps**. Then the hubs, expanded:

| #   | Hub (new-UI label)                    | Sub-pages in order (Evenbooks)                                                                                        | Classic-era equivalent                                                                      | Notes                                                                                                                     |
| --- | ------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| 1   | **Accounting**                        | Bank transactions · Receipts · Reconcile · Rules · Chart of accounts · Recurring transactions · My accountant         | Banking/Transactions + Accounting                                                           | "Integration transactions" (marketplace/app feeds) omitted until we have integrations. QBO lists Bank transactions first. |
| 2   | **Sales & Get Paid**                  | Overview · All sales · Invoices · Estimates · Payment links (P2) · Products & services · Deposits (unverified)        | Sales centre tabs: Overview, All sales, Invoices, Estimates, Customers, Products & services | Products & services lives here in the new UI.                                                                             |
| 3   | **Customer Hub**                      | Customers (and leads, P3)                                                                                             | Sales → Customers; "Customers & leads"                                                      | Keep "Customers" one click away; also a tab under Sales for classic users (unverified that QBO still shows it there).     |
| 4   | **Expenses & Bills**                  | Expense transactions (Expenses) · Bills · Bill payments · Purchase orders · Vendors · Contractors (P2) · Mileage (P2) | Expenses centre tabs: Expenses, Bills, Vendors, Contractors, Mileage                        |                                                                                                                           |
| 5   | **Projects**                          | Projects list                                                                                                         | Projects                                                                                    | P1 per PLAN (Phase 6).                                                                                                    |
| 6   | **Time**                              | Time entries / timesheets · Approvals (P2)                                                                            | Time                                                                                        |                                                                                                                           |
| 7   | **Team**                              | Employees · Contractors                                                                                               | Payroll/Workers                                                                             | No payroll in v1; employees exist for time tracking.                                                                      |
| 8   | **Taxes**                             | Sales tax · 1099 filings (Business taxes)                                                                             | Taxes (Sales tax, 1099 filings, Payroll tax)                                                | New UI splits "Sales Tax" and "Business Taxes" into two apps.                                                             |
| 9   | **Budgets** (under Reports in new UI) | Budgets                                                                                                               | Budgets                                                                                     | New UI puts budgets/forecasts under "Reports and Analytics".                                                              |

Navigation behaviours to copy:

- **Pinning**: user chooses which hubs show in the sidebar and drags to reorder ("Customize" → Save). Unpinned hubs
  remain in All apps. Admin can additionally hide a hub for all users (Evenbooks improvement).
- **Bookmarks**: any page can be bookmarked with a custom label; list editable and sortable.
- **Collapsed rail**: icons only with fly-out menus on hover (both QBO generations support a collapsed state).
- **Privacy toggle** on the home page hides all amounts.

### 1.4 Home / dashboard widgets

QBO's home (new UI "Dashboard") is a widget grid. User can **Customize → add/remove/resize/reorder** widgets; a
**privacy** toggle hides figures; a "Create actions" shortcut strip (up to ~10 shortcuts) sits near the top.
Widgets observed (US Plus):

| Widget                           | Content                                                                                                                               | Interaction                                                                   |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Shortcuts / create actions       | Buttons: Create invoice, Record expense, Add bank deposit, Create check, Pay bills, etc.                                              | Customisable list                                                             |
| Setup / tasks checklist          | Onboarding tasks, things to review (uncategorised transactions, overdue invoices)                                                     | Click → page                                                                  |
| **Bank accounts**                | One row per bank/credit-card account: **Bank balance** vs **In QuickBooks** balance, "Updated n ago", count of transactions to review | Click row → bank feed for that account; "Connect accounts"; "Go to registers" |
| **Profit & loss**                | Net income for period (This month / quarter / year / last), income and expense bars, "n to review" badge                              | Period selector; click → P&L report                                           |
| **Expenses**                     | Donut by top spending categories for period                                                                                           | Click → P&L detail                                                            |
| **Invoices**                     | Unpaid (overdue vs not due yet) and Paid in last 30 days (not deposited vs deposited)                                                 | Click segment → filtered invoices list                                        |
| **Sales**                        | Total sales trend line for period                                                                                                     | Click → sales report                                                          |
| Cash flow                        | Money in/out trend, cash balance, planner link (Cash flow dashboard)                                                                  | Click → cash flow planner (P3)                                                |
| Accounts receivable / payable    | Aging buckets                                                                                                                         | Click → aging reports                                                         |
| Sales & get-paid funnel (new UI) | Estimates → unbilled → unpaid → paid                                                                                                  | Click stage → list                                                            |
| Deposits / Business feed summary | AI summary (skip)                                                                                                                     | —                                                                             |

Evenbooks v1 home: shortcuts strip, bank accounts, P&L, expenses donut, invoices bar, sales trend, AR/AP aging,
plus privacy toggle and customise mode.

Sources: [Navigate QuickBooks Online (US)](https://quickbooks.intuit.com/learn-support/en-us/help-article/product-setup/navigate-quickbooks-online-menus-transactions-set/L5eM9dp7W_US_en_US) ·
[Explore the new QuickBooks (CA)](https://quickbooks.intuit.com/ca/resources/product-update/explore-the-new-quickbooks/) ·
[Intuit education program lesson 2, 2025 (gear menu columns, dashboards, privacy mode, nav sections)](https://digitalasset.intuit.com/render/content/dam/intuit/ic/en_ca/content/Intuit-education-program-ca-qbo-lesson-2-2025.pdf) ·
[QuickBooks improvements 2026 (homepage customisation)](https://quickbooks.intuit.com/r/product-update/quickbooks-improvements-2026/)

---

## 2. "+ New" menu

### 2.1 Classic "+ New" (the reference layout)

Four columns, in this order. A **Show more / Show less** toggle switches between a compact list of the most common
items and the full list. Items appear only if the feature is on (e.g. Purchase order needs the PO setting; delayed
charges are always on; payroll items need payroll).

| Customers                 | Vendors                 | Employees                                | Other                            |
| ------------------------- | ----------------------- | ---------------------------------------- | -------------------------------- |
| Invoice                   | Expense                 | Payroll _(skip)_                         | Bank deposit                     |
| Receive payment           | Check                   | Single time activity                     | Transfer                         |
| Statement                 | Bill                    | Weekly timesheet                         | Journal entry                    |
| Estimate                  | Pay bills               | Approve time (unverified)                | Inventory qty adjustment         |
| Credit memo               | Purchase order          | Contractor / Add contractor (unverified) | Pay down credit card             |
| Sales receipt             | Vendor credit           |                                          | Add product/service (unverified) |
| Refund receipt            | Credit card credit      |                                          | Task (unverified)                |
| Delayed credit            | Print checks            |                                          |                                  |
| Delayed charge            | Add vendor (unverified) |                                          |                                  |
| Add customer (unverified) |                         |                                          |                                  |

The compact ("Show less") view typically shows Invoice, Receive payment, Estimate, Sales receipt (Customers);
Expense, Check, Bill (Vendors); Single time activity (Employees); Bank deposit, Transfer, Journal entry (Other)
**(unverified exact compact set)**.

### 2.2 New-UI "Create" menu

Hovering **Create** shows the same transaction types. Intuit describes them as split into _sales transactions_ and
_expense transactions_, plus quick-create for customers, vendors and team members, projects, tasks and goals, and a
user-customisable list of favourite create actions. Exact column headings are **(unverified)**.

### 2.3 Evenbooks "+ New" spec

- Keep the **classic four-column layout and order** (most recognisable to both cohorts; the new UI's items are the same).
- Search-as-you-type box at the top of the menu (Evenbooks improvement).
- Each item shows its keyboard shortcut where one exists (section 9).
- Compact/full toggle remembered per user.
- Items for features Evenbooks has not built yet are hidden, not greyed.

| Item                                                                                                           | Evenbooks server status (from PLAN.md)                                                                            |
| -------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Invoice, Receive payment, Estimate, Credit memo, Sales receipt                                                 | Exists (invoices, payments received, estimates, credit notes, receipts)                                           |
| Refund receipt                                                                                                 | Partial (credit-note refund exists; standalone refund receipt is a gap)                                           |
| Statement, Delayed charge, Delayed credit                                                                      | **Gap** (Phase 4)                                                                                                 |
| Expense, Check, Bill, Pay bills, Vendor credit                                                                 | Exists (expenses, bills, bill payments, vendor credits); Check = expense with check number + print (gap: print)   |
| Purchase order, Credit card credit                                                                             | **Gap** (PO Phase 6; credit-card credit = vendor credit/refund on a card account, unverified mapping)             |
| Single time activity, Weekly timesheet                                                                         | **Gap** (Phase 6)                                                                                                 |
| Bank deposit (with undeposited funds), Transfer, Journal entry, Inventory qty adjustment, Pay down credit card | Transfer, journal, inventory adjustment exist; bank deposit/undeposited funds and "pay down credit card" are gaps |

Sources: [Intuit education program lesson 2 (four categories)](https://digitalasset.intuit.com/render/content/dam/intuit/ic/en_ca/content/Intuit-education-program-ca-qbo-lesson-2-2025.pdf) ·
[Explore the new QuickBooks (CA): Create replaces +New](https://quickbooks.intuit.com/ca/resources/product-update/explore-the-new-quickbooks/) ·
[Understand the navigation menu (CA)](https://quickbooks.intuit.com/learn-support/en-ca/help-article/bookkeeping-processes/understand-navigation-menu-quickbooks-intuit/L310NeoHY_CA_en_CA)

---

## 3. Core forms

### 3.0 Conventions shared by every QBO transaction form

**Layout.** Full-screen form that slides over the current page. Title bar at top-left: icon + form name + number
(e.g. "Invoice #1042"); top-right: recent-transactions clock icon, settings cog (form-level options such as showing
SKU/service date/class columns), help, close (X). The **"who" field is always top-left**, dates in the header,
line-item grid in the middle, messages/memo/attachments bottom-left, totals bottom-right, a **sticky dark footer bar** with buttons.

**Line-item grid behaviour.**

- Row number column with drag handle; trash icon at row end.
- Starts with 2 blank rows; typing in the last row auto-adds rows. Buttons below grid: **Add lines** (adds several),
  **Clear all lines**, **Add subtotal** (sales forms only).
- Choosing a product/service fills description, rate and taxable flag from the item; Qty × Rate = Amount; editing
  Amount back-computes Rate.
- Expense forms have two collapsible grids: **Category details** (account-based) and **Item details** (product-based).
- Amount/Rate fields accept arithmetic (`108*1.085`, evaluated on Tab).

**Footer bar (classic, sales forms).** Left: **Cancel**, **Clear** (new form) or **Revert** (editing). Centre:
**Print or Preview**, **Make recurring**, **Customize** (form style), **More** (after save: Copy, Void, Delete,
Transaction journal, Audit history). Right: **Save** and a split primary button: **Save and send** with menu
**Save and new / Save and close / Save and share link**. The last-used split option becomes the default (sticky).

**Footer bar (expense forms).** Left: Cancel, Clear. Centre: Print, Make recurring, More. Right: Save, **Save and new**
(split: Save and close). Bills add **Schedule payment / Save and schedule payment** (bill pay; skip).

**After-save "More" menu** (unverified exact contents per form): Copy, Void, Delete, Transaction journal (shows the
debits/credits posted), Audit history.

**Common header options driven by settings:** custom transaction numbers (shows a "No." field), Location (if
location tracking on), Class (header or per-line, if class tracking on), Tags, Currency (if multicurrency on;
shows exchange rate), custom fields (Plus: up to ~4 on sales forms in classic; Adv: more).

**Defaults and automatic behaviour (apply everywhere):**

- Picking a customer fills: email (To/Cc/Bcc), billing address, shipping address, **terms** (customer terms else
  company default), preferred delivery method (Print later / Send later), payment method, tax-exempt status, and
  currency. Picking a vendor fills mailing address, terms and, if set, a **default expense category** on the first row.
- **Terms → due date**: due date = transaction date + term days (Net 15/30/60, Due on receipt) or "day n of next
  month" terms; editing the due date manually is allowed. Changing terms recalculates due date.
- **Auto-apply**: when you open Receive payment for a customer with credits, open credits can be auto-applied
  (Advanced setting "Automatically apply credits"); "Automatically apply bill payments" does the same on A/P.
- **Undeposited funds**: Receive payment and Sales receipt default **Deposit to = Undeposited Funds** (relabelled
  "Payments to deposit" in recent US UI, unverified) so several payments can be grouped into one Bank deposit
  matching the bank's single deposit line.
- **Linked transactions**: choosing a customer with open estimates/charges/time shows a right-hand **drawer**
  ("Add to invoice") listing them; adding pulls the lines in. Same for vendors with open purchase orders on a bill.
- Unsaved-changes prompt on close; **duplicate number warning** (setting) on checks and bills.

### 3.1 Invoice

Two invoice designs exist: the classic form and the newer WYSIWYG "invoice that looks like the PDF" design
(2023 onward; in some regions it fell back to classic when sales tax or payments were on). Evenbooks should
implement the **classic field set and order** below in a single responsive layout, and borrow the new design's
live preview as a side panel (P2).

**Header (classic order, left→right, top→bottom)**

| Field                                                 | Notes                                                                                                        |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Customer                                              | Searchable dropdown with "+ Add new" quick-create. Top-left.                                                 |
| Customer email                                        | With Cc/Bcc link. "Send later" checkbox in older versions.                                                   |
| _Balance due (big number)_                            | Top-right, updates live. Below it on saved invoices: status (e.g. Overdue / Paid), "Receive payment" button. |
| Billing address                                       | Multi-line, editable per invoice.                                                                            |
| Terms                                                 | Dropdown (Due on receipt, Net 15, Net 30, Net 60, custom).                                                   |
| Invoice date                                          | Defaults to today.                                                                                           |
| Due date                                              | Computed from terms.                                                                                         |
| Shipping to / Ship via / Shipping date / Tracking no. | Only if shipping is on (Settings → Sales).                                                                   |
| Location                                              | If location tracking on.                                                                                     |
| Class                                                 | If class tracking per transaction.                                                                           |
| Invoice no.                                           | If custom transaction numbers on; otherwise auto.                                                            |
| Tags                                                  | Free tags.                                                                                                   |
| Custom fields                                         | As configured.                                                                                               |
| Crew #, P.O. number, Sales rep…                       | Typical custom fields (examples; user-defined).                                                              |

**Line-item grid columns**: # · **Service date** (optional) · **Product/Service** · **SKU** (optional) ·
**Description** · **Qty** · **Rate** · **Amount** · **Tax** (checkbox, US) · **Class** (if per-line classes) · delete.

**Footer, left**: **Message on invoice** (prints on the invoice) · **Message on statement** (prints on customer
statements only) · **Attachments** (drag-drop, max size per file; "Attach to email" checkbox per file).
New design renames: "Note to customer", "Memo on statement (hidden)", and an **Internal customer notes** field
visible only inside the company.

**Footer, right (totals block, in order)**: Subtotal · **Discount** (percent or value; before or after tax per
setting) · Taxable subtotal · **Sales tax** (rate selector or automatic calculation, with "override") ·
**Shipping** (if on) · **Total** · **Deposit** (if deposits on; amount already received) · **Balance due**.
Payments section (online payment options: card/ACH toggles) appears above the footer when payments are enabled.

**Buttons**: Cancel · Clear · Print or Preview · Make recurring · Customize · More · Save · **Save and send** ▾
(Save and new, Save and close, Save and share link). New design: **Review and send** primary, Save and close, menu
with Save and new / Print or download / Share link.

**Behaviours**: progress invoicing from an estimate (invoice % or per-line amounts against an estimate) when the
setting is on; "Add to invoice" drawer for open estimates, delayed charges/credits, billable time and expenses;
late fees (setting); reminders; status lifecycle Draft (unsent) → Sent → Viewed → Partially paid → Paid →
Deposited, plus Overdue and Voided.

### 3.2 Estimate

Header: Customer · Email (Cc/Bcc) · **Estimate status** (Pending, Accepted, Closed, Rejected) shown top-left
under the title · Billing address · Shipping (if on) · **Estimate date** · **Expiration date** · **Accepted by** ·
**Accepted date** · Location/Class/Tags/No./custom fields as invoice.
Grid: same as invoice. Footer: **Message displayed on estimate**, **Memo**, Attachments; totals: Subtotal, Discount,
Sales tax, Shipping, Total.
Buttons: same pattern as invoice (Save and send ▾). After save: **Create invoice** (full or progress) and
**Copy to purchase order** (if POs on, unverified label); "Request deposit" (new UI, unverified).

### 3.3 Sales receipt

Header: Customer · Email · Billing address · **Sales receipt date** · **Payment method** · **Reference no.** ·
**Deposit to** (default Undeposited Funds) · Location/Class/Tags/No.
Grid: invoice grid. Footer: **Message displayed on sales receipt**, **Message displayed on statement**, Attachments;
totals: Subtotal, Discount, Sales tax, Shipping, Total, **Amount received**, Balance due (0).
Buttons: Save and send ▾ (Save and new, Save and close), Print or Preview, Make recurring, More.

### 3.4 Receive payment

Header: **Customer** · **Find by invoice no.** (alternative entry) · Email · **Amount received** (big, top-right as
"Amount received") · **Payment date** · **Payment method** · **Reference no.** · **Deposit to** (default
Undeposited Funds) · Location (if on).
Grid 1, **Outstanding transactions**: checkbox · Description (e.g. "Invoice # 1001 (05/01/2026)") · Due date ·
Original amount · Open balance · **Payment**. Filter/search and "Find by" link; "Clear payment".
Grid 2, **Credits** (when the customer has credit memos/unapplied payments): checkbox · Description · Original amount ·
Open balance · Payment.
Footer: **Memo**, Attachments; right: **Amount to apply**, **Amount to credit** (overpayment stays as credit).
Rules: entering Amount received auto-allocates to oldest invoices first (setting-dependent, unverified default);
ticking rows fills Payment with open balance. Buttons: Cancel/Clear · Print · More · Save and new ▾ (Save and close, Save and send receipt).

### 3.5 Credit memo

Header: Customer · Email · Billing address · **Credit memo date** · Location/Class/Tags/No.
Grid: invoice grid. Footer: **Message displayed on credit memo**, **Message displayed on statement**, Attachments;
totals: Subtotal, Discount, Sales tax, Total, **Total credit**.
Behaviour: when "Automatically apply credits" is on, the credit is applied to the customer's next/open invoice;
otherwise it is applied in Receive payment. Buttons: Save and send ▾.

### 3.6 Refund receipt

Header: Customer · Email · Billing address · **Refund receipt date** · **Payment method** · **Refund from**
(bank/credit account, shows **Balance**) · **Check no.** + **Print later** (when refunding from a bank account) ·
Location/Class/Tags/No. Total refunded shown top-right.
Grid: invoice grid. Footer: **Message displayed on refund receipt**, message on statement, Attachments; totals as
sales receipt with Total refund. Buttons: Save and send ▾, Print or Preview.

### 3.7 Delayed charge / Delayed credit (non-posting)

Header: Customer · **Delayed charge date** (or delayed credit date) · Location/Class/Tags/No.
Grid: invoice grid (no tax column effect until invoiced). Footer: **Memo**, Attachments; Total.
Behaviour: posts **nothing** to the ledger; appears in the customer's "Add to invoice" drawer and is pulled onto the
next invoice (credit lines appear negative). Status: Open → Closed when used.
Buttons: Save and new ▾ (Save and close).

### 3.8 Statement

Header: **Statement type** (Balance forward · Open item · Transaction statement) · **Statement date** ·
**Customer balance status** (All · Open · Overdue) · **Start date** / **End date** (for balance forward and
transaction types) · **Apply** button.
Grid: list of customers matching the filter: checkbox · Recipients (customer) · Email address · Balance.
Footer: "Statements to send / print" counts; **Print or Preview**, **Save and send** ▾ (Save and close).
Behaviour: saving creates a Statement record in the customer's transaction list (non-posting). Statement PDF shows
aging table (Current, 1–30, 31–60, 61–90, 90+) when the Sales setting "Show aging table" is on.

### 3.9 Expense

Header: **Payee** (any contact: vendor, customer, employee) · **Payment account** (bank or credit card; shows
**Balance**) · **Payment date** · **Payment method** · **Ref no.** · Permit no. (unverified, some versions) ·
Location · Tags. Amount (big) top-right.
Grid 1, **Category details**: # · **Category** (account) · **Description** · **Amount** · **Billable** (checkbox) ·
**Tax** (checkbox, if sales tax on purchases) · **Customer** (customer/project) · **Class** · delete.
Grid 2, **Item details** (if "Show items table" on): # · **Product/Service** · Description · Qty · Rate · Amount ·
Billable · Tax · Customer · Class.
Footer: **Memo**, Attachments; totals: Subtotal, Sales tax (if applicable), **Total**.
Buttons: Cancel · Clear · Make recurring · More · Save · **Save and new** ▾ (Save and close).
Behaviour: Billable + Customer makes the line appear in that customer's "Add to invoice" drawer (with markup %
if set). Expense form can also record a refund (negative) via credit-card credit.

### 3.10 Check

Header: **Payee** · **Bank account** (with Balance) · **Mailing address** · **Payment date** · **Check no.** ·
**Print later** checkbox · Location · Tags. Amount top-right.
Grids, footer and totals: same as Expense.
Buttons add **Print check** and **Order checks** (skip). Pay bills via check shows printed-check queue
("Print checks" in + New → choose account, starting number, check style: voucher/standard/wallet, alignment).

### 3.11 Bill

Header: **Vendor** · **Mailing address** · **Terms** · **Bill date** · **Due date** (from terms) · **Bill no.** ·
Location · Tags. Balance due top-right.
Grids: Category details and Item details as Expense.
Footer: **Memo**, Attachments; Total.
Buttons: Cancel/Clear · Make recurring · More · Save · **Save and new** ▾ (Save and close); after save:
**Make payment** (opens Bill payment for this bill) and **Schedule payment** (bill pay; skip).
Behaviour: open POs for the vendor appear in an "Add to bill" drawer; adding links the PO lines (partial receipt
closes PO lines by quantity).

### 3.12 Pay bills (batch)

Header: **Payment account** (bank or credit card, with balance) · **Payment date** · **Starting check no.** ·
**Print later** checkbox. Top-right: **Total payment amount**.
Filter: Last 365 days, overdue only, payee filter (unverified exact options; 2026 update adds status filters).
Grid: checkbox · **Payee** · **Ref no.** · **Due date** · **Open balance** · **Credit applied** (vendor credits
available) · **Payment** · **Total amount**.
Footer: Cancel, Clear, **Save and print** / **Save and close** ▾.
Single-bill variant: **Bill payment** form (payee, payment account, payment date, ref/check no., amount, list of
open bills and credits, memo).

### 3.13 Vendor credit

Header: **Vendor** · Mailing address · **Payment date** · **Ref no.** · Location · Tags; **Credit amount** top-right.
Grids: Category details and Item details. Footer: Memo, Attachments; Total.
Behaviour: appears as "Credit applied" in Pay bills / Bill payment.

### 3.14 Purchase order

Header: **Vendor** · **Email** (Cc/Bcc) · **Purchase Order status** (Open/Closed) · **Mailing address** ·
**Ship to** (customer, for drop-ship) · **Shipping address** · **Purchase Order date** · **Ship via** ·
Location · Tags · **Purchase Order no.** · custom fields. Amount top-right.
Grids: Category details, Item details (with **Received** and **Closed** indicators per line after use).
Footer: **Your message to vendor**, **Memo**, Attachments; Total.
Buttons: Save and send ▾ (Save and new, Save and close), Print or Preview, Make recurring, More (Copy to bill (unverified)).
Behaviour: non-posting; converted via Bill / Expense / Check "Add to" drawer.

### 3.15 Bank deposit

Header: **Account** (deposit to, with balance) · **Date** · Location · Tags.
Section 1, **Select the existing payments to include in this deposit** (from Undeposited Funds): checkbox ·
**Received from** · **Date** · **Type** · **Payment method** · **Memo** · **Ref no.** · **Amount**. "Select all".
Section 2, **Add funds to this deposit**: # · **Received from** · **Account** (income/other) · **Description** ·
**Payment method** · **Ref no.** · **Amount** · Class.
Footer: **Memo**, **Cash back goes to** (account), **Cash back memo**, **Cash back amount**, Attachments;
**Total** top-right and bottom.
Buttons: Cancel/Clear · Print (deposit slip) · Make recurring · More · Save and new ▾.

### 3.16 Transfer

Fields (single panel): **Transfer Funds From** (account, shows balance) · **Transfer Funds To** (account, shows
balance) · **Transfer Amount** · **Date** · **Memo** · Location · Tags · Attachments.
Buttons: Save and new ▾ (Save and close), Make recurring.

### 3.17 Journal entry

Header: **Journal date** · **Journal no.** · Currency (if multicurrency) · Location (header-level) ·
"Is adjusting journal entry?" checkbox (accountant users) · Tags.
Grid: # · **Account** · **Debits** · **Credits** · **Description** · **Name** (customer/vendor/employee; required for
A/R and A/P lines) · **Class** · **Sales tax** (unverified, non-US) · delete. Footer row shows running totals of
Debits and Credits; save blocked until equal.
Footer: **Memo**, Attachments. Buttons: Cancel/Clear · Make recurring · **Reverse** (after save, creates reversing
entry dated first of next month) · More · Save and new ▾.
Behaviour: tabbing from Debits to the next row pre-fills the balancing amount; description copies down.

### 3.18 Time activity (single) and weekly timesheet

**Single time activity**: **Name** (employee or vendor) · **Date** · **Customer/Project** · **Service** (item) ·
**Billable (/hr)** checkbox + rate · Taxable · **Class**/Location · **Enter start and end times** checkbox (then Start
time, End time, Break) else **Time** (hh:mm) · **Description**. Summary of Total time and billable amount at bottom.
Buttons: Save and new ▾, Duplicate (unverified).
**Weekly timesheet**: Name · week selector; grid rows: Customer/Project · Service · Billable + rate · Description ·
one column per day (Mon–Sun) · Total; footer: weekly totals. Billable time appears in "Add to invoice" drawer.

Sources: [Intuit education program lesson 2 (form anatomy, footer buttons)](https://digitalasset.intuit.com/render/content/dam/intuit/ic/en_ca/content/Intuit-education-program-ca-qbo-lesson-2-2025.pdf) ·
[See what's new with estimates and invoices (CA)](https://quickbooks.intuit.com/learn-support/en-ca/help-article/job-estimates/see-whats-new-estimates-invoices-quickbooks-online/L9jVVT2GY_CA_en_CA) ·
[Community: memo / message-on-statement fields in the new invoice](https://quickbooks.intuit.com/learn-support/en-us/other-questions/where-is-the-message-on-statement-field-on-the-new-invoice/00/1286201) ·
[Community: internal customer notes](https://quickbooks.intuit.com/community/sales-customers-70/would-like-to-add-internal-notes-on-an-invoice-152755) ·
[Keyboard shortcuts article (QuickMath, Ref # field +/-, "To Print")](https://quickbooks.intuit.com/learn-support/en-us/help-article/product-setup/keyboard-shortcuts-quickbooks-online/L49aUqVh2_US_en_US) ·
[QuickBooks improvements 2026 (Pay bills changes)](https://quickbooks.intuit.com/r/product-update/quickbooks-improvements-2026/).
Field-level detail for forms 3.2–3.18 is drawn from long-standing product knowledge; treat individual labels as
(unverified) until checked against a live company.

---

## 4. List / centre pages

### 4.0 Shared list-page pattern

- Page title + primary action button at top-right (e.g. **New customer** ▾ with "Import customers").
- **Money bar**: a horizontal strip of coloured segments with amount and count, each a filter shortcut. Clicking a
  segment filters the table; clicking again clears it.
- Toolbar above table: **Batch actions** ▾ (enabled when rows are ticked), search box, **Filter** ▾ popover, then
  icons: print list, export to spreadsheet, **table settings cog** (choose columns, rows per page, include inactive, compact).
- Table: checkbox column; sortable headers; row click opens the record (contact page or form); last column
  **Action** = a primary link (context-sensitive) plus ▾ menu of secondary actions.
- Paging at bottom (First · Previous · 1–50 of N · Next · Last).

### 4.1 Customers (Customer Hub → Customers; classic Sales → Customers)

| Element              | Content                                                                                                                                                                                                                                                                                 |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Money bar            | Unbilled: **Estimates**, **Unbilled income** · Unpaid: **Overdue invoices**, **Open invoices and credits** · Paid: **Recently paid** (last 30 days) (labels unverified in new UI)                                                                                                       |
| Default columns      | **Customer/Company** (name with company below), **Phone**, **Open balance**, **Action**. Optional via cog: Email, Address, Attachments, Customer type, Currency, Notes                                                                                                                  |
| Filters              | Status (Active/Inactive/All), customer type; money-bar segments                                                                                                                                                                                                                         |
| Batch actions        | **Email**, **Send statements**, **Make inactive**                                                                                                                                                                                                                                       |
| Row action           | Primary: **Create invoice** (or **Receive payment** when there is an open balance). ▾: Create sales receipt, Create estimate, Create charge, Create time activity, Create statement, Make inactive                                                                                      |
| Customer detail page | Header with name, contact, open balance and overdue; **Edit**; **New transaction** ▾. Tabs: **Transaction list** (filters by type/status/date; batch actions), **Statements**, **Customer details**, **Projects** (if on), **Late fees**/**Recurring transactions** (unverified), Notes |

**Customer form (Add customer)** sections: Name and contact (Title, First, Middle, Last, Suffix, Company name,
**Customer display name** required, Email, Phone, Mobile, Fax, Other, Website, Name to print on checks, "Is a
sub-customer" + parent + bill-with-parent) · Addresses (Billing, Shipping, "Same as billing") · Notes and
attachments · Payments (Primary payment method, Terms, Sales form delivery options, Language) · Additional info
(Customer type, **Tax exempt** + reason, Opening balance + as of) · Custom fields.

### 4.2 Vendors (Expenses & Bills → Vendors)

| Element         | Content                                                                                                                                |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Money bar       | **Purchase orders** (last 365 days) · Unpaid: **Overdue**, **Open bills** (last 365 days) · Paid: **Paid** (last 30 days)              |
| Default columns | **Vendor/Company**, **Phone**, **Email**, **Open balance**, **Action** (optional: Address, Currency, 1099 tracking, Attachments)       |
| Filters         | Active/Inactive, 1099 vendors (unverified)                                                                                             |
| Batch actions   | **Email**, **Make inactive** (1099 actions under Taxes)                                                                                |
| Row action      | Primary: **Create bill** (or **Make payment** when open balance). ▾: Create expense, Write check, Create purchase order, Make inactive |
| Detail page     | Tabs: **Transaction list**, **Vendor details**, Notes                                                                                  |

**Vendor form**: Name and contact (as customer, plus Account no.), Address, Notes/attachments, Additional info
(**Business ID no./SSN**, **Track payments for 1099**, Default expense category, **Terms**, Opening balance), custom fields.

### 4.3 Products & services (Sales & Get Paid → Products & services)

| Element         | Content                                                                                                                                                                                |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Header strip    | Stock status cards: **Low stock**, **Out of stock** (inventory on)                                                                                                                     |
| Default columns | **Name**, **SKU**, **Type** (Inventory, Non-inventory, Service, Bundle), **Sales description**, **Sales price**, **Cost**, **Taxable**, **Qty on hand**, **Reorder point**, **Action** |
| Filters         | Status (Active/Inactive/All), Type, Stock status, Category                                                                                                                             |
| Batch actions   | Make inactive, **Assign category**, **Reorder** (create PO), Adjust quantity (unverified)                                                                                              |
| Row action      | Primary: **Edit**. ▾: Make inactive, Run report (QuickReport), Duplicate, Adjust quantity, Adjust starting value, Reorder                                                              |
| Toolbar extras  | **More** ▾ → Manage categories, Run report; **New** ▾ → Import                                                                                                                         |

Item form: type chooser first (Inventory / Non-inventory / Service / Bundle), then Name, SKU, image, Category;
_Inventory_: Initial qty on hand, As-of date, Reorder point, Inventory asset account; Sales: "I sell this…",
description, **Sales price/rate**, **Income account**, Sales tax category; Purchasing: "I purchase this…",
description, **Cost**, **Expense account** (COGS for inventory), **Preferred vendor**.

### 4.4 Chart of accounts (Accounting → Chart of accounts)

| Element         | Content                                                                                                                                                                                                                                                                         |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Header          | **New** ▾ (Import); **Run report** (Account List); "See your Chart of Accounts" first-visit screen (skip)                                                                                                                                                                       |
| Default columns | **Number** (if account numbers on) · **Name** (sub-accounts indented under parent) · **Account type** · **Detail type** · **QuickBooks balance** · **Bank balance** (for connected accounts) · **Action**                                                                       |
| Filters         | Status (Active/Inactive/All), Account type; search by name/number                                                                                                                                                                                                               |
| Batch actions   | Make inactive (unverified); in "edit numbers" mode, inline editing of account numbers                                                                                                                                                                                           |
| Row action      | Primary: **View register** (balance-sheet accounts) or **Run report** (P&L accounts) — the new UI calls the register "Account history". ▾: Edit, Make inactive, Run report                                                                                                      |
| Account form    | **Account name**, **Account number** (if on), **Account type**, **Detail type** (list with description panel), **Make this a subaccount** + **Parent account**, **Description**, **Opening balance** + as-of (balance-sheet types), Currency (if on), Default tax code (non-US) |

**Register / Account history**: ledger-style list with inline add row (type selector, date, ref no., payee, memo,
payment, deposit, reconcile status ✓/R, running balance). Columns: Date, Ref no., Type, Payee, Account, Memo,
Payment/Decrease, Deposit/Increase, ✓, Balance. Filter by date/type/reconcile status; Go to bank feed.

### 4.5 Sales transactions (Sales & Get Paid → All sales / Invoices)

**All sales**

| Element            | Content                                                                                                                                                                                                                                                                                                                     |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Money bar          | Unbilled (last 365 days): **Estimates**, **Unbilled income** · Unpaid (last 365): **Overdue**, **Open invoices** · Paid: **Not deposited**, **Deposited** (last 30 days)                                                                                                                                                    |
| Default columns    | **Date**, **Type**, **No.**, **Customer**, **Memo**, **Amount**, **Status**, **Action** (optional: Due date, Balance, Total before tax, Tax, Last delivered, Email, Attachments, P.O. number, Sales rep)                                                                                                                    |
| Filters            | **Type** (All transactions, Estimates, Invoices, Sales receipts, Credit memos, Unbilled income, Recently paid, Money received, Statements, Delayed charges/credits), **Status** (All, Open, Overdue, Paid, Pending, Accepted, Closed, Rejected), **Delivery method** (Any, Print later, Send later), **Date**, **Customer** |
| Batch actions      | **Print transactions**, **Print packing slip**, **Send transactions**, Send reminders (unverified)                                                                                                                                                                                                                          |
| Row action by type | Invoice: **Receive payment** ▾ Print, Send, Send reminder, Share link, Copy, Void, Delete · Estimate: **Create invoice** ▾ Print, Send, Copy, Delete, Update status · Sales receipt: **Print** ▾ Send, Copy, Void, Delete                                                                                                   |

**Invoices**: top has an **Unpaid** bar (Overdue vs Not due yet) and a **Paid** bar (Not deposited vs Deposited, last
30 days). Columns: **Date**, **No.**, **Customer**, **Amount**, **Status** (Overdue _n_ days / Due in _n_ days /
Partially paid / Paid / Deposited / Voided, plus delivery indicators Sent / Viewed), **Action** (Receive payment ▾
Print, Send, Send reminder, Share invoice link, Print delivery slip, View/Edit, Copy, Void, Delete).
Filters: Status, Date, Customer. Batch: Print, Send, Send reminders. **Estimates** tab similar with status
Pending/Accepted/Converted/Closed/Rejected and expiry.

### 4.6 Expenses (Expenses & Bills → Expenses / Bills)

**Expense transactions**: no money bar (unverified; some versions show none). Columns: **Date**, **Type**, **No.**,
**Payee**, **Class**, **Category**, **Total before sales tax**, **Sales tax**, **Total**, **Action** (View/Edit ▾
Copy, Delete, Void, Print check). Filters: **Type** (All, Expenses, Bills, Bill payments, Checks, Purchase orders,
Recently paid, Vendor credits, Credit card credits/payments, Unbilled? ), **Status** (All, Open, Overdue, Paid),
**Delivery method** (Print later), **Date**, **Payee**, **Category**. Batch: **Print transactions**, **Categorize
selected** (re-category in bulk), Print checks (unverified). Primary button: **New transaction** ▾ (Time activity,
Bill, Expense, Check, Purchase order, Vendor credit, Credit card credit, Print checks).

**Bills**: tabs/segments **Unpaid** / **Paid** (and For review/Inbox in bill-pay, skip). Columns: Payee, Due date,
Bill amount, Open balance, Status (Overdue/Due later), Action (**Schedule payment** / **Mark as paid** ▾ View/Edit,
Delete). Filter by status/due date/payee.

Sources: [Intuit education program lesson 2 (Sales centre tabs, invoice dashboard bars, Expenses filters, Bills, Suppliers)](https://digitalasset.intuit.com/render/content/dam/intuit/ic/en_ca/content/Intuit-education-program-ca-qbo-lesson-2-2025.pdf) ·
[Navigate QuickBooks Online (US): where lists live](https://quickbooks.intuit.com/learn-support/en-us/help-article/product-setup/navigate-quickbooks-online-menus-transactions-set/L5eM9dp7W_US_en_US) ·
[See what's new with estimates and invoices (CA)](https://quickbooks.intuit.com/learn-support/en-ca/help-article/job-estimates/see-whats-new-estimates-invoices-quickbooks-online/L9jVVT2GY_CA_en_CA).
Column/money-bar labels for 4.1–4.6 are (unverified) at label level; verify against a live company.

---

## 5. Banking

### 5.1 Bank transactions (Accounting → Bank transactions)

**Page layout (US, current):**

1. **Account cards** carousel at top: one card per connected bank/credit-card account, showing **Bank balance**,
   **In QuickBooks** balance, last-updated time, and count **n to review**. Selecting a card scopes the page.
   Header buttons: **Link account**, **Update** (refresh feeds), ▾ **Upload from file** (CSV/QFX/QBO/OFX),
   **Manage connections**; a **Go to registers** link.
2. **Tabs**: **For review** (_n_) · **Categorized** · **Excluded**. (An "Pending / Posted" naming and a redesigned,
   AI-ranked banking page exist in other regions in 2025–2026; the US help centre still documents the three tabs above.)
3. **Toolbar**: Batch actions ▾ (**Accept**/**Confirm** selected, **Categorize** selected, **Exclude** selected),
   quick filters (**All**, **Recognized**, i.e. has a rule/match suggestion; unverified labels), search by
   description/amount/check no., **Filter** (date range, Money in/out, uncategorised only), print, export, column cog
   (show/hide Payee, Tax, bank detail, check number, Memo).
4. **Table columns**: checkbox · **Date** · **Description** (bank text, editable payee) · **Payee** · **Category or
   match** (suggested category, or "n matches found"/the matched record in green) · **Spent** · **Received** ·
   **Action** (**Add**, **Match**, or **View** depending on suggestion; new UI: **Post** with ▾ for Split and history).

**Expanding a row** reveals an inline editor with a radio choice:

| Mode                              | Fields                                                                                                                                                                                                                                                                     | Result                                                                                                                                |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| **Categorize** (Add)              | Vendor/Customer (payee), Category (account), Location, Class, Tags, Memo, Attachments; links: **Split**, **Create a rule from this**, **Exclude**                                                                                                                          | Creates an Expense (money out) or Deposit (money in); for checks with a number it creates a Check. Sales receipt option for money in. |
| **Find match** / Match            | List of suggested open transactions (invoices/payments/bills/deposits/transfers within the date window), confidence order; **Find other records** opens a dialog: search by payee/date/amount, multiselect; "Resolve difference" adds an adjustment line if amounts differ | Links the feed line to existing record(s) and marks them cleared                                                                      |
| **Record as transfer**            | Transferred to/from account, Memo                                                                                                                                                                                                                                          | Creates a Transfer                                                                                                                    |
| **Record as credit card payment** | Credit card account                                                                                                                                                                                                                                                        | Creates a credit card payment (pay down card)                                                                                         |

**Split** dialog: rows of Category · Description · Class · Customer · Amount; must sum to the bank amount.

**Categorized tab**: columns Date, Description, Payee, Added or matched (link to record), Rule (if applied), Spent,
Received, Action **Undo** (moves back to For review and deletes/unlinks the created record). Batch: Undo.
**Excluded tab**: Action **Undo** (back to For review) and **Delete** (removed permanently; not re-downloaded).
Excluded items never post to the books.

### 5.2 Bank rules (Accounting → Rules)

**Rules list**: columns **Priority** (drag to reorder; first matching rule wins), **Rule name**, **Applied to**
(accounts), **Conditions** (summary), **Settings** (resulting category/payee), **Status**/**Auto-add** flag,
**Action** (**Edit** ▾ Copy, Disable/Enable, Delete). Buttons: **New rule** ▾ (Import rules, Export rules). Up to
2,000 rules.

**Rule editor** (side panel):

| Section     | Options                                                                                                                                                                                                                                                                                                                                          |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Name        | **What do you want to call this rule?**                                                                                                                                                                                                                                                                                                          |
| Apply to    | **Money in** / **Money out**; **in** (one bank account or all accounts)                                                                                                                                                                                                                                                                          |
| Conditions  | **and include the following:** **All** / **Any**; repeatable rows: field **Description** / **Bank text** / **Amount**; operator for text: **Contains**, **Doesn't contain**, **Is exactly**; for amount: **Equals**, **Is greater than**, **Is less than**; value. **+ Add a condition**. **Test rule** shows how many existing feed items match |
| Then        | **Assign** (transaction type: Expense, Transfer, Check for money out; Deposit, Transfer for money in) or **Exclude**                                                                                                                                                                                                                             |
| Assignments | **Payee**, **Category** (or **Split** by percentage or amount into multiple categories), **Location**, **Class**, **Tags**, **Memo**                                                                                                                                                                                                             |
| Automation  | **Automatically confirm transactions this rule applies to** (auto-add: skips review, lands in Categorized)                                                                                                                                                                                                                                       |

Feed rows touched by a rule show a "Rule" badge; auto-added rows show in Categorized with the rule name.

### 5.3 Reconcile workflow (Accounting → Reconcile)

1. **Start page**: choose **Account** (bank/credit card). Shows the last reconciliation's ending date and balance.
   Fields: **Beginning balance** (read-only, = last reconciled ending balance), **Ending balance**, **Ending date**
   (from the statement). Optional section **Enter the service charge or interest earned, if necessary**: Date,
   Service charge + expense account, Interest earned + income account, Class/Location (unverified). Button
   **Start reconciling**. A "Resume reconciling" banner appears if a session was saved for later. A warning appears
   if the beginning balance does not match (see discrepancy report).
2. **Reconcile screen**:
   - Header summary: **Statement ending balance** − **Cleared balance** (= Beginning balance − Payments + Deposits)
     = **Difference**, displayed as a formula strip, with **Edit info** to change ending balance/date.
   - Tabs/filters: **Payments**, **Deposits**, **All**; **Filter** (date, payee, type, cleared status);
     **Hide transactions after the statement's end date** toggle (unverified exact label); search.
   - Columns: **Date** · **Cleared date** (feed-matched date, unverified) · **Type** · **Ref no.** · **Account** ·
     **Payee** · **Memo** · **Payment (USD)** · **Deposit (USD)** · ✓ (checkbox/circle). Header checkbox ticks all
     visible. Already-matched-from-feed items are often pre-ticked (✓ = cleared; **R** = reconciled).
   - Clicking a row opens the transaction for edit without leaving reconcile.
3. **Finish**: buttons **Finish now** (enabled; if Difference ≠ 0 it offers **Add adjustment and finish**, posting
   the difference to a "Reconciliation Discrepancies" expense account), **Save for later**, **Close without saving**.
   Finishing marks ticked items **R** and produces the reconciliation report.
4. **History by account**: list with columns **Statement ending date**, **Reconciled on**, **Ending balance**,
   **Changes** (count of later edits to reconciled items), **Auto adjustment**, **Action** (**View report** ▾ Undo).
   Filter by account and period.
5. **Reconciliation report**: Summary (Statement beginning balance, Checks and payments cleared (n), Deposits and
   other credits cleared (n), Statement ending balance, Register balance as of statement date) · Details: Checks and
   payments cleared, Deposits and other credits cleared, **Additional information**: Uncleared checks and payments as
   of the statement date, Uncleared deposits as of the statement date, Uncleared after statement date. Printable/exportable.
6. **Reconciliation discrepancy report**: transactions previously reconciled that were later changed, added or
   deleted, with who/when and old vs new amount.
7. **Undo reconcile**: from History → Undo on the latest reconciliation; historically accountant users only; per
   2026 improvements a **Primary Admin** can now undo. Editing or deleting a reconciled transaction triggers a warning.

Evenbooks: reconcile exists in the engine (statement ending balance/date, difference must be zero); gaps are the
service-charge/interest step, save-for-later, discrepancy report, adjustment-and-finish and undo with audit entry.

Sources: [Exclude a downloaded bank transaction (US)](https://quickbooks.intuit.com/learn-support/en-us/help-article/bank-transactions/exclude-bank-transaction-downloaded-quickbooks/L8icSVVJ6_US_en_US) ·
[Set up bank rules (US community help)](https://quickbooks.intuit.com/learn-support/en-us/banking/how-to-set-and-use-banking-rules-for-downloaded-transactions/00/239551) ·
[Reconcile an account (US)](https://quickbooks.intuit.com/learn-support/en-us/help-article/statement-reconciliation/reconcile-account-quickbooks-online/L3XzsllsK_US_en_US) ·
[Learn the reconcile workflow (US)](https://quickbooks.intuit.com/learn-support/en-us/help-article/reconciliation-reports/learn-reconcile-workflow-quickbooks/L8ZibUuVE_US_en_US) ·
[New AI-powered banking page (AU): Pending/Posted, Post ▾ Split, Rule and Pair badges](https://quickbooks.intuit.com/learn-support/en-au/help-article/matching-rules/learn-updates-new-ai-powered-banking-page/L0hR7A9Zf_AU_en_AU) ·
[QuickBooks improvements 2026 (matching confidence, undo reconcile by Primary Admin)](https://quickbooks.intuit.com/r/product-update/quickbooks-improvements-2026/) ·
[Explore the new QuickBooks (CA): For review→Pending, Categorized→Posted](https://quickbooks.intuit.com/ca/resources/product-update/explore-the-new-quickbooks/)

---

## 6. Reports centre

### 6.1 Layout

- **Reports** page tabs: **Standard reports** · **Custom reports** · **Management reports**; the new UI adds a
  "Reports and Analytics" hub with **Financial planning** (cash-flow overview/planner, budgets) and KPIs/dashboards _(Adv)_.
- Search box "Find report by name" at top. Standard tab shows collapsible **category sections**; each report row has a
  star (**Favorite**) and an overflow (Customize). **Favorites** section at top.
- Advanced adds **Custom report builder** (pivot-style builder) and **Spreadsheet Sync**.

### 6.2 Standard report list (category grouping as QBO shows it)

| Category                   | Reports                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Favorites**              | User-starred (default: Balance Sheet, Profit and Loss, Accounts receivable aging summary, unverified)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| **Business overview**      | Audit Log · Balance Sheet · Balance Sheet Comparison · Balance Sheet Detail · Balance Sheet Summary · Budget Overview · Budget vs. Actuals · Business Snapshot · Custom Summary Report · Profit and Loss · Profit and Loss as % of total income · Profit and Loss Comparison · Profit and Loss Detail · Profit and Loss year-to-date comparison · Profit and Loss by Class · Profit and Loss by Customer · Profit and Loss by Location · Profit and Loss by Month · Quarterly Profit and Loss Summary · Statement of Cash Flows · Realized Gains & Losses · Unrealized Gains & Losses                                                                                           |
| **Who owes you**           | Accounts receivable aging detail · Accounts receivable aging summary · Collections Report · Customer Balance Detail · Customer Balance Summary · Invoice List · Invoices and Received Payments · Open Invoices · Statement List · Terms List · Unbilled charges · Unbilled time                                                                                                                                                                                                                                                                                                                                                                                                 |
| **Sales and customers**    | Customer Contact List · Deposit Detail · Estimates by Customer · Estimates & Progress Invoicing Summary by Customer (unverified) · Income by Customer Summary · Inventory Valuation Detail · Inventory Valuation Summary · Payment Method List · Physical Inventory Worksheet · Product/Service List · Sales by Class Detail · Sales by Class Summary · Sales by Customer Detail · Sales by Customer Summary · Sales by Customer Type Detail · Sales by Location Detail · Sales by Location Summary · Sales by Product/Service Detail · Sales by Product/Service Summary · Time Activities by Customer Detail · Transaction List by Customer · Unbilled Charges · Unbilled Time |
| **What you owe**           | 1099 Contractor Balance Detail · 1099 Contractor Balance Summary · Accounts payable aging detail · Accounts payable aging summary · Bill Payment List · Bills and Applied Payments · Unpaid Bills · Vendor Balance Detail · Vendor Balance Summary                                                                                                                                                                                                                                                                                                                                                                                                                              |
| **Expenses and vendors**   | 1099 Transaction Detail Report · Check Detail · Expenses by Vendor Summary · Open Purchase Order Detail · Open Purchase Order List (unverified) · Purchases by Class Detail · Purchases by Location Detail · Purchases by Product/Service Detail · Purchases by Vendor Detail · Transaction List by Vendor · Vendor Contact List                                                                                                                                                                                                                                                                                                                                                |
| **Sales tax**              | Sales Tax Liability Report · Taxable Sales Detail · Taxable Sales Summary                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| **Employees**              | Employee Contact List · Recent/Edited Time Activities · Time Activities by Employee Detail                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| **For my accountant**      | Account List · Balance Sheet · Balance Sheet Comparison · Class List · General Ledger · Journal · Location List · Profit and Loss · Profit and Loss Comparison · Recent Transactions · Recent Automatic Transactions · Reconciliation Reports · Recurring Template List · Statement of Cash Flows · Transaction Detail by Account · Transaction List by Date · Transaction List with Splits · Trial Balance                                                                                                                                                                                                                                                                     |
| **Payroll** _(skip)_       | Payroll summary, tax liability, etc.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| **Management reports** tab | Packs: Company Overview · Sales Performance · Expenses Performance (cover page, table of contents, preliminary pages, chosen reports, end notes; editable, exportable as one PDF)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

Exact casing varies between QBO screens (e.g. "Accounts receivable aging summary" vs "A/R Aging Summary"); Evenbooks
should use the long-form names above in the reports centre and accept the short forms in search.

### 6.3 Report viewer and customise panel

**Report header area (on-page controls)**: **Report period** (preset dropdown: All dates, Custom, Today, This week,
This week-to-date, This month, This month-to-date, This quarter, This quarter-to-date, This year, This year-to-date,
This year-to-last-month, Yesterday, Recent, Last week, Last month, Last quarter, Last year, Last 7/30/90/365 days,
Since 30/60/90/365 days ago, Next week/month/quarter/year, and their to-date variants) with From/To dates ·
**Display columns by** (Total only, Days, Weeks, Months, Quarters, Years, Customers, Vendors, Employees,
Products/Services, Classes, Locations, Accounts?) · **Show non-zero or active only** (Active rows/Active columns,
All rows/All columns, Non-zero rows/Non-zero columns) · **Compare another period** (Previous period, Previous
year, Year-to-date, % of row/column; unverified exact placement) · **Accounting method** (Cash / Accrual) ·
**Run report**.

**Toolbar**: Collapse/Expand rows · **Sort** (by total, name; ascending/descending) · **Add notes** · **Email** ·
**Print** · **Export** ▾ (Export to spreadsheet/XLSX, Export to PDF) · **Customize** · **Save customization**.

**Customize panel** (right-side drawer), sections:

| Section                               | Options                                                                                                                                                                                                                                                                                                                                   |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **General**                           | Report period · Accounting method (Cash/Accrual) · **Number format**: Divide by 1000, Without cents, Except zero amounts · **Negative numbers**: −100 / (100) / 100− and _Show in red_                                                                                                                                                    |
| **Rows/Columns**                      | Columns (as "Display columns by"), Show non-zero or active only, **Compare/sub-columns**: Previous period ($ change, % change), Previous year ($/%), Year-to-date, **% of Row**, **% of Column**, **% of Income**, **% of Expense**                                                                                                       |
| **Filter**                            | Multi-select filters by Customer, Vendor, Employee, Product/Service, Account (Distribution account), Class, Location, Transaction type, Payment method, Memo contains, Amount, Cleared status, etc. (filter set varies by report)                                                                                                         |
| **Header/Footer**                     | Show company name, report title, report period; date prepared, time prepared, report basis; alignment of header/footer                                                                                                                                                                                                                    |
| _(detail reports)_ **Change columns** | Pick and drag-order columns (Date, Transaction type, Num, Name, Memo/Description, Account, Split, Amount, Balance, Class, Location, Due date, Open balance, Create date, Created by, Last modified…), **Group by** (Account, Customer, Vendor, Transaction type, Day/Week/Month/Quarter/Year, Payment method…), **Sort by**, **Total by** |

**Drill-down**: every amount is a link. Summary amount → **QuickReport**/transaction report listing the transactions
behind it (same period/basis/filters) → click a row → opens the transaction form; Back returns to the report with
state preserved. Account names drill to the account's transaction report.

**Saving and sharing**: **Save customization** dialog: **Custom report name**, **Add this report to a group**
(create group), **Share with**: None / All (users). Saved reports appear in **Custom reports** with columns Name,
Created by, Date range, Email (schedule status), Action (Edit ▾ Export as PDF/spreadsheet, Delete).

**Scheduling (Set email schedule)**: on a custom report or report group: **Repeat** (Daily, Weekly, Semi-monthly,
Monthly), every n, on day, **Next date**, **End** (None, by date, after n occurrences), **Email**: To, Cc, Subject,
Note, **Report format** (attach as spreadsheet, show in email body / attach PDF). Report groups can be emailed together.

Evenbooks: the engine has 20+ reports with filters and basis; gaps are the full name catalogue, Custom reports list,
groups, scheduling, management report packs and the "Display columns by" matrix for every summary report.

Sources: [Reports included in your QuickBooks Online subscription (US)](https://quickbooks.intuit.com/learn-support/en-us/purchase-orders/reports-included-in-your-quickbooks-online-subscription/00/186128) ·
[Run reports in QuickBooks Online (US)](https://quickbooks.intuit.com/learn-support/en-us/help-article/report-management/run-reports-quickbooks-online/L7aILHhbl_US_en_US) ·
[Run reports by class (US)](https://quickbooks.intuit.com/learn-support/en-us/help-article/class-list/run-reports-class/L73XjI7rG_US_en_US) ·
[Intuit education program lesson 2 (Standard/Custom/Management tabs, report search)](https://digitalasset.intuit.com/render/content/dam/intuit/ic/en_ca/content/Intuit-education-program-ca-qbo-lesson-2-2025.pdf) ·
[QuickBooks improvements 2026 (modern reports, frozen columns, date picker)](https://quickbooks.intuit.com/r/product-update/quickbooks-improvements-2026/).
Customise-panel option labels are (unverified) at label level.

---

## 7. Settings (gear → Account and settings)

Left vertical tabs: **Company** · **Billing & subscription** _(skip)_ · **Usage** · **Sales** · **Expenses** ·
**Payments** · **Time** · **Advanced**. Each tab is a list of **sections**; each section shows its current values in
read mode and turns into an inline editor with Save/Cancel when clicked (pencil icon). Only one section edits at a time.
Bottom: **Done**.

| Tab          | Sections and key settings                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Company**  | **Company name** (name, legal name, EIN/SSN) · **Company type** (tax form, industry) · **Company contact info** (company email, customer-facing email, phone, website) · **Address** (company address, customer-facing address, legal address) · Communications with Intuit / marketing preferences _(skip)_ · Logo (unverified: logo is set in Custom form styles)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| **Usage**    | Plan limits: billable users, chart of accounts count, classes and locations count (Plus limits: 25 users, 250 accounts, 40 classes+locations combined, unverified numbers). _Evenbooks: show counts, no limits._                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| **Sales**    | **Customize look and feel** (→ Custom form styles) · **Sales form content**: Preferred invoice terms, Preferred delivery method, Shipping, Custom fields, Custom transaction numbers, Service date, Discount, Deposit, Tips (gratuity), Tags · **Progress invoicing** on/off · **Products and services**: Show Product/Service column on sales forms, Show SKU column, Turn on price rules, Track quantity and price/rate, Track inventory quantity on hand · **Late fees** (default charge, grace days) · **Messages** (default email messages per form; default message shown on form) · **Reminders** (automatic invoice reminders schedule) · **Online delivery** (email options: attach PDF, full details) · **Statements** (List each transaction / balance forward; **Show aging table** at bottom)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| **Expenses** | **Bills and expenses**: Show Items table on expense and purchase forms, Show Tags field, Track expenses and items by customer, Make expenses and items billable (markup with default rate, track billable as income in one account or separate), Default bill payment terms · **Purchase orders**: Use purchase orders, Custom transaction numbers, Custom fields · **Messages**: default email message to vendors on POs                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| **Payments** | Merchant/payments account connection, deposit account, invoice payment options _(Evenbooks: online-payment provider connection, default deposit account, which methods show on invoices)_                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| **Time**     | **General**: First day of work week, show service field, allow time to be billable, show billing rate to users entering time · **Timesheet**: show enter start/end times · Approvals _(Adv/Premium, skip)_                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| **Advanced** | **Accounting**: First month of fiscal year, First month of income tax year, **Accounting method** (Cash/Accrual, default for reports), **Close the books** (closing date + **Allow changes after viewing a warning** / **Allow changes after viewing a warning and entering password** + closing-date password) · **Company type**: Tax form · **Chart of accounts**: **Enable account numbers**, **Show account numbers** (on forms/reports), Tips account, Billable expense income account · **Categories**: **Track classes** (Warn me when a transaction isn't assigned a class; Assign classes: **One to each row in transaction** / **One to entire transaction**), **Track locations** (Location label: Business, Department, Division, Location, Property, Store, Territory) · **Automation**: Pre-fill forms with previously entered content, Automatically apply credits, Automatically invoice unbilled activity, Automatically apply bill payments · **Projects**: Organize all job-related activity in one place · **Time tracking**: Add Service field to timesheets, Make Single-Time Activity Billable to Customer · **Currency**: **Home currency**, **Multicurrency** (one-way switch) · **Other preferences**: Date format, Number format, Customer label (Customers/Clients/Donors/Guests/Members/Patrons/Tenants), **Warn if duplicate check number is used**, **Warn if duplicate bill number is used**, **Warn if duplicate journal number is used**, **Sign me out if inactive for** (1–3 hours) |

Sources: [Get started: adjust settings and sign in (CA)](https://quickbooks.intuit.com/learn-support/en-ca/help-article/product-setup/get-started-adjust-settings-sign-quickbooks-online/L3uA1fibV_CA_en_CA) ·
[Intuit education program lesson 2 (gear → Your company → settings)](https://digitalasset.intuit.com/render/content/dam/intuit/ic/en_ca/content/Intuit-education-program-ca-qbo-lesson-2-2025.pdf).
Section and setting names in this table come from long-standing product knowledge and are (unverified) at label level.

---

## 8. Chart of accounts model: account types and detail types

QBO classifies every account by **Account type** (drives which statement and section it appears in, and posting
behaviour) and **Detail type** (a sub-classification that, per Intuit, does not change accounting behaviour but is
used for tax-line mapping and default lists). Account types are grouped on screen as below. Detail-type names are
taken from the public QBO accounting API's account sub-type values for US companies, shown with UI-style spacing;
**the complete list is (unverified) against the current UI**, and Intuit states it does not publish a complete list.
Non-US regions add more detail types (e.g. VAT, GST).

| Account type (UI)             | Group     | Detail types                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ----------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Bank**                      | Asset     | Cash on hand · Checking · Money market · Rents held in trust · Savings · Trust account                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| **Accounts receivable (A/R)** | Asset     | Accounts receivable (A/R)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| **Other Current Assets**      | Asset     | Allowance for bad debts · Development costs · Employee cash advances · Inventory · Investment – Mortgage/real estate loans · Investment – Tax-exempt securities · Investment – U.S. government obligations · Investments – Other · Loans to officers · Loans to others · Loans to stockholders · Other current assets · Prepaid expenses · Retainage · Undeposited funds                                                                                                                                                                                                                                                        |
| **Fixed Assets**              | Asset     | Accumulated amortization · Accumulated depletion · Accumulated depreciation · Buildings · Depletable assets · Furniture & fixtures · Intangible assets · Land · Leasehold improvements · Machinery & equipment · Other fixed assets · Vehicles                                                                                                                                                                                                                                                                                                                                                                                  |
| **Other Assets**              | Asset     | Accumulated amortization of other assets · Goodwill · Lease buyout · Licenses · Organizational costs · Other long-term assets · Security deposits                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| **Accounts payable (A/P)**    | Liability | Accounts payable (A/P)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| **Credit Card**               | Liability | Credit card                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| **Other Current Liabilities** | Liability | Federal income tax payable · Insurance payable · Line of credit · Loan payable · Other current liabilities · Payroll clearing · Payroll tax payable · Prepaid expenses payable · Rents in trust – liability · Sales tax payable · State/local income tax payable · Trust accounts – liabilities · Undistributed tips (unverified)                                                                                                                                                                                                                                                                                               |
| **Long Term Liabilities**     | Liability | Notes payable · Other long term liabilities · Shareholder notes payable                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| **Equity**                    | Equity    | Accumulated adjustment · Common stock · Estimated taxes · Health insurance premium (unverified) · Opening balance equity · Owner's equity · Paid-in capital or surplus · Partner contributions · Partner distributions · Partner's equity · Personal expense · Personal income · Preferred stock · Retained earnings · Treasury stock                                                                                                                                                                                                                                                                                           |
| **Income**                    | Income    | Discounts/refunds given · Non-profit income · Other primary income · Sales of product income · Service/fee income · Unapplied cash payment income                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| **Other Income**              | Income    | Dividend income · Interest earned · Other investment income · Other miscellaneous income · Tax-exempt interest                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| **Cost of Goods Sold**        | Expense   | Cost of labor – COS · Equipment rental – COS · Other costs of services – COS · Shipping, freight & delivery – COS · Supplies & materials – COGS                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| **Expenses**                  | Expense   | Advertising/promotional · Auto · Bad debts · Bank charges · Charitable contributions · Commissions & fees · Cost of labor · Dues & subscriptions · Entertainment · Entertainment meals · Equipment rental · Finance costs · Insurance · Interest paid · Legal & professional fees · Office/general administrative expenses · Other business expenses · Other miscellaneous service cost · Payroll expenses · Promotional meals · Rent or lease of buildings · Repair & maintenance · Shipping, freight & delivery · Supplies & materials · Taxes paid · Travel · Travel meals · Unapplied cash bill payment expense · Utilities |
| **Other Expense**             | Expense   | Amortization · Depreciation · Exchange gain or loss · Gas and fuel · Home office · Homeowner rental insurance · Mortgage interest · Other home office expenses · Other miscellaneous expense · Other vehicle expenses · Parking and tolls · Penalties & settlements · Rent and lease · Repairs and maintenance · Utilities · Vehicle · Vehicle insurance · Vehicle lease · Vehicle loan · Vehicle loan interest · Vehicle registration · Vehicle repairs · Wash and road services                                                                                                                                               |

Notes for Evenbooks:

- System accounts QBO creates automatically and locks the type of: Accounts Receivable (A/R), Accounts Payable
  (A/P), Undeposited Funds, Opening Balance Equity, Retained Earnings, Sales Tax Payable (per agency), Inventory
  Asset, Cost of Goods Sold, Reconciliation Discrepancies, Uncategorized Income/Expense/Asset, Exchange Gain or Loss
  (multicurrency).
- The engine's account types today: cash, bank, accounts-receivable, inventory, other-current-asset, fixed-asset,
  non-current-asset, accounts-payable, credit-card, tax-payable, other-current-liability, long-term-liability,
  non-current-liability, equity, income, other-income, cost-of-goods-sold, expense, other-expense
  (`packages/server/src/constants/accounts.ts`). Mapping: Bank ← cash + bank; Other Current Assets ← inventory +
  other-current-asset; Other Assets ← non-current-asset; Other Current Liabilities ← tax-payable +
  other-current-liability; Long Term Liabilities ← long-term-liability + non-current-liability. **Detail types are a
  server gap** (Phase 4): add a `detail_type` column with the table above as seed data and a type → detail-type validation.
- The account form shows the detail type's description in a side panel; we write our own descriptions.

Sources: [Learn about account types and detail types (US)](https://quickbooks.intuit.com/learn-support/en-us/help-article/chart-accounts/learn-account-detail-types-chart-accounts/L2gCy0rfy_US_en_US) ·
[Organize your accounts with detail types (US)](https://quickbooks.intuit.com/learn-support/en-us/accounting-topics/organize-your-accounts-with-detail-types/00/186108) ·
[Community: no complete published list](https://quickbooks.intuit.com/learn-support/en-us/reports-and-accounting/where-can-i-see-a-complete-list-of-the-account-type-and-detail/00/779890) ·
[QBO accounting API: Account entity (AccountType / AccountSubType)](https://developer.intuit.com/app/developer/qbo/docs/api/accounting/all-entities/account)

---

## 9. Keyboard shortcuts and power-user affordances

### 9.1 Global shortcuts (Ctrl+Alt+key; Ctrl+Option+key on Command-key keyboards)

`Ctrl+Alt+?` opens the shortcut sheet (a modal listing all shortcuts; printable guide).

| Keys       | Action                                                                                  |
| ---------- | --------------------------------------------------------------------------------------- |
| Ctrl+Alt+I | New invoice                                                                             |
| Ctrl+Alt+W | New check (write check)                                                                 |
| Ctrl+Alt+E | New estimate                                                                            |
| Ctrl+Alt+X | New expense                                                                             |
| Ctrl+Alt+R | Receive payment                                                                         |
| Ctrl+Alt+C | Customers list                                                                          |
| Ctrl+Alt+V | Vendors list                                                                            |
| Ctrl+Alt+A | Chart of accounts                                                                       |
| Ctrl+Alt+L | Lists (All lists)                                                                       |
| Ctrl+Alt+H | Help                                                                                    |
| Ctrl+Alt+F | Search transactions                                                                     |
| Ctrl+Alt+D | Save and close (inside a form) (unverified: also listed for "Dashboard" in some guides) |
| Ctrl+Alt+S | Save and new (inside a form)                                                            |
| Ctrl+Alt+X | Cancel / close form (inside a form; conflicts with "new expense" outside a form)        |
| Ctrl+Alt+U | Run payroll _(skip)_                                                                    |
| Ctrl+Alt+? | Show this shortcut list                                                                 |

Per-letter mappings I/W/E/X/R/C/V/A/L/H/F/D/S are from community answers and secondary guides and the shortcut modal; **verify in-app (unverified)**.
The 2026 update says shortcuts now also cover banking, lists and reports (details unpublished).

### 9.2 In-form keys (documented by Intuit)

| Context           | Keys                                 | Action                                                                                                                           |
| ----------------- | ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| Any form          | Alt+S (Alt+Shift+S in some browsers) | Save                                                                                                                             |
| Any saved form    | Alt+E                                | Edit                                                                                                                             |
| Messages          | Alt + underlined letter              | Press that button                                                                                                                |
| Date fields       | **+ / −**                            | Next / previous day                                                                                                              |
|                   | **T**                                | Today                                                                                                                            |
|                   | **W / K**                            | First / last day of the week                                                                                                     |
|                   | **M / H**                            | First / last day of the month                                                                                                    |
|                   | **Y / R**                            | First / last day of the year                                                                                                     |
|                   | Alt+↓                                | Open calendar                                                                                                                    |
| Ref # / Check no. | **+ / −**                            | Increment / decrement number                                                                                                     |
|                   | **T**                                | Mark "To Print" (checks, bill payments)                                                                                          |
| Amount / Rate     | `+ - * / ( )` then Tab               | QuickMath: evaluate expression                                                                                                   |
| Dropdowns         | Alt+↓, ↑/↓, type-ahead, Tab          | Open, move, jump by first letters, select; Ctrl+↑/↓ cycles without opening                                                       |
| Grids             | Tab / Shift+Tab                      | Next / previous cell; Tab in last row adds a row                                                                                 |
| Checkboxes        | Space                                | Toggle                                                                                                                           |
| Registers         | ↑/↓                                  | Previous/next transaction; in the new (yellow) row Alt+↓ opens transaction-type list, type first letter (twice for second match) |
| Journal entry     | ↑/↓                                  | Move between lines                                                                                                               |
| Print alignment   | + / − on numeric keypad              | Nudge vertical/horizontal offset                                                                                                 |

### 9.3 Other power-user affordances to match

- **Recent transactions** clock icon on every form (last 10 of that type).
- **Make recurring** from any form → Recurring transactions list (Scheduled / Reminder / Unscheduled, interval,
  start/end, days in advance).
- **Copy/Duplicate** transaction from More menu.
- **Transaction journal** view from More menu (shows the posted lines).
- **Audit history** per transaction and global **Audit log** (filter by user, date, event type).
- **Bookmarks** and pinned hubs.
- **Bulk import** (gear → Import data: customers, vendors, accounts, products, bank data, invoices, journals) with field mapping.
- **Batch actions** on list pages; **batch enter transactions** _(Adv)_: grid entry of many invoices/bills/expenses/checks at once.
- Inline **"+ Add new"** in every dropdown (quick-create customer/vendor/item/account without leaving the form).
- Open a second window/tab (`Ctrl+N` browser) for side-by-side work; deep links to every form and report.

Sources: [Keyboard shortcuts for QuickBooks Online (US)](https://quickbooks.intuit.com/learn-support/en-us/help-article/product-setup/keyboard-shortcuts-quickbooks-online/L49aUqVh2_US_en_US) ·
[QuickMath and shortcuts (US)](https://quickbooks.intuit.com/learn-support/en-us/help-article/small-business-processes/use-shortcuts-quickmath-keyboard-shortcuts/L7PH4ia1K_US_en_US) ·
[QuickBooks improvements 2026 (Ctrl+Alt+? guide; expanded shortcuts)](https://quickbooks.intuit.com/r/product-update/quickbooks-improvements-2026/) ·
[Community: list of Ctrl+Alt letters](https://quickbooks.intuit.com/learn-support/en-us/account-management/re-are-there-any-keystroke-shortcuts-in-qbo-for-actions-show/01/1145840)

---

## 10. Terminology glossary

"Engine term" is the label in `packages/webapp/src/lang/en/index.json` (key in brackets) or "—" if absent.
Evenbooks uses the **QBO term** in the new web app.

| QBO term                                          | Meaning                                                                         | Engine term today                                                                                  |
| ------------------------------------------------- | ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Dashboard / Home                                  | Landing page with widgets                                                       | Homepage (`homepage`)                                                                              |
| + New / Create                                    | Global create menu                                                              | Quick new (`quick_new`)                                                                            |
| Customer                                          | Party you sell to                                                               | Customer (`customer`)                                                                              |
| Sub-customer / Project                            | Customer nested under a parent (job); project = sub-customer with profitability | — (projects module exists server-side; `manual_journals.project`)                                  |
| Vendor                                            | Party you buy from                                                              | Vendor (`vendor_name`, `permissions.vendors`)                                                      |
| Products and services                             | Item list                                                                       | Items (`items`, `resource_item_plural`)                                                            |
| Product category                                  | Grouping of items                                                               | Item Category (`resource_item_category_singular`)                                                  |
| Inventory / Non-inventory / Service / Bundle      | Item types                                                                      | Inventory / Non-Inventory / Service (`inventory`, `non_inventory`, `service`); no bundle           |
| Sales price/rate · Cost                           | Item prices                                                                     | Sell Price · Cost Price (`sell_price`, `cost_price`)                                               |
| Chart of accounts                                 | Account list                                                                    | Chart of Accounts / Accounts Chart (`chart_of_accounts`, `accounts_chart`)                         |
| Account type · Detail type                        | Account classification                                                          | Account Type (`account_type`); detail type —                                                       |
| Sub-account · Parent account                      | Account hierarchy                                                               | Sub account? · Parent Account (`sub_account`, `parent_account`)                                    |
| Invoice                                           | Bill to customer, posts A/R                                                     | Invoice (`invoice`)                                                                                |
| Estimate                                          | Quote, non-posting                                                              | Estimate (`estimate_`)                                                                             |
| Sales receipt                                     | Sale paid on the spot                                                           | Receipt / Sales receipts (`receipt_`, `sales_receipts`, `permissions.sale_receipt` "Sale Receipt") |
| Receive payment                                   | Payment against invoices                                                        | Payment Received (`payment_received`, `payments_received`)                                         |
| Credit memo                                       | Customer credit, posts negative A/R                                             | Credit Note (`resource_credit_note_singular`)                                                      |
| Refund receipt                                    | Money returned to a customer                                                    | Refund credit note (`refund_credit_note.dialog.label`)                                             |
| Delayed charge / Delayed credit                   | Non-posting future invoice lines                                                | — (gap)                                                                                            |
| Statement                                         | Customer account summary                                                        | — (gap; `cash_flow.drawer.label.statement` is unrelated)                                           |
| Deposit (on invoice)                              | Amount received up front                                                        | — (gap)                                                                                            |
| Message on invoice / Note to customer             | Customer-visible note                                                           | Customer Note (`customer_note`)                                                                    |
| Terms (Net 30)                                    | Payment terms → due date                                                        | — ("Terms & Conditions" `terms_conditions` is free text, not payment terms)                        |
| Due date                                          | Payment due date                                                                | Due Date (`due_date`)                                                                              |
| Ref no. / Reference no.                           | External reference                                                              | Reference No / Reference # (`reference_no`, `invoice_reference_no`)                                |
| Invoice no. / Estimate no.                        | Document number                                                                 | Invoice No / Estimate No. (`invoice_no__`, `estimate_no`)                                          |
| Expense                                           | Money-out, paid immediately                                                     | Expense (`expense`)                                                                                |
| Check                                             | Expense paid by check                                                           | — (expense with reference)                                                                         |
| Payment account                                   | Account the money left                                                          | Payment Account (`payment_account`)                                                                |
| Category (on expense line)                        | Expense account                                                                 | Expense Account (`expense_account`)                                                                |
| Bill                                              | Vendor invoice, posts A/P                                                       | Bill (`resource_bill_singular`)                                                                    |
| Pay bills / Bill payment                          | Payment of bills                                                                | Payment Made (`payment_made`, `payments_made`)                                                     |
| Vendor credit                                     | Credit from a vendor                                                            | Vendor Credit (`resource_vendor_credit_singular`)                                                  |
| Purchase order                                    | Non-posting order to vendor                                                     | — (gap)                                                                                            |
| Billable expense · Markup                         | Expense to re-bill                                                              | — (gap)                                                                                            |
| Bank deposit                                      | Groups undeposited payments into a deposit                                      | Deposit / Add Money In (`banking.label.deposit`, `banking.label.add_money_in`)                     |
| Undeposited Funds                                 | Clearing account for received payments                                          | — (gap)                                                                                            |
| Transfer                                          | Move money between accounts                                                     | Transfer from/to account (`banking.transfer_form_account`)                                         |
| Journal entry                                     | Manual debit/credit entry                                                       | Manual Journal / Make Journal Entry (`manual_journal`, `make_journal_entry`)                       |
| Recurring transaction                             | Template on a schedule                                                          | Recurring Invoice / Recurring Journal (`recurring_invoice`, `edit_recurring_journal`)              |
| Banking / Bank transactions                       | Feed screen                                                                     | Banking / Account Transactions (`banking`, `banking.label_account_transactions`)                   |
| For review                                        | Downloaded, not yet posted                                                      | Uncategorized transactions (`banking.reconciliation.uncategorized_transactions`)                   |
| Categorized                                       | Posted from the feed                                                            | Categorized (`banking.reconciliation.transaction_status.categorized`)                              |
| Excluded                                          | Ignored feed lines                                                              | Excluded (CashFlow container string)                                                               |
| Match                                             | Link feed line to existing record                                               | Matched (`banking.reconciliation.transaction_status.matched`)                                      |
| Spent / Received                                  | Money out / in columns                                                          | Money Out / Money In (`cash_flow_money_out`, `cash_flow_money_in`)                                 |
| Bank rule                                         | Auto-categorise rule                                                            | — in lang file (server module "bank rules" exists)                                                 |
| Reconcile                                         | Statement reconciliation                                                        | Reconcile (`banking.reconciliation.page_title`)                                                    |
| Statement ending balance / date                   | Reconcile inputs                                                                | Statement ending balance / date (`banking.reconciliation.ending_balance`, `.ending_date`)          |
| Class                                             | Reporting dimension 1                                                           | Tracking categories (`tracking_categories.label`) (generic, not class)                             |
| Location                                          | Reporting dimension 2                                                           | Branch (`branch`) (closest analogue; warehouses separate)                                          |
| Tags                                              | Free-form labels                                                                | —                                                                                                  |
| Closing date                                      | Period lock                                                                     | Transactions Locking (`sidebar.transactions_locking`)                                              |
| Audit log                                         | Change history                                                                  | — in lang (EE audit-log module server-side)                                                        |
| Inventory qty adjustment                          | Stock correction                                                                | Inventory Adjustment (`inventory_adjustments`)                                                     |
| Profit and Loss                                   | Income statement                                                                | Profit/Loss Sheet (`profit_loss_sheet`)                                                            |
| Balance Sheet                                     |                                                                                 | Balance Sheet (`balance_sheet`)                                                                    |
| Statement of Cash Flows                           |                                                                                 | Cash Flow Statement (`cash_flow_statement`)                                                        |
| Trial Balance                                     |                                                                                 | Trial Balance Sheet (`trial_balance_sheet`)                                                        |
| General Ledger                                    |                                                                                 | General Ledger (`general_ledger`)                                                                  |
| Journal (report)                                  |                                                                                 | Journal Sheet (`journal_sheet`)                                                                    |
| Accounts receivable aging summary                 |                                                                                 | A/R Aging Summary / Receivable Aging Summary (`AR_Aging_Summary`)                                  |
| Accounts payable aging summary                    |                                                                                 | A/P Aging Summary / Payable Aging Summary (`AP_Aging_Summary`)                                     |
| Customer Balance Summary / Vendor Balance Summary |                                                                                 | same (`sidebar.customers_balance_summary`, `sidebar.vendors_balance_summary`)                      |
| Sales by Product/Service Summary                  |                                                                                 | Sales by Items (`sales_by_items`)                                                                  |
| Purchases by Product/Service Detail               |                                                                                 | Purchases by Items (`purchases_by_items`)                                                          |
| Inventory Valuation Summary                       |                                                                                 | Inventory valuation (`inventory_valuation`)                                                        |
| Budget vs. Actuals                                |                                                                                 | Budget vs Actual (`budget_vs_actual_report`)                                                       |
| Account and settings                              | Company settings                                                                | Preferences (`preferences`)                                                                        |
| Company                                           | The set of books                                                                | Organization (`organization_name`)                                                                 |
| Payment method                                    | Cash/check/card list                                                            | Payment methods (`payment_methods`)                                                                |
| Exchange rate · Home currency                     | Multicurrency                                                                   | Exchange Rate · base currency (`exchange_rate`)                                                    |
| Opening balance                                   | Starting balance on account/contact                                             | Opening balance (`customer.drawer.label.opening_balance`)                                          |
| Write off / Bad debt                              | Writing off an invoice                                                          | Bad debt / write-off (`bad_debt.dialog.bad_debt`)                                                  |
| Void                                              | Zero a transaction but keep it                                                  | — (the engine deletes; Evenbooks must add void)                                                    |
| Draft (estimate/invoice not sent)                 |                                                                                 | Draft / Delivered (`draft`, `delivered`); QBO has no "publish" step for invoices                   |

Sources: `packages/webapp/src/lang/en/index.json` (this repo, phase0/foundation) and the QBO sources cited in sections 2–7.

---

## 11. The 15 screens that matter most for "feels like QuickBooks"

Ranked by (how often a bookkeeper touches it) × (how much muscle memory it carries). These become the Phase 1 mockups.

| Rank | Screen                                              | Why it carries the familiarity                                                        | Key parity points (sections)                                                           |
| ---- | --------------------------------------------------- | ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| 1    | **App shell: sidebar + "+ New" menu + top bar**     | Seen on every page; "+ New" is the single most-used control                           | Expanded hub nav, four-column + New, search, gear mega-menu (1, 2)                     |
| 2    | **Invoice form**                                    | Most-used form; field order and footer buttons are deeply learned                     | Header order, grid columns, totals block, Save and send ▾, Add-to-invoice drawer (3.1) |
| 3    | **Bank transactions (For review)**                  | Daily task for most users; the Add/Match/Transfer flow is the core of QBO bookkeeping | Account cards, three tabs, expanding row editor, batch accept (5.1)                    |
| 4    | **Expense / Check form**                            | Second most-used entry form                                                           | Category/Item grids, payee/payment account, billable (3.9, 3.10)                       |
| 5    | **Receive payment**                                 | Cash application; ties to undeposited funds                                           | Outstanding/credit grids, amount to apply/credit (3.4)                                 |
| 6    | **Reconcile (start + reconcile screen + finish)**   | Monthly ritual; the difference strip is iconic                                        | Formula header, Payments/Deposits tabs, Finish now / Save for later (5.3)              |
| 7    | **Profit and Loss report viewer + Customize panel** | Most-run report; drill-down expectations                                              | Period/basis/columns bar, customise drawer, drill-down (6.3)                           |
| 8    | **Reports centre (Standard reports)**               | Users hunt by report _name_                                                           | Category sections, favourites, search (6.1, 6.2)                                       |
| 9    | **Home dashboard**                                  | First impression on sign-in                                                           | Bank accounts widget, P&L, expenses, invoices bars, privacy toggle (1.4)               |
| 10   | **Customers list + customer detail page**           | Hub for A/R work                                                                      | Money bar, row actions, transaction list tab (4.1)                                     |
| 11   | **Sales: All sales / Invoices list**                | Status tracking and batch send                                                        | Money bar, type/status filters, row actions (4.5)                                      |
| 12   | **Bill + Pay bills**                                | Core A/P loop                                                                         | Bill header, batch Pay bills grid with credits (3.11, 3.12)                            |
| 13   | **Chart of accounts + account form + register**     | Accountants judge the product here                                                    | Type/detail type columns, view register, sub-accounts (4.4, 8)                         |
| 14   | **Bank rules list + rule editor**                   | Automation users depend on it                                                         | Conditions all/any, assign/exclude, auto-confirm (5.2)                                 |
| 15   | **Account and settings (Sales + Advanced tabs)**    | Where closing date, classes/locations, terms and numbering live                       | Tabbed sections with inline edit (7)                                                   |

Next in line (mockup round 2): Journal entry, Bank deposit, Estimate (with progress invoicing), Products & services
list + item form, Vendors list, Sales receipt, Statement, Recurring transactions list, Audit log.

---

## 12. Open questions for the reviewer (QBO-experienced bookkeeper)

1. Confirm the US Create menu's current grouping and the compact "Show less" set (2.1–2.2).
2. Confirm US bank-feed tab names in late 2026 (For review/Categorized vs Pending/Posted) and the current row-action labels (5.1).
3. Confirm the Sales & Get Paid and Expenses & Bills sub-page lists and order in a live US Plus company (1.3).
4. Confirm the Ctrl+Alt letter mappings in the in-app shortcut sheet (9.1).
5. Confirm detail-type lists against the account form dropdown (8).
6. Decide whether the classic-menu layout preference (0.1 point 4) is v1 or P2.
