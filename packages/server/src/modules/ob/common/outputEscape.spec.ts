import * as xlsx from 'xlsx';
import {
  escapeHtml,
  escapeWorksheetText,
  spreadsheetText,
} from './outputEscape';
import { TableSheet } from '@/modules/FinancialStatements/common/TableSheet';

describe('outputEscape', () => {
  describe('escapeHtml', () => {
    it('renders markup as text', () => {
      expect(escapeHtml('<iframe src="x"></iframe>')).toBe(
        '&lt;iframe src=&quot;x&quot;&gt;&lt;/iframe&gt;',
      );
      expect(escapeHtml("Tom & Jerry's")).toBe('Tom &amp; Jerry&#39;s');
      expect(escapeHtml(null)).toBe('');
      expect(escapeHtml(12.5)).toBe('12.5');
    });
  });

  describe('spreadsheetText', () => {
    it.each([
      ['=1+1', "'=1+1"],
      ['=CONCAT("a","b")', '\'=CONCAT("a","b")'],
      ['+SUM(A1)', "'+SUM(A1)"],
      ['-2+3', "'-2+3"],
      ['@SUM(A1)', "'@SUM(A1)"],
      ['\tTab', "'\tTab"],
      ['\rCR', "'\rCR"],
      ['-x', "'-x"],
    ])(
      'escapes cell values that start with a formula character: %j',
      (input, out) => {
        expect(spreadsheetText(input)).toBe(out);
      },
    );

    it.each([
      '-1,200.00',
      '-5',
      '+3.5',
      '-$5.00',
      '- 1 200,00 €',
      '-(100.00)',
      '-12%',
    ])('leaves signed amounts unchanged: %j', (input) => {
      expect(spreadsheetText(input)).toBe(input);
    });

    it.each(['Acme', '', 'a=b', '100'])(
      'leaves ordinary text unchanged: %j',
      (input) => {
        expect(spreadsheetText(input)).toBe(input);
      },
    );
  });

  describe('escapeWorksheetText', () => {
    it('escapes string cells and keeps numbers', () => {
      const ws = xlsx.utils.aoa_to_sheet([
        ['Name', 'Amount'],
        ['=CONCAT("a","b")', -10],
      ]);
      escapeWorksheetText(ws);
      const csv = xlsx.utils.sheet_to_csv(ws);
      expect(csv).toBe('Name,Amount\n"\'=CONCAT(""a"",""b"")",-10');
    });
  });

  describe('TableSheet.convertToCSV', () => {
    it('escapes report cells and labels that start with =', () => {
      const sheet = new TableSheet({
        columns: [
          { key: 'name', label: '=Label' },
          { key: 'total', label: 'Total' },
        ],
        rows: [
          {
            cells: [
              { key: 'name', value: '=CONCAT("a","b")' },
              { key: 'total', value: '-1,200.00' },
            ],
          },
        ],
      } as any);
      const lines = sheet.convertToCSV().split('\n');
      expect(lines[0]).toBe("'=Label,Total");
      expect(lines[1]).toBe('"\'=CONCAT(""a"",""b"")","-1,200.00"');
    });
  });
});
