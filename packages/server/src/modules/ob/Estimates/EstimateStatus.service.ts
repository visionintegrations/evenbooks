import * as moment from 'moment';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ClsService } from 'nestjs-cls';
import { Knex } from 'knex';
import { sumBy } from 'lodash';
import { UnitOfWork } from '@/modules/Tenancy/TenancyDB/UnitOfWork.service';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { TenantModel } from '@/modules/System/models/TenantModel';
import { SaleEstimate } from '@/modules/SaleEstimates/models/SaleEstimate';
import { SaleInvoice } from '@/modules/SaleInvoices/models/SaleInvoice';
import { Customer } from '@/modules/Customers/models/Customer';
import { PaymentLink } from '@/modules/PaymentLinks/models/PaymentLink';
import { ServiceError } from '@/modules/Items/ServiceError';
import { EstimateLinksService } from './EstimateLinks.service';
import {
  CreateAcceptanceLinkDto,
  UpdateEstimateStatusDto,
} from './dtos/Estimates.dto';
import {
  acceptanceLinkView,
  deriveEstimateStatus,
  ERRORS,
  fromMilli,
  generateAcceptanceToken,
  isFullyInvoiced,
  toMilli,
} from './Estimates.utils';

const RESOURCE_TYPE = 'SaleEstimate';
const DEFAULT_LINK_DAYS = 30;

/**
 * Evenbooks B2 (S2): QuickBooks-style estimate status, manual "Update status", and customer
 * e-acceptance through a tokenized public link.
 */
@Injectable()
export class EstimateStatusService {
  constructor(
    private readonly links: EstimateLinksService,
    private readonly uow: UnitOfWork,
    private readonly cls: ClsService,
    private readonly tenancyContext: TenancyContext,
    private readonly configService: ConfigService,

    @Inject(SaleEstimate.name)
    private readonly saleEstimateModel: TenantModelProxy<typeof SaleEstimate>,

    @Inject(SaleInvoice.name)
    private readonly saleInvoiceModel: TenantModelProxy<typeof SaleInvoice>,

    @Inject(Customer.name)
    private readonly customerModel: TenantModelProxy<typeof Customer>,

    @Inject(PaymentLink.name)
    private readonly paymentLinkModel: typeof PaymentLink,

    @Inject(TenantModel.name)
    private readonly systemTenantModel: typeof TenantModel,
  ) {}

  /** Status, response fields, totals, per-line invoiced-to-date and linked invoices. */
  async getSummary(estimateId: number, trx?: Knex.Transaction) {
    const estimate = await this.links.getEstimate(estimateId, trx);
    const response = await this.links.getResponse(estimateId, trx);
    const links = await this.links.getLinks(estimateId, trx);
    const progress = this.links.lineProgress(estimate, links);
    const invoices = links.length
      ? await this.saleInvoiceModel()
          .query(trx)
          .whereIn(
            'id',
            links.map((l) => l.invoiceId),
          )
      : [];
    const invoiceById = new Map(invoices.map((i) => [i.id, i]));
    const status = deriveEstimateStatus({
      approvedAt: estimate.approvedAt,
      rejectedAt: estimate.rejectedAt,
      convertedToInvoiceAt: estimate.convertedToInvoiceAt,
      closedAt: response?.closedAt,
    });
    const invoicedMilli = sumBy(progress, (p) => toMilli(p.invoiced));
    const baseMilli = sumBy(progress, (p) => toMilli(p.base));

    return {
      estimateId: estimate.id,
      estimateNumber: estimate.estimateNumber,
      customerId: estimate.customerId,
      status,
      isClosed: status === 'converted' || status === 'closed',
      isPartiallyInvoiced:
        invoicedMilli > 0 &&
        !isFullyInvoiced(progress) &&
        status !== 'converted',
      acceptedBy: response?.acceptedBy ?? null,
      acceptedAt: response?.acceptedAt ?? estimate.approvedAt ?? null,
      declinedBy: response?.declinedBy ?? null,
      declinedAt: response?.declinedAt ?? estimate.rejectedAt ?? null,
      declineReason: response?.declineReason ?? null,
      respondedVia: response?.respondedVia ?? null,
      closedAt: response?.closedAt ?? null,
      convertedToInvoiceId: estimate.convertedToInvoiceId ?? null,
      currencyCode: estimate.currencyCode,
      subtotal: fromMilli(baseMilli),
      total: estimate.total,
      invoicedAmount: fromMilli(invoicedMilli),
      remainingAmount: fromMilli(baseMilli - invoicedMilli),
      lines: progress.map((p) => {
        const entry = estimate.entries.find((e) => e.index === p.index);
        return {
          index: p.index,
          itemId: entry?.itemId ?? null,
          description: entry?.description ?? null,
          quantity: entry?.quantity,
          rate: entry?.rate,
          amount: p.base,
          invoicedToDate: p.invoiced,
          remaining: p.remaining,
        };
      }),
      invoices: links.map((l) => {
        const invoice = invoiceById.get(l.invoiceId);
        return {
          invoiceId: l.invoiceId,
          invoiceNo: invoice?.invoiceNo ?? null,
          invoiceDate: invoice?.invoiceDate ?? null,
          total: invoice?.total ?? null,
          kind: l.kind,
          percentage: l.percentage === null ? null : Number(l.percentage),
          amount: fromMilli(sumBy(l.lines || [], (x) => toMilli(x.amount))),
        };
      }),
    };
  }

