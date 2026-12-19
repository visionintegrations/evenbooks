import { randomBytes } from 'crypto';
import { HttpStatus } from '@nestjs/common';
import * as moment from 'moment';
import { ServiceError } from '@/modules/Items/ServiceError';
import type { PublicCompanyService } from '@/modules/ob/TenantSuspension/PublicCompany.service';

/**
 * Evenbooks M7a: one resolver for every public share token (B2 estimates, M7 invoices, M7b portal).
 * Tokens are 256-bit base64url strings stored raw in the system `payment_links` table (see
 * KNOWN_ISSUES: hashing at rest is revisited in the M8 security review).
 */
export const PORTAL_ERRORS = {
  LINK_NOT_FOUND: 'PORTAL_LINK_NOT_FOUND',
  LINK_EXPIRED: 'PORTAL_LINK_EXPIRED',
} as const;

export const TOKEN_MIN_LENGTH = 32;
export const TOKEN_MAX_LENGTH = 64;

export const generatePublicToken = (): string =>
  randomBytes(32).toString('base64url');

export interface PublicLink {
  id: number;
  tenantId: number;
  resourceType: string;
  resourceId: number;
  expiryAt?: Date | string | null;
}

export interface ResolveTokenDeps {
  findLink(
    token: string,
    types: string[],
  ): Promise<PublicLink | null | undefined>;
  findTenant(
    tenantId: number,
  ): Promise<{ id: number; organizationId: string } | null | undefined>;
  /** Switches the request to the tenant, unless it is suspended. */
  company: Pick<PublicCompanyService, 'enter'>;
}

export interface ResolveTokenErrors {
  notFound?: string;
  expired?: string;
}

const notFound = (type: string) =>
  new ServiceError(type, 'Link not found.', null, HttpStatus.NOT_FOUND);

/**
 * Resolves a public token of one of `types`, checks expiry and switches CLS to the link's tenant.
 * 404 for a malformed, unknown or wrong-type token, and for a suspended company; 410 for an
 * expired one.
 */
export async function resolvePublicToken(
  token: unknown,
  types: string[],
  deps: ResolveTokenDeps,
  errors: ResolveTokenErrors = {},
): Promise<PublicLink> {
  const nf = errors.notFound ?? PORTAL_ERRORS.LINK_NOT_FOUND;
  if (
    typeof token !== 'string' ||
    token.length < TOKEN_MIN_LENGTH ||
    token.length > TOKEN_MAX_LENGTH
  ) {
    throw notFound(nf);
  }
  const link = await deps.findLink(token, types);
  if (!link || !types.includes(link.resourceType)) throw notFound(nf);
  if (link.expiryAt && moment(link.expiryAt).isBefore(moment())) {
    throw new ServiceError(
      errors.expired ?? PORTAL_ERRORS.LINK_EXPIRED,
      'This link has expired.',
      null,
      HttpStatus.GONE,
    );
  }
  const tenant = await deps.findTenant(link.tenantId);
  await deps.company.enter(tenant, () => notFound(nf));
  return link;
}
