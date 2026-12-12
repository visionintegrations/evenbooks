import { api } from '@/lib/api/client';
import type { Session } from '@/lib/auth/session';

export class SigninError extends Error {}

/** Body type comes straight from the OpenAPI spec. */
export async function signin(email: string, password: string): Promise<Session> {
  const result = await api.POST('/api/auth/signin', {
    body: { email, password },
  });
  const { data } = result;
  const status = result.response.status;
  if (!result.response.ok || !data) {
    if (status === 400 || status === 401 || status === 403) {
      throw new SigninError('The email or password is not correct.');
    }
    throw new SigninError(`Sign-in failed (HTTP ${status}). Is the engine running on :8088?`);
  }
  // Wire format is snake_case (see client.ts); accept either casing.
  const raw = data as Record<string, unknown>;
  const token = (raw.access_token ?? raw.accessToken) as string | undefined;
  const organizationId = (raw.organization_id ?? raw.organizationId) as string | undefined;
  if (raw.two_factor_required || raw.twoFactorRequired || raw.two_factor_setup_required) {
    throw new SigninError(
      'This account uses two-step verification, which the new web app does not support yet.',
    );
  }
  if (!token || !organizationId) throw new SigninError('Sign-in response did not include a session.');
  return {
    mode: 'api',
    token,
    organizationId: String(organizationId),
    tenantId: (raw.tenant_id ?? raw.tenantId) as number | undefined,
    userId: (raw.user_id ?? raw.userId) as number | undefined,
    email,
  };
}
