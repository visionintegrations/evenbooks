# @evenbooks/web

The Evenbooks web app: a front end a QuickBooks Online user recognises at once (same navigation, "+ New" menu,
form field order, list columns and report names), with Evenbooks' own visual identity. It talks to the Evenbooks
engine (`packages/server`) through the engine's OpenAPI spec.

Status: **Milestone 3 in progress.** Invoices (list + form), Customers (list, detail, form) and Receive payment
read and write the engine for signed-in users ([design note](../../docs/evenbooks/design/m3-web-wiring.md)), as do
Expense / Check, Bill / Pay bills and the Chart of accounts
([design note](../../docs/evenbooks/design/m3-expenses-bills-coa.md)), and Products and services, Vendors, Journal
entry, the Sales and Expense transaction lists and Settings
([design note](../../docs/evenbooks/design/m3-slice3.md)). Class / Location (A2), account detail types (A3) and
payment terms (A4) appear when the engine has them.
Customer deposits / retainers (B1: Sales & Get Paid → Deposits, and the invoice Deposit field) read and write
the engine ([design note](../../docs/evenbooks/design/b1-deposits-retainers.md)).
The tie-out report (M3: Gear → Tools or Reports → "Tie out to QuickBooks reports", route `/tie-out`) compares
uploaded QuickBooks Online report exports with the engine's reports ([design note](../../docs/evenbooks/design/m3-tie-out.md)).
Sales tax (C2: Taxes → Sales tax: agencies, returns and filing, tax payments, adjustments, rates and the
liability report) reads and writes the engine ([design note](../../docs/evenbooks/design/c2-sales-tax-web.md)).
Projects, time tracking and labor cost (M7.2: Projects, Time and Team hubs, Single time activity and Weekly timesheet
in "+ New") read and write the engine ([design note](../../docs/evenbooks/design/m7-projects-time-web.md)); adding
billable time to an invoice comes with the shared billable drawer.
Mileage (M7-3d: Expenses & Bills → Mileage, Settings → Expenses → Mileage rates and Billable mileage, and the
Mileage Deduction report) reads and writes the engine ([design note](../../docs/evenbooks/design/m7-po-1099-mileage.md), "3d-b web").
Online payments can be refunded in full or in part (M7d: **Refund** on a payment row in Sales transactions or the
customer's transaction list; [design note](../../docs/evenbooks/design/m7d-refunds-fees.md)).
Two-step sign-in (M8b): accounts with two-step verification get a code page after the password (`/login/verify`,
or `/login/setup` when the company requires it), the account menu has **Sign-in & security** (`/account/security`)
and administrators get a Security section in Settings → Advanced
([design note](../../docs/evenbooks/design/m8-security-mfa.md)).
Google sign-in (G37): "Sign in with Google" on `/login` when the engine reports Google on; the engine sends the
browser back to `/auth/google/callback` with the session or second-step challenge in the URL fragment, and to
`/login?error=<code>` when it fails. The classic `/preferences/security` path opens `/account/security`
([design note](../../docs/evenbooks/design/m8-g36-g37-passkeys-google.md)).
Passkeys (G36): the sign-in page has **Sign in with a passkey** (no email or password; the passkey counts as both
steps), the code page offers a passkey when the account has one, and Sign-in & security adds, renames and removes
passkeys with the browser's own WebAuthn API (`lib/auth/webauthn.ts`, engine calls in `lib/auth/passkey-api.ts`;
[design note](../../docs/evenbooks/design/m8-g36-g37-passkeys-google.md)).
Getting in (M8 P1: `/signup`, `/forgot-password`, the mailed `/auth/reset_password/$token`,
`/auth/invite/$token/accept` and `/auth/email_confirmation` links, `/verify-email` and `/setup`) works against the
engine; an account gate (`lib/auth/account-gate.ts`) sends a signed-in user with an unconfirmed email or an
unbuilt company to the right step before any tenant call can sign them out
([design note](../../docs/evenbooks/design/m8-p1-get-in.md)). Links to these pages from the sign-in page come in P1b.
Money movement (M8 P2: "+ New" Bank deposit, Transfer, Pay down credit card and Credit card credit, routes
`/bank-deposits`, `/transfers`, `/pay-down-credit-card`, `/credit-card-credits` with `/new` and a read-only `/$id`
view with Void) reads and writes the engine through `moneyDs()` (`src/data/money/`)
([design note](../../docs/evenbooks/design/m8-p2-money-movement.md)). There is no edit in P2: void and enter again.

