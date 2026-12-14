import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';
import type { BillInput } from '@/data/types';

const request = vi.fn();
vi.mock('@/data/engine/http', () => ({ request: (...args: unknown[]) => request(...args) }));
vi.mock('@/data/engine/dimensions', () => ({ dimensions: async () => ({}) }));
vi.mock('@/data/engine/purchases', () => ({ billBody: () => ({ vendor_id: 3 }) }));

const { saveBillForApproval } = await import('./api');

const input = { billNo: 'B-7' } as unknown as BillInput;

describe('saveBillForApproval', () => {
  beforeEach(() => request.mockReset());

  it('saves as a draft, submits, and returns the saved bill', async () => {
    request.mockResolvedValueOnce({ id: 41, billNumber: 'B-7' }).mockResolvedValueOnce({ status: 'pending' });
    const r = await saveBillForApproval(null, input);
    expect(r).toEqual({ id: '41', billNo: 'B-7', submitError: null });
    expect(request.mock.calls[0]?.[2]).toMatchObject({ body: { open: false } });
    expect(request.mock.calls[1]?.[1]).toBe('/api/ob/bills/{id}/submit-for-approval');
  });

  it('returns the saved draft with the submit error instead of throwing (a retry must not create a duplicate)', async () => {
    request
      .mockResolvedValueOnce({ id: 42, billNumber: 'B-8' })
      .mockRejectedValueOnce(new ApiError('Network down', 503));
    const r = await saveBillForApproval(null, input);
    expect(r).toEqual({ id: '42', billNo: 'B-8', submitError: 'Network down' });
  });

  it('still throws when the draft itself is not saved', async () => {
    request.mockRejectedValueOnce(new ApiError('Bill number already used', 400));
    await expect(saveBillForApproval(null, input)).rejects.toThrow('Bill number already used');
  });
});
