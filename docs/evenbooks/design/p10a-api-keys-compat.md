# P10a: API keys screen and classic-feature compatibility

Slice P10a of M8 (`design/m8-web-parity.md` item 10). It builds what ADR-0003 decided for G32 (API keys) and the
P10 compatibility task for G30/G31 (branches, warehouses, landed cost). Multi-currency (G25, M8-FX) is a later
slice. Web only: the engine routes already exist and are not changed.

## 1. API keys (G32)

### Where

Gear → Your company → **API keys** (`/settings/api-keys`), under Manage users. The gear item is shown only to
administrators (`can('all', 'manage')`, the permission the engine's `AuthApiKeysController` requires). A
non-administrator who opens the URL sees a note that only administrators manage keys, and no list or buttons. A
sample-data session sees a note to sign in with an account.

### Screen

Title "API keys", one sentence under it, then a short "How keys work" box, then the list.

"How keys work" (our own words, describing only what the engine does):

- A key acts as the person who created it, with that person's role. What it does is recorded as theirs.
- It stops working when that person is made inactive or removed from the company.
- All of a person's keys are revoked when they reset a forgotten password, sign out everywhere, turn off two-step
  verification, or an administrator resets their two-step verification. Changing a password from My profile keeps
  them.
- A key can't be limited to some data or actions. Give it only to programs you trust with that access.

List columns, in order: **Name**, **Key** (the masked prefix the engine returns, e.g. `bc_1a2b…`), **Created**,
**Expires** ("Never" when empty), and a **Revoke** button per row. Empty state: "No API keys yet."

**Create API key** (primary button, top right) opens a dialog with one optional field, **Name** (max 255). Create
→ the dialog switches to the secret: a read-only field with the full key, a **Copy** button (clipboard; the label
turns to "Copied") and a warning that the key is shown only once. **Done** closes it; the list refreshes. Nothing in
the dialog offers scopes, roles or permissions.

**Revoke** asks for confirmation ("Revoke API key {name}?": programs using it stop working at once; this can't be
undone) with a danger **Revoke key** button. Then a toast "API key revoked." and the row leaves the list (the
engine lists only keys that are not revoked).

### Engine calls (snake_case on the wire, `request()` camelises answers)

| Action | Call                                      | Answer                                                           |
| ------ | ----------------------------------------- | ---------------------------------------------------------------- |
| List   | `GET /api/api-keys`                       | `[{ id, name, token, created_at, expires_at, revoked }]`         |
| Create | `POST /api/api-keys/generate` `{ name? }` | `{ id, key }` (the only time the full key is returned)           |
| Revoke | `PUT /api/api-keys/{id}/revoke`           | `{ id, revoked: true }` (404 when the key isn't in this company) |

Client: `src/data/engine/api-keys.ts`; screen: `src/features/api-keys/`.

## 2. Branches and warehouses (G30)

When a company has the classic branches and/or warehouses feature on, the engine refuses documents without a branch
(`BRANCH_ID_REQUIRED`) or warehouse (`WAREHOUSE_ID_NOT_FOUND`). The new app has no branch or warehouse fields, so one
shared helper fills them in, in `request()` (`src/data/engine/http.ts` → `src/data/engine/classic-features.ts`):

1. Only for `POST`/`PUT` to a document path in its table, and only once per session it reads the company's
   features from `GET /api/dashboard/boot` (`features[].name` `branches` / `warehouses`, `is_accessible`). If either
   is on, it reads `GET /api/branches` / `GET /api/warehouses` and keeps the primary one (the first if none is
   marked primary). Failures count as "off": the engine's own error then shows.
2. It adds `branch_id` (and `warehouse_id` for document types the warehouses validators check) only where the body
   has none. On an edit (`PUT …/{id}`) it first reads the document and keeps its existing branch and warehouse, so
   editing never moves a document to another branch.
3. Paths and where the fields go:

| Branch + warehouse (top level)                                                                                                                                                                                                        | Branch only (top level)                                                                                                                                                                                                                                                 | Nested                                                                                                                                               |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sale-invoices`, `ob/sale-invoices`, `sale-receipts`, `sale-estimates`, `credit-notes`, `bills`, `ob/bills`, `vendor-credits`, `inventory-adjustments/quick` (+ `/{id}`), `ob/refund-receipts` (the engine saves it as a credit note) | `payments-received`, `bill-payments`, `expenses`, `ob/expenses`, `manual-journals`, `banking/transactions`, `credit-notes/{id}/refunds`, `vendor-credits/{id}/refund`, `ob/bank-deposits`, `ob/transfers`, `ob/credit-card-credits`, `ob/customer-deposits` (+ `/{id}`) | `ob/receive-payment` → `payment`; `ob/pay-bills` → each of `payments[]`; `customers`/`vendors` with an opening balance → `opening_balance_branch_id` |

Settings → Advanced shows one line when either feature is on: "This company has the classic branches (or
warehouses) feature on. Evenbooks records new transactions in the primary branch (warehouse)." Companies without
them see nothing.

**Not covered (documented gaps):** documents the engine builds on its own from a stored payload (recurring
templates run by the scheduler, progress invoices from an estimate, bank-feed "Add" and "Transfer"
(`ob/bank-feed/transactions/{id}/add`, `ob/bank-feed/transactions/{id}/transfer`), sales-tax payments and
adjustments, reconciliation adjustments) do not pass through the web helper. On a company with branches on, those
fail with the engine's error, shown in plain words (below). Fixing them needs an engine default and is left for a
follow-up if a design partner has the feature on. Line-level warehouses set in the classic app are replaced by the
document's warehouse when a line is re-saved. Likewise a journal entry whose lines carry their own branches
(set in the classic app) is re-saved with the document-level branch (its own, else the primary one), because the
web resends lines without per-line branches; the engine accepts that (`validateEntriesHasBranchId` takes the
document branch) but the lines then all post to that branch.

## 3. Landed cost (G31)

`BILL_HAS_ASSOCIATED_LANDED_COSTS` maps to a plain message in the shared error table (`lib/api/errors.ts`): the
bill's cost was spread to other purchases in the classic app; remove those allocations through the API before
deleting it. `BRANCH_ID_REQUIRED`, `BRANCH_ID_NOT_FOUND` and `WAREHOUSE_ID_NOT_FOUND` get plain messages too.

## Acceptance criteria

1. An administrator opens Gear → API keys, creates a named key, sees the full key once with a working Copy button,
   closes the dialog and sees the key in the list by name and masked prefix only; the full key is not shown again.
2. Revoke asks for confirmation and removes the key from the list; the engine no longer accepts it.
3. A non-administrator has no gear item and sees only the admin-only note on the URL; no `/api/api-keys` call is made.
4. Nothing on the screen offers or suggests scopes or limits on a key.
5. With branches and warehouses on, saving an invoice, bill, expense, payment and customer with an opening balance
   sends the primary branch/warehouse; with them off, request bodies are unchanged and no extra calls are made
   beyond one boot read.
6. Settings → Advanced shows the notice only when either feature is on.
7. `BILL_HAS_ASSOCIATED_LANDED_COSTS` shows the plain message.

## Tests

- Vitest: `api-keys.test.ts` (wire shapes), `ApiKeysPage.test.tsx` (admin list, create shows the key once, copy,
  revoke confirm, non-admin note with no key calls, no scope wording), `classic-features.test.ts` (path table,
  nested bodies, existing values kept, edit keeps the document's branch, off = untouched, cache), the Settings notice,
  and `errors.test.ts` for the new codes.
- Playwright: `e2e/api-keys.spec.ts`: create a key through Gear → API keys, read it once, call the engine with it
  (works), revoke it in the UI, call again (refused).
