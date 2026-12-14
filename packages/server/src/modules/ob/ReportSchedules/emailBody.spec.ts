import { emailHtml, escapeHtml, tableToHtml } from './emailBody';

describe('M7.4e email body', () => {
  it('escapes every piece of user text', () => {
    const html = emailHtml({
      reportName: '<script>x</script>',
      periodLabel: '2026-12-01 to 2026-12-31',
      note: 'Hi "team"\nsee <b>this</b>',
      attachmentNames: ['P&L.xlsx'],
    });
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain(
      'Hi &quot;team&quot;<br>see &lt;b&gt;this&lt;/b&gt;',
    );
    expect(html).toContain('P&amp;L.xlsx');
    expect(escapeHtml("'")).toBe('&#39;');
  });

  it('renders nested report rows as an indented table', () => {
    const html = tableToHtml({
      columns: [
        { key: 'name', label: 'Account' },
        { key: 'total', label: 'Total' },
      ],
      rows: [
        {
          cells: [{ value: 'Income' }, { value: '1,935.30' }],
          children: [{ cells: [{ value: 'Sales' }, { value: '1,935.30' }] }],
        },
      ],
    });
    expect(html).toContain(
      '<th style="text-align:left;padding:4px 8px">Account</th>',
    );
    expect(html).toContain('padding-left:20px">Sales</td>');
    expect(tableToHtml(null)).toBe('');
  });
});
