import { ForbiddenException } from '@nestjs/common';
import { ObRecurringTransactionsController } from './RecurringTransactions.controller';

/** A CASL-like ability that allows only the listed "Action:Subject" pairs. */
const ability = (...allowed: string[]) => ({
  can: (action: string, subject: string) =>
    allowed.includes(`${action}:${subject}`),
});

const rows = [
  { id: 1, txnType: 'bill' },
  { id: 2, txnType: 'invoice' },
  { id: 3, txnType: 'journal_entry' },
];

function setup() {
  const templates = {
    list: jest.fn(async () => rows),
    reminders: jest.fn(async () => rows),
    get: jest.fn(async (id: number) => ({ id })),
    runs: jest.fn(async () => []),
    mustFind: jest.fn(async (id: number) => rows.find((r) => r.id === id)),
  };
  const controller = new ObRecurringTransactionsController(
    templates as any,
    {} as any,
  );
  return { controller, templates };
}

describe('B4 recurring controller: read authorization', () => {
  it('lists and reminds only the types the caller can View', async () => {
    const { controller } = setup();
    const req = { ability: ability('View:Bill', 'View:ManualJournal') } as any;
    expect((await controller.list({}, req)).map((r) => r.id)).toEqual([1, 3]);
    expect((await controller.reminders(req)).map((r) => r.id)).toEqual([1, 3]);
    expect(await controller.list({}, { ability: ability() } as any)).toEqual(
      [],
    );
  });

  it('refuses get and runs without View on the template type', async () => {
    const { controller, templates } = setup();
    const req = { ability: ability('View:Bill', 'Create:SaleInvoice') } as any;
    await expect(controller.get(2, req)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(controller.runs(2, req)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(templates.get).not.toHaveBeenCalled();
    expect(templates.runs).not.toHaveBeenCalled();
    await expect(controller.get(1, req)).resolves.toEqual({ id: 1 });
    await expect(controller.runs(1, req)).resolves.toEqual([]);
  });

  it('refuses a request without an ability', async () => {
    const { controller } = setup();
    await expect(controller.get(1, {} as any)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });
});
