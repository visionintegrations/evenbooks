# Evenbooks roadmap (execution order)

This file turns `PLAN.md` phases and `GAP_ANALYSIS.md` rows (IDs in brackets) into workstreams that agents
can pick up.

Each workstream follows the same process:

1. Write a short design note under `docs/evenbooks/design/`.
2. Implement on its own branch, test-first.
3. Open a PR and get CI green. No new e2e failures are allowed beyond `KNOWN_ISSUES.md`. The invariants must pass.
4. An independent agent reviews the PR, then it is merged.

Server work lives in `packages/server/src/modules/ob/` unless it must extend an engine module (log those edits in
UPSTREAM_DIFF). Every new accounting rule adds checks to `scripts/evenbooks/accounting_invariants.py`.

Status: ☐ todo · ◐ in progress · ☑ done

## Milestone 1: UX foundation (Phase 1)

- ☑ QuickBooks Online UX parity spec (`UX_PARITY_SPEC.md`)
- ☑ Engine API inventory and gap analysis
- ☑ `packages/web`: stack, design system, app shell, "+ New", sign-in, 5 mockup screens (ADR-0002). Done: shell, navigation,
  sign-in and the Milestone 3 screens are live on the engine; remaining gaps are tracked in `design/m8-web-parity.md`

## Milestone 2: engine foundations (parallel workstreams)

- ☑ **A1 Void and reversal** [X3, C6]: void for every posted document type, reversing entries, a closing date with
  password override, and every override logged in the audit log. Replace hard delete of posted documents.
- ☑ **A2 Class and Location dimensions** [C5]: extend tracking categories to every transaction line and every
  report filter and grouping. Per-company setting to enable Classes, Locations or both, with QuickBooks naming.
  Stop silently dropping unknown line fields.
- ☑ **A3 Account detail types and sub-accounts** [C2]: QuickBooks-style detail types mapped onto engine account types.
- ☑ **A4 Customers** [S1]: payment terms (net 15/30/60, due on receipt, custom) that drive due dates;
  sub-customers/jobs; tax exemption; credit limit.
- ☑ **A5 Undeposited funds and bank deposits** [B5]: receive payment into Undeposited Funds, a bank-deposit
  document grouping payments, transfers, and unapplied payments (customer credit).
- ☑ **A6 Platform**: global search endpoint [X2]; integration API with stable external IDs and idempotent
  creates/upserts [X1].

## Milestone 3: web app core screens (Phase 2, can run alongside milestone 2)

Wire the mockup screens to the real API, then build the rest of the spec's top-15:

- ☑ Invoices (list, create/edit; design note `design/m3-web-wiring.md`)
- ☑ Customers (list, detail, create/edit with A4 terms, sub-customers, tax exempt, credit limit)
- ☑ Receive payment (apply to open invoices; overpayment kept as credit)
- ☑ Expense / Check (design note `design/m3-expenses-bills-coa.md`)
- ☑ Bill / Pay bills (one bill payment per vendor)
- ☑ Chart of accounts (list, create/edit, sub-accounts, make inactive; A3 detail types when installed)
- ☑ Products and services (list, create/edit service, non-inventory and inventory, make inactive; design note `design/m3-slice3.md`)
- ☑ Vendors (list, detail, create/edit) and Sales / Expense transaction lists (filters link into the forms)
- ☑ Journal entry (balanced grid, Name on A/R and A/P lines, Class/Location with A2, Reverse)
- ☑ Settings (company info, sales and expense preferences the engine supports; the rest shown disabled)

Each screen ships with Playwright e2e tests.

## Milestone 4: sales completeness

- ☑ **B1 Deposits and retainers** [S4], using A5 (design note `design/b1-deposits-retainers.md`)
- ☑ **B2 Estimates**: e-acceptance and correct conversion [S2]; progress invoicing [S3]
- ☑ **B3 Delayed charges and credits** [S7]; statements [S10] (design note `design/b3-delayed-charges-statements.md`;
  email/batch send of statements deferred)
- ☑ **B4 Recurring transactions for every type** [C4] (B4a, `design/b4-recurring.md`)
- ☑ **B4 Fiscal year and year-end close** [C10] (`design/b4-year-end-close.md`)