Find and fix (M8 P6): the top-bar search asks the engine (`GET /api/search`) for transactions, contacts, items and
accounts and opens each result in its form; a received payment opens at `/payments/$id` (from All sales, the
customer page or search) to change its amount and invoices applied or void it; Expenses & Bills → Bill payments
(`/bill-payments`) opens, edits and voids bill payments ([design note](../../docs/evenbooks/design/m8-p6-find-fix.md)).
Paid-at-sale forms (P4c: "+ New" Sales receipt and Refund receipt, routes `/sales-receipts` and `/refund-receipts`
with `/new` and `/$id`) read and write the engine through `sfs()` (`src/data/sales-forms.ts`): tax, Class/Location
and payment method on new receipts, Void under More (`components/VoidTxnDialog.tsx`), and a refund receipt is one
row in All sales and the customer's list ([design note](../../docs/evenbooks/design/p4-credits-paid-at-sale.md)).
A saved receipt's amounts are read-only (void and enter again); a refund receipt can still change its text.
Users and roles, My profile (M8 P5b): Gear → Manage users (`/settings/users`, Users and Roles tabs) invites people,
changes roles, makes users inactive or active and deletes them; the role editor (`/settings/users/roles/...`) builds
its permission grid from the engine; My profile (`/account/profile`, profile menu and Gear → Your account) changes
your name and password ([design note](../../docs/evenbooks/design/m8-p5-users-profile.md)).
Credits (P4d): "+ New" Credit memo (`/credit-memos`, same form through `sfs()`) and Vendor credit
(`/vendor-credits`, `vcs()` in `src/data/vendor-credits.ts`). A saved credit offers Apply, Refund and Void under
More; its "Applied to" list removes an application or voids a refund. Receive payment lists the customer's open
credits under Credits, and Pay bills fills "Credit applied" from the vendor's credits; both save credits and the
payment in one engine call (`ob/receive-payment`, `ob/pay-bills`) with one Idempotency-Key per Save click.

API keys and classic features (P10a): administrators get Gear → **API keys** (`/settings/api-keys`) to list, create
(the full key is shown once, with Copy) and revoke the company's keys. When a company has the classic branches or
warehouses feature on, `request()` fills in the primary branch / warehouse on document saves
(`data/engine/classic-features.ts`) and Settings → Advanced says so in one line
([design note](../../docs/evenbooks/design/p10a-api-keys-compat.md)).

Register and attachments (M8 P7): **View register** on a balance-sheet account in the chart of accounts (and **Go to
register** on Banking) opens `/register/$accountId`, the account's lines with a running balance from the engine's
transaction report, filtered by dates, type and text; each line opens its form. Expense, bill and invoice forms and the
customer and vendor pages have an Attachments box, and Gear → Attachments (`/attachments`) lists every file with
what it is attached to, download and delete, through `/api/ob/attachments` (`src/data/attachments.ts`). Without file
storage on the server the boxes say so and upload is off
([design note](../../docs/evenbooks/design/m8-p7-register-attachments.md)).

Inventory and form styles (M8 P8): "+ New" Inventory qty adjustment and **Adjust quantity** on an inventory
product's row open `/inventory-adjustments/new` (Qty on hand, New qty and Change in qty kept in sync; Unit cost on
increases; every line posts in one transaction through `/api/ob/inventory-adjustments`); Products → Qty adjustments
lists them and each opens read-only with Void (`src/data/inventory-adjustments.ts`). Gear → Custom form styles
(`/settings/forms`) lists the styles per form type; the editor (`/settings/forms/$id`, Customize on the invoice and
estimate footers) sets the logo, two colours and which fields print with their labels, beside a live preview from
`/api/ob/form-styles/preview` shown only in a sandboxed iframe (`src/data/form-styles.ts`)
([design note](../../docs/evenbooks/design/m8-p8-inventory-styles.md)).

