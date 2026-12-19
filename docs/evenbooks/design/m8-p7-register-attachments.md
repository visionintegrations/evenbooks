# M8 P7: Register and attachments (G12, G17)

Owner: Ops. Gaps G12 (account register) and G17 (attachments on transactions and contacts) from `m8-web-parity.md`.

## Problem

- **G12.** The chart of accounts has no way to look at one account's history. Bookkeepers open the register to see
  and fix what posted to a bank, card or balance-sheet account; today they can only drill down from a report.
- **G17.** The invoice form keeps a list of file names that is never uploaded. Expenses, bills and contacts have no
  attachments at all, and Gear > Attachments is a placeholder. Receipts kept with expenses are daily work and are
  needed at audit.

## QuickBooks Online behaviour (UX_PARITY_SPEC.md 1.2, 3.1, 3.11, 4.2, 4.3, 4.4)

- Chart of accounts row action (4.4): **View register** for balance-sheet accounts (the newer UI calls it "Account
  history"), **Run report** for P&L accounts. The register lists Date, Ref no., Type, Payee, Account, Memo,
  Payment/Decrease, Deposit/Increase and a running Balance, filters by date and type, and opens any line in its form.
  The Banking page links to the same registers ("Go to registers").
- Transaction forms (3.1, 3.11 and the other purchase forms) have an **Attachments** box in the footer: drag and
  drop or browse, a size limit per file, a list of attached files. Customer and vendor records have
  Notes/attachments (4.2, 4.3).
- Gear > Lists > **Attachments** (1.2): every uploaded file, including ones not linked to anything, with the record
  each file is attached to, download and delete, and an upload button.

## Register (G12): web only, existing endpoint

The register reads the Evenbooks transaction report, which already does what a register needs, in fixed decimals:

`GET /api/ob/reports/transactions?accountIds=<id>&includeSubaccounts=false&openingBalance=true&groupBy=account&layout=lines&basis=accrual&fromDate&toDate`

- One section for the account: a "Beginning Balance" row (when there is a from date), then the lines in date order,
  each with a normal-signed `amount`, the running `balance`, `name` (payee), `memo`, `num`, `split` (the other
  account, or "-Split-") and a `link` (`referenceType`, `referenceId`) to the source transaction.
- The web maps it to register rows: the amount goes to the increase or decrease column by account type (bank/cash:
  Payment / Deposit; credit card: Charge / Payment; A/R: Charge / Payment; A/P: Billed / Paid; other balance-sheet
  accounts: Increase / Decrease). Opening a line uses the report viewer's `transactionHref` plus journal entries;
  lines with no screen yet (payments before P6 lands) are not links.
- Filters: dates (All dates, This month, This quarter, This year, Last year, Custom) go to the engine so the beginning
  balance and running balance stay right; the type filter and text search (payee, memo, ref no.) narrow the shown rows
  without changing their balances. "Newest first" reverses the order.
- Route `/register/$accountId`; opened from the chart of accounts row (primary action for balance-sheet accounts,
  also in the ▾ menu) and from the Banking page account header.
- No accounting entries. Sample sessions show a notice (the fixtures have no ledger lines).

## Attachments (G17)

### Engine as it is

- `POST /api/attachments` (multipart `file`) stores the file in S3 (Garage on our stacks) under
  `<organizationId>/<uuid>` and a `documents` row; returns `{ data: { key, originName, size, mimeType } }`.
- Transactions link files through their own create/edit DTO: `attachments: [{ key }]`. On **edit the list is
  authoritative**: a missing or partial list unlinks the rest (`unlinkUnpresentedKeys`). Detail GETs of expenses,
  bills and invoices return `attachments`.
- Upstream gaps: no list endpoint; `POST /attachments/:id/unlink` calls link (a bug); contacts are not attachable;
  the key holds a `/`, so path-parameter routes need `%2F`; the download names the file `<key>.<ext>`; and
  `bulkUnlink` does not await its deletes.

### New module `modules/ob/Attachments` (no migration, no upstream logic edits)

| Endpoint                                                       | What it does                                                                                    |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `GET /api/ob/attachments/status`                               | `{ configured }`: S3 bucket and keys set (or a bucket with no custom endpoint, for AWS roles)   |
| `GET /api/ob/attachments[?modelRef&modelId]`                   | Every file, newest first, with its links `{ modelRef, modelId, label }`; filtered to one record |
| `GET /api/ob/attachments/file?key=`                            | Streams the file with its original name (`Content-Disposition: attachment; filename*=UTF-8''…`) |
| `POST /api/ob/attachments/link` `{ key, modelRef, modelId }`   | Links a file (contacts included); refuses a customer id under `Vendor` and the reverse          |
| `POST /api/ob/attachments/unlink` `{ key, modelRef, modelId }` | Unlinks, awaited (works around the upstream unlink bug)                                         |
| `DELETE /api/ob/attachments?key=`                              | Deletes the file and all its links (upstream `DeleteAttachment`)                                |

- `Customer` and `Vendor` are added to the engine's attachable-model registry when the module starts (the registry is
  a map the upstream decorator fills); no upstream file changes.
