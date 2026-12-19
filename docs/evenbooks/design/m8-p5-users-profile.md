# M8 P5 "Users and roles, My profile" (G9, G23)

Owner: Core. Parent: [m8-web-parity.md](m8-web-parity.md) (G9, G23, slice P5). Coordinates with Team Banking's M8b
([m8-security-mfa.md](m8-security-mfa.md) §2.8). Status: built. P5a (engine) merged in PR #83; P5b (web) in PR #91.

Today the Gear's **Manage users** opens a placeholder, **Your account** opens a placeholder, and the profile menu's
**Profile** item opens the catch-all page. An owner cannot invite a bookkeeper or accountant from the new app, and
nobody can change their own name or password. P5 adds a Manage users page (Users and Roles tabs), a role editor
and a My profile page.

**P5 is not web-only, so it ships in two PRs.** Reading the engine turned up gaps the web app cannot cover
(§Engine gaps): the user and invite routes have **no permission check** (any signed-in member, Staff included,
can invite, change roles and delete users), there is **no change-password endpoint**, and nothing protects the
company owner or stops a user deleting themselves.

- **P5a, engine (first, its own PR):** E1 admin guard, E2 change password, E3 self/owner/last-admin protections
  plus an owner flag in the users list, E4 built-in roles read-only, and security audit events. New code in
  `packages/server/src/modules/ob/Members`; upstream edits limited to guard/interceptor decorator lines.
- **P5b, web (after P5a merges):** the screens below, in `packages/web`.

## Decisions

1. **Split.** P5a (engine) ships first as its own PR; P5b (web) starts after P5a merges. Acceptance criteria are
   split per slice.
2. **Managing users is Admin-only** (`manage all`, the predefined Admin role, same rule as Banking's security
   endpoints). No new `User` ability subject for now.
3. **Creating, editing and deleting roles is Admin-only** too, whatever `Role:*` abilities a custom role holds.
   Viewing roles keeps the upstream `Role:view` check.
4. **A password change ends every session of that user, and the current tab keeps working.** The
   engine can revoke JWTs: since M8a every token carries an issue time in milliseconds and the auth guard refuses
   tokens issued before `users.tokens_valid_after`. P5a reuses PR #67's `revokeUserTokens` (sets
   `tokens_valid_after`, ends pending two-step challenges) and deletes the user's open password-reset tokens in
   the same transaction. **API keys are not revoked:** they are separate credentials for integrations, and
   revoking them on a password change would break those integrations silently; the user revokes a key on its own
   when it leaks. Whether the user has two-step on
   is read in that transaction too. **Without two-step**, the endpoint returns a **new
   token issued after the revocation** (`AuthSigninService.signToken`, same lifetime class as the token that made
   the call: 1 day or 30 days), and the web app swaps it into the session. This is the "silent sign-in again",
   done by the engine rather than by calling `signin()` from the browser: it needs no second password send and leaves
   Banking's `signin.ts` untouched. **With two-step on**, the endpoint returns `signInRequired: true` and no
   token: the web app ends the session and goes to `/login`, where the person signs in with the new password and
   their second step. The web app does the same if the swap fails. In both cases `/login` shows the notice
   "Password changed. Sign in again."
5. **A user's email is read-only once their invitation is accepted**, for the user and for admins. (A pending
   invite's email can't be edited either: cancel and invite again.)
6. **Make owner (ownership transfer) is out of scope;** recorded as a follow-up.
7. E5 and E6 stay as recorded notes with no change.
8. **An Admin's API key can manage users** (decided in the P5a review: acceptable). The guard checks the role of
   the user the key belongs to, so a key created by an Admin can invite, edit, deactivate and delete members and
   edit roles, within the same self, owner and last-Admin rules. API keys can't change a password
   (`PASSWORD_API_KEY_NOT_ALLOWED`).

## Agreed with Team Banking (owners of the security screens)

1. My profile lives at `/account/profile`, beside `/account/security`. The profile menu gets a **Profile** entry
   to it, and the page links to **Sign-in & security** (`/account/security`).
2. The users list may show each member's two-step status (from `listMemberSecurity`, joined on the system user id),
   with a link to the security section. **"Reset two-step" stays in `SecuritySettingsSection`**; P5 does not build
   a second reset action or a second members list for security.
3. P5b does not change `SecurityPage.tsx`, `SecuritySettingsSection.tsx`, `ReauthDialog.tsx`, `two-step-api.ts`,
   `LoginPage.tsx` or `signin.ts`. It only links to them. In TopBar it changes only the **Profile** item's target
   and the name shown in the menu header. Banking reviews both PRs.
