# M1 web: QuickBooks Online CSV import screens (+ two server security follow-ups)

Roadmap Milestone 6, row M1 (web for the CSV fallback). Team Ops. Engine design: `m1-csv-import.md`; engine code
`packages/server/src/modules/ob/Migration/`. Branch from **`origin/main`** (local `main` is behind it: tie-out #32
and `ob/common/boundedSheet.ts` #30 are only on `origin/main`), e.g. `ws/m1-import-web`.

## Problem

The engine can dry-run and commit QuickBooks Online CSV/Excel exports (`POST /api/ob/migration/qbo/:resource/dry-run`
and `/commit`), but there is no screen. Gear → Tools → "Import data" still points at an unbuilt `/import` page.
A switching user needs a guided, ordered import with a clear preview of what will happen to every row.

## How QuickBooks Online behaves (`UX_PARITY_SPEC.md`, "Bulk import")

Gear → Import data lists data types; the user picks one, uploads a file, sees fields mapped and a preview grid with
problem rows flagged, then imports and gets a count. We keep that shape (pick → upload → check → import → summary)
in our own words. No QuickBooks sentences, help text or labels are copied; field names and accounting terms are fine.
Column mapping is automatic (engine aliases), so our "check" step shows the detected mapping read-only.

## Ownership and file split (binding, agreed with Team Core)

| File                                                  | Change                                                                       |
| ----------------------------------------------------- | ---------------------------------------------------------------------------- |
| `src/features/import/*`                               | **new**, all Ops screens, logic, types, queries, sample mocks                |
| `src/data/engine/qboImport.ts` (+ `.test.ts`)         | **new**, engine client for `/api/ob/migration/qbo/*`                         |
| `src/data/engine/http.ts`                             | one contiguous block appended to `ObPath` (2 paths)                          |
| `src/router.tsx`                                      | one contiguous appended block: `/migration`, `/migration/$resource`          |
| `src/app/GearMenu.tsx`                                | one-line edit: "Import data" `to: '/import'` → `'/migration'` (flag to Core) |
| `source.ts`, `queries.ts`, `types.ts`, `mocks/api.ts` | untouched (at most single export lines; none planned)                        |
| `lib/permissions.ts`                                  | read-only (use `useCan`/`can`)                                               |

Core owns `/migration/opening-balances` (M2 wizard). Ops only renders a link card to it.

## Screens and flow

**1. Hub `/migration`, "Import data"** (`ImportHubPage.tsx`). Intro line in our words ("Bring your lists and open
balances over from QuickBooks Online. Import in the order below; each step can be re-run safely."). An ordered list
of `ImportStepCard`s:

1. Chart of accounts (`accounts`) 2. Customers (`customers`) 3. Vendors (`vendors`) 4. Products and services
   (`items`) 5. Open invoices (`invoices`) 6. Unpaid bills (`bills`) 7. Opening balances → link to
   `/migration/opening-balances` (Core).

Each card: step number, title, which QuickBooks export to use (report/list name only, e.g. "Account List",
"Open Invoices"), a status badge from this browser session (`Not started` / `Checked` / `Imported N`), and a
"Start" button. Cards the role cannot use are shown disabled with a reason ("Your role can't add customers").
Order is advice, not enforced: the engine reports missing parents/accounts as row errors. A note under step 5/6:
"Open invoices and bills post against Opening Balance Equity; set the conversion date first." Sample sessions show
the "Sample data" marker and use the mock (see Data).

**2. Import wizard `/migration/$resource`** (`ImportWizardPage.tsx`), a 3-step stepper (`ImportStepper`):

- **Upload** (`UploadStep.tsx`): file input (`.csv,.xlsx,.xls`, drop zone), client pre-check of size ≤ 10 MB;
  conversion date (date input, required for invoices/bills, optional otherwise; prefilled from
  `q.tieOutContext()` `conversionDate` when present); an "Advanced" disclosure with `source` (default `qbo-csv`,
  validated client-side with the same `^qbo(-[a-z0-9._-]{1,96})?$` rule). "Check file" runs the dry run.
- **Check** (`CheckStep.tsx`): summary tiles (rows found / ready / with errors / with warnings; create / update /
  link counts); `ColumnMapTable` (our field label ↔ header found in the file; missing required columns are an
  error state that blocks import); `PreviewTable` (reuses `data-table`): Row #, key, action badge
  (`New` / `Update` / `Link existing`), main data columns per resource, and an issues cell. Filter tabs: All /
  Errors / Warnings. Errors are red with an icon + text (never colour only); warnings amber. Buttons: "Back",
  "Import N rows" (disabled when any error unless "Skip rows with errors" is ticked, which maps to `skip_invalid`),
  and "Download issues (CSV)" built client-side from the dry-run rows.
- **Summary** (`SummaryStep.tsx`): created / updated / linked / skipped / failed counts, a table of failed rows with
  the message, "Import again" (same file is idempotent; say so), "Next: <next step>" and "Back to Import data".
  Invalidates list queries for the resource (`['customers']`, `['accounts']`, ...).

Commit `400 IMPORT_VALIDATION_FAILED` (rows changed between check and import) returns to Check with the fresh rows.
A commit that times out or fails mid-way shows: "Some rows may already be saved. Re-running the same file is safe."

## Components per file (`src/features/import/`)

| File                                                       | Contents                                                                                                                                                                                |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ImportHubPage.tsx`                                        | hub, step cards, opening-balances link card, sample marker                                                                                                                              |
| `ImportStepCard.tsx`                                       | one card (title, export hint, status badge, gated Start)                                                                                                                                |
| `ImportWizardPage.tsx`                                     | route component, validates `$resource`, holds wizard state (`useReducer`)                                                                                                               |
| `ImportStepper.tsx`                                        | step header (Upload / Check / Import), `aria-current="step"`                                                                                                                            |
| `UploadStep.tsx`, `CheckStep.tsx`, `SummaryStep.tsx`       | the three steps                                                                                                                                                                         |
| `ColumnMapTable.tsx`, `PreviewTable.tsx`, `IssuesCell.tsx` | check-step pieces                                                                                                                                                                       |
| `import-logic.ts` (+ test)                                 | `IMPORT_STEPS` (order, resource, labels, export hint, columns), `importAbilities(can)`, `summarise(plan)`, `canCommit(plan, skip)`, `issuesCsv(plan)`, `validateSource()`, `nextStep()` |
| `messages.ts` (+ test)                                     | error code → message table, `rowErrorText(err)`, `fileErrorText(ApiError)`                                                                                                              |
| `types.ts`                                                 | `QboResource`, `QboPlan`, `QboPlanRow`, `RowIssue`, `QboCommitResult`, `ImportInput`                                                                                                    |
| `queries.ts`                                               | `importKeys`, `useDryRun()` / `useCommit()` mutations (TanStack), picks engine vs mock                                                                                                  |
| `mocks.ts` (+ fixtures)                                    | sample-session dry-run/commit returning canned plans per resource (invented names)                                                                                                      |
| `use-import-abilities.ts`                                  | `importAbilities(useCan())` (pattern of `features/sales-tax/use-sales-tax-abilities.ts`)                                                                                                |
| `Import.test.tsx`                                          | component tests                                                                                                                                                                         |

Reuse: `Button`, `Card/CardHeader/Badge` (`misc`), `Input/Label`, `Dialog`, `Tabs`, `Checkbox`, `data-table`,
`FormAlert/LoadError/Loading`, toasts, `formatDate`, `<Money>`. No new tokens expected.

## Data module API (`src/data/engine/qboImport.ts`)

Engine-only like `tieOut.ts` (own `call()` so the error `payload` survives; `request()` drops it). Wire is
snake_case in, camelised out. Amounts in `data` stay engine strings/numbers for display only (no arithmetic).

```ts
export type QboResource = 'accounts' | 'customers' | 'vendors' | 'items' | 'invoices' | 'bills';
export interface ImportInput { file: File; conversionDate?: string; source?: string; skipInvalid?: boolean }
export function importFormFields(i: Omit<ImportInput, 'file'>): Record<string, string>; // pure, tested
export const qboImportApi = {
  dryRun(resource: QboResource, input: ImportInput): Promise<QboPlan>,   // POST .../qbo/{resource}/dry-run
  commit(resource: QboResource, input: ImportInput): Promise<QboCommitResult>, // POST .../qbo/{resource}/commit
};
export class QboImportError extends ApiError { code: string; payload: unknown } // payload = plan on 400 VALIDATION
```

`QboPlan = { resource, source, totalRows, validRows, errorRows, columns: Record<string,string>, rows: QboPlanRow[] }`,
`QboPlanRow = { row, key, action: 'create'|'update'|'match', entityId, errors: {code,message,field?}[],
warnings: string[], data }`. `QboCommitResult = { resource, source, totalRows, skipped, created, updated, matched,
failed, rows: { row, key, id, action, error? }[] }`. Multipart fields: `file`, `source`, `conversion_date`,
`skip_invalid` (`'true'` only when set). `ObPath` gets `'/api/ob/migration/qbo/{resource}/dry-run'` and `.../commit`.

## Permission gates (UI hides/disables; engine still enforces)

| Resource              | Check (dry run)                                                     | Import (commit)                                                   |
| --------------------- | ------------------------------------------------------------------- | ----------------------------------------------------------------- |
| accounts              | `Account` View + Create                                             | `Account` Create + Edit                                           |
| customers             | `Customer` View + Create                                            | `Customer` Create + Edit                                          |
| vendors               | `Vendor` View + Create                                              | `Vendor` Create + Edit                                            |
| items                 | `Item` View + Create                                                | `Item` Create + Edit                                              |
| invoices              | `SaleInvoice` View + Create                                         | `SaleInvoice` Create + Edit **and** `ManualJournal` Create + Edit |
| bills                 | `Bill` View + Create                                                | `Bill` Create + Edit **and** `ManualJournal` Create + Edit        |
| opening balances card | `ManualJournal` Create + Edit (link only; Core's page gates itself) |

No View + Create → card disabled. Without commit rights → user can check a file; Import button hidden with a reason.
While the role loads every check is false (no flash); an unreadable role allows all (engine decides). A `403` from
the engine shows "Your role doesn't allow this import."

## Error code → message (`messages.ts`)

File-level (response `errors[0].type`). Unknown codes fall back to the engine `message`, then a generic line.

| Code                                    | Message (ours)                                                                                                                                             |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `IMPORT_FILE_REQUIRED`                  | Choose a file to upload.                                                                                                                                   |
| `IMPORT_FILE_INVALID`                   | We couldn't read this file. Save it from QuickBooks Online as CSV or Excel and try again.                                                                  |
| `IMPORT_FILE_TOO_LARGE`                 | by `payload.limit`: bytes "larger than 10 MB", uncompressed "expands past 100 MB", rows "more than 50,000 rows; split it", columns "more than 200 columns" |
| `IMPORT_COLUMNS_MISSING`                | This file has no {missing} column. Check you exported the {export hint}.                                                                                   |
| `IMPORT_RESOURCE_UNKNOWN`               | That data type can't be imported.                                                                                                                          |
| `IMPORT_SOURCE_INVALID`                 | The import source must be "qbo" or start with "qbo-".                                                                                                      |
| `IMPORT_VALIDATION_FAILED`              | Some rows changed since you checked the file. Review them and import again.                                                                                |
| `CONVERSION_DATE_REQUIRED` / `_INVALID` | Enter a valid conversion date.                                                                                                                             |
| `OPENING_BALANCE_EQUITY_NOT_FOUND`      | The Opening Balance Equity account is missing. Import the chart of accounts first.                                                                         |

Row-level (`errors[].code`; shown with the column name when `field` is set): `NAME_REQUIRED` "Name is empty";
`NUMBER_REQUIRED` "No. is empty"; `DUPLICATE_ROW` "Appears more than once in this file"; `PARENT_NOT_FOUND`
"Parent {x} isn't in Evenbooks or earlier in the file"; `PARENT_INVALID` / `PARENT_TYPE_MISMATCH` "Parent can't be
used for this record"; `SUB_CUSTOMER_DEPTH_EXCEEDED` "Sub-customers go at most four levels deep";
`ACCOUNT_NOT_FOUND` "Account {x} not found; import the chart of accounts first"; `ACCOUNT_TYPE_UNKNOWN` /
`ACCOUNT_TYPE_INVALID` / `ACCOUNT_TYPE_CONFLICT` "Account type isn't recognised or clashes with the existing
account"; `ACCOUNT_NAME_INVALID` "Account names need at least 3 characters"; `ACCOUNT_CODE_INVALID` "Account
numbers are 3 to 6 characters"; `ACCOUNT_NAME_EXISTS` / `ACCOUNT_CODE_EXISTS` / `DUPLICATE_ACCOUNT` "Another
account already uses this name/number"; `TERMS_NOT_FOUND` "Terms not recognised"; `EMAIL_INVALID` "Email isn't
valid"; `CURRENCY_NOT_SUPPORTED` "Only the home currency can be imported"; `ITEM_TYPE_UNSUPPORTED` "Item type
can't be imported"; `INCOME_ACCOUNT_REQUIRED` / `EXPENSE_ACCOUNT_REQUIRED` "Needs an income/expense account";
`CUSTOMER_NOT_FOUND` / `CONTACT_REQUIRED` "Customer/vendor not found; import them first"; `INVOICE_NUMBER_EXISTS`
/ `BILL_NUMBER_EXISTS` / `DUPLICATE_NUMBER` "This number is already used by a document that wasn't imported";
`AMOUNT_INVALID` / `OPEN_BALANCE_INVALID` "Amount isn't a valid positive number"; `OPEN_BALANCE_EXCEEDS_AMOUNT`
"Open balance is more than the amount"; `DATE_INVALID` "Date isn't valid"; `DATE_AFTER_CONVERSION` "Dated after
the conversion date"; `UNSUPPORTED_TRANSACTION_TYPE` "Only invoices/bills are imported here; credits and payments
aren't"; commit `IMPORT_ROW_FAILED` / `PARENT_NOT_COMMITTED` "Couldn't be saved: {engine message}". Warnings are
engine strings, shown as-is. A test asserts every `'[A-Z_]+'` code thrown under `Migration/qbo/` has an entry.

## Server follow-up (a): bounded CSV parsing in `QboSheet.ts`

`readSheetMatrix` today hands CSV text to `XLSX.read(type:'string')`, which sniffs the format (a `.csv` starting
`ID;`, `<table`, `{\rt` ... is parsed as SYLK/HTML/RTF) and the separator, and only checks rows/columns after the
sheet is built. Change: for non-binary buffers call `readBoundedCsvSheet(buffer, { maxRows: MAX_SHEET_ROWS +
HEADER_SCAN_ROWS, maxColumns: MAX_SHEET_COLUMNS, maxHeaderBytes: 32 * 1024 })` (QuickBooks title rows sit above the
header, so the cap counts them; 32 KiB allows a 200-column header), then build the matrix from the returned
`worksheet` with the existing `sheet_to_json({ header: 1, raw: true, defval: '', blankrows: true })` so row numbers
stay file rows. Keep the `!fullref` row check after the read (in case `sheetRows` truncation counts blank lines).
Map `BoundedSheetError.reason`: `FORMAT_UNKNOWN` → `IMPORT_FILE_INVALID` ("The file could not be read as CSV or
Excel."); `TOO_MANY_ROWS` → `IMPORT_FILE_TOO_LARGE` (rows message, reported max = `MAX_SHEET_ROWS`);
`TOO_MANY_COLUMNS` → `IMPORT_FILE_TOO_LARGE` (columns message). Add `limit: 'bytes'|'uncompressed'|'rows'|'columns'`
to the `IMPORT_FILE_TOO_LARGE` payload (additive) so the web message is exact. `RangeError` (bad limits) stays a 500.
Excel path unchanged. **Known gap (documented in `m1-csv-import.md`):** XLSX is bounded by the 10 MB / 100 MB
inflate cap, `sheetRows` and the post-parse range check, not by a pre-parse cell cap.

Jest (`qbo/QboSheet.spec.ts`, new): SYLK/HTML/RTF/DIF-prefixed `.csv` → `IMPORT_FILE_INVALID`; 50,031 data rows →
`TOO_MANY_ROWS` mapped with `limit:'rows'`; 201 columns → `limit:'columns'`; `sep=;` hint and semicolon file parse
to the same rows; BOM + report title rows + grouped totals still parse (existing `QboParsing.spec.ts` fixtures must
pass unchanged); blank lines interleaved near the cap are either counted or refused, never silently truncated; all
six `scripts/evenbooks/fixtures/qbo/*.csv` give identical `readQboSheet` output before/after (snapshot).

## Server follow-up (b): reserve `qbo*` external-id sources

Migration confines itself to `^qbo(-…)?$` (`migrationSource`), but the generic A6 routes in
`ob/Integrations/Integrations.controller.ts` (`PUT external-ids`, `DELETE external-ids/:id`, `PUT
{customers,vendors,items,invoices,estimates}/upsert?source=`) accept any source. A caller with only integration
rights could link an arbitrary invoice into `qbo-csv`: a later migration commit would then **update** that record
(hijack), and M2's conversion-date conflict check (`OpeningBalancesService.conflicts`, which excludes transactions
linked under the migration source) would ignore it, letting an opening balance post over real activity.

Change (Evenbooks-owned files, no the git history line): add `isReservedSource(s)` = `/^qbo(-|$)/i` on the trimmed
value, exported from `ExternalIds.service.ts` next to `normaliseKey`; `migrationSource` keeps its stricter regex.
In the controller (HTTP boundary only, so `QboImportService`/`OpeningBalancesService` calls to the service are
unaffected) refuse with `400 EXTERNAL_SOURCE_RESERVED` ("Sources starting with qbo are reserved for QuickBooks
migration imports.") on: `setExternalId`, all five upsert routes, and `deleteExternalId` when the stored row's
source is reserved. List and lookup stay allowed (read-only). Case-insensitive on purpose even though the column is
`utf8_bin`, so `QBO-csv` look-alikes can't be created either.

Jest (`Integrations.controller.spec.ts`): each write route with `qbo`, `qbo-csv`, `QBO-x`, ` qbo-csv` → 400 and
service not called; `qboe` and `acme` allowed; delete of a reserved link → 400, of a normal link → OK; lookup of a
`qbo-csv` key → OK; `QboImportService.commit` still links under `qbo-csv` (existing spec). Live: curl
`PUT /api/integrations/customers/upsert?source=qbo-csv&external_id=X` → 400.

**Invariants:** neither change alters accounting behaviour (parsing bounds and an authz guard), so no new
`accounting_invariants.py` check; the existing `# --- M1/M2 ---` block must still pass. Optionally add one
negative assertion there (reserved-source upsert refused) since it protects the M2 conflict check.

## Test plan (web)

**Vitest** (`pnpm --filter @evenbooks/web test`): `import-logic.test.ts` (step order, abilities per table above incl.
ManualJournal for invoices/bills, `canCommit` with/without skip, summary counts, issues CSV escaping, source rule);
`messages.test.ts` (every file code, `limit` variants, fallback, code coverage list); `qboImport.test.ts` (stubbed
`fetch`: multipart field names snake_case, `skip_invalid` only when true, path per resource, camelised plan,
`QboImportError` keeps code + payload plan on 400); `Import.test.tsx` (hub disabled cards + reasons for a limited
role, opening-balances link href, wizard upload → check renders mapping/errors/tabs, Import disabled with errors and
enabled after ticking skip, summary counts, validation-failed returns to Check, sample marker in demo).

**E2E** (`packages/web/e2e/import.spec.ts`, live engine on :8088 via the stack): run the dev server on a free port in
**5220-5239**, e.g. `pnpm --filter @evenbooks/web dev --port 5221 --strictPort` and `WEB_BASE_URL=http://localhost:5221
pnpm --filter @evenbooks/web e2e import`. Fresh company (`session.ts` `newCompany`); Gear → Import data opens
`/migration`; import the six fixtures in order (accounts → bills, conversion date 2025-12-31): check → counts match
the fixture rows → import → summary; re-import customers: zero created, all updated/linked; upload a broken copy
(bad email row) → row error shown, Import blocked, skip → imports the rest; a `ID;`-prefixed `.csv` →
"couldn't read" message; opening-balances card links to `/migration/opening-balances`. Then via API: A/R equals the
open invoices total and A/P the unpaid bills total. Also run `python scripts/evenbooks/accounting_invariants.py
http://localhost:8088`, server Jest for both follow-ups, web `typecheck`, `lint`, `format:check`.

## Acceptance criteria

1. Gear → Tools → "Import data" opens `/migration` with seven ordered steps; step 7 links to Core's route.
2. Each resource runs upload → check → import → summary against the live engine; preview shows per-row action,
   errors and warnings, filterable; import is blocked on errors unless "skip rows with errors" is chosen.
3. Re-importing the same file creates no duplicates (summary shows 0 created).
4. Permission gates match the table; a View-only role can neither check nor import; ManualJournal is required for
   invoices/bills.
5. Every engine error code above maps to our own message; no QuickBooks sentence, label or help text is copied.
6. Only the agreed shared-file edits appear in the diff (`ObPath` block, `router.tsx` block, one GearMenu line).
7. CSV uploads go through `readBoundedCsvSheet`; format/row/column refusals return `IMPORT_FILE_INVALID` /
   `IMPORT_FILE_TOO_LARGE` with `limit`; the XLSX gap is documented.
8. Generic A6 write routes refuse `qbo*` sources (`EXTERNAL_SOURCE_RESERVED`); migration still works.
9. Vitest, server Jest, e2e (port 5220-5239, `--strictPort`) and the invariant script pass on a live stack;
   sample sessions show the marker and never call the engine.

## Known gaps

Manual column remapping (aliases only); history/transactions other than open items; progress for very large files
(single request); per-company import history (status badges are per browser session).
