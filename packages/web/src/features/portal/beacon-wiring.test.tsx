import { beforeEach, describe, expect, it, vi } from 'vitest';
import { waitFor } from '@testing-library/react';
import { renderRoute } from '@/test/render-route';
import { PublicInvoicePage } from './PublicInvoicePage';
import { PortalInvoicePage, PortalPage } from './PortalPage';

const beacon = vi.fn();
vi.mock('./use-view-beacon', () => ({ useViewBeacon: (path: string | null) => beacon(path) }));
// The pages' data never arrives: only the beacon wiring is under test.
vi.mock('@/data/engine/http', () => ({ publicRequest: () => new Promise(() => undefined) }));

describe('Viewed beacon wiring (M7e)', () => {
  beforeEach(() => beacon.mockReset());

  it('the shared invoice link page sends its beacon', async () => {
    renderRoute(() => <PublicInvoicePage />, { routePath: '/invoice/$token', url: '/invoice/tok1' });
    await waitFor(() => expect(beacon).toHaveBeenCalledWith('/api/ob/public/invoices/tok1/viewed'));
  });

  it('an invoice opened from the portal sends its beacon', async () => {
    renderRoute(() => <PortalInvoicePage />, {
      routePath: '/portal/$token/invoices/$invoiceId',
      url: '/portal/ptok/invoices/7',
    });
    await waitFor(() => expect(beacon).toHaveBeenCalledWith('/api/ob/public/portal/ptok/invoices/7/viewed'));
  });

  it('the portal summary sends none', async () => {
    const { container } = renderRoute(() => <PortalPage />, {
      routePath: '/portal/$token',
      url: '/portal/ptok',
    });
    await waitFor(() => expect(container.textContent).not.toBe(''));
    expect(beacon).not.toHaveBeenCalled();
  });
});