4. Banking's requirements for P5a:
   1. A password change sets `users.tokens_valid_after` (M8a §2.3) so existing JWTs die, and ends pending
      two-step challenges, by **reusing** the revocation service from PR #67 (`ob/Security/tokenRevocation.ts`
      `revokeUserTokens`), not a copy.
   2. A **shared "outranks" helper** for the owner/admin rules. Banking's `POST ob/users/:id/two-factor/reset`
      already blocks a non-owner admin from resetting the owner (`TWO_FACTOR_RESET_NOT_ALLOWED`, its own
      `outranks` in `AdminTwoFactorReset.service.ts`). P5a adds `ob/common/member-rank.ts` with the same semantics
      (`owner` 2 > `member` 1, from `user_tenants.role`) plus `companyRole(userId, tenantId)`, uses it in the
      `ob/Members` rules, and does not change Banking's code. Banking may switch to it later.
   3. **Security audit events** for user and role changes, written in the style of `mfa_reset_by_admin`: same
      `ob_auth_events` table and `AuthEventsService` (§Audit events).

## Screens, routes and placement (P5b)

QuickBooks-familiar placement (rule 4: workflow, layout and vocabulary only, never trade dress; and the team rule
"no copied QuickBooks text": all wording here is our own): user management is under the Gear's **Your company**
column as **Manage users**, with **Users** and **Roles** tabs. Your own profile is under the profile (avatar) menu
and the Gear's **Profile** column.

| Route                                   | Reached from                                                                       | Screen                                                                     |
| --------------------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `/settings/users` (`?tab=users\|roles`) | Gear → Your company → **Manage users** (link exists)                               | **Manage users**: header with **Add user**; tabs Users (default) and Roles |
| `/settings/users/roles/new`             | Roles tab → **New role**                                                           | **New role**: role editor                                                  |
| `/settings/users/roles/$roleId`         | Roles tab → role name or **Edit**                                                  | **Edit role** (custom roles) / read-only view (predefined Admin and Staff) |
| `/account/profile`                      | Profile menu → **Profile** (today `/$ profile`), Gear → Profile → **Your account** | **My profile**: name, email (read-only), password                          |

### Users tab

