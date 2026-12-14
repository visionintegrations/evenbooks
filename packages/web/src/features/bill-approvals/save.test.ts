import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';
import type { BillInput } from '@/data/types';
import { saveBillWithApproval } from './save';

const input = { billNo: 'B-9' } as unknown as BillInput;

const deps = (saveBill: () => Promise<{ id: string; billNo: string }>) => ({
  saveBill: vi.fn(saveBill),
  saveForApproval: vi.fn(async () => ({ id: '9', billNo: 'B-9', submitError: null })),
});

describe('saveBillWithApproval', () => {
  it('a bill the form knows needs approval goes straight to save-and-submit', async () => {
    const d = deps(async () => ({ id: '1', billNo: 'B-1' }));
    const r = await saveBillWithApproval(null, input, true, d);
    expect(d.saveBill).not.toHaveBeenCalled();
    expect(r).toEqual({ id: '9', billNo: 'B-9', submitted: true, submitError: null });
  });

  it('falls back to save-and-submit when the engine says BILL_APPROVAL_REQUIRED (e.g. a foreign-currency bill whose base total is over the threshold)', async () => {
    const d = deps(async () => {
      throw new ApiError('needs approval', 400, ['BILL_APPROVAL_REQUIRED']);
    });
    const r = await saveBillWithApproval('5', input, false, d);
    expect(d.saveBill).toHaveBeenCalledWith('5', input);
    expect(d.saveForApproval).toHaveBeenCalledWith('5', input);
    expect(r.submitted).toBe(true);
  });

  it('a plain save stays a plain save; other errors are rethrown', async () => {
    const ok = deps(async () => ({ id: '1', billNo: 'B-1' }));
    expect(await saveBillWithApproval(null, input, false, ok)).toEqual({
      id: '1',
      billNo: 'B-1',
      submitted: false,
      submitError: null,
    });
    const bad = deps(async () => {
      throw new ApiError('Vendor gone', 400, ['CONTACT_NOT_FOUND']);
    });
    await expect(saveBillWithApproval(null, input, false, bad)).rejects.toThrow('Vendor gone');
    expect(bad.saveForApproval).not.toHaveBeenCalled();
  });
});
