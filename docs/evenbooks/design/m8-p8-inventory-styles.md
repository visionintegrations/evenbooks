# M8 P8: Inventory qty adjustment and custom form styles (G19, G18)

Status: design. Owner: Team Ops. Gaps G19 and G18 from `m8-web-parity.md` (slice 8). G18 builds on P3
(`m8-p3-send-print.md`): the PDFs P3 opens and attaches are the ones a form style changes.

## Problem

- **G19** "+ New → Inventory qty adjustment" is a placeholder. Stock counts, shrinkage and damaged goods cannot be
  recorded, so quantity on hand and the Inventory Asset account drift from reality.
- **G18** Gear → "Custom form styles" (`/settings/forms`) is a placeholder. Every PDF uses the seeded "Standard"
  style: no company logo, no colour, every field printed.

## How QuickBooks Online behaves (UX_PARITY_SPEC.md 2.x "+ New / Other", Gear lists, 3.1 "Customize")

- **Inventory qty adjustment** (spec line 173, 207, 981): a full-page form. Header: Adjustment date, Reference no.,
  Inventory adjustment account (defaults to an "Inventory Shrinkage" cost account). Grid: #, Product, Description,
  Qty on hand, New qty, Change in qty (typing either of the last two fills the other). Memo. Save and close / Save
  and new. Also reached from the product list row action for inventory products ("Adjust quantity"). A saved
  adjustment opens again from reports and search; corrections are made on the saved transaction.
- **Custom form styles** (spec line 94, 103, 234, 788): a list of styles (Name, Form type, Default). "New style"
  picks a form type. The editor has a Design part (logo, colour, font), a Content part (which header, table and footer
  fields print, and their labels) and a live preview beside it. A style can be made the default for its form type;
  forms without an explicit style use the default. The sales form footer's "Customize" opens the same editor.

## What the engine already has

### Inventory adjustments (`modules/InventoryAdjutments/`, upstream)

