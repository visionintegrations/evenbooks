import { YearEndService, fiscalYearView } from './YearEnd.service';

function makeService(fiscalYear: string | undefined) {
  const tenant = { id: 7, metadata: { fiscalYear } };
  const saveMetadata = jest.fn(
    async (_id: number, m: Record<string, unknown>) => {
      tenant.metadata = {
        ...tenant.metadata,
        ...(m as { fiscalYear: string }),
      };
    },
  );
  const record = jest.fn(async () => undefined);
  const emitAsync = jest.fn(async () => []);
  const service = new YearEndService(
    {
      getTenant: async () => tenant,
      getTenantMetadata: async () => tenant.metadata,
    } as never,
    { saveMetadata } as never,
    { emitAsync } as never,
    { record } as never,
    (() => ({})) as never,
    (() => ({})) as never,
  );
  return { service, saveMetadata, record, emitAsync };
}

describe('YearEndService', () => {
  it('fiscalYearView gives this, to-date and last fiscal year', () => {
    expect(fiscalYearView(4, '2026-12-13')).toEqual({
      startMonth: 4,
      startMonthName: 'april',
      date: '2026-12-13',
      thisFiscalYear: { from: '2026-04-01', to: '2027-03-31' },
      thisFiscalYearToDate: { from: '2026-04-01', to: '2026-12-13' },
      lastFiscalYear: { from: '2025-04-01', to: '2026-03-31' },
    });
  });

  it('reads the start month from metadata (January when unset)', async () => {
    expect(
      (await makeService(undefined).service.getFiscalYear('2026-05-05'))
        .startMonth,
    ).toBe(1);
    expect(
      (await makeService('July').service.getFiscalYear('2026-05-05'))
        .thisFiscalYear,
    ).toEqual({
      from: '2025-07-01',
      to: '2026-06-30',
    });
  });

  it('changing the start month saves the month name and audit-logs old and new', async () => {
    const { service, saveMetadata, record, emitAsync } = makeService('january');
    const view = await service.setStartMonth(4);
    expect(view.startMonth).toBe(4);
    expect(saveMetadata).toHaveBeenCalledWith(7, { fiscalYear: 'april' });
    expect(emitAsync).toHaveBeenCalled();
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'fiscal_year_changed',
        metadata: { from: 'january', to: 'april' },
      }),
    );
  });

  it('saving the same month is a no-op', async () => {
    const { service, saveMetadata, record } = makeService('april');
    await service.setStartMonth(4);
    expect(saveMetadata).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });

  it.each([0, 13, 2.5, NaN])('rejects start month %p', async (m) => {
    const { service } = makeService('january');
    await expect(service.setStartMonth(m)).rejects.toMatchObject({
      errorType: 'INVALID_FISCAL_YEAR_START_MONTH',
    });
  });
});
