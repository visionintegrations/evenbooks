import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Knex } from 'knex';
import * as moment from 'moment';
import { ServiceError } from '@/modules/Items/ServiceError';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { SaleInvoice } from '@/modules/SaleInvoices/models/SaleInvoice';
import { PaymentLink } from '@/modules/PaymentLinks/models/PaymentLink';
import { AuditLogService } from '@/modules/EE/AuditLogs/AuditLog.service';
import { generatePublicToken } from '../Portal/PublicToken';
import { VoidDocumentService } from '../Void/VoidDocument.service';
import { ObInvoicePaymentOptions } from './models/ObInvoicePaymentOptions.model';
import { ObPaymentIntent } from './models/ObPaymentIntent.model';
import { PaymentsSettingsService } from './PaymentsSettings.service';
import { PAYMENT_ERRORS } from './Payments.rules';
import { milliToNumber, toMilli } from './Payments.money';
import { refundState } from './Payments.refund';
import { PaymentProviderRegistry } from './providers/PaymentProviderRegistry';
import {
  CreateInvoiceShareLinkDto,
  InvoicePaymentOptionsDto,
} from './dtos/Payments.dto';

/** `payment_links.resource_type` of an Evenbooks invoice share link (never read by upstream routes). */
export const OB_INVOICE_LINK_TYPE = 'ObInvoice';

export interface EffectivePaymentOptions {
  card: boolean;
  bank: boolean;
  allowPartial: boolean;
  /** False when the defaults from settings are shown (no per-invoice row yet). */
  custom: boolean;
}

const bool = (v: unknown) => v === true || v === 1 || v === '1';
const nowSql = () => moment().format('YYYY-MM-DD HH:mm:ss');

/** Base URL of the web app that serves public pages (M7b) and the test checkout page. */
export const portalBaseUrl = (config: ConfigService) =>
  (
    process.env.OB_PORTAL_BASE_URL ||
    config.get<string>('app.baseUrl') ||
    ''
  ).replace(/\/+$/, '');

/** Evenbooks M7a: per-invoice payment options, invoice share links and the intents review queue. */
@Injectable()
export class InvoicePaymentsService {
  constructor(
    private readonly settings: PaymentsSettingsService,
    private readonly tenancyContext: TenancyContext,
    private readonly configService: ConfigService,
    private readonly auditLog: AuditLogService,

    @Inject(SaleInvoice.name)
    private readonly invoiceModel: TenantModelProxy<typeof SaleInvoice>,

    @Inject(ObInvoicePaymentOptions.name)
    private readonly optionsModel: TenantModelProxy<
      typeof ObInvoicePaymentOptions
    >,

    @Inject(ObPaymentIntent.name)
    private readonly intentModel: TenantModelProxy<typeof ObPaymentIntent>,

    @Inject(PaymentLink.name)
    private readonly paymentLinkModel: typeof PaymentLink,

    private readonly voids: VoidDocumentService,
    private readonly registry: PaymentProviderRegistry,
  ) {}

  async getInvoice(invoiceId: number, trx?: Knex.Transaction) {
    const invoice = await this.invoiceModel().query(trx).findById(invoiceId);
    if (!invoice) {
      throw new ServiceError(
        PAYMENT_ERRORS.INVOICE_NOT_FOUND,
        'Invoice not found.',
        null,
        HttpStatus.NOT_FOUND,
      );
    }
    return invoice;
  }

  async effectiveOptions(
    invoiceId: number,
    trx?: Knex.Transaction,
  ): Promise<EffectivePaymentOptions> {
    const row = await this.optionsModel().query(trx).findOne({ invoiceId });
    if (row) {
      return {
        card: bool(row.card),
        bank: bool(row.bank),
        allowPartial: bool(row.allowPartial),
        custom: true,
      };
    }
    const s = await this.settings.read(trx);
    return {
      card: s.defaultCard,
      bank: s.defaultBank,
      allowPartial: s.allowPartial,
      custom: false,
    };
  }

  async getPaymentOptions(invoiceId: number) {
    await this.getInvoice(invoiceId);
    const provider = await this.settings.activeProvider();
    return {
      invoiceId,
      providerEnabled: !!provider,
      ...(await this.effectiveOptions(invoiceId)),
    };
  }

