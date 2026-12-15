import { Intent } from '@blueprintjs/core';
import { useEffect } from 'react';
import intl from 'react-intl-universal';
import { useHistory } from 'react-router-dom';
import { AppToaster } from '@/components';
import { setCookie } from '@/utils';

/**
 * Google OAuth callback page.
 *
 * The server redirects here with the issued JWT and account identifiers in the
 * URL fragment (Evenbooks M8a; older servers used the query string). When the
 * account uses two-step verification, the fragment carries a challenge instead
 * and the login page continues with the code step. Cookies are written before
 * a full page reload so the store rehydrates from them exactly like the
 * email/password sign-in flow.
 */
export function GoogleAuthCallback() {
  const history = useHistory();

  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    const fragment = new URLSearchParams(
      window.location.hash.replace(/^#/, ''),
    );
    const read = (key: string) => fragment.get(key) ?? query.get(key);
    // Drop the values from the address bar and the history entry.
    window.history.replaceState(null, '', window.location.pathname);

    const error = read('error');
    const token = read('token');
    const challengeToken = read('challenge_token');

    if (!error && challengeToken) {
      history.replace('/auth/login', {
        googleChallenge: {
          mfa: {
            challenge_token: challengeToken,
            purpose: read('purpose') ?? 'verify',
            expires_in: Number(read('expires_in') ?? 0),
            methods: (read('methods') ?? '').split(',').filter(Boolean),
            default_method: read('default_method') ?? undefined,
          },
        },
      });
      return;
    }
    if (error || !token) {
      AppToaster.show({
        message: intl.get('google_auth_failed'),
        intent: Intent.DANGER,
      });
      history.replace('/auth/login');
      return;
    }

    setCookie('token', token, 1);
    setCookie('authenticated_user_id', read('user_id') ?? '', 1);
    setCookie('organization_id', read('organization_id') ?? '', 1);
    setCookie('tenant_id', read('tenant_id') ?? '', 1);

    window.location.replace(import.meta.env.BASE_URL);
  }, [history]);

  return null;
}
