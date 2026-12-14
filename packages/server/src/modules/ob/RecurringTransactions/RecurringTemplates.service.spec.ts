import { RecurringTemplatesService } from './RecurringTemplates.service';

const pausedBill = {
  id: 1,
  name: 'Rent',
  txnType: 'bill',
  scheduleType: 'scheduled',
  frequency: 'month',
  repeatInterval: 1,
  startDate: '2026-11-01',
  endDate: null,
  maxOccurrences: null,
  daysInAdvance: 0,
  remindDaysBefore: 0,
  status: 'paused',
  nextDate: '2026-12-01',
  triggerDate: '2026-12-01',
  previousDate: '2026-11-01',
  occurrencesCount: 1,
  failureCount: 1,
  lastError: 'CREATOR_NOT_AUTHORISED: gone.',
  createdBy: 7,
  amount: 1500,
  payload: '{}',
};

function setup(userId: number | undefined) {
  const row: any = { ...pausedBill };
  const patch = jest.fn(async (fields: any) => {
    Object.assign(row, fields);
    return 1;
  });
  const findById = jest.fn(() => {
    const p: any = Promise.resolve({ ...row });
    p.patch = patch;
    return p;
  });
  const templateModel = () => ({ query: () => ({ findById }) });
  const service = new RecurringTemplatesService(
    templateModel as any,
    (() => ({})) as any,
    { today: async () => '2026-12-13' } as any,
    { enqueueCurrentTenant: jest.fn(async () => undefined) } as any,
    { get: (k: string) => (k === 'userId' ? userId : undefined) } as any,
  );
  return { service, row, patch };
}

describe('B4 RecurringTemplatesService.resume', () => {
  it('hands the template over to the user who resumes it and clears the error', async () => {
    const { service, row } = setup(42);
    const out = await service.resume(1);
    expect(row.createdBy).toBe(42);
    expect(out).toMatchObject({ status: 'active', lastError: null });
  });

  it('keeps the creator when no user is in context', async () => {
    const { service, row } = setup(undefined);
    await service.resume(1);
    expect(row.createdBy).toBe(7);
  });
});

describe('B4 RecurringTemplatesService.edit', () => {
  const dto = {
    name: 'Rent',
    txnType: 'bill',
    scheduleType: 'scheduled',
    frequency: 'month',
    repeatInterval: 1,
    startDate: '2026-11-01',
    payload: {
      vendorId: 3,
      billDate: '2026-11-01',
      dueDate: '2026-11-30',
      entries: [{ index: 1, itemId: 1, quantity: 1, rate: 1500 }],
    },
  } as any;

  it('hands a completed template over to the user who edits it', async () => {
    const { service, row, patch } = setup(42);
    Object.assign(row, { status: 'completed', nextDate: null });
    await service.edit(1, dto);
    expect(patch).toHaveBeenCalledWith(
      expect.objectContaining({ createdBy: 42 }),
    );
    expect(row.createdBy).toBe(42);
  });

  it('keeps the creator when no user is in context', async () => {
    const { service, row } = setup(undefined);
    await service.edit(1, dto);
    expect(row.createdBy).toBe(7);
  });
});