Table columns, in order: **Name** (full name; pending invites show the email in grey and "Invitation sent"),
**Email**, **Role** (`role_name`), **Status** (Active / Invited / Inactive badge), **Two-step** (On / Off,
admins only, from `listMemberSecurity`; a header link **Manage two-step** goes to `/settings?tab=advanced`,
where Banking's section lives), **Actions**.

Actions column: a primary **Edit** link and a ⋯ menu, items depend on the row:

| Row state         | Edit opens                                                                      | ⋯ menu                                          |
| ----------------- | ------------------------------------------------------------------------------- | ----------------------------------------------- |
| Active, accepted  | **Edit user** dialog: First name, Last name, Email (read-only), Role. **Save**. | **Make inactive** (owner only), **Delete user** |
| Inactive          | same                                                                            | **Make active** (owner only), **Delete user**   |
| Pending invite    | no Edit (the engine requires first/last name on edit; an invite has none)       | **Resend invitation**, **Cancel invitation**    |
| You               | **Edit** goes to `/account/profile` (role not editable for yourself)            | none                                            |
| The company owner | dialog as above, Role read-only ("The company owner is always an Admin")        | none                                            |

The owner row (`is_owner`, P5a) carries an **Owner** badge beside the name. Delete, Make inactive and Cancel
invitation confirm first ("Delete {name}? They lose access to this company. Their past transactions keep their
name."; "Cancel the invitation to {email}? The link in their email stops working.").

**Add user** opens the **Invite a user** dialog: Email, Role (select; default **Staff**, each option shows the
role description underneath), button **Send invitation**. Success toast "Invitation sent to {email}"; the row
appears as Invited. The engine takes only email and role (`PATCH /api/invite`); the person types their own name
when they accept (P1's `AcceptInvitePage`). Bulk invite (`POST /api/invite/bulk`) is not used in P5b.

### Roles tab

Table: **Role**, **Description**, **Users** (count from the users list), **Type** (Built-in / Custom), Actions:
**Edit** (custom) or **View** (built-in), ⋯ **Delete** (custom only; disabled with a tooltip "Move its users to
another role first" when the count is not 0). Button **New role**. Admin shows "Full access to everything" instead
of a permission grid: the engine grants Admin `manage all` by its slug and ignores its stored permissions.

### Role editor

Fields: **Role name**, **Description**, then **Permissions**: one row per subject from
`GET /api/roles/permissions/schema`, in schema order, label `subject_label`. Each row has a **Full access**
checkbox that ticks every ability in that row, then one checkbox per entry in `abilities` and `extra_abilities`
(label `label`, default `default` on a new role). A search box above the grid filters rows by label. Buttons
**Cancel**, **Save role**. Built-in roles open read-only with a note "Built-in roles can't be changed. Create a
custom role to choose permissions."

Save sends every checkbox (ticked and not ticked) so the stored grid matches the screen. On edit each item carries
the stored `permissionId` when one exists, so the engine's `upsertGraph` updates rather than duplicates.

### My profile

Title **My profile**. Sections, each with its own Edit/Save like Account and settings:

1. **Name**: First name, Last name, **Save** (`PUT /api/users/:id` on your own row, role and email unchanged,
   allowed for every role by the P5a guard). Updates the menu header immediately.
2. **Email**: read-only, "This is the email you sign in with." (Decision 5.)
3. **Password**: **Change password** opens Current password, New password ("at least 10 characters", show/hide),
   Confirm new password, **Save password**, and a note that changing it signs you out everywhere else, that
   with two-step verification you also sign in again here, and that your API keys keep working. On success
   without two-step the page stays open and shows "Password changed" for a minute; with two-step on you go to
   `/login` (Decision 4).
4. A link card **Sign-in & security**: "Two-step verification, passkeys and signing out of other devices" to
   `/account/security`.

Language is a company setting in the engine (tenant `metadata.language`), not per user, so it stays in Account
and settings; the profile has no language field.

The TopBar menu header today shows a fixture name (`CURRENT_USER` from `mocks/fixtures/company`). In API mode
P5b shows the signed-in user's name from `GET /api/auth/account` (already in `onboarding.ts` as `getAccount`);
demo mode keeps the fixture.

## Engine endpoints (wire is snake_case; requests are sent camelCase, as elsewhere in packages/web)

Errors: service errors `{ errors: [{ type, message }] }` via `parseApiError` → `ApiError.codes`; DTO errors 400
`{ message: [...] }`. `/api/users` needs the `user_seats` feature and `/api/roles` the `user_roles` feature
(`RequireSubscriptionFeature`); both are open on self-hosted stacks without a subscription, which is what CI runs.

### Existing (upstream), with the P5a guard noted

| Call                                        | Request                                                                             | Success                                                                                                                                                                                                 | Errors to map                                                                                                                              |
| ------------------------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /api/users` (open)                     | none (`page`, `page_size` ignored)                                                  | array of `{ id, first_name, last_name, email, active, system_user_id, role_id, invited_at, invite_accepted_at, is_invite_accepted, full_name, role_name, role_slug, role_description, is_owner (P5a) }` | none                                                                                                                                       |
| `GET /api/users/:id` (open)                 | none                                                                                | one user, same shape                                                                                                                                                                                    | `USER_NOT_FOUND`                                                                                                                           |
| `PUT /api/users/:id` (admin, or self)       | `{ firstName, lastName, email, roleId }` (all required)                             | `{ id, message }`                                                                                                                                                                                       | `EMAIL_ALREADY_EXISTS`, `CANNOT_AUTHORIZED_USER_MUTATE_ROLE` (own role), 400 empty name, P5a codes                                         |
| `DELETE /api/users/:id` (admin)             | none                                                                                | `{ id, message }` (also **cancels a pending invitation**: the invited row is deleted, the token dies with it)                                                                                           | `CANNOT_DELETE_LAST_USER` (last accepted user), P5a codes                                                                                  |
| `PUT /api/users/:id/inactivate`             | none                                                                                | `{ id, message }`                                                                                                                                                                                       | 403 owner-only (`UserActivationGuard`, unchanged), `USER_SAME_THE_AUTHORIZED_USER`, `USER_ALREADY_INACTIVE`                                |
| `PUT /api/users/:id/activate`               | none                                                                                | `{ id, message }`                                                                                                                                                                                       | 403 owner-only, `USER_ALREADY_ACTIVE`                                                                                                      |
| `PATCH /api/invite` (admin)                 | `{ email, roleId }`                                                                 | `{ invited_user, message }`                                                                                                                                                                             | `EMAIL_EXISTS` ("Someone with this email is already a user or invited."), 400 email                                                        |
| `POST /api/invite/users/:id/resend` (admin) | none                                                                                | `{ user, message }`                                                                                                                                                                                     | `USER_RECENTLY_INVITED` (sent in the last 5 minutes, or already accepted: "Wait a few minutes before sending it again."), `USER_NOT_FOUND` |
| `POST /api/invite/bulk` (admin)             | `{ invites: [{ email, roleId }] }`                                                  | `{ invited_users, failed_invites, message }` (not used by P5b; guarded so it is not a way around E1)                                                                                                    |                                                                                                                                            |
| `GET /api/roles` (`Role:view`)              | none                                                                                | array of `{ id, slug, name, description, predefined, permissions: [{ id, subject, ability, value }] }`                                                                                                  | 403                                                                                                                                        |
| `GET /api/roles/:id` (`Role:view`)          | none                                                                                | one role, same shape                                                                                                                                                                                    | `ROLE_NOT_FOUND`                                                                                                                           |
| `GET /api/roles/permissions/schema`         | none                                                                                | array of `{ subject, subject_label, description?, abilities: [{ key, label, default }], extra_abilities? }` (features the plan lacks are filtered out)                                                  | 403                                                                                                                                        |
| `POST /api/roles` (admin)                   | `{ roleName, roleDescription, permissions: [{ subject, ability, value }] }` (min 1) | `{ data: { id }, message }`                                                                                                                                                                             | `INVALIDATE_PERMISSIONS`, 400 empty name                                                                                                   |
| `PUT /api/roles/:id` (admin)                | same plus `permissions[].permissionId?`                                             | `{ data: { id }, message }`                                                                                                                                                                             | `INVALIDATE_PERMISSIONS`, `ROLE_NOT_FOUND`, `ROLE_PREFINED` (P5a)                                                                          |
| `DELETE /api/roles/:id` (admin)             | none                                                                                | `{ data: { id }, message }`                                                                                                                                                                             | `ROLE_PREFINED`, `CANNT_DELETE_ROLE_ASSOCIATED_TO_USERS`                                                                                   |
| `GET /api/auth/account`                     | none                                                                                | `{ id, first_name, last_name, email, ... }` (system user)                                                                                                                                               | 401                                                                                                                                        |
| `GET /api/ob/users/security` (Banking)      | none                                                                                | `{ users: [{ user_id, email, first_name, last_name, two_factor_enabled, methods, recovery_codes_remaining, last_sign_in_at }] }`, `user_id` = system user id                                            | 403 non-admin: the column is simply hidden                                                                                                 |

### New in P5a

| Call                                                                     | Request                                                             | Success                                                                                                                                                                                                                                                                                                                                                                          | Errors                                                                                 |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `POST /api/ob/auth/password` (tenant-agnostic, throttled like `/auth/*`) | `{ currentPassword, newPassword }` (new: 10-128, `IsValidPassword`) | `{ changed: true, signInRequired: false, token }`, or `{ changed: true, signInRequired: true }` without a token when two-step is on; in one transaction: new hash, `revokeUserTokens` (PR #67), open reset tokens deleted (API keys untouched); then, without two-step, a new token issued after the revocation, same lifetime class as the caller's; records `password_changed` | `CURRENT_PASSWORD_INVALID`, `PASSWORD_UNCHANGED` (new equals current), 400 length, 429 |
| `is_owner` on `GET /api/users` rows                                      |                                                                     | added by an `ob/Members` interceptor (`OwnerFlagInterceptor`) from `user_tenants.role = 'owner'` for this company                                                                                                                                                                                                                                                                |                                                                                        |

Guarded upstream routes get these new refusals (`ServiceError`, 400 unless noted): `MEMBERS_ADMIN_REQUIRED` (403),
`CANNOT_DELETE_SELF`, `MEMBER_OUTRANKS_YOU` (403: a non-owner admin acting on the owner), `OWNER_CANNOT_BE_REMOVED`,
`OWNER_MUST_STAY_ADMIN`, `EMAIL_READ_ONLY` (email change on an accepted user), `ROLE_PREFINED` on
`PUT /api/roles/:id`, `LAST_ADMIN_REQUIRED` (demoting, deactivating or deleting the last active Admin),
`MEMBERS_ID_INVALID` (a route id, or the edit body's `roleId`, that isn't a whole number, e.g. `5abc`), and the
engine's own `USER_NOT_FOUND` / `ROLE_NOT_FOUND` (404) for an id that doesn't exist.

**Ids (review fix).** The guard reads `:id` as digits only (`/^\d+$/`). It refuses a malformed id with
`MEMBERS_ID_INVALID` before any other check, and an admin acting on a user or role that doesn't exist with a 404,
rather than skipping its target checks and leaving the decision to the engine. A non-admin still gets 403 for a
missing target, so the 404 doesn't reveal which ids exist. The upstream `:id` params of user edit, delete and get
and of invite resend also gained `ParseIntPipe` (the roles routes already had it).

## Engine gaps and the P5a design

- **E1. Users, invite and role-mutation routes get an admin check.** `UsersController` and
  `UsersInviteController` carried no `AuthorizationGuard`/`PermissionGuard`, and there is no `User` ability subject,
  so user, invite and role changes were not limited to Admins (only activate/inactivate was owner-only). Role
  mutations were checked against `Role:create|edit|delete` only.
  Fix: `ob/Members` `MemberManagementGuard`, added with one `@UseGuards(...)` line per mutating route of
  `UsersController`, `UsersInviteController` and `RolesController` (three upstream files, one `UPSTREAM_DIFF.md`
  line each). Rule: `manage all` (Decisions 2 and 3); **one exception**: `PUT /api/users/:id` on your own row with
  role and email unchanged (so any user can save their own name). `GET /api/users` and `GET /api/users/:id` stay
  open: report schedules (`features/report-schedules/engine.ts`) list users for recipients.
- **E2. No change-password endpoint.** Only forgot/reset by mail exists. `POST /api/ob/auth/password` (Decision 4)
  checks the current password with bcrypt like `AdminTwoFactorReset.service.ts`, hashes with `Auth.utils`, and
  revokes through PR #67's `revokeUserTokens`, as `AuthResetPassword.service.ts` does.
- **E3 (safety).** The engine lets an admin delete themselves, delete or demote the company owner
  (`user_tenants.role = 'owner'`), and so leave a company with no admin. `CANNOT_DELETE_LAST_USER` only counts
  accepted users of any role. The guard adds, using the shared `outranks` helper: you can't delete yourself; a
  member can't edit, delete or demote someone who outranks them (the owner); the owner can't be deleted and keeps
  the Admin role; the owner can't be made inactive (already true: only the owner may, and not themselves). Since
  the owner is always an active Admin, a company always has an admin, which covers "can't remove the last admin".
  The guard also checks it explicitly (review fix), so it doesn't rest on an owner row always existing: before an
  Admin is demoted, made inactive or deleted, at least one **other** active Admin (role `admin`, `active`, invite
  accepted) must remain, or the request gets `LAST_ADMIN_REQUIRED`.
  The users list gains `is_owner` so the web app can show it.
- **E4. Built-in roles are editable.** `EditRoleService` never calls the predefined check (`DeleteRole` does), so
  `PUT /api/roles/:id` can rename Admin or rewrite Staff. The guard refuses it with `ROLE_PREFINED`.
- **E5 (noted, no change).** `PUT /users/:id` writes the email to the system user (`SyncTenantUserMutateSubscriber`)
  without checking other companies' accounts, and a name change updates only this company's user row plus the
  system user, not the same person's rows in other companies. Decision 5 removes the first path; the second goes
  in `KNOWN_ISSUES.md`.
- **E7 (fixed in the P5a review). Invites are recorded under the inviter's first company.**
  `SyncSystemSendInvite.subscriber.ts` took the invite's `tenant_id` from the inviter's system user
  (`users.tenant_id`, the company they signed up with), so an invite sent from a second company (created through
  `POST /api/workspaces`) was accepted into the first one. It now uses the request's company
  (`TenancyContext.getTenant()`), for invites and resends; covered by a two-company server e2e.
- **E6 (noted, no change).** `USER_RECENTLY_INVITED` means both "sent less than 5 minutes ago" and "already
  accepted". The web app offers Resend only on pending rows, so it maps the code to the wait message.

### Audit events

Written with `AuthEventsService` into `ob_auth_events`, in the style of `mfa_reset_by_admin`: `userId` = the
affected system user (null for role events), `actorUserId` = the signed-in user, `tenantId` = this company,
`detail` small and secret-free. Recorded by an `ob/Members` subscriber on the upstream events that already fire
(`inviteUser.sendInvite`/`resendInvite`, `tenantUser.onEdited`/`onDeleted`/`onActivated`/`onInactivated`,
role created/edited/deleted), so no upstream service changes. Agreed with Banking (approved 2026-12-14): every
event carries the **acting admin's company** `tenant_id` (m8-security-mfa.md §2.4), so it shows only in that
company's events list, and `detail` holds **only ids and role names**: no emails, names of people, passwords,
tokens or other secrets. Cost: no migration (`event` is `string(40)`); the
`ObAuthEventType` union in Banking's `Security.constants.ts` needs the new names added (a purely additive edit,
Banking approves in review), and Banking's "recent events" labels in `SecuritySettingsSection` need entries
(Banking's change; until then those rows show the raw event name).

| Event                                           | When                            | `detail`                                   |
| ----------------------------------------------- | ------------------------------- | ------------------------------------------ |
| `user_invited`                                  | invite sent                     | `{ tenant_user_id, role: slug }`           |
| `user_invite_resent`                            | invite resent                   | `{ tenant_user_id }`                       |
| `user_invite_cancelled`                         | pending user deleted            | `{ tenant_user_id }`                       |
| `user_role_changed`                             | edit with a different `role_id` | `{ tenant_user_id, from: slug, to: slug }` |
| `user_deleted`                                  | accepted user deleted           | `{ tenant_user_id, role: slug }`           |
| `user_deactivated`                              | inactivate                      | `{ tenant_user_id }`                       |
| `user_activated`                                | activate                        | `{ tenant_user_id }`                       |
| `role_created` / `role_edited` / `role_deleted` | role mutations                  | `{ role_id, name }` (the role's name)      |
| `password_changed`                              | E2 success                      | none                                       |

**`password_changed` and its company.** `POST /api/ob/auth/password` is tenant-agnostic (a password belongs to the
person, not to one company), so the request may carry no `organization-id`. The event uses
`AuthEventsService.signinTenantId(userId)`, the company the user signs in to (default company, then the system
user's company, then the first active membership), the same company Banking's sign-in events use. So a password
change shows next to that user's sign-in events in one company's list, rather than being stored with no company
(which no admin can see) or copied into every company the person belongs to.

**Transactions.** The password change writes its event inside the write transaction, and it checks the current
password on the user row locked with `SELECT ... FOR UPDATE` in that same transaction, so the check and the write
are atomic. Member and role events are written by the subscriber **after** the engine's own transaction, not
inside it (open point from the P5a review): the role and user writes run on the company's tenant database, while
`ob_auth_events` is in the system database, so one transaction can't hold both, and moving them inside would mean
changing upstream services. A failed event write is logged and never fails the change; an event without a company
(no `organization-id` in the request context) is stored with `tenant_id` null and logs a warning.

### P5a tests (written first)

`packages/server/test/ob-members.e2e-spec.ts`: Staff gets 403 on invite, bulk invite, resend, edit of another
user, delete, role create/edit/delete; a custom role with `Role:edit` still gets 403 on role edit; Staff can save
own name, not own email or role; admin can't delete self; a non-owner admin can't edit, demote or delete the owner;
owner-only activation unchanged; accepted user's email can't change; built-in role edit refused; `is_owner` is true
on exactly one row; audit events written for each action with actor and target. Password change: wrong current
password, too short, same as current; success makes the old token fail with 401, ends a pending two-step challenge,
leaves the user's API keys working, and the returned token works. Audit events carry the acting admin's company
and no secrets. Unit specs for `MemberManagementGuard` rules and
`member-rank.ts`. Not accounting rules, so no new invariant check; the invariant script must still pass.

## P5b: permissions and guarding in the web app

- **Manage users** is visible to everyone in the Gear; for a non-admin the page shows the users list read-only with
  a banner "Only an admin can add or change users." and every action disabled with that tooltip.
- Add user, Edit, Delete, Resend, Cancel, New/Edit/Delete role: `can('all', 'manage')`. Make active/inactive: the
  signed-in user is the owner (the row with `is_owner` whose `system_user_id` equals `GET /api/auth/account`'s
  `id`). Row rules mirror the engine (self, owner).
- Roles tab: shown when `can('Role', 'View')`, mutations admin-only.
- Two-step column: shown only when `listMemberSecurity` succeeds (admins).
- While `useCan` loads, actions show disabled (never flash then vanish); an unreadable role allows and lets the
  engine refuse, as `lib/permissions.ts` already does.
- Demo mode: Manage users and My profile show fixture users and roles; actions update the in-memory sample data.

## P5b: data / http layer additions

- `src/data/engine/members.ts`: `listUsers`, `getUser`, `editUser`, `deleteUser`, `activateUser`,
  `inactivateUser`, `inviteUser`, `resendInvite`, `listRoles`, `getRole`, `permissionsSchema`, `createRole`,
  `editRole`, `deleteRole`, `changePassword`; normalised into types in `data/types.ts` (`TeamUser` with
  `status: 'active' | 'invited' | 'inactive'` and `isOwner`, `TeamRole`, `PermissionSubject`).
- `src/features/users/`: `ManageUsersPage`, `UsersTab`, `RolesTab`, `InviteUserDialog`, `EditUserDialog`,
  `RoleEditorPage`, `role-grid.ts` (schema + stored permissions → grid state → request payload; pure, tested),
  `user-rules.ts` (which actions each row offers; pure, tested).
- `src/features/profile/ProfilePage.tsx` (+ `ChangePasswordForm`): on success stores the returned token through
  the session module's existing setter, keeps the remember-me choice, drops the abilities cache; falls back to
  `/login` with the notice if anything fails. Route lazy, under `appLayout`.
- `src/lib/api/errors.ts` `KNOWN`: every code in the tables above with our wording.
- `router.tsx`: `/settings/users`, `/settings/users/roles/new`, `/settings/users/roles/$roleId`,
  `/account/profile`. `GearMenu.tsx`: **Your account** → `/account/profile`. `TopBar.tsx`: **Profile** →
  `/account/profile`, header name from the account.
- Report schedules keep their own `GET /api/users` mapper; P5b does not refactor it.

## Edge cases

1. Yourself: no delete, no make inactive, no role change, no email change; Edit goes to My profile.
2. Owner: no delete, role fixed to Admin, can't be made inactive; only the owner activates/inactivates others; a
   non-owner admin can't edit the owner at all.
3. Last admin: guaranteed by rule 2; the engine also refuses deleting the last accepted user.
4. Pending invite: Resend (refused within 5 minutes, message), Cancel (delete). Can't be edited; to change the
   role or email, cancel and invite again (the dialog says so). Links expire after 24 h; Resend issues a new one.
5. Inviting an email that is already a user or a pending invite: `EMAIL_EXISTS` on the Email field.
6. Inactive users can't sign in (`1f36aedf6`); they stay in lists and on past transactions.
7. Deleting a role that has users: Delete disabled, and the engine refuses with
   `CANNT_DELETE_ROLE_ASSOCIATED_TO_USERS`.
8. A role saved with no ticks: allowed (the payload's min-1 rule is met by sending unticked items).
9. Your own role changed by an admin while you are signed in: the engine purges its ability cache
   (`PurgeUserAbilityCache`); the web drops its cache on the next 403 and on sign-in.
10. Password change: wrong current password shows on that field. Success keeps this tab signed in with the new
    token; other tabs and devices hit 401 and sign out; API keys keep working; two-step users get no
    new token: this tab goes to sign-in too, with "Password changed. Sign in again."
11. Accounts created through Google sign-in may have no usable password. Build step for P5a: check what the
    engine stores for them; if there is none, `CURRENT_PASSWORD_INVALID` comes back and the form points to
    "Forgot password?" to set one.

## P5b tests

Vitest (`src/features/users/*.test.ts(x)`, `src/features/profile/*.test.tsx`, `src/data/engine/members.test.ts`):

1. Each engine call: method, path, camelCase body, snake_case response normalised (`stubEngine`).
2. `user-rules`: actions per row state (active, inactive, pending, self, owner) and per viewer (owner, admin,
   staff, loading, unreadable).
3. `role-grid`: schema + stored permissions → grid; Full access toggles a row; payload includes unticked items and
   `permissionId` for stored ones; built-in roles read-only.
4. Error mapping for every code in the tables, including the P5a codes.
5. Non-admin view: banner and disabled actions; two-step column hidden when `listMemberSecurity` 403s.
6. Profile: name save updates the header; password schema (10-128, confirm matches); success swaps the token and
   stays on the page; a failed swap lands on `/login` with the notice.

Playwright (live engine, CI web e2e job with Mailpit):

- `e2e/users-roles.spec.ts`
  - **Invite, accept, change role, deactivate, delete**: owner (`newCompany()`) opens Gear → Manage users,
    invites with role Staff, the row shows Invited; Resend shows the wait message; read the link from Mailpit,
    accept in a second browser context; the owner sees the user Active; changes the role to a custom role; makes
    the user inactive (the user's API sign-in now fails); makes active; deletes.
  - **Cancel invitation**: invite, cancel, the mailed link shows the invalid-invitation message.
  - **Role editor**: create "Bookkeeper" with Invoices view/create only, assign it, sign in as that user (API
    token) and see Create invoice allowed and Bills hidden; built-in Admin opens read-only; deleting a role in use
    is disabled.
  - **Staff sees actions disabled**: a Staff user opens Manage users, sees the banner and disabled Add user/Edit.
  - **Owner badge and two-step column**: present for the owner; the column links to `/settings?tab=advanced`.
- `e2e/profile.spec.ts`
  - **Change name**: profile menu → Profile → save a new name; the menu header shows it.
  - **Change password**: change it; the page stays signed in and a later navigation works; a token taken before
    the change now gets 401; the new password signs in through the API and the old one fails. Wrong current
    password shows the field error.
  - **Sign-in & security link** opens `/account/security`.

## Acceptance criteria

### P5a (engine PR, first)

1. Staff, and a custom role holding `Role:*` abilities, get 403 on every user, invite (single, resend, bulk) and
   role mutation; admins succeed. `GET /api/users` stays readable by every member (server e2e).
2. Any user can change their own first and last name through `PUT /api/users/:id`, but not their own role or
   email (server e2e).
3. Nobody can delete themselves; a non-owner admin can't edit, demote or delete the owner; the owner can't be
   deleted, demoted or made inactive; so every company keeps an active Admin. Rules use the shared `outranks`
   helper in `ob/common/member-rank.ts`; Banking's code is unchanged (server e2e + unit).
4. `GET /api/users` rows carry `is_owner`, true on exactly one row (server e2e).
5. An accepted user's email is refused on edit with `EMAIL_READ_ONLY` (server e2e).
6. Built-in roles can't be edited or deleted (server e2e).
7. `POST /api/ob/auth/password` checks the current password and length; on success it sets
   `users.tokens_valid_after` and ends pending two-step challenges through PR #67's `revokeUserTokens` (not a
   copy) and deletes open reset tokens, leaves the user's API keys working, and returns a working token issued after the
   revocation, or `signInRequired` and no token when two-step is on; the old token gets 401 and the old password fails (server e2e).
8. Invites, resends, cancellations, role changes, deletes, deactivations, activations, role mutations and password
   changes each write one `ob_auth_events` row with actor, target, the acting admin's company and a detail of
   ids and role names only (server e2e).
9. Upstream edits are limited to decorator lines on `UsersController`, `UsersInviteController` and
   `RolesController`, each listed in `UPSTREAM_DIFF.md`, plus the additive event names in Banking's
   `Security.constants.ts` (approved by Banking); everything else is under `modules/ob/`.
10. Server unit and e2e suites pass, the web e2e suite still passes (P1's invite spec included), and the invariant
    script passes against a live stack.

### P5b (web PR, after P5a merges)

1. Gear → Manage users opens `/settings/users` with Users and Roles tabs; Gear → Your account and the profile
   menu's Profile open `/account/profile`, which links to Sign-in & security.
2. An admin invites a user by email with a role; the invited user accepts from the mailed link and appears Active
   (e2e).
3. An admin resends or cancels a pending invitation; a cancelled link no longer works (e2e).
4. An admin changes another user's role; the owner makes a user inactive and active again; an admin deletes a
   user (e2e).
5. The web app never offers deleting yourself, changing your own role, changing an accepted user's email, or
   deleting, demoting or deactivating the owner; the owner row shows an Owner badge (vitest + e2e).
6. A non-admin sees Manage users read-only with actions disabled (e2e).
7. Admins create, edit and delete custom roles with a permission grid built from the engine schema; built-in
   roles open read-only; a role's permissions take effect for its users (e2e).
8. A user changes their own first and last name and sees it in the profile menu (e2e).
9. A user changes their password and the current tab keeps working; a token from before the change no longer
   works; the new password signs in and the old one doesn't (e2e).
10. Admins see each member's two-step status with a link to Banking's security section; Reset two-step exists
    only in `SecuritySettingsSection`; Banking's files listed above are unchanged (diff check).
11. `pnpm --filter @evenbooks/web test`, `typecheck`, `lint`, the new e2e specs and the full web e2e suite pass
    against a live stack; the invariant script passes. Our own wording throughout (rule 4 and the "no copied
    QuickBooks text" rule); no QuickBooks text or branding.

## Out of scope

- Changing the sign-in email, by the user or an admin (Decision 5): needs a confirmation mail to the new address
  and a system-wide uniqueness check (E5).
- Per-user language or date format (company settings in the engine).
- QuickBooks-style user types beyond roles (reports-only users, time-tracking-only users, accountant firm
  access): roles cover them. "Invite your accountant" as its own flow is post-1.0 (parity doc: My accountant).
- A `User` ability subject so custom roles can manage users (Decision 2).
- Bulk invite UI, user seat limits and billing.
- Two-step settings and reset (Banking's M8b), sign-in page changes, the audit log page (G28).
- Profile photo, phone number, notification preferences.

## Follow-ups

- **Make owner (ownership transfer)** (Decision 6): an owner hands ownership to another active Admin, with
  password re-entry and an audit event. Needs an engine flow (`user_tenants.role` swap in one transaction).
- Banking may switch `AdminTwoFactorReset.service.ts` to the shared `outranks` helper.
- Banking adds labels for the new audit event names in the recent-events list.
- E5: name changes don't reach the same person's user rows in other companies (`KNOWN_ISSUES.md`).
- **Done:** the member guard fails closed when the current company is unknown (`MEMBERS_COMPANY_UNKNOWN`, 403)
  instead of skipping the owner and rank checks.
- **Done:** an accepted user's email is compared exactly, as sign-up and the engine's edit store it (no trimming or
  case folding), so any change to the stored string is refused with `EMAIL_READ_ONLY`.
- **Done:** the guard itself refuses a change to your own role (`CANNOT_AUTHORIZED_USER_MUTATE_ROLE`), not only the
  engine.
- **Done:** the web client signs out on a 401 only when the request carried the current token, so a request still in
  flight with the old token during a password-change token swap no longer ends the new session.
- **Done:** the "Password changed" note is kept in sessionStorage for the signed-in person and cleared on sign-out,
  not in a module-level variable.
- **Done:** the users-and-roles Playwright spec shows the bills request succeeding as Staff before the role change
  and refused (403) after it.
