import { ExportPdf } from './ExportPdf';

/**
 * Renders the export with the conversion mocked and returns the HTML that
 * would have been handed to the converter.
 */
const renderExportHtml = async (
  data: Record<string, any>[],
): Promise<string> => {
  const convertHtmlContent = jest.fn().mockResolvedValue(Buffer.from('%PDF'));
  const exportPdf = new ExportPdf({ convertHtmlContent } as any);

  await exportPdf.pdf(
    [
      { accessor: 'name', name: 'Name' },
      { accessor: 'balance', name: 'Balance' },
      { accessor: 'city', name: 'City', group: 'address' },
    ],
    data,
    'Customers',
    'All customers',
  );
  return convertHtmlContent.mock.calls[0][0];
};

describe('ExportPdf', () => {
  it('renders markup in cell values as text', async () => {
    const html = await renderExportHtml([
      {
        name: '<iframe src="https://example.invalid/"></iframe>',
        balance: 'Smith & Co',
        address: { city: '<b>Town</b>' },
      },
    ]);

    expect(html).not.toContain('<iframe');
    expect(html).not.toContain('<b>Town</b>');
    expect(html).toContain(
      '<span>&lt;iframe src=&quot;https://example.invalid/&quot;&gt;&lt;/iframe&gt;</span>',
    );
    expect(html).toContain('<span>Smith &amp; Co</span>');
    expect(html).toContain('<span>&lt;b&gt;Town&lt;/b&gt;</span>');
  });

  it('renders plain values, numbers and missing values as before', async () => {
    const html = await renderExportHtml([
      { name: 'Acme Inc.', balance: 1200.5, address: {} },
    ]);

    expect(html).toContain('<td class="cell--name');
    expect(html).toContain('<span>Acme Inc.</span>');
    expect(html).toContain('<span>1200.5</span>');
    expect(html).toMatch(/<td class="cell--city[^"]*"><span><\/span><\/td>/);
    expect(html).toContain('Customers');
  });
});
