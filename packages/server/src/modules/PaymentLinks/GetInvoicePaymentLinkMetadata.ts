import { Inject, Injectable } from '@nestjs/common';
import { TenantModelProxy } from '../System/models/TenantBaseModel';
import { SaleInvoice } from '../SaleInvoices/models/SaleInvoice';
import { TransformerInjectable } from '../Transformer/TransformerInjectable.service';
import { PaymentLink } from './models/PaymentLink';
// Evenbooks M7e (B1)
import {
  assertInvoicePublic,
  paymentLinkNotFound,
} from '../ob/Portal/InvoiceShareGuard';
import { PaymentLinkAccessService } from '../ob/Portal/PaymentLinkAccess.service';
import { PublicCompanyService } from '../ob/TenantSuspension/PublicCompany.service';
import { GetInvoicePaymentLinkMetaTransformer } from '../SaleInvoices/queries/GetInvoicePaymentLink.transformer';
import { TenantModel } from '../System/models/TenantModel';

@Injectable()
export class GetInvoicePaymentLinkMetadata {
  constructor(
    private readonly transformer: TransformerInjectable,
    private readonly access: PaymentLinkAccessService,
    private readonly company: PublicCompanyService,

    @Inject(SaleInvoice.name)
    private readonly saleInvoiceModel: TenantModelProxy<typeof SaleInvoice>,

    @Inject(PaymentLink.name)
    private readonly paymentLinkModel: typeof PaymentLink,

    @Inject(TenantModel.name)
    private readonly systemTenantModel: typeof TenantModel,
  ) {}

  /**
   * Retrieves the invoice sharable link meta of the link id.
   * @param {string} linkId - Link id.
   */
  async getInvoicePaymentLinkMeta(linkId: string) {
    const paymentLink = await this.paymentLinkModel
      .query()
      .findOne('linkId', linkId)
      .where('resourceType', 'SaleInvoice');
    if (!paymentLink) throw paymentLinkNotFound();

    const tenant = await this.systemTenantModel
      .query()
      .findById(paymentLink.tenantId);
    if (!tenant) throw paymentLinkNotFound();

    // Evenbooks: a link that is not shared is for members of its company.
    await this.access.assertAccessible(paymentLink, tenant.organizationId);
    // Evenbooks: switches to the company, unless it is suspended.
    await this.company.enter(tenant, paymentLinkNotFound);
    // this.clsService.set('userId', paymentLink.userId);

    const invoice = await this.saleInvoiceModel()
      .query()
      .findById(paymentLink.resourceId)
      .withGraphFetched('entries.item')
      .withGraphFetched('customer')
      .withGraphFetched('taxes.taxRate')
      .withGraphFetched('paymentMethods.paymentIntegration')
      .withGraphFetched('pdfTemplate')
      .throwIfNotFound();
    // Evenbooks M7e (B1): a draft or voided invoice is not public.
    await assertInvoicePublic(invoice);

    return this.transformer.transform(
      invoice,
      new GetInvoicePaymentLinkMetaTransformer(),
    );
  }
}
