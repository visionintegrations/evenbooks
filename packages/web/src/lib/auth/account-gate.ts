/**
 * The account gate (design/m8-p1-get-in.md, "Account gate"). The engine answers 401 on every tenant route until
 * the company is built, and the API client signs out on a 401, so app routes check the account first:
 *
 * 1. `GET /api/auth/account`: an unverified email goes to `/verify-email`.
 * 2. `GET /api/organization/current`: a company that is not built yet goes to `/setup`.
 *
 * Only API sessions are checked (sample-data sessions skip it). A pass is cached in memory for the session, so it
 * costs two requests once; anything else is checked again on the next navigation.
 */
import { redirect } from '@tanstack/react-router';
import { currentOrganization, getAccount } from '@/data/engine/onboarding';
import { ApiError } from '@/lib/api/errors';
import { endSession } from './end-session';
import { getSession, subscribeSession, type Session } from './session';

export type AccountStatus = 'ready' | 'verify-email' | 'setup';

let passedFor: string | null = null;
let inFlight: { key: string; promise: Promise<AccountStatus> } | null = null;

const keyOf = (s: Session) => `${s.organizationId}:${s.token}`;

/** Forget the cached result (sign-out, email confirmed, company built). */
export function resetAccountGate(): void {
  passedFor = null;
  inFlight = null;
}

subscribeSession(() => {
  const s = getSession();
  if (!s || keyOf(s) !== passedFor) resetAccountGate();
});

async function check(): Promise<AccountStatus> {
  const account = await getAccount();
  if (!account.verified) return 'verify-email';
  const org = await currentOrganization();
  return org.isReady ? 'ready' : 'setup';
}

/**
 * Where the signed-in user belongs. Throws whatever the engine call threw; a 401 on the account call means the
 * session is gone, so it signs out first.
 */
export async function accountStatus(): Promise<AccountStatus> {
  const session = getSession();
  if (!session || session.mode !== 'api') return 'ready';
  const key = keyOf(session);
  if (passedFor === key) return 'ready';
  if (inFlight?.key !== key) {
    const promise = check()
      .then((status) => {
        if (status === 'ready' && getSession() && keyOf(getSession()!) === key) passedFor = key;
        return status;
      })
      .catch((e: unknown) => {
        if (e instanceof ApiError && e.status === 401) endSession(session.token);
        throw e;
      })
      .finally(() => {
        if (inFlight?.promise === promise) inFlight = null;
      });
    inFlight = { key, promise };
  }
  return inFlight!.promise;
}

/**
 * Route guard for the app and form layouts (after `requireSession`). Redirects to `/verify-email` or `/setup`
 * when the account is not ready. If the engine can't be reached the route loads anyway: its own error states
 * apply, and the gate checks again on the next navigation. `returnTo` is where a new sign-in goes back to.
 */
export async function requireReadyAccount(returnTo?: string): Promise<void> {
  let status: AccountStatus;
  try {
    status = await accountStatus();
  } catch {
    if (!getSession()) throw redirect({ to: '/login', search: returnTo ? { redirect: returnTo } : {} });
    return;
  }
  if (status === 'verify-email') throw redirect({ to: '/verify-email' });
  if (status === 'setup') throw redirect({ to: '/setup' });
}
