# M8: create another company in the web app (2026-12-15)

Status: implemented on branch `ws/m8-create-company` (Team Core); open questions decided below. Closes the open gap noted in step 5 of
[m8-classic-readiness.md](m8-classic-readiness.md) and the dropped "invite step after Create workspace" case in
[m8-classic-e2e-port.md](m8-classic-e2e-port.md).

## Problem

A signed-in user can switch between their companies (P9b part 1, PR #111) and set up their first company after
sign-up (P1, PR #72), but the web app cannot create a second company. The top-bar switcher shows a disabled
"Add a company…" item (`packages/web/src/app/CompanySwitcher.tsx:92`). Classic can, through its "Create workspace"
drawer, which ends with an optional step to invite people. Classic cannot be removed while this is missing.

## What the engine already offers

All routes are in `packages/server/src/modules/EE/Workspaces/Workspaces.controller.ts` (`WorkspacesModule` is
registered in `App.module.ts:312`). They are tenant-agnostic: no `organization-id` header is needed.

| Route                              | Where                                                      | What it does                                                                                                                                                                                                                                                                                                                                                                              |
| ---------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/workspaces`             | controller `:96`, `CreateWorkspace.service.ts:40-88`       | Body = `CreateWorkspaceDto`, which is `BuildOrganizationDto` (`Organization/dtos/Organization.dto.ts:48`): the same fields as `/organization/build`. In one system-DB transaction it creates the tenant row, links the caller with `role: 'owner'` in `user_tenants` and saves the metadata; then it enqueues the build job. Returns `{ organizationId, jobId }` (not wrapped in `data`). |
| `GET /api/workspaces/build/:jobId` | controller `:208`, `GetBuildOrganizationJob.service.ts:62` | Job state (`isCompleted`, `isRunning`, `isWaiting`, `isFailed`, `progress`). 404 unless the caller is a member of the company the job builds (`:33-52`).                                                                                                                                                                                                                                  |
| `GET /api/workspaces`              | controller `:65`                                           | The caller's companies with `isReady`, `isBuildRunning`, `buildJobId`, `role` (`owner`/`member`) and metadata (`WorkspaceResponse.dto.ts:14`). Already used by the switcher (`packages/web/src/data/engine/companies.ts`).                                                                                                                                                                |
| `PUT /api/workspaces/default`      | controller `:229`                                          | Sets the company sign-in opens by default (`AuthSignin.service.ts:127-145`). Not used by this flow.                                                                                                                                                                                                                                                                                       |
| `POST /api/organization/build`     | `Organization/Organization.controller.ts:69`               | Builds the company named by the `organization-id` header if it is not built and not building. Used here only to retry a failed build of the new company.                                                                                                                                                                                                                                  |

How the new company is built: the `OrganizationBuildQueue` worker (`Organization/processors/OrganizationBuild.processor.ts:28`)
creates the tenant database, migrates and seeds it, then emits `organization.build`; `SyncSystemUserToTenant`
copies the creator into the new tenant with the **admin** role (`SyncSystemUserToTenant.service.ts:25-39`), so the
creator can invite people right away. On failure the processor unlocks the build (`revertBuildRunJob`) and the job
is marked failed, so a retry through `/organization/build` is possible.

How the user switches in: the tenancy guard accepts any company the user is a member of in `organization-id`
(`Tenancy/TenancyGlobal.guard.ts:58-74`), so switching is only a session change in the web app
(`packages/web/src/lib/auth/switch-company.ts`). Nothing on the server changes.

Who may create: any signed-in user, whatever their role in the current company. The new company is separate; they
become its owner and admin. This matches the product model (one sign-in, many companies). Limits: only the global
request throttle (`common/config/throttle.ts`); the engine has no per-user company count.

## What classic does

`packages/webapp/src/ee/workspaces/containers/CreateWorkspaceDrawer/`: a three-step drawer opened from the
workspaces sidebar ("Create workspace"):

1. **Workspace** form (`CreateWorkspaceForm.tsx`): name, location, currency, time zone, fiscal year → `POST /workspaces`.
2. **Building** (`BuildingWorkspaceStep.tsx`): polls `GET /workspaces/build/:jobId` every 2 s; shows a failure message.
3. **Invite** (`InviteUsersStep.tsx`): rows of email + role (default Staff), `POST /invite/bulk` sent with the new
   company's `organization-id`; on partial failure only the failed rows stay for a retry. Closing the drawer does
   not switch company.

## Flow in the web app

Entry points (both for API sessions only; in sample data the item stays disabled with the hint "Not available
with sample data"):

- Top-bar company switcher: enable **Add a company…** (below the list).
- Gear → Switch company page (`features/companies/SwitchCompanyPage.tsx`): an **Add a company** button under the list.

Both go to a new full-page route `/companies/new` under `formLayout` (no sidebar; Close returns to the previous page).
The page is a small state machine like `SetupCompanyPage`: `form → building → ready → invite → Home`, plus `failed`.

1. **Form.** The same fields, defaults and validation as first-time setup: Business name, Industry (optional),
   Country, Home currency (follows country), First month of fiscal year, Time zone. Refactor: move the form body of
   `SetupCompanyPage.tsx:238-331` into `features/onboarding/CompanyDetailsForm.tsx` (props: `onSubmit`, `submitLabel`,
   `serverError`) and the request body mapping of `buildOrganization()` into a shared `toBuildBody(values)`, so both
   pages send identical payloads. Title "Add a company", intro "This creates a separate set of books. You'll be its
   owner." Submit "Create company".
2. **Building.** New `createCompany(input)` in `data/engine/companies.ts` → `POST /api/workspaces` returns
   `{ organizationId, jobId }`. Poll with the existing `pollBuild()` (`setup-logic.ts:252`), giving it
   `jobStatus = workspaceBuildStatus` (`GET /api/workspaces/build/{jobId}`) and, instead of `currentOrganization`,
   a reader that finds the new company's row in `GET /api/workspaces` and maps it to `OrganizationStatus`. Same three
   progress steps and timeout. Store `{ owner, organizationId, jobId }` under a separate sessionStorage key (owner =
   user id, not company) so a reload resumes the poll. Leaving the page is safe: the company appears in the switcher
   once ready (`mapWorkspaces` already hides unready rows).
3. **Ready.** Invalidate `['companies']`, then `switchCompany(organizationId)`. The session listener clears the query
   cache; the user is now in the new company. The default company is not changed.
4. **Invite (optional).** Title "Invite people to {name}", text "They'll get an email with a link to join. You can do
   this later from Manage users." One email + role row at a time, reusing the Manage users invite (`members.inviteUser`,
   `PATCH /api/invite`, roles from `GET /api/roles`, Staff preselected) and its validation. Each sent address is
   listed with a check; a failed send keeps the email and role with the error under the row, and **Send invite**
   retries it once. Buttons: **Send invite**, **Done** (go to Home), link "Skip for now" (Home). Because the session
   already points at the new company, the request carries its `organization-id` with no header override.
5. **Failed.** "We couldn't finish setting up {name}." with **Try again**, which re-runs the build of the same company
   (`POST /api/organization/build` with the new company's `organization-id` and the saved form values) and returns to
   Building; and **Back** (no new company is created on retry).

Wording above is ours; the only fixed terms are field names and standard accounting terms.

## Engine changes

One small Evenbooks module, no upstream edits beyond registering it:

- `packages/server/src/modules/ob/Companies/`:
  - `SignedInSessionOnly.guard.ts` (an `APP_GUARD`): workspace routes require a signed-in session. Every route of the
    engine's `WorkspacesController` (list, create, build status, default, delete, activate, inactivate) refuses a
    request authenticated with an API key with `SIGNED_IN_SESSION_REQUIRED` (403). Other routes are not affected.
  - `CompanyCreationPolicy.interceptor.ts` (an `APP_INTERCEPTOR`, the pattern of `ob/Void/Void.module.ts:40`), matching
    `POST /workspaces` by controller and handler. It runs after the auth guards, so `userId` is known. In order:
    1. `EMAIL_NOT_CONFIRMED` (400) when the user's `verified` is false (the route itself ignores verification). This
       check runs before any lock or pinned connection is taken.
    2. A per-user MySQL named lock (`GET_LOCK('evenbooks_company_create_<userId>', 0)`) on one pinned system-DB
       connection, held across the remaining checks **and** the create, so two requests of the same user can't both
       pass. Timeout 0: when another add-a-company request of the user holds it, the request is refused at once with
       `COMPANY_CREATE_BUSY` (409, "try again in a moment"); nothing waits while holding a pool connection. The lock and
       the connection are released in `finally`, also on errors.
    3. `COMPANY_LIMIT_REACHED` (400) when the user already owns `EVENBOOKS_MAX_COMPANIES_PER_USER` companies (count of
       `user_tenants` rows with `role = 'owner'` whose tenant is not being deleted; default 25, `0` = no limit).
    4. `COMPANY_BUILD_IN_PROGRESS` (400) when a company the user owns is still building (one build at a time per
       user). "Building" = not built and either a started build (`build_job_id`) or a build job of the user still in
       the BullMQ queue (a new company's tenant row only records the job once the worker picks it up).
  - The limit only stops new companies: listing, switching, build status, retrying a build and every tenant route keep
    working for a user at or over the limit.
- The rules live in pure functions (`Companies.rules.ts`: `companyCreationRefusal`, `summarizeOwnedCompanies`,
  `maxCompaniesPerUser`, route matching) with unit specs.
- Register `ObCompaniesModule` in `App.module.ts` (one line, plus a row in `docs/evenbooks/UPSTREAM_DIFF.md`); the env
  var is documented in `.env.example` and `docs/evenbooks/INSTALL.md`.
- No migration, no new route, no change to `RoutePermissions.allowList.ts` (the route is already listed there).
- Web shows the codes as plain messages on the form ("Confirm your email before adding a company.",
  "You've reached the most companies one sign-in can own here. Ask your administrator.", "Another company is
  still being set up. Wait for it to finish.", "A company is already being added for you. Try again in a moment.").

Tenant isolation: unchanged. The new company gets its own database; membership is only the creator's owner row;
the build-status route already hides other users' jobs; switching relies on the existing membership check. No
accounting rules change, so `accounting_invariants.py` needs no new check (the existing checks run against the new
company in the e2e run).

## Test plan

- **Server Jest unit:** `companyCreationRefusal` (verified, under/at limit, limit 0, building company, deleting
  companies not counted); interceptor passes through other routes and methods (a user over the limit keeps list,
  build status and retry); the lock is taken and released (also on refusal and on a failed create), a busy lock is
  refused at once with 409, the email check takes no lock, two concurrent creates one below the limit give exactly
  one success; the guard refuses an API key on workspace routes only.
- **Server Jest e2e** (`packages/server/test/ob-companies.e2e-spec.ts`): an API-key request to each `/workspaces`
  route is refused (403) and a session request works; create a second company, poll the job to completion, list
  shows it ready with `role: owner`; tenant calls with its `organization-id` work; another user gets 404 on the job and
  401/403 with its `organization-id`; unconfirmed email, one-build-at-a-time and over-the-limit refusals, with list,
  build status and switching still working over the limit; two concurrent creates one below the limit add exactly
  one company.
- **Web vitest:** `createCompany` and `workspaceBuildStatus` mapping and same body as setup (`companies.test.ts`); the
  auth middleware keeps a call's own `organization-id` (`client.test.ts`); the workspace-row status
  reader with `pollBuild` (ready, failed, job 404 then ready); `CreateCompanyPage.test.tsx` (required fields shared
  with setup, the three refusal codes shown, building → switch called with the new id, invite step skip and send);
  `SetupCompanyPage.test.tsx` keeps passing after the form extraction; the switcher item is enabled for API sessions
  and disabled in sample data.
- **Web e2e** (`packages/web/e2e/create-company.spec.ts`, live stack): from the switcher, add a company with an
  invented name, wait for it to build, land in it (top bar shows the new name, the old company is still in the list).
  Ported classic case: on the invite step an invalid email is refused before any request; Staff is preselected; a
  failed invite (routed to 500 once) keeps the email and role and the retry sends exactly once; the request's
  `organization-id` is the new company's id. Then Done → Home of the new company.

Acceptance criteria:

1. "Add a company…" in the switcher and on the Switch company page opens `/companies/new` (API sessions only).
2. The form matches first-time setup field for field; both pages send the same body.
3. A created company builds, the user is switched into it, and Home shows its name; the previous company is unchanged.
4. The optional invite step sends invitations in the new company; failed ones can be retried without duplicates.
5. A reload during the build resumes it; a failed build can be retried without creating another company.
6. The engine refuses creation for an unconfirmed email, above the per-user limit, and while another build runs.
7. Targeted vitest and Jest, the new e2e spec, the existing `get-in.spec.ts` and the invariant script pass on a live stack.

## Doc updates in the implementation PR

- `m8-classic-readiness.md` step 5: replace the "Open gap found there" sentence with "closed by
  [m8-create-company.md](m8-create-company.md)".
- `m8-classic-e2e-port.md`: in the workspace-invites row, change "drop (the step)" to "port: web
  (`create-company.spec.ts`, invite step after Add a company)".
- `ROADMAP.md`, the Team Core M8 web-parity entry only: add "Add a company (switcher and Switch company page, build
  progress, switch in, optional invite step; per-user limit `EVENBOOKS_MAX_COMPANIES_PER_USER`)".
- `UPSTREAM_DIFF.md`: the `App.module.ts` registration row.

## Decisions (were open questions)

- **Limit:** `EVENBOOKS_MAX_COMPANIES_PER_USER`, default 25, configurable by env (`0` = no limit, `1` = no second
  company). Only creation is limited; a user at or over it keeps full access to every existing company.
- **Closed sign-up:** `SIGNUP_DISABLED` does not restrict existing users from adding companies. _Changed 2026-12-18, then
  reverted 2026-12-19:_ neither it nor the system admin's switch (see [SYSTEM_ADMIN.md](../SYSTEM_ADMIN.md)) restricts a
  signed-in user adding a company; they stop new people signing up.
- **Abandoned failed builds:** out of scope (follow-up below); the failed company is hidden from the switcher.
- **Retry header:** confirmed that the web auth middleware overwrote a passed `organization-id`. It now keeps an
  `organization-id` the call sets itself, and `request()` has an explicit `organizationId` option, used only by the
  retry (`buildOrganization(values, organizationId)`). Every other call still goes to the open company.
- **Workspace routes require a signed-in session** (all of them), enforced in `ob/Companies` with no upstream route
  file edits.

## Follow-ups

- Clean up companies whose build failed and that the user abandoned (the owner can delete one; classic did not).
- The per-user lock uses one pool connection per in-progress create; a dedicated lock connection is a possible later
  refinement.