| Endpoint                                     | Notes                                                                                                                                                     |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/inventory-adjustments/quick`      | One item per adjustment; `type` increment/decrement; `@Idempotent`                                                                                        |
| `GET /api/inventory-adjustments[/:id]`       | List (paged, keyword) and detail with entries and item                                                                                                    |
| `PUT /api/inventory-adjustments/:id`         | Edit; GL and inventory transactions are rewritten                                                                                                         |
| `PUT /api/inventory-adjustments/:id/publish` | Draft → posted                                                                                                                                            |
| `DELETE /api/inventory-adjustments/:id`      | Blocked for posted adjustments by A1 (`POSTED_DOCUMENT_CANNOT_BE_DELETED`)                                                                                |
| `POST /api/inventory-adjustments/:id/void`   | A1 `ob/Void`: reverses GL rows on the original date, removes the inventory transactions so the cost job reruns, zeroes quantity/cost/value, keeps the row |

Accounting as upstream implements it (`InventoryAdjustmentGL.ts`, `InventoryAdjustmentGL.subscriber.ts`):

- **Increment**, posted: Dr item Inventory Asset `qty × cost`, Cr adjustment account. Balanced.
- **Decrement**, posted: an `OUT` inventory transaction is written with `costAccountId = adjustment account`, the
  cost job computes its average cost into `inventory_cost_lot_tracker`, **but no GL entry is ever written.** Only
  sale invoices, sales receipts and cash-basis payments subscribe to `onCostLotsGLEntriesWrite`. A shrinkage of 3
  units lowers quantity on hand and the inventory valuation report, but Inventory Asset on the balance sheet does
  not move and no expense is recorded. **This is an engine gap that P8 must fix** (see Engine changes, 1).
- **Drafts:** inventory transactions are written on create even when `publish` is false, so a draft already
  changes quantity on hand while posting nothing to the GL. P8 never creates drafts (QBO has none); the gap is
  noted below and left upstream.

### Form styles (`modules/PdfTemplate/`, upstream)

| Endpoint                                    | Notes                                                                |
| ------------------------------------------- | -------------------------------------------------------------------- |
| `GET /api/pdf-templates?resource=`          | List (`id, templateName, resource, default, predefined, createdAt`)  |
| `GET /api/pdf-templates/:id`                | Detail with `attributes` and presigned `companyLogoUri`              |
| `POST /api/pdf-templates`                   | `{ templateName, resource, attributes }`; Preferences mutate         |
| `PUT /api/pdf-templates/:id`                | `{ templateName, attributes }`; string attributes are HTML-sanitized |
| `PUT /api/pdf-templates/:id/assign-default` | One default per resource                                             |
| `DELETE /api/pdf-templates/:id`             | Predefined "Standard" styles cannot be deleted; default falls back   |

- Resources: `SaleInvoice`, `SaleEstimate`, `SaleReceipt`, `CreditNote`, `PaymentReceive` (seeded "Standard" each).
- Every one of the five PDF services renders with `document.pdfTemplateId ?? default style of the resource`, merged
  over organization branding (name, address, primary colour, logo). So a default style already changes the P3 PDFs.
- Attributes (`shared/pdf-templates`): `primaryColor`, `secondaryColor`, `showCompanyLogo`, `companyLogoKey`, and
  per-field `show*` flags and `*Label` texts (invoice: number, date issued, due date, company/customer address,
  line discount, subtotal, discount, adjustment, taxes, total, payment made, due amount, terms, statement/message).
- Logo: uploaded with `POST /api/attachments` (S3); the style stores `companyLogoKey`; the PDF gets a presigned URL.
- **Font:** the paper templates hard-code one font family. There is no font attribute.
- **Preview:** there is no endpoint that renders a style that is not yet saved, or a style that is not the
  default, without a real document.
- Statements (B3) use their own PDF and are not covered by form styles, in QBO either.

## Engine changes (new module `modules/ob/InventoryAdjustments/` and `modules/ob/FormStyles/`)

1. **Decrement adjustment cost entries (accounting fix).** `InventoryAdjustmentCostGLEntries` + subscriber on
   `events.inventory.onCostLotsGLEntriesWrite`, modelled on `SaleInvoiceCostGLEntries`: read cost lots with
   `direction = OUT`, `transaction_type = 'InventoryAdjustment'`, `cost > 0`, from the job's starting date, joined to
   posted (published, not voided) adjustments, and commit per lot: **Dr adjustment account `cost`, Cr item
   Inventory Asset `cost`**, `transactionType 'InventoryAdjustment'`, `costable: true`, `basis` null (both bases),
   `indexGroup` 20. The cost job already deletes every costable row from the starting date before this event
   (`InventoryCostGLStorage`), so reruns never double-post; A1 void already reverses costable rows and keeps the
   reversal costable (`VoidLedger.ts`). No upstream file is edited.
2. **Multi-line adjustment in one transaction.** `POST /api/ob/inventory-adjustments` (`@Idempotent`, permission
   InventoryAdjustment create):
   `{ date, referenceNo?, adjustmentAccountId, memo?, lines: [{ itemId, quantityChange, unitCost? }] }`.
   One unit of work; per line it calls the upstream `CreateQuickInventoryAdjustmentService.createQuickAdjustment`
   with the shared `trx` (`type` from the sign, `quantity = |change|`, `publish: true`, `reason = memo || 'Quantity
adjustment'`), so every upstream validation, event and subscriber runs. Any failing line rolls back all lines.
   Returns `{ ids: number[] }`. Rules: 1 to 100 lines, `quantityChange ≠ 0` (fixed decimals, up to the item quantity
   precision), item must be an inventory item, the same item at most once, resulting quantity on hand must not go
   below zero (`INVENTORY_QTY_BELOW_ZERO`, checked against the item row read `FOR UPDATE` in the transaction).
   Increase cost: `unitCost` if given, else the item's purchase cost; an increase with zero cost is rejected
   (`INVENTORY_ADJUSTMENT_COST_REQUIRED`) because it would add stock at no value.
   Why one engine adjustment per line: an engine adjustment has a single direction and the upstream quick service
   takes one item; reusing it beats re-implementing the graph insert. Lines share date, reference no. and memo.
3. **Form style preview.** `POST /api/ob/form-styles/preview` `{ resource, attributes }` → `text/html`: the
   upstream renderer for the resource (`render*PaperTemplateHtml`) fed with organization branding, the resource's
   default attributes, the sanitized submitted attributes (`sanitizePdfTemplateAttributes`, keys limited to the
   resource defaults) and fixed sample lines. Read-only; requires an authenticated tenant user. The web shows it in
   a sandboxed iframe (`sandbox=""`, `srcdoc`), so no script runs. `companyLogoKey` is resolved to a presigned URL
   the same way the engine does for PDFs.
4. **Registration:** `App.module.ts` imports the two modules (a note in the commit message). No migrations.

## Web (packages/web)

