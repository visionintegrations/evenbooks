import { randomBytes } from 'crypto';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ClsService } from 'nestjs-cls';
import * as moment from 'moment';
import { ServiceError } from '@/modules/Items/ServiceError';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { TenantModel } from '@/modules/System/models/TenantModel';
import { SaleInvoice } from '@/modules/SaleInvoices/models/SaleInvoice';
import { SaleInvoicePdf } from '@/modules/SaleInvoices/queries/SaleInvoicePdf.service';
import { PaymentLink } from '@/modules/PaymentLinks/models/PaymentLink';
import { VoidDocumentService } from '../Void/VoidDocument.service';
import { ObPaymentIntent } from '../Payments/models/ObPaymentIntent.model';
import { ObPaymentRoute } from '../Payments/models/ObPaymentRoute.model';
import {
  InvoicePaymentsService,
  OB_INVOICE_LINK_TYPE,
  portalBaseUrl,
} from '../Payments/InvoicePayments.service';
import { PaymentsSettingsService } from '../Payments/PaymentsSettings.service';
import { PaymentMethod } from '../Payments/providers/PaymentProvider';
import {
  milliToMinor,
  milliToNumber,
  toMilli,
} from '../Payments/Payments.money';
import {
  PAYMENT_ERRORS,
  PaymentRuleError,
  validateIntentAmount,
} from '../Payments/Payments.rules';
import { PublicPayInvoiceDto } from '../Payments/dtos/Payments.dto';
import { PublicLink, resolvePublicToken } from './PublicToken';
import { organizationAddressText } from '../common/pdfAddress';

/** Per-link limit on new checkouts (design security checklist). */
export const PAY_INTENTS_PER_HOUR = 10;

const nowSql = () => moment().format('YYYY-MM-DD HH:mm:ss');

const ruleError = (code: string, message: string) =>
  new ServiceError(code, message, null, HttpStatus.BAD_REQUEST);

/**
 * Evenbooks M7a: the public invoice API behind an `ObInvoice` share token. Every request resolves the
 * token, switches CLS to the link's tenant and reads only the link's invoice. Responses are
 * whitelisted (no account ids, costs, internal notes or user names).
 */
@Injectable()
export class PublicInvoicesService {
  private readonly logger = new Logger(PublicInvoicesService.name);

  constructor(
    private readonly cls: ClsService,
    private readonly tenancyContext: TenancyContext,
    private readonly configService: ConfigService,
    private readonly settings: PaymentsSettingsService,
    private readonly invoicePayments: InvoicePaymentsService,
    private readonly pdf: SaleInvoicePdf,
    private readonly voids: VoidDocumentService,

    @Inject(SaleInvoice.name)
    private readonly invoiceModel: TenantModelProxy<typeof SaleInvoice>,

    @Inject(ObPaymentIntent.name)
    private readonly intentModel: TenantModelProxy<typeof ObPaymentIntent>,

    @Inject(PaymentLink.name)
    private readonly paymentLinkModel: typeof PaymentLink,

    @Inject(ObPaymentRoute.name)
    private readonly routeModel: typeof ObPaymentRoute,

    @Inject(TenantModel.name)
    private readonly tenantModel: typeof TenantModel,
  ) {}

  private resolve(token: string): Promise<PublicLink> {
    return resolvePublicToken(token, [OB_INVOICE_LINK_TYPE], {
      findLink: (t, types) =>
        this.paymentLinkModel
          .query()
          .findOne('linkId', t)
          .whereIn('resourceType', types) as any,
      findTenant: (id) => this.tenantModel.query().findById(id) as any,
      setOrganization: (orgId) => this.cls.set('organizationId', orgId),
    });
  }

