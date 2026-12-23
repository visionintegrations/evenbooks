import { ServiceError } from '@/modules/Items/ServiceError';
import { ImportedBillsService } from './ImportedBills.service';
import { billApprovalBypassReason } from './BillApprovals.context';

const required = () =>
  new ServiceError('BILL_APPROVAL_REQUIRED', 'needs approval');

/** A tenant knex stand-in serving the stored opening-balance journal (or none). */
const fakeKnex = (storedDate: string | null, laterDate?: string) => {
  const q = (rows: unknown) => {
    const b: any = { dir: 'asc' };
    for (const m of ['where', 'whereNotNull', 'whereIn']) {
      b[m] = () => b;
    }
    b.orderBy = (_c: string, dir: string) => {
      b.dir = dir;
      return b;
    };
    b.select = async () => rows;
    // Two opening journals: `storedDate` (earliest) and `laterDate`.
    b.first = async () =>
      storedDate
        ? { date: b.dir === 'desc' && laterDate ? laterDate : storedDate }
        : undefined;
    return b;
  };
  return () => (table: string) =>
    table === 'obExternalIds' ? q(storedDate ? [{ entityId: 5 }] : []) : q([]);
};

const setup = (opts: {
  /** Approve bills (Bill:Approve). Alone it no longer unlocks the import bypass. */
  canApprove?: boolean;
  /** Change approval settings (Preferences:Mutate): the ability the import bypass needs. */
  canChangeSettings?: boolean;
  storedDate?: string | null;
  laterDate?: string;
  createFails?: boolean;
  editOpen?: boolean;
}) => {
  const seen: { open: boolean; bypass: string | null }[] = [];
  const bills = {
    createBill: jest.fn(async (dto: any) => {
      seen.push({ open: dto.open, bypass: billApprovalBypassReason() });
      if (dto.open && opts.createFails && !billApprovalBypassReason()) {
        throw required();
      }
      return { id: 11, openedAt: dto.open ? 'x' : null };
    }),
    editBill: jest.fn(async (_id: number, dto: any) => {
      seen.push({ open: dto.open, bypass: billApprovalBypassReason() });
      if (dto.open) throw required();
      return { id: 11, openedAt: opts.editOpen ? 'x' : null };
    }),
  };
  const approvals = { submit: jest.fn(async () => ({})) };
  const guard = {
    getAbilityForUser: async () => ({
      can: (action: string, subject: string) =>
        (action === 'Approve' && subject === 'Bill' && !!opts.canApprove) ||
        (action === 'manage-accounting-settings' &&
          subject === 'Preferences' &&
          !!opts.canChangeSettings),
    }),
  };
  const service = new ImportedBillsService(
    bills as any,
    approvals as any,
    guard as any,
    fakeKnex(
      opts.storedDate === undefined ? '2026-01-31' : opts.storedDate,
      opts.laterDate,
    ) as any,
  );
  return { service, bills, approvals, seen };
};

const dto = (billDate = '2026-01-15') =>
  ({ billDate, open: true, vendorId: 3, entries: [] }) as any;

describe('Evenbooks M7.4b imported bills', () => {
  it('a user who may change approval settings, importing a bill dated on/before the STORED conversion date, bypasses with a reason', async () => {
    const { service, seen, approvals } = setup({
      canChangeSettings: true,
      createFails: true,
    });
    await service.create(dto('2026-01-31'), { source: 'qbo-csv' });
    expect(seen).toEqual([{ open: true, bypass: 'Imported from qbo-csv' }]);
    expect(approvals.submit).not.toHaveBeenCalled();
  });

  it('no stored conversion date: no bypass, the bill is created pending', async () => {
    const { service, seen, approvals } = setup({
      canChangeSettings: true,
      createFails: true,
      storedDate: null,
    });
    await service.create(dto('2025-06-30'), { source: 'qbo-csv' });
    expect(seen.every((x) => x.bypass === null)).toBe(true);
    expect(seen[seen.length - 1].open).toBe(false);
    expect(approvals.submit).toHaveBeenCalledWith(11);
  });

  it('a non-approver import goes through approval: created as draft and submitted, not refused', async () => {
    const { service, seen, approvals } = setup({
      canApprove: false,
      createFails: true,
    });
    const bill = await service.create(dto(), { source: 'qbo-csv' });
    expect(seen).toEqual([
      { open: true, bypass: null },
      { open: false, bypass: null },
    ]);
    expect(approvals.submit).toHaveBeenCalledWith(11);
    expect(bill.openedAt).toBeNull();
  });

  it('a bill dated after the stored conversion date does not bypass', async () => {
    const { service, seen, approvals } = setup({
      canChangeSettings: true,
      createFails: true,
    });
    await service.create(dto('2026-02-01'), { source: 'qbo-csv' });
    expect(seen[0].bypass).toBeNull();
    expect(approvals.submit).toHaveBeenCalledWith(11);
  });

  it('edits never bypass; a draft edit that needs approval is resubmitted', async () => {
    const { service, seen, approvals } = setup({ canChangeSettings: true });
    await service.edit(11, dto());
    expect(seen.every((x) => x.bypass === null)).toBe(true);
    expect(approvals.submit).toHaveBeenCalledWith(11);
  });

  it('uses the EARLIEST opening journal date as the cutoff', async () => {
    const { service, seen } = setup({
      canChangeSettings: true,
      createFails: true,
      storedDate: '2026-01-31',
      laterDate: '2026-06-30',
    });
    // Dated after the earliest but before the later journal: no bypass.
    await service.create(dto('2026-03-01'), { source: 'qbo-csv' });
    expect(seen[0].bypass).toBeNull();
  });

  it('a stored conversion date in the future gives no bypass', async () => {
    const { service, seen, approvals } = setup({
      canChangeSettings: true,
      createFails: true,
      storedDate: '2999-12-31',
    });
    await service.create(dto('2026-01-15'), { source: 'qbo-csv' });
    expect(seen.every((x) => x.bypass === null)).toBe(true);
    expect(approvals.submit).toHaveBeenCalledWith(11);
  });

  it('an approver WITHOUT the settings ability does not bypass: the bill goes through normal approval', async () => {
    const { service, seen, approvals } = setup({
      canApprove: true,
      canChangeSettings: false,
      createFails: true,
    });
    const bill = await service.create(dto('2026-01-15'), { source: 'qbo-csv' });
    expect(seen).toEqual([
      { open: true, bypass: null },
      { open: false, bypass: null },
    ]);
    expect(approvals.submit).toHaveBeenCalledWith(11);
    expect(bill.openedAt).toBeNull();
  });
});