Multi-currency (M8-FX slice 2): Settings → Advanced → Currency turns it on (one way, after a confirmation); Gear →
Currencies (`/currencies`) lists the company's currencies and keeps dated exchange rates as exact decimals; customer,
vendor and cash/bank/credit card account forms then offer a currency, fixed once saved
([design note](../../docs/evenbooks/design/m8-fx-multi-currency.md)). Slice 3: invoice, estimate, sales receipt,
credit memo, bill, vendor credit, Receive payment and Pay bills forms for a foreign customer or vendor show the
currency, a "1 EUR = x USD" rate (latest stored rate on or before the date, editable) and the total in both
currencies (`components/ForeignCurrencyFields.tsx`, exact math in `lib/fx.ts`); home documents are unchanged.
Slice 4: the Sales and Expenses lists and the customer and vendor pages show a foreign document's amount in its
currency and its home equivalent at the stored rate (`features/transactions/txn-fx.ts`); the A/R and A/P aging
summaries add a Foreign balance column (`features/reports/aging-fx.ts`); Reports → Realized Gain and Loss and
Unrealized Gain and Loss (`features/fx-revaluation/`) run the engine's reports, and the unrealized one posts a
month-end revaluation (Revalue now) and lists past revaluations with Void. Lists of home-only companies are unchanged.

Home (`data/home.ts`) reads the open company: the P&L report (this month, and 12 months for Sales), bank-feed
accounts, invoices, payments and bills (A/R and A/P are bucketed by due date from the open documents). A card the role
cannot see is hidden; one that fails to load says so on its own. The bell shows no notifications for a real company
(the engine has no feed). "Explore with sample data" runs every screen on the in-repo fixtures.

- Spec: [`docs/evenbooks/UX_PARITY_SPEC.md`](../../docs/evenbooks/UX_PARITY_SPEC.md)
- Stack decision: [`docs/evenbooks/adr/0002-web-app-stack.md`](../../docs/evenbooks/adr/0002-web-app-stack.md)
- Screenshots: [`docs/evenbooks/screenshots/phase1/`](../../docs/evenbooks/screenshots/phase1/)

## Run it

```bash
pnpm install                       # from the repo root
pnpm dev:web                       # or: pnpm --filter @evenbooks/web dev  → http://localhost:5180
```

On the login page either sign in with an engine account (the engine must be on `http://localhost:8088`; override
with `EVENBOOKS_API_URL`) or click **Explore with sample data** (no server needed).

| Script                    | What it does                                                                 |
| ------------------------- | ---------------------------------------------------------------------------- |
| `dev`                     | Vite dev server on :5180, proxies `/api` to the engine                       |
| `build`                   | Type-check (`tsc -b`) then production build to `dist/`                       |
| `typecheck`               | `tsc -b --noEmit`                                                            |
| `lint`                    | ESLint (flat config)                                                         |
| `test`                    | Vitest once (`test:watch` to watch)                                          |
| `format` / `format:check` | Prettier                                                                     |
| `e2e`                     | Playwright against the dev server + live engine (see `playwright.config.ts`) |

Environment: "+ New" items the engine does not support yet are hidden by default (spec 2.3). Set
`VITE_SHOW_PLANNED=true` (e.g. `VITE_SHOW_PLANNED=true pnpm dev`) to show them with a "Soon" tag, as in the Phase 1
mockups and screenshots, so reviewers see the full QBO layout.

## Production image

`Dockerfile` builds the app with `vite build` (type checking stays in CI) and serves `dist/` with nginx on port 80
(`nginx/default.conf`: SPA fallback to `index.html`, `index.html` with `no-cache`, `/assets/` cached for a year,
gzip). Build from the repo root:

```bash
git archive HEAD | docker build -f packages/web/Dockerfile -t evenbooks/web:dev -
```

