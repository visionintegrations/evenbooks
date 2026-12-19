import { Inject, Injectable } from '@nestjs/common';
import { SaleInvoicePdf } from '../SaleInvoices/queries/SaleInvoicePdf.service';
import { PaymentLink } from './models/PaymentLink';
import { ClsService } from 'nestjs-cls';
import { TenantModel } from '../System/models/TenantModel';
import { assertPaymentLinkAccessible } from './payment-link.utils';
// Evenbooks M7e (B1)
import { TenantModelProxy } from '../System/models/TenantBaseModel';
import { SaleInvoice } from '../SaleInvoices/models/SaleInvoice';
import {
  assertInvoicePublic,
  paymentLinkNotFound,
} from '../ob/Portal/InvoiceShareGuard';
import { PublicCompanyService } from '../ob/TenantSuspension/PublicCompany.service';

@Injectable()
export class GetPaymentLinkInvoicePdf {
  constructor(
    private readonly getSaleInvoicePdfService: SaleInvoicePdf,
    private readonly clsService: ClsService,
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
      .where('resourceType', 'SaleInvoice')
      .throwIfNotFound();

    const saleInvoiceId = paymentLink.resourceId;
    const callerOrganizationId = this.clsService.get<string>('organizationId');
    const tenant = await this.systemTenantModel
      .query()
      .findById(paymentLink.tenantId);

    assertPaymentLinkAccessible(
      paymentLink,
      tenant.organizationId,
      callerOrganizationId,
    );
    // Evenbooks: switches to the company, unless it is suspended.
    await this.company.enter(tenant, paymentLinkNotFound);
    // Evenbooks M7e (B1): a draft or voided invoice is not public.
    await assertInvoicePublic(
      await this.saleInvoiceModel().query().findById(saleInvoiceId),
    );

    return this.getSaleInvoicePdfService.getSaleInvoicePdf(saleInvoiceId);
  }
}
