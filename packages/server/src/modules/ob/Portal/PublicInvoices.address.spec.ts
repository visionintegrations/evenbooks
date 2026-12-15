import { PublicInvoicesService } from './PublicInvoices.service';

describe('PublicInvoicesService organization address', () => {
  it('sends the organization address as plain text lines', async () => {
    const meta = {
      name: `O'Brien & Co`,
      location: 'US',
      address: { address1: '1 "Main" St', city: 'Springfield' },
      addressTextFormatted: '<strong>not used</strong>',
    };
    const args: any[] = Array.from({ length: 12 }, () => ({}));
    args[1] = { getTenantMetadata: () => Promise.resolve(meta) };
    const s = new (PublicInvoicesService as any)(...args);
    jest.spyOn(s, 'payability').mockResolvedValue({
      balanceMilli: 0,
      voided: false,
      reason: null,
      methods: [],
      allowPartial: false,
      provider: null,
    });
    const view = await s.invoiceView({
      invoiceNo: 'INV-1',
      invoiceDate: '2026-01-01',
      entries: [],
    });
    expect(view.organization.address).toBe(
      `O'Brien & Co\n1 "Main" St\nSpringfield\nUnited States`,
    );
  });
});
