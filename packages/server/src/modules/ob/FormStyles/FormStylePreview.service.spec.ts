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
  // Saved styles and stored documents of the tenant.
  const templates = [
    { attributes: { companyLogoKey: 'logo-1.png' } },
    { attributes: { companyLogoKey: 'logo-2.png' } },
    { attributes: { companyLogoKey: 'contract.pdf' } },
  ];
  const documents: Record<string, any> = {
    'logo-1.png': { key: 'logo-1.png', mimeType: 'image/png' },
    'logo-2.png': { key: 'logo-2.png', mimeType: 'image/png' },
    'org-logo.jpg': { key: 'org-logo.jpg', mimeType: 'image/jpeg' },
    'contract.pdf': { key: 'contract.pdf', mimeType: 'application/pdf' },
    'receipt-9.png': { key: 'receipt-9.png', mimeType: 'image/png' },
  };
  const pdfTemplateModel = () => ({ query: jest.fn(async () => templates) });
  const documentModel = () => ({
    query: jest.fn(() => ({
      findOne: jest.fn(async ({ key }: any) => documents[key]),
    })),
  });
  const service = new FormStylePreviewService(
    orgBranding as any,
    presign as any,
    renderers as any,
    pdfTemplateModel as any,
    documentModel as any,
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

  it('uses the organization logo key', async () => {
    const { service, presign } = setup({ companyLogoKey: 'org-logo.jpg' });
    await service.preview({
      resource: 'SaleInvoice',
      attributes: { companyLogoKey: 'org-logo.jpg' },
    });
    expect(presign.getPresignedUrl).toHaveBeenCalledWith('org-logo.jpg');
  });

  it('ignores a logo key that is not a saved logo of the tenant, or not an image', async () => {
    const { service, presign } = setup({ companyLogoUri: 'https://files/org' });
    for (const key of ['receipt-9.png', 'contract.pdf', 'missing.png']) {
      await service.preview({
        resource: 'SaleInvoice',
        attributes: { companyLogoKey: key, showCompanyLogo: true },
      });
      expect(lastProps().companyLogoUri).toBe('https://files/org');
      expect(lastProps().companyLogoKey).not.toBe(key);
    }
    expect(presign.getPresignedUrl).not.toHaveBeenCalled();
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

  it('rejects more than 64 attributes or a string longer than 500 characters with 400', async () => {
    const { service } = setup();
    const many = Object.fromEntries(
      Array.from({ length: 65 }, (_, i) => [`showX${i}`, true]),
    );
    const tooMany = await service
      .preview({ resource: 'SaleInvoice', attributes: many })
      .catch((e) => e);
    expect(tooMany).toBeInstanceOf(ServiceError);
    expect(tooMany.errorType).toBe('FORM_STYLE_ATTRIBUTES_TOO_LARGE');
    expect(tooMany.getStatus()).toBe(400);

    const long = await service
      .preview({
        resource: 'SaleInvoice',
        attributes: { dueDateLabel: 'x'.repeat(501) },
      })
      .catch((e) => e);
    expect(long.errorType).toBe('FORM_STYLE_ATTRIBUTES_TOO_LARGE');
    expect(renderers.SaleInvoice).not.toHaveBeenCalled();

    await service.preview({
      resource: 'SaleInvoice',
      attributes: {
        ...Object.fromEntries(
          Array.from({ length: 63 }, (_, i) => [`showX${i}`, true]),
        ),
        dueDateLabel: 'x'.repeat(500),
      },
    });
    expect(renderers.SaleInvoice).toHaveBeenCalledTimes(1);
  });
});
