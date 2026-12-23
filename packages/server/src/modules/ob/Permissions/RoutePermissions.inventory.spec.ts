/**
 * Evenbooks route permission inventory.
 *
 * Every controller route must say who may call it: `@RequirePermission(s)` on
 * the handler or controller, `@PublicRoute()`, `@PermissionCheckedInHandler()`
 * (on the handler only, so a new route never inherits it),
 * a recognised admin guard, or an entry in ROUTE_PERMISSION_ALLOW_LIST (or the
 * temporary PENDING_GUARD_ROUTES) with a reason. A new route that
 * has none of these fails this test.
 */
import { collectRoutes } from './RouteInventory';
import {
  PENDING_GUARD_ROUTES,
  ROUTE_PERMISSION_ALLOW_LIST,
} from './RoutePermissions.allowList';

describe('Route permission inventory', () => {
  const routes = collectRoutes();
  const allEntries = [...ROUTE_PERMISSION_ALLOW_LIST, ...PENDING_GUARD_ROUTES];
  const allowed = new Map(
    allEntries.map((entry) => [entry.route, entry.reason]),
  );

  it('finds the controllers', () => {
    expect(routes.length).toBeGreaterThan(300);
  });

  it('every route declares its permission or is on the reviewed allow-list', () => {
    const missing = routes
      .filter((r) => !r.covered && !allowed.has(r.key))
      .map((r) => `${r.key}  (${r.controller}.${r.handler})`);
    expect(missing).toEqual([]);
  });

  // A pending entry turns stale once its guard lands: remove it then.
  it('allow-list entries name real routes that have no permission metadata', () => {
    const uncovered = new Set(
      routes.filter((r) => !r.covered).map((r) => r.key),
    );
    const stale = [...allowed.keys()].filter((key) => !uncovered.has(key));
    expect(stale).toEqual([]);
  });

  it('every allow-list entry has a reason and appears once', () => {
    const keys = allEntries.map((e) => e.route);
    expect(new Set(keys).size).toBe(keys.length);
    for (const entry of allEntries) {
      expect(entry.reason.trim().length).toBeGreaterThan(10);
    }
  });
});
