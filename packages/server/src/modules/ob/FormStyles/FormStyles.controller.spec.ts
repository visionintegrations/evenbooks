import { ForbiddenException } from '@nestjs/common';
import { assertCanPreview } from './FormStyles.controller';

const req = (allowed: Array<[string, string]>) =>
  ({
    ability: {
      can: (action: string, subject: string) =>
        allowed.some(([a, s]) => a === action && s === subject),
    },
  }) as any;

describe('form style preview permission (P8)', () => {
  it('needs the view ability of the form type', () => {
    expect(() =>
      assertCanPreview(req([['View', 'SaleInvoice']]), 'SaleInvoice'),
    ).not.toThrow();
    expect(() =>
      assertCanPreview(req([['View', 'SaleInvoice']]), 'CreditNote'),
    ).toThrow(ForbiddenException);
    expect(() =>
      assertCanPreview(req([['Create', 'SaleInvoice']]), 'SaleInvoice'),
    ).toThrow(ForbiddenException);
  });

  it('refuses a request without an ability or an unknown form type', () => {
    expect(() => assertCanPreview({} as any, 'SaleInvoice')).toThrow(
      ForbiddenException,
    );
    expect(() => assertCanPreview(req([['View', 'Bill']]), 'Bill')).toThrow(
      ForbiddenException,
    );
  });
});
