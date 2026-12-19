import { api } from '@/lib/api/client';
import type { Session } from '@/lib/auth/session';
import { challengeFrom, type SigninChallenge } from '@/lib/auth/two-step';

export class SigninError extends Error {}

/** A password sign-in ends either in a session or in a second step (code, or required setup). */
export type SigninOutcome =
  { kind: 'session'; session: Session } | { kind: 'challenge'; challenge: SigninChallenge };

/** Builds the stored session from an engine sign-in answer (snake_case on the wire; either casing accepted). */
export function sessionFrom(raw: Record<string, unknown>, email: string): Session {
  const token = (raw.access_token ?? raw.accessToken) as string | undefined;
  const organizationId = (raw.organization_id ?? raw.organizationId) as string | number | undefined;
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

/** Body type comes straight from the OpenAPI spec. */
export async function signin(email: string, password: string): Promise<SigninOutcome> {
  const result = await api.POST('/api/auth/signin', {
    body: { email, password },
  });
  const { data } = result;
  const status = result.response.status;
  if (!result.response.ok || !data) {
    if (status === 429) throw new SigninError('Too many attempts. Wait a few minutes, then try again.');
    // Only sent after the password was right, so it tells nobody else about the account.
    const { errors } = (result.error ?? {}) as { errors?: { type?: string }[] };
    if (status === 401 && errors?.[0]?.type === 'ORGANIZATION.INACTIVE') {
      throw new SigninError('Your account has no active company. Ask your administrator for help.');
    }
    if (status === 400 || status === 401 || status === 403) {
      throw new SigninError('The email or password is not correct.');
    }
    throw new SigninError(`Sign-in failed (HTTP ${status}). Is the engine running on :8088?`);
  }
  const raw = data as Record<string, unknown>;
  const challenge = challengeFrom(raw, email);
  if (challenge) return { kind: 'challenge', challenge };
  return { kind: 'session', session: sessionFrom(raw, email) };
}
