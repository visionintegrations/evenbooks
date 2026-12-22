import { DeleteBankReconciliationService } from './DeleteBankReconciliation.service';
import { UndoBankReconciliationService } from './UndoBankReconciliation.service';
import { UpdateBankReconciliationService } from './UpdateBankReconciliation.service';

/**
 * Every command locks before the read it decides on; otherwise it can act on a draft that a void or
 * a finish has just changed.
 */
describe('reconciliation commands lock the reconciliation before reading it', () => {
  const stop = new Error('stop after the read');
  const setup = () => {
    const calls: string[] = [];
    const repository = {
      lockReconciliation: async (id: number) => {
        calls.push(`lock ${id}`);
      },
      lockAccountReconciliations: async (id: number) => {
        calls.push(`lock account of ${id}`);
      },
      getReconciliationOrThrow: async () => {
        calls.push('read');
        throw stop;
      },
    } as any;
    const uow = { withTransaction: (work: any) => work({}) } as any;
    return { calls, repository, uow };
  };
  const none = {} as any;

  it('update', async () => {
    const { calls, repository, uow } = setup();
    const service = Object.assign(
      Object.create(UpdateBankReconciliationService.prototype),
      { repository, uow },
    ) as UpdateBankReconciliationService;
    await expect(service.updateBankReconciliation(4, none)).rejects.toBe(stop);
    expect(calls).toEqual(['lock 4', 'read']);
  });

  it('delete', async () => {
    const { calls, repository, uow } = setup();
    const service = Object.assign(
      Object.create(DeleteBankReconciliationService.prototype),
      { repository, uow },
    ) as DeleteBankReconciliationService;
    await expect(service.deleteBankReconciliation(4)).rejects.toBe(stop);
    expect(calls).toEqual(['lock 4', 'read']);
  });

  it('undo locks the later reconciliations of the account too', async () => {
    const { calls, repository, uow } = setup();
    const service = Object.assign(
      Object.create(UndoBankReconciliationService.prototype),
      { repository, uow },
    ) as UndoBankReconciliationService;
    await expect(service.undoBankReconciliation(4, none)).rejects.toBe(stop);
    expect(calls).toEqual(['lock account of 4', 'read']);
  });
});
