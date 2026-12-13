# A6 Platform: global search and integration API

Gap rows: [X2] global search, [X1] integration API (`GAP_ANALYSIS.md`).

## Problem

- There is no search endpoint (`GET /api/search` is 404). The upstream `modules/Search/` is an unused model plugin.
- External systems (an operations portal, a shop, a CRM) cannot keep a stable link between their record and ours,
  and cannot safely retry creates. `Idempotency-Key` works on 9 create routes, but not on customer, vendor, item
  or estimate create.

## How QuickBooks Online behaves

`UX_PARITY_SPEC.md` (top bar, "Search"): one global search box across customers, vendors and transactions, matching
by number, amount, date and name, with typed results. The API side has no QuickBooks equivalent we copy. QuickBooks
integrations keep their own ID map; we offer one built in.

## Search

`GET /api/search?q=<text>&types=<csv>&limit=<n>` (pure read, tenant-scoped through the normal guard chain).

- 14 types (the brief's "payments" is split into payments received and bill payments, plus A5 bank deposits):
  `customer, vendor, item, account, invoice, bill, estimate, receipt, payment_received, bill_payment, expense,
credit_note, manual_journal, bank_deposit`. Soft-deleted bank deposits are excluded (subject: Cashflow). Omit `types` to search every type. At most 3 type queries run at once (the tenant pool has 7 connections).
- Permission-aware: a type is searched only when the caller's role `can('View', <subject>)`. The subject is the same
  one the engine's list route for that type checks. Types the caller cannot view are skipped and listed in
  `skipped_types`. No type-level permission is needed to call the endpoint itself.
- Matching (case-insensitive `LIKE`, with `%`/`_` escaped):
  - Contacts: display name, company name, email.
  - Items: name, SKU (`code`).
  - Accounts: name, code.
  - Documents: number, reference, and the contact's display name.
  - Amount: if `q` parses as a number (`$1,234.50` is accepted), documents and contacts whose amount (or balance)
    equals it to the cent also match.
- Ranking: exact number/name 100, prefix 75, contains 50, amount 40; ties go to the newer date, then the higher id.
  Each type fetches at most `limit` candidates; results are merged, ranked and cut to `limit`.
- `q`: 1-100 chars after trimming. `limit`: default 20, max 50.
- Result: `{ type, id, title, subtitle, amount, date, matched_on, score }`. Response:
  `{ query, results, searched_types, skipped_types }`.

## Integration API

### Data model (tenant migration `ob_external_ids`)

| column        | type               | notes                                                          |
| ------------- | ------------------ | -------------------------------------------------------------- |
| `id`          | increments         |                                                                |
| `entity_type` | string(40)         | one of the search types above                                  |
| `entity_id`   | int unsigned, null | the linked record; NULL while an upsert's claim is unfilled    |
| `claimed_at`  | datetime, null     | when the claim was taken (stale after 60 s)                    |
| `claim_token` | string(36), null   | the claim owner's token, for conditional fill/takeover/release |
| `source`      | string(100)        | the external system, e.g. `shop`                               |
| `external_id` | string(255)        | the record's id in that system                                 |
| timestamps    |                    |                                                                |

Unique `(entity_type, source, external_id)`: one external id maps to one record. Unique
`(entity_type, entity_id, source)`: one record has at most one id per source. The tenant DB is per organization, so
"unique per tenant" is implicit.

### Endpoints (`/api/integrations`)

| Method   | Path                                                                                                   | Permission (per `entity_type`) |
| -------- | ------------------------------------------------------------------------------------------------------ | ------------------------------ |
| `PUT`    | `/external-ids` `{entity_type, entity_id, source, external_id}`                                        | Edit                           |
| `GET`    | `/external-ids?entity_type=&entity_id=`                                                                | View                           |
| `GET`    | `/external-ids/lookup?entity_type=&source=&external_id=`                                               | View                           |
| `DELETE` | `/external-ids/:id`                                                                                    | Edit                           |
| `PUT`    | `/{customers,vendors,items,invoices,estimates}/upsert?source=&external_id=` (body = engine create DTO) | Create and Edit                |

- Set: idempotent. It replaces that record's id for the source. If the external id already maps to another record,
  it fails with `400 EXTERNAL_ID_TAKEN`. Unknown records fail with `404 ENTITY_NOT_FOUND`.
- Upsert (claim-row protocol). No request waits on a row lock, and no transaction is held around the engine call,
  because the engine validates on pooled connections before it opens its own transaction (an outer transaction or
  a pre-lock starved the 7-connection tenant pool, seen live with 8-10 parallel upserts).

  1. If the key's row links a live record, run the engine's edit with the body (re-validated as the edit DTO, from
     a copy taken before any create attempt).
  2. If there is no row, insert a claim (`entity_id` NULL, `claimed_at`, `claim_token`) in its own committed
     statement. The winner runs the engine's create. A subscriber on the type's `onCreated` event fills the claim
     inside the engine's create transaction, so after-commit hooks (webhooks, ledger sink) see an ordinary
     top-level commit. A failed create releases the claim (best effort, in a `finally`).
  3. Losers get the duplicate key at once. They poll the row with backoff (about 10 s, no transaction), then edit
     the winner's record. If the claim is still unfilled, they return `409 EXTERNAL_ID_PENDING` (retryable).
  4. An unfilled claim older than 60 s belongs to a crashed request. It is taken over atomically with a
     conditional `UPDATE` (matching `claim_token`). A create whose claim was taken over fails its fill, is rolled
     back, and the upsert re-resolves. A link to a deleted record is replaced. Deadlocks and duplicates re-resolve
     (up to 2 retries).

  5. Engine creates and edits issued by upserts pass through a per-organization, in-process gate of 3
     (`UpsertGate.ts`). The claim is taken only after a gate slot is held, so queueing never ages a claim toward
     the stale window. A request queued over 30 s gets a retryable `503 UPSERT_BUSY`, and idle organizations are
     evicted from the gate map. Why: an engine create or edit can need two pooled connections, and a burst of one
     key otherwise becomes many parallel edits of one row that wait on each other's row lock while holding
     connections (seen live: 20 parallel upserts wedged the pool). Waiting at the gate holds no connection. With
     several server replicas the cap is per replica.
  6. The claim is always released in a `finally` (the delete matches only an unfilled claim with our token), so a
     fill undone by a rolled-back engine transaction cannot leave the key blocked.

  Response: `{ entity_type, id, created, source, external_id }`. Every read path (lookup, list, `DELETE
/external-ids/:id`, delete cleanup) ignores rows with NULL `entity_id`. Setting an id on a freshly claimed key
  returns `409 EXTERNAL_ID_PENDING`. The `(entity_type, entity_id, source)` unique key allows many NULL claims at
  once (MySQL permits repeated NULLs); the invariants exercise 10 concurrent claims.

- `source` and `external_id` use the `utf8_bin` collation, so ids that differ only in case (for example 15-character
  CRM ids) are different keys. Tenant DBs default to `utf8_general_ci`.
- Upserts are idempotent by external id, so the upsert routes do **not** honour `Idempotency-Key`: the header is
  ignored, and a repeated call edits the same record. Running the create inside the idempotency transaction would
  need a savepoint, and the engine's after-commit hooks fire on savepoint release, before the outer commit.
- A link whose record was deleted is replaced. Delete events of the 13 engine types remove their links (soft-deleted bank deposits count as gone, so their
  links are treated as stale and replaced) in the
  delete's transaction.
- `Idempotency-Key` is extended to `POST /customers`, `/vendors`, `/items`, `/sale-estimates` (invoices already had it).

## Accounting entries

There are no new entry types. An upsert that creates an invoice posts exactly what `POST /sale-invoices` posts:
Dr A/R, Cr income. An upsert that edits an invoice goes through the engine's edit, which reverses and re-posts.

Worked example: upserting invoice `shop/9001` for 1 x 100.00 posts Dr A/R 100, Cr Sales 100. Upserting the same key
again with 2 x 100.00 edits the invoice, so the GL holds Dr A/R 200, Cr Sales 200 (not 300). Repeating the
first request unchanged edits the invoice to the same values and posts no net change.

## Edge cases

- Empty or whitespace `q` gives 400. LIKE wildcards in `q` are matched literally.
- An external id longer than 255 chars, or a source over 100 chars, gives 400.
- Upsert of an invoice that has payments: the engine's edit rules apply (for example, it cannot drop below the paid
  amount).