  private async linkedInvoice(token: string) {
    const link = await this.resolve(token);
    const invoice = await this.invoiceModel()
      .query()
      .findById(link.resourceId)
      .withGraphFetched('entries.item')
      .withGraphFetched('customer');
    // Only a sent, not-voided invoice is public (as the customer portal), whatever the link says.
    if (
      !invoice ||
      !invoice.deliveredAt ||
      (await this.voids.isVoided({ type: 'SaleInvoice' } as any, invoice.id))
    ) {
      throw new ServiceError(
        'PORTAL_LINK_NOT_FOUND',
        'Link not found.',
        null,
        HttpStatus.NOT_FOUND,
      );
    }
    return { link, invoice };
  }

  /** Why the invoice cannot be paid online now, or null when it can. */
  private async payability(invoice: SaleInvoice) {
    const meta = await this.tenancyContext.getTenantMetadata();
    const options = await this.invoicePayments.effectiveOptions(invoice.id);
    const provider = await this.settings.activeProvider();
    const methods: PaymentMethod[] = [];
    if (provider) {
      if (options.card && provider.methods().includes('card')) {
        methods.push('card');
      }
      if (options.bank && provider.methods().includes('bank')) {
        methods.push('bank');
      }
    }
    const voided = await this.voids.isVoided(
      { type: 'SaleInvoice' } as any,
      invoice.id,
    );
    const balanceMilli = toMilli(invoice.dueAmount);
    let reason: string | null = null;
    if (!provider || methods.length === 0) {
      reason = PAYMENT_ERRORS.PAYMENTS_NOT_ENABLED;
    } else if (!invoice.isDelivered || voided || balanceMilli <= 0) {
      reason = PAYMENT_ERRORS.INVOICE_NOT_PAYABLE;
    } else if (
      // The posting uses exchange rate 1, so an unknown base currency cannot be paid online.
      !meta?.baseCurrency ||
      invoice.currencyCode !== meta.baseCurrency
    ) {
      reason = PAYMENT_ERRORS.CURRENCY_UNSUPPORTED;
    }
    return {
      provider,
      methods,
      allowPartial: options.allowPartial,
      balanceMilli,
      reason,
      voided,
    };
  }

  /** M7e: the tenant and invoice a share-link "viewed" beacon is for (404/410 as the GET). */
  async viewTarget(token: string) {
    const { link, invoice } = await this.linkedInvoice(token);
    return { tenantId: link.tenantId, invoiceId: invoice.id };
  }

  async view(token: string) {
    const { invoice } = await this.linkedInvoice(token);
    return this.invoiceView(invoice);
  }

  /** Whitelisted customer view of an invoice (also used by the customer portal). */
  async invoiceView(invoice: SaleInvoice) {
    const meta = await this.tenancyContext.getTenantMetadata();
    const pay = await this.payability(invoice);
    const n = (v: unknown) => milliToNumber(toMilli((v as any) ?? 0));
    return {
      organization: {
        name: meta?.name ?? null,
        logoUri: meta?.logoUri ?? null,
        address: organizationAddressText(meta),
      },
      invoice: {
        invoiceNo: invoice.invoiceNo,
        invoiceDate: moment(invoice.invoiceDate).format('YYYY-MM-DD'),
        dueDate: invoice.dueDate
          ? moment(invoice.dueDate).format('YYYY-MM-DD')
          : null,
        customerName: (invoice as any).customer?.displayName ?? null,
        currencyCode: invoice.currencyCode,
        lines: (invoice.entries || []).map((e: any) => ({
          description: e.description ?? null,
          itemName: e.item?.name ?? null,
          quantity: e.quantity,
          rate: n(e.rate),
          amount: n(e.total ?? e.amount),
        })),
        subtotal: n(invoice.subtotal),
        discount: n(invoice.discountAmount),
        tax: n(invoice.taxAmountWithheld),
        total: n(invoice.total),
        amountPaid: n(invoice.paymentAmount),
        balanceDue: milliToNumber(pay.balanceMilli),
        status: pay.voided
          ? 'voided'
          : pay.balanceMilli <= 0
            ? 'paid'
            : invoice.isOverdue
              ? 'overdue'
              : 'open',
        customerMessage: (invoice as any).invoiceMessage ?? null,
      },
      payment: {
        payable: pay.reason === null,
        reason: pay.reason,
        methods: pay.methods,
        allowPartial: pay.allowPartial,
        provider: pay.provider
          ? { id: pay.provider.id, label: pay.provider.label }
          : null,
      },
    };
  }

