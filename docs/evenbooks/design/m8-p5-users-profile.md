# M8 P5 "Users and roles, My profile" (G9, G23)

Owner: Core. Parent: [m8-web-parity.md](m8-web-parity.md) (G9, G23, slice P5). Coordinates with Team Banking's M8b
([m8-security-mfa.md](m8-security-mfa.md) §2.8). Status: design, not built.

Today the Gear's **Manage users** opens a placeholder, **Your account** opens a placeholder, and the profile menu's
**Profile** item opens the catch-all page. An owner cannot invite a bookkeeper or accountant from the new app, and
nobody can change their own name or password. P5 adds a Manage users page (Users and Roles tabs), a role editor
and a My profile page.

**P5 is not web-only.** Reading the engine turned up three gaps that the web app cannot cover (§Engine gaps): the
user and invite routes have **no permission check** (any signed-in member, Staff included, can invite, change roles
and delete users), there is **no change-password endpoint**, and nothing protects the company owner or stops a
user deleting themselves. P5 adds one small `ob/` module (`ob/Members`) and decorator lines on two upstream
controllers. Everything else is web.

## Agreed with Team Banking (owners of the security screens)

1. My profile lives at `/account/profile`, beside `/account/security`. The profile menu gets a **Profile** entry
   to it, and the page links to **Sign-in & security** (`/account/security`).
2. The users list may show each member's two-step status (from `listMemberSecurity`, joined on the system user id),
   with a link to the security section. **"Reset two-step" stays in `SecuritySettingsSection`**; P5 does not build
   a second reset action or a second members list for security.
3. P5 does not change `SecurityPage.tsx`, `SecuritySettingsSection.tsx`, `ReauthDialog.tsx`, `two-step-api.ts`,
   `LoginPage.tsx` or `signin.ts`. It only links to them. In TopBar it changes only the **Profile** item's target
   and the name shown in the menu header (see Screens). Banking reviews the PR.

## Screens, routes and placement

QuickBooks-familiar placement (rule 4: workflow, layout and vocabulary only; our own wording, no copied text or
artwork): user management is under the Gear's **Your company** column as **Manage users**, with **Users** and
**Roles** tabs. Your own profile is under the profile (avatar) menu and the Gear's **Profile** column.

| Route                                   | Reached from                                                                       | Screen                                                                     |
| --------------------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `/settings/users` (`?tab=users\|roles`) | Gear → Your company → **Manage users** (link exists)                               | **Manage users**: header with **Add user**; tabs Users (default) and Roles |
| `/settings/users/roles/new`             | Roles tab → **New role**                                                           | **New role**: role editor                                                  |
| `/settings/users/roles/$roleId`         | Roles tab → role name or **Edit**                                                  | **Edit role** (custom roles) / read-only view (predefined Admin and Staff) |
| `/account/profile`                      | Profile menu → **Profile** (today `/$ profile`), Gear → Profile → **Your account** | **My profile**: name, email (read-only), password                          |

### Users tab