- An upsert create that fails validation is rolled back by the engine, so no link is written.

## Test plan

- Jest: search helpers (amount parsing, LIKE escaping, scoring, type parsing), permission filtering, result
  ranking; external-id validation; upsert claim protocol (claim/fill, release on failure, loser wait then edit, 409 pending, stale takeover and lost
  takeover race, claim lost mid-create, deadlock retry, DTO copy).
- Invariants script: search finds the seeded invoice by number and amount, and the customer by name; upsert twice
  yields one customer and one invoice (and the GL reflects only the edit); 10 and 20 parallel upserts of one key yield one record with no 504 (three
  rounds); 10 parallel distinct keys yield 10 records; ids differing only by case yield two records; external-id lookup round-trip; an
  `Idempotency-Key` replay on customer create returns the same id and creates one record; trial balance still
  balances.

## Upstream files touched

- `App/App.module.ts`: register `ObSearchModule`, `ObIntegrationsModule`.
- `Customers/Customers.controller.ts`, `Vendors/Vendors.controller.ts`, `Items/Item.controller.ts`,
  `SaleEstimates/SaleEstimates.controller.ts`: `@Idempotent()` and pass the idempotency transaction.
- `Customers/CustomersApplication.service.ts`, `Items/ItemsApplication.service.ts`,
  `SaleEstimates/SaleEstimates.application.ts`: forward `trx`.
- `Customers`, `Vendors`, `Items`, `SaleInvoices`, `SaleEstimates` modules: export their application service.