- **Inventory qty adjustment** `/inventory-adjustments/new` (+ New → Other → Inventory qty adjustment; Products row
  menu → "Adjust quantity" prefills that product). Header: Adjustment date, Reference no., Inventory adjustment
  account (cost of goods sold and expense accounts; preselects an account named "Inventory Shrinkage" if one exists,
  else Cost of Goods Sold). Grid: #, Product (inventory products only), Description, Qty on hand, New qty, Change in
  qty, and Unit cost (shown for increases, prefilled with the purchase cost). Memo. Footer: Cancel, Save and new,
  Save and close. Pure `adjustment-logic.ts` (new qty ↔ change, decimal strings, validation, DTO). Warns before
  leaving with edits.
- **Saved adjustment** `/inventory-adjustments/$id`: read-only view (date, product, change, cost, account, posted
  value) with More → Void (A1 endpoint, confirm dialog) and a Voided badge. Editing a posted adjustment is not
  offered: void and re-enter keeps the audit trail. Search results, report drill-downs and registers that point at
  an `InventoryAdjustment` open this page.
- **Adjustments list** `/inventory-adjustments`: date, reference, product, change, value, status; linked from the
  Products page header ("Qty adjustments").
- **Custom form styles** `/settings/forms` (Gear): table Name, Form type, Default, Actions (Edit, Make default,
  Delete; Delete hidden for predefined styles). "New style" menu: Invoice, Estimate, Sales receipt, Credit memo,
  Payment receipt.
- **Style editor** `/settings/forms/$id` and `/settings/forms/new?type=`: Name; **Design**: logo (upload, remove,
  show logo), main colour and accent colour (preset swatches plus a hex field); **Content**: a checkbox per printable
  field and an editable label, grouped Header / Table / Footer; **Preview** pane (debounced call to the preview
  endpoint, iframe). Save, Save and make default, Cancel. Pure `form-style-logic.ts` (per-resource field catalogue,
  attribute diff, hex validation).
- Logo upload uses the P7 attachments helper; when `GET /api/ob/attachments/status` says storage is not configured
  the logo box says so and is disabled (colours and fields still work).
- Invoice and estimate footers gain "Customize" (opens the default style of that form type in the editor).
- Sample sessions: the list and editor work on sample styles in memory; save shows the usual sample toast.
- No font picker in P8 (the engine has no font attribute; see Open questions). Copy is our own wording; colours
  offered are neutral presets, none taken from QuickBooks.

## Accounting rules and worked examples

Item "Shelf bracket", inventory, purchase cost 5.00; adjustment account "Inventory Shrinkage" (cost of goods sold).

| Event                        | Debit                     | Credit                    | Qty on hand |
| ---------------------------- | ------------------------- | ------------------------- | ----------- |
| Increase +10 at 5.00         | Inventory Asset 50.00     | Inventory Shrinkage 50.00 | 10          |
| Decrease −3 (average cost 5) | Inventory Shrinkage 15.00 | Inventory Asset 15.00     | 7           |
| Void the decrease            | Inventory Asset 15.00     | Inventory Shrinkage 15.00 | 10          |

