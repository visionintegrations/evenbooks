/**
 * Evenbooks: collects every controller route with its declared permission,
 * for the route inventory specs. Only used by tests.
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
import { RECOGNISED_ADMIN_GUARDS } from './RoutePermissions.allowList';

const MODULES_DIR = path.resolve(__dirname, '..', '..');

export interface RoutePermission {
  ability: string;
  subject: string;
}

export interface RouteInfo {
  key: string;
  controller: string;
  handler: string;
  covered: boolean;
  /** Declared permissions; the member needs all of them (see PermissionGuard). */
  permissions: RoutePermission[];
  /** A guard that enforces `permissions` is attached. */
  permissionGuard: boolean;
  isPublic: boolean;
  adminGuard: boolean;
  checkedInHandler: boolean;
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

const guardNames = (target: object): string[] =>
  ((Reflect.getMetadata(GUARDS_METADATA, target) ?? []) as unknown[]).map(
    (guard) => (typeof guard === 'function' ? guard.name : ''),
  );

/** Guards that check the declared permissions of a route. */
const PERMISSION_GUARDS = ['PermissionGuard', 'CompanySettingsEditGuard'];

const hasRecognisedAdminGuard = (target: object) => {
  return guardNames(target).some((name) =>
    RECOGNISED_ADMIN_GUARDS.includes(name),
  );
};

export const collectRoutes = (): RouteInfo[] => {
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
              // The handler's own list replaces the controller's.
              permissions:
                Reflect.getMetadata(REQUIRED_PERMISSION_KEY, handler) ??
                Reflect.getMetadata(REQUIRED_PERMISSION_KEY, ctrl) ??
                [],
              permissionGuard: [
                ...guardNames(ctrl),
                ...guardNames(handler),
              ].some((guard) => PERMISSION_GUARDS.includes(guard)),
              isPublic:
                Reflect.getMetadata(IS_PUBLIC_ROUTE, handler) === true ||
                Reflect.getMetadata(IS_PUBLIC_ROUTE, ctrl) === true,
              adminGuard:
                hasRecognisedAdminGuard(ctrl) ||
                hasRecognisedAdminGuard(handler),
              checkedInHandler:
                Reflect.getMetadata(PERMISSION_CHECKED_IN_HANDLER, handler) ===
                true,
            });
          }
        }
      }
    }
  }
  return routes;
};
