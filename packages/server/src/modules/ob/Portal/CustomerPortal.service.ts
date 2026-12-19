import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as moment from 'moment-timezone';
import { ServiceError } from '@/modules/Items/ServiceError';
import { PublicCompanyService } from '@/modules/ob/TenantSuspension/PublicCompany.service';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { TenantModel } from '@/modules/System/models/TenantModel';
import { SaleInvoice } from '@/modules/SaleInvoices/models/SaleInvoice';
import { SaleInvoicePdf } from '@/modules/SaleInvoices/queries/SaleInvoicePdf.service';
import { SaleEstimate } from '@/modules/SaleEstimates/models/SaleEstimate';
import { Customer } from '@/modules/Customers/models/Customer';
import { PaymentLink } from '@/modules/PaymentLinks/models/PaymentLink';
import { VoidDocumentService } from '../Void/VoidDocument.service';
import { EstimateStatusService } from '../Estimates/EstimateStatus.service';
import { StatementsService } from '../Statements/Statements.service';
import { StatementsPdfService } from '../Statements/StatementsPdf.service';
import { portalBaseUrl } from '../Payments/InvoicePayments.service';
import { milliToNumber, toMilli } from '../Payments/Payments.money';
import { PublicPayInvoiceDto } from '../Payments/dtos/Payments.dto';
import { PublicInvoicesService } from './PublicInvoices.service';
import { PublicLink, resolvePublicToken } from './PublicToken';
import {
  OB_CUSTOMER_PORTAL_LINK_TYPE,
  PortalRuleError,
  portalInvoiceSummary,
  resolveStatementRange,
} from './Portal.utils';
import { organizationAddressText } from '../common/pdfAddress';

const notFound = () =>
  new ServiceError(
    'PORTAL_LINK_NOT_FOUND',
    'Not found.',
    null,
    HttpStatus.NOT_FOUND,
  );

/**
 * Evenbooks M7b: the customer portal behind an `ObCustomerPortal` link. Every request resolves the
 * token, switches CLS to the link's tenant and filters every read by the link's customer. A document
 * of another customer, a draft or a voided invoice answers 404 (never 403: no existence oracle).
 * Responses are explicit whitelists.
 */
@Injectable()
export class CustomerPortalService {
  constructor(
    private readonly company: PublicCompanyService,
    private readonly tenancyContext: TenancyContext,
    private readonly configService: ConfigService,
    private readonly publicInvoices: PublicInvoicesService,
    private readonly estimates: EstimateStatusService,
    private readonly statements: StatementsService,
    private readonly statementsPdf: StatementsPdfService,
    private readonly pdf: SaleInvoicePdf,
    private readonly voids: VoidDocumentService,

    @Inject(SaleInvoice.name)
    private readonly invoiceModel: TenantModelProxy<typeof SaleInvoice>,

    @Inject(SaleEstimate.name)
    private readonly estimateModel: TenantModelProxy<typeof SaleEstimate>,

    @Inject(Customer.name)
    private readonly customerModel: TenantModelProxy<typeof Customer>,

    @Inject(PaymentLink.name)
    private readonly paymentLinkModel: typeof PaymentLink,

    @Inject(TenantModel.name)
    private readonly tenantModel: typeof TenantModel,
  ) {}

  /** Resolves the portal token; the customer must still exist and be active. */
  async resolve(
    token: string,
  ): Promise<{ link: PublicLink; customer: Customer }> {
    const link = await resolvePublicToken(
      token,
      [OB_CUSTOMER_PORTAL_LINK_TYPE],
      {
        findLink: (t, types) =>
          this.paymentLinkModel
            .query()
            .findOne('linkId', t)
            .whereIn('resourceType', types) as any,
        findTenant: (id) => this.tenantModel.query().findById(id) as any,
        company: this.company,
      },
    );
    const customer = await this.customerModel()
      .query()
      .findById(link.resourceId)
      .where('contactService', 'customer');
    if (!customer || !customer.active) throw notFound();
    return { link, customer };
  }

  /** The organization's today (YYYY-MM-DD) in its timezone. */
  private async today() {
    const meta = await this.tenancyContext.getTenantMetadata();
    const tz = meta?.timezone;
    return (tz && moment.tz.zone(tz) ? moment.tz(tz) : moment()).format(
      'YYYY-MM-DD',
    );
  }

  private async voidedInvoiceIds(ids: number[]) {
    if (!ids.length) return new Set<number>();
    const rows = await this.voids.listVoids('SaleInvoice', ids);
    return new Set(rows.map((r: any) => Number(r.documentId)));
  }

