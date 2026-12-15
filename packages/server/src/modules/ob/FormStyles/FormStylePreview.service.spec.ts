import { ServiceError } from '@/modules/Items/ServiceError';
import { FormStylePreviewService } from './FormStylePreview.service';

const renderers = {
  SaleInvoice: jest.fn((props: any) => `<html>${JSON.stringify(props)}</html>`),
  SaleEstimate: jest.fn(() => '<html>estimate</html>'),
  SaleReceipt: jest.fn(() => '<html>receipt</html>'),
  CreditNote: jest.fn(() => '<html>credit</html>'),
  PaymentReceive: jest.fn(() => '<html>payment</html>'),
};

function setup(branding: Record<string, any> = {}) {
  const orgBranding = {
    execute: jest.fn(async () => ({
      companyName: 'Harbor Lights Catering',
      companyAddress: '1 Pier Rd',
      primaryColor: '#123456',
      ...branding,
    })),
  };
  const presign = {
    getPresignedUrl: jest.fn(async (key: string) => `https://files/${key}?sig`),
  };
  const service = new FormStylePreviewService(
    orgBranding as any,
    presign as any,
    renderers as any,
  );
  return { service, presign };
}

const lastProps = () =>
  renderers.SaleInvoice.mock.calls[
    renderers.SaleInvoice.mock.calls.length - 1
  ][0] as any;

describe('FormStylePreviewService (P8)', () => {
  beforeEach(() => jest.clearAllMocks());

  it('rejects an unknown resource with 400', async () => {
    const { service } = setup();
    await expect(
      service.preview({ resource: 'Bill', attributes: {} }),
    ).rejects.toMatchObject({ errorType: 'FORM_STYLE_RESOURCE_INVALID' });
    try {
      await service.preview({ resource: 'Bill', attributes: {} });
    } catch (e) {
      expect(e).toBeInstanceOf(ServiceError);
      expect((e as ServiceError).getStatus()).toBe(400);
    }
  });

  it('renders the resource defaults merged with branding and the submitted style', async () => {
    const { service } = setup();
    const html = await service.preview({
      resource: 'SaleInvoice',
      attributes: {
        primaryColor: '#ff8800',
        showDueDate: false,
        dueDateLabel: 'Pay by',
      },
    });
    expect(html.startsWith('<html>')).toBe(true);
    const props = lastProps();
    expect(props.companyName).toBe('Harbor Lights Catering');
    expect(props.primaryColor).toBe('#ff8800');
    expect(props.showDueDate).toBe(false);
    expect(props.dueDateLabel).toBe('Pay by');
    // Sample data from the defaults.
    expect(props.invoiceNumberLabel).toBe('Invoice number');
    expect(Array.isArray(props.lines)).toBe(true);
    expect(props.lines.length).toBeGreaterThan(0);
  });

  it('drops keys that are not style attributes of the resource, and non-scalar values', async () => {
    const { service } = setup();
    await service.preview({
      resource: 'SaleInvoice',
      attributes: {
        notAnAttribute: 'x',
        lines: [{ item: 'injected' }],
        companyLogoUri: 'https://tracker.example/pixel.png',
        companyName: 'Someone Else',
        showDueDate: { nested: true },
      },
    });
    const props = lastProps();
    expect(props).not.toHaveProperty('notAnAttribute');
    expect(props.lines[0].item).not.toBe('injected');
    expect(props.companyLogoUri).not.toBe('https://tracker.example/pixel.png');
    expect(props.companyName).toBe('Harbor Lights Catering');
    expect(props.showDueDate).toBe(true);
  });

  it('sanitizes HTML in string attributes', async () => {
    const { service } = setup();
    await service.preview({
      resource: 'SaleInvoice',
      attributes: { dueDateLabel: '<img src=x onerror=alert(1)>Due <b>by</b>' },
    });
    expect(lastProps().dueDateLabel).toBe('Due <b>by</b>');
  });

  it('resolves companyLogoKey to a presigned URL, and hides the logo when it cannot', async () => {
    const { service, presign } = setup();
    await service.preview({
      resource: 'SaleInvoice',
      attributes: { companyLogoKey: 'logo-1.png', showCompanyLogo: true },
    });
    expect(presign.getPresignedUrl).toHaveBeenCalledWith('logo-1.png');
    expect(lastProps().companyLogoUri).toBe('https://files/logo-1.png?sig');

    presign.getPresignedUrl.mockRejectedValueOnce(new Error('no storage'));
    await service.preview({
      resource: 'SaleInvoice',
      attributes: { companyLogoKey: 'logo-2.png' },
    });
    expect(lastProps().companyLogoUri).toBe('');
  });

  it.each([
    ['SaleEstimate'],
    ['SaleReceipt'],
    ['CreditNote'],
    ['PaymentReceive'],
  ])('renders %s with its own renderer', async (resource) => {
    const { service } = setup();
    await service.preview({ resource, attributes: {} });
    expect((renderers as any)[resource]).toHaveBeenCalledTimes(1);
  });
});