- Every posting balances; amounts are fixed decimals (the engine's `decimal(13,3)` columns; the web sends strings).
- Decrease entries appear when the cost job finishes (asynchronous, as for invoice COGS); tests and invariants wait.
- Posted adjustments are never hard-deleted: DELETE stays blocked by A1; the web offers Void only.
- After any adjustment, Inventory Asset GL for the item equals the inventory valuation report's value.
- Closing date (A1) applies: an adjustment dated in a closed period is refused unless the override password is given.

## Edge cases

- Non-inventory or service product chosen: not offered in the picker; the server also refuses.
- New qty below zero: inline error; the server re-checks under a row lock (concurrent sale).
- Change of zero on a line: the line is ignored by the web; the server refuses an all-zero form.
- Duplicate product in two lines: inline error.
- Increase with no purchase cost: Unit cost becomes required.
- Partial failure: none possible; one transaction. Retried POST with the same `Idempotency-Key` returns the first result.
- Style: deleting the default style falls back to the Standard style (engine). Invalid hex colour: inline error.
- Logo too large or not an image: the upload is refused in the browser (PNG/JPEG/SVG, at most 1 MB).
- A user without Preferences mutate sees the styles read-only (Edit/Make default/Delete disabled).

## Test plan

- **Jest (test first):** `InventoryAdjustmentCostGLEntries.spec.ts` (decrement lot → balanced Dr adjustment / Cr
  inventory, costable, null basis; drafts and voided skipped; increments ignored); `ObInventoryAdjustments.service.spec.ts`
  (sign → type, rollback when line 2 fails, below-zero, zero cost, duplicate item, 100-line cap);
  `FormStylePreview.service.spec.ts` (unknown resource 400, attribute keys filtered, HTML sanitized, labels rendered).
- **Vitest:** `adjustment-logic.test.ts`, `form-style-logic.test.ts`, engine wire shapes, and component tests for the
  adjustment form and the style editor.
- **Playwright (live stack):** `e2e/inventory-adjustment.spec.ts` (create product, increase, decrease from the product
  menu, qty on hand updates, void returns it); `e2e/form-styles.spec.ts` (new invoice style, uncheck due date, change
  label and colour, preview updates, make default, invoice PDF request succeeds; logo step annotated when storage is
  absent, as in P7).
- **Invariants** (`accounting_invariants.py`, own section `# ==== Ops M8 P8 inventory adjustment ====`): increase and
  decrease post balanced entries with the amounts above (waiting for the cost job); Inventory Asset for the item equals
  the valuation report; quantity on hand matches; void restores quantity and reverses the GL; DELETE of a posted
  adjustment is refused; a two-line POST whose second line is invalid creates nothing; trial balance balances.

## Upstream files touched

- `packages/server/src/modules/App/App.module.ts` (register `ObInventoryAdjustmentsModule`, `ObFormStylesModule`).
  One the git history row.

## Acceptance criteria

1. "+ New → Inventory qty adjustment" and the product row "Adjust quantity" open a working form; saving several
   lines posts them in one transaction and quantity on hand updates.
2. Increases and decreases post balanced entries between the item's inventory asset account and the chosen
   adjustment account; Inventory Asset agrees with the valuation report; invariants pass on a live stack.
3. A posted adjustment can be voided (quantity and GL restored) and cannot be deleted.
4. An admin creates a style, sets colours, hides and relabels fields, previews it, makes it the default; the P3
   invoice PDF then uses it. Logo upload works when storage is configured and is clearly disabled when not.
5. No reachable placeholder remains for G18 and G19.

## Review fixes (PR #100, 2026-12-14)

- **Closing date:** the upstream quick-create closing-date guard is commented out, so
  `ObInventoryAdjustmentsService.create` calls `TransactionsLockingGuard.transactionsLockingGuard(date, financial)`
  inside its transaction before any line posts (the same guard and override hook the A1 adjustment void uses). The
  void of an adjustment dated in a closed period was already refused (A1 void registry, group `financial`).
- **Publishing a draft:** `InventoryAdjustmentPublishedCostSubscriber` listens to
  `inventoryAdjustment.onPublished` and, once the publish commits, schedules the item cost job from the adjustment
  date (`InventoryComputeCostService.scheduleComputeItemCost`, the call upstream makes after a create), so a draft
  decrease published later gets its cost GL.
- **Backdated decreases (decision):** a decrease must fit in the stock of its date **and every later day**: the
  check is `min(quantity on hand, lowest end-of-day balance from the adjustment date on)` computed from the item's
  `inventory_transactions` (read in the transaction, after the item row lock; moves on the adjustment date count
  before it). It covers "before the first stock-in" (0 available) and the stricter case of a backdated decrease
  that would make a later day negative. Chosen over "after the first stock-in" because it is the same few lines and
  is the rule the average-cost job actually needs. Same 422 code; the payload adds `quantity_available` and `date`.
- **Description column** on web lines dropped: the engine's adjustment entries have no description column, and
  lines share one memo (the engine `reason`).
- **Change in value** on the web form reads "Change in value (estimated)" while a decrease line is present
  (decreases post at the engine's average cost).
- A cost lot whose item has no inventory account is skipped with a logged warning.
- **Closing date on upstream writes:** `InventoryAdjustmentClosingDateSubscriber` runs the same guard (financial
  group, same override-password path) on `inventoryAdjustment.onPublishing` and `onQuickCreating`, inside the
  transaction and before any row changes. Publishing a draft now posts GL (above), so a draft dated in a closed
  period cannot be published without the password; the upstream `POST /inventory-adjustments/quick` (draft or
  published) is refused the same way. Lines of the ob multi-line create are marked as already checked, so the form
  is checked (and an override audited) once. The guarded day is computed with the function upstream stores the
  date with (`formatDateFields(dto, ['date'])`), so the guarded and stored days always match, and
  `POST /ob/inventory-adjustments` accepts only a plain `YYYY-MM-DD` date (400 otherwise).

## Known gaps left upstream (not fixed in P8)

- Draft adjustments change quantity on hand without posting until published (the web never creates drafts;
  publishing now posts the decrease cost, see Review fixes). Drafts (upstream quick create and publish) still
  bypass the below-zero and backdating checks, which only `POST /ob/inventory-adjustments` runs; they do get
  the closing-date check.
- No font choice in form styles.
- Upstream `PUT /inventory-adjustments/:id` rewrites GL rows instead of reversing them; the web does not call it.

## Decisions (orchestrator, 2026-12-14; were the open questions)

1. **Unit cost on increases:** an editable Unit cost, prefilled with the product's purchase cost. The engine
   uses `unit_cost` when given (at most two decimals, above zero), else the purchase cost; neither means 400
   `INVENTORY_ADJUSTMENT_COST_REQUIRED`.
2. **Below zero:** blocked. 422 `INVENTORY_QTY_BELOW_ZERO`, payload `[{ item_id, quantity_on_hand, quantity_change }]`.
3. **Fonts:** out of P8 (follow-up). `shared/pdf-templates` is not edited.
4. **Logo storage:** every docker slot now has S3-compatible storage (`stacks/storage-slotN.yml`). The logo upload
   (`POST /api/attachments`) and the presigned logo URL (`GetAttachmentPresignedUrl`) use the same S3 client and
   config as P7 attachments, so the live/e2e logo step runs; it is skipped only when `GET /api/ob/attachments/status`
   says storage is not configured.

## Engine API as built (snake_case on the wire)

- `POST /api/ob/inventory-adjustments` (`Idempotency-Key` supported; permission InventoryAdjustment create):
  `{ date, reference_no?, adjustment_account_id, memo?, branch_id?, warehouse_id?, lines: [{ item_id,
quantity_change, unit_cost? }] }` → `{ ids: number[] }` (one engine adjustment per line, in line order).
  `quantity_change` is a whole number (string or number; the engine quantity columns are integers), not zero,
  and at most 1,000,000 either way.
  Errors (400 unless noted): `INVENTORY_ADJUSTMENT_LINES_REQUIRED`, `INVENTORY_ADJUSTMENT_TOO_MANY_LINES` (> 100),
  `INVENTORY_ADJUSTMENT_DUPLICATE_ITEM`, `INVENTORY_ADJUSTMENT_QTY_INVALID`, `INVENTORY_ADJUSTMENT_COST_INVALID`,
  `INVENTORY_ADJUSTMENT_COST_REQUIRED`, `ADJUSTMENT_ACCOUNT_NOT_FOUND`, `ITEM_NOT_FOUND`,
  `ITEM_SHOULD_BE_INVENTORY_TYPE`, 422 `INVENTORY_QTY_BELOW_ZERO` (payload per line: `item_id`,
  `quantity_on_hand`, `quantity_change`, `quantity_available`, `date`), plus the A1 closing-date errors
  (`CLOSING_DATE_WARNING` / `CLOSING_DATE_PASSWORD_REQUIRED` 400, `CLOSING_DATE_PASSWORD_INVALID` 403; the
  `x-closing-date-acknowledge` / `x-closing-date-password` headers override, as on every other write).
- `POST /api/ob/form-styles/preview` `{ resource, attributes }` → `text/html` (`Content-Security-Policy:
script-src 'none'`). `resource` is one of `SaleInvoice`, `SaleEstimate`, `SaleReceipt`, `CreditNote`,
  `PaymentReceive`, else 400 `FORM_STYLE_RESOURCE_INVALID`. More than 64 attributes, or a key or string value
  longer than 500 characters, is 400 `FORM_STYLE_ATTRIBUTES_TOO_LARGE`. Only style keys are used: `primary_color`,
  `secondary_color`, `company_logo_key`, `show_*` (booleans) and `*_label` (strings) that the resource defaults
  know; others are dropped, strings are HTML-sanitized. Permission: view ability of the form type (e.g. SaleInvoice
  View), else 403. `company_logo_key` is used only when it is the organization logo or the logo of a saved style
  and its stored document is an image; otherwise it is ignored. So a freshly uploaded logo shows in the preview
  once the style is saved (the web can show the uploaded file locally until then).
- Read, list and void stay on the upstream/A1 endpoints (`GET /api/inventory-adjustments[/:id]`,
  `POST /api/inventory-adjustments/:id/void`).
