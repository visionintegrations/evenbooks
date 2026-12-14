/**
 * Evenbooks route permission inventory.
 *
 * Every controller route must say who may call it: `@RequirePermission(s)` on
 * the handler or controller, `@PublicRoute()`, `@PermissionCheckedInHandler()`,
 * a recognised admin guard, or an entry in ROUTE_PERMISSION_ALLOW_LIST (or the
 * temporary PENDING_GUARD_ROUTES) with a reason. A new route that
 * has none of these fails this test.
 */
import 'reflect-metadata';
import * as fs from 'fs';
import * as path from 'path';
import { RequestMethod } from '@nestjs/common';
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from '@nestjs/common/constants';
import { REQUIRED_PERMISSION_KEY } from '@/modules/Roles/RequirePermission.decorator';
import { IS_PUBLIC_ROUTE } from '@/modules/Auth/Auth.constants';
import { PERMISSION_CHECKED_IN_HANDLER } from './PermissionCheckedInHandler.decorator';
import {
  PENDING_GUARD_ROUTES,
  RECOGNISED_ADMIN_GUARDS,
  ROUTE_PERMISSION_ALLOW_LIST,
} from './RoutePermissions.allowList';

const MODULES_DIR = path.resolve(__dirname, '..', '..');

interface RouteInfo {
  key: string;
  controller: string;
  handler: string;
  covered: boolean;
}

const listControllerFiles = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return listControllerFiles(full);
    return /\.controllers?\.ts$/.test(entry.name) ? [full] : [];
  });

const asArray = (value: string | string[] | undefined): string[] =>
  value === undefined ? [''] : Array.isArray(value) ? value : [value];

const joinPath = (...parts: string[]) =>
  '/' +
  parts
    .map((p) => p.replace(/^\/+|\/+$/g, ''))
    .filter(Boolean)
    .join('/');

const hasPermissionMetadata = (target: object) => {
  const value = Reflect.getMetadata(REQUIRED_PERMISSION_KEY, target);
  return Array.isArray(value) && value.length > 0;
};

const hasRecognisedAdminGuard = (target: object) => {
  const guards: unknown[] = Reflect.getMetadata(GUARDS_METADATA, target) ?? [];
  return guards.some(
    (guard) =>
      typeof guard === 'function' &&
      RECOGNISED_ADMIN_GUARDS.includes((guard as { name: string }).name),
  );
};

const collectRoutes = (): RouteInfo[] => {
  const routes: RouteInfo[] = [];
  const seen = new Set<unknown>();

  for (const file of listControllerFiles(MODULES_DIR)) {
    const exported = require(file);
    for (const candidate of Object.values(exported)) {
      if (typeof candidate !== 'function' || seen.has(candidate)) continue;
      const controllerPaths = Reflect.getMetadata(PATH_METADATA, candidate);
      if (controllerPaths === undefined) continue;
      seen.add(candidate);

      const ctrl = candidate as { name: string; prototype: object };
      const classCovered =
        hasPermissionMetadata(ctrl) ||
        Reflect.getMetadata(IS_PUBLIC_ROUTE, ctrl) === true ||
        Reflect.getMetadata(PERMISSION_CHECKED_IN_HANDLER, ctrl) === true ||
        hasRecognisedAdminGuard(ctrl);

      for (const name of Object.getOwnPropertyNames(ctrl.prototype)) {
        if (name === 'constructor') continue;
        const handler = Object.getOwnPropertyDescriptor(
          ctrl.prototype,
          name,
        )?.value;
        if (typeof handler !== 'function') continue;
        const method = Reflect.getMetadata(METHOD_METADATA, handler);
        if (method === undefined) continue;

        const handlerCovered =
          hasPermissionMetadata(handler) ||
          Reflect.getMetadata(IS_PUBLIC_ROUTE, handler) === true ||
          Reflect.getMetadata(PERMISSION_CHECKED_IN_HANDLER, handler) ===
            true ||
          hasRecognisedAdminGuard(handler);

        for (const base of asArray(controllerPaths)) {
          for (const sub of asArray(
            Reflect.getMetadata(PATH_METADATA, handler),
          )) {
            routes.push({
              key: `${RequestMethod[method]} ${joinPath(base, sub)}`,
              controller: ctrl.name,
              handler: name,
              covered: classCovered || handlerCovered,
            });
          }
        }
      }
    }
  }
  return routes;
};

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
