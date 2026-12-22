import * as moment from 'moment';
import { ARAgingSummarySheet } from '../ARAgingSummary/ARAgingSummarySheet';
import { APAgingSummarySheet } from '../APAgingSummary/APAgingSummarySheet';
import { ARAgingSummaryRepository } from '../ARAgingSummary/ARAgingSummaryRepository';
import { APAgingSummaryRepository } from '../APAgingSummary/APAgingSummaryRepository';
import { ARAgingSummaryQueryDto } from '../ARAgingSummary/ARAgingSummaryQuery.dto';
import { APAgingSummaryQueryDto } from '../APAgingSummary/APAgingSummaryQuery.dto';
import { SaleInvoice } from '@/modules/SaleInvoices/models/SaleInvoice';
import { Bill } from '@/modules/Bills/models/Bill';

const numberFormat = {
  precision: 2,
  divideOn1000: false,
  showZero: false,
  formatMoney: 'always',
  negativeFormat: 'mines',
};

const baseQuery = {
  asDate: '2026-01-01',
  agingDaysBefore: 30,
  agingPeriods: 3,
  numberFormat,
  branchesIds: [],
  noneZero: false,
};

const baseMeta = {
  baseCurrency: 'USD',
  dateFormat: 'YYYY MMM DD',
};

const saleInvoice = (data: Record<string, any>) =>
  SaleInvoice.fromJson({
    paymentAmount: 0,
    writtenoffAmount: 0,
    creditedAmount: 0,
    discount: 0,
    ...data,
  });

const bill = (data: Record<string, any>) =>
  Bill.fromJson({
    paymentAmount: 0,
    creditedAmount: 0,
    discount: 0,
    ...data,
  });

