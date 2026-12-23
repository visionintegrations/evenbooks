/**
 * M8 P1 "Get in" fixtures: engine responses in their wire shape (snake_case), for component and gate tests that
 * stub `fetch` with `stubEngine`. These screens have no sample-data mode, so nothing here backs a demo session.
 * Names and addresses are invented.
 */
export const mockOnboarding = {
  meta: { signup_disabled: false, google_enabled: false },
  metaSignupDisabled: { signup_disabled: true, google_enabled: false },
  metaSignupExceptions: { signup_disabled: true, signup_has_exceptions: true, google_enabled: false },
  signupCreated: { user_id: 11, tenant_id: 21, organization_id: 'org-new' },
  signin: { access_token: 'tok-new', organization_id: 'org-new', tenant_id: 21, user_id: 11 },
  accountVerified: {
    id: 11,
    first_name: 'Robin',
    last_name: 'Ash',
    email: 'robin.ash@example.test',
    verified: true,
    tenant_id: 21,
  },
  accountUnverified: {
    id: 11,
    first_name: 'Robin',
    last_name: 'Ash',
    email: 'robin.ash@example.test',
    verified: false,
    tenant_id: 21,
  },
  organizationNotReady: {
    id: 21,
    organization_id: 'org-new',
    is_ready: false,
    is_build_running: false,
    build_job_id: null,
    metadata: { name: null },
  },
  organizationBuilding: {
    id: 21,
    organization_id: 'org-new',
    is_ready: false,
    is_build_running: true,
    build_job_id: '41',
    metadata: { name: null },
  },
  organizationReady: {
    id: 21,
    organization_id: 'org-new',
    is_ready: true,
    is_build_running: false,
    build_job_id: null,
    metadata: { name: 'Willow Creek Pottery' },
  },
  buildStarted: {
    type: 'success',
    code: 'ORGANIZATION.DATABASE.INITIALIZED',
    message: 'ok',
    data: { job_id: '41', delay: 0, processed_on: null },
  },
  job: (state: 'waiting' | 'running' | 'completed' | 'failed', progress = 0) => ({
    id: '41',
    state: state === 'running' ? 'active' : state,
    progress,
    is_completed: state === 'completed',
    is_running: state === 'running',
    is_waiting: state === 'waiting',
    is_failed: state === 'failed',
  }),
  inviteCheck: {
    invite_token: { email: 'sam.reed@example.test', token: 'inv-1', created_at: '2026-12-14T10:00:00Z' },
    org_name: 'Willow Creek Pottery',
    requires_signin: false,
    accept_mode: 'new_account',
  },
  /** A service error body, as `ServiceErrorFilter` sends it. */
  error: (type: string) => ({ errors: [{ type, message: null, statusCode: 400 }] }),
};
