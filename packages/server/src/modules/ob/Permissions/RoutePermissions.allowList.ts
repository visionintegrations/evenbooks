/**
 * Evenbooks: routes that are reviewed and need no `@RequirePermission`.
 * One line per route ("METHOD /path" as Nest registers it) with the reason.
 * Checked by RoutePermissions.inventory.spec.ts: a new route must either
 * declare its permission or be added here after review.
 */
export interface RoutePermissionAllowListEntry {
  route: string;
  reason: string;
}

const entries = (
  reason: string,
  routes: string[],
): RoutePermissionAllowListEntry[] =>
  routes.map((route) => ({ route, reason }));

export const ROUTE_PERMISSION_ALLOW_LIST: RoutePermissionAllowListEntry[] = [
  // Own account and sign-in security: act only on the signed-in user.
  ...entries('Own account: acts only on the signed-in user', [
    'POST /auth/signup/verify/resend',
    'GET /auth/account',
    'GET /auth/two-factor',
    'POST /auth/two-factor/setup',
    'POST /auth/two-factor/setup/confirm',
    'POST /auth/two-factor/recovery-codes',
    'POST /auth/two-factor/disable',
    'GET /auth/two-factor/webauthn',
    'POST /auth/two-factor/webauthn/reauth/google/start',
    'POST /auth/two-factor/webauthn/register/reauth/start',
    'POST /auth/two-factor/webauthn/register/start',
    'POST /auth/two-factor/webauthn/register/confirm',
    'PATCH /auth/two-factor/webauthn/:id',
    'POST /auth/two-factor/webauthn/:id/delete/start',
    'POST /auth/two-factor/webauthn/:id/delete',
    'POST /auth/two-factor/webauthn/recovery-codes/start',
    'POST /auth/two-factor/webauthn/recovery-codes/confirm',
    'POST /ob/auth/sessions/revoke',
    'POST /ob/auth/password',
    'GET /notifications',
    'GET /notifications/unread-count',
    'POST /notifications/:id/read',
    'POST /notifications/read-all',
    'POST /notifications/:id/delete',
  ]),
  ...entries(
    'Companies of the signed-in user and company setup (system level)',
    [
      'GET /workspaces',
      'POST /workspaces',
      'DELETE /workspaces/:organizationId',
      'PUT /workspaces/:organizationId/inactivate',
      'PUT /workspaces/:organizationId/activate',
      'GET /workspaces/build/:buildJobId',
      'PUT /workspaces/default',
      'POST /organization/build',
      'GET /organization/build/:buildJobId',
    ],
  ),
  ...entries(
    'Not a member yet: needs the emailed token and the login it was sent to',
    ['POST /invite/join/:token'],
  ),
  ...entries(
    'Operator only, outside any company: SystemAdminMiddleware and SystemAdminGuard',
    [
      'GET /ob/system/companies',
      'GET /ob/system/status',
      'GET /ob/system/company-creation',
      'PUT /ob/system/company-creation',
      'GET /ob/system/app-name',
      'PUT /ob/system/app-name',
      'PUT /ob/system/companies/:id/suspend',
      'PUT /ob/system/companies/:id/reactivate',
      'GET /ob/system/feedback',
      'POST /ob/system/feedback/:id/resend',
      'GET /ob/system/mail',
      'POST /ob/system/mail/test',
      'GET /ob/system/people',
      'GET /ob/system/companies/:id/roles',
      'PUT /ob/system/people/:id/deactivate',
      'PUT /ob/system/people/:id/activate',
      'PUT /ob/system/people/:id/default-company',
      'POST /ob/system/people/:id/companies',
      'PUT /ob/system/people/:id/companies/:companyId',
      'PUT /ob/system/people/:id/companies/:companyId/remove',
    ],
  ),
  // Company configuration that every member's screens read (no amounts).
  ...entries('Configuration read used by every screen; no amounts', [
    'GET /ob/attachments/status',
    'GET /organization/current',
    'GET /organization/base-currency-mutate',
    'GET /organization/two-factor',
    'GET /dashboard/boot',
    'GET /settings',
    'GET /settings/sms-notifications',
    'GET /settings/sms-notification/:key',
    'GET /subscription',
    'GET /subscription/plans',
    'GET /currencies',
    'GET /currencies/:currencyCode',
    'GET /exchange-rates/latest',
    'GET /date-formats',
    'GET /branches',
    'GET /branches/:id',
    'GET /warehouses',
    'GET /warehouses/:id',
    'GET /tracking-categories',
    'GET /tracking-categories/:id',
    'GET /payment-services',
    'GET /payment-services/state',
    'GET /payment-services/:paymentServiceId',
    'GET /pdf-templates/state',
    'GET /pdf-templates/:id',
    'GET /pdf-templates',
    'GET /resources/:resourceModel/meta',
    'GET /views/resource/:resourceModel',
    'GET /transactions-locking',
    'GET /transactions-locking/:module',
    'GET /closing-date',
    'GET /ob/billable/settings',
    'GET /ob/custom-fields',
    'GET /ob/custom-fields/:id',
    'GET /ob/dimensions/settings',
    'GET /ob/fx/settings',
    'GET /ob/fx/rates',
    'GET /ob/fx/rates/resolve',
    'GET /ob/classes',
    'GET /ob/locations',
    'GET /ob/fiscal-year',
    'GET /ob/tie-out/context',
    'GET /ob/mail/status',
  ]),
  ...entries(
    'Feedback: any signed-in user; the company is recorded only for members',
    ['GET /ob/feedback/status', 'POST /ob/feedback'],
  ),
  // Handlers that check the member's abilities themselves (subject depends on the request).
  ...entries(
    'AI assistant: the service checks the report abilities of the member',
    [
      'GET /ai/status',
      'POST /ai/chat',
      'GET /ai/conversations',
      'POST /ai/conversations',
      'GET /ai/conversations/:id',
      'PATCH /ai/conversations/:id/messages/:messageId/feedback',
      'DELETE /ai/conversations/:id',
    ],
  ),
  ...entries(
    'Custom field values: the service checks the permission of the entity type',
    [
      'GET /ob/custom-field-values',
      'GET /ob/custom-field-values/:entityType/:entityId',
      'PUT /ob/custom-field-values/:entityType/:entityId',
    ],
  ),
  ...entries(
    'Integrations: the handler checks the permission of each entity type',
    [
      'PUT /integrations/external-ids',
      'GET /integrations/external-ids',
      'GET /integrations/external-ids/lookup',
      'DELETE /integrations/external-ids/:id',
    ],
  ),
  ...entries(
    'Migration import: the handler checks View and Create of the resource, for a commit Create and Edit',
    [
      'POST /ob/migration/qbo/:resource/dry-run',
      'POST /ob/migration/qbo/:resource/commit',
    ],
  ),
  ...entries(
    'Recurring templates: the handler checks the permission of the template type',
    [
      'GET /ob/recurring-transactions',
      'GET /ob/recurring-transactions/reminders',
      'GET /ob/recurring-transactions/:id',
      'GET /ob/recurring-transactions/:id/runs',
      'POST /ob/recurring-transactions',
      'PUT /ob/recurring-transactions/:id',
      'DELETE /ob/recurring-transactions/:id',
      'POST /ob/recurring-transactions/:id/pause',
      'POST /ob/recurring-transactions/:id/resume',
      'POST /ob/recurring-transactions/:id/use',
      'POST /ob/recurring-transactions/:id/run',
    ],
  ),
  ...entries(
    'Reports: the handler checks the report or document permission it reads',
    [
      'GET /ob/reports/custom/fields',
      'POST /ob/reports/custom/validate',
      'POST /ob/reports/custom/run',
      'GET /ob/report-groups',
      'GET /ob/reports/open-documents',
      'GET /ob/reports/document-list',
      'GET /ob/sent-mails',
    ],
  ),
  ...entries('Search and voids list: results are filtered to viewable types', [
    'GET /search',
    'GET /voids',
  ]),
  ...entries(
    'Payment details: the handler checks the permission of the document type',
    ['GET /ob/payment-details/:type/:id', 'PUT /ob/payment-details/:type/:id'],
  ),
  ...entries('Tie-out runs: the handler checks the report permission', [
    'POST /ob/tie-out/runs',
    'GET /ob/tie-out/runs',
    'GET /ob/tie-out/runs/:id',
    'PUT /ob/tie-out/runs/:id/mappings',
    'GET /ob/tie-out/runs/:id/export.csv',
    'DELETE /ob/tie-out/runs/:id',
  ]),
];

