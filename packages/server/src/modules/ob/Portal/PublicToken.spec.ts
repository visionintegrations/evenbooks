import { HttpStatus } from '@nestjs/common';
import {
  generatePublicToken,
  PORTAL_ERRORS,
  resolvePublicToken,
} from './PublicToken';

const token = 'a'.repeat(43);
const future = new Date(Date.now() + 86400000);
const past = new Date(Date.now() - 1000);

const deps = (link: any, tenant: any = { id: 7, organizationId: 'org7' }) => {
  const set = jest.fn();
  const findLink = jest.fn(async () => link);
  return {
    set,
    findLink,
    d: {
      findLink,
      findTenant: jest.fn(async () => tenant),
      company: {
        enter: async (t: any, notFound: () => Error) => {
          if (!t) throw notFound();
          set(t.organizationId);
        },
      },
    },
  };
};

const code = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e: any) {
    return { type: e.errorType, status: e.httpStatus };
  }
  return null;
};

describe('Evenbooks M7a public token resolver', () => {
  it('generates 256-bit base64url tokens', () => {
    const t = generatePublicToken();
    expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(generatePublicToken()).not.toBe(t);
  });

  it('resolves a valid token, switches the tenant and returns the link', async () => {
    const link = {
      id: 1,
      resourceType: 'ObInvoice',
      resourceId: 5,
      tenantId: 7,
      expiryAt: future,
    };
    const { d, set, findLink } = deps(link);
    const res = await resolvePublicToken(token, ['ObInvoice'], d);
    expect(res.resourceId).toBe(5);
    expect(set).toHaveBeenCalledWith('org7');
    expect(findLink).toHaveBeenCalledWith(token, ['ObInvoice']);
  });

  it('refuses tokens outside the length bounds without a lookup (404)', async () => {
    for (const bad of ['short', 'x'.repeat(65), undefined as any, 42 as any]) {
      const { d, findLink } = deps(null);
      expect(await code(resolvePublicToken(bad, ['ObInvoice'], d))).toEqual({
        type: PORTAL_ERRORS.LINK_NOT_FOUND,
        status: HttpStatus.NOT_FOUND,
      });
      expect(findLink).not.toHaveBeenCalled();
    }
  });

  it('404 for an unknown token or a token of another type', async () => {
    const { d } = deps(null);
    expect(await code(resolvePublicToken(token, ['ObInvoice'], d))).toEqual({
      type: PORTAL_ERRORS.LINK_NOT_FOUND,
      status: HttpStatus.NOT_FOUND,
    });
    // The lookup itself filters by type; a wrong-type row is defended in depth too.
    const wrong = deps({
      id: 1,
      resourceType: 'SaleInvoice',
      resourceId: 5,
      tenantId: 7,
      expiryAt: future,
    });
    expect(
      await code(resolvePublicToken(token, ['ObInvoice'], wrong.d)),
    ).toEqual({
      type: PORTAL_ERRORS.LINK_NOT_FOUND,
      status: HttpStatus.NOT_FOUND,
    });
  });

  it('410 for an expired link', async () => {
    const { d, set } = deps({
      id: 1,
      resourceType: 'ObInvoice',
      resourceId: 5,
      tenantId: 7,
      expiryAt: past,
    });
    expect(await code(resolvePublicToken(token, ['ObInvoice'], d))).toEqual({
      type: PORTAL_ERRORS.LINK_EXPIRED,
      status: HttpStatus.GONE,
    });
    expect(set).not.toHaveBeenCalled();
  });

  it('404 when the tenant is gone', async () => {
    const { d } = deps(
      {
        id: 1,
        resourceType: 'ObInvoice',
        resourceId: 5,
        tenantId: 7,
        expiryAt: future,
      },
      null,
    );
    expect(
      (await code(resolvePublicToken(token, ['ObInvoice'], d)))?.type,
    ).toBe(PORTAL_ERRORS.LINK_NOT_FOUND);
  });
});
