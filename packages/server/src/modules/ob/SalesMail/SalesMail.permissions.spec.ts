import { BadRequestException, ForbiddenException } from '@nestjs/common';
import {
  assertCanViewSentMails,
  sentMailViewPermission,
} from './SalesMail.permissions';

const ability = (allowed: string[]) => ({
  can: (action: string, subject: string) =>
    allowed.includes(`${action}:${subject}`),
});

describe('sent-mails permissions', () => {
  it('maps each document type to its own view ability', () => {
    expect(sentMailViewPermission('invoice')).toEqual({
      ability: 'View',
      subject: 'SaleInvoice',
    });
    expect(sentMailViewPermission('estimate')).toEqual({
      ability: 'View',
      subject: 'SaleEstimate',
    });
    expect(sentMailViewPermission('receipt')).toEqual({
      ability: 'View',
      subject: 'SaleReceipt',
    });
    expect(sentMailViewPermission('payment')).toEqual({
      ability: 'View',
      subject: 'PaymentReceive',
    });
    expect(sentMailViewPermission('credit_note')).toEqual({
      ability: 'View',
      subject: 'CreditNote',
    });
    expect(sentMailViewPermission('statement')).toEqual({
      ability: 'View',
      subject: 'Customer',
    });
  });

  it('rejects an unknown document type with 400', () => {
    expect(() => assertCanViewSentMails('bill', ability([]))).toThrow(
      BadRequestException,
    );
    expect(() => assertCanViewSentMails(undefined, ability([]))).toThrow(
      BadRequestException,
    );
  });

  it('refuses a user who can view customers but not invoices', () => {
    expect(() =>
      assertCanViewSentMails('invoice', ability(['View:Customer'])),
    ).toThrow(ForbiddenException);
    expect(() => assertCanViewSentMails('invoice', undefined)).toThrow(
      ForbiddenException,
    );
  });

  it('allows the matching view ability', () => {
    expect(
      assertCanViewSentMails('estimate', ability(['View:SaleEstimate'])),
    ).toBe('estimate');
    expect(
      assertCanViewSentMails('statement', ability(['View:Customer'])),
    ).toBe('statement');
  });
});
