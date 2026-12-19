/**
 * Where "Close" on a settings page goes. Settings pages share one way out: back to the page the user opened
 * Settings from, or Home when there is none (deep link, refresh). It is a remembered location, not history.back(),
 * so moving between settings tabs never makes Close step back through them.
 */
export const HOME_PATH = '/dashboard';

let returnTo: string | null = null;

export const isSettingsPath = (pathname: string) =>
  pathname === '/settings' || pathname.startsWith('/settings/');

/** Called on every resolved navigation; remembers the latest location outside Settings. */
export function noteLocation(pathname: string, href: string) {
  if (!isSettingsPath(pathname)) returnTo = href;
}

export function getReturnTo(): string {
  return returnTo ?? HOME_PATH;
}

export function resetReturnTo() {
  returnTo = null;
}

/** One plain line saying where a change on this settings page is saved. */
export function settingsSaveNote(pathname: string): string {
  if (pathname.startsWith('/settings/users') || pathname === '/settings/api-keys') {
    return 'Inviting, changing or removing a user or key takes effect at once. Role changes save when you choose Save role.';
  }
  if (pathname === '/settings/report-email' || pathname.startsWith('/settings/forms')) {
    return 'Changes save when you choose Save. Leave without saving and they are discarded.';
  }
  if (pathname === '/settings/custom-fields') {
    return 'Each field saves when you choose Save in its panel.';
  }
  return 'Changes save when you choose Save in a section. Nothing is saved until then.';
}

/** Wire the tracker to the router once, at start-up. */
export function trackReturnLocation(router: {
  subscribe: (
    event: 'onResolved',
    fn: (e: { toLocation: { pathname: string; href: string } }) => void,
  ) => unknown;
}) {
  router.subscribe('onResolved', (e) => noteLocation(e.toLocation.pathname, e.toLocation.href));
}