- Model refs accepted: `SaleInvoice`, `Bill`, `Expense`, `SaleEstimate`, `SaleReceipt`, `CreditNote`,
  `VendorCredit`, `PaymentReceived`, `BillPayment`, `ManualJournal`, `Customer`, `Vendor`. Labels: invoice no., bill
  no., expense ref no., contact display name; otherwise none.
- Permissions: the engine's `Attachment` subject (View for list and file, Create for link, Delete for unlink and
  delete). Errors: `ATTACHMENT_NOT_FOUND` (404), `ATTACHMENT_MODEL_INVALID` (400), `ATTACHMENT_RECORD_NOT_FOUND`
  (404), `ATTACHMENT_ALREADY_LINKED` (409).
- Upstream edits: `App.module.ts` registers the module (one line in the git history).

### Web

- `features/attachments/`: `AttachmentsBox` (the form footer box: browse or drop, 20 MB per file, upload at once,
  list with download and remove), `ContactAttachments` (customer and vendor pages: upload links at once, remove
  unlinks), `AttachmentsPage` (Gear > Attachments: upload, list with "Attached to" links, download, delete), pure
  `attachment-logic.ts`. Data calls in `data/attachments.ts` (engine) with an in-memory sample source.
- Expense, bill and invoice forms load the files from the detail GET and send `attachments` on every save. After an
  edit, files removed from the box are also unlinked through `ob/attachments/unlink` (the engine's own unlink on edit
  is not awaited). The invoice's fake "Attach to email" checkbox is removed (emailing attachments is not in P7).
- A file removed from a form stays in the Attachments list (QBO keeps it too); delete it there.
- When storage is not configured the boxes say so and disable upload instead of failing with a 500.

No accounting entries: attachments post nothing.

## Edge cases

- Upload fails (no storage, too large, network): the file shows an error and is not sent with the form.
- A file uploaded on a form that is then cancelled stays unlinked in the Attachments list.
- Editing a transaction through a path that does not send `attachments` (an ob wrapper, the old UI) still unlinks its
  files upstream; noted as a known gap.
- Deleting a file linked to a posted transaction is allowed (a document, not an entry).
- Register on an account with sub-accounts shows the account's own lines (QBO does the same); the chart of accounts
  balance of a parent may include its sub-accounts.
- Long registers: the report caps the lines and returns a notice, which the register shows.

## Test plan

- Jest: `ObAttachments.rules.spec.ts` (status logic, model ref validation, contact kind check, labels, content
  disposition), `ObAttachments.service.spec.ts` (list with labels, link/unlink, contact type refused).
- Vitest: `register-logic.test.ts`, `attachment-logic.test.ts`, engine wire shapes in `attachments.test.ts` and
  `register.test.ts`, `AttachmentsBox.test.tsx`.
- Playwright `e2e/register-attachments.spec.ts`: register from the chart of accounts with the running balance and a
  line that opens its expense; attach a file to an expense, see it on the Attachments page, download it, remove it;
  attach to a customer. Attachment steps are skipped (annotated) when the stack has no storage.
- Invariants (P7 section): register ending balance == account balance == trial balance row for the bank account and
  a credit card, beginning balance + lines == ending balance for a dated range; upload, link to an expense (DTO) and a
  customer (ob link), list, file download bytes, edit-unlink, delete. Upload checks are skipped when the stack's
  storage is not configured.
- Stacks: Garage on the shared stacks has no layout, key or bucket, and the servers have no S3 keys, so uploads
  fail there today. The live run configures Garage on the slot used and passes the keys to that slot's server only.
