import { ForbiddenException } from '@nestjs/common';
import {
  assertAbility,
  DOCUMENT_VOID_CONTROLLERS,
  documentVoidController,
  VoidController,
  viewableTypes,
} from './Void.controller';
import { VOID_DOCUMENTS_BY_TYPE } from './VoidDocuments.registry';

const reqWith = (allowed: Array<[string, string]>): any => ({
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
  const controllerFor = (type: string) =>
    new (documentVoidController(VOID_DOCUMENTS_BY_TYPE.get(type)))(
      voids as any,
    );
  beforeEach(() => jest.clearAllMocks());

  it('void needs the type Delete ability', async () => {
    const invoices = controllerFor('SaleInvoice');
    await expect(
      invoices.voidDocument(reqWith([['View', 'SaleInvoice']]), 1, {}),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await invoices.voidDocument(reqWith([['Delete', 'SaleInvoice']]), 1, {});
    expect(voids.voidDocument).toHaveBeenCalled();
  });

  it('getVoid needs the type View ability', async () => {
    const bills = controllerFor('Bill');
    await expect(bills.getVoid(reqWith([]), 1)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(voids.getVoid).not.toHaveBeenCalled();
    await bills.getVoid(reqWith([['View', 'Bill']]), 1);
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

  it('gives every document route its own OpenAPI operationId', () => {
    const ids = DOCUMENT_VOID_CONTROLLERS.flatMap((c) =>
      ['voidDocument', 'getVoid'].map(
        (m) =>
          Reflect.getMetadata('swagger/apiOperation', c.prototype[m])
            ?.operationId,
      ),
    );
    expect(ids.every(Boolean)).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('assertAbility rejects a request without ability', () => {
    expect(() =>
      assertAbility({} as any, 'View', VOID_DOCUMENTS_BY_TYPE.get('Bill')),
    ).toThrow(ForbiddenException);
  });
});