Build arguments: `VITE_SHOW_PLANNED` (default `false`), `VITE_FEEDBACK_URL`, `VITE_DOCS_URL`, `VITE_CLASSIC_HANDOFF`
(default `true` in the image: signing in also signs in to the classic app at `/classic`, see
`src/lib/auth/classic-cookies.ts`). Releases publish it as `ghcr.io/<owner>/evenbooks-web`
(`.github/workflows/release-images.yml`); `web-image.yml` builds and smoke-tests it on PRs. In the stack it is the
`web` service of `docker-compose.evenbooks.yml`, served by Envoy at `/`; the classic app (`packages/webapp`) is at
`/classic` ([design note](../../docs/evenbooks/design/m8-web-image.md), [`INSTALL.md`](../../docs/evenbooks/INSTALL.md)).
`e2e/classic-handoff.spec.ts` checks the handoff against a stack (it skips on the dev server).

## Architecture

```
src/
  main.tsx                 providers: TanStack Query, shortcuts, toasts, router
  router.tsx               typed route tree + guards (code-split per screen)
  app/                     the shell: Sidebar, TopBar, NewMenu, GearMenu, HelpPanel, ShortcutsDialog,
                           nav.ts (left-nav structure, spec 1.3), new-menu.ts (+ New items, spec 2.1/2.3)
  components/ui/           shadcn/ui-style wrappers over Radix (button, input, dialog/sheet, dropdown, popover,
                           tabs, checkbox, combobox, data-table, toast, badge/card/kbd/money)
  components/brand/        Evenbooks logo (two equal bars + wordmark)
  features/<screen>/       one folder per screen: page component + pure logic + tests
  data/queries.ts          every TanStack Query definition (keys + queryFn)
  mocks/                   MOCK DATA LAYER: api.ts (async functions) + fixtures/ (invented sample data)
  lib/                     money, dates, quickmath, theme, session, API client, shortcut registry
  styles/                  tokens.css (design tokens, light + dark) and index.css (Tailwind + token mapping)
```

### Shell

- **Left nav** follows spec 0.1/1.3: "+ New", then the fixed rail (Bookmarks, Home, Reports, All apps), then the
  pinned hubs (Accounting, Sales & Get Paid, Customer Hub, Expenses & Bills) **expanded** with sub-pages visible,
  then the other hubs under "More apps". Hubs collapse individually; the whole rail collapses to icons. Both are
  remembered per browser.
- **Top bar**: company switcher, global search (engine transactions, contacts, items and accounts, plus pages and reports; `Ctrl+Alt+F`), "Sample data" badge, gear
  mega-menu (four columns, spec 1.2), help panel, notifications, user menu (profile, MFA, theme, shortcuts, sign out).
- **"+ New"**: the classic four columns (Customers / Vendors / Employees / Other) in spec order, a search box, Show
  more / Show less (remembered), shortcut hints on hover. Opens with `Ctrl+Alt+N`.
- **Transaction forms** render full-screen outside the shell (QBO slides forms over the page) with the sticky dark
  footer bar.

### Data: sample vs engine

Screens read through **`src/data/queries.ts`** and save through **`ds()`** (`src/data/source.ts`). `ds()` returns
the **engine source** (`src/data/engine/*`) for signed-in sessions and the **sample source** (`mockSource` in
`src/mocks/api.ts`, in-memory fixtures) for demo sessions. Both implement `DataSource` and return the domain types
in `src/data/types.ts` (integer cents, `YYYY-MM-DD` dates). The query cache is cleared when the session changes.

To wire another screen:

1. Add the call to `DataSource`, then implement it in `src/data/engine/` with `request()` (`engine/http.ts`):
   paths are checked against the OpenAPI spec (plus `ObPath` for Evenbooks `/api/ob/*` endpoints); responses are
   camelised; money goes through `toCents` / `centsToNumber`; non-2xx responses throw `ApiError` with
   per-field messages (`lib/api/errors.ts`). Pin the wire shape with a stubbed-`fetch` test (`engine.test.ts`).
2. Implement it in `mockSource` too, then add the query in `data/queries.ts`.
3. Feature-detect engine modules that may not be deployed (`engine/capabilities.ts`, e.g. A4 terms) and hide
   their fields instead of failing.
4. Estimates, delayed charges/credits and statements use their own seam, **`sds()`** (`src/data/sales-docs.ts`,
   engine impl `data/engine/sales-docs.ts`, queries `data/sales-docs-queries.ts`). They need the B2/B3 engine
   modules; sample sessions hide them. See `docs/evenbooks/design/m3-estimates-delayed-statements.md`.