  /** QuickBooks "Update status" (Pending / Accepted / Rejected / Closed). */
  async updateStatus(estimateId: number, dto: UpdateEstimateStatusDto) {
    if (dto.status === 'converted') {
      throw new ServiceError(ERRORS.ESTIMATE_STATUS_CONVERTED_IS_AUTOMATIC);
    }
    // @IsDateString accepts impossible dates such as 2026-02-30; reject them here.
    if (
      dto.acceptedDate &&
      !moment(dto.acceptedDate, moment.ISO_8601, true).isValid()
    ) {
      throw new ServiceError(
        ERRORS.ESTIMATE_INVALID_ACCEPTED_DATE,
        'Accepted date is not a valid date.',
      );
    }
    const userId = this.cls.get('userId') ?? null;
    await this.uow.withTransaction(async (trx) => {
      const estimate = await this.links.getEstimate(estimateId, trx, true);
      if (estimate.isConvertedToInvoice) {
        throw new ServiceError(ERRORS.ESTIMATE_CONVERTED);
      }
      const now = moment().toMySqlDateTime();
      const clearResponse = {
        acceptedBy: null,
        acceptedAt: null,
        declinedBy: null,
        declinedAt: null,
        declineReason: null,
        respondedVia: null,
        respondedIp: null,
        closedAt: null,
        closedBy: null,
      };
      const patchEstimate = (patch: Partial<SaleEstimate>) =>
        this.saleEstimateModel().query(trx).findById(estimateId).patch(patch);

      if (dto.status === 'pending') {
        await patchEstimate({ approvedAt: null, rejectedAt: null });
        await this.links.upsertResponse(estimateId, clearResponse, trx);
      } else if (dto.status === 'accepted') {
        const acceptedAt = dto.acceptedDate
          ? moment(dto.acceptedDate, moment.ISO_8601, true).format(
              'YYYY-MM-DD HH:mm:ss',
            )
          : now;
        await patchEstimate({
          approvedAt: acceptedAt,
          rejectedAt: null,
          ...(!estimate.deliveredAt && { deliveredAt: now }),
        });
        await this.links.upsertResponse(
          estimateId,
          {
            ...clearResponse,
            acceptedBy: dto.acceptedBy ?? null,
            acceptedAt,
            respondedVia: 'manual',
          },
          trx,
        );
      } else if (dto.status === 'rejected') {
        await patchEstimate({ rejectedAt: now, approvedAt: null });
        await this.links.upsertResponse(
          estimateId,
          { ...clearResponse, declinedAt: now, respondedVia: 'manual' },
          trx,
        );
      } else if (dto.status === 'closed') {
        await this.links.upsertResponse(
          estimateId,
          { closedAt: now, closedBy: userId },
          trx,
        );
      }
    });
    return this.getSummary(estimateId);
  }

