import { Inject, Injectable } from '@nestjs/common';
import { SaleInvoicePdf } from '../SaleInvoices/queries/SaleInvoicePdf.service';
import { PaymentLink } from './models/PaymentLink';
import { TenantModel } from '../System/models/TenantModel';
// Evenbooks M7e (B1)
import { TenantModelProxy } from '../System/models/TenantBaseModel';
import { SaleInvoice } from '../SaleInvoices/models/SaleInvoice';
import {
  assertInvoicePublic,
  paymentLinkNotFound,
} from '../ob/Portal/InvoiceShareGuard';
import { PaymentLinkAccessService } from '../ob/Portal/PaymentLinkAccess.service';
import { PublicCompanyService } from '../ob/TenantSuspension/PublicCompany.service';

@Injectable()
export class GetPaymentLinkInvoicePdf {
  constructor(
    private readonly getSaleInvoicePdfService: SaleInvoicePdf,
    private readonly access: PaymentLinkAccessService,
    private readonly company: PublicCompanyService,

    @Inject(PaymentLink.name)
    private readonly paymentLinkModel: typeof PaymentLink,

    @Inject(TenantModel.name)
    private readonly systemTenantModel: typeof TenantModel,

    // Evenbooks M7e (B1)
    @Inject(SaleInvoice.name)
    private readonly saleInvoiceModel: TenantModelProxy<typeof SaleInvoice>,
  ) {}

  /**
   * Retrieves the sale invoice PDF of the given payment link id.
   * @param {number} paymentLinkId
   * @returns {Promise<Buffer, string>}
   */
  async getPaymentLinkInvoicePdf(
    paymentLinkId: string,
  ): Promise<[Buffer, string]> {
    const paymentLink = await this.paymentLinkModel
      .query()
      .findOne('linkId', paymentLinkId)
      .where('resourceType', 'SaleInvoice');
    if (!paymentLink) throw paymentLinkNotFound();

    const saleInvoiceId = paymentLink.resourceId;
    const tenant = await this.systemTenantModel
      .query()
      .findById(paymentLink.tenantId);
    if (!tenant) throw paymentLinkNotFound();

    // Evenbooks: a link that is not shared is for members of its company.
    await this.access.assertAccessible(paymentLink, tenant.organizationId);
    // Evenbooks: switches to the company, unless it is suspended.
    await this.company.enter(tenant, paymentLinkNotFound);
    // Evenbooks M7e (B1): a draft or voided invoice is not public.
    await assertInvoicePublic(
      await this.saleInvoiceModel().query().findById(saleInvoiceId),
    );

    return this.getSaleInvoicePdfService.getSaleInvoicePdf(saleInvoiceId);
  }
}