Table columns, in order: **Name** (full name; pending invites show the email in grey and "Invitation sent"),
**Email**, **Role** (`role_name`), **Status** (Active / Invited / Inactive badge), **Two-step** (On / Off,
admins only, from `listMemberSecurity`; a row header link **Manage two-step** goes to `/settings?tab=advanced`,
where Banking's section lives), **Actions**.

Actions column: a primary **Edit** link and a ⋯ menu, items depend on the row:

| Row state         | Edit opens                                                                             | ⋯ menu                                          |
| ----------------- | -------------------------------------------------------------------------------------- | ----------------------------------------------- |
| Active, accepted  | **Edit user** dialog: First name, Last name, Email (read-only), Role. Button **Save**. | **Make inactive** (owner only), **Delete user** |
| Inactive          | same                                                                                   | **Make active** (owner only), **Delete user**   |
| Pending invite    | no Edit (the engine requires first/last name on edit; an invite has none)              | **Resend invitation**, **Cancel invitation**    |
| You               | **Edit** goes to `/account/profile` (role not editable for yourself)                   | none                                            |
| The company owner | dialog as above, Role read-only ("The company owner is always an Admin")               | **Delete user** hidden                          |

The owner row carries an **Owner** badge beside the name. Delete, Make inactive and Cancel invitation confirm
first ("Delete {name}? They lose access to this company. Their past transactions keep their name."; "Cancel the
invitation to {email}? The link in their email stops working.").

**Add user** opens the **Invite a user** dialog: Email, Role (select; default **Staff**, each option shows the
role description underneath), button **Send invitation**. Success toast "Invitation sent to {email}"; the row
appears as Invited. The engine takes only email and role (`PATCH /api/invite`); the person types their own name
when they accept (P1's `AcceptInvitePage`). Bulk invite (`POST /api/invite/bulk`) is not used in P5.

### Roles tab

Table: **Role**, **Description**, **Users** (count from the users list), **Type** (Built-in / Custom), Actions:
**Edit** (custom) or **View** (built-in), ⋯ **Delete** (custom only; disabled with a tooltip "Move its users to
another role first" when the count is not 0). Button **New role**. Admin shows "Full access to everything" instead
of a permission grid: the engine grants Admin `manage all` by its slug and ignores its stored permissions.

### Role editor

Fields: **Role name**, **Description**, then **Permissions**: one row per subject from
`GET /api/roles/permissions/schema`, in schema order, label `subject_label`. Each row has a **Full access**
checkbox that ticks every ability in that row, then one checkbox per entry in `abilities` and `extra_abilities`
(label `label`, default `default` on a new role). Search box above the grid filters rows by label. Buttons
**Cancel**, **Save role**. Built-in roles open read-only with a note "Built-in roles can't be changed. Create a
custom role to choose permissions."

Save sends every checkbox (ticked and not ticked) so the stored grid matches the screen. On edit each item carries
the stored `permissionId` when one exists, so the engine's `upsertGraph` updates rather than duplicates.

### My profile

Title **My profile**. Sections, each with its own Edit/Save like Account and settings:

1. **Name**: First name, Last name, **Save**. Updates the menu header immediately.
2. **Email**: shown read-only with "This is the email you sign in with." Changing the sign-in email is out of
   scope (it needs a confirmation mail to the new address; see Out of scope).
3. **Password**: **Change password** opens fields Current password, New password ("at least 10 characters",
   show/hide), Confirm new password, **Save password**. On success: signed out with a notice on `/login`
   "Password changed. Sign in with your new password." (the engine ends every session, as a reset does).
4. A link card **Sign-in & security**: "Two-step verification, passkeys and signing out of other devices" to
   `/account/security`.

Language is a company setting in the engine (`tenant metadata.language`), not per user, so it stays in Account
and settings; the profile has no language field.

The TopBar menu header today shows a fixture name (`CURRENT_USER` from `mocks/fixtures/company`). In API mode P5
shows the signed-in user's name from `GET /api/auth/account` (already in `onboarding.ts` as `getAccount`); demo
mode keeps the fixture.

## Engine endpoints (wire is snake_case; requests are sent camelCase, as elsewhere in packages/web)

Errors: service errors `{ errors: [{ type, message }] }` via `parseApiError` → `ApiError.codes`; DTO errors 400
`{ message: [...] }`. `/api/users` needs the `user_seats` feature and `/api/roles` the `user_roles` feature
(`RequireSubscriptionFeature`); both are open on self-hosted stacks without a subscription, which is what CI runs.

### Existing (upstream)

| Call                                   | Request                                                                             | Success                                                                                                                                                                                 | Errors to map                                                                                                                              |
| -------------------------------------- | ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /api/users`                       | none (`page`, `page_size` ignored)                                                  | array of `{ id, first_name, last_name, email, active, system_user_id, role_id, invited_at, invite_accepted_at, is_invite_accepted, full_name, role_name, role_slug, role_description }` | none                                                                                                                                       |
| `GET /api/users/:id`                   | none                                                                                | one user, same shape                                                                                                                                                                    | `USER_NOT_FOUND`                                                                                                                           |
| `PUT /api/users/:id`                   | `{ firstName, lastName, email, roleId }` (all required)                             | `{ id, message }`                                                                                                                                                                       | `EMAIL_ALREADY_EXISTS`, `CANNOT_AUTHORIZED_USER_MUTATE_ROLE` (own role), 400 empty name                                                    |
| `DELETE /api/users/:id`                | none                                                                                | `{ id, message }` (also used to **cancel a pending invitation**: the invited row is deleted, the token dies with it)                                                                    | `CANNOT_DELETE_LAST_USER` (last accepted user)                                                                                             |
| `PUT /api/users/:id/inactivate`        | none                                                                                | `{ id, message }`                                                                                                                                                                       | 403 owner-only (`UserActivationGuard`), `USER_SAME_THE_AUTHORIZED_USER`, `USER_ALREADY_INACTIVE`                                           |
| `PUT /api/users/:id/activate`          | none                                                                                | `{ id, message }`                                                                                                                                                                       | 403 owner-only, `USER_ALREADY_ACTIVE`                                                                                                      |
| `PATCH /api/invite`                    | `{ email, roleId }`                                                                 | `{ invited_user, message }`                                                                                                                                                             | `EMAIL_EXISTS` ("Someone with this email is already a user or invited."), 400 email                                                        |
| `POST /api/invite/users/:id/resend`    | none                                                                                | `{ user, message }`                                                                                                                                                                     | `USER_RECENTLY_INVITED` (sent in the last 5 minutes, or already accepted: "Wait a few minutes before sending it again."), `USER_NOT_FOUND` |
| `GET /api/roles`                       | none                                                                                | array of `{ id, slug, name, description, predefined, permissions: [{ id, subject, ability, value }] }`                                                                                  | 403 without `Role:view`                                                                                                                    |
| `GET /api/roles/:id`                   | none                                                                                | one role, same shape                                                                                                                                                                    | `ROLE_NOT_FOUND`                                                                                                                           |
| `GET /api/roles/permissions/schema`    | none                                                                                | array of `{ subject, subject_label, description?, abilities: [{ key, label, default }], extra_abilities? }` (features the plan lacks are filtered out)                                  | 403                                                                                                                                        |
| `POST /api/roles`                      | `{ roleName, roleDescription, permissions: [{ subject, ability, value }] }` (min 1) | `{ data: { id }, message }`                                                                                                                                                             | `INVALIDATE_PERMISSIONS`, 400 empty name                                                                                                   |
| `PUT /api/roles/:id`                   | same plus `permissions[].permissionId?`                                             | `{ data: { id }, message }`                                                                                                                                                             | `INVALIDATE_PERMISSIONS`, `ROLE_NOT_FOUND`, `ROLE_PREFINED` (after E4)                                                                     |
| `DELETE /api/roles/:id`                | none                                                                                | `{ data: { id }, message }`                                                                                                                                                             | `ROLE_PREFINED`, `CANNT_DELETE_ROLE_ASSOCIATED_TO_USERS`                                                                                   |
| `GET /api/auth/account`                | none                                                                                | `{ id, first_name, last_name, email, ... }` (system user)                                                                                                                               | 401                                                                                                                                        |
| `GET /api/workspaces`                  | none                                                                                | per company `role: 'owner' \| 'member'` for the signed-in user (not used if E3 lands; fallback only)                                                                                    |                                                                                                                                            |
| `GET /api/ob/users/security` (Banking) | none                                                                                | `{ users: [{ user_id, email, first_name, last_name, two_factor_enabled, methods, recovery_codes_remaining, last_sign_in_at }] }`, `user_id` = system user id                            | 403 non-admin: the column is simply hidden                                                                                                 |

### New in `ob/Members` (P5)

| Call                                                                     | Request                                                             | Success                                                                                                                                    | Errors                                                                                 |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| `GET /api/ob/members/meta`                                               | none                                                                | `{ owner_user_id, current_user_id, is_owner, can_manage_users }` (tenant user ids)                                                         | none                                                                                   |
| `POST /api/ob/auth/password` (tenant-agnostic, throttled like `/auth/*`) | `{ currentPassword, newPassword }` (new: 10-128, `IsValidPassword`) | `{ changed: true }`; ends every session of the user (`revokeUserTokens`), records `password_changed` through Banking's `AuthEventsService` | `CURRENT_PASSWORD_INVALID`, `PASSWORD_UNCHANGED` (new equals current), 400 length, 429 |

Guarded upstream routes get these new refusals (all `ServiceError`, 400 unless noted):
`MEMBERS_ADMIN_REQUIRED` (403), `CANNOT_DELETE_SELF`, `OWNER_CANNOT_BE_REMOVED`, `OWNER_MUST_STAY_ADMIN`,
`EMAIL_CHANGE_NOT_SUPPORTED` (email edits on accepted users), `ROLE_PREFINED` on `PUT /api/roles/:id`.

## Engine gaps (why P5 touches the engine)

- **E1 (security, unavoidable). Users and invite routes have no permission check.** `UsersController` and
  `UsersInviteController` carry no `AuthorizationGuard`/`PermissionGuard`, and there is no `User` ability subject.
  Today a Staff member can `PATCH /api/invite` an outsider as Admin, change other members' roles, or delete them;
  only activate/inactivate is limited (owner-only). Hiding buttons would be cosmetic. Fix: `ob/Members`
  `UserManagementGuard`, added with one `@UseGuards(...)` line per mutating route of the two upstream controllers
  (two upstream files, one `UPSTREAM_DIFF.md` line each). Rule: `manage all` (the Admin role, same rule as Banking's
  security endpoints) for invite, resend, bulk, delete and edit; **exception**: `PUT /users/:id` on your own row
  with role and email unchanged (so a Staff member can save their own name). `GET /api/users` and
  `GET /api/users/:id` stay open: report schedules (`features/report-schedules/engine.ts`) list users for
  recipients.
- **E2 (unavoidable). No change-password endpoint.** Only forgot/reset by mail exists. G23 needs
  `POST /api/ob/auth/password` above; it checks the current password with bcrypt like
  `AdminTwoFactorReset.service.ts`, hashes with `Auth.utils` and revokes tokens like `AuthResetPassword.service.ts`.
- **E3 (safety, unavoidable for the "can't remove the last admin" rule).** The engine lets an admin delete
  themselves, delete or demote the company owner (`user_tenants.role = 'owner'`), and so leave a company with no
  admin. `CANNOT_DELETE_LAST_USER` only counts accepted users of any role. `UserManagementGuard` adds:
  you can't delete yourself; the owner can't be deleted and keeps the Admin role; the owner can't be made inactive
  (already true: the owner is the only one allowed to and can't target themselves). Since the owner is always an
  active Admin, a company always has an admin. The users list does not say who the owner is, so
  `GET /api/ob/members/meta` returns it.
- **E4 (small, recommended). Built-in roles are editable.** `EditRoleService` never calls the predefined check
  (`DeleteRole` does), so `PUT /api/roles/:id` can rename Admin or rewrite Staff. Fix in the same guard on the
  upstream `RolesController` `PUT` (third upstream file). The web app opens built-in roles read-only either way.
- **E5 (noted, no change).** `PUT /users/:id` writes the email to the system user (`SyncTenantUserMutateSubscriber`)
  without checking other companies' accounts, and a name change updates only this company's user row plus the
  system user, not the same person's rows in other companies. P5 avoids the first by not editing emails; the
  second is listed in `KNOWN_ISSUES.md`.
- **E6 (noted).** `USER_RECENTLY_INVITED` means both "sent less than 5 minutes ago" and "already accepted". The web
  app only offers Resend on pending rows, so it maps the code to the wait message.

Server tests come first (rule 1): `packages/server/test/ob-members.e2e-spec.ts` covering every rule above, plus
unit specs for the guard. None of this is an accounting rule, so there is no new invariant check; the invariant
script must still pass.

## Permissions and guarding in the web app

- `GET /api/ob/members/meta` drives the page (cached per session with the abilities, dropped on sign-out).
  **Manage users** is visible to everyone in the Gear (as in QuickBooks); for a non-admin the page shows the users
  list read-only with a banner "Only an admin can add or change users." and every action disabled with that
  tooltip (acceptance: "a user without a permission sees the action disabled").
- Add user, Edit, Delete, Resend, Cancel: `can('all', 'manage')`. Make active/inactive: `is_owner` as well.
- Roles tab: shown when `can('Role', 'View')`; New/Edit/Delete per `can('Role', 'Create'|'Edit'|'Delete')`.
- Two-step column: shown only when `listMemberSecurity` succeeds (admins).
- `useCan` loading state shows actions disabled (never flash then vanish), unreadable role allows and lets the
  engine refuse, as `lib/permissions.ts` already does.
- Demo mode: Manage users and My profile show fixture users and roles; actions update the in-memory sample data.

## Data / http layer additions

- `src/data/engine/members.ts`: `listUsers`, `getUser`, `editUser`, `deleteUser`, `activateUser`,
  `inactivateUser`, `inviteUser`, `resendInvite`, `membersMeta`, `listRoles`, `getRole`, `permissionsSchema`,
  `createRole`, `editRole`, `deleteRole`, `changePassword`; normalised into types in `data/types.ts`
  (`TeamUser` with `status: 'active' | 'invited' | 'inactive'`, `TeamRole`, `PermissionSubject`).
- `src/features/users/`: `ManageUsersPage`, `UsersTab`, `RolesTab`, `InviteUserDialog`, `EditUserDialog`,
  `RoleEditorPage`, `role-grid.ts` (schema + stored permissions → grid state → request payload; pure, tested),
  `user-rules.ts` (which actions each row offers; pure, tested).
- `src/features/profile/ProfilePage.tsx` (+ `ChangePasswordForm`). Route lazy, under `appLayout`.
- `src/lib/api/errors.ts` `KNOWN`: every code in the tables above with our wording.
- `router.tsx`: `/settings/users`, `/settings/users/roles/new`, `/settings/users/roles/$roleId`,
  `/account/profile`. `GearMenu.tsx`: **Your account** → `/account/profile`. `TopBar.tsx`: **Profile** →
  `/account/profile`, header name from the account.
- Report schedules keep their own `GET /api/users` mapper; P5 does not refactor it.

## Edge cases

1. Yourself: no delete, no make inactive, no role change; Edit goes to My profile.
2. Owner: no delete, role fixed to Admin, can't be made inactive; only the owner can activate/inactivate others.
3. Last admin: guaranteed by rule 2; the engine also refuses deleting the last accepted user.
4. Pending invite: Resend (refused within 5 minutes, message), Cancel (delete). Can't be edited; to change the
   role, cancel and invite again (the dialog says so). Invitation links expire after 24 h; Resend issues a new one.
5. Inviting an email that is already a user or a pending invite: `EMAIL_EXISTS` on the Email field.
6. Inactive users can't sign in (`1f36aedf6`); they stay in lists and on past transactions.
7. Deleting a role that has users: Delete disabled, and the engine refuses with
   `CANNT_DELETE_ROLE_ASSOCIATED_TO_USERS`.
8. A role saved with no ticks: allowed (min 1 item in the payload is satisfied by sending unticked items).
9. Your own role edited by another admin while you are signed in: abilities are cached; the engine purges its
   ability cache on change (`PurgeUserAbilityCache`); the web drops its cache on the next 403 and on sign-in.
10. Password change: wrong current password shows on that field; success ends all sessions including this one and
    lands on `/login` with the notice. Two-step users then sign in with the new password and their code.
11. Accounts created through Google sign-in may have no usable password. Build step: check what the engine stores
    for them; if `GET /api/auth/account` can't tell, the password endpoint returns `CURRENT_PASSWORD_INVALID` and
    the form points to "Forgot password?" to set one.

## Tests

Server (`packages/server`, written first): `test/ob-members.e2e-spec.ts`: Staff gets 403 on invite, edit of
another user, delete, resend; Staff can save own name, not own email or role; admin can't delete self; nobody can
delete or demote the owner; owner-only activation unchanged; built-in role edit refused; password change: wrong
current password, too short, same as current, success revokes the old token and the new password signs in.
Unit spec for `UserManagementGuard` rules.

Vitest (`src/features/users/*.test.ts(x)`, `src/features/profile/*.test.tsx`, `src/data/engine/members.test.ts`):

1. Each engine call: method, path, camelCase body, snake_case response normalised (`stubEngine`).
2. `user-rules`: actions offered per row state (active, inactive, pending, self, owner) and per viewer (admin,
   owner, staff, loading, unreadable).
3. `role-grid`: schema + stored permissions → grid; Full access toggles a row; payload includes unticked items and
   `permissionId` for stored ones; built-in roles read-only.
4. Error mapping for every code in the tables, including the new `ob/Members` ones.
5. Non-admin view: banner and disabled actions; two-step column hidden when `listMemberSecurity` 403s.
6. Profile: name save updates the header; password schema (10-128, confirm matches); success path signs out to
   `/login` with the notice.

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
  - **Two-step column**: present for the owner, links to `/settings?tab=advanced`.
- `e2e/profile.spec.ts`
  - **Change name**: profile menu → Profile → save a new name; the menu header shows it.
  - **Change password**: change it, land on `/login` with the notice, sign in through the API with the new
    password; the old one fails. Wrong current password shows the field error.
  - **Sign-in & security link** opens `/account/security`.

## Acceptance criteria

1. Gear → Manage users opens `/settings/users` with Users and Roles tabs; Gear → Your account and the profile
   menu's Profile open `/account/profile`, which links to Sign-in & security.
2. An admin invites a user by email with a role; the invited user accepts from the mailed link and appears Active
   (e2e).
3. An admin resends or cancels a pending invitation; a cancelled link no longer works (e2e).
4. An admin changes another user's role; the owner makes a user inactive and active again; an admin deletes a
   user (e2e).
5. Nobody can delete themselves, change their own role, or delete, demote or deactivate the owner, in the web app
   and in the engine (server e2e + vitest).
6. A non-admin (Staff) sees Manage users read-only with actions disabled, and the engine refuses their user and
   invite changes with 403 (e2e + server e2e).
7. Custom roles can be created, edited and deleted with a permission grid built from the engine schema; built-in
   roles are read-only in the web app and refused by the engine; the role's permissions take effect for its users
   (e2e).
8. A user changes their own first and last name and sees it in the profile menu (e2e).
9. A user changes their password with the current one; every session ends, the new password signs in and the old
   one doesn't (e2e + server e2e).
10. The users list shows each member's two-step status to admins and links to Banking's security section; Reset
    two-step exists only in `SecuritySettingsSection`; Banking's files listed above are unchanged (diff check).
11. Upstream edits are limited to guard decorators on `UsersController`, `UsersInviteController` and
    `RolesController`, each listed in `UPSTREAM_DIFF.md`; new engine code is under `modules/ob/Members`.
12. `pnpm --filter @evenbooks/web test`, `typecheck`, `lint`, the server unit and e2e specs, the new web e2e specs
    and the full web e2e suite pass against a live stack; the invariant script passes. Our own wording throughout;
    no QuickBooks text or branding.

## Out of scope

- Changing the sign-in email (self or by an admin): needs a confirmation mail to the new address and a
  system-wide uniqueness check (E5). Post-1.0, or a follow-up.
- Per-user language or date format (company settings in the engine).
- QuickBooks-style user types beyond roles (reports-only users, time-tracking-only users, accountant firm
  access): roles cover them. "Invite your accountant" as its own flow is post-1.0 (parity doc: My accountant).
- Bulk invite UI, user seat limits and billing, transferring company ownership (needs an engine flow).
- Two-step settings and reset (Banking's M8b), sign-in page changes, the audit log (G28).
- Profile photo, phone number, notification preferences.

## Open questions

1. **Engine work in P5.** E1-E3 are proposed as unavoidable (a Staff member can currently invite an outsider as
   Admin). Is a small `ob/Members` module plus three decorator edits acceptable inside P5, or should E1 ship first
   as its own security fix PR?
2. **Who manages users.** Proposed: the Admin role (`manage all`), matching Banking's security endpoints. Should
   a custom role be able to manage users (would need a new `User` ability subject in the permission schema)?
3. **Role permissions on roles.** Upstream lets any role with `Role:edit` edit roles, including the one they hold,
   so a custom role can grant itself every non-admin permission. Restrict role editing to admins too?
4. **After a password change**, sign everyone out (proposed, same as reset) or keep this session by signing in
   again silently with the new password (two-step users would get a challenge mid-page)?
5. **Admin email edits.** Proposed read-only for accepted users until a confirmed email-change flow exists. Fine to
   take away the upstream ability to retype a member's email?
6. **Ownership transfer.** Should P5 add "Make owner", or wait (owner is otherwise permanent)?