describe('AgingSummary', () => {
  describe('A/R aging summary', () => {
    const repository = {
      customers: [
        { id: 1, displayName: 'Customer A' },
        { id: 2, displayName: 'Customer B' },
      ],
      overdueInvoicesByContactId: {
        1: [
          saleInvoice({
            balance: 100,
            exchangeRate: 1.5,
            dueDate: moment(baseQuery.asDate).subtract(10, 'days').toDate(),
          }),
        ],
        2: [
          saleInvoice({
            balance: 70,
            exchangeRate: 1,
            dueDate: moment(baseQuery.asDate).subtract(5, 'days').toDate(),
          }),
        ],
      },
      currentInvoicesByContactId: {
        1: [
          saleInvoice({ balance: 40, exchangeRate: 1.5 }),
          saleInvoice({ balance: 25, exchangeRate: null }),
        ],
      },
    } as unknown as ARAgingSummaryRepository;

    const report = () =>
      new ARAgingSummarySheet(
        { ...baseQuery, customersIds: [] } as unknown as ARAgingSummaryQueryDto,
        repository,
        baseMeta,
      ).reportData();

    it('converts the foreign currency due amounts into the base currency', () => {
      const { customers } = report();
      const customerA = customers.find(
        (customer) => customer.customerName === 'Customer A',
      );

      expect(customerA.current.amount).toBe(85);
      expect(customerA.aging[0].total.amount).toBe(150);
      expect(customerA.total.amount).toBe(235);
      expect(customerA.current.currencyCode).toBe('USD');
    });

    it('keeps the base currency due amounts unchanged', () => {
      const { customers } = report();
      const customerB = customers.find(
        (customer) => customer.customerName === 'Customer B',
      );

      expect(customerB.aging[0].total.amount).toBe(70);
      expect(customerB.total.amount).toBe(70);
    });

    it('computes the report total in the base currency', () => {
      const { total } = report();

      expect(total.current.amount).toBe(85);
      expect(total.aging[0].total.amount).toBe(220);
      expect(total.total.amount).toBe(305);
      expect(total.total.currencyCode).toBe('USD');
    });
  });

  describe('aging period boundaries', () => {
    // Evenbooks: buckets follow the report date, whatever today is.
    const currentMoment = moment(baseQuery.asDate);

    const invoiceAt = (overdueDays: number, balance = 100) =>
      saleInvoice({
        balance,
        exchangeRate: 1,
        dueDate: currentMoment.clone().subtract(overdueDays, 'days').toDate(),
      });

    const buildRepository = (invoices: ReturnType<typeof saleInvoice>[]) =>
      ({
        customers: [{ id: 1, displayName: 'Customer A' }],
        overdueInvoicesByContactId: { 1: invoices },
        currentInvoicesByContactId: {},
      }) as unknown as ARAgingSummaryRepository;

    const reportFor = (invoices: ReturnType<typeof saleInvoice>[]) =>
      new ARAgingSummarySheet(
        { ...baseQuery, customersIds: [] } as unknown as ARAgingSummaryQueryDto,
        buildRepository(invoices),
        baseMeta,
      ).reportData();

    it('defines inclusive day buckets of 0-30, 31-60 and 61 and over', () => {
      const sheet = new ARAgingSummarySheet(
        { ...baseQuery, customersIds: [] } as unknown as ARAgingSummaryQueryDto,
        buildRepository([]),
        baseMeta,
      );
      expect(
        sheet.agingPeriods.map((period) => [period.beforeDays, period.toDays]),
      ).toEqual([
        [0, 30],
        [31, 60],
        [61, null],
      ]);
    });

    it('assigns an invoice exactly 30 days overdue to the first bucket', () => {
      const { customers, total } = reportFor([invoiceAt(30)]);

      expect(customers[0].aging[0].total.amount).toBe(100);
      expect(customers[0].aging[1].total.amount).toBe(0);
      expect(customers[0].aging[2].total.amount).toBe(0);
      expect(customers[0].total.amount).toBe(100);
      expect(total.total.amount).toBe(100);
    });

    it('assigns an invoice exactly 31 days overdue to the second bucket', () => {
      const { customers } = reportFor([invoiceAt(31)]);

      expect(customers[0].aging[0].total.amount).toBe(0);
      expect(customers[0].aging[1].total.amount).toBe(100);
    });

    it('assigns an invoice exactly 60 days overdue to the second bucket', () => {
      const { customers } = reportFor([invoiceAt(60)]);

      expect(customers[0].aging[1].total.amount).toBe(100);
      expect(customers[0].aging[2].total.amount).toBe(0);
    });

    it('assigns an invoice exactly 61 days overdue to the last bucket', () => {
      const { customers } = reportFor([invoiceAt(61)]);

      expect(customers[0].aging[2].total.amount).toBe(100);
    });

    it('assigns an invoice exactly 90 days overdue to the last bucket', () => {
      const { customers } = reportFor([invoiceAt(90)]);

      expect(customers[0].aging[2].total.amount).toBe(100);
    });

    it('keeps the customer and report totals equal to the sum of the buckets', () => {
      const { customers, total } = reportFor([
        invoiceAt(30),
        invoiceAt(60),
        invoiceAt(90),
      ]);
      const bucketsTotal = customers[0].aging.reduce(
        (acc, period) => acc + period.total.amount,
        0,
      );

      expect(bucketsTotal).toBe(300);
      expect(customers[0].total.amount).toBe(300);
      expect(total.aging.map((period) => period.total.amount)).toEqual([
        100, 100, 100,
      ]);
      expect(total.total.amount).toBe(300);
    });

    it('assigns A/P bills on the same inclusive boundaries', () => {
      const repository = {
        vendors: [{ id: 1, displayName: 'Vendor A' }],
        overdueBillsByVendorId: {
          1: [
            bill({
              amount: 100,
              exchangeRate: 1,
              dueDate: currentMoment.clone().subtract(60, 'days').toDate(),
            }),
          ],
        },
        dueBillsByVendorId: {},
      } as unknown as APAgingSummaryRepository;
      const { vendors, total } = new APAgingSummarySheet(
        { ...baseQuery, vendorsIds: [] } as unknown as APAgingSummaryQueryDto,
        repository,
        baseMeta,
      ).reportData();

      expect(vendors[0].aging[1].total.amount).toBe(100);
      expect(vendors[0].total.amount).toBe(100);
      expect(total.total.amount).toBe(100);
    });
  });

  describe('A/P aging summary', () => {
    const repository = {
      vendors: [{ id: 1, displayName: 'Vendor A' }],
      overdueBillsByVendorId: {
        1: [
          bill({
            amount: 200,
            exchangeRate: 0.8,
            dueDate: moment(baseQuery.asDate).subtract(45, 'days').toDate(),
          }),
        ],
      },
      dueBillsByVendorId: {
        1: [bill({ amount: 50, exchangeRate: 0.8 })],
      },
    } as unknown as APAgingSummaryRepository;

    const report = () =>
      new APAgingSummarySheet(
        { ...baseQuery, vendorsIds: [] } as unknown as APAgingSummaryQueryDto,
        repository,
        baseMeta,
      ).reportData();

    it('converts the foreign currency due amounts into the base currency', () => {
      const { vendors, total } = report();
      const vendorA = vendors.find(
        (vendor) => vendor.vendorName === 'Vendor A',
      );

      expect(vendorA.current.amount).toBe(40);
      expect(vendorA.aging[1].total.amount).toBe(160);
      expect(vendorA.total.amount).toBe(200);
      expect(total.total.amount).toBe(200);
      expect(total.total.currencyCode).toBe('USD');
    });
  });

  describe('credits and journal lines', () => {
    const item = (daysAgo: number, amount: number) => ({
      contactId: 1,
      date: moment(baseQuery.asDate)
        .subtract(daysAgo, 'days')
        .format('YYYY-MM-DD'),
      amount,
    });
    const report = (query: Record<string, any> = {}) =>
      new ARAgingSummarySheet(
        {
          ...baseQuery,
          customersIds: [],
          ...query,
        } as unknown as ARAgingSummaryQueryDto,
        {
          customers: [
            { id: 1, displayName: 'Customer A' },
            { id: 2, displayName: 'Customer B' },
            { id: 3, displayName: 'Customer C' },
          ],
          overdueInvoicesByContactId: {
            2: [
              saleInvoice({
                balance: 50,
                exchangeRate: 1,
                dueDate: moment(baseQuery.asDate).subtract(40, 'days').toDate(),
              }),
            ],
          },
          currentInvoicesByContactId: {},
          ledgerItemsByContactId: {
            1: [item(0, -10), item(1, -20.1), item(31, 5), item(90, -40.2)],
            2: [item(2, -50)],
          },
        } as unknown as ARAgingSummaryRepository,
        baseMeta,
      ).reportData();

    it('ages each amount by its own date', () => {
      const [customer] = report().customers;

      expect(customer.current.amount).toBe(-10);
      expect(customer.aging.map((p) => p.total.amount)).toEqual([
        -20.1, 5, -40.2,
      ]);
      expect(customer.total.amount).toBe(-65.3);
    });

    it('adds them to the report total', () => {
      const { total } = report();

      expect(total.aging.map((p) => p.total.amount)).toEqual([
        -70.1, 55, -40.2,
      ]);
      expect(total.total.amount).toBe(-65.3);
    });

    it('keeps a contact whose columns cancel out, and drops one with no amounts', () => {
      expect(
        report({ noneZero: true }).customers.map((c) => c.customerName),
      ).toEqual(['Customer A', 'Customer B']);
    });

    it('keeps the total equal to the ledger when hidden rows are under half a cent', () => {
      const items = { 1: [item(0, -0.004)], 2: [item(0, -0.004)] };
      const contacts = [
        { id: 1, displayName: 'Contact A' },
        { id: 2, displayName: 'Contact B' },
      ];
      const query = { ...baseQuery, noneZero: true };
      const ar = new ARAgingSummarySheet(
        { ...query, customersIds: [] } as unknown as ARAgingSummaryQueryDto,
        {
          customers: contacts,
          overdueInvoicesByContactId: {},
          currentInvoicesByContactId: {},
          ledgerItemsByContactId: items,
        } as unknown as ARAgingSummaryRepository,
        baseMeta,
      ).reportData();
      const ap = new APAgingSummarySheet(
        { ...query, vendorsIds: [] } as unknown as APAgingSummaryQueryDto,
        {
          vendors: contacts,
          overdueBillsByVendorId: {},
          dueBillsByVendorId: {},
          ledgerItemsByContactId: items,
        } as unknown as APAgingSummaryRepository,
        baseMeta,
      ).reportData();

      expect(ar.customers).toEqual([]);
      expect(ap.vendors).toEqual([]);
      expect(ar.total.total.amount).toBe(-0.008);
      expect(ap.total.total.amount).toBe(-0.008);
    });
  });
});
