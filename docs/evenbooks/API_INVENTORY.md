# Evenbooks engine: REST API inventory

_Written 2026-12-12 against `phase0/foundation` (upstream Bigcapital `e4ecd9f4a` + Evenbooks Phase 0). Audience: whoever builds
`packages/web` and the integration API on top of the engine._

**Sources.** Endpoint tables are generated from the committed OpenAPI document `shared/sdk-ts/openapi.json`
(377 paths, 491 operations, 552 schemas). Conventions, auth, errors and tenancy are read from the server code under
`packages/server/src` (paths below). Rows marked **[live]** were confirmed against a throwaway organization on the local stack
(`http://localhost:8088/api`, 2026-12-12) with a probe script modelled on `scripts/evenbooks/accounting_invariants.py`.

> **Read this first: the OpenAPI document is not the wire format.**
>
> 1. DTO property names in the spec are camelCase, but every JSON response is **snake_case** and requests accept either
>    (see [Casing](#casing)).
> 2. Many request DTOs mark every field `required` because they lack `@ApiPropertyOptional`. `CreateSaleEstimateDto`, for
>    example, lists `reference`, `note` and `sendToEmail` as required, yet the server accepts an estimate without them **[live]**.
>    Trust the class-validator decorators in `packages/server/src/modules/*/dtos/*.dto.ts`, not the spec's `required` lists.
> 3. Several array fields are typed `string[]` in the spec where the server expects objects (`entries` on estimates,
>    payments and bill payments; `categories` on expenses). Read the DTO class for the real shape.
> 4. "Not found" usually comes back as **HTTP 400** with a typed error such as `SALE_INVOICE_NOT_FOUND`, not the 404 the
>    spec documents **[live]**.
> 5. The AI assistant controllers are hidden from the spec (`@ApiExcludeController` in
>    `packages/server/src/modules/AiAssistant/AiAssistant.controller.ts` and `AiConversations.controller.ts`).

---

## 1. Cross-cutting conventions

### 1.1 Base URL, headers and auth

| Item                   | Value                                                                                                                                                                                                                                                                                                                                                                                                                          | Evidence                                                                                                                                                      |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Global prefix          | `/api` (Swagger UI at `/swagger` on the server port, not behind `/api`)                                                                                                                                                                                                                                                                                                                                                        | `packages/server/src/main.ts` (`app.setGlobalPrefix('/api')`, `SwaggerModule.setup('swagger', …)`)                                                            |
| User auth              | `authorization: Bearer <JWT>` from `POST /api/auth/signin` (`access_token`). JWT lifetime is 1 day, or 30 days with `rememberMe`                                                                                                                                                                                                                                                                                               | `modules/Auth/commands/AuthSignin.service.ts:186`                                                                                                             |
| Organization selector  | `organization-id: <organization_id string>` is **required** on every tenant route for JWT callers. The guard checks the user is a member (`user_tenants`). Missing → `401 {"message":"Organization ID is required."}` **[live]**                                                                                                                                                                                               | `modules/Tenancy/TenancyGlobal.guard.ts`                                                                                                                      |
| API keys               | `authorization: Bearer bc_…` (prefix `bc_`, stored as a SHA-256 hash). An API key is bound to one organization, so **no `organization-id` header is needed** **[live]**. Create with `POST /api/api-keys/generate`; the plain key is returned once                                                                                                                                                                             | `modules/Auth/Auth.constants.ts:28`, `modules/Auth/Auth.utils.ts` (`getAuthApiKey`, `hashApiKey`), `modules/Auth/api-key/MixedAuth.guard.ts`                  |
| Global guard chain     | `MixedAuthGuard` (JWT or API key) → `EnsureUserVerifiedGuard` → `TwoFactorEnforcementGuard` → `TenancyGlobalGuard` → `EnsureTenantIsInitializedGuard` → `EnsureTenantIsSeededGuard` → `TenancyInitializeModelsGuard` → `SubscriptionAccessGuard` → `ThrottlerGuard`                                                                                                                                                            | `modules/Auth/Auth.module.ts:170-185`, `modules/Tenancy/Tenancy.module.ts`, `modules/Subscription/Subscription.module.ts:67`, `modules/App/App.module.ts:295` |
| Public routes          | Decorated `@PublicRoute()`: auth, invite accept/check, payment links, the bank-feed and card-payment webhooks, `system_db`                                                                                                                                                                                                                                                                                                     | `grep -rl "PublicRoute()" packages/server/src/modules`                                                                                                        |
| Tenant-agnostic routes | `@TenantAgnosticRoute()` skips the `organization-id` check (auth account, workspaces, two-factor, dashboard boot)                                                                                                                                                                                                                                                                                                              | `modules/Tenancy/TenancyGlobal.guard.ts`                                                                                                                      |
| Subscription gate      | Only enforced on the vendor's hosted cloud (`cloud.hostedOnCloud`). Self-hosted installs pass                                                                                                                                                                                                                                                                                                                                  | `modules/Subscription/access/SubscriptionAccess.service.ts` and its spec                                                                                      |
| Rate limits            | Global 300 req / 60 s, auth routes 30 req / 60 s (env `THROTTLE_*`)                                                                                                                                                                                                                                                                                                                                                            | `packages/server/src/common/config/throttle.ts`                                                                                                               |
| Feature flags          | Per-organization settings in group `features`: `branches`, `warehouses`, `landed_cost`, `tracking_categories`, `recurring_journals`, `batch_tracking` default **off**; `sales_tax`, `budgeting` default on. Toggle with `PUT /api/settings` `{"options":[{"group":"features","key":"tracking_categories","value":true}]}` **[live]**. Branches and warehouses also have `POST /branches/activate`, `POST /warehouses/activate` | `modules/Features/FeaturesConfigure.ts`, `modules/Features/FeaturesSettingsDriver.ts`                                                                         |
| Permissions            | Role abilities per subject (25 subjects: Item, SaleInvoice, Bill, Report, AuditLog, Budget, …). Seeded roles are `admin` and `staff`. `GET /api/dashboard/boot` returns the caller's abilities and enabled features                                                                                                                                                                                                            | `modules/Roles/Roles.types.ts`, `database/tenant/seeds/core/20210810121909_seed_roles.ts`                                                                     |

### 1.2 Casing

`SerializeInterceptor` runs globally: request `body` and `query` keys are converted **snake_case → camelCase**, and every
response is converted **camelCase → snake_case** (`packages/server/src/common/interceptors/serialize.interceptor.ts`). So a
client may send `{"customerId": 1}` or `{"customer_id": 1}`, and always receives `customer_id`. Query strings follow the same
rule (`?page_size=5` and `?pageSize=5` both work). `ValidationPipe` runs with `whitelist: true`, so **unknown properties are
silently dropped** rather than rejected (`common/pipes/ClassValidation.pipe.ts`). Example: `trackingCategories` on an invoice
line is accepted and discarded **[live]**.

The generated SDK ships a matching helper (`shared/sdk-ts/src/utils/case-transform`).

### 1.3 Lists: pagination, filtering, sorting

| Concern     | Convention                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Evidence                                                                                                                 |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Query DTO   | `page` (1-based), `pageSize`, `columnSortBy`, `sortOrder` (`asc`/`desc`), `searchKeyword`, `viewSlug`, `customViewId`, `filterRoles[]` or `stringifiedFilterRoles` (JSON string). Tables below show "list std" where an endpoint takes all of these                                                                                                                                                                                                                                 | `modules/DynamicListing/dtos/DynamicFilterQuery.dto.ts`                                                                  |
| Filter role | `{ fieldKey, comparator, value, condition ('and'/'or'), index }`. Filterable field keys and comparators per resource come from the model's `*.meta.ts` and from `GET /api/resources/{resourceModel}/meta`                                                                                                                                                                                                                                                                           | `modules/DynamicListing/DynamicFilter/DynamicFilter.types.ts:15`, e.g. `modules/SaleInvoices/models/SaleInvoice.meta.ts` |
| Defaults    | Usually `page=1`, `pageSize=12`, sort `created_at desc`                                                                                                                                                                                                                                                                                                                                                                                                                             | `modules/SaleInvoices/queries/GetSaleInvoices.ts:30-36`                                                                  |
| Envelope    | `{ "data": [...], "pagination": {"total","page","page_size"}, "filter_meta": {...} }` **[live]** for customers, invoices and most transaction lists. **Exceptions:** `GET /accounts` returns `{ "accounts": [...], "filter_meta" }` with no pagination (it is a tree with `children`) **[live]**; some lists return a bare array (`/branches`, `/warehouses`, `/tax-rates`, `/roles`, `/tracking-categories`); `/users` and `/webhooks` use `page_size`/`page` and their own shapes | `packages/server/src/models/Model.ts:5-36` (`pagination()`), `modules/Accounts`                                          |
| Views       | `GET /api/views/resource/{resourceModel}` lists predefined views (e.g. invoice "Overdue", "Paid") usable as `viewSlug`                                                                                                                                                                                                                                                                                                                                                              | `modules/Views/Views.controller.ts`                                                                                      |
| Search      | **No global search endpoint** (`GET /api/search` → 404 **[live]**; `modules/Search/` only holds a model plugin). Per-list `searchKeyword` and `GET /contacts/auto-complete` exist                                                                                                                                                                                                                                                                                                   | `modules/Search/SearchableMdel.ts`                                                                                       |

### 1.4 Response formats via `accept`

Reports, PDFs and exports switch format on the `accept` header (`packages/server/src/constants/accept-type.ts`):

| `accept`                              | Result                                                                           | Where                                                                     |
| ------------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `application/json`                    | Structured report (`{ data, query, meta }`) or entity JSON                       | all                                                                       |
| `application/json+table`              | Flattened `{ table: { columns, rows: [{ cells }] } }` ready to render **[live]** | reports                                                                   |
| `application/csv`, `application/xlsx` | File download                                                                    | reports, `GET /api/export?resource=…`                                     |
| `application/pdf`                     | PDF (rendered by the headless-browser PDF service, `modules/ChromiumlyTenancy`)  | reports, invoice/estimate/receipt/credit note/payment `GET /{id}`, export |
| `application/json+html`               | `{ htmlContent }` preview of the document template                               | invoice, estimate, receipt, credit note, payment received `GET /{id}`     |

### 1.5 Errors

| Source                                | HTTP                          | Body                                                                                                                                                             | Evidence                                                                  |
| ------------------------------------- | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Business rule (`ServiceError`)        | 400 by default (some 404/409) | `{ "errors": [ { "statusCode", "type": "SALE_INVOICE_NOT_FOUND", "message", "payload" } ] }` **[live]**                                                          | `common/filters/service-error.filter.ts`, `modules/Items/ServiceError.ts` |
| DTO validation                        | 400                           | Nest default: `{ "statusCode": 400, "error": "Bad Request", "message": [ class-validator `ValidationError`objects with`property`and`constraints` ] }` **[live]** | `common/pipes/ClassValidation.pipe.ts`                                    |
| Delete blocked by relations           | 409                           | `{ "errors": [ { "statusCode": 409, "type": "MODEL_HAS_RELATIONS", "message" } ] }`                                                                              | `common/filters/model-has-relations.filter.ts`                            |
| Auth / guards / other `HttpException` | 401/403/404/409               | Nest default `{ "statusCode", "message", "error" }`                                                                                                              | Nest core                                                                 |

Error `type` codes live in each module's `constants.ts` (`ERRORS = {…}`); the front end should map them to messages.
Note one oddity: calling a tenant route before the organization is built returns HTTP 401 with a body that says
`statusCode: 400`, `TENANT.DATABASE.NOT.INITALIZED` **[live]**.

### 1.6 Idempotency

| Item                  | Behaviour                                                                                                                                                                                                                                            | Evidence                                                                        |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Header                | `Idempotency-Key`: printable ASCII, no commas, ≤255 chars. Optional; without it the request runs normally                                                                                                                                            | `modules/Idempotency/Idempotency.interceptor.ts`, `Idempotency.decorator.ts:14` |
| Scope                 | SHA-256 of (user id, method, route path, key). Request fingerprint = params + query + body                                                                                                                                                           | same                                                                            |
| Replay                | Same key + same body within **24 h** → the stored response body is returned and no second record is created **[live]**                                                                                                                               | `modules/Idempotency/Idempotency.constants.ts`, `Idempotency.service.ts`        |
| Conflict              | Same key + different body → `409 {"message":"The idempotency key was already used with different request parameters."}` **[live]**                                                                                                                   | `Idempotency.service.ts:46`                                                     |
| Atomicity             | The handler runs inside the idempotency row's DB transaction, so concurrent duplicates serialize                                                                                                                                                     | `Idempotency.service.ts`                                                        |
| Routes that honour it | `POST` sale-invoices, payments-received, bill-payments, expenses, credit-notes/{id}/refunds, credit-notes/{id}/apply-invoices, vendor-credits/{id}/refund, vendor-credits/{id}/apply-to-bills, inventory-adjustments/quick                           | `grep -rl "@Idempotent" packages/server/src/modules`                            |
| **Not covered**       | Customers, vendors, items, estimates, receipts, bills, credit notes, vendor credits, manual journals, bank transactions. The integration API (BUILD_PROMPT "stable external IDs") needs these plus an `external_id` field, which no entity has today | —                                                                               |

### 1.7 Money, numbers and statuses

| Topic            | Fact                                                                                                                                                                                                                                                                        | Evidence                                                                                                                                                                                                                           |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Wire type        | JSON numbers (JS floats) for all amounts, plus `*_formatted` strings (currency-formatted) and `*_local` (base-currency) twins                                                                                                                                               | e.g. `SaleInvoiceResponseDto`, **[live]** invoice keys                                                                                                                                                                             |
| Storage          | Ledger debit/credit and most document amounts `DECIMAL(13,3)`; exchange rates `DECIMAL(13,9)`; reconciliation balances `DECIMAL(15,5)`; `discount`/`adjustment` `DECIMAL(10,2)`; a few columns use the knex default `DECIMAL(8,2)` (e.g. matched bank transaction `amount`) | `packages/server/src/database/tenant/migrations/20200104232647_create_accounts_transactions_table.ts`, `20240619133733_create_matched_bank_transactions_table.ts`, `20261212120000_widen_uncategorized_amount_and_plaid_cursor.ts` |
| Statuses         | Documents expose **derived booleans**, not a single status enum (see per-resource tables). Exceptions with enums: reconciliation `status` (`in_progress`/`reconciled`/`voided`), recurring profile `status` (`active`/`paused`/`completed`)                                 | response DTOs                                                                                                                                                                                                                      |
| Draft vs posted  | Draft = not posted to the GL: invoice `delivered=false`, bill/credit note/vendor credit `open=false`, receipt `closed=false`, expense/journal `publish=false`. Separate `deliver`/`open`/`close`/`publish` endpoints post a draft                                           | DTOs, controllers                                                                                                                                                                                                                  |
| Deletes          | `DELETE` hard-deletes a posted document and reverts its GL entries (`LedgerStorageRevert`), blocked only by dependants (e.g. `INVOICE_HAS_ASSOCIATED_PAYMENT_ENTRIES` **[live]**). There is **no void**                                                                     | `modules/SaleInvoices/commands/DeleteSaleInvoice.service.ts:157-159`, `modules/Ledger/LedgerStorageRevert.service.ts`                                                                                                              |
| Accounting basis | Manual journals carry `basis` (`cash`/`accrual`/null = both); reports take `basis`                                                                                                                                                                                          | `modules/ManualJournals/dtos/ManualJournal.dto.ts:117-123`                                                                                                                                                                         |

---

## 2. Auth, signup and organization build

### 2.1 Flow (verified live)

| Step           | Call                                                                                                                                                           | Notes                                                                                                                                                                                                                                                |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Discover    | `GET /api/auth/meta` → `{signup_disabled, google_enabled}`                                                                                                     | public                                                                                                                                                                                                                                               |
| 2. Sign up     | `POST /api/auth/signup` `{first_name,last_name,email,password}` → `201 {user_id, tenant_id, organization_id}`                                                  | Creates the system user **and an empty tenant** with a generated `organization_id` (`modules/Auth/commands/AuthSignup.service.ts:64`). Email confirmation only if `SIGNUP_EMAIL_CONFIRMATION` is on (`/auth/signup/verify`)                          |
| 3. Sign in     | `POST /api/auth/signin` `{email,password,remember_me?}` → `{access_token, organization_id, tenant_id, user_id}`                                                | If MFA applies, the response instead has `two_factor_required`/`two_factor_setup_required`, a `challenge_token`, `available_methods`; finish with `/auth/signin/2fa`, `/auth/signin/mfa/prepare` + `/verify`, or passkeys (`/auth/signin/passkey/*`) |
| 4. Build books | `POST /api/organization/build` `{name, location, base_currency, timezone, fiscal_year, language, date_format?, industry?}` → `{type:"success", data:{job_id}}` | Queues a background job (`modules/Organization/processors/OrganizationBuild.processor.ts`) that runs tenant migrations then seeds (chart of accounts, settings, roles, tax rates) via `TenantsManager.migrateTenant()` / `seedTenant()`              |
| 5. Poll        | `GET /api/organization/build/{job_id}` → `{state, is_completed, is_running, is_waiting, is_failed}`                                                            | ~5-15 s locally                                                                                                                                                                                                                                      |
| 6. Use         | `GET /api/organization/current`, then any tenant route with `organization-id`                                                                                  | Seeds 34 accounts including `Undeposited Funds` (type `cash`) **[live]**                                                                                                                                                                             |
| More companies | `POST /api/workspaces` (same body as build) → build job; `GET /api/workspaces` lists the user's organizations; `PUT /api/workspaces/default`                   | `modules/EE/Workspaces/` (lower-case `ee`; see the case-collision gotcha in `AGENTS.md`)                                                                                                                                                             |
| Invite users   | `PATCH /api/invite` `{email, role_id}`, `POST /api/invite/bulk`, public `GET /invite/check/{token}`, `POST /invite/accept/{token}`                             | `modules/UsersModule/`                                                                                                                                                                                                                               |
| Org-wide MFA   | `PUT /api/organization/two-factor` (admins)                                                                                                                    | `modules/Auth/two-factor/`                                                                                                                                                                                                                           |
| Password reset | `POST /auth/send_reset_password`, `POST /auth/reset_password/{token}`                                                                                          |                                                                                                                                                                                                                                                      |
| Social sign-in | `GET /auth/google` + callback (only if configured)                                                                                                             | `modules/Auth/guards/Google.guard.ts`                                                                                                                                                                                                                |

### 2.2 Auth endpoints

**Auth**

| Method | Path (under `/api`)                                | Summary                                                                                                                       | Notes |
| ------ | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ----- |
| POST   | `/auth/signin`                                     | Sign in a user                                                                                                                |       |
| POST   | `/auth/signin/2fa`                                 | Second sign-in step: a code from the authenticator app or a recovery code                                                     |       |
| POST   | `/auth/signin/mfa/verify`                          | Second sign-in step: verify the credential of the selected method                                                             |       |
| POST   | `/auth/signin/mfa/prepare`                         | Prepare a method before verification, e.g. send an email code or return WebAuthn options                                      |       |
| POST   | `/auth/signin/mfa/setup/start`                     | Required two-factor setup during sign-in: start the setup of a method                                                         |       |
| POST   | `/auth/signin/mfa/setup/confirm`                   | Confirm the required setup with a credential: turns the method on and signs in                                                |       |
| POST   | `/auth/signin/passkey/options`                     | Start passwordless passkey sign-in: returns WebAuthn authentication options                                                   |       |
| POST   | `/auth/signin/passkey/verify`                      | Verify a discoverable passkey assertion and sign in without a password                                                        |       |
| POST   | `/auth/signin/2fa/setup`                           | Required two-factor setup during sign-in: returns a new secret and its otpauth URI                                            |       |
| POST   | `/auth/signin/2fa/setup/confirm`                   | Confirm the required setup with a code: turns two-factor on and signs in                                                      |       |
| POST   | `/auth/signup`                                     | Sign up a new user                                                                                                            |       |
| POST   | `/auth/signup/verify`                              | Confirm user signup                                                                                                           |       |
| POST   | `/auth/send_reset_password`                        | Send reset password email                                                                                                     |       |
| POST   | `/auth/reset_password/{token}`                     | Reset password using token                                                                                                    |       |
| GET    | `/auth/meta`                                       | Get auth metadata (e.g. signup disabled)                                                                                      |       |
| GET    | `/auth/google`                                     | Start sign-in with social sign-in                                                                                             |       |
| GET    | `/auth/google/callback`                            | social sign-in OAuth callback                                                                                                 |       |
| POST   | `/auth/signup/verify/resend`                       | Resend the signup confirmation message                                                                                        |       |
| GET    | `/auth/account`                                    | Retrieve the authenticated account                                                                                            |       |
| GET    | `/auth/two-factor`                                 | Two-factor status of the signed-in user                                                                                       |       |
| POST   | `/auth/two-factor/setup`                           | Start the setup: returns a new secret and its otpauth URI (pending until confirmed)                                           |       |
| POST   | `/auth/two-factor/setup/confirm`                   | Confirm the setup with a code: turns two-factor on and returns the recovery codes                                             |       |
| POST   | `/auth/two-factor/recovery-codes`                  | Replace the recovery codes (password and a code required)                                                                     |       |
| POST   | `/auth/two-factor/disable`                         | Turn two-factor off (password and a code required)                                                                            |       |
| GET    | `/auth/two-factor/webauthn`                        | List registered security keys and passkeys for the signed-in user                                                             |       |
| POST   | `/auth/two-factor/webauthn/reauth/google/start`    | Start fresh account-bound social sign-in reauthentication before registering a first passkey on a social sign-in-only account |       |
| POST   | `/auth/two-factor/webauthn/register/reauth/start`  | Start WebAuthn reauthentication with an existing key before registering another credential                                    |       |
| POST   | `/auth/two-factor/webauthn/register/start`         | Start registering a security key or passkey: verifies reauthentication and returns WebAuthn creation options                  |       |
| POST   | `/auth/two-factor/webauthn/register/confirm`       | Verify and save a new security key or passkey (returns recovery codes on first MFA enrollment)                                |       |
| PATCH  | `/auth/two-factor/webauthn/{id}`                   | Rename a registered security key or passkey                                                                                   |       |
| POST   | `/auth/two-factor/webauthn/{id}/delete/start`      | Start WebAuthn second-factor verification for removing a credential                                                           |       |
| POST   | `/auth/two-factor/webauthn/{id}/delete`            | Remove a registered security key or passkey (password when set plus an enrolled second factor or recovery code required)      |       |
| POST   | `/auth/two-factor/webauthn/recovery-codes/start`   | Start rotating shared recovery codes verified by a registered security key or passkey                                         |       |
| POST   | `/auth/two-factor/webauthn/recovery-codes/confirm` | Confirm recovery-code rotation with password (when set) and WebAuthn assertion                                                |       |

### 2.3 Multi-tenancy

| Layer                                                                                                          | What lives there                                                                                                                                                                                                                                                                                                                                                                                | Evidence                                                                                                                                              |
| -------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| **System DB** (`SYSTEM_DB_NAME`, default `bigcapital_system`)                                                  | `users`, `tenants` (one row per organization, `organization_id`, build/seed/upgrade flags), `tenants_metadata` (name, base currency, fiscal year, timezone, logo, tax number), `user_tenants` (membership + role per org), `user_invites`, `api_keys` (hashed), two-factor and WebAuthn tables, `imports`, bank-feed items, `payment_links`, card-payment connect accounts, subscriptions/plans | `packages/server/src/database/system/migrations/` (41 files), `modules/System/models/`                                                                |
| **Tenant DB** per organization (`TENANT_DB_NAME_PERFIX` + `organization_id`, default `bigcapital_tenant_<id>`) | All books: accounts, `accounts_transactions` (the GL), contacts, items, every document, banking, settings, roles, audit logs, idempotency rows                                                                                                                                                                                                                                                  | `modules/TenantDBManager/TenantDBManager.ts:30-34`, `packages/server/src/common/config/tenant-database.ts`, `database/tenant/migrations/` (143 files) |
| Request scoping                                                                                                | `organization-id` header (or API key) → `ClsService` holds `organizationId`/`userId` → tenant Knex + Objection models are bound per request                                                                                                                                                                                                                                                     | `modules/Tenancy/TenancyGlobal.guard.ts`, `modules/Tenancy/TenancyInitializeModels.guard.ts`, `modules/Tenancy/TenancyDB/`                            |
| Implication for Evenbooks                                                                                      | One login switches organizations by changing the `organization-id` header; QuickBooks "company switcher" maps to `GET /api/workspaces`. Cross-company reporting would need a new system-level service                                                                                                                                                                                           | —                                                                                                                                                     |

---

## 3. Resource inventory

Each section: endpoints (generated), then the fields a form or list needs. Field names are shown in the wire format
(snake_case). Required fields come from the DTO validators, not the spec.

### 3.1 Chart of accounts

**Accounts**

| Method | Path (under `/api`)              | Summary                                                                                             | Notes                                |
| ------ | -------------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------ |
| POST   | `/accounts/validate-bulk-delete` | Validates which accounts can be deleted and returns counts of deletable and non-deletable accounts. |                                      |
| POST   | `/accounts/bulk-delete`          | Deletes multiple accounts in bulk.                                                                  |                                      |
| POST   | `/accounts/bulk-activate`        | Activates multiple accounts in bulk.                                                                |                                      |
| POST   | `/accounts/bulk-inactivate`      | Inactivates multiple accounts in bulk.                                                              |                                      |
| POST   | `/accounts`                      | Create an account                                                                                   |                                      |
| GET    | `/accounts`                      | Retrieves the accounts.                                                                             | list std; q: onlyInactive, structure |
| PUT    | `/accounts/{id}`                 | Edit the given account.                                                                             |                                      |
| DELETE | `/accounts/{id}`                 | Delete the given account.                                                                           |                                      |
| GET    | `/accounts/{id}`                 | Retrieves the account details.                                                                      |                                      |
| POST   | `/accounts/{id}/activate`        | Activate the given account.                                                                         |                                      |
| POST   | `/accounts/{id}/inactivate`      | Inactivate the given account.                                                                       |                                      |
| GET    | `/accounts/types`                | Retrieves the account types.                                                                        |                                      |
| GET    | `/accounts/transactions`         | Retrieves the account transactions.                                                                 | q: accountId, limit                  |

| Key request fields (`CreateAccountDTO`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Key response fields (`AccountResponseDto`)                                                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`_, `account_type`_ (one of 19 keys from `GET /accounts/types`: `cash`, `bank`, `accounts-receivable`, `inventory`, `other-current-asset`, `fixed-asset`, `non-current-asset`, `accounts-payable`, `credit-card`, `tax-payable`, `other-current-liability`, `long-term-liability`, `non-current-liability`, `equity`, `income`, `other-income`, `cost-of-goods-sold`, `expense`, `other-expense` **[live]**), `code`, `currency_code`, `parent_account_id` (sub-accounts), `description`, `active` | `id`, `name`, `code`, `account_type`, `account_type_label`, `account_parent_type`, `account_root_type`, `account_normal` (`debit`/`credit`), `parent_account_id`, `children[]`, `amount` (balance), `currency_code`, `predefined`, `is_system_account`, bank-feed flags (`is_feeds_active`, `bank_balance`, `uncategorized_transactions`) |

Account types are defined in `packages/server/src/modules/Accounts/Accounts.constants.ts:455-630`. There are no detail types.

### 3.2 Customers, vendors and contacts

**Customers**

| Method | Path (under `/api`)               | Summary                                                                                               | Notes    |
| ------ | --------------------------------- | ----------------------------------------------------------------------------------------------------- | -------- |
| GET    | `/customers/{id}`                 | Retrieves the customer details.                                                                       |          |
| PUT    | `/customers/{id}`                 | Edit the given customer.                                                                              |          |
| DELETE | `/customers/{id}`                 | Delete the given customer.                                                                            |          |
| GET    | `/customers`                      | Retrieves the customers paginated list.                                                               | list std |
| POST   | `/customers`                      | Create a new customer.                                                                                |          |
| PUT    | `/customers/{id}/opening-balance` | Edit the opening balance of the given customer.                                                       |          |
| POST   | `/customers/validate-bulk-delete` | Validates which customers can be deleted and returns counts of deletable and non-deletable customers. |          |
| POST   | `/customers/bulk-delete`          | Deletes multiple customers in bulk.                                                                   |          |

**Vendors**

| Method | Path (under `/api`)             | Summary                                                                                           | Notes    |
| ------ | ------------------------------- | ------------------------------------------------------------------------------------------------- | -------- |
| GET    | `/vendors`                      | Retrieves the vendors.                                                                            | list std |
| POST   | `/vendors`                      | Create a new vendor.                                                                              |          |
| GET    | `/vendors/{id}`                 | Retrieves the vendor details.                                                                     |          |
| PUT    | `/vendors/{id}`                 | Edit the given vendor.                                                                            |          |
| DELETE | `/vendors/{id}`                 | Delete the given vendor.                                                                          |          |
| PUT    | `/vendors/{id}/opening-balance` | Edit the given vendor opening balance.                                                            |          |
| POST   | `/vendors/validate-bulk-delete` | Validates which vendors can be deleted and returns counts of deletable and non-deletable vendors. |          |
| POST   | `/vendors/bulk-delete`          | Deletes multiple vendors in bulk.                                                                 |          |

**Contacts**

| Method | Path (under `/api`)         | Summary                                | Notes             |
| ------ | --------------------------- | -------------------------------------- | ----------------- |
| GET    | `/contacts/auto-complete`   | Get the auto-complete contacts         | q: limit, keyword |
| GET    | `/contacts/{id}`            | Get contact by ID (customer or vendor) |                   |
| PATCH  | `/contacts/{id}/activate`   | Activate a contact                     |                   |
| PATCH  | `/contacts/{id}/inactivate` | Inactivate a contact                   |                   |

| Entity                         | Key fields                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Customer (`CreateCustomerDto`) | `customer_type`_ (`business`/`individual`), `display_name`_, `currency_code`_, `salutation`, `first_name`, `last_name`, `company_name`, `email`, `work_phone`, `personal_phone`, `website`, `note`, `code`, `active`, billing*/shipping* address block (`_\_address_1/2/city/state/postcode/country/phone/email`), `opening_balance`, `opening_balance_at`, `opening_balance_exchange_rate`, `opening_balance_branch_id` |
| Customer response              | adds `id`, `balance`, `closing_balance`, `local_opening_balance`, `contact_type`, `contact_service`                                                                                                                                                                                                                                                                                                                      |
| Vendor (`CreateVendorDto`)     | same contact block as customer minus `customer_type`; `currency_code`\*                                                                                                                                                                                                                                                                                                                                                  |
| Not present                    | payment terms, credit limit, tax exemption/resale number, parent customer (sub-customer/job), 1099 flag, default expense account, custom fields, attachments on contacts                                                                                                                                                                                                                                                 |

### 3.3 Products and services (items)

**Items**

| Method | Path (under `/api`)           | Summary                                                                                       | Notes                     |
| ------ | ----------------------------- | --------------------------------------------------------------------------------------------- | ------------------------- |
| GET    | `/items`                      | Retrieves the item list.                                                                      | list std; q: inactiveMode |
| POST   | `/items`                      | Create a new item (product or service).                                                       |                           |
| PUT    | `/items/{id}`                 | Edit the given item (product or service).                                                     |                           |
| DELETE | `/items/{id}`                 | Delete the given item (product or service).                                                   |                           |
| GET    | `/items/{id}`                 | Get the given item (product or service).                                                      |                           |
| POST   | `/items/validate-bulk-delete` | Validates which items can be deleted and returns counts of deletable and non-deletable items. |                           |
| POST   | `/items/bulk-delete`          | Deletes multiple items in bulk.                                                               |                           |
| PATCH  | `/items/{id}/inactivate`      | Inactivate the given item (product or service).                                               |                           |
| PATCH  | `/items/{id}/activate`        | Activate the given item (product or service).                                                 |                           |
| GET    | `/items/{id}/invoices`        | Retrieves the item associated invoices transactions.                                          |                           |
| GET    | `/items/{id}/bills`           | Retrieves the item associated bills transactions.                                             |                           |
| GET    | `/items/{id}/estimates`       | Retrieves the item associated estimates transactions.                                         |                           |
| GET    | `/items/{id}/receipts`        | Retrieves the item associated receipts transactions.                                          |                           |

**Item Categories**

| Method | Path (under `/api`)                     | Summary                                                                                                           | Notes    |
| ------ | --------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | -------- |
| POST   | `/item-categories`                      | Create a new item category.                                                                                       |          |
| GET    | `/item-categories`                      | Retrieves the item categories.                                                                                    | list std |
| PUT    | `/item-categories/{id}`                 | Edit the given item category.                                                                                     |          |
| GET    | `/item-categories/{id}`                 | Retrieves the item category details.                                                                              |          |
| DELETE | `/item-categories/{id}`                 | Delete the given item category.                                                                                   |          |
| POST   | `/item-categories/validate-bulk-delete` | Validates which item categories can be deleted and returns counts of deletable and non-deletable item categories. |          |
| POST   | `/item-categories/bulk-delete`          | Deletes multiple item categories in bulk.                                                                         |          |

**Inventory Adjustments**

| Method | Path (under `/api`)                   | Summary                                     | Notes                            |
| ------ | ------------------------------------- | ------------------------------------------- | -------------------------------- |
| POST   | `/inventory-adjustments/quick`        | Create a quick inventory adjustment.        | `Idempotency-Key`                |
| DELETE | `/inventory-adjustments/{id}`         | Delete the given inventory adjustment.      |                                  |
| GET    | `/inventory-adjustments/{id}`         | Retrieves the inventory adjustment details. |                                  |
| PUT    | `/inventory-adjustments/{id}`         | Edit the given inventory adjustment.        |                                  |
| GET    | `/inventory-adjustments`              | Retrieves the inventory adjustments.        | q: page, pageSize, searchKeyword |
| PUT    | `/inventory-adjustments/{id}/publish` | Publish the given inventory adjustment.     |                                  |

**Inventory Cost**

| Method | Path (under `/api`)     | Summary                            | Notes             |
| ------ | ----------------------- | ---------------------------------- | ----------------- |
| GET    | `/inventory-cost/items` | Get items inventory valuation list | q: date, itemsIds |

| Key fields (`CreateItemDto`)                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`_, `type`_ (`service` / `non-inventory` / `inventory`), `code` (SKU), `sellable`, `sell_price`, `sell_account_id`, `sell_description`, `sell_tax_rate_id`, `purchasable`, `cost_price`, `cost_account_id`, `purchase_description`, `purchase_tax_rate_id`, `inventory_account_id`, `inventory_tracking` (`none`/`batches`), `reorder_point`, `unit`, `category_id`, `note`, `active`, `media_ids` |

Inventory adjustment (`CreateQuickInventoryAdjustmentDto`): `date`, `type` (`increment`/`decrement`), `adjustment_account_id`,
`item_id`, `quantity`, `cost`, `reason`, `reference_no`, `publish`, `warehouse_id`, `branch_id`, `batch_id`.
Costing is **weighted average** only (`modules/InventoryCost/commands/InventoryComputeCost.service.ts:82`; the `FIFO`/`LIFO`
type in `InventoryCost.types.ts:51` is not implemented).

### 3.4 Sales: invoices, estimates, sales receipts

**Sale Invoices**

| Method | Path (under `/api`)                   | Summary                                                               | Notes              |
| ------ | ------------------------------------- | --------------------------------------------------------------------- | ------------------ |
| POST   | `/sale-invoices/validate-bulk-delete` | Validates which sale invoices can be deleted and returns the results. |                    |
| POST   | `/sale-invoices/bulk-delete`          | Deletes multiple sale invoices.                                       |                    |
| POST   | `/sale-invoices`                      | Create a new sale invoice.                                            | `Idempotency-Key`  |
| GET    | `/sale-invoices`                      | Retrieves the sale invoices.                                          | list std           |
| POST   | `/sale-invoices/{id}/mail`            | Send the sale invoice mail.                                           |                    |
| GET    | `/sale-invoices/{id}/mail`            | Retrieves the sale invoice mail state.                                |                    |
| PUT    | `/sale-invoices/{id}`                 | Edit the given sale invoice.                                          |                    |
| DELETE | `/sale-invoices/{id}`                 | Delete the given sale invoice.                                        |                    |
| GET    | `/sale-invoices/{id}`                 | Retrieves the sale invoice details.                                   |                    |
| GET    | `/sale-invoices/receivable`           | Retrieves the receivable sale invoices.                               | q: customerId      |
| GET    | `/sale-invoices/state`                | Retrieves the sale invoice state.                                     |                    |
| PUT    | `/sale-invoices/{id}/deliver`         | Deliver the given sale invoice.                                       |                    |
| POST   | `/sale-invoices/{id}/writeoff`        | Write off the given sale invoice.                                     |                    |
| POST   | `/sale-invoices/{id}/cancel-writeoff` | Cancel the written off sale invoice.                                  |                    |
| GET    | `/sale-invoices/{id}/payments`        | Retrieves the sale invoice payments.                                  |                    |
| GET    | `/sale-invoices/{id}/html`            | Retrieves the sale invoice HTML.                                      |                    |
| POST   | `/sale-invoices/{id}/notify-by-sms`   | Notify the given sale invoice by SMS.                                 |                    |
| GET    | `/sale-invoices/{id}/sms-details`     | Retrieves the sale invoice SMS details.                               | q: notificationKey |
| POST   | `/sale-invoices/{id}/generate-link`   | Generate sharable sale invoice link (private or public)               |                    |

**Sale Estimates**

| Method | Path (under `/api`)                    | Summary                                                                | Notes    |
| ------ | -------------------------------------- | ---------------------------------------------------------------------- | -------- |
| POST   | `/sale-estimates/validate-bulk-delete` | Validates which sale estimates can be deleted and returns the results. |          |
| POST   | `/sale-estimates/bulk-delete`          | Deletes multiple sale estimates.                                       |          |
| POST   | `/sale-estimates`                      | Create a new sale estimate.                                            |          |
| GET    | `/sale-estimates`                      | Retrieves the sale estimates.                                          | list std |
| PUT    | `/sale-estimates/{id}`                 | Edit the given sale estimate.                                          |          |
| DELETE | `/sale-estimates/{id}`                 | Delete the given sale estimate.                                        |          |
| GET    | `/sale-estimates/{id}`                 | Retrieves the sale estimate details.                                   |          |
| GET    | `/sale-estimates/state`                | Retrieves the sale estimate state.                                     |          |
| POST   | `/sale-estimates/{id}/deliver`         | Deliver the given sale estimate.                                       |          |
| PUT    | `/sale-estimates/{id}/approve`         | Approve the given sale estimate.                                       |          |
| PUT    | `/sale-estimates/{id}/reject`          | Reject the given sale estimate.                                        |          |
| POST   | `/sale-estimates/{id}/notify-sms`      | Notify the given sale estimate by SMS.                                 |          |
| GET    | `/sale-estimates/{id}/sms-details`     | Retrieves the sale estimate SMS details.                               |          |
| POST   | `/sale-estimates/{id}/mail`            | Send the given sale estimate by mail.                                  |          |
| GET    | `/sale-estimates/{id}/mail`            | Retrieves the sale estimate mail state.                                |          |

**Sale Receipts**

| Method | Path (under `/api`)                   | Summary                                                               | Notes    |
| ------ | ------------------------------------- | --------------------------------------------------------------------- | -------- |
| POST   | `/sale-receipts/validate-bulk-delete` | Validates which sale receipts can be deleted and returns the results. |          |
| POST   | `/sale-receipts/bulk-delete`          | Deletes multiple sale receipts.                                       |          |
| POST   | `/sale-receipts`                      | Create a new sale receipt.                                            |          |
| GET    | `/sale-receipts`                      | Retrieves the sale receipts paginated list                            | list std |
| POST   | `/sale-receipts/{id}/mail`            | Send the sale receipt mail.                                           |          |
| GET    | `/sale-receipts/{id}/mail`            | Retrieves the sale receipt mail.                                      |          |
| GET    | `/sale-receipts/state`                | Retrieves the sale receipt state.                                     |          |
| POST   | `/sale-receipts/{id}/notify-by-sms`   | Notify the given sale receipt by SMS.                                 |          |
| GET    | `/sale-receipts/{id}/sms-details`     | Retrieves the sale receipt SMS details.                               |          |
| PUT    | `/sale-receipts/{id}`                 | Edit the given sale receipt.                                          |          |
| GET    | `/sale-receipts/{id}`                 | Retrieves the sale receipt details.                                   |          |
| DELETE | `/sale-receipts/{id}`                 | Delete the given sale receipt.                                        |          |
| POST   | `/sale-receipts/{id}/close`           | Close the given sale receipt.                                         |          |

**Shared line shape** (`ItemEntryDto`, used by invoices, estimates, receipts, credit notes, vendor credits, bills,
recurring invoices): `index`_, `item_id` (or `description` + `sell_account_id`), `rate`_, `quantity`\*, `discount`,
`discount_type` (`percentage`/`amount`), `description`, `tax_rate_id`, `warehouse_id`, `batch_id`/`batches[]`; bills add
`landed_cost`, `cost_account_id`. Response lines add `amount`, `subtotal`, `tax_amount`, `total`.

| Document                               | Key request fields                                                                                                                                                                                                                                                                                                                                                                                    | Status / money fields in responses                                                                                                                                                                                                                                                                                                                               |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Invoice (`CreateSaleInvoiceDto`)       | `customer_id`_, `invoice_date`_, `due_date`_, `invoice_no` (auto-numbered if omitted), `reference_no`, `delivered`, `entries`_, `exchange_rate`, `branch_id`, `warehouse_id`, `is_inclusive_tax`, `discount` + `discount_type`, `adjustment`, `invoice_message`, `terms_conditions`, `pdf_template_id`, `payment_methods[]` (`payment_integration_id`, `enable`), `from_estimate_id`, `attachments[]` | `subtotal`, `total`, `balance`, `payment_amount`, `due_amount`, `credited_amount`, `writtenoff_amount`, `discount_amount`, `tax_amount_withheld`, `taxes[]`, `*_local`, `*_formatted`; flags `is_delivered`, `is_overdue`, `overdue_days`, `remaining_days`, `is_partially_paid`, `is_fully_paid`, `is_paid`, `is_writtenoff`; `recurring_invoice_id` **[live]** |
| Invoice write-off                      | `POST /sale-invoices/{id}/writeoff` `{expense_account_id, reason, date?}`; undo with `cancel-writeoff`                                                                                                                                                                                                                                                                                                |                                                                                                                                                                                                                                                                                                                                                                  |
| Invoice share link                     | `POST /sale-invoices/{id}/generate-link` `{publicity: public/private, expiry_time}` → link served by `/payment-links/{id}/…` (public)                                                                                                                                                                                                                                                                 | `modules/PaymentLinks/`                                                                                                                                                                                                                                                                                                                                          |
| Estimate (`CreateSaleEstimateDto`)     | `customer_id`, `estimate_date`, `expiration_date`, `estimate_number`, `reference`, `entries`, `note`, `terms_conditions`, `send_to_email`, `discount`, `adjustment`, `branch_id`, `warehouse_id`                                                                                                                                                                                                      | `amount`, `is_delivered`, `is_approved`, `is_rejected`, `is_expired`, `is_converted_to_invoice`, `converted_to_invoice_id`, `approved_at`, `rejected_at`. **Approve requires deliver first** (`SALE_ESTIMATE_NOT_DELIVERED` **[live]**)                                                                                                                          |
| Sales receipt (`CreateSaleReceiptDto`) | `customer_id`, `receipt_date`, `deposit_account_id`, `receipt_number`, `reference_no`, `closed`, `entries`, `receipt_message`, `statement`, `discount`, `adjustment`                                                                                                                                                                                                                                  | `subtotal`, `total`, `*_local`, `is_closed`, `is_draft`, `closed_at`                                                                                                                                                                                                                                                                                             |

Known defect: creating an invoice with `from_estimate_id` does **not** mark the estimate converted
(`ConvertSaleEstimate.convertEstimateToInvoice` in `modules/SaleEstimates/commands/ConvetSaleEstimate.service.ts:23` is
never called; **[live]** `is_converted_to_invoice` stays `false`).

### 3.5 Payments received, credit notes and refunds

**Payments Received**

| Method | Path (under `/api`)                       | Summary                                                                   | Notes             |
| ------ | ----------------------------------------- | ------------------------------------------------------------------------- | ----------------- |
| POST   | `/payments-received/{id}/mail`            |                                                                           |                   |
| GET    | `/payments-received/{id}/mail`            |                                                                           |                   |
| GET    | `/payments-received/{id}/edit-page`       |                                                                           |                   |
| POST   | `/payments-received`                      | Create a new payment received.                                            | `Idempotency-Key` |
| GET    | `/payments-received`                      | Retrieves the payment received list.                                      | list std          |
| PUT    | `/payments-received/{id}`                 | Edit the given payment received.                                          |                   |
| DELETE | `/payments-received/{id}`                 | Delete the given payment received.                                        |                   |
| GET    | `/payments-received/{id}`                 | Retrieves the payment received details.                                   |                   |
| POST   | `/payments-received/validate-bulk-delete` | Validates which payments received can be deleted and returns the results. |                   |
| POST   | `/payments-received/bulk-delete`          | Deletes multiple payments received.                                       |                   |
| GET    | `/payments-received/state`                | Retrieves the payment received state.                                     |                   |
| GET    | `/payments-received/{id}/invoices`        | Retrieves the payment received invoices.                                  |                   |
| POST   | `/payments-received/{id}/notify-by-sms`   | Notify the given payment received by SMS.                                 |                   |
| GET    | `/payments-received/{id}/sms-details`     | Retrieves the payment received SMS details.                               |                   |

**Credit Notes**

| Method | Path (under `/api`)                  | Summary                                                              | Notes    |
| ------ | ------------------------------------ | -------------------------------------------------------------------- | -------- |
| POST   | `/credit-notes`                      | Create a new credit note                                             |          |
| GET    | `/credit-notes`                      | Get all credit notes                                                 | list std |
| GET    | `/credit-notes/state`                | Get credit note state                                                |          |
| POST   | `/credit-notes/{id}/mail`            | Send the given credit note by mail.                                  |          |
| GET    | `/credit-notes/{id}/mail`            | Retrieves the credit note mail state.                                |          |
| GET    | `/credit-notes/{id}`                 | Get a specific credit note by ID                                     |          |
| PUT    | `/credit-notes/{id}`                 | Update a credit note                                                 |          |
| DELETE | `/credit-notes/{id}`                 | Delete a credit note                                                 |          |
| PUT    | `/credit-notes/{id}/open`            | Open a credit note                                                   |          |
| POST   | `/credit-notes/validate-bulk-delete` | Validates which credit notes can be deleted and returns the results. |          |
| POST   | `/credit-notes/bulk-delete`          | Deletes multiple credit notes.                                       |          |

**Credit Notes Apply Invoice**

| Method | Path (under `/api`)                                        | Summary                                      | Notes             |
| ------ | ---------------------------------------------------------- | -------------------------------------------- | ----------------- |
| GET    | `/credit-notes/{creditNoteId}/applied-invoices`            | Applied credit note to invoices              |                   |
| GET    | `/credit-notes/{creditNoteId}/apply-invoices`              | Get credit note associated invoices to apply |                   |
| POST   | `/credit-notes/{creditNoteId}/apply-invoices`              | Apply credit note to invoices                | `Idempotency-Key` |
| DELETE | `/credit-notes/applied-invoices/{applyCreditToInvoicesId}` | Delete applied credit note to invoice        |                   |

**Credit Note Refunds**

| Method | Path (under `/api`)                      | Summary                                                  | Notes             |
| ------ | ---------------------------------------- | -------------------------------------------------------- | ----------------- |
| GET    | `/credit-notes/{creditNoteId}/refunds`   | Retrieve the credit note graph.                          |                   |
| POST   | `/credit-notes/{creditNoteId}/refunds`   | Create a refund for the given credit note.               | `Idempotency-Key` |
| GET    | `/credit-notes/refunds/{refundCreditId}` | Retrieve a refund transaction for the given credit note. |                   |
| DELETE | `/credit-notes/refunds/{refundCreditId}` | Delete a refund for the given credit note.               |                   |

| Document                                                                                              | Key request fields                                                                                                                                                                                                             | Response / behaviour                                                                                                                                                                                                                                                                                                                                                               |
| ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Payment received (`CommandPaymentReceivedDto`, `modules/PaymentReceived/dtos/PaymentReceived.dto.ts`) | `customer_id`_, `payment_date`_, `deposit_account_id`_, `entries`_ `[{invoice_id, payment_amount}]`, `amount` (total received), `payment_receive_no`, `reference_no`, `exchange_rate`, `statement`, `branch_id`, `attachments` | `amount`, `local_amount`, `entries[]`, `payment_receive_no` (auto `PAY-00001`). An entry larger than the invoice's due amount → `INVALID_PAYMENT_AMOUNT`. `amount` larger than the applied total is accepted and credits A/R with the full amount, leaving a credit balance on the customer **[live]**. An empty `entries` array is rejected (`INVOICES_IDS_NOT_FOUND` **[live]**) |
| Credit note (`CreateCreditNoteDto`)                                                                   | `customer_id`, `credit_note_date`, `credit_note_number`, `reference_no`, `open`, `entries`, `note`, `terms_conditions`, `discount`, `exchange_rate`                                                                            | `subtotal`, `total`, `is_open`, `is_closed`, `is_draft`, credits remaining/used                                                                                                                                                                                                                                                                                                    |
| Apply credit                                                                                          | `POST /credit-notes/{id}/apply-invoices` `{entries:[{invoice_id, amount}]}`                                                                                                                                                    | idempotent                                                                                                                                                                                                                                                                                                                                                                         |
| Refund                                                                                                | `POST /credit-notes/{id}/refunds` `{date, amount, from_account_id, reference_no, description, exchange_rate}`                                                                                                                  | idempotent                                                                                                                                                                                                                                                                                                                                                                         |

### 3.6 Purchases: bills, bill payments, vendor credits, expenses

**Bills**

| Method | Path (under `/api`)                | Summary                                                     | Notes        |
| ------ | ---------------------------------- | ----------------------------------------------------------- | ------------ |
| POST   | `/bills/validate-bulk-delete`      | Validate which bills can be deleted and return the results. |              |
| POST   | `/bills/bulk-delete`               | Deletes multiple bills.                                     |              |
| POST   | `/bills`                           | Create a new bill.                                          |              |
| GET    | `/bills`                           | Retrieves the bills.                                        | list std     |
| PUT    | `/bills/{id}`                      | Edit the given bill.                                        |              |
| DELETE | `/bills/{id}`                      | Delete the given bill.                                      |              |
| GET    | `/bills/{id}`                      | Retrieves the bill details.                                 |              |
| GET    | `/bills/{id}/payment-transactions` | Retrieve the specific bill associated payment transactions. |              |
| PATCH  | `/bills/{id}/open`                 | Open the given bill.                                        |              |
| GET    | `/bills/due`                       | Retrieves the due bills.                                    | q: vendor_id |

**Bill Payments**

| Method | Path (under `/api`)                        | Summary                                                                | Notes             |
| ------ | ------------------------------------------ | ---------------------------------------------------------------------- | ----------------- |
| POST   | `/bill-payments`                           | Create a new bill payment.                                             | `Idempotency-Key` |
| GET    | `/bill-payments`                           | Retrieves the bill payments list.                                      |                   |
| POST   | `/bill-payments/validate-bulk-delete`      | Validates which bill payments can be deleted and returns the results.  |                   |
| POST   | `/bill-payments/bulk-delete`               | Deletes multiple bill payments.                                        |                   |
| DELETE | `/bill-payments/{billPaymentId}`           | Delete the given bill payment.                                         |                   |
| PUT    | `/bill-payments/{billPaymentId}`           | Edit the given bill payment.                                           |                   |
| GET    | `/bill-payments/{billPaymentId}`           | Retrieves the bill payment details.                                    |                   |
| GET    | `/bill-payments/new-page/entries`          | Retrieves the payable entries of the new page once vendor be selected. | q: vendorId       |
| GET    | `/bill-payments/{billPaymentId}/bills`     | Retrieves the bills of the given bill payment.                         |                   |
| GET    | `/bill-payments/{billPaymentId}/edit-page` | Retrieves the edit page of the given bill payment.                     |                   |

**Vendor Credits**

| Method | Path (under `/api`)                    | Summary                                                                | Notes    |
| ------ | -------------------------------------- | ---------------------------------------------------------------------- | -------- |
| POST   | `/vendor-credits/validate-bulk-delete` | Validates which vendor credits can be deleted and returns the results. |          |
| POST   | `/vendor-credits/bulk-delete`          | Deletes multiple vendor credits.                                       |          |
| POST   | `/vendor-credits`                      | Create a new vendor credit.                                            |          |
| GET    | `/vendor-credits`                      | Retrieves the vendor credits.                                          | list std |
| PUT    | `/vendor-credits/{id}/open`            | Open the given vendor credit.                                          |          |
| PUT    | `/vendor-credits/{id}`                 | Edit the given vendor credit.                                          |          |
| DELETE | `/vendor-credits/{id}`                 | Delete the given vendor credit.                                        |          |
| GET    | `/vendor-credits/{id}`                 | Retrieves the vendor credit details.                                   |          |

**Vendor Credits Apply Bills**

| Method | Path (under `/api`)                                         | Summary                                                | Notes             |
| ------ | ----------------------------------------------------------- | ------------------------------------------------------ | ----------------- |
| GET    | `/vendor-credits/{vendorCreditId}/bills-to-apply`           | Get bills that can be applied with this vendor credit. |                   |
| POST   | `/vendor-credits/{vendorCreditId}/apply-to-bills`           | Apply vendor credit to the given bills.                | `Idempotency-Key` |
| DELETE | `/vendor-credits/applied-bills/{vendorCreditAppliedBillId}` | Remove an applied bill from the vendor credit.         |                   |
| GET    | `/vendor-credits/{vendorCreditId}/applied-bills`            | Get bills already applied to this vendor credit.       |                   |

**Vendor Credits Refunds**

| Method | Path (under `/api`)                        | Summary                                            | Notes             |
| ------ | ------------------------------------------ | -------------------------------------------------- | ----------------- |
| GET    | `/vendor-credits/refunds/{refundCreditId}` | Retrieve a refund vendor credit transaction by id. |                   |
| DELETE | `/vendor-credits/refunds/{refundCreditId}` | Delete a refund for the given vendor credit.       |                   |
| GET    | `/vendor-credits/{vendorCreditId}/refund`  | Retrieve the vendor credit refunds graph.          |                   |
| POST   | `/vendor-credits/{vendorCreditId}/refund`  | Create a refund for the given vendor credit.       | `Idempotency-Key` |

**Expenses**

| Method | Path (under `/api`)              | Summary                                                        | Notes             |
| ------ | -------------------------------- | -------------------------------------------------------------- | ----------------- |
| POST   | `/expenses/validate-bulk-delete` | Validate which expenses can be deleted and return the results. |                   |
| POST   | `/expenses/bulk-delete`          | Deletes multiple expenses.                                     |                   |
| POST   | `/expenses`                      | Create a new expense transaction.                              | `Idempotency-Key` |
| GET    | `/expenses`                      | Get the expense transactions.                                  | list std          |
| PUT    | `/expenses/{id}`                 | Edit the given expense transaction.                            |                   |
| DELETE | `/expenses/{id}`                 | Delete the given expense transaction.                          |                   |
| GET    | `/expenses/{id}`                 | Get the expense transaction details.                           |                   |
| POST   | `/expenses/{id}/publish`         | Publish the given expense transaction.                         |                   |

**Landed Cost**

| Method | Path (under `/api`)                        | Summary                            | Notes |
| ------ | ------------------------------------------ | ---------------------------------- | ----- |
| GET    | `/landed-cost/transactions`                | Get landed cost transactions       |       |
| POST   | `/landed-cost/bills/{billId}/allocate`     | Allocate landed cost to bill items |       |
| DELETE | `/landed-cost/{allocatedLandedCostId}`     | Delete allocated landed cost       |       |
| GET    | `/landed-cost/bills/{billId}/transactions` | Get bill landed cost transactions  |       |

| Document                                                              | Key request fields                                                                                                                                                                                                                                 | Status / money fields                                                                                                                                            |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bill (`CreateBillDto`)                                                | `vendor_id`_, `bill_date`_, `due_date`, `bill_number`, `reference_no`, `open`, `entries`\* (`ItemEntryDto` + `landed_cost`), `exchange_rate`, `branch_id`, `warehouse_id`, `is_inclusive_tax`, `discount`, `adjustment`, `note`, `attachments`     | `subtotal`, `total`, `balance`, `payment_amount`, `due_amount`, `credited_amount`, `is_open`, `is_overdue`, `overdue_days`, `is_partially_paid`, `is_fully_paid` |
| Bill payment (`CommandBillPaymentDTO`)                                | `vendor_id`_, `payment_account_id`_, `payment_date`_, `entries`_ `[{bill_id, payment_amount}]`, `amount`, `payment_number`, `exchange_rate`, `statement`, `branch_id`                                                                              | `GET /bill-payments/new-page/entries?vendor_id=` lists payable bills                                                                                             |
| Vendor credit                                                         | `vendor_id`, `vendor_credit_date`, `vendor_credit_number`, `reference_no`, `open`, `entries`, `discount`, `adjustment`                                                                                                                             | `amount`, `refunded_amount`, `invoiced_amount`, `is_draft`, `is_open`, `is_closed`                                                                               |
| Expense (`CommandExpenseDto`, `modules/Expenses/dtos/Expense.dto.ts`) | `payment_date`_, `payment_account_id`_, `categories`\* `[{index, expense_account_id, amount, description, landed_cost, project_id}]`, `payee_id` (vendor), `reference_no`, `description`, `currency_code`, `exchange_rate`, `publish`, `branch_id` | `total_amount`, `local_amount`, `is_published`, `published_at`, `billable_amount`, `invoiced_amount`, landed-cost amounts                                        |

Expenses double as QuickBooks "Expense" and "Check": there is no check number field or check printing.

### 3.7 Manual journals (+ templates, recurring journals)

**Manual Journals**

| Method | Path (under `/api`)                     | Summary                                                               | Notes    |
| ------ | --------------------------------------- | --------------------------------------------------------------------- | -------- |
| POST   | `/manual-journals/validate-bulk-delete` | Validate which manual journals can be deleted and return the results. |          |
| POST   | `/manual-journals/bulk-delete`          | Deletes multiple manual journals.                                     |          |
| POST   | `/manual-journals`                      | Create a new manual journal.                                          |          |
| GET    | `/manual-journals`                      | Retrieves the manual journals paginated list.                         | list std |
| PUT    | `/manual-journals/{id}`                 | Edit the given manual journal.                                        |          |
| DELETE | `/manual-journals/{id}`                 | Delete the given manual journal.                                      |          |
| GET    | `/manual-journals/{id}`                 | Retrieves the manual journal details.                                 |          |
| PATCH  | `/manual-journals/{id}/publish`         | Publish the given manual journal.                                     |          |
| GET    | `/manual-journals/projects`             |                                                                       |          |

**Manual Journal Templates**

| Method | Path (under `/api`)                     | Summary | Notes |
| ------ | --------------------------------------- | ------- | ----- |
| GET    | `/manual-journal-templates`             |         |       |
| POST   | `/manual-journal-templates`             |         |       |
| GET    | `/manual-journal-templates/{id}`        |         |       |
| PUT    | `/manual-journal-templates/{id}`        |         |       |
| DELETE | `/manual-journal-templates/{id}`        |         |       |
| POST   | `/manual-journal-templates/bulk-delete` |         |       |

**Recurring Journals**

| Method | Path (under `/api`)                 | Summary                                                    | Notes             |
| ------ | ----------------------------------- | ---------------------------------------------------------- | ----------------- |
| POST   | `/recurring-journals`               | Creates a new recurring journal profile.                   |                   |
| GET    | `/recurring-journals`               | Retrieves recurring journal profiles.                      | list std          |
| GET    | `/recurring-journals/{id}`          | Retrieves the given recurring journal.                     |                   |
| PUT    | `/recurring-journals/{id}`          | Edits the given recurring journal.                         |                   |
| DELETE | `/recurring-journals/{id}`          | Deletes the given recurring journal.                       |                   |
| POST   | `/recurring-journals/{id}/pause`    | Pauses the given recurring journal.                        |                   |
| POST   | `/recurring-journals/{id}/resume`   | Resumes the given recurring journal.                       |                   |
| POST   | `/recurring-journals/{id}/generate` | Generates a journal immediately without rescheduling.      |                   |
| GET    | `/recurring-journals/{id}/journals` | Retrieves the journals generated by the recurring profile. | q: page, pageSize |

`CreateManualJournalDto`: `date`_, `entries`_ `[{index, debit, credit, account_id, note, contact_id, branch_id, project_id,
tracking_categories:[{category_id, option_id}]}]`, `journal_number`, `journal_type`, `reference`, `description`,
`currency_code`, `exchange_rate`, `basis` (`cash`/`accrual`/null), `branch_id`, `publish`, `attachments`. Response:
`amount`, `is_published`, `published_at`. Recurring journals (`modules/EE/RecurringJournals/`, feature flag
`recurring_journals`): `profile_name`, `start_date`, `frequency` (`day/week/month/year`), `repeat_interval`, `end_date`,
`max_occurrences`, `auto_publish`, `entries`.

### 3.8 Banking

**Bank Accounts**

| Method | Path (under `/api`)                         | Summary                                                   | Notes                     |
| ------ | ------------------------------------------- | --------------------------------------------------------- | ------------------------- |
| GET    | `/banking/accounts`                         | Retrieve the bank accounts.                               | list std; q: inactiveMode |
| GET    | `/banking/accounts/{id}`                    | Retrieve the bank account details.                        |                           |
| GET    | `/banking/accounts/{bankAccountId}/summary` | Retrieve the bank account summary.                        |                           |
| POST   | `/banking/accounts/{id}/disconnect`         | Disconnect the bank connection of the given bank account. |                           |
| POST   | `/banking/accounts/{id}/refresh`            | Refresh the bank account transactions.                    |                           |
| POST   | `/banking/accounts/{id}/pause`              | Pause transactions syncing of the given bank account.     |                           |
| POST   | `/banking/accounts/{id}/resume`             | Resume transactions syncing of the given bank account.    |                           |

**Banking Transactions**

| Method | Path (under `/api`)          | Summary                                   | Notes                                                                |
| ------ | ---------------------------- | ----------------------------------------- | -------------------------------------------------------------------- |
| GET    | `/banking/transactions`      | Get bank account transactions             | q: page, pageSize, accountId, numberFormat                           |
| POST   | `/banking/transactions`      | Create a new bank transaction             |                                                                      |
| DELETE | `/banking/transactions/{id}` | Delete a bank transaction                 |                                                                      |
| GET    | `/banking/transactions/{id}` | Get a specific bank transaction by ID     |                                                                      |
| PUT    | `/banking/exclude/bulk`      | Exclude the given bank transactions.      |                                                                      |
| DELETE | `/banking/exclude/bulk`      | Unexclude the given bank transactions.    |                                                                      |
| GET    | `/banking/exclude`           | Retrieves the excluded bank transactions. | q: page, pageSize, accountId, minDate, maxDate, minAmount, maxAmount |
| PUT    | `/banking/exclude/{id}`      | Exclude the given bank transaction.       |                                                                      |
| DELETE | `/banking/exclude/{id}`      | Unexclude the given bank transaction.     |                                                                      |

**Banking Uncategorized Transactions**

| Method | Path (under `/api`)                                   | Summary                                                    | Notes                                                     |
| ------ | ----------------------------------------------------- | ---------------------------------------------------------- | --------------------------------------------------------- |
| GET    | `/banking/uncategorized/autofill`                     | Get autofill values for categorize transactions            | q: uncategorizedTransactionIds                            |
| GET    | `/banking/uncategorized/accounts/{accountId}`         | Get uncategorized transactions for a specific bank account | q: page, pageSize, minDate, maxDate, minAmount, maxAmount |
| GET    | `/banking/uncategorized/{uncategorizedTransactionId}` | Get a specific uncategorized transaction by ID             |                                                           |

**Banking Pending Transactions**

| Method | Path (under `/api`) | Summary                               | Notes                        |
| ------ | ------------------- | ------------------------------------- | ---------------------------- |
| GET    | `/banking/pending`  | Get pending bank account transactions | q: page, pageSize, accountId |

**Banking Categorization**

| Method | Path (under `/api`)        | Summary                                 | Notes                          |
| ------ | -------------------------- | --------------------------------------- | ------------------------------ |
| POST   | `/banking/categorize`      | Categorize bank transactions.           |                                |
| DELETE | `/banking/categorize/bulk` | Uncategorize bank transactions in bulk. | q: uncategorizedTransactionIds |
| DELETE | `/banking/categorize/{id}` | Uncategorize a bank transaction.        |                                |

**Banking Transactions Matching**

| Method | Path (under `/api`)                                      | Summary                                      | Notes                                                                                   |
| ------ | -------------------------------------------------------- | -------------------------------------------- | --------------------------------------------------------------------------------------- |
| GET    | `/banking/matching/matched`                              | Retrieves the matched transactions.          | q: uncategorizedTransactionIds, fromDate, toDate, minAmount, maxAmount, transactionType |
| POST   | `/banking/matching/match`                                | Match the given uncategorized transaction.   |                                                                                         |
| PATCH  | `/banking/matching/unmatch/{uncategorizedTransactionId}` | Unmatch the given uncategorized transaction. |                                                                                         |

**Banking Recognized Transactions**

| Method | Path (under `/api`)                             | Summary                               | Notes    |
| ------ | ----------------------------------------------- | ------------------------------------- | -------- |
| GET    | `/banking/recognized/{recognizedTransactionId}` | Get recognized transaction            |          |
| GET    | `/banking/recognized`                           | Get a list of recognized transactions | q: query |

**Bank Rules**

| Method | Path (under `/api`)    | Summary                                      | Notes |
| ------ | ---------------------- | -------------------------------------------- | ----- |
| POST   | `/banking/rules`       | Create a new bank rule.                      |       |
| GET    | `/banking/rules`       | Retrieves the bank rules.                    |       |
| PUT    | `/banking/rules/order` | Updates the matching priority of bank rules. |       |
| PUT    | `/banking/rules/{id}`  | Edit the given bank rule.                    |       |
| DELETE | `/banking/rules/{id}`  | Delete the given bank rule.                  |       |
| GET    | `/banking/rules/{id}`  | Retrieves the bank rule details.             |       |

**Banking Reconciliation**

| Method | Path (under `/api`)                    | Summary                                       | Notes                                                 |
| ------ | -------------------------------------- | --------------------------------------------- | ----------------------------------------------------- |
| GET    | `/banking/reconciliations`             | Retrieve the bank account reconciliations.    | q: accountId, page, pageSize, columnSortBy, sortOrder |
| POST   | `/banking/reconciliations`             | Start a new bank reconciliation.              |                                                       |
| GET    | `/banking/reconciliations/{id}`        | Retrieve the given bank reconciliation.       |                                                       |
| PUT    | `/banking/reconciliations/{id}`        | Update the given bank reconciliation draft.   |                                                       |
| DELETE | `/banking/reconciliations/{id}`        | Delete the given draft/voided reconciliation. |                                                       |
| POST   | `/banking/reconciliations/{id}/finish` | Finish the given bank reconciliation.         |                                                       |
| POST   | `/banking/reconciliations/{id}/undo`   | Undo the given bank reconciliation.           |                                                       |

**Banking: bank-feed connection**

| Method | Path (under `/api`)             | Summary                                  | Notes |
| ------ | ------------------------------- | ---------------------------------------- | ----- |
| POST   | `/banking/plaid/link-token`     | Get bank-feed provider link token        |       |
| POST   | `/banking/plaid/exchange-token` | Exchange bank-feed provider access token |       |

**Banking: bank-feed webhooks**

| Method | Path (under `/api`)       | Summary                               | Notes |
| ------ | ------------------------- | ------------------------------------- | ----- |
| POST   | `/banking/plaid/webhooks` | Listen to bank-feed provider webhooks |       |

| Concept                                                  | Shape                                                                                                                                                                                                                                                                                                                                                                                                                                    | Evidence                                                                                     |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Bank accounts                                            | Ordinary accounts of type `bank`/`cash`/`credit-card`; the banking list adds feed state and `GET /banking/accounts/{id}/summary`                                                                                                                                                                                                                                                                                                         | `modules/BankingAccounts/`                                                                   |
| Bank (cashflow) transaction (`CreateBankTransactionDto`) | `date`_, `transaction_type`_ (`OwnerDrawing`, `OwnerContribution`, `OtherIncome`, `OtherExpense`, `TransferToAccount`, `TransferFromAccount`), `amount`_, `cashflow_account_id`_, `credit_account_id`\*, `description`, `reference_no`, `transaction_number`, `exchange_rate`, `currency_code`, `publish`, `branch_id`, `uncategorized_transaction_id`                                                                                   | `modules/BankingTransactions/constants.ts:29-36`                                             |
| "For review" queue                                       | Feed or imported lines land as **uncategorized transactions**; list per account `GET /banking/uncategorized/accounts/{accountId}`; `GET /banking/pending` holds not-yet-posted feed lines; `GET/PUT/DELETE /banking/exclude…` for excluded                                                                                                                                                                                               | `modules/BankingTransactions/models/UncategorizedBankTransaction*`                           |
| Categorize ("Add")                                       | `POST /banking/categorize` `{uncategorized_transaction_ids[], date, credit_account_id, transaction_type, …}` creates a bank transaction; `GET /banking/uncategorized/autofill` pre-fills from rules                                                                                                                                                                                                                                      | `modules/BankingCategorize/`                                                                 |
| Match                                                    | `GET /banking/matching/matched?uncategorized_transaction_ids=…` suggests candidates; `POST /banking/matching/match` `{uncategorized_transactions[], matched_transactions:[{reference_type, reference_id}]}`                                                                                                                                                                                                                              | `modules/BankingMatching/`                                                                   |
| Rules (`CreateBankRuleDto`)                              | `name`, `order`, `apply_if_account_id`, `apply_if_transaction_type` (deposit/withdrawal), `conditions_type` (and/or), `conditions[]` `{field: amount/description/payee, comparator: contains/equals/not_contains/bigger/bigger_or_equal/smaller/smaller_or_equal, value}`, `assign_category`, `assign_account_id`, `assign_payee`, `assign_memo`. Matching rules produce **recognized** transactions (suggestions); there is no auto-add | `modules/BankRules/types.ts:5-20`                                                            |
| Reconciliation                                           | `POST /banking/reconciliations` `{account_id, start_date, end_date, ending_balance, notes}` → draft (`in_progress`); `PUT` to tick transactions; `POST …/finish` `{ending_balance, transactions:[{reference_type, reference_id}]}`; `POST …/undo` `{cascade}` → `voided`. Response: `beginning_balance`, `cleared_balance`, `difference`, `status`, meta `can_undo`, `is_latest`. Report: `GET /reports/reconciliation-status`           | `modules/BankingReconciliation/`                                                             |
| Feed connection                                          | `POST /banking/plaid/link-token` → client link flow → `POST /banking/plaid/exchange-token`; provider webhooks at `POST /banking/plaid/webhooks`. Off unless `bankfeed.enabled` and provider keys are set                                                                                                                                                                                                                                 | `modules/BankingPlaid/`, `packages/server/src/common/config/plaid.ts`, `bankfeed.ts`         |
| File import of statements                                | Generic import with resource `UncategorizedBankTransaction` (CSV/XLSX only, no OFX/QFX)                                                                                                                                                                                                                                                                                                                                                  | `modules/BankingTransactions/models/UncategorizedBankTransaction.meta.ts`, `modules/Import/` |

### 3.9 Tax rates

**Tax Rates**

| Method | Path (under `/api`)          | Summary                         | Notes |
| ------ | ---------------------------- | ------------------------------- | ----- |
| POST   | `/tax-rates`                 | Create a new tax rate.          |       |
| GET    | `/tax-rates`                 | Retrieves the tax rates.        |       |
| PUT    | `/tax-rates/{id}`            | Edit the given tax rate.        |       |
| DELETE | `/tax-rates/{id}`            | Delete the given tax rate.      |       |
| GET    | `/tax-rates/{id}`            | Retrieves the tax rate details. |       |
| PUT    | `/tax-rates/{id}/activate`   | Activate the given tax rate.    |       |
| PUT    | `/tax-rates/{id}/inactivate` | Inactivate the given tax rate.  |       |

`CreateTaxRateDto`: `name`, `code`, `rate` (percent), `description`, `is_compound`, `is_non_recoverable`, `active`. Lines
reference `tax_rate_id`; documents support `is_inclusive_tax`. Report: `GET /reports/sales-tax-liability-summary`. No tax
agencies, combined-rate groups, filing periods or tax payments.

### 3.10 Branches, warehouses, tracking categories

**Branches**

| Method | Path (under `/api`)              | Summary                           | Notes |
| ------ | -------------------------------- | --------------------------------- | ----- |
| GET    | `/branches`                      | Retrieves the branches.           |       |
| POST   | `/branches`                      | Create a new branch.              |       |
| GET    | `/branches/{id}`                 | Retrieves the branch details.     |       |
| PUT    | `/branches/{id}`                 | Edit the given branch.            |       |
| DELETE | `/branches/{id}`                 | Delete the given branch.          |       |
| POST   | `/branches/activate`             | Activate the branches feature.    |       |
| PUT    | `/branches/{id}/mark-as-primary` | Mark the given branch as primary. |       |

**Warehouses**

| Method | Path (under `/api`)             | Summary                                   | Notes |
| ------ | ------------------------------- | ----------------------------------------- | ----- |
| POST   | `/warehouses`                   | Create a warehouse                        |       |
| GET    | `/warehouses`                   | Get all warehouses                        |       |
| PUT    | `/warehouses/{id}`              |                                           |       |
| DELETE | `/warehouses/{id}`              | Delete a warehouse                        |       |
| GET    | `/warehouses/{id}`              | Get a warehouse                           |       |
| POST   | `/warehouses/activate`          | Activate a warehouse                      |       |
| PUT    | `/warehouses/{id}/mark-primary` | Mark a warehouse as primary               |       |
| GET    | `/items/{id}/warehouses`        | Retrieves the item associated warehouses. |       |

**Warehouse Transfers**

| Method | Path (under `/api`)                         | Summary                                                                     | Notes |
| ------ | ------------------------------------------- | --------------------------------------------------------------------------- | ----- |
| POST   | `/warehouse-transfers/validate-bulk-delete` | Validates which warehouse transfers can be deleted and returns the results. |       |
| POST   | `/warehouse-transfers/bulk-delete`          | Deletes multiple warehouse transfers.                                       |       |
| POST   | `/warehouse-transfers`                      | Create a new warehouse transfer transaction.                                |       |
| GET    | `/warehouse-transfers`                      | Retrieve warehouse transfer transactions with pagination.                   |       |
| PUT    | `/warehouse-transfers/{id}`                 | Edit the given warehouse transfer transaction.                              |       |
| GET    | `/warehouse-transfers/{id}`                 | Retrieve warehouse transfer transaction details.                            |       |
| DELETE | `/warehouse-transfers/{id}`                 | Delete the given warehouse transfer transaction.                            |       |
| PUT    | `/warehouse-transfers/{id}/initiate`        | Initiate the given warehouse transfer.                                      |       |
| PUT    | `/warehouse-transfers/{id}/transferred`     | Mark the given warehouse transfer as transferred.                           |       |

**Tracking Categories**

| Method | Path (under `/api`)         | Summary                                  | Notes |
| ------ | --------------------------- | ---------------------------------------- | ----- |
| GET    | `/tracking-categories`      | Retrieves all tracking categories.       |       |
| POST   | `/tracking-categories`      | Creates a new tracking category.         |       |
| GET    | `/tracking-categories/{id}` | Retrieves the tracking category details. |       |
| PUT    | `/tracking-categories/{id}` | Edits the given tracking category.       |       |
| DELETE | `/tracking-categories/{id}` | Deletes the given tracking category.     |       |

**Batches**

| Method | Path (under `/api`)  | Summary                                    | Notes                                                                              |
| ------ | -------------------- | ------------------------------------------ | ---------------------------------------------------------------------------------- |
| GET    | `/batches`           | Retrieves the batches list                 | q: itemId, itemsIds, search, status, fromDate, toDate, page, pageSize, warehouseId |
| POST   | `/batches`           | Creates a new batch                        |                                                                                    |
| GET    | `/batches/available` | Retrieves the available batches of an item | q: itemId, warehouseId                                                             |
| GET    | `/batches/{id}`      | Retrieves the given batch                  |                                                                                    |
| PUT    | `/batches/{id}`      | Updates the given batch                    |                                                                                    |
| DELETE | `/batches/{id}`      | Deletes the given batch                    |                                                                                    |
| PUT    | `/batches/bulk`      | Creates or updates multiple batches        |                                                                                    |

| Dimension                                                                                                                                                       | Where it attaches                                                                                                                                                                                                                                                                                                       | Report filter                                                                                                             |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Branch (`branch_id`)                                                                                                                                            | Header of every document and on journal lines; ledger rows carry `branch_id`                                                                                                                                                                                                                                            | `branchesIds` on balance sheet, P&L, trial balance, GL, journal, cash flow, aging, budget vs actual, inventory            |
| Warehouse (`warehouse_id`)                                                                                                                                      | Document headers and item lines; inventory quantities per warehouse                                                                                                                                                                                                                                                     | inventory reports `warehousesIds`                                                                                         |
| Tracking category (`CreateTrackingCategoryDto`: `name`, `description`, `active`, `modules[]` ∈ `manual_journals`/`sale_invoices`/`sale_estimates`, `options[]`) | Only **manual journal lines** (and recurring journals) accept `tracking_categories[]` today; the `sale_invoices`/`sale_estimates` module values exist but no invoice/estimate DTO accepts assignments (silently stripped **[live]**). Assignments are copied to ledger rows (`account_transaction_tracking_categories`) | **None**: no report takes a tracking-category filter or column (`grep -ri tracking modules/FinancialStatements` is empty) |

Tracking categories are unlimited in number (3 created **[live]**) and gated by feature flag `tracking_categories`
(`modules/TrackingCategories/TrackingCategoriesFeatureGuard.ts`). Schema: `database/tenant/migrations/20261030120000_create_tracking_categories_tables.ts`.

### 3.11 Recurring invoices

**Recurring Invoices**

| Method | Path (under `/api`)                 | Summary                                                      | Notes             |
| ------ | ----------------------------------- | ------------------------------------------------------------ | ----------------- |
| POST   | `/recurring-invoices`               | Creates a new recurring invoice profile.                     |                   |
| GET    | `/recurring-invoices`               | Retrieves recurring invoice profiles.                        | list std          |
| GET    | `/recurring-invoices/state`         | Retrieves the recurring invoice form state.                  |                   |
| GET    | `/recurring-invoices/{id}`          | Retrieves the given recurring invoice.                       |                   |
| PUT    | `/recurring-invoices/{id}`          | Edits the given recurring invoice.                           |                   |
| DELETE | `/recurring-invoices/{id}`          | Deletes the given recurring invoice.                         |                   |
| POST   | `/recurring-invoices/{id}/pause`    | Pauses the given recurring invoice.                          |                   |
| POST   | `/recurring-invoices/{id}/resume`   | Resumes the given recurring invoice.                         |                   |
| POST   | `/recurring-invoices/{id}/generate` | Generates an extra invoice immediately without rescheduling. |                   |
| GET    | `/recurring-invoices/{id}/invoices` | Retrieves the invoices generated by the recurring profile.   | q: page, pageSize |

`CreateRecurringInvoiceDto`: `customer_id`, `profile_name`, `start_date`, `frequency` (`day/week/month/year`),
`repeat_interval`, `end_date`, `max_occurrences`, `due_days`, `delivery_mode` (`draft`/`email`), `email_subject`,
`email_message`, `email_cc[]`, `email_bcc[]`, `attach_invoice`, plus the invoice header and `entries`. Response adds
`status` (`active/paused/completed`), `next_invoice_date`, `last_invoice_date`, `occurrences_count`, `last_error`,
`failure_count`. Scheduler: `modules/RecurringInvoices/services/RecurringInvoicesQueue.service.ts`.

### 3.12 Budgets

**Budgets**

| Method | Path (under `/api`)    | Summary                                                       | Notes                                              |
| ------ | ---------------------- | ------------------------------------------------------------- | -------------------------------------------------- |
| POST   | `/budgets`             | Create a new budget.                                          |                                                    |
| GET    | `/budgets`             | Retrieves the budgets paginated list.                         | list std                                           |
| PUT    | `/budgets/{id}`        | Edit the given budget.                                        |                                                    |
| DELETE | `/budgets/{id}`        | Delete the given budget.                                      |                                                    |
| GET    | `/budgets/{id}`        | Retrieves the given budget details.                           |                                                    |
| POST   | `/budgets/bulk-delete` | Deletes multiple budgets in bulk.                             |                                                    |
| GET    | `/budgets/prefill`     | Retrieves the budget entries prefilled from previous actuals. | q: fromDate, toDate, sourceYear, budgetType, basis |
| GET    | `/budgets/accounts`    | Retrieves accounts grouped for the budget form.               | q: budgetId                                        |

`CreateBudgetDto`: `name`, `description`, `from_date`, `to_date`, `budget_type` (`profit_and_loss`/`balance_sheet`),
`entries[]` `{account_id, date, amount}` (one amount per account per period). No class/location/customer dimension on
budget lines. Report: `GET /reports/budget-vs-actual`.

### 3.13 Transaction locking (closing date)

**Transactions Locking**

| Method | Path (under `/api`)                           | Summary                                                                       | Notes |
| ------ | --------------------------------------------- | ----------------------------------------------------------------------------- | ----- |
| PUT    | `/transactions-locking/lock`                  | Lock all transactions for a module or all modules                             |       |
| PUT    | `/transactions-locking/cancel-lock`           | Cancel all transactions locking for a module or all modules                   |       |
| PUT    | `/transactions-locking/unlock-partial`        | Partial unlock all transactions locking for a module or all modules           |       |
| PUT    | `/transactions-locking/cancel-unlock-partial` | Cancel partial unlocking all transactions locking for a module or all modules |       |
| GET    | `/transactions-locking`                       | Get all transactions locking meta                                             |       |
| GET    | `/transactions-locking/{module}`              | Get transactions locking meta for a module                                    |       |

`PUT /transactions-locking/lock` `{module: all/sales/purchases/financial, lock_to_date, reason}`; partial unlock
`{module, unlock_from_date, unlock_to_date, reason}`. Response: `is_enabled`, `lock_to_date`, `is_partial_unlock`,
`unlock_from_date`, `unlock_to_date`, reasons. No password override (`modules/TransactionsLocking/dtos/TransactionsLocking.dto.ts`).

### 3.14 Audit logs

**Audit logs**

| Method | Path (under `/api`)          | Summary                                                   | Notes                                                |
| ------ | ---------------------------- | --------------------------------------------------------- | ---------------------------------------------------- |
| GET    | `/audit-logs/filter-options` | Distinct subject and action values for audit log filters. |                                                      |
| GET    | `/audit-logs`                | List financial audit log entries for the tenant.          | q: page, pageSize, subject, action, userId, from, to |

Query: `page`, `page_size`, `subject`, `action`, `user_id`, `from`, `to`. Row: `id`, `user_id`, `user_name`, `user_email`,
`action`, `subject`, `subject_id`, `summary`, `metadata` (a few identifying fields such as number, amount, currency; **no
before/after values**), `ip`, `created_at`. Written by `modules/EE/AuditLogs/subscribers/FinancialAuditLog.subscriber.ts`
(98 handlers across documents, contacts, items, accounts, banking, roles, tax rates, warehouses; not reconciliations, settings,
users or full transaction-locking actions).

### 3.15 Attachments

**Attachments**

| Method | Path (under `/api`)               | Summary                          | Notes |
| ------ | --------------------------------- | -------------------------------- | ----- |
| POST   | `/attachments`                    | Upload attachment to S3          |       |
| GET    | `/attachments/{id}`               | Get attachment by ID             |       |
| DELETE | `/attachments/{id}`               | Delete attachment by ID          |       |
| POST   | `/attachments/{id}/link`          | Link attachment to a model       |       |
| POST   | `/attachments/{id}/unlink`        | Unlink attachment from a model   |       |
| GET    | `/attachments/{id}/presigned-url` | Get presigned URL for attachment |       |

Upload is multipart (`file`) → returns a key; pass keys as `attachments[]` when saving a document, or link later with
`POST /attachments/{id}/link` `{model_ref, model_id}`. Documents that accept `attachments`: invoices, estimates, receipts,
payments received, credit notes, bills, bill payments, vendor credits, expenses, manual journals. Contacts and items do
not. Storage is the S3-protocol object store configured in `packages/server/src/common/config/s3.ts`; no local-disk driver.

### 3.16 Roles and users

**Roles**

| Method | Path (under `/api`)         | Summary                     | Notes |
| ------ | --------------------------- | --------------------------- | ----- |
| POST   | `/roles`                    | Create a new role           |       |
| GET    | `/roles`                    | Get all roles               |       |
| PUT    | `/roles/{id}`               | Edit an existing role       |       |
| DELETE | `/roles/{id}`               | Delete a role               |       |
| GET    | `/roles/{id}`               | Get a specific role by ID   |       |
| GET    | `/roles/permissions/schema` | Get role permissions schema |       |

**Users**

| Method | Path (under `/api`)         | Summary                                     | Notes              |
| ------ | --------------------------- | ------------------------------------------- | ------------------ |
| PUT    | `/users/{id}`               | Edit details of the given user.             |                    |
| DELETE | `/users/{id}`               | Soft deleting the given user.               |                    |
| GET    | `/users/{id}`               | Retrieve user details of the given user id. |                    |
| GET    | `/users`                    | Retrieve the list of users.                 | q: page_size, page |
| PUT    | `/users/{id}/activate`      | Activate the given user.                    |                    |
| PUT    | `/users/{id}/inactivate`    | Inactivate the given user.                  |                    |
| PATCH  | `/invite`                   | Send an invitation to a new user.           |                    |
| POST   | `/invite/users/{id}/resend` | Resend an invitation to an existing user.   |                    |
| POST   | `/invite/bulk`              | Send invitations to multiple users.         |                    |
| POST   | `/invite/accept/{token}`    | Accept a user invitation.                   |                    |
| GET    | `/invite/check/{token}`     | Check if an invitation token is valid.      |                    |

`CreateRoleDto`: `role_name`, `role_description`, `permissions[]` `{subject, ability, value}`; the schema of subjects and
abilities comes from `GET /roles/permissions/schema`.

### 3.17 Settings, organization, currencies, preferences

**Settings**

| Method | Path (under `/api`)                | Summary                                      | Notes |
| ------ | ---------------------------------- | -------------------------------------------- | ----- |
| PUT    | `/settings`                        | Save the given settings.                     |       |
| GET    | `/settings`                        | Retrieves the settings.                      |       |
| GET    | `/settings/sms-notifications`      | Retrieves SMS notifications settings.        |       |
| GET    | `/settings/sms-notification/{key}` | Retrieves a single SMS notification setting. |       |
| POST   | `/settings/sms-notification`       | Edits a single SMS notification setting.     |       |

**Organization**

| Method | Path (under `/api`)                  | Summary                                                               | Notes |
| ------ | ------------------------------------ | --------------------------------------------------------------------- | ----- |
| GET    | `/organization/two-factor`           | Whether the organization requires two-factor authentication           |       |
| PUT    | `/organization/two-factor`           | Require two-factor authentication for all users (administrators only) |       |
| POST   | `/organization/build`                | Build organization database                                           |       |
| GET    | `/organization/build/{buildJobId}`   | Gets the organization build job details                               |       |
| GET    | `/organization/current`              | Get current organization                                              |       |
| GET    | `/organization/base-currency-mutate` | Retrieves the base currency mutation lock abilities.                  |       |
| PUT    | `/organization`                      | Update organization information                                       |       |

**Currencies**

| Method | Path (under `/api`)          | Summary                   | Notes |
| ------ | ---------------------------- | ------------------------- | ----- |
| POST   | `/currencies`                | Create a new currency     |       |
| GET    | `/currencies`                | Get all currencies        |       |
| PUT    | `/currencies/{id}`           | Edit an existing currency |       |
| DELETE | `/currencies/{code}`         | Delete a currency by code |       |
| GET    | `/currencies/{currencyCode}` | Get a currency by code    |       |

**Exchange Rates**

| Method | Path (under `/api`)      | Summary                      | Notes                         |
| ------ | ------------------------ | ---------------------------- | ----------------------------- |
| GET    | `/exchange-rates/latest` | Get the latest exchange rate | q: from_currency, to_currency |

`PUT /settings` takes `{options:[{group, key, value}]}` (`modules/Settings/Settings.types.ts:7`). Groups include
`organization`, `sale_invoices` (numbering prefix/next number), `sale_estimates`, `sale_receipts`, `payment_receives`,
`bills`, `features`, etc. `PUT /organization` updates `name`, `industry`, `location`, `base_currency`, `timezone`,
`fiscal_year`, `language`, `date_format`, `address`, `primary_color`, `logo_key`, `tax_number`. `GET
/exchange-rates/latest?from_currency=&to_currency=` fetches a live rate from the external rate API configured in
`packages/server/src/common/config/open-exchange.ts`; rates are not stored daily.

### 3.18 Reports

**Reports**

| Method | Path (under `/api`)                    | Summary                                 | Notes                                                                                                                                                                                                                                                                                                                                                               |
| ------ | -------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/reports/balance-sheet`               | Get balance sheet statement             | q: branchesIds, displayColumnsType, displayColumnsBy, fromDate, toDate, noneTransactions, noneZero, basis, accountIds, percentageOfColumn, percentageOfRow, previousPeriod, previousPeriodAmountChange, previousPeriodPercentageChange, previousYear, previousYearAmountChange, previousYearPercentageChange, columnSortBy, sortOrder, numberFormat                 |
| GET    | `/reports/purchases-by-items`          | Get purchases by items report           | q: fromDate, toDate, itemsIds, noneTransactions, onlyActive, numberFormat                                                                                                                                                                                                                                                                                           |
| GET    | `/reports/customer-balance-summary`    | Get customer balance summary report     | q: asDate, percentageColumn, noneTransactions, noneZero, customersIds, numberFormat                                                                                                                                                                                                                                                                                 |
| GET    | `/reports/vendor-balance-summary`      | Get vendor balance summary              | q: asDate, percentageColumn, noneTransactions, noneZero, vendorsIds, numberFormat                                                                                                                                                                                                                                                                                   |
| GET    | `/reports/sales-by-items`              | Sales by items report                   | q: fromDate, toDate, noneTransactions, onlyActive, itemsIds, numberFormat                                                                                                                                                                                                                                                                                           |
| GET    | `/reports/general-ledger`              | Get general ledger report               | q: branchesIds, basis, noneTransactions, accountsIds, numberFormat                                                                                                                                                                                                                                                                                                  |
| GET    | `/reports/reconciliation-status`       | Get the reconciliation status report    | q: accountId, fromDate, toDate, status                                                                                                                                                                                                                                                                                                                              |
| GET    | `/reports/trial-balance-sheet`         | Get trial balance sheet                 | q: branchesIds, fromDate, toDate, basis, noneZero, noneTransactions, onlyActive, accountIds, columnSortBy, sortOrder, numberFormat                                                                                                                                                                                                                                  |
| GET    | `/reports/transactions-by-vendors`     | Get transactions by vendor              | q: noneTransactions, noneZero, vendorsIds, numberFormat                                                                                                                                                                                                                                                                                                             |
| GET    | `/reports/transactions-by-customers`   | Get transactions by customer            | q: noneTransactions, noneZero, numberFormat                                                                                                                                                                                                                                                                                                                         |
| GET    | `/reports/transactions-by-reference`   | Get transactions by reference           | q: referenceType, referenceId, basis, numberFormat                                                                                                                                                                                                                                                                                                                  |
| GET    | `/reports/receivable-aging-summary`    | Get receivable aging summary            | q: branchesIds, agingDaysBefore, agingPeriods, noneZero, customersIds, numberFormat                                                                                                                                                                                                                                                                                 |
| GET    | `/reports/payable-aging-summary`       | Get payable aging summary               | q: branchesIds, agingDaysBefore, agingPeriods, noneZero, vendorsIds, numberFormat                                                                                                                                                                                                                                                                                   |
| GET    | `/reports/inventory-item-details`      | Get inventory item details              | q: noneTransactions, itemsIds, warehousesIds, branchesIds, numberFormat                                                                                                                                                                                                                                                                                             |
| GET    | `/reports/inventory-valuation`         | Retrieves the inventory valuation sheet | q: asDate, noneTransactions, noneZero, onlyActive, itemsIds, warehousesIds, branchesIds, numberFormat                                                                                                                                                                                                                                                               |
| GET    | `/reports/inventory-summary`           | Retrieves the inventory summary report  | q: noneTransactions, itemsIds, warehousesIds, branchesIds, numberFormat                                                                                                                                                                                                                                                                                             |
| GET    | `/reports/sales-tax-liability-summary` | Get sales tax liability summary report  | q: fromDate, toDate, basis, numberFormat                                                                                                                                                                                                                                                                                                                            |
| GET    | `/reports/journal`                     | Journal report                          | q: branchesIds, basis, transactionType, transactionId, fromRange, toRange, numberFormat                                                                                                                                                                                                                                                                             |
| GET    | `/reports/profit-loss-sheet`           | Get profit/loss statement report        | q: branchesIds, basis, noneZero, noneTransactions, accountsIds, displayColumnsType, displayColumnsBy, percentageColumn, percentageRow, percentageIncome, percentageExpense, previousPeriod, previousPeriodAmountChange, previousPeriodPercentageChange, previousYear, previousYearAmountChange, previousYearPercentageChange, columnSortBy, sortOrder, numberFormat |
| GET    | `/reports/cashflow-statement`          | Get cashflow statement report           | q: branchesIds, fromDate, toDate, displayColumnsBy, displayColumnsType, noneZero, noneTransactions, basis, numberFormat                                                                                                                                                                                                                                             |
| GET    | `/reports/budget-vs-actual`            | Get budget vs actual report             | q: branchesIds, budgetId, basis, fromDate, toDate, displayColumnsBy, showDifference, showDifferencePercentage, budgetAccounts, noneTransactions, numberFormat                                                                                                                                                                                                       |
| GET    | `/reports/batch-details`               | Retrieves the batch details report      | q: fromDate, toDate, itemsIds, status, search                                                                                                                                                                                                                                                                                                                       |

Common query parameters: `from_date`, `to_date` (or `as_date`), `basis` (`cash`/`accrual`), `branches_ids[]`,
`none_zero`, `none_transactions`, `only_active`, `number_format[…]`, and on P&L/balance sheet `display_columns_type`
(`total`/`date_periods`), `display_columns_by` (`day/week/month/quarter/year`), previous period / previous year comparison
and percentage columns (`modules/FinancialStatements/modules/ProfitLossSheet/ProfitLossSheetQuery.dto.ts:72-81`). Formats via
`accept` (section 1.4). Drill-down primitives: `GET /reports/general-ledger?accounts_ids[]=` and `GET
/reports/transactions-by-reference?reference_type=&reference_id=`. Report modules live in
`packages/server/src/modules/FinancialStatements/modules/` (24 folders).

### 3.19 Dashboard

**Dashboard**

| Method | Path (under `/api`)              | Summary                                             | Notes                           |
| ------ | -------------------------------- | --------------------------------------------------- | ------------------------------- |
| GET    | `/dashboard/boot`                | Get dashboard boot metadata                         |                                 |
| GET    | `/dashboard/receivables`         | Get outstanding receivables for the dashboard       |                                 |
| GET    | `/dashboard/payables`            | Get outstanding payables for the dashboard          |                                 |
| GET    | `/dashboard/cash-flow`           | Get cash balances and movements for the dashboard   | q: fromDate, toDate             |
| GET    | `/dashboard/net-profit`          | Get net profit and monthly totals for the dashboard | q: fromDate, toDate, comparison |
| GET    | `/dashboard/income-and-expenses` | Get income and expenses for the dashboard           | q: fromDate, toDate             |

### 3.20 Import / export

**Import**

| Method | Path (under `/api`)           | Summary             | Notes               |
| ------ | ----------------------------- | ------------------- | ------------------- |
| POST   | `/import/file`                | Upload import file  |                     |
| POST   | `/import/{import_id}/mapping` | Map import columns  |                     |
| GET    | `/import/{import_id}/preview` | Preview import data |                     |
| POST   | `/import/{import_id}/import`  | Process import      |                     |
| GET    | `/import/sample`              | Get import sample   | q: resource, format |
| GET    | `/import/{import_id}`         | Get import metadata |                     |

**Export**

| Method | Path (under `/api`) | Summary                                | Notes |
| ------ | ------------------- | -------------------------------------- | ----- |
| GET    | `/export`           | Retrieves exported the given resource. |       |

|                                                  | Resources                                                                                                                                                                                                                                                            | Formats                                                             |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Import (upload → map columns → preview → import) | Account, Customer, Vendor, Item, ItemCategory, SaleInvoice, SaleEstimate, SaleReceipt, PaymentReceived, CreditNote, Bill, BillPayment, VendorCredit, Expense, ManualJournal, RecurringJournal, UncategorizedBankTransaction (`importable: true` in each `*.meta.ts`) | CSV, XLSX (`modules/Import/Import.controller.ts:34`)                |
| Export (`GET /export?resource=`)                 | The same list minus bank lines, plus InventoryAdjustment and WarehouseTransfer (`exportable: true`)                                                                                                                                                                  | CSV, XLSX, PDF via `accept` (`modules/Export/Export.controller.ts`) |

### 3.21 Webhooks and API keys

**Webhooks**

| Method | Path (under `/api`)         | Summary                              | Notes                         |
| ------ | --------------------------- | ------------------------------------ | ----------------------------- |
| POST   | `/webhooks`                 | Create a new webhook.                |                               |
| GET    | `/webhooks`                 | Retrieves the webhooks list.         | q: filter_by, page, page_size |
| PUT    | `/webhooks/{id}`            | Edit the given webhook.              |                               |
| DELETE | `/webhooks/{id}`            | Delete the given webhook.            |                               |
| GET    | `/webhooks/{id}`            | Retrieves the webhook details.       |                               |
| POST   | `/webhooks/{id}/toggle`     | Toggle the webhook active state.     |                               |
| GET    | `/webhooks/{id}/deliveries` | Retrieves the webhook delivery logs. | q: page, page_size            |

**Api keys**

| Method | Path (under `/api`)     | Summary                                 | Notes |
| ------ | ----------------------- | --------------------------------------- | ----- |
| POST   | `/api-keys/generate`    | Generate a new API key                  |       |
| PUT    | `/api-keys/{id}/revoke` | Revoke an API key                       |       |
| GET    | `/api-keys`             | Get all API keys for the current tenant |       |

`CreateWebhookDto`: `name`, `url`, `entity`, `events[]`, `method`, `headers[]` `{param_name, param_value}`, `secret`.
Delivery is queued (`WebhookDeliveryQueue`), signed with `X-Webhook-Signature: t=<unix>,v1=<HMAC-SHA256>` when a secret is set
(`modules/Webhooks/WebhookSignature.service.ts`, `processors/WebhookDelivery.processor.ts:48`), with a per-webhook delivery log.

| Entity                 | Events (`modules/Webhooks/WebhookEvents.registry.ts`)                                                                  |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `sale_invoice`         | created, edited, deleted, delivered, published, writtenoff, writtenoff_canceled                                        |
| `sale_estimate`        | created, edited, deleted, published, approved, rejected, converted_to_invoice (never fires today, see 3.4)             |
| `sale_receipt`         | created, edited, deleted, published, closed                                                                            |
| `payment_receive`      | created, edited, deleted, published                                                                                    |
| `credit_note`          | created, edited, deleted, opened, refund_created, refund_deleted, apply_to_invoices_created, apply_to_invoices_deleted |
| `bill`                 | created, edited, deleted, published, opened                                                                            |
| `bill_payment`         | created, edited, deleted, published                                                                                    |
| `vendor_credit`        | created, edited, deleted, opened, refund_created, refund_deleted, apply_to_bills_created, apply_to_bills_deleted       |
| `customer`, `vendor`   | created, edited, deleted, activated, opening_balance_changed                                                           |
| `item`                 | created, edited, deleted, activated, inactivated                                                                       |
| `item_category`        | created, edited, deleted                                                                                               |
| `inventory_adjustment` | created, deleted, published                                                                                            |
| `warehouse_transfer`   | created, edited, deleted, initiated, transferred                                                                       |
| **Missing**            | expenses, manual journals, bank transactions, reconciliations, accounts                                                |

### 3.22 Online payments and payment links

**Payment Links**

| Method | Path (under `/api`)                                      | Summary                                       | Notes |
| ------ | -------------------------------------------------------- | --------------------------------------------- | ----- |
| GET    | `/payment-links/{paymentLinkId}/invoice`                 | Get payment link public metadata              |       |
| POST   | `/payment-links/{paymentLinkId}/stripe_checkout_session` | Create card-payment provider checkout session |       |
| GET    | `/payment-links/{paymentLinkId}/invoice/pdf`             | Get payment link invoice PDF                  |       |

**Payment Services**

| Method | Path (under `/api`)                    | Summary                                                            | Notes |
| ------ | -------------------------------------- | ------------------------------------------------------------------ | ----- |
| GET    | `/payment-services`                    | Retrieves the payment services for the invoice.                    |       |
| GET    | `/payment-services/state`              | Retrieves the payment methods state (card-payment provider, etc.). |       |
| GET    | `/payment-services/{paymentServiceId}` | Retrieves a specific payment service details.                      |       |
| POST   | `/payment-services/{paymentMethodId}`  | Updates the given payment method.                                  |       |
| DELETE | `/payment-services/{paymentMethodId}`  | Deletes the given payment method.                                  |       |

**Card-payment provider (connect + webhooks)**

| Method | Path (under `/api`)        | Summary                                      | Notes |
| ------ | -------------------------- | -------------------------------------------- | ----- |
| POST   | `/webhooks/stripe-billing` | Listen to cloud billing webhooks             |       |
| GET    | `/stripe/link`             | Get card-payment provider Connect link       |       |
| POST   | `/stripe/callback`         | Exchange card-payment provider OAuth code    |       |
| POST   | `/stripe/account`          | Create card-payment provider account         |       |
| POST   | `/stripe/account_session`  | Create card-payment provider account session |       |
| POST   | `/stripe/account_link`     | Create card-payment provider account link    |       |
| POST   | `/webhooks/stripe`         | Listen to card-payment provider webhooks     |       |

Flow: the organization connects a card-payment account (`/stripe/link`, `/stripe/callback`, `/stripe/account*`), enables it
per invoice (`payment_methods[]`), shares the invoice link (`generate-link`), and the customer pays through a hosted
checkout (`POST /payment-links/{id}/stripe_checkout_session`, card only: `modules/PaymentLinks/CreateInvoiceCheckoutSession.ts:102`).
The provider webhook creates the payment received automatically (`modules/StripePayment/CreatePaymentReceivedStripePayment.ts`).
No ACH, no payout/deposit reconciliation.

### 3.23 PDF templates and document delivery

**Pdf Templates**

| Method | Path (under `/api`)                  | Summary                                    | Notes       |
| ------ | ------------------------------------ | ------------------------------------------ | ----------- |
| POST   | `/pdf-templates`                     | Create a new PDF template.                 |             |
| GET    | `/pdf-templates`                     | Retrieves the PDF templates.               | q: resource |
| DELETE | `/pdf-templates/{id}`                | Delete the given PDF template.             |             |
| GET    | `/pdf-templates/{id}`                | Retrieves the PDF template details.        |             |
| PUT    | `/pdf-templates/{id}`                | Edit the given PDF template.               |             |
| GET    | `/pdf-templates/state`               | Retrieves the PDF template branding state. |             |
| PUT    | `/pdf-templates/{id}/assign-default` | Assign the given PDF template as default.  |             |

Templates per `resource` (invoice, estimate, receipt, credit note, payment received) with branding (logo, colors, which
fields show). Delivery: `POST /{doc}/{id}/mail` (email, with `GET …/mail` for the prefilled form) and `…/notify-by-sms`.
PDFs: `GET /{doc}/{id}` with `accept: application/pdf`.

### 3.24 Other endpoints

**Notifications**

| Method | Path (under `/api`)           | Summary                                                      | Notes                                  |
| ------ | ----------------------------- | ------------------------------------------------------------ | -------------------------------------- |
| GET    | `/notifications`              | Retrieves the list of notifications for the current user.    | q: limit, offset, unreadOnly, category |
| GET    | `/notifications/unread-count` | Gets the count of unread notifications for the current user. |                                        |
| POST   | `/notifications/{id}/read`    | Marks a notification as read.                                |                                        |
| POST   | `/notifications/read-all`     | Marks all notifications as read for the current user.        |                                        |
| POST   | `/notifications/{id}/delete`  | Deletes a notification.                                      |                                        |

**Workspaces**

| Method | Path (under `/api`)                       | Summary                                           | Notes                                     |
| ------ | ----------------------------------------- | ------------------------------------------------- | ----------------------------------------- |
| GET    | `/workspaces`                             | List workspaces the authenticated user belongs to | q: includeInactive, currentOrganizationId |
| POST   | `/workspaces`                             | Create a new workspace                            |                                           |
| DELETE | `/workspaces/{organizationId}`            | Delete a workspace (owner only)                   |                                           |
| PUT    | `/workspaces/{organizationId}/inactivate` | Inactivate a workspace (owner only)               |                                           |
| PUT    | `/workspaces/{organizationId}/activate`   | Reactivate a workspace (owner only)               |                                           |
| GET    | `/workspaces/build/{buildJobId}`          | Get workspace build job status                    |                                           |
| PUT    | `/workspaces/default`                     | Set default workspace                             |                                           |

**Subscriptions**

| Method | Path (under `/api`)                     | Summary                                                  | Notes |
| ------ | --------------------------------------- | -------------------------------------------------------- | ----- |
| GET    | `/subscription`                         | Get all subscriptions for the current tenant             |       |
| GET    | `/subscription/plans`                   | Get the Bigcapital Cloud plan catalog                    |       |
| POST   | `/subscription/stripe/checkout_session` | Create a hosted checkout session for a subscription plan |       |
| POST   | `/subscription/stripe/portal_session`   | Create a billing portal session                          |       |
| POST   | `/subscription/stripe/sync`             | Synchronize a completed hosted checkout session          |       |
| POST   | `/subscription/change`                  | Change the subscription plan of the current organization |       |
| POST   | `/subscription/cancel`                  | Cancel the current organization subscription             |       |
| POST   | `/subscription/resume`                  | Resume the current organization subscription             |       |

**Views**

| Method | Path (under `/api`)               | Summary                      | Notes |
| ------ | --------------------------------- | ---------------------------- | ----- |
| GET    | `/views/resource/{resourceModel}` | Get the given resource views |       |

**resources**

| Method | Path (under `/api`)               | Summary                     | Notes |
| ------ | --------------------------------- | --------------------------- | ----- |
| GET    | `/resources/{resourceModel}/meta` | Retrieves the resource meta |       |

**misc**

| Method | Path (under `/api`) | Summary | Notes |
| ------ | ------------------- | ------- | ----- |
| GET    | `/date-formats`     |         |       |

**System**

| Method | Path (under `/api`) | Summary | Notes |
| ------ | ------------------- | ------- | ----- |
| GET    | `/system_db`        |         |       |

**AI assistant (not in the spec):** `GET /api/ai/status`, `POST /api/ai/chat`, `GET|POST /api/ai/conversations`,
`GET|DELETE /api/ai/conversations/{id}`, `PATCH /api/ai/conversations/{id}/messages/{messageId}/feedback`. Disabled unless
`ai.apiKey` is set (`packages/server/src/common/config/ai.ts`; **[live]** `{"enabled": false}`). Read-only analytics tools:
search records, financial summary, P&L breakdown, customer profitability, item performance, receivables, cash position,
inventory levels (`modules/AiAssistant/tools/ai-tools.factory.ts`).

---

## 4. Regenerating the OpenAPI spec and TypeScript SDK

| Step                  | Command / file                                                                                                                                                                                                                                                                   | Notes                                                                                                                                                                                                                                  |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Export the spec    | `pnpm --filter @bigcapital/server openapi:export` (script `ts-node -r tsconfig-paths/register src/cli.ts openapi:export`)                                                                                                                                                        | Boots the Nest app, so it needs a reachable database and queue store plus the env vars listed in `.github/workflows/generate-openapi.yml`. Writes `shared/sdk-ts/openapi.json` (`modules/CLI/commands/OpenApiExport.command.ts:38-44`) |
| 2. Generate types     | `pnpm --filter @bigcapital/sdk-ts generate` → `npx openapi-typescript ./openapi.json -o ./src/schema.ts`                                                                                                                                                                         | `shared/sdk-ts/package.json`                                                                                                                                                                                                           |
| 3. Build              | `pnpm --filter @bigcapital/sdk-ts build` (tsup, CJS + ESM + d.ts)                                                                                                                                                                                                                |                                                                                                                                                                                                                                        |
| All three             | `pnpm run generate:sdk-types` from the repo root (lerna runs the three steps)                                                                                                                                                                                                    | root `package.json:27`                                                                                                                                                                                                                 |
| CI                    | `.github/workflows/generate-openapi.yml` runs on pushes to `main`/`develop` touching `packages/server/src/**/*.ts`, spins up database + queue services, runs `generate:sdk-types`, and opens a PR `chore/update-openapi-sdk-types` if `shared/sdk-ts/` changed                   |                                                                                                                                                                                                                                        |
| What the SDK contains | `src/schema.ts` (generated `paths`/`components` types) plus hand-written per-resource wrappers (`src/sale-invoices.ts` etc.) exporting route constants and typed fetchers built on `openapi-typescript-fetch`, `withIdempotencyKey`, `toPdfDocument`, and case-transform helpers | `shared/sdk-ts/src/index.ts`, `fetch-utils.ts`                                                                                                                                                                                         |

Recommendation for `packages/web`: consume `@bigcapital/sdk-ts` types for paths and parameters but generate **response**
types that reflect snake_case (or apply the SDK's case transform on every response), because the spec describes camelCase
DTOs that never reach the wire.
