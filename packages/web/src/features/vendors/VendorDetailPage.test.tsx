import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { renderRoute } from '@/test/render-route';
import { mockSource } from '@/mocks/api';
import { VendorDetailPage } from './VendorDetailPage';

describe('VendorDetailPage transactions', () => {
  it('says when a company-wide list behind it is capped', async () => {
    const vendor = (await mockSource.vendors())[0]!;
    const bill = { id: 'b', vendorId: 'other', billDate: '2026-01-01', total: 100, balance: 0, paid: 100 };
    const spy = vi
      .spyOn(mockSource, 'bills')
      .mockResolvedValue(Array.from({ length: 1000 }, (_, i) => ({ ...bill, id: `b${i}` }) as never));
    renderRoute(() => <VendorDetailPage />, { routePath: '/vendors/$id', url: `/vendors/${vendor.id}` });
    expect(await screen.findByRole('status', { name: 'Partial list' })).toHaveTextContent(
      'Sorting and filters cover only the first 1,000 bills.',
    );
    spy.mockRestore();
  });
});