  /** Creates (and rotates) the public acceptance link of an estimate. */
  async createAcceptanceLink(estimateId: number, dto: CreateAcceptanceLinkDto) {
    const estimate = await this.links.getEstimate(estimateId);
    const response = await this.links.getResponse(estimateId);
    // A converted or closed estimate can no longer be accepted, so it gets no link.
    if (estimate.isConvertedToInvoice || response?.closedAt) {
      throw new ServiceError(
        ERRORS.ESTIMATE_CLOSED,
        'This estimate is closed or converted.',
      );
    }
    const tenant = await this.tenancyContext.getTenant();
    const token = generateAcceptanceToken();
    const expiryAt = dto.expiryDate
      ? moment(dto.expiryDate).endOf('day').toDate()
      : moment().add(DEFAULT_LINK_DAYS, 'days').endOf('day').toDate();

    await this.revokeAcceptanceLink(estimateId);
    await this.paymentLinkModel.query().insert({
      linkId: token,
      publicity: 'public',
      expiryAt,
      resourceId: estimateId,
      resourceType: RESOURCE_TYPE,
      tenantId: tenant.id,
    });
    const baseUrl = this.configService.get('app.baseUrl') || '';
    return {
      token,
      url: `${baseUrl}/estimate/${token}`,
      expiresAt: moment(expiryAt).toISOString(),
    };
  }

  /** Status of each estimate in `ids` (the web estimates list). Unknown ids are left out. */
  async getStatuses(ids: number[]) {
    return { data: await this.links.statusRows(ids) };
  }

  /** The current, unexpired acceptance link, so the web can show or copy it without rotating it. */
  async getAcceptanceLink(estimateId: number) {
    const estimate = await this.saleEstimateModel()
      .query()
      .findById(estimateId);
    if (!estimate) throw this.links.notFound();
    const tenant = await this.tenancyContext.getTenant();
    const link = await this.paymentLinkModel
      .query()
      .where({
        resourceType: RESOURCE_TYPE,
        resourceId: estimateId,
        tenantId: tenant.id,
      })
      .orderBy('id', 'desc')
      .first();
    const baseUrl = this.configService.get('app.baseUrl') || '';
    return { data: acceptanceLinkView(link, baseUrl) };
  }

  async revokeAcceptanceLink(estimateId: number) {
    const tenant = await this.tenancyContext.getTenant();
    await this.paymentLinkModel
      .query()
      .where({
        resourceType: RESOURCE_TYPE,
        resourceId: estimateId,
        tenantId: tenant.id,
      })
      .delete();
    return { estimateId, revoked: true };
  }

  /** Resolves a public token to its estimate id and switches the request to its tenant. */
  private async resolveToken(token: string): Promise<number> {
    const link =
      typeof token === 'string' && token.length >= 32 && token.length <= 64
        ? await this.paymentLinkModel
            .query()
            .findOne('linkId', token)
            .where('resourceType', RESOURCE_TYPE)
        : null;
    if (!link) {
      throw new ServiceError(
        ERRORS.ESTIMATE_LINK_NOT_FOUND,
        'Link not found.',
        null,
        HttpStatus.NOT_FOUND,
      );
    }
    if (link.expiryAt && moment(link.expiryAt).isBefore(moment())) {
      throw new ServiceError(
        ERRORS.ESTIMATE_LINK_EXPIRED,
        'This link has expired.',
        null,
        HttpStatus.GONE,
      );
    }
    const tenant = await this.systemTenantModel.query().findById(link.tenantId);
    if (!tenant) {
      throw new ServiceError(
        ERRORS.ESTIMATE_LINK_NOT_FOUND,
        'Link not found.',
        null,
        HttpStatus.NOT_FOUND,
      );
    }
    this.cls.set('organizationId', tenant.organizationId);
    return link.resourceId;
  }

  private async publicEstimateId(token: string) {
    const estimateId = await this.resolveToken(token);
    const exists = await this.saleEstimateModel().query().findById(estimateId);
    if (!exists) {
      throw new ServiceError(
        ERRORS.ESTIMATE_LINK_NOT_FOUND,
        'Link not found.',
        null,
        HttpStatus.NOT_FOUND,
      );
    }
    return estimateId;
  }