  async updatePaymentOptions(invoiceId: number, dto: InvoicePaymentOptionsDto) {
    await this.getInvoice(invoiceId);
    const current = await this.effectiveOptions(invoiceId);
    const next = {
      card: dto.card ?? current.card,
      bank: dto.bank ?? current.bank,
      allowPartial: dto.allowPartial ?? current.allowPartial,
    };
    const existing = await this.optionsModel().query().findOne({ invoiceId });
    if (existing) {
      await this.optionsModel()
        .query()
        .findById(existing.id)
        .patch({ ...next, updatedAt: nowSql() } as any);
    } else {
      await this.optionsModel()
        .query()
        .insert({ invoiceId, ...next, createdAt: nowSql() } as any);
    }
    return this.getPaymentOptions(invoiceId);
  }

  /** Why the invoice cannot have a public link (draft or voided), or null when it can. */
  private async unshareableReason(invoice: SaleInvoice) {
    if (!invoice.isDelivered) return PAYMENT_ERRORS.INVOICE_NOT_SENT;
    if (await this.voids.isVoided({ type: 'SaleInvoice' } as any, invoice.id)) {
      return PAYMENT_ERRORS.INVOICE_VOIDED;
    }
    return null;
  }

  /**
   * Creates (and rotates) the public share link of an invoice; 256-bit token, as B2. Only a sent,
   * not-voided invoice can be shared (the public page would 404 anyway).
   */
  async createShareLink(invoiceId: number, dto: CreateInvoiceShareLinkDto) {
    const invoice = await this.getInvoice(invoiceId);
    const reason = await this.unshareableReason(invoice);
    if (reason) {
      throw new ServiceError(
        reason,
        reason === PAYMENT_ERRORS.INVOICE_VOIDED
          ? 'A voided invoice cannot be shared.'
          : 'Send the invoice before sharing it: a draft invoice cannot be shared.',
        null,
        HttpStatus.BAD_REQUEST,
      );
    }
    const tenant = await this.tenancyContext.getTenant();
    const { linkDays } = await this.settings.read();
    const expiryAt = dto.expiryDate
      ? moment(dto.expiryDate).endOf('day').toDate()
      : moment().add(linkDays, 'days').endOf('day').toDate();
    const token = generatePublicToken();
    // Rotate atomically: never zero links or two links for one invoice.
    await this.paymentLinkModel.transaction(async (trx) => {
      await this.revokeShareLink(invoiceId, trx);
      await this.paymentLinkModel.query(trx).insert({
        linkId: token,
        publicity: 'public',
        expiryAt,
        resourceId: invoiceId,
        resourceType: OB_INVOICE_LINK_TYPE,
        tenantId: tenant.id,
      });
    });
    return {
      token,
      url: `${portalBaseUrl(this.configService)}/invoice/${token}`,
      expiresAt: moment(expiryAt).toISOString(),
    };
  }

  /**
   * M7b: the public page link for the invoice email button. Reuses the invoice's share link while it
   * is valid for at least another day (so every send carries the same link), otherwise creates one.
   * `payable` says whether the invoice can be paid online now. `url` null for a draft or voided
   * invoice (no public link: the email goes out without the button), checked first so it holds even
   * without a base URL. Null (use the upstream link) only for a sent invoice without a public base URL.
   */
  async mailLink(
    invoiceId: number,
  ): Promise<{ url: string | null; payable: boolean } | null> {
    const invoice = await this.getInvoice(invoiceId);
    if (await this.unshareableReason(invoice)) {
      return { url: null, payable: false };
    }
    const base = portalBaseUrl(this.configService);
    if (!base) return null;
    const tenant = await this.tenancyContext.getTenant();
    const existing = await this.paymentLinkModel
      .query()
      .where({
        resourceType: OB_INVOICE_LINK_TYPE,
        resourceId: invoiceId,
        tenantId: tenant.id,
      })
      .where('expiryAt', '>', moment().add(1, 'day').toDate())
      .orderBy('id', 'desc')
      .first();
    const token =
      existing?.linkId ?? (await this.createShareLink(invoiceId, {})).token;
    return {
      url: `${base}/invoice/${token}`,
      payable: await this.onlinePayable(invoice),
    };
  }

  /** Whether an online payment could be offered for the invoice (provider, methods, currency). */
  private async onlinePayable(invoice: SaleInvoice) {
    const provider = await this.settings.activeProvider();
    if (!provider) return false;
    const options = await this.effectiveOptions(invoice.id);
    const methods = provider.methods();
    const offered =
      (options.card && methods.includes('card')) ||
      (options.bank && methods.includes('bank'));
    const meta = await this.tenancyContext.getTenantMetadata();
    return (
      offered &&
      !!meta?.baseCurrency &&
      invoice.currencyCode === meta.baseCurrency
    );
  }

  /**
   * DELETE /ob/invoices/:id/share-link: turns off the invoice's link, and answers 404 when this
   * company has no such invoice (the same answer as the other invoice routes).
   */
  async revokeInvoiceShareLink(invoiceId: number) {
    await this.getInvoice(invoiceId);
    return this.revokeShareLink(invoiceId);
  }

