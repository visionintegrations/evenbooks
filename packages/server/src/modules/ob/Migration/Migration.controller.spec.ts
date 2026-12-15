import { ForbiddenException } from '@nestjs/common';
import { ObMigrationController } from './Migration.controller';

const allow = (granted: string[]) => ({
  can: (action: string, subject: string) =>
    granted.includes(`${action}:${subject}`),
});

function makeController() {
  const qboImport = {
    dryRun: jest.fn(async () => ({})),
    commit: jest.fn(async () => ({})),
  };
  const txnImport = {
    dryRun: jest.fn(async () => ({})),
    commit: jest.fn(async () => ({})),
  };
  const controller = new ObMigrationController(
    qboImport as any,
    {} as any,
    txnImport as any,
  );
  return { controller, qboImport, txnImport };
}

const body = { content: 'x' } as any;
const req = (granted: string[]) => ({ ability: allow(granted), body }) as any;

describe('ObMigrationController commit permissions', () => {
  const journal = ['Create:ManualJournal', 'Edit:ManualJournal'];

  it('requires ManualJournal Create and Edit to commit invoices and bills (they post to Opening Balance Equity)', async () => {
    const cases = [
      ['invoices', ['Create:SaleInvoice', 'Edit:SaleInvoice']],
      ['bills', ['Create:Bill', 'Edit:Bill']],
    ] as const;
    for (const [resource, own] of cases) {
      const { controller, qboImport } = makeController();
      for (const granted of [
        [...own],
        [...own, 'Create:ManualJournal'],
        [...own, 'Edit:ManualJournal'],
      ]) {
        expect(() =>
          controller.commit(resource, undefined, body, req(granted)),
        ).toThrow(ForbiddenException);
      }
      expect(qboImport.commit).not.toHaveBeenCalled();
      await controller.commit(
        resource,
        undefined,
        body,
        req([...own, ...journal]),
      );
      expect(qboImport.commit).toHaveBeenCalledTimes(1);
    }
  });

  it('still requires the document permission itself', () => {
    const { controller } = makeController();
    expect(() =>
      controller.commit('invoices', undefined, body, req(journal)),
    ).toThrow(ForbiddenException);
  });

  it('does not require ManualJournal for list resources', async () => {
    const { controller, qboImport } = makeController();
    await controller.commit(
      'customers',
      undefined,
      body,
      req(['Create:Customer', 'Edit:Customer']),
    );
    expect(qboImport.commit).toHaveBeenCalledTimes(1);
  });
});

describe('ObMigrationController transaction imports (G38)', () => {
  const cases = [
    ['journal-entries', 'ManualJournal'],
    ['expenses', 'Expense'],
    ['estimates', 'SaleEstimate'],
    ['sales-receipts', 'SaleReceipt'],
    ['credit-memos', 'CreditNote'],
  ] as const;

  it('needs View of the type to dry run and Create and Edit to commit', async () => {
    for (const [resource, subject] of cases) {
      const { controller, qboImport, txnImport } = makeController();
      expect(() =>
        controller.dryRun(resource, undefined, body, req([])),
      ).toThrow(ForbiddenException);
      await controller.dryRun(
        resource,
        undefined,
        body,
        req([`View:${subject}`]),
      );
      expect(txnImport.dryRun).toHaveBeenCalledTimes(1);
      for (const granted of [[`Create:${subject}`], [`Edit:${subject}`]]) {
        expect(() =>
          controller.commit(resource, undefined, body, req(granted)),
        ).toThrow(ForbiddenException);
      }
      await controller.commit(
        resource,
        undefined,
        body,
        req([`Create:${subject}`, `Edit:${subject}`]),
      );
      expect(txnImport.commit).toHaveBeenCalledTimes(1);
      expect(qboImport.commit).not.toHaveBeenCalled();
    }
  });

  it('rejects an unknown resource', () => {
    const { controller } = makeController();
    expect(() =>
      controller.dryRun('payments', undefined, body, req([])),
    ).toThrow(/Unknown resource/);
  });
});
