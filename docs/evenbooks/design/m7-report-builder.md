# M7.4d Custom report builder

Gap row R2 (custom report builder; "save" shipped in C3). Spec: UX_PARITY_SPEC §6.1 (Custom reports tab, builder)
and §6.3 (saving and sharing). Full design: `bookkeeping-platform/design-drafts/m7-item4.md`, section M7.4d.

## Problem

A switching user builds their own report: pick a data source, columns, filters, grouping with subtotals, sort and an
optional pivot, preview it, save it into a group, share it or keep it private, export it, and drill from a row to the
form behind it. Report definitions never change the books (AR1).

## Data model

Tenant migration `20261224150000_ob_report_builder`:

- `ob_report_groups` (`id`, `name` unique, `created_by`, timestamps).
- `ob_saved_reports` gains `group_id` (FK, `ON DELETE SET NULL`), `shared` (bool, default true so every C3 row
  keeps its org-wide visibility) and `spec_version`.
- Builder reports are saved reports with `report_type = 'custom'` and `options = { spec }` (16 KB cap from C3).

## Spec (whitelist AST, `ob/Reports/builder/spec.ts`)

```json
{
  "source": "transactions",
  "columns": ["date", "account", "amount"],
  "filters": [{ "field": "account_type", "op": "in", "value": ["income"] }],
  "groupBy": ["account"],
  "sort": [{ "field": "date", "direction": "asc" }],
  "pivot": null,
  "detail": true,
  "basis": "accrual",
  "dateRange": {
    "preset": "this_year",
    "from": "2026-01-01",
    "to": "2026-12-31"
  }
}
```

- Sources: `transactions` (ledger lines through the C3 `LedgerRowsReader`), `customers`, `vendors`, `items`.
- Field keys come only from the source catalogue (`catalogue.ts`); custom fields are appended as `cf_<id>`
  (transactions: values on the line's document, `entity_type = reference_type`; lists: the record's own values).
- Operators: `eq neq in contains gte lte between is_empty not_empty`, restricted per field kind. Values are
  type-checked (ids, choices, dates, plain decimals, text ≤ 100 chars without control characters).
- Unknown keys, fields or operators are refused, never ignored: `REPORT_FIELD_UNKNOWN` (field) and
  `REPORT_SPEC_INVALID` (everything else).
- Limits: 50,000 rows, 20 s statement timeout (Knex `timeout(..., { cancel: true })`), 2 group levels, 25 pivot
  columns, 30 columns, 20 filters, 500 values per list. Over a limit: `REPORT_TOO_LARGE` (400).
- `dateRange.preset` is kept for the web and M7.4e; the server reads only `from`/`to`.

## Compilation (`compile.ts`)

Filters on stored columns compile to Knex where clauses with bound values (account/account type resolve to account
ids including sub-accounts; class/location and custom fields are `EXISTS` subqueries). Computed fields (Name, Num,
Amount, Net, Month) are filtered in code after the read, as C3 does for the transaction contact; the read window is
then 4 × 50,000 lines and the cap is applied after filtering. Grouping, subtotals, sort and pivots run in code on
bigint milli amounts, rounded once per cell (`aggregate.ts`).

## API

| Method     | Path                                    | Notes                                                                                             |
| ---------- | --------------------------------------- | ------------------------------------------------------------------------------------------------- |
| GET        | `/api/ob/reports/custom/fields?source=` | catalogue: key, label, type, filterKind, groupable, aggregations, options                         |
| POST       | `/api/ob/reports/custom/validate`       | `{ spec }` → `{ valid, spec }` or 400                                                             |
| POST       | `/api/ob/reports/custom/run`            | `{ spec }` → report rows; `Accept: application/pdf`, `application/xlsx`, `application/csv` export |
| GET/POST   | `/api/ob/report-groups`                 | list / create (`REPORT_GROUP_NAME_TAKEN`)                                                         |
| PUT/DELETE | `/api/ob/report-groups/:id`             | rename / delete (creator or admin; reports stay, ungrouped)                                       |
| …          | `/api/ob/saved-reports`                 | now accepts `group_id`, `shared`; `custom` specs are validated and stored with `spec_version`     |

Permissions: run and fields need the source's ability (transactions = `read-general-ledger` like Transaction Detail;
customers/vendors/items = their `View`). Saving = `manage-saved-reports`. Custom field values follow M7.4a: a `cf_*` field is offered, accepted and
filled only for record types the caller may View (`canAccessValues`); otherwise it is `REPORT_FIELD_UNKNOWN`, and
custom-field filters never match values on unreadable record types. Spreadsheet/CSV exports prefix text cells that
start with `= + - @`, tab or CR with a quote (formula injection) and keep numbers numeric. A private report (`shared = false`) is listed
and readable only by its creator and admins; others get 404.

## Accounting

Read-only. Tie-outs (AR6): a builder report of `net` (debit − credit) grouped by account over the P&L account types
equals −(P&L net income) to the cent; debits = credits over all accounts for any period (trial balance activity);
filtering by a custom field with `not_empty` + `is_empty` partitions the total; pivot row totals and column totals
equal the grand total. The virtual B4 year-end rows (Retained Earnings roll) are not ledger lines and are not in
builder output.

## Tests

Jest: `spec.spec.ts` (validator), `compile.spec.ts` (Knex SQL snapshot, binding of hostile values),
`aggregate.spec.ts` (groups, partition, pivot totals, 25-column cap, export table), `builderPermissions.spec.ts`,
`SavedReports.service.spec.ts` (visibility, spec version). E2E: `test/ob-report-builder.e2e-spec.ts`. Invariants:
`m74d_builder_equals_pnl`, `m74d_builder_equals_tb_activity`, `m74d_custom_field_partition`, `m74d_pivot_totals`.
Web: vitest for spec ↔ UI state, column order and filter chips; Playwright `e2e/report-builder.spec.ts`.

## Upstream files

None. The builder lives in `ob/Reports/builder/` and is registered by the Evenbooks `ObReportsModule`.
