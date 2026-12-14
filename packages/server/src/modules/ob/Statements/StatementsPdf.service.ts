import { HttpStatus, Injectable } from '@nestjs/common';
import { ServiceError } from '@/modules/Items/ServiceError';
import { renderFinancialSheetTemplateHtml } from '@bigcapital/pdf-templates';
import { ChromiumlyTenancy } from '@/modules/ChromiumlyTenancy/ChromiumlyTenancy.service';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { StatementsService } from './Statements.service';

type Statement = Awaited<ReturnType<StatementsService['compute']>>;

const TITLES: Record<string, string> = {
  balance_forward: 'Statement (balance forward)',
  open_item: 'Statement (open item)',
  transaction: 'Statement (transactions)',
};

const money = (n: number | null | undefined) =>
  n === null || n === undefined
    ? ''
    : n.toLocaleString('en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      });

const esc = (s: unknown) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

/**
 * Evenbooks B3: statement PDF through the financial-sheet template and Gotenberg
 * (the same pipeline as the report PDFs).
 */
@Injectable()
export class StatementsPdfService {
  constructor(
    private readonly chromiumly: ChromiumlyTenancy,
    private readonly tenancyContext: TenancyContext,
  ) {}

  /** Table rows/columns for a statement (exported for tests). */
  public static table(st: Statement) {
    const total = 'row-type--total';
    if (st.statementType === 'open_item') {
      const columns = [
        { key: 'date', label: 'Date' },
        { key: 'description', label: 'Activity' },
        { key: 'due_date', label: 'Due date' },
        { key: 'original', label: 'Amount' },
        { key: 'open', label: 'Open amount' },
      ];
      const rows = st.openItems.map((l) => ({
        cells: [
          { key: 'date', value: l.date },
          {
            key: 'description',
            value: esc(`${l.type}${l.number ? ` #${l.number}` : ''}`),
          },
          { key: 'due_date', value: l.dueDate || '' },
          { key: 'original', value: money(l.originalAmount) },
          { key: 'open', value: money(l.openBalance) },
        ],
      }));
      rows.push({
        cells: [
          { key: 'date', value: '' },
          { key: 'description', value: 'Amount due' },
          { key: 'due_date', value: '' },
          { key: 'original', value: '' },
          { key: 'open', value: money(st.endingBalance) },
        ],
        classNames: total,
      } as any);
      return {
        columns,
        rows: [...rows, ...StatementsPdfService.agingRows(st, 5)],
      };
    }
    const columns = [
      { key: 'date', label: 'Date' },
      { key: 'description', label: 'Activity' },
      { key: 'charge', label: 'Amount' },
      { key: 'credit', label: 'Received' },
      { key: 'balance', label: 'Balance' },
    ];
    const rows: any[] = [];
    if (st.statementType === 'balance_forward') {
      rows.push({
        cells: [
          { key: 'date', value: st.startDate || '' },
          { key: 'description', value: 'Balance forward' },
          { key: 'charge', value: '' },
          { key: 'credit', value: '' },
          { key: 'balance', value: money(st.openingBalance) },
        ],
      });
    }
    for (const l of st.lines) {
      rows.push({
        cells: [
          { key: 'date', value: l.date },
          {
            key: 'description',
            value: esc(`${l.type}${l.number ? ` #${l.number}` : ''}`),
          },
          { key: 'charge', value: l.charge ? money(l.charge) : '' },
          { key: 'credit', value: l.credit ? money(l.credit) : '' },
          { key: 'balance', value: money(l.balance) },
        ],
      });
    }
    rows.push({
      cells: [
        { key: 'date', value: '' },
        { key: 'description', value: 'Amount due' },
        { key: 'charge', value: money(st.totalCharges) },
        { key: 'credit', value: money(st.totalCredits) },
        { key: 'balance', value: money(st.endingBalance) },
      ],
      classNames: total,
    });
    return {
      columns,
      rows: [...rows, ...StatementsPdfService.agingRows(st, 5)],
    };
  }

  private static agingRows(st: Statement, width: number) {
    const a = st.aging;
    const buckets: Array<[string, number]> = [
      ['Current', a.current],
      ['1-30 days past due', a.days1To30],
      ['31-60 days past due', a.days31To60],
      ['61-90 days past due', a.days61To90],
      ['90+ days past due', a.days91Plus],
      ['Unapplied credits', a.unappliedCredits],
    ];
    const keys = ['date', 'description', 'c3', 'c4', 'c5'].slice(0, width);
    return [
      {
        cells: keys.map((k, i) => ({
          key: k,
          value: i === 1 ? 'Aging' : '',
        })),
        classNames: 'row-type--total',
      },
      ...buckets.map(([label, value]) => ({
        cells: keys.map((k, i) => ({
          key: k,
          value: i === 1 ? label : i === width - 1 ? money(value) : '',
        })),
      })),
    ];
  }

  public async pdf(st: Statement): Promise<Buffer> {
    const meta = await this.tenancyContext.getTenantMetadata();
    const range =
      st.statementType === 'open_item'
        ? `As of ${st.statementDate}`
        : `${st.startDate} to ${st.endDate}`;
    const html = renderFinancialSheetTemplateHtml({
      organizationName: meta.name,
      sheetName: `${TITLES[st.statementType]}: ${esc(st.customer.displayName)}`,
      sheetDate: `${range} (${st.currencyCode})`,
      table: StatementsPdfService.table(st),
    });
    let buffer: Buffer | undefined;
    try {
      buffer = await this.chromiumly.convertHtmlContent(html, {
        margins: { top: 0, bottom: 0, left: 0, right: 0 },
      });
    } catch {
      buffer = undefined;
    }
    // The converter resolves to nothing when Gotenberg is unreachable.
    if (!buffer || !buffer.length) {
      throw new ServiceError(
        'PDF_RENDER_FAILED',
        'The PDF service is unavailable. Try again later.',
        undefined,
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    return buffer;
  }
}