## Milestone 5: banking, tax, reports (Phase 3)

- ☑ **C1 Bank feed**: For review / Categorized / Excluded with match, add, transfer and split [B2]; reconcile screen
  (PR #19). Undo as reversal (`design/c1-undo-as-reversal.md`): uncategorize and unmatch void instead of deleting
  (PR 1); cancel write-off and landed-cost removal post a same-date reversal, and landed-cost removal checks the
  closing date (PR 2).
- ☑ **C2 Sales tax**: agencies, combined rates, liability report, filing periods, tax payments [T1, T2]. Engine merged; web UI is a follow-up.
- ☑ **C3 Reports**: the QuickBooks standard report set and report centre [R1]; drill-down everywhere [R3];
  customise panel; saved reports (PR #22, design note `design/c3-reports.md`).

## Milestone 6: QuickBooks migration (Phase 5)

File import is the supported migration path: the M1 CSV / QuickBooks export import plus the M2 opening-balance wizard.

- ☑ **M1 Importer** [M1]: CSV / QuickBooks export import, engine and web (Import data hub at `/migration` and a per-type import wizard), closed with G38 slice 4 (2026-12-15). Open follow-ups (projects mapping, tie-out link) are in `KNOWN_ISSUES.md`. ~~QuickBooks Online API importer (OAuth)~~: dropped (2026-12-14).
- ☑ **M2 Opening-balance wizard** [M2]. Engine (PR #16) and web wizard at `/migration/opening-balances` (PR #36).
- ☑ **M3 Tie-out report** comparing TB, P&L, BS, A/R and A/P against QuickBooks [M3] ([design note](design/m3-tie-out.md))

## Milestone 7: customer portal (P0) and P1 features (Phase 6)

- ☑ Customer portal and online payments [S11, P0: required before cut-over even though it is scheduled late]. Merged:
  online payments engine (PR #37), Stripe adapter and full refunds (PR #47), customer portal with tabs, statement and
  estimate accept, shared invoice link with PDF and pay via the payment provider, org isolation covered in web e2e
  (PR #43), processing fees, partial refunds and a web Refund button (PR #63). Completed in M7e
  (`design/m7e-portal-finish.md`): invoice "Viewed" indicator, web fee void with reconciliation guard, portal and
  refund Playwright specs running in CI. Known limits stay in KNOWN_ISSUES (Stripe sandbox run, disputes, Q3 rule).
- ☑ Projects, time tracking, labor cost (engine PR #45, web PR #49)
- ☑ Purchase orders, 1099s, mileage, billable expenses with markup. Merged: 1099s (PR #44), billable expenses with
  markup (PR #48), purchase orders (PR #51; fix: draft bills don't count as receipts until opened), mileage engine (PR #53), mileage screens (PR #56),
  billable mileage trips (this PR).
- ☑ Custom fields, bill approvals, budgets UI, custom report builder and scheduled reports. Merged: custom fields
  (PR #40), budgets UI (PR #52), custom report builder (PR #55), scheduled reports (PR #57,
  `design/m7-scheduled-reports.md`), bill approvals (PR #54).

## Milestone 8: production readiness and v1.0 (Phases 7–8)

- ☑ **M8-ops** backup/restore scripts (`scripts/evenbooks/backup.py`, `restore.py`), upgrade path and install docs
  (`docs/evenbooks/UPGRADE.md`, `INSTALL.md`), GHCR images (`.github/workflows/release-images.yml`). Design: `design/m8-ops.md`
- ☑ Security review, MFA (`design/m8-security-mfa.md`). Merged: M8a MFA engine (PR #62), M8c pending-challenge
  revocation (PR #67), M8b web screens (sign-in code and required setup pages, Sign-in & security, admin Security
  section in Settings → Advanced; PR #71), and M8c hardening: output escaping and request handling (PR #85),
  attachments (PR #92), API keys (PR #84) and route permissions (PR #87). Follow-ups are tracked separately.
- ◐ Remove `packages/webapp` (classic) once `packages/web` covers everything (web parity). Parity audit and
  slice owners (Core: sign-in flows, users; Ops: send and print; Banking: money movement; Sales: credits and
  receipts): `design/m8-web-parity.md`. Merged: P3 send and print (PDF preview and email for invoices,
  estimates and statements, PR #76), P2 money movement (bank deposit, transfer, pay down credit card, credit card
  credit; PR #77, `design/m8-p2-money-movement.md`). P6 find and fix (top-bar search, edit and void
  received payments, Bill payments list with edit and void; PR #81, `design/m8-p6-find-fix.md`).
  P7 register and attachments (G12/G17: account register with running balance from the chart of accounts and
  Banking; attachments on expenses, bills, invoices, customers and vendors, Gear → Attachments;
  `design/m8-p7-register-attachments.md`). ☑ P5 users, roles and profile (`design/m8-p5-users-profile.md`): P5a
  engine (admin guard, change password, owner protections; PR #83) and P5b web (Manage users with Users and Roles
  tabs, role editor, My profile with change password; PR #91). Core: P1b sign-in links (forgot password, create account).
  ☑ P9 small items (`design/m8-p9-small-items.md`): P9a web merged (PR #95: Audit Log report, classes and locations
  from the Gear, CSV/Excel export of lists and transactions, Sales Overview, All lists, Feedback, Privacy, real
  company name in the top bar, out-of-scope menu entries removed). P9b part 1 merged (PR #111): switch company (top bar
  and Gear, from `GET /api/workspaces`), Enable account numbers in Settings → Advanced (engine refuses a missing or
  duplicate number), journal templates (Make recurring on the journal entry form, Use from Recurring transactions).
  P9b part 2 (PR #113): bad-debt write-off (Write off / Cancel write-off on the invoice form; engine refuses draft or
  settled invoices, early dates and non-expense accounts; closing date respected; invariant check).
  ☑ P8 inventory qty adjustment and custom form styles (G19/G18; `design/m8-p8-inventory-styles.md`), merged (#100):
  engine (multi-line `ob/inventory-adjustments` in one transaction, decrease cost entries, form style preview) and
  web (+ New and Products "Adjust quantity" form, adjustments list, read-only view with Void; Gear → Custom form
  styles with logo, colours, printed fields and labels, live preview and default; Customize on invoice and estimate). Closing date also guards draft publish and quick create; dates must be real YYYY-MM-DD days.
  Remaining gaps and removal steps: `design/m8-classic-readiness.md`.
  ◐ Web production image and classic move to `/classic` (`design/m8-web-image.md`): PR 1 merged (nginx image for
  `packages/web`, compose `web` service, `evenbooks-web` release image, preview listener on proxy port 8080; port 80
  unchanged). Still to come: PR 2 (classic under `/classic`, sign-in handoff), PR 3 (the switch).
  ☑ G38 file import for more transaction types (`design/m8-g38-import.md`): journal entries, expenses, estimates,
  sales receipts and credit memos from CSV/Excel (engine `ob/migration/qbo/:resource` + Import data hub
  "Transactions" group). Slice 2: payments received and bill payments (applied to named invoices/bills, never over the
  open balance), vendor credits (new `vendor_credit` external-id type), item categories and tax rates ("More lists"),
  journals without a number, time-boxed batched commits (`next_batch_start`), tax codes and classes on lines (other
  tax and discount columns reported per row). Slices 1 (#126) and 2 (#137) merged; slice 2 verified live on the test
  stack. Slice 3: unapplied payments (customer credit) and bill payments (vendor prepayment) from a `Total amount` or
  rows without a document, credit memos and vendor credits applied to named invoices/bills (never over the balance or
  the credit), transaction discounts on estimates, sales receipts and credit memos (as an exact amount), auto-number
  reservation in the dry run, `IMP-` collision check at commit, stable open-balance preview. Slice 3 (#145) merged and
  verified live (invariants 1013/1013). Slice 4: foreign-currency payments received and bill payments (Currency and
  Exchange rate columns; each payment goes through the FX module's own request check, so the rate default and
  `CURRENCY_MISMATCH` / `EXCHANGE_RATE_REQUIRED` / `INVALID_EXCHANGE_RATE` match the public routes, and the realized
  gain or loss posts), foreign rows on other types refused (`CURRENCY_NOT_SUPPORTED`, expenses excepted), vendor
  credit discounts, partial counts for credits not fully applied, refunds counted in the dry run, and a preview of
  currency, rate source and home total. What stays open is in `KNOWN_ISSUES.md` (Ops).
  ☑ Removal step 5 prep: classic-only e2e coverage ported (`design/m8-classic-e2e-port.md`): web e2e for chart of
  accounts search and the invite dialog, server e2e for branches, warehouses, item categories, account bulk-inactivate
  and bulk invites. The root `e2e/` specs can now be deleted with the package.
  ◐ Add a company (`design/m8-create-company.md`, Team Core): switcher and Switch company page, build progress,
  switch in, optional invite step; per-user limit `EVENBOOKS_MAX_COMPANIES_PER_USER`; workspace routes require a
  signed-in session. PR open; live-stack check pending.
- ☑ **P4 Credits and paid-at-sale forms** (credit memo, sales receipt, refund receipt, vendor credit):
  `design/p4-credits-paid-at-sale.md`. P4a engine fixes: sales tax on sales receipts and credit memos, remaining credit
  on the posted total, tax return lock for both (PR #75). P4b: refund receipts + credits applied with payments
  (engine: `ob/RefundReceipts`, `ob/CreditApplications`, refund account guard). P4c: sales/refund receipt screens +
  void (web); a refund receipt is one line in statements and All sales.
  Merged: P4 credits (credit memo, vendor credit, credits in Receive payment and Pay bills). P4d: credit memo and
  vendor credit forms (apply, refund, unapply, void), Credits grid in Receive payment, Credit applied in Pay bills.
  Open follow-ups: the three deferred P4c items in the design note.
- ◐ **M8-FX multi-currency** (`design/m8-fx-multi-currency.md`). Merged: 1a engine (exchange rates, one-way
  multi-currency switch with a locked home currency, foreign invoices, bills and payments posted in home currency
  with realized gain or loss, sibling payments re-posted on later payments and write-offs, closing-date lock respected;
  PR #107); 1b engine (revaluation of open foreign invoices, bills, credits and bank/card accounts with an
  auto-reversing journal, void and re-run; realized and unrealized gain/loss reports; credit apply/unapply re-posts
  payments; progress invoices re-resolve the rate; time refused on foreign invoices; closed-period re-post policy
  isolated, default refuse); 2 web (Settings → Advanced → Currency switch, `/currencies` list and dated exchange
  rates, currency on customer, vendor and cash/bank/card account forms, `e2e/multi-currency.spec.ts` part 1); 3 web
  (exchange rate and home total on invoice, estimate, sales receipt, credit memo, bill, vendor credit, Receive payment
  and Pay bills forms; "Get latest rate" when a feed is configured; e2e part 2; PR #133); 4 web (foreign
  amount and home equivalent on the Sales and Expenses lists and customer and vendor pages, foreign balance column on
  the A/R and A/P aging summaries, Realized and Unrealized Gain and Loss reports with Revalue now and a revaluation
  history with Void; e2e part 3; PR #140); 3 engine (PR #135: foreign transfers and bank deposits, sales tax on foreign
  invoices at round(tax x rate), receive payment / pay bills currency checks with rate default, gain/loss preview and
  posted gain/loss, open documents per currency, `GET /ob/fx/rates/resolve`, journal permission on revaluations, re-run
  safe 1b migrations). In review: fx-3b web (rate defaults from the resolve endpoint, live gain/loss preview on Receive
  payment, Pay bills and bill payment edit, open documents per currency with home due amounts, posted gain/loss on
  saved payments, rate on bill payment edit, foreign transfers and bank deposits, e2e part 4). Next: fx-3b engine (expenses/checks, refund receipts) and engine read-model gaps for foreign
  register balances and aging (see the design note's slice 4 notes).
- ☐ Design-partner parallel run, then make the repo public

## Needs a human (tracked, not blocking other work)

- A real QuickBooks company to import (M3).
- Stripe and Plaid production keys (only operators need these. Development uses sandbox).
- An experienced QuickBooks user to review UX once the core screens work.
