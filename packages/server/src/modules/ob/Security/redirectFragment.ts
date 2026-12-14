import type { TwoFactorSigninChallengeResponse } from '@/modules/Auth/two-factor/TwoFactorSignin.service';

/**
 * Builds a redirect URL that carries its values in the fragment (`#a=1&b=2`)
 * instead of the query string. Browsers never send the fragment to a server,
 * so the values stay out of proxy and server access logs and `Referer`
 * headers (Evenbooks M8a, Google sign-in redirect).
 */
export function buildUrlWithFragment(
  baseUrl: string,
  params: Record<string, string | number | boolean | undefined | null>,
): string {
  const isAbsolute = /^https?:\/\//i.test(baseUrl);
  const url = new URL(baseUrl, 'http://localhost');
  const fragment = new URLSearchParams();

  Object.entries(params).forEach(([key, value]) => {
    if (value === undefined || value === null || value === '') return;
    fragment.set(key, String(value));
  });
  url.hash = fragment.toString();

  return isAbsolute
    ? url.toString()
    : `${url.pathname}${url.search}${url.hash}`;
}

/**
 * The fragment values of a second-step challenge, read by the web app's
 * Google callback page to continue with the code step.
 */
export function challengeFragment(
  challenge: TwoFactorSigninChallengeResponse,
): Record<string, string | number | boolean | undefined> {
  return {
    challenge_token: challenge.challengeToken,
    purpose: challenge.purpose,
    expires_in: challenge.challengeExpiresIn,
    methods: challenge.availableMethods.map((method) => method.id).join(','),
    default_method: challenge.defaultMethod,
  };
}