  async revokeShareLink(invoiceId: number, trx?: Knex.Transaction) {
    const tenant = await this.tenancyContext.getTenant();
    await this.paymentLinkModel
      .query(trx)
      // M7e (B1): also the upstream `SaleInvoice` links (classic UI "Share link").
      .whereIn('resourceType', [OB_INVOICE_LINK_TYPE, 'SaleInvoice'])
      .where({ resourceId: invoiceId, tenantId: tenant.id })
      .delete();
    return { invoiceId, revoked: true };
  }

  async listIntents(filter: {
    invoiceId?: number;
    needsReview?: boolean;
    paymentReceivedId?: number;
    refundable?: boolean;
  }) {
    const q = this.intentModel().query().orderBy('id', 'desc').limit(200);
    if (filter.invoiceId) q.where('invoiceId', filter.invoiceId);
    if (filter.paymentReceivedId) {
      q.where('paymentReceivedId', filter.paymentReceivedId);
    }
    if (filter.needsReview !== undefined) {
      q.where('needsReview', filter.needsReview);
    }
    if (filter.refundable) {
      // M7d: settled online payments with money left to refund (or a refund in flight).
      q.whereIn('status', ['succeeded', 'refunding'])
        .whereNotNull('paymentReceivedId')
        .whereRaw('received_amount > refunded_amount');
    }
    const rows = await q;
    const enabled = (provider: string) => !!this.registry.enabled(provider);
    return {
      data: rows.map((r) =>
        intentView(r, { providerEnabled: enabled(r.provider) }),
      ),
    };
  }

  async resolveIntent(intentId: number, note: string) {
    const intent = await this.intentModel().query().findById(intentId);
    if (!intent) {
      throw new ServiceError(
        PAYMENT_ERRORS.INTENT_NOT_FOUND,
        'Payment not found.',
        null,
        HttpStatus.NOT_FOUND,
      );
    }
    const user = await this.tenancyContext.getSystemUser().catch(() => null);
    await this.intentModel()
      .query()
      .findById(intentId)
      .patch({
        needsReview: false,
        reviewNote: note,
        reviewedBy: user?.id ?? null,
        reviewedAt: nowSql(),
      });
    await this.auditLog.record({
      action: 'online_payment_review_resolved',
      subject: 'PaymentReceive',
      subjectId: intent.paymentReceivedId ?? null,
      metadata: {
        intentId,
        reviewReason: intent.reviewReason ?? null,
        note,
      },
    });
    return {
      data: intentView(await this.intentModel().query().findById(intentId)),
    };
  }
}

export function intentView(
  i: ObPaymentIntent,
  opts: { providerEnabled?: boolean } = {},
) {
  const num = (v: unknown) =>
    v === null || v === undefined ? null : milliToNumber(toMilli(v as any));
  const milli = (v: unknown) =>
    v === null || v === undefined ? 0 : toMilli(v as any);
  const received = milli(i.receivedAmount);
  const refunded = milli(i.refundedAmount);
  const settled =
    !!i.paymentReceivedId &&
    ['succeeded', 'refunding', 'refunded'].includes(i.status);
  return {
    // M7d (D9): refunds and fees.
    refundedAmount: milliToNumber(refunded),
    refundableAmount: settled
      ? milliToNumber(Math.max(0, received - refunded))
      : 0,
    refundState: refundState(received, refunded),
    feeStatus: i.feeStatus ?? null,
    providerEnabled: opts.providerEnabled ?? null,
    id: i.id,
    publicRef: i.publicRef,
    invoiceId: i.invoiceId,
    customerId: i.customerId,
    provider: i.provider,
    providerRef: i.providerRef ?? null,
    method: i.method ?? null,
    amount: num(i.amount),
    currencyCode: i.currencyCode,
    status: i.status,
    receivedAmount: num(i.receivedAmount),
    appliedAmount: num(i.appliedAmount),
    feeAmount: num(i.feeAmount),
    paymentReceivedId: i.paymentReceivedId ?? null,
    providerRefundId: i.providerRefundId ?? null,
    refundRequestedAt: i.refundRequestedAt ?? null,
    refundedAt: i.refundedAt ?? null,
    needsReview: bool(i.needsReview) || i.needsReview === (true as any),
    reviewReason: i.reviewReason ?? null,
    reviewNote: i.reviewNote ?? null,
    payerName: i.payerName ?? null,
    payerEmail: i.payerEmail ?? null,
    createdAt: i.createdAt ?? null,
    completedAt: i.completedAt ?? null,
  };
}
