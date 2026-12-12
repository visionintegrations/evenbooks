import { ForbiddenException } from '@nestjs/common';
import {
  assertAbility,
  VoidController,
  viewableTypes,
} from './Void.controller';
import { VOID_DOCUMENTS_BY_TYPE } from './VoidDocuments.registry';

const reqWith = (
  allowed: Array<[string, string]>,
  routePath?: string,
): any => ({
  route: { path: routePath },
  ability: {
    can: (action: string, subject: string) =>
      allowed.some(([a, s]) => a === action && s === subject),
  },
});

describe('VoidController permissions (A1)', () => {
  const voids = {
    voidDocument: jest.fn().mockResolvedValue({ id: 1 }),
    getVoid: jest.fn().mockResolvedValue({ id: 1 }),
    listVoids: jest.fn().mockResolvedValue([]),
  };
  const controller = new VoidController(voids as any);
  beforeEach(() => jest.clearAllMocks());

  it('void needs the type Delete ability', async () => {
    await expect(
      controller.voidDocument(
        reqWith([['View', 'SaleInvoice']], '/api/sale-invoices/:id/void'),
        1,
        {},
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await controller.voidDocument(
      reqWith([['Delete', 'SaleInvoice']], '/api/sale-invoices/:id/void'),
      1,
      {},
    );
    expect(voids.voidDocument).toHaveBeenCalled();
  });

  it('getVoid needs the type View ability', async () => {
    await expect(
      controller.getVoid(reqWith([], '/api/bills/:id/void'), 1),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(voids.getVoid).not.toHaveBeenCalled();
    await controller.getVoid(
      reqWith([['View', 'Bill']], '/api/bills/:id/void'),
      1,
    );
    expect(voids.getVoid).toHaveBeenCalledWith(
      VOID_DOCUMENTS_BY_TYPE.get('Bill'),
      1,
    );
  });

  it('listVoids filters to viewable types and checks an explicit type', async () => {
    const req = reqWith([
      ['View', 'Bill'],
      ['View', 'PaymentMade'],
    ]);
    expect(viewableTypes(req).sort()).toEqual(['Bill', 'BillPayment']);
    await controller.listVoids(req);
    expect(voids.listVoids).toHaveBeenCalledWith(undefined, undefined, [
      'Bill',
      'BillPayment',
    ]);
    await expect(
      controller.listVoids(req, 'SaleInvoice'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(controller.listVoids(reqWith([]))).resolves.toEqual({
      data: [],
    });
  });

  it('assertAbility rejects a request without ability', () => {
    expect(() =>
      assertAbility({} as any, 'View', VOID_DOCUMENTS_BY_TYPE.get('Bill')),
    ).toThrow(ForbiddenException);
  });
});
