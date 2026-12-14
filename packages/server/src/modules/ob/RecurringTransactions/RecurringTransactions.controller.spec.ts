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
  { id: 4, txnType: 'bill', status: 'completed' },
];

function setup() {
  const templates = {
    list: jest.fn(async () => rows),
    reminders: jest.fn(async () => rows),
    get: jest.fn(async (id: number) => ({ id })),
    runs: jest.fn(async () => []),
    mustFind: jest.fn(async (id: number) => rows.find((r) => r.id === id)),
    create: jest.fn(async () => ({ id: 9 })),
    edit: jest.fn(async (id: number) => ({ id })),
    delete: jest.fn(async () => ({ ok: true })),
    pause: jest.fn(async (id: number) => ({ id })),
    resume: jest.fn(async (id: number) => ({ id })),
  };
  const generator = {
    use: jest.fn(async () => ({ txnId: 1 })),
    runNext: jest.fn(async () => ({ txnId: 2 })),
  };
  const controller = new ObRecurringTransactionsController(
    templates as any,
    generator as any,
  );
  return { controller, templates, generator };
}

describe('B4 recurring controller: read authorization', () => {
  it('lists and reminds only the types the caller can View', async () => {
    const { controller } = setup();
    const req = { ability: ability('View:Bill', 'View:ManualJournal') } as any;
    expect((await controller.list({}, req)).map((r) => r.id)).toEqual([
      1, 3, 4,
    ]);
    expect((await controller.reminders(req)).map((r) => r.id)).toEqual([
      1, 3, 4,
    ]);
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

describe('B4 recurring controller: write authorization matches the action', () => {
  const forbidden = (p: Promise<unknown>) =>
    expect(p).rejects.toBeInstanceOf(ForbiddenException);
  const billDto = { txnType: 'bill' } as any;

  it('edit needs Edit and Create on the type: Edit alone is refused', async () => {
    const { controller, templates } = setup();
    for (const allowed of [['Edit:Bill'], ['Create:Bill']]) {
      await forbidden(
        controller.edit(1, billDto, { ability: ability(...allowed) } as any),
      );
    }
    expect(templates.edit).not.toHaveBeenCalled();
    await expect(
      controller.edit(1, billDto, {
        ability: ability('Edit:Bill', 'Create:Bill'),
      } as any),
    ).resolves.toEqual({ id: 1 });
  });

  it('edit of a completed template with only Edit is refused', async () => {
    const { controller, templates } = setup();
    await forbidden(
      controller.edit(4, billDto, { ability: ability('Edit:Bill') } as any),
    );
    expect(templates.edit).not.toHaveBeenCalled();
  });

  it('edit that changes the type needs Edit and Create on both types', async () => {
    const { controller, templates } = setup();
    const dto = { txnType: 'invoice' } as any;
    for (const allowed of [
      ['Edit:Bill', 'Create:Bill', 'Edit:SaleInvoice'],
      ['Edit:Bill', 'Create:Bill', 'Create:SaleInvoice'],
      ['Edit:Bill', 'Edit:SaleInvoice', 'Create:SaleInvoice'],
    ]) {
      await forbidden(
        controller.edit(1, dto, { ability: ability(...allowed) } as any),
      );
    }
    expect(templates.edit).not.toHaveBeenCalled();
    await expect(
      controller.edit(1, dto, {
        ability: ability(
          'Edit:Bill',
          'Create:Bill',
          'Edit:SaleInvoice',
          'Create:SaleInvoice',
        ),
      } as any),
    ).resolves.toEqual({ id: 1 });
  });

  it('pause needs Edit', async () => {
    const { controller, templates } = setup();
    await forbidden(
      controller.pause(1, { ability: ability('Create:Bill') } as any),
    );
    expect(templates.pause).not.toHaveBeenCalled();
    await expect(
      controller.pause(1, { ability: ability('Edit:Bill') } as any),
    ).resolves.toEqual({ id: 1 });
  });

  it('resume needs Edit, and Create because the resumer takes the template over', async () => {
    const { controller, templates } = setup();
    await forbidden(
      controller.resume(1, { ability: ability('Create:Bill') } as any),
    );
    await forbidden(
      controller.resume(1, { ability: ability('Edit:Bill') } as any),
    );
    expect(templates.resume).not.toHaveBeenCalled();
    await expect(
      controller.resume(1, {
        ability: ability('Edit:Bill', 'Create:Bill'),
      } as any),
    ).resolves.toEqual({ id: 1 });
  });

  it('delete needs Delete', async () => {
    const { controller, templates } = setup();
    await forbidden(
      controller.delete(1, {
        ability: ability('Create:Bill', 'Edit:Bill'),
      } as any),
    );
    expect(templates.delete).not.toHaveBeenCalled();
    await expect(
      controller.delete(1, { ability: ability('Delete:Bill') } as any),
    ).resolves.toEqual({ ok: true });
  });

  it('create, use and run-now keep needing Create', async () => {
    const { controller, templates, generator } = setup();
    const editOnly = { ability: ability('Edit:Bill', 'Delete:Bill') } as any;
    await forbidden(controller.create(billDto, editOnly) as Promise<unknown>);
    await forbidden(controller.use(1, {} as any, editOnly));
    await forbidden(controller.run(1, editOnly));
    expect(templates.create).not.toHaveBeenCalled();
    expect(generator.use).not.toHaveBeenCalled();
    expect(generator.runNext).not.toHaveBeenCalled();
    const creator = { ability: ability('Create:Bill') } as any;
    await expect(controller.create(billDto, creator)).resolves.toEqual({
      id: 9,
    });
    await expect(controller.use(1, {} as any, creator)).resolves.toEqual({
      txnId: 1,
    });
    await expect(controller.run(1, creator)).resolves.toEqual({ txnId: 2 });
  });
});
