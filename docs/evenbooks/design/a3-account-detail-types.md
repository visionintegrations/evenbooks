# A3: Account detail types and sub-accounts

Roadmap: A3 (GAP_ANALYSIS C2, P0). Status: implemented on `ws/a3-account-detail-types`.

## Problem

QuickBooks Online users classify every account by **Account type** and **Detail type**. The engine has 19 account
types and no detail type, so the chart of accounts screen, the account form and import mapping cannot show or keep
one. Sub-accounts exist in the engine (`parent_account_id`) but their report roll-up was not verified.

## QuickBooks Online behaviour (UX_PARITY_SPEC §4.4, §8)

- The account form has Account type, then Detail type (a list filtered by the account type), then "Make this a
  subaccount" + Parent account. The chart of accounts lists both columns, sub-accounts indented under the parent.
- Detail type is a sub-classification. It does not change posting or which statement section the account appears
  in; it is used for tax-line mapping and default lists.
- A sub-account has the same account type as its parent. Parent rows in reports include their sub-accounts' totals.

**Caveat (carried from the spec):** the detail-type list is based on the public QuickBooks accounting API's
`AccountSubType` values for US companies, shown with UI-style names. It is **unverified** against the current UI, and
Intuit does not publish a complete list. Only type names are reused; every description is our own wording.
Non-US detail types (VAT, GST) are out of scope.

## Data model

- Tenant migration `20261212130000_add_accounts_detail_type`: nullable `accounts.detail_type` varchar(64), indexed.
  It backfills existing accounts with the default detail type (see below). `down` drops the column.
- Tenant seed `20261212130000_seed_account_detail_types` runs after the core accounts seed for new organizations and
  applies the same backfill (seeds run once, after all migrations, so the migration alone never sees default accounts).
- Static catalogue in `modules/ob/AccountDetailTypes/AccountDetailTypes.catalogue.ts`. Keys are our own stable
  snake_case identifiers (`checking`, `undeposited_funds`, ...). Each entry has a label, a QuickBooks account-type
  group, our own one-line description, and the engine `account_type` keys it may be used with.
- Group → engine type mapping (spec §8): Bank ← cash + bank; A/R ← accounts-receivable; Other Current Assets ←
  inventory + other-current-asset; Fixed Assets ← fixed-asset; Other Assets ← non-current-asset; A/P ←
  accounts-payable; Credit Card ← credit-card; Other Current Liabilities ← tax-payable + other-current-liability;
  Long Term Liabilities ← long-term-liability + non-current-liability; Equity, Income, Other Income, Cost of Goods
  Sold, Expenses, Other Expense ← the engine type of the same name. Two cross-listings so the engine's default chart
  fits: `undeposited_funds` is also allowed on `cash` (the engine's Undeposited Funds is type `cash`), and
  `depreciation` is also allowed on `expense` (the engine's Depreciation Expense is type `expense`).
- Defaults: one per engine type (e.g. bank → `checking`, expense → `other_business_expenses`), with slug overrides
  for the engine's predefined accounts (e.g. `saving-bank-account` → `savings`, `retained-earnings` →
  `retained_earnings`, `rent` → `rent_or_lease_of_buildings`, equity `drawings` → `partner_distributions`). Slug
  overrides also apply to user-created accounts whose name slugifies to one of those slugs (e.g. a new bank account
  named "Saving Bank Account" defaults to `savings`), and only when the override fits the account type; otherwise
  the type default applies (the engine seeds `owner-drawings` as a liability, so it keeps the liability default).
- An empty string `detailType` is treated as absent (the default applies), on create and edit.

## API

- `POST /accounts` and `PUT /accounts/:id` accept optional `detailType` (two-line DTO edits). Response bodies already
  carry every column, so `detail_type` appears in `GET /accounts` and `GET /accounts/:id`.
- Validation in `ob/` through account events (`suppressErrors: false`): `onAccountCreating` and `onAccountEditing`
  reject an unknown key (`ACCOUNT_DETAIL_TYPE_NOT_FOUND`, 400) or one not allowed for the account type
  (`ACCOUNT_DETAIL_TYPE_NOT_ALLOWED`, 400). On edit, an explicit `null` becomes the default. The engine forbids
  changing an account's type, so an assigned detail type can never become invalid.
- Defaults on create come from a `$beforeInsert` hook on the `Account` model, so every insert path gets one: the API,
  import, and the system accounts the engine creates on demand (`findOrCreateTaxPayable` etc. insert directly).
  Seeds insert with raw knex, hence the seed backfill.
- `GET /ob/account-detail-types[?account_type=bank]`: catalogue (key, label, group, description, account_types,
  is_default_for), filtered by engine type when given.
- `PUT /ob/accounts/:id/detail-type` `{ "detailType": "savings" }`: assign a detail type to an existing account
  without resending the whole account form (null resets it to the default).

## Accounting entries

None. Detail types never change postings, statement sections or balances; the engine keeps using `account_type`.
Sub-account roll-up is the engine's: the balance sheet and P&L total each parent row over the parent and all its
descendants (`getAccountsIdsIncludingChildren`), section totals sum top-level rows only, and the trial balance lists
each account's own balance. Worked example used by the invariants: expense parent "Vehicle" with child "Vehicle:Fuel";
an expense of 40.00 paid from bank to Fuel posts Dr Vehicle:Fuel 40.00 / Cr Bank 40.00. The P&L shows Vehicle = 40.00
(Fuel's 40.00 rolled up), Expenses section rises by exactly 40.00 (no double count) and the trial balance still ties.

## Edge cases

- Accounts with `detail_type` NULL (only possible from raw SQL inserts) are valid; the assign endpoint fixes them.
- Sub-accounts may have a different detail type from the parent (QuickBooks allows this); the engine already
  enforces same account type and max depth.
- Import (`AccountsImportable`) goes through `createAccount`, so imported rows get validated/defaulted the same way.

## Test plan

- Jest: catalogue integrity (unique keys, every engine type has a valid default, every default/system account gets a
  valid detail type), validation (unknown / disallowed / allowed / empty), subscriber, backfill plan, model hook.
- Invariants (`# --- A3 ---`): every seeded account has a detail type valid for its type; create with an explicit
  detail type; reject a mismatched one; assign via the ob endpoint; sub-account roll-up in P&L and trial balance.

## Upstream files touched

`Accounts/CreateAccount.dto.ts`, `Accounts/EditAccount.dto.ts` (optional `detailType` field),
`Accounts/models/Account.model.ts` (`detailType` field + `$beforeInsert` default), `App/App.module.ts` (register
`AccountDetailTypesModule`). New migration and seed files are additions, not edits.