**Permissions**: hide what the user's role can't do with `useCan()` from `src/lib/permissions.ts`, using the
engine's subject and action names: `const can = useCan(); can('Bill', 'Create') ? <Button>…</Button> : null`.
Check the same pairs the engine's controller checks (some actions need two). The role comes from
`/api/dashboard/boot`, cached per session. While it loads every check is false (actions appear once, never
flash); if it can't be read every check is true, and the engine still refuses with a 403. Map a feature's
actions in a pure function over `can` (see `salesTaxAbilities` in `features/sales-tax/sales-tax-logic.ts`).

The **API client** (`src/lib/api/client.ts`) is `openapi-fetch` typed with the SDK's `paths`. A middleware adds
`authorization: Bearer <token>` and `organization-id` for API sessions, and signs the user out on a 401.

**Auth**: `POST /api/auth/signin` → `access_token`, `organization_id` → stored in `localStorage`
(`evenbooks.session`). The `app` and `form` layout routes redirect to `/login?redirect=…` without a session.
Sign-in with two-step verification is not supported yet (the user gets a clear message).

### Import data (M1)

**Gear > Import data** opens the hub at `/migration` (`features/import/ImportHubPage.tsx`): the QuickBooks Online
data types in import order, each card showing its last status, then a link to the opening-balance wizard at
`/migration/opening-balances` (`features/opening-balances/`). Each card opens the per-type wizard at
`/migration/$resource` (`ImportWizardPage.tsx`): upload a CSV or Excel export, check it (column mapping and an engine dry-run with
per-row issues), then import (commit) and see the summary. The engine client is `data/engine/qboImport.ts`
(`/api/ob/migration/qbo/{resource}/dry-run|commit`); rules live in `import-logic.ts`; sample sessions use
`features/import/mocks.ts`. Design: `docs/evenbooks/design/m1-import-web.md`.

### Budgets (M7.4c)

**Gear > Budgeting** or **Budgets** in the left nav opens `/budgets` (`features/budgets/`): the list (Name, Fiscal
year, Interval, Subdivided by, Created; Edit, Copy, Run budget overview, Run budget vs. actuals, Delete, each hidden
by the role's `Budget` abilities) and the **Add budget** drawer (Name, Fiscal year, Interval, Pre-fill, Subdivide
by). The grid at `/budgets/$id` lists P&L accounts by section with one column per period plus Total, a "Show budget
for" picker for subdivided budgets, keyboard entry (arrows, Enter, Tab), paste of a spreadsheet block, copy across /
clear row, live section and net income totals, and saves only changed cells. Rules live in `budget-grid.ts`
(paste parsing, totals, dirty cells, the even split with the remainder in the last month) and `budget-logic.ts`
(abilities, row actions, form). The engine client is `data/engine/budgets.ts` (`/api/ob/budgets*`); sample
sessions use `mocks/budgets.ts`. **Budget Overview** and **Budget vs. Actuals** sit in the reports list under
Business overview and run in the shared viewer (budget picker; Budget vs. Actuals has a two-level header from the
column `group`). Status: built against the M7.4c contract; the e2e spec (`e2e/budgets.spec.ts`) has not yet run
against a live stack. Gaps: leaving the grid inside the app with unsaved amounts does not warn (closing the tab
does); prefill has no basis choice (the engine default applies); the budget reports can't be saved as custom
reports; there is no Interval / Subdivide by change after creation in the UI.

## Conventions

- **Vocabulary is QBO's** (spec section 10): "Customers", "Products & services", "Receive payment", "Bank
  transactions", "For review", "Categorized", "Excluded", "Profit and Loss". Our own words for descriptions; never
  copy Intuit text, artwork, icons or colours. Where QBO says "In QuickBooks" we say "In Evenbooks".
- **Money**: integer cents; format with `formatMoney`; render in `<Money>` or with the `num` class (tabular
  numerals, right-aligned). Line amounts round half away from zero, per line, like the engine.