  /** Read-only customer view of the estimate behind a public token. */
  async getPublicEstimate(token: string) {
    const estimateId = await this.publicEstimateId(token);
    const summary = await this.getSummary(estimateId);
    const estimate = await this.links.getEstimate(estimateId);
    const customer = await this.customerModel()
      .query()
      .findById(estimate.customerId);
    const metadata = await this.tenancyContext.getTenantMetadata();

    return {
      companyName: metadata?.name ?? null,
      customerName: customer?.displayName ?? null,
      estimateNumber: estimate.estimateNumber,
      estimateDate: estimate.estimateDate,
      expirationDate: estimate.expirationDate,
      reference: estimate.reference,
      message: estimate.note,
      termsConditions: estimate.termsConditions,
      currencyCode: estimate.currencyCode,
      subtotal: estimate.subtotal,
      discountAmount: estimate.discountAmount,
      adjustment: estimate.adjustment,
      total: estimate.total,
      status: summary.status,
      acceptedBy: summary.acceptedBy,
      acceptedAt: summary.status === 'accepted' ? summary.acceptedAt : null,
      declinedAt: summary.status === 'rejected' ? summary.declinedAt : null,
      canRespond: summary.status === 'pending',
      lines: estimate.entries.map((e) => ({
        index: e.index,
        itemName: e.item?.name ?? null,
        description: e.description,
        quantity: e.quantity,
        rate: e.rate,
        amount: summary.lines.find((l) => l.index === e.index)?.amount,
      })),
    };
  }

  /** Customer accepts (`accept`) or declines through the public link: one response only. */
  async respondPublic(
    token: string,
    action: 'accept' | 'decline',
    name: string,
    ip: string | null,
    reason?: string,
  ) {
    const estimateId = await this.publicEstimateId(token);
    await this.uow.withTransaction(async (trx) => {
      const estimate = await this.links.getEstimate(estimateId, trx, true);
      const response = await this.links.getResponse(estimateId, trx);
      const status = deriveEstimateStatus({
        approvedAt: estimate.approvedAt,
        rejectedAt: estimate.rejectedAt,
        convertedToInvoiceAt: estimate.convertedToInvoiceAt,
        closedAt: response?.closedAt,
      });
      if (status === 'converted' || status === 'closed') {
        throw new ServiceError(ERRORS.ESTIMATE_CLOSED);
      }
      if (status !== 'pending') {
        throw new ServiceError(
          ERRORS.ESTIMATE_ALREADY_RESPONDED,
          'This estimate already has a response.',
          { status },
          HttpStatus.CONFLICT,
        );
      }
      const now = moment().toMySqlDateTime();
      const cleanName = String(name).trim().slice(0, 100);
      if (action === 'accept') {
        await this.saleEstimateModel()
          .query(trx)
          .findById(estimateId)
          .patch({
            approvedAt: now,
            rejectedAt: null,
            ...(!estimate.deliveredAt && { deliveredAt: now }),
          });
        await this.links.upsertResponse(
          estimateId,
          {
            acceptedBy: cleanName,
            acceptedAt: now,
            respondedVia: 'link',
            respondedIp: ip ? ip.slice(0, 64) : null,
          },
          trx,
        );
      } else {
        await this.saleEstimateModel()
          .query(trx)
          .findById(estimateId)
          .patch({ rejectedAt: now, approvedAt: null });
        await this.links.upsertResponse(
          estimateId,
          {
            declinedBy: cleanName,
            declinedAt: now,
            declineReason: reason ? String(reason).slice(0, 500) : null,
            respondedVia: 'link',
            respondedIp: ip ? ip.slice(0, 64) : null,
          },
          trx,
        );
      }
    });
    return this.getPublicEstimate(token);
  }

  /** The estimate an invoice was created from (null if none). */
  async getSourceEstimate(invoiceId: number) {
    await this.saleInvoiceModel().query().findById(invoiceId).throwIfNotFound();
    if (!(await this.links.tablesReady())) return { data: null };
    const link = await this.links.getInvoiceLink(invoiceId);
    if (!link) return { data: null };
    const estimate = await this.saleEstimateModel()
      .query()
      .findById(link.estimateId);
    return {
      data: {
        estimateId: link.estimateId,
        estimateNumber: estimate?.estimateNumber ?? null,
        kind: link.kind,
        percentage: link.percentage === null ? null : Number(link.percentage),
        lines: (link.lines || []).map((l) => ({
          estimateEntryIndex: l.estimateEntryIndex,
          invoiceEntryIndex: l.invoiceEntryIndex,
          amount: Number(l.amount),
        })),
      },
    };
  }
}