/**
 * Admin guards that count as a permission declaration in the inventory test
 * (matched by class name on the controller or handler `@UseGuards`).
 */
export const RECOGNISED_ADMIN_GUARDS = ['MemberManagementGuard'];

/**
 * Temporary holding list for routes whose guard lands in a later change. The
 * inventory test reports an entry here as stale once the route carries
 * permission metadata or a recognised admin guard. Empty now that the API key
 * routes are guarded.
 */
export const PENDING_GUARD_ROUTES: RoutePermissionAllowListEntry[] = [];

/**
 * Changing routes without a declared permission that a read-only member can
 * reach, each reviewed. PredefinedRoles.spec.ts fails on a new route of this
 * kind; the ob-member-roles e2e calls the ones checked in the handler.
 */
export const CHECKED_IN_HANDLER =
  'The handler checks a Create, Edit or Delete permission';
export const REVIEWED_FOR_READ_ONLY: Record<string, string[]> = {
  'Own sign-in, password, sessions and notifications': [
    'POST /auth/signup/verify/resend',
    'POST /auth/two-factor/setup',
    'POST /auth/two-factor/setup/confirm',
    'POST /auth/two-factor/recovery-codes',
    'POST /auth/two-factor/disable',
    'POST /auth/two-factor/webauthn/reauth/google/start',
    'POST /auth/two-factor/webauthn/register/reauth/start',
    'POST /auth/two-factor/webauthn/register/start',
    'POST /auth/two-factor/webauthn/register/confirm',
    'PATCH /auth/two-factor/webauthn/:id',
    'POST /auth/two-factor/webauthn/:id/delete/start',
    'POST /auth/two-factor/webauthn/:id/delete',
    'POST /auth/two-factor/webauthn/recovery-codes/start',
    'POST /auth/two-factor/webauthn/recovery-codes/confirm',
    'POST /ob/auth/password',
    'POST /ob/auth/sessions/revoke',
    'POST /notifications/:id/read',
    'POST /notifications/read-all',
    'POST /notifications/:id/delete',
  ],
  'Own list of companies: the service requires the owner of that company': [
    'POST /workspaces',
    'DELETE /workspaces/:organizationId',
    'PUT /workspaces/:organizationId/inactivate',
    'PUT /workspaces/:organizationId/activate',
    'PUT /workspaces/default',
    'POST /invite/join/:token',
  ],
  'Refused once the company is set up': ['POST /organization/build'],
  'Operator only (SystemAdminGuard)': [
    'PUT /ob/system/company-creation',
    'PUT /ob/system/app-name',
    'PUT /ob/system/companies/:id/suspend',
    'PUT /ob/system/companies/:id/reactivate',
    'POST /ob/system/feedback/:id/resend',
    'POST /ob/system/mail/test',
    'PUT /ob/system/people/:id/deactivate',
    'PUT /ob/system/people/:id/activate',
    'PUT /ob/system/people/:id/default-company',
    'POST /ob/system/people/:id/companies',
    'PUT /ob/system/people/:id/companies/:companyId',
    'PUT /ob/system/people/:id/companies/:companyId/remove',
  ],
  'Own feedback and own assistant conversations; the tools only read': [
    'POST /ob/feedback',
    'POST /ai/chat',
    'POST /ai/conversations',
    'PATCH /ai/conversations/:id/messages/:messageId/feedback',
    'DELETE /ai/conversations/:id',
  ],
  'Only reads: a report query, a preview or a rule test': [
    'POST /ob/reports/custom/validate',
    'POST /ob/reports/custom/run',
    'POST /ob/form-styles/preview',
    'POST /ob/bank-rules/test',
  ],
  [CHECKED_IN_HANDLER]: [
    'PUT /settings',
    'PATCH /contacts/:id/activate',
    'PATCH /contacts/:id/inactivate',
    'POST /import/file',
    'POST /import/:import_id/mapping',
    'POST /import/:import_id/import',
    'PUT /ob/custom-field-values/:entityType/:entityId',
    'PUT /integrations/external-ids',
    'DELETE /integrations/external-ids/:id',
    'POST /ob/migration/qbo/:resource/dry-run',
    'POST /ob/migration/qbo/:resource/commit',
    'POST /ob/recurring-transactions',
    'PUT /ob/recurring-transactions/:id',
    'DELETE /ob/recurring-transactions/:id',
    'POST /ob/recurring-transactions/:id/pause',
    'POST /ob/recurring-transactions/:id/resume',
    'POST /ob/recurring-transactions/:id/use',
    'POST /ob/recurring-transactions/:id/run',
    'PUT /ob/payment-details/:type/:id',
    'POST /ob/tie-out/runs',
    'PUT /ob/tie-out/runs/:id/mappings',
    'DELETE /ob/tie-out/runs/:id',
  ],
};
