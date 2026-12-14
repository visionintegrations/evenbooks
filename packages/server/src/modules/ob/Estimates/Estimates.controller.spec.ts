import { REQUIRED_PERMISSION_KEY } from '@/modules/Roles/RequirePermission.decorator';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { SaleEstimateAction } from '@/modules/SaleEstimates/types/SaleEstimates.types';
import { ObEstimatesController } from './Estimates.controller';

const permissionsOf = (handler: keyof ObEstimatesController) =>
  Reflect.getMetadata(
    REQUIRED_PERMISSION_KEY,
    ObEstimatesController.prototype[handler],
  );

describe('ObEstimatesController permissions', () => {
  it('reading the live acceptance link needs estimate Edit, like creating or revoking it', () => {
    const edit = [
      {
        ability: SaleEstimateAction.Edit,
        subject: AbilitySubject.SaleEstimate,
      },
    ];
    expect(permissionsOf('getAcceptanceLink')).toEqual(edit);
    expect(permissionsOf('createAcceptanceLink')).toEqual(edit);
    expect(permissionsOf('revokeAcceptanceLink')).toEqual(edit);
  });

  it('list statuses need estimate View only', () => {
    expect(permissionsOf('getStatuses')).toEqual([
      {
        ability: SaleEstimateAction.View,
        subject: AbilitySubject.SaleEstimate,
      },
    ]);
  });

  it('the internal memo: View to read, Edit to change', () => {
    expect(permissionsOf('getMemo')).toEqual([
      {
        ability: SaleEstimateAction.View,
        subject: AbilitySubject.SaleEstimate,
      },
    ]);
    expect(permissionsOf('updateMemo')).toEqual([
      {
        ability: SaleEstimateAction.Edit,
        subject: AbilitySubject.SaleEstimate,
      },
    ]);
  });
});