- **Colours** only through tokens (`bg-surface`, `text-muted`, `bg-primary`, `text-danger`, …). Never raw hex in
  components. New tokens go in `styles/tokens.css` (both themes) and `styles/index.css`.
- **Accessibility**: every control has a label (visible or `aria-label`), menus/dialogs come from Radix, focus is
  visible, colour is never the only signal. Check contrast for new token pairs (AA).
- **Logic out of components**: anything with rules (totals, due dates, report subtotals, menu visibility) lives in
  a pure module with a `*.test.ts` next to it.
- **Shortcuts**: add the definition to `lib/shortcuts/registry.ts` (it then appears in the `Ctrl+Alt+?` dialog),
  then wire it with `useShortcutHandler(id, handler)`. Forms pass priority `1` so their meaning wins inside a form
  (e.g. `Ctrl+Alt+X` = cancel).
- Mark anything not backed by the engine as sample data (the top-bar badge covers the shell; forms show their own).

## Adding a screen

1. Create `src/features/<name>/<Name>Page.tsx` (and pure logic + tests beside it).
2. Add fixtures to `src/mocks/fixtures/` and a function to `src/mocks/api.ts`, then a query in `src/data/queries.ts`.
3. Register the route in `src/router.tsx` under the `app` layout (or `form` for full-screen transaction forms)
   with `lazyRouteComponent`.
4. Point the nav entry in `src/app/nav.ts` (or the "+ New" item in `src/app/new-menu.ts`) at the route and drop
   its `planned` / `available: false` flag.
5. Follow the spec section for field order, columns and labels; add a screenshot under
   `docs/evenbooks/screenshots/`.

## Known gaps (Phase 1)

- Home has no "paid and deposited" split (the engine has no deposit link on payments); it shows paid in the last 30 days.
- Invoices: Tags, Sales rep, Cc/Bcc, Message on statement and attachments are hidden for signed-in users (no
  engine field yet); sending email and share links are not wired; Void waits for A1, Class/Location for A2.
- Editing an invoice whose lines carry different tax rates collapses them to the single invoice-level rate.
- With a discount and a non-zero tax rate the engine taxes pre-discount amounts, so the saved total can differ
  from the form preview (the form warns; see `lib/money.ts`).
- Receive payment: Find by invoice no. and payment method are not built; a saved payment takes no new credits;
  Bank deposit (A5) comes later. Lists load up to 1,000 rows (no server paging yet).
- Invoice grid: drag-to-reorder rows, Class/Location columns, shipping/deposit lines, "Make recurring",
  "Customize" and print/preview are visual only.
- P&L: "Display columns by" months/quarters, filters and drill-down are visual only; Total and the compare
  columns work.
- Bank transactions: Split, rules, "Find other records" and file upload are visual only.
- Expense / Check: Payment method, Print later, Item details and attachments are not shown for signed-in users (the
  engine's expense has no such fields); a saved check reopens as an Expense. Vendors can only be quick-added from
  the payee/vendor picker (no Vendors screen yet).
- Bill: vendor terms only compute the due date (bills have no terms column); Bill no. is required (the engine checks
  it across vendors); a category line with no description is saved with the account name as its description.
- Pay bills: payee/date filters, starting check no. and printing are not built. Payments and credits post in one
  engine call (all or nothing).
- Chart of accounts: opening balance, account history (register) and Run report are not built. A Class/Location tag
  for a dimension that has since been turned off is dropped when the line is re-saved.
- Estimates (`/estimates`, `/estimates/new|$id`, public `/estimate/$token`): no email, copy to PO, deposits or
  templates; the acceptance link is shared from the list's row menu. Delayed charges/credits (`/delayed-charges/new`,
  `/delayed-credits/new`, `/delayed/$id`) have no tax, class or location on lines. Statements (`/statements/new`)
  print one PDF per customer (at most 20 at a time) and are not emailed. The invoice save toast can show a blank
  number when delayed lines were added (the engine's `/api/ob/sale-invoices` response has no number).
- Sales tax: due dates are estimates (the engine has no filing deadline per period); tax on purchases is shown only
  company-wide on the liability report; new single rates are still added in the tax rate settings of the old app.
- Bookmarks, pinning/customising hubs, the classic-menu layout preference and Advanced search are not built.