  async pdfFile(token: string): Promise<[Buffer, string]> {
    const { invoice } = await this.linkedInvoice(token);
    return this.pdf.getSaleInvoicePdf(invoice.id);
  }

  async pay(token: string, dto: PublicPayInvoiceDto, clientIp: string | null) {
    const { link, invoice } = await this.linkedInvoice(token);
    const base = portalBaseUrl(this.configService);
    return this.startPayment(link, invoice, dto, clientIp, {
      returnUrl: (ref) => `${base}/invoice/${token}?payment=${ref}`,
      cancelUrl: `${base}/invoice/${token}`,
    });
  }

  /**
   * Opens a provider checkout for `invoice` under `link` (an invoice share link or a customer portal
   * link; the per-link rate limit and "new checkout cancels the old one" apply per link).
   */
  async startPayment(
    link: PublicLink,
    invoice: SaleInvoice,
    dto: PublicPayInvoiceDto,
    clientIp: string | null,
    urls: { returnUrl: (publicRef: string) => string; cancelUrl: string },
  ) {
    const pay = await this.payability(invoice);
    if (pay.reason) {
      throw ruleError(pay.reason, 'This invoice cannot be paid online.');
    }
    if (!pay.methods.includes(dto.method)) {
      throw ruleError(
        PAYMENT_ERRORS.METHOD_NOT_OFFERED,
        'This payment method is not offered for this invoice.',
      );
    }
    let amountMilli: number;
    try {
      amountMilli = toMilli(dto.amount);
      validateIntentAmount({
        amountMilli,
        balanceMilli: pay.balanceMilli,
        allowPartial: pay.allowPartial,
      });
    } catch (e) {
      const code =
        e instanceof PaymentRuleError ? e.code : PAYMENT_ERRORS.AMOUNT_INVALID;
      throw ruleError(code, 'The amount is not valid for this invoice.');
    }
    let amountMinor: number;
    try {
      amountMinor = milliToMinor(amountMilli, invoice.currencyCode);
    } catch {
      throw ruleError(
        PAYMENT_ERRORS.AMOUNT_INVALID,
        'The amount has too many decimals.',
      );
    }
    const recent = await this.intentModel()
      .query()
      .where({ linkId: link.id })
      .where(
        'createdAt',
        '>=',
        moment().subtract(1, 'hour').format('YYYY-MM-DD HH:mm:ss'),
      )
      .resultSize();
    if (recent >= PAY_INTENTS_PER_HOUR) {
      throw new ServiceError(
        PAYMENT_ERRORS.PAY_RATE_LIMITED,
        'Too many payment attempts for this link. Try again later.',
        null,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    // A new checkout cancels the link's earlier open ones.
    await this.intentModel()
      .query()
      .where({ linkId: link.id })
      .whereIn('status', ['created', 'pending'])
      .patch({ status: 'canceled', completedAt: nowSql() });

    const provider = pay.provider!;
    const publicRef = randomBytes(18).toString('base64url');
    const intent = await this.intentModel()
      .query()
      .insert({
        publicRef,
        invoiceId: invoice.id,
        customerId: invoice.customerId,
        linkId: link.id,
        provider: provider.id,
        method: dto.method,
        amount: milliToNumber(amountMilli),
        currencyCode: invoice.currencyCode,
        status: 'created',
        needsReview: false,
        payerName: dto.payerName ?? null,
        payerEmail: dto.payerEmail ?? null,
        clientIp,
        createdAt: nowSql(),
      } as any);
    const base = portalBaseUrl(this.configService);
    let checkout: Awaited<ReturnType<typeof provider.createCheckout>>;
    try {
      checkout = await provider.createCheckout({
        intentRef: publicRef,
        amountMinor,
        currency: invoice.currencyCode,
        methods: [dto.method],
        description: `Invoice ${invoice.invoiceNo}`,
        returnUrl: urls.returnUrl(publicRef),
        cancelUrl: urls.cancelUrl,
        metadata: { ob_intent_ref: publicRef },
        checkoutBaseUrl: base,
      });
    } catch (e) {
      // The provider never opened a checkout: close the intent so it is not left open. If that
      // also fails, log it and still surface the original checkout error.
      try {
        await this.intentModel()
          .query()
          .findById(intent.id)
          .patch({ status: 'failed', completedAt: nowSql() });
      } catch (patchError) {
        this.logger.error(
          `Could not mark intent ${intent.id} failed after a checkout error: ${
            (patchError as Error)?.message ?? patchError
          }`,
        );
      }
      throw e;
    }
    // The route is how the webhook finds this tenant: write it before the customer can pay. If it
    // cannot be written, the checkout must not be used.
    try {
      await this.routeModel.query().insert({
        provider: provider.id,
        providerRef: checkout.providerRef,
        tenantId: link.tenantId,
        intentId: intent.id,
        publicRef,
        createdAt: new Date(),
      } as any);
    } catch (e) {
      this.logger.error(
        `Could not write the ${provider.id} payment route for intent ${intent.id}: ${
          (e as Error)?.message ?? e
        }`,
      );
      await this.intentModel().query().findById(intent.id).patch({
        providerRef: checkout.providerRef,
        status: 'failed',
        completedAt: nowSql(),
      });
      throw new ServiceError(
        'PORTAL_CHECKOUT_UNAVAILABLE',
        'Online payment is not available right now. Try again later.',
        null,
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    // Only a still-`created` intent goes pending: a concurrent checkout of the same link may have
    // canceled it, or a fast webhook may already have settled it, meanwhile.
    await this.intentModel()
      .query()
      .findById(intent.id)
      .patch({
        providerRef: checkout.providerRef,
        expiresAt: moment(checkout.expiresAt).format('YYYY-MM-DD HH:mm:ss'),
      });
    await this.intentModel()
      .query()
      .findById(intent.id)
      .whereIn('status', ['created'])
      .patch({ status: 'pending' });
    return { redirectUrl: checkout.redirectUrl, publicRef };
  }

  /** Status for the return page. The public reference is the credential (144-bit random). */
  async paymentStatus(publicRef: string) {
    const route =
      typeof publicRef === 'string' &&
      publicRef.length >= 20 &&
      publicRef.length <= 64
        ? await this.routeModel.query().findOne({ publicRef })
        : null;
    const tenant = route
      ? await this.tenantModel.query().findById(route.tenantId)
      : null;
    if (!route || !tenant) {
      throw new ServiceError(
        PAYMENT_ERRORS.INTENT_NOT_FOUND,
        'Payment not found.',
        null,
        HttpStatus.NOT_FOUND,
      );
    }
    this.cls.set('organizationId', tenant.organizationId);
    const intent = await this.intentModel().query().findById(route.intentId);
    if (!intent) {
      throw new ServiceError(
        PAYMENT_ERRORS.INTENT_NOT_FOUND,
        'Payment not found.',
        null,
        HttpStatus.NOT_FOUND,
      );
    }
    const status =
      intent.status === 'succeeded'
        ? 'succeeded'
        : ['failed', 'expired', 'canceled'].includes(intent.status)
          ? 'failed'
          : 'pending';
    return {
      status,
      amount: milliToNumber(toMilli(intent.amount)),
      currencyCode: intent.currencyCode,
    };
  }
}
