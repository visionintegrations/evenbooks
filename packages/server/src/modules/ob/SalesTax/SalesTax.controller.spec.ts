import { REQUIRED_PERMISSION_KEY } from '@/modules/Roles/RequirePermission.decorator';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { ObSalesTaxController } from './SalesTax.controller';

const required = (method: keyof ObSalesTaxController) =>
  Reflect.getMetadata(
    REQUIRED_PERMISSION_KEY,
    ObSalesTaxController.prototype[method],
  );

describe('C2 sales tax controller permissions', () => {
  it('an adjustment posts a journal to the GL, so it also needs ManualJournal Create', () => {
    expect(required('createAdjustment')).toEqual(
      expect.arrayContaining([
        { ability: 'Create', subject: AbilitySubject.TaxRate },
        { ability: 'Create', subject: AbilitySubject.ManualJournal },
      ]),
    );
  });

  it('a tax payment still needs TaxRate Create and Cashflow Create', () => {
    expect(required('createPayment')).toEqual(
      expect.arrayContaining([
        { ability: 'Create', subject: AbilitySubject.TaxRate },
        { ability: 'Create', subject: AbilitySubject.Cashflow },
      ]),
    );
  });
});
