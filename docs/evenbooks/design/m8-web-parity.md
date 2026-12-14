# M8: web parity audit (remove classic)

Status: audit, 2026-12-14. No feature code in this change. Owner: Evenbooks Team Core.

## Purpose

Milestone 8 removes `packages/webapp` (the classic UI) at 1.0. Before that, every task a normal user needs must be
possible in `packages/web`. This note lists what the classic UI and the engine API can do that the new app cannot yet,
ranks each gap by how much a person moving from QuickBooks Online would miss it, and groups the gaps into PR-sized
slices in rank order.

## Method

1. **Classic inventory.** Route tables in `packages/webapp/src/routes/` (`dashboard.tsx`, `preferences.tsx`,
   `authentication.tsx`), plus the dialog and drawer folders under `packages/webapp/src/containers/Dialogs/`,
   `containers/Drawers/` and `containers/Preferences/`.
2. **Engine inventory.** `@Controller(...)` prefixes across `packages/server/src/modules/**` and the Evenbooks modules
   under `packages/server/src/modules/ob/`.
3. **Web inventory.** Routes in `packages/web/src/router.tsx`, sidebar and gear links in `src/app/nav.ts` and
   `src/app/GearMenu.tsx`, the "+ New" menu in `src/app/new-menu.ts`, and every `/api/...` path the data layer calls
   (`src/data/engine/*.ts`). A nav or "+ New" entry that resolves to `PlaceholderPage` counts as missing.
4. **Claims.** Open workstreams in the shared claims file were checked; gaps another team already owns are marked
   "claimed" and are not sliced here.

Ranks: **critical** = a switcher cannot run their books without it (or cannot get into the app); **high** = used
weekly by most small businesses; **medium** = used by a sizeable minority or occasionally; **low** = niche or has a
working substitute. Sizes: S (about a day, web only on an existing API), M (a few days, one or two screens), L (new
engine work or many screens).

## Already at parity (no action)

Invoices, estimates (with acceptance and progress invoicing), receive payment, customer deposits, delayed charges and
credits, statements (create), customers, vendors, products and services (with categories), expenses, checks, bills,
pay bills, purchase orders, journal entries, recurring transactions (all types), chart of accounts, bank feed and
rules, reconcile, sales tax, the report centre (54 reports, customise, saved reports, report builder, scheduled
reports), budgets, projects, time, mileage, 1099s, custom fields, CSV import and opening balances, tie-out, closing
date and fiscal year, online payments and the customer portal, global search, keyboard shortcuts, sign-in and sign-out.

## Ranked gap table