  async summary(token: string) {
    const { customer } = await this.resolve(token);
    const meta = await this.tenancyContext.getTenantMetadata();
    const today = await this.today();
    const invoices = await this.invoiceModel()
      .query()
      .where('customerId', customer.id)
      .whereNotNull('deliveredAt')
      .orderBy('invoiceDate', 'desc')
      .orderBy('id', 'desc')
      .limit(500);
    const voided = await this.voidedInvoiceIds(invoices.map((i) => i.id));
    const summary = portalInvoiceSummary(
      invoices.map((i) => ({
        id: i.id,
        invoiceNo: i.invoiceNo,
        invoiceDate: i.invoiceDate,
        dueDate: i.dueDate,
        total: i.total,
        dueAmount: i.dueAmount,
        delivered: !!i.deliveredAt,
        voided: voided.has(i.id),
      })),
      today,
    );
    const estimates = await this.estimateModel()
      .query()
      .where('customerId', customer.id)
      .whereNotNull('deliveredAt')
      .orderBy('estimateDate', 'desc')
      .orderBy('id', 'desc')
      .limit(100);
    const statuses = await this.estimates.getStatuses(
      estimates.map((e) => e.id),
    );
    const statusOf = new Map(
      statuses.data.map((s) => [s.estimateId, s.status] as const),
    );
    const day = (d: unknown) =>
      d ? moment(d as any).format('YYYY-MM-DD') : null;
    return {
      organization: {
        name: meta?.name ?? null,
        logoUri: meta?.logoUri ?? null,
        address: organizationAddressText(meta),
      },
      customer: { name: customer.displayName ?? null },
      currencyCode: customer.currencyCode ?? meta?.baseCurrency ?? null,
      openBalance: summary.openBalance,
      overdueBalance: summary.overdueBalance,
      openInvoices: summary.openInvoices,
      paidInvoices: summary.paidInvoices,
      estimates: estimates.map((e) => {
        const status = statusOf.get(e.id) ?? 'pending';
        return {
          id: e.id,
          estimateNumber: e.estimateNumber,
          estimateDate: day(e.estimateDate),
          expirationDate: day(e.expirationDate),
          total: milliToNumber(toMilli((e as any).total ?? e.amount ?? 0)),
          status,
          canRespond: status === 'pending',
        };
      }),
    };
  }

  /** An invoice of the link's customer that was sent and is not voided; 404 otherwise. */
  private async customerInvoice(link: PublicLink, invoiceId: number) {
    if (!Number.isInteger(invoiceId) || invoiceId <= 0) throw notFound();
    const invoice = await this.invoiceModel()
      .query()
      .findById(invoiceId)
      .where('customerId', link.resourceId)
      .whereNotNull('deliveredAt')
      .withGraphFetched('entries.item')
      .withGraphFetched('customer');
    if (!invoice) throw notFound();
    if (await this.voids.isVoided({ type: 'SaleInvoice' } as any, invoice.id)) {
      throw notFound();
    }
    return invoice;
  }

  private async customerEstimate(link: PublicLink, estimateId: number) {
    if (!Number.isInteger(estimateId) || estimateId <= 0) throw notFound();
    const estimate = await this.estimateModel()
      .query()
      .findById(estimateId)
      .where('customerId', link.resourceId)
      .whereNotNull('deliveredAt');
    if (!estimate) throw notFound();
    return estimate;
  }

  /** M7e: the tenant and invoice a portal "viewed" beacon is for (404 for another customer's). */
  async invoiceViewTarget(token: string, invoiceId: number) {
    const { link } = await this.resolve(token);
    const invoice = await this.customerInvoice(link, invoiceId);
    return { tenantId: link.tenantId, invoiceId: invoice.id };
  }

  async invoice(token: string, invoiceId: number) {
    const { link } = await this.resolve(token);
    return this.publicInvoices.invoiceView(
      await this.customerInvoice(link, invoiceId),
    );
  }

  async invoicePdf(token: string, invoiceId: number) {
    const { link } = await this.resolve(token);
    const invoice = await this.customerInvoice(link, invoiceId);
    return this.pdf.getSaleInvoicePdf(invoice.id);
  }

  async payInvoice(
    token: string,
    invoiceId: number,
    dto: PublicPayInvoiceDto,
    clientIp: string | null,
  ) {
    const { link } = await this.resolve(token);
    const invoice = await this.customerInvoice(link, invoiceId);
    const base = `${portalBaseUrl(this.configService)}/portal/${token}/invoices/${invoice.id}`;
    return this.publicInvoices.startPayment(link, invoice, dto, clientIp, {
      returnUrl: (ref) => `${base}?payment=${ref}`,
      cancelUrl: base,
    });
  }

  async estimate(token: string, estimateId: number) {
    const { link } = await this.resolve(token);
    const estimate = await this.customerEstimate(link, estimateId);
    return this.estimates.getPublicEstimateById(estimate.id);
  }

  async respondEstimate(
    token: string,
    estimateId: number,
    action: 'accept' | 'decline',
    name: string,
    ip: string | null,
    reason?: string,
  ) {
    const { link } = await this.resolve(token);
    const estimate = await this.customerEstimate(link, estimateId);
    return this.estimates.respondPublicById(
      estimate.id,
      action,
      name,
      ip,
      reason,
    );
  }

  /** B3 transaction statement for the link's customer, at most 24 months. */
  async statementPdf(
    token: string,
    q: { from?: string; to?: string },
  ): Promise<[Buffer, string]> {
    const { customer } = await this.resolve(token);
    let range: { from: string; to: string };
    try {
      range = resolveStatementRange(q, await this.today());
    } catch (e) {
      if (e instanceof PortalRuleError) {
        throw new ServiceError(e.code, e.message, null, HttpStatus.BAD_REQUEST);
      }
      throw e;
    }
    const statement = await this.statements.preview(customer.id, {
      statementType: 'transaction',
      startDate: range.from,
      endDate: range.to,
      statementDate: range.to,
    });
    const buffer = await this.statementsPdf.pdf(statement);
    return [buffer, `statement-${range.from}-${range.to}`];
  }
}