| #   | Gap                                                                                                   | Classic / engine evidence                                                                                                                                    | Web status                                                                                                | Who needs it                                      | Rank     | Why                                                                                                  | Size |
| --- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------- | ---- |
| G1  | Bank deposit: move payments out of Undeposited Funds into the bank                                    | `server/src/modules/ob/BankDeposits/` (`ob/bank-deposits`)                                                                                                   | missing: "+ New" Bank deposit disabled; web never calls `ob/bank-deposits`                                | anyone who takes payments                         | critical | Receive payment defaults to Undeposited Funds, so without a deposit screen the bank never reconciles | M    |
| G2  | Sign up, forgot/reset password, accept an invitation                                                  | `webapp/src/routes/authentication.tsx` (`/register`, `/send_reset_password`, `/reset_password/:token`, `/invite/:token/accept`); `Auth` controller, `invite` | missing: only `/login` exists                                                                             | every new user, every user who forgets a password | critical | Without classic nobody can create an account, join a company or recover access                       | M    |
| G3  | New company setup (organisation build: name, base currency, fiscal year, industry)                    | `webapp/src/containers/Setup/`; `organization` controller                                                                                                    | missing                                                                                                   | every new company, every self-hosted install      | critical | A fresh install cannot get past first sign-in                                                        | M    |
| G4  | Email a sales form (invoice, estimate, sales receipt, payment receipt, statement)                     | `SaleInvoices`, `SaleEstimates`, `SaleReceipts`, `PaymentReceived`, `CreditNotes` controllers `POST :id/mail`; `containers/SendMailNotification/`            | missing: "Save and send" saves and says emailing is not available; statement email deferred in B3         | anyone who invoices                               | critical | Emailing an invoice is the core send-and-get-paid loop                                               | M    |
| G5  | Print or preview a sales form as PDF                                                                  | `Dialogs/InvoicePdfPreviewDialog` and siblings; `SaleInvoices.controller.ts` returns PDF on `Accept: application/pdf`                                        | partial: "Print or Preview" button has no action; PDF exists only through the portal share link           | anyone who invoices or mails paper                | critical | Users print and check forms before sending                                                           | S    |
| G6  | Two-step sign-in, enrolment, recovery codes                                                           | `Auth` two-factor routes (M8a, PR #62)                                                                                                                       | missing: login page has no code step                                                                      | every user in a company that requires it          | critical | Enforced on the engine already, so enrolled users cannot sign in to the new app                      | M    |
| G7  | Credit memo: create, apply to invoices, refund                                                        | `routes/dashboard.tsx` `/credit-notes`; `credit-notes` controller; `Dialogs/RefundCreditNoteDialog`, `ReconcileCreditNoteDialog`                             | missing: "+ New" Credit memo opens a placeholder                                                          | businesses with returns, discounts after the fact | critical | The standard way to reduce what a customer owes; also needed to apply credits in Receive payment     | M    |
| G8  | Sales receipt (paid-at-sale document)                                                                 | `/receipts`; `sale-receipts` controller                                                                                                                      | missing: placeholder                                                                                      | retail, cash and card-at-time-of-sale businesses  | critical | Many small businesses never invoice; they record sales receipts                                      | M    |
| G9  | Manage users and roles (invite, set role, deactivate, edit role permissions)                          | `routes/preferences.tsx` `/users`, `/roles`, `/roles/:id`; `users`, `roles`, `invite` controllers; `Dialogs/InviteUserDialog`                                | missing: Gear "Manage users" is a placeholder                                                             | owners who add a bookkeeper or accountant         | critical | Inviting an accountant is part of every switch                                                       | M    |
| G10 | Vendor credit: create, apply to bills, refund                                                         | `/vendor-credits`; `vendor-credits` controller; `Dialogs/RefundVendorCreditDialog`, `ReconcileVendorCreditDialog`                                            | missing: placeholder                                                                                      | anyone returning goods to suppliers               | high     | Common in A/P; Pay bills cannot use credits without it                                               | M    |
| G11 | Transfer between bank, card and cash accounts                                                         | `containers/CashFlow/` money in/out; `banking/transactions` controller                                                                                       | partial: transfer exists only as a bank-feed match; "+ New" Transfer is a placeholder                     | anyone with more than one account                 | high     | Moving money between savings and checking is routine                                                 | S    |
| G12 | Account register / account history for bank, card and balance-sheet accounts                          | `/cashflow-accounts/:id/transactions`; `Drawers/AccountDrawer`                                                                                               | missing: chart of accounts has no "view register"; only report drill-down                                 | bookkeepers                                       | high     | The register is how QuickBooks users look at and fix an account                                      | M    |
| G13 | Refund receipt                                                                                        | credit-note refunds (`RefundCreditNoteDialog`, `RefundCreditNoteDetailDrawer`)                                                                               | missing: placeholder                                                                                      | retail and service refunds                        | high     | The paired document to a sales receipt                                                               | S    |
| G14 | Bill payment list (view, edit, void a bill payment)                                                   | `/payments-made`, `/payments-made/:id/edit`; `bill-payments` controller                                                                                      | partial: Pay bills creates them; nav "Bill payments" is a placeholder                                     | anyone paying bills                               | high     | Correcting a wrong bill payment needs a way back to it                                               | S    |
| G15 | Attachments on transactions and contacts                                                              | `containers/Attachments/`; `attachments` controller                                                                                                          | partial: invoice form keeps a local file list that is never uploaded; Gear "Attachments" is a placeholder | anyone keeping receipts with expenses             | high     | Receipt capture against expenses is daily work and needed at audit                                   | M    |
| G16 | Custom form styles: logo, colours, which fields print                                                 | `/branding`, `containers/BrandingTemplates/`; `pdf-templates` controller                                                                                     | missing: Gear "Custom form styles" is a placeholder                                                       | anyone who sends invoices                         | high     | Customers expect the company logo on invoices; depends on G5                                         | M    |
| G17 | Inventory quantity adjustment                                                                         | `/inventory-adjustments`; `Dialogs/InventoryAdjustmentFormDialog`; `inventory-adjustments` controller                                                        | missing: placeholder                                                                                      | inventory businesses                              | high     | Shrinkage and stock counts are impossible without it                                                 | S    |
| G18 | Credit card credit and pay down credit card                                                           | `containers/CashFlow/`; `banking/transactions`, `expenses`                                                                                                   | missing: both disabled in "+ New"                                                                         | anyone with a business card                       | medium   | The bank feed covers most card refunds and payments; the forms are for manual entry                  | S    |
| G19 | Export lists and data (customers, vendors, items, transactions) to CSV/XLSX                           | `Dialogs/ExportDialog`; `export` controller                                                                                                                  | partial: reports export; Gear "Export data" is a placeholder                                              | owners, accountants, anyone leaving               | medium   | Data portability; also an AGPL trust signal                                                          | S    |
| G20 | Write off bad debt on an invoice                                                                      | `Dialogs/BadDebtDialog`; `sale-invoices` write-off routes                                                                                                    | missing                                                                                                   | businesses with uncollectable invoices            | medium   | Done a few times a year, but otherwise needs a manual journal                                        | S    |
| G21 | Your profile: change name, email, password                                                            | classic user preferences; `users`, `Auth` controllers                                                                                                        | missing: "Your account" is a placeholder                                                                  | every user                                        | medium   | Password change is basic hygiene (MFA screens are G6)                                                | S    |
| G22 | Multiple companies per user: switch company                                                           | `workspaces`, `organization` controllers                                                                                                                     | missing: "Switch company" is a placeholder                                                                | accountants, owners of several businesses         | medium   | Accountants serving several clients need it daily                                                    | M    |
| G23 | Multi-currency: currencies, exchange rates, foreign-currency documents, realized/unrealized gain-loss | `/currencies` preference; `currencies`, `exchange-rates` controllers; classic gain/loss reports                                                              | partial: customer has a currency field; forms and reports are single-currency                             | importers, exporters, cross-border services       | medium   | Most small businesses are single-currency, but the ones who aren't cannot switch                     | L    |
| G24 | Company features and accountant preferences (turn inventory, multi-currency on; accountant contact)   | `/features`, `/accountant` preferences                                                                                                                       | partial: Settings shows the engine-supported preferences; others disabled                                 | admins                                            | low      | Mostly set once at setup                                                                             | S    |
| G25 | Audit log page from the Gear menu                                                                     | `/financial-reports/audit-log`; `audit-logs` controller                                                                                                      | partial: available as a report; Gear link is a placeholder                                                | owners, accountants                               | low      | The report already exists; the link only needs pointing at it                                        | S    |
| G26 | Manual journal templates                                                                              | `/manual-journals/templates`; `manual-journal-templates` controller                                                                                          | partial: recurring transactions cover reuse                                                               | bookkeepers                                       | low      | An unscheduled recurring template does the same job                                                  | S    |
| G27 | Warehouses, warehouse transfers, branches                                                             | `/warehouses`, `/warehouses-transfers`, `/branches`; `warehouses`, `warehouse-transfers`, `branches` controllers                                             | missing (Locations from A2 covers the reporting use of branches)                                          | multi-site inventory businesses (upstream users)  | low      | Not part of the usual QuickBooks Online plans; matters only to existing Bigcapital data              | L    |
| G28 | Landed cost allocation on bills                                                                       | `Dialogs/AllocateLandedCostDialog`; `landed-cost` controller                                                                                                 | missing                                                                                                   | importers with inventory                          | low      | Advanced inventory costing, rare in the target audience                                              | M    |
| G29 | API keys for integrations                                                                             | `/api-keys` preference; `api-keys` controller                                                                                                                | missing                                                                                                   | technical owners, integrators                     | low      | Needed only by people wiring other systems in                                                        | S    |
| G30 | Bill approvals                                                                                        | M7 item 4b                                                                                                                                                   | in progress                                                                                               | larger teams                                      | medium   | **Claimed**: M7-4b, PR #54                                                                           | -    |
| G31 | Portal "Viewed" tracking, void a processing fee                                                       | M7e                                                                                                                                                          | in progress                                                                                               | anyone taking online payments                     | medium   | **Claimed**: Team Sales, `ws/m7e-portal-finish`                                                      | -    |
| G32 | Billable mileage trips                                                                                | M7-3d-c                                                                                                                                                      | in progress                                                                                               | service businesses billing travel                 | low      | **Claimed**: Team Banking                                                                            | -    |

G6 (two-step sign-in) is **claimed** by Team Banking as M8b (`design/m8-security-mfa.md`); it is listed because it
blocks removing classic, not sliced here.

## Proposed slices (one PR each, rank order)

Each slice ships web screens on the existing engine API, vitest for any logic, a Playwright spec against the live
stack, the invariant script run, and copy written in our own words. Engine changes, if any turn up, go in `ob/`.

1. **P1 Get in: sign-up, password reset, invitations, company setup (G2, G3).**
   Acceptance: a new person signs up, confirms their email, sets up a company and lands on Home; a user resets a
   forgotten password from the login page; an invited user accepts the invitation link and lands in the inviting
   company; all four flows have e2e coverage. M8b (G6) plugs its code step into the same login flow.
2. **P2 Bank deposit and transfers (G1, G11, G18).**
   Acceptance: "+ New" Bank deposit lists undeposited payments, lets the user tick them, add other lines and cash
   back, and posts one deposit; the deposited payments leave Undeposited Funds; the deposit matches a bank-feed line;
   Transfer, Credit card credit and Pay down credit card post balanced entries; invariants pass.
3. **P3 Send and print (G4, G5).**
   Acceptance: Print or Preview opens the engine PDF for invoices, estimates and receipts; "Save and send" opens an
   email dialog (to, cc, subject, message, attach PDF) and sends through the engine mail endpoint; statements can be
   emailed; a sent invoice shows as sent. e2e uses the stack's test mailbox.
4. **P4 Credit memo, sales receipt, refund receipt (G7, G8, G13).**
   Acceptance: each form creates, edits and voids; a credit memo can be applied in Receive payment and refunded; the
   three appear in All sales and the customer's transaction list; sales tax and Class/Location work as on invoices.
5. **P5 Users and roles, profile (G9, G21).**
   Acceptance: an admin invites a user with a role, changes the role, deactivates the user; role permissions are
   editable; a user changes their own name and password; a user without a permission sees the action disabled.
6. **P6 Vendor credit and bill payments (G10, G14).**
   Acceptance: vendor credit creates, applies to a bill in Pay bills, and refunds; the Bill payments list opens,
   edits and voids a payment and the bill's balance updates.
7. **P7 Register and attachments (G12, G15).**
   Acceptance: from Chart of accounts and Banking the user opens an account register with running balance, filters
   it and opens any line in its form; files attach to expenses, bills, invoices and contacts, upload to the engine and
   list on the Attachments page.
8. **P8 Inventory adjustment and custom form styles (G17, G16).**
   Acceptance: a quantity adjustment changes on-hand and posts to the adjustment account; an admin uploads a logo,
   picks colours and fields, and the PDF from P3 reflects them.
9. **P9 Small items (G19, G20, G22, G24, G25, G26).**
   Acceptance: lists export to CSV/XLSX; an invoice can be written off as bad debt with a balanced entry; a user with
   two companies switches between them; Gear links that point at existing reports work; no Gear or "+ New" item for
   an in-scope feature opens a placeholder.
10. **P10 Decision: multi-currency and upstream-only features (G23, G27, G28, G29).**
    An ADR decides, per feature, whether it is built in the new app before 1.0, built after 1.0, or dropped. For
    anything dropped, the ADR states what happens to existing data in upstream companies (kept, read-only, or
    migrated). Multi-currency is the likely "build" candidate and becomes its own L slice.

The M8 row in the roadmap is done when P1 to P9 are merged, P10's decisions are implemented, M8b is merged, and a
grep of `packages/web/src` finds no reachable `PlaceholderPage` for an in-scope feature.

## Out of scope

- Deleting `packages/webapp`, its build, Docker image and `/classic` route. That is the 1.0 step, after this
  milestone's slices land.
- Hosted-service-only items: subscription billing (`subscription`, `Subscriptions/`), SMS notifications
  (`sms-message`, `NotifyViaSMS`) and the AI assistant (`ai`). They are not part of the self-hosted product a switcher
  needs; they can be revisited separately.
- The QuickBooks Online API importer (Milestone 6, needs an Intuit developer app).
